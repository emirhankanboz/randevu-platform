// Rules for the booking engine (Phase 6): reference tables, slot locks, appointments and the customer mirror.
//
// How double booking is prevented at the database level
//   * A booking is ONE multi-path update that writes the appointment, the customer's mirror and one lock per
//     time cell the service needs:  slotLocks/{bid}/{staffId}/{date}/{HHMM} = appointmentId
//   * A lock may only be CREATED (never overwritten). If any single cell is already taken the whole update is
//     rejected, so two customers racing for overlapping times cannot both succeed.
//   * The appointment rule requires every cell of the service's duration to be locked by this very update,
//     so a client cannot reserve fewer cells than the service needs.
//   * The same rule re-checks business state server-side: approved business, active service and staff,
//     assignment, price/duration snapshot, opening hours, breaks, time off, past dates and booking horizon.
//
// Reading the rules: `root` is the data BEFORE the write (used for configuration), `newData.parent()...` is
// the state AFTER the write (used to relate the paths of one atomic update).

module.exports = function booking(h) {
    const { isAdmin, isOwnerOf, isStaffOf, statusOf, verified, DATE, TIME_KEY, MAX_CELLS, line } = h;
    const cells = Array.from({ length: MAX_CELLS }, (_, i) => i);

    // ---- expressions evaluated at appointments/$bid/$sid/$aid ----
    const nd = (f) => `newData.child('${f}').val()`;
    const R = (path) => `newData.parent().parent().parent().parent().child(${path})`;      // post-write root
    const WD = `root.child('calendar/' + ${nd('date')} + '/wd').val()`;
    const DAY_START_MS = `(root.child('calendar/' + ${nd('date')} + '/day').val() * 86400000 - 10800000)`; // Istanbul = UTC+3
    const G = (keyExpr, f) => `root.child('grid/' + ${keyExpr} + '/${f}').val()`;
    const SMIN = G(nd('start'), 'min'), EMIN = G(nd('endKey'), 'min');
    const SLBL = G(nd('start'), 'label'), ELBL = G(nd('endKey'), 'label');
    const SLOT = "root.child('businesses/' + $bid + '/settings/slotMinutes').val()";
    const ADV = "root.child('businesses/' + $bid + '/settings/maxAdvanceDays').val()";
    const SV = (f) => `root.child('businesses/' + $bid + '/services/' + ${nd('serviceId')} + '/${f}')`;
    const ST = (f) => `root.child('businesses/' + $bid + '/staff/' + $sid + '/${f}')`;
    const BH = (f) => `root.child('businesses/' + $bid + '/hours/' + ${WD} + '/${f}')`;
    const SH = (f) => `root.child('businesses/' + $bid + '/staffHours/' + $sid + '/' + ${WD} + '/${f}')`;
    const TO = (k, f) => `root.child('businesses/' + $bid + '/timeOff/' + $sid + '/' + ${nd('date')} + '/t${k}/${f}')`;

    // a lock for cell k of this appointment must exist after the write and carry this appointment id
    const lockOk = (k) => `${R(`'slotLocks/' + $bid + '/' + $sid + '/' + ${nd('date')} + '/' + ${nd('cells/c' + k)}`)}.val() === $aid`;

    const identityChecks = [
        `${nd('customerUid')} === auth.uid`,
        `${nd('status')} === 'booked'`,
        `!newData.child('rescheduleCount').exists()`,
        // anti-spam: the booking occupies one of the customer's few "active booking" holds for this business (see customerHolds)
        `${nd('holdKey')}.matches(/^s[0-2]$/)`,
        `${R(`'customerHolds/' + auth.uid + '/' + $bid + '/' + ${nd('holdKey')}`)}.val() === $aid`,
        // timestamps cannot be forged far from the server clock
        `${nd('createdAt')} > now - 600000 && ${nd('createdAt')} < now + 600000`
    ];
    // the business, service and staff member must (still) be bookable
    const stateChecks = [
        `${statusOf('$bid')} === 'approved'`,
        `${SV('active')}.val() === true`,
        `${SV('staffIds/' + "' + $sid + '")}.val() === true`,
        `${ST('active')}.val() === true`
    ];
    // what the customer was shown must match the catalog
    const snapshotChecks = [
        `${nd('price')} === ${SV('price')}.val()`,
        `${nd('durationMin')} === ${SV('durationMin')}.val()`,
        `${nd('serviceName')} === ${SV('name')}.val()`,
        `${nd('staffName')} === ${ST('name')}.val()`,
        `${nd('businessName')} === root.child('businesses/' + $bid + '/profile/name').val()`
    ];
    // everything about WHEN: grid, cells + locks, past, horizon, opening hours, breaks, time off
    const timeChecks = [
        // time grid: start/end cells lie on the business slot grid and cover the service duration
        `${SMIN} % ${SLOT} === 0`,
        `${nd('cellCount')} >= 1 && ${nd('cellCount')} <= ${MAX_CELLS}`,
        `${nd('cellCount')} * ${SLOT} >= ${nd('durationMin')} && (${nd('cellCount')} - 1) * ${SLOT} < ${nd('durationMin')}`,
        `${EMIN} === ${SMIN} + ${nd('cellCount')} * ${SLOT}`,
        // every cell exists exactly for cellCount, has the right time, and is locked by this update
        ...cells.map(k => k === 0
            ? `(${nd('cells/c0')} === ${nd('start')} && ${lockOk(0)})`
            : `(${nd('cellCount')} <= ${k} ? !newData.child('cells/c${k}').exists() : (${G(nd('cells/c' + k), 'min')} === ${SMIN} + ${k} * ${SLOT} && ${lockOk(k)}))`),
        // not in the past, not beyond the booking horizon
        `root.child('calendar/' + ${nd('date')} + '/wd').exists()`,
        `${DAY_START_MS} + ${SMIN} * 60000 > now`,
        `${DAY_START_MS} <= now + ${ADV} * 86400000`,
        // opening hours of the business (and of the staff member when an override exists)
        `${BH('open')}.exists()`,
        `${SLBL} >= ${BH('open')}.val() && ${ELBL} <= ${BH('close')}.val()`,
        `(!root.child('businesses/' + $bid + '/staffHours/' + $sid + '/' + ${WD}).exists() || (${SH('open')}.exists() && ${SLBL} >= ${SH('open')}.val() && ${ELBL} <= ${SH('close')}.val()))`,
        // breaks (business and staff override) and time off must not overlap the appointment
        ...[0, 1, 2, 3].flatMap(k => [
            `(!${BH('breaks/b' + k)}.exists() || ${SLBL} >= ${BH('breaks/b' + k + '/to')}.val() || ${ELBL} <= ${BH('breaks/b' + k + '/from')}.val())`,
            `(!${SH('breaks/b' + k)}.exists() || ${SLBL} >= ${SH('breaks/b' + k + '/to')}.val() || ${ELBL} <= ${SH('breaks/b' + k + '/from')}.val())`,
            `(!root.child('businesses/' + $bid + '/timeOff/' + $sid + '/' + ${nd('date')} + '/t${k}').exists() || ${SLBL} >= ${TO(k, 'to')}.val() || ${ELBL} <= ${TO(k, 'from')}.val())`
        ])
    ];

    const createChecks = [...identityChecks, ...stateChecks, ...snapshotChecks, ...timeChecks];

    // ---- updates of an existing appointment: closing (cancel/complete) or rescheduling ----
    const dd = (f) => `data.child('${f}').val()`;
    const bizActor = `(${isOwnerOf('$bid')} || ${isStaffOf('$bid', '$sid')})`;
    // customers may act only until `cancelWindowHours` (business setting, default 0) before the CURRENT start
    const WINDOW_H = "(root.child('businesses/' + $bid + '/settings/cancelWindowHours').exists() ? root.child('businesses/' + $bid + '/settings/cancelWindowHours').val() : 0)";
    const OLD_START_MS = `(root.child('calendar/' + ${dd('date')} + '/day').val() * 86400000 - 10800000 + root.child('grid/' + ${dd('start')} + '/min').val() * 60000)`;
    const customerActor = `(auth != null && ${dd('customerUid')} === auth.uid && ${OLD_START_MS} > now + ${WINDOW_H} * 3600000)`;

    const IMMUTABLE = ['customerUid', 'customerName', 'customerPhone', 'serviceId', 'serviceName', 'staffName', 'businessName',
        'price', 'durationMin', 'code', 'createdAt', 'holdKey'];
    const WHEN = ['date', 'start', 'endKey', 'cellCount', 'rescheduleCount'];
    const same = (fields) => fields.map(f => `${nd(f)} === ${dd(f)}`);
    const sameCells = cells.map(k => `${nd('cells/c' + k)} === ${dd('cells/c' + k)}`);
    // old lock of cell k (post-write value) -- used to prove that no stale lock is left behind
    const oldLock = (k) => R(`'slotLocks/' + $bid + '/' + $sid + '/' + ${dd('date')} + '/' + ${dd('cells/c' + k)}`);

    // The customer's mirror (customerAppointments/{uid}/{aid}) must change in the SAME update as the appointment (post-write state).
    // Otherwise a stale mirror could make an active appointment look "over" and let its anti-spam hold be taken over (phase 11).
    const MIRROR = R(`'customerAppointments/' + ${dd('customerUid')} + '/' + $aid`);
    // Keep these constants in sync with public/js/privacy.js (a unit test compares them).
    const ANON = { uid: 'deleted-customer', name: 'Silinen müşteri', phone: '0000000' };
    // an anonymised appointment has no mirror and no hold any more (erased with the account): the business may still close it
    const erased = `${dd('customerUid')} === '${ANON.uid}'`;

    // closing: every lock of the appointment must be released together with a cancellation
    const closing = `(${nd('status')} === 'cancelled' || (${nd('status')} === 'completed' && ${bizActor}))` +
        ' && ' + [...same(IMMUTABLE), ...same(WHEN), ...sameCells].join(' && ') +
        ` && (${nd('status')} !== 'cancelled' || (${nd('cancelledBy')} === (auth.uid === ${dd('customerUid')} ? 'customer' : 'business')` +
        ' && ' + cells.map(k => `(${dd('cellCount')} <= ${k} || ${oldLock(k)}.val() !== $aid)`).join(' && ') + '))' +
        // the mirror shows the new status in the same update
        ` && (${erased} || ${MIRROR}.child('status').val() === ${nd('status')})` +
        // closing an appointment gives its anti-spam hold back, in the same update
        ` && ${R(`'customerHolds/' + ${dd('customerUid')} + '/' + $bid + '/' + ${dd('holdKey')}`)}.val() !== $aid`;

    // Right to erasure (phase 11): a customer may anonymise THEIR OWN appointment once it is closed (cancelled/completed) or has started.
    // Only the personal fields change (name, phone, link to the account); the business keeps a consistent record (time, service, price).
    const anonymize = [`${nd('customerUid')} === '${ANON.uid}'`, `${nd('customerName')} === '${ANON.name}'`, `${nd('customerPhone')} === '${ANON.phone}'`,
        ...same(IMMUTABLE.filter((f) => !['customerUid', 'customerName', 'customerPhone'].includes(f))), ...same(WHEN), ...sameCells, ...same(['status']),
        `${nd('cancelledBy')} === ${dd('cancelledBy')}`].join(' && ');
    const eraser = `(auth != null && ${dd('customerUid')} === auth.uid && (${dd('status')} !== 'booked' || ${OLD_START_MS} <= now) && ${anonymize})`;

    // rescheduling: same customer/service/staff/price, a NEW valid time, new cells locked, old cells released
    const resched = `${nd('status')} === 'booked' && !newData.child('cancelledBy').exists()` +
        // the mirror moves to the new time in the same update
        ` && ${MIRROR}.child('date').val() === ${nd('date')} && ${MIRROR}.child('start').val() === ${nd('start')} && ${MIRROR}.child('status').val() === 'booked'` +
        ' && ' + same(IMMUTABLE).join(' && ') +
        ` && ${nd('rescheduleCount')} === (${dd('rescheduleCount')} == null ? 0 : ${dd('rescheduleCount')}) + 1` +
        ` && (${bizActor} || ${nd('rescheduleCount')} <= 3)` +                    // customers: at most 3 reschedules
        ' && ' + [...stateChecks, ...timeChecks].join(' && ') +
        ' && ' + cells.map(k => `(${dd('cellCount')} <= ${k} || ${oldLock(k)}.val() !== $aid || ` +
            `(${nd('date')} === ${dd('date')} && ${G(dd('cells/c' + k), 'min')} >= ${SMIN} && ${G(dd('cells/c' + k), 'min')} < ${EMIN}))`).join(' && ');

    const key = (re) => `newData.isString() && newData.val().matches(${re})`;

    const appointment = {
        '.read': "auth != null && data.child('customerUid').val() === auth.uid",
        // create: the (verified) customer. update: owner/staff of this business, or the customer inside the cancel window.
        '.write': `(!data.exists() && newData.exists() && ${verified})` +
            ` || (data.exists() && newData.exists() && ${dd('status')} === 'booked' && (${bizActor} || ${customerActor}))` +
            ` || (data.exists() && newData.exists() && ${eraser})`,
        '.validate': "newData.hasChildren(['customerUid', 'customerName', 'customerPhone', 'serviceId', 'serviceName', 'staffName', 'businessName', " +
            "'price', 'durationMin', 'date', 'start', 'endKey', 'cellCount', 'cells', 'status', 'code', 'createdAt', 'holdKey'])" +
            ` && (data.exists() ? ((${closing}) || (${resched}) || (${eraser})) : (${createChecks.join(' && ')}))`,
        customerUid: { '.validate': 'newData.isString() && newData.val().length <= 128' },
        customerName: { '.validate': line(1, 60) },
        customerPhone: { '.validate': 'newData.isString() && newData.val().matches(/^[0-9+() -]{7,20}$/)' },
        serviceId: { '.validate': 'newData.isString() && newData.val().length <= 40' },
        serviceName: { '.validate': 'newData.isString() && newData.val().length >= 1 && newData.val().length <= 80' },
        staffName: { '.validate': 'newData.isString() && newData.val().length >= 1 && newData.val().length <= 60' },
        businessName: { '.validate': 'newData.isString() && newData.val().length >= 2 && newData.val().length <= 80' },
        price: { '.validate': 'newData.isNumber()' },
        durationMin: { '.validate': 'newData.isNumber()' },
        date: { '.validate': key(DATE) },
        start: { '.validate': key(TIME_KEY) },
        endKey: { '.validate': key(TIME_KEY) },
        cellCount: { '.validate': 'newData.isNumber() && newData.val() % 1 === 0' },
        cells: { '$c': { '.validate': `$c.matches(/^c([0-9]|1[0-5])$/) && ${key(TIME_KEY)}` } },
        status: { '.validate': "newData.val() === 'booked' || newData.val() === 'cancelled' || newData.val() === 'completed'" },
        code: { '.validate': key('/^[A-Z0-9]{10}$/') },
        createdAt: { '.validate': 'newData.isNumber()' },
        holdKey: { '.validate': 'newData.isString() && newData.val().matches(/^s[0-2]$/)' },
        updatedAt: { '.validate': 'newData.isNumber()' },
        rescheduleCount: { '.validate': 'newData.isNumber() && newData.val() % 1 === 0 && newData.val() >= 1 && newData.val() <= 50' },
        cancelledBy: { '.validate': "newData.val() === 'business' || newData.val() === 'customer'" },
        '$other': { '.validate': false }
    };

    // ---- slot locks ----
    const LOCK_APPT = (idExpr) => `newData.parent().parent().parent().parent().parent().child('appointments/' + $bid + '/' + $sid + '/' + ${idExpr})`;
    // a lock may be CREATED (never overwritten) for a cell that the (post-write) booked appointment lists
    const lockCreate = `!data.exists() && newData.isString()` +
        ` && ((${verified} && ${LOCK_APPT('newData.val()')}.child('customerUid').val() === auth.uid) || ${bizActor})` +
        ` && ${LOCK_APPT('newData.val()')}.child('status').val() === 'booked'` +
        ` && ${LOCK_APPT('newData.val()')}.child('date').val() === $date` +
        ` && (${cells.map(k => `${LOCK_APPT('newData.val()')}.child('cells/c${k}').val() === $hhmm`).join(' || ')})`;
    // a lock may be RELEASED by the appointment's customer or the business, but only together with a cancellation
    // or when the appointment no longer lists that cell (reschedule)
    const lockRelease = `data.exists() && newData.val() === null` +
        ` && (${bizActor} || (auth != null && ${LOCK_APPT('data.val()')}.child('customerUid').val() === auth.uid))` +
        ` && (${LOCK_APPT('data.val()')}.child('status').val() === 'cancelled'` +
        ` || ${LOCK_APPT('data.val()')}.child('date').val() !== $date` +
        ` || (${cells.map(k => `${LOCK_APPT('data.val()')}.child('cells/c${k}').val() !== $hhmm`).join(' && ')}))`;

    const slotLocks = {
        '$bid': {
            '$sid': {
                '$date': {
                    // availability for one day is public while the business is approved (values are opaque ids, no personal data)
                    '.read': `${statusOf('$bid')} === 'approved' || ${isOwnerOf('$bid')} || ${isStaffOf('$bid', '$sid')}`,
                    '$hhmm': {
                        '.write': `(${lockCreate}) || (${lockRelease})`,
                        '.validate': `$date.matches(${DATE}) && $hhmm.matches(${TIME_KEY}) && newData.isString()`
                    }
                }
            }
        }
    };

    // ---- customer mirror: "my appointments" without exposing anyone else's data ----
    const AP = "newData.parent().parent().parent().child('appointments/' + newData.child('bid').val() + '/' + newData.child('staffId').val() + '/' + $aid)";
    const MIRROR_FIELDS = ['holdKey', 'businessName', 'serviceName', 'staffName', 'date', 'start', 'status', 'code', 'price', 'durationMin', 'createdAt'];
    const customerAppointments = {
        '$uid': {
            '.read': 'auth != null && auth.uid === $uid',
            '$aid': {
                '.write': `(!data.exists() && newData.exists() && ${verified} && auth.uid === $uid)` +
                    ` || (data.exists() && newData.exists() && (auth != null && auth.uid === $uid || ${isOwnerOf("data.child('bid').val()")} || ${isStaffOf("data.child('bid').val()", "data.child('staffId').val()")}))` +
                    // erasure: the customer removes the mirror of an appointment that is finished (closed, or already started)
                    ` || (data.exists() && !newData.exists() && auth != null && auth.uid === $uid && (data.child('status').val() !== 'booked'` +
                    ` || root.child('calendar/' + data.child('date').val() + '/day').val() * 86400000 - 10800000 + root.child('grid/' + data.child('start').val() + '/min').val() * 60000 < now))`,
                '.validate': "newData.hasChildren(['bid', 'staffId', 'holdKey', 'businessName', 'serviceName', 'staffName', 'date', 'start', 'status', 'code', 'price', 'durationMin', 'createdAt'])" +
                    ` && ${AP}.child('customerUid').val() === $uid` +
                    MIRROR_FIELDS.map(f => ` && newData.child('${f}').val() === ${AP}.child('${f}').val()`).join('') +
                    " && (!data.exists() || (newData.child('bid').val() === data.child('bid').val() && newData.child('staffId').val() === data.child('staffId').val()))",
                bid: { '.validate': 'newData.isString() && newData.val().length <= 40' },
                staffId: { '.validate': 'newData.isString() && newData.val().length <= 40' },
                businessName: { '.validate': 'newData.isString()' }, serviceName: { '.validate': 'newData.isString()' }, staffName: { '.validate': 'newData.isString()' },
                date: { '.validate': key(DATE) }, start: { '.validate': key(TIME_KEY) },
                status: { '.validate': "newData.val() === 'booked' || newData.val() === 'cancelled' || newData.val() === 'completed'" },
                holdKey: { '.validate': 'newData.isString() && newData.val().matches(/^s[0-2]$/)' },
                code: { '.validate': key('/^[A-Z0-9]{10}$/') },
                price: { '.validate': 'newData.isNumber()' }, durationMin: { '.validate': 'newData.isNumber()' }, createdAt: { '.validate': 'newData.isNumber()' },
                '$other': { '.validate': false }
            }
        }
    };

    // ---- anti-spam: at most 3 active bookings per customer and business (Phase 9) ----
    // customerHolds/{uid}/{bid}/{s0..s2} = appointmentId. A booking must claim a hold in the same atomic update. A hold can be
    // taken when it is empty or when its holder is over (cancelled/completed, or already started). It is released together with
    // cancellation/completion. Rules cannot count children, so the limit is expressed as three fixed keys.
    const MIR = (id, at) => `${at}.child('customerAppointments/' + $uid + '/' + ${id})`;
    const START_MS = (m) => `(root.child('calendar/' + ${m}.child('date').val() + '/day').val() * 86400000 - 10800000 + root.child('grid/' + ${m}.child('start').val() + '/min').val() * 60000)`;
    const holderOver = `(${MIR('data.val()', 'root')}.child('status').val() !== 'booked' || ${START_MS(MIR('data.val()', 'root'))} < now)`;
    const customerHolds = {
        '$uid': {
            '.read': 'auth != null && auth.uid === $uid',
            '$bid': {
                '$k': {
                    '.write': `(${verified} && auth.uid === $uid && newData.isString() && (!data.exists() || ${holderOver})` +
                        ` && ${MIR('newData.val()', 'newData.parent().parent().parent().parent()')}.child('status').val() === 'booked'` +
                        ` && ${MIR('newData.val()', 'newData.parent().parent().parent().parent()')}.child('holdKey').val() === $k` +
                        ` && ${MIR('newData.val()', 'newData.parent().parent().parent().parent()')}.child('bid').val() === $bid)` +
                        // release: by the customer or the business, once the appointment is no longer booked (post-write) or is over
                        ` || (newData.val() === null && data.exists() && (auth != null && auth.uid === $uid || ${isOwnerOf('$bid')} || ${isStaffOf('$bid', MIR('data.val()', 'root') + ".child('staffId').val()")})` +
                        ` && (${MIR('data.val()', 'newData.parent().parent().parent().parent()')}.child('status').val() !== 'booked' || ${holderOver}))`,
                    '.validate': '$k.matches(/^s[0-2]$/) && newData.isString()'
                }
            }
        }
    };

    // ---- anti-spam: at most 3 businesses per owner (Phase 9) ----
    // businessQuota/{uid}/{q0..q2} = businessId, claimed together with the registration, released only by the platform admin.
    const businessQuota = {
        '$uid': {
            '.read': 'auth != null && auth.uid === $uid',
            '$k': {
                '.write': `${isAdmin} || (${verified} && auth.uid === $uid && !data.exists() && newData.isString())`,
                '.validate': "$k.matches(/^q[0-2]$/) && newData.isString() && newData.parent().parent().parent().child('businesses/' + newData.val() + '/profile/ownerUid').val() === $uid"
            }
        }
    };

    const reference = {
        grid: { '.read': true, '$key': { '.write': isAdmin, '.validate': `$key.matches(/^(([01][0-9]|2[0-3])[0-5][0-9]|2400)$/) && newData.hasChildren(['min', 'label'])`,
            min: { '.validate': 'newData.isNumber()' }, label: { '.validate': 'newData.isString()' }, '$other': { '.validate': false } } },
        calendar: { '.read': true, '$date': { '.write': isAdmin, '.validate': `$date.matches(${DATE}) && newData.hasChildren(['wd', 'day'])`,
            wd: { '.validate': 'newData.isString() && newData.val().matches(/^[0-6]$/)' }, day: { '.validate': 'newData.isNumber()' }, '$other': { '.validate': false } } }
    };

    return {
        ...reference,
        slotLocks,
        appointments: { '$bid': { '.read': isOwnerOf('$bid'), '$sid': { '.read': isStaffOf('$bid', '$sid'), '.indexOn': ['date'], '$aid': appointment } } },
        customerAppointments,
        customerHolds,
        businessQuota
    };
};
