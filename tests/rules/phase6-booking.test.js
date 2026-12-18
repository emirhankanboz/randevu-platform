const { test, describe, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { assertFails, assertSucceeds } = require('@firebase/rules-unit-testing');
const { newEnv, db, USERS } = require('./helpers');
const { futureDate, daysFromNow, bookingUpdate, seedBookingWorld, allDays } = require('./booking-fixtures');

let env;
before(async () => { env = await newEnv(); });
after(async () => { await env.cleanup(); });
beforeEach(async () => { await env.clearDatabase(); await seedBookingWorld(env); });

const TUE = () => futureDate(1);         // regular working day
const MON = () => futureDate(0);         // day with lunch break 12:00-13:00
const SUN = () => futureDate(6);         // closed
const V2 = { id: 'v2', name: 'Sac + Sakal', price: 400, durationMin: 90 };
const seed = (path, val) => env.withSecurityRulesDisabled(c => c.database().ref(path).set(val));
const dump = async () => { let out; await env.withSecurityRulesDisabled(async (c) => { out = (await c.database().ref().get()).val() || {}; }); return out; };
const book = (who, params) => db(env, who).ref().update(bookingUpdate(params).updates);

describe('successful booking', () => {
    test('verified customer books a single-cell service', async () => {
        await assertSucceeds(book('cust1', { date: TUE(), start: '1000' }));
    });
    test('multi-cell service locks every cell atomically', async () => {
        const date = TUE();
        const { updates, cells } = bookingUpdate({ date, start: '1000', count: 3, svc: V2 });
        await assertSucceeds(db(env, 'cust1').ref().update(updates));
        const v = await dump();
        assert.deepEqual(Object.keys(v.slotLocks.bizA.s1[date]).sort(), [...cells].sort());
    });
    test('the customer reads their own appointment and mirror; nobody else can', async () => {
        const date = TUE();
        await assertSucceeds(book('cust1', { date, start: '1000' }));
        await assertSucceeds(db(env, 'cust1').ref('appointments/bizA/s1/apt1').get());
        await assertSucceeds(db(env, 'cust1').ref('customerAppointments/' + USERS.cust1).get());
        for (const who of [null, 'cust2', 'ownerB']) {
            await assertFails(db(env, who).ref('appointments/bizA/s1/apt1').get());
            await assertFails(db(env, who).ref('customerAppointments/' + USERS.cust1).get());
            await assertFails(db(env, who).ref('customerAppointments/' + USERS.cust1 + '/apt1').get());
        }
    });
});

describe('double booking is impossible at the database level', () => {
    test('same cell twice: the second booking is rejected', async () => {
        const date = TUE();
        await assertSucceeds(book('cust1', { date, start: '1000', aid: 'apt1' }));
        await assertFails(book('cust2', { date, start: '1000', aid: 'apt2', uid: USERS.cust2 }));
    });
    test('overlapping multi-cell bookings are rejected in both directions', async () => {
        const date = TUE();
        await assertSucceeds(book('cust1', { date, start: '1000', count: 3, svc: V2, aid: 'apt1' }));          // 10:00-11:30
        await assertFails(book('cust2', { date, start: '1100', aid: 'apt2', uid: USERS.cust2 }));               // inside
        await assertFails(book('cust2', { date, start: '0930', count: 3, svc: V2, aid: 'apt3', uid: USERS.cust2 })); // overlaps the head
        await assertFails(book('cust2', { date, start: '1030', count: 3, svc: V2, aid: 'apt4', uid: USERS.cust2 })); // overlaps the tail
        await assertSucceeds(book('cust2', { date, start: '1130', aid: 'apt5', uid: USERS.cust2 }));            // adjacent is fine
        await assertSucceeds(book('cust2', { date, start: '0900', aid: 'apt6', uid: USERS.cust2 }));
    });
    test('a rejected booking leaves no partial data behind (atomic)', async () => {
        const date = TUE();
        await assertSucceeds(book('cust1', { date, start: '1100', aid: 'apt1' }));
        await assertFails(book('cust2', { date, start: '1030', count: 3, svc: V2, aid: 'apt2', uid: USERS.cust2 })); // 10:30 free, 11:00 taken
        const v = await dump();
        assert.equal(v.appointments.bizA.s1.apt2, undefined);
        assert.equal(v.customerAppointments[USERS.cust2], undefined);
        assert.equal(v.slotLocks.bizA.s1[date]['1030'], undefined);
    });
    test('concurrent bookings of the same slot: exactly one wins', async () => {
        const date = TUE();
        const results = await Promise.allSettled(['cust1', 'cust2'].map((w, i) =>
            book(w, { date, start: '1400', aid: 'apt' + i, uid: USERS[w] })));
        assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
        assert.equal(results.filter(r => r.status === 'rejected').length, 1);
    });
    test('many customers racing for overlapping times: no cell ends up double-booked', async () => {
        const date = TUE();
        const attempts = [
            { start: '1000', count: 3, svc: V2 }, { start: '1030', count: 3, svc: V2 }, { start: '1100' },
            { start: '1000' }, { start: '1130' }, { start: '1100', count: 3, svc: V2 }
        ];
        await Promise.allSettled(attempts.map((a, i) => db(env, 'cust1').ref().update(bookingUpdate({ ...a, date, aid: 'r' + i }).updates)));
        const v = await dump();
        const locks = v.slotLocks.bizA.s1[date];
        const owners = {};
        for (const [cell, apt] of Object.entries(locks)) (owners[apt] ||= []).push(cell);
        for (const [apt, cs] of Object.entries(owners)) {            // every surviving appointment owns exactly its cells
            const rec = v.appointments.bizA.s1[apt];
            assert.ok(rec, 'lock without appointment: ' + apt);
            assert.equal(cs.length, rec.cellCount);
        }
        assert.equal(Object.keys(v.appointments.bizA.s1).length, Object.keys(owners).length); // no appointment without locks
    });
    test('a client cannot lock fewer cells than the service needs', async () => {
        const date = TUE();
        const { updates } = bookingUpdate({ date, start: '1000', count: 3, svc: V2 });
        delete updates[`slotLocks/bizA/s1/${date}/1100`];            // drop the last lock
        await assertFails(db(env, 'cust1').ref().update(updates));
        const b = bookingUpdate({ date, start: '1000', count: 3, svc: V2, locks: false });   // no locks at all
        await assertFails(db(env, 'cust1').ref().update(b.updates));
    });
    test('a client cannot misstate the number of cells for a service', async () => {
        const date = TUE();
        await assertFails(book('cust1', { date, start: '1000', count: 1, svc: V2 }));         // 90 min service, one 30 min cell
        await assertFails(book('cust1', { date, start: '1000', count: 3 }));                   // 30 min service stretched over 3 cells
    });
    test('locks cannot be created or hijacked on their own', async () => {
        const date = TUE();
        await assertFails(db(env, 'cust1').ref(`slotLocks/bizA/s1/${date}/1500`).set('whatever'));
        await assertSucceeds(book('cust1', { date, start: '1000', aid: 'apt1' }));
        await assertFails(db(env, 'cust2').ref(`slotLocks/bizA/s1/${date}/1000`).remove());
        await assertFails(db(env, 'cust1').ref(`slotLocks/bizA/s1/${date}/1000`).remove()); // not even the customer: only via cancellation
        await assertFails(db(env, 'cust2').ref(`slotLocks/bizA/s1/${date}/1000`).set('apt-other'));
        await assertFails(db(env, 'ownerB').ref(`slotLocks/bizA/s1/${date}/1000`).remove());
    });
});

describe('time and schedule enforcement', () => {
    test('past dates and elapsed time today are rejected', async () => {
        await assertFails(book('cust1', { date: daysFromNow(-1), start: '1000' }));
        await assertFails(book('cust1', { date: daysFromNow(-30), start: '1000' }));
        // a business open 00:00-24:00 every day: "today 00:00" is always in the past
        await seed('businesses/bizA/hours', allDays({ open: '00:00', close: '24:00' }));
        await assertFails(book('cust1', { date: daysFromNow(0), start: '0000' }));
    });
    test('booking horizon (maxAdvanceDays) is enforced', async () => {
        await seed('businesses/bizA/hours', allDays({ open: '09:00', close: '18:00' }));
        await assertSucceeds(book('cust1', { date: daysFromNow(59), start: '1000', aid: 'a1' }));
        await assertFails(book('cust1', { date: daysFromNow(62), start: '1000', aid: 'a2' }));
    });
    test('closed days and times outside opening hours are rejected', async () => {
        await assertFails(book('cust1', { date: SUN(), start: '1000' }));
        await assertFails(book('cust1', { date: TUE(), start: '0830' }));         // before opening
        await assertFails(book('cust1', { date: TUE(), start: '1800' }));         // at closing
        await assertSucceeds(book('cust1', { date: TUE(), start: '1730', aid: 'ok' })); // last slot ends exactly at 18:00
        await assertFails(book('cust1', { date: TUE(), start: '1730', count: 3, aid: 'x2', svc: V2 })); // runs past closing
    });
    test('breaks block overlapping bookings', async () => {
        const date = MON();
        await assertFails(book('cust1', { date, start: '1200' }));
        await assertFails(book('cust1', { date, start: '1230', aid: 'x1' }));
        await assertFails(book('cust1', { date, start: '1130', count: 3, aid: 'x2', svc: V2 })); // runs into the break
        await assertSucceeds(book('cust1', { date, start: '1130', aid: 'ok1' }));   // ends at 12:00
        await assertSucceeds(book('cust1', { date, start: '1300', aid: 'ok2' }));
    });
    test('staff-specific hours and breaks apply', async () => {
        const date = TUE();
        await seed('businesses/bizA/staffHours/s1/1', { open: '10:00', close: '16:00', breaks: { b0: { from: '14:00', to: '15:00' } } });
        await assertFails(book('cust1', { date, start: '0900', aid: 'x1' }));
        await assertFails(book('cust1', { date, start: '1630', aid: 'x2' }));
        await assertFails(book('cust1', { date, start: '1400', aid: 'x3' }));
        await assertSucceeds(book('cust1', { date, start: '1000', aid: 'ok' }));
        await seed('businesses/bizA/staffHours/s1/1', { closed: true });
        await assertFails(book('cust1', { date, start: '1100', aid: 'x4' }));
    });
    test('time off blocks (partial and whole day)', async () => {
        const date = TUE();
        await seed(`businesses/bizA/timeOff/s1/${date}`, { t0: { from: '14:00', to: '16:00' } });
        await assertFails(book('cust1', { date, start: '1400', aid: 'x1' }));
        await assertFails(book('cust1', { date, start: '1530', aid: 'x2' }));
        await assertSucceeds(book('cust1', { date, start: '1330', aid: 'ok1' }));
        await assertSucceeds(book('cust1', { date, start: '1600', aid: 'ok2' }));
        await seed(`businesses/bizA/timeOff/s1/${date}`, { t0: { from: '00:00', to: '24:00' } });
        await assertFails(book('cust1', { date, start: '1000', aid: 'x3' }));
    });
    test('times off the slot grid are rejected', async () => {
        await assertFails(book('cust1', { date: TUE(), start: '1015' }));
    });
    test('dates missing from the calendar table are rejected (fail closed)', async () => {
        await seed('calendar', null);
        await assertFails(book('cust1', { date: TUE(), start: '1000' }));
    });
});

describe('bookable only when business, service and staff allow it', () => {
    test('pending / suspended business', async () => {
        for (const st of ['pending', 'suspended']) {
            await seed('businessStatus/bizA', st);
            await assertFails(book('cust1', { date: TUE(), start: '1000', aid: 'x' + st }));
        }
    });
    test('inactive staff, inactive service, unassigned service', async () => {
        await assertFails(book('cust1', { sid: 's2', date: TUE(), start: '1000', aid: 'a1' }));                                           // s2 inactive
        await assertFails(book('cust1', { date: TUE(), start: '1000', svc: { id: 'v3', name: 'Eski', price: 100, durationMin: 30 }, aid: 'a2' })); // v3 inactive
        await seed('businesses/bizA/services/v1/staffIds/s1', null);
        await assertFails(book('cust1', { date: TUE(), start: '1000', aid: 'a3' }));                                                      // not assigned
        await seed('businesses/bizA/services/v1/staffIds/s1', true);
        await seed('businesses/bizA/staff/s1/active', false);
        await assertFails(book('cust1', { date: TUE(), start: '1000', aid: 'a4' }));
    });
    test('price, duration and names must match the catalog (no price tampering)', async () => {
        const date = TUE();
        await assertFails(book('cust1', { date, start: '1000', svc: { price: 1 }, aid: 'a1' }));
        await assertFails(book('cust1', { date, start: '1000', svc: { durationMin: 15 }, aid: 'a2' }));
        await assertFails(book('cust1', { date, start: '1000', over: { serviceName: 'Free cut' }, aid: 'a3' }));
        await assertFails(book('cust1', { date, start: '1000', over: { businessName: 'Fake' }, aid: 'a4' }));
        await assertFails(book('cust1', { date, start: '1000', over: { staffName: 'Someone' }, aid: 'a5' }));
        await assertFails(book('cust1', { date, start: '1000', svc: { id: 'ghost' }, aid: 'a6' }));
    });
    test('who may book: verified customers, for themselves only', async () => {
        const date = TUE();
        const unverified = env.authenticatedContext(USERS.cust1, { email_verified: false }).database();
        await assertFails(unverified.ref().update(bookingUpdate({ date, start: '1000' }).updates));
        await assertFails(db(env).ref().update(bookingUpdate({ date, start: '1000' }).updates));
        await assertFails(db(env, 'cust2').ref().update(bookingUpdate({ date, start: '1000', uid: USERS.cust1 }).updates)); // in someone else's name
    });
    test('invalid customer data and extra fields', async () => {
        const date = TUE();
        await assertFails(book('cust1', { date, start: '1000', over: { customerName: '' }, aid: 'a1' }));
        await assertFails(book('cust1', { date, start: '1000', over: { customerPhone: 'abc' }, aid: 'a2' }));
        await assertFails(book('cust1', { date, start: '1000', over: { admin: true }, aid: 'a3' }));
        await assertFails(book('cust1', { date, start: '1000', over: { status: 'completed' }, aid: 'a4' }));
        await assertFails(book('cust1', { date, start: '1000', over: { code: 'short' }, aid: 'a5' }));
    });
    test("the mirror cannot point at somebody else's appointment or disagree with it", async () => {
        const date = TUE();
        await assertSucceeds(book('cust1', { date, start: '1000', aid: 'apt1' }));
        await assertFails(db(env, 'cust2').ref(`customerAppointments/${USERS.cust2}/apt1`).set({
            bid: 'bizA', staffId: 's1', businessName: 'Test Salon salon-a', serviceName: 'Sac Kesimi', staffName: 'Mehmet',
            date, start: '1000', status: 'booked', code: 'ABCDEFGHT1', price: 250, durationMin: 30, createdAt: 1 }));
        const b = bookingUpdate({ date, start: '1030', aid: 'apt2' });
        b.updates[`customerAppointments/${USERS.cust1}/apt2`].price = 1;
        await assertFails(db(env, 'cust1').ref().update(b.updates));
    });
});

describe('tenant isolation of appointments', () => {
    test("business B's owner and members cannot read or modify business A's appointments", async () => {
        const date = TUE();
        await assertSucceeds(book('cust1', { date, start: '1000', aid: 'apt1' }));
        await seed('businessMembers/bizB/' + USERS.cust2, { role: 'staff', staffId: 'sB' });
        for (const who of ['ownerB', 'cust2']) {
            await assertFails(db(env, who).ref('appointments/bizA').get());
            await assertFails(db(env, who).ref('appointments/bizA/s1').get());
            await assertFails(db(env, who).ref('appointments/bizA/s1/apt1').get());
            await assertFails(db(env, who).ref('appointments/bizA/s1/apt1/status').set('cancelled'));
        }
        await assertFails(db(env, 'ownerB').ref('appointments/bizA/s1').orderByChild('date').equalTo(date).get());
    });
    test('owner A reads everything of A; staff reads only their own column', async () => {
        const date = TUE();
        await assertSucceeds(book('cust1', { date, start: '1000', aid: 'apt1' }));
        await assertSucceeds(db(env, 'ownerA').ref('appointments/bizA').get());
        await assertSucceeds(db(env, 'ownerA').ref('appointments/bizA/s1').orderByChild('date').equalTo(date).get());
        await assertSucceeds(db(env, 'staffA').ref('appointments/bizA/s1').get());
        await assertFails(db(env, 'staffA').ref('appointments/bizA').get());
        await assertFails(db(env, 'staffA').ref('appointments/bizA/s2').get());
    });
    test('a booking cannot mix catalogs of two businesses', async () => {
        const date = TUE();
        await assertFails(book('cust1', { bid: 'bizB', sid: 'sB', date, start: '1000', aid: 'x1' }));   // v1 does not exist in B
        await assertSucceeds(book('cust1', { bid: 'bizB', sid: 'sB', date, start: '1000', aid: 'ok',
            svc: { id: 'vB', name: 'B service', price: 10, durationMin: 30 }, over: { staffName: 'B staff', businessName: 'Test Salon salon-b' } }));
        await assertSucceeds(book('cust2', { date, start: '1000', aid: 'okA', uid: USERS.cust2 }));    // B's locks do not block A
    });
    test('slot locks (opaque ids) are public only for approved businesses', async () => {
        const date = TUE();
        await assertSucceeds(book('cust1', { date, start: '1000', aid: 'apt1' }));
        await assertSucceeds(db(env).ref(`slotLocks/bizA/s1/${date}`).get());
        await seed('businessStatus/bizA', 'pending');
        await assertFails(db(env).ref(`slotLocks/bizA/s1/${date}`).get());
        await assertSucceeds(db(env, 'ownerA').ref(`slotLocks/bizA/s1/${date}`).get());
        await assertFails(db(env).ref('slotLocks').get());
        await assertFails(db(env, 'ownerA').ref('slotLocks/bizA').get());
    });
});

describe('owner / staff management of appointments (cancellation frees the slot)', () => {
    let date;
    beforeEach(async () => {
        date = TUE();
        await assertSucceeds(book('cust1', { date, start: '1000', count: 3, svc: V2, aid: 'apt1' }));
    });
    const cancel = (who) => db(env, who).ref().update({
        'appointments/bizA/s1/apt1/status': 'cancelled', 'appointments/bizA/s1/apt1/updatedAt': Date.now(), 'appointments/bizA/s1/apt1/cancelledBy': 'business',
        [`customerAppointments/${USERS.cust1}/apt1/status`]: 'cancelled', [`customerHolds/${USERS.cust1}/bizA/s0`]: null,
        [`slotLocks/bizA/s1/${date}/1000`]: null, [`slotLocks/bizA/s1/${date}/1030`]: null, [`slotLocks/bizA/s1/${date}/1100`]: null
    });
    test('owner cancels: locks released, mirror updated, slot bookable again', async () => {
        await assertSucceeds(cancel('ownerA'));
        const v = await dump();
        assert.equal(v.appointments.bizA.s1.apt1.status, 'cancelled');
        assert.equal(v.customerAppointments[USERS.cust1].apt1.status, 'cancelled');
        assert.equal(v.slotLocks, undefined);
        await assertSucceeds(book('cust2', { date, start: '1000', aid: 'apt2', uid: USERS.cust2 }));
    });
    test("the appointment's staff member can cancel too", async () => { await assertSucceeds(cancel('staffA')); });
    test('locks cannot be released without cancelling, and cancelled appointments cannot be re-locked', async () => {
        await assertFails(db(env, 'ownerA').ref(`slotLocks/bizA/s1/${date}/1000`).remove());
        await assertSucceeds(cancel('ownerA'));
        await assertFails(db(env, 'cust1').ref(`slotLocks/bizA/s1/${date}/1000`).set('apt1')); // griefing: re-lock a cancelled booking
    });
    test('customers, other tenants and visitors cannot cancel or alter appointments', async () => {
        for (const who of [null, 'cust1', 'cust2', 'ownerB']) await assertFails(cancel(who));
        await assertFails(db(env, 'cust1').ref('appointments/bizA/s1/apt1/status').set('cancelled')); // customer cancellation arrives in phase 7
    });
    test('only closing transitions are allowed and nothing else may change', async () => {
        const o = db(env, 'ownerA');
        await assertFails(o.ref('appointments/bizA/s1/apt1/price').set(1));
        await assertFails(o.ref('appointments/bizA/s1/apt1/start').set('1500'));
        await assertFails(o.ref('appointments/bizA/s1/apt1/customerName').set('X'));
        await assertFails(o.ref('appointments/bizA/s1/apt1/cells/c2').remove());
        await assertFails(o.ref('appointments/bizA/s1/apt1/status').set('booked'));
        await assertFails(o.ref('appointments/bizA/s1/apt1').remove());                       // never deleted
        await assertFails(o.ref('appointments/bizA/s1/apt1/status').set('completed'));        // the anti-spam hold must be released with it
        await assertSucceeds(o.ref().update({ 'appointments/bizA/s1/apt1/status': 'completed', [`customerAppointments/${USERS.cust1}/apt1/status`]: 'completed', [`customerHolds/${USERS.cust1}/bizA/s0`]: null }));
        await assertFails(o.ref('appointments/bizA/s1/apt1/status').set('cancelled'));        // already closed
    });
    test('mirror status can only follow the appointment status', async () => {
        await assertFails(db(env, 'ownerA').ref(`customerAppointments/${USERS.cust1}/apt1/status`).set('cancelled')); // appointment still booked
        await assertFails(db(env, 'cust1').ref(`customerAppointments/${USERS.cust1}/apt1/status`).set('cancelled'));
        await assertFails(db(env, 'cust1').ref(`customerAppointments/${USERS.cust1}/apt1`).remove());
    });
});

describe('reference tables', () => {
    test('public read, admin-only write', async () => {
        await assertSucceeds(db(env).ref('grid').get());
        await assertSucceeds(db(env).ref('calendar/' + TUE()).get());
        for (const who of [null, 'cust1', 'ownerA']) await assertFails(db(env, who).ref('calendar/20990101').set({ wd: '3', day: 1 }));
        await assertSucceeds(db(env, 'admin').ref('calendar/20990101').set({ wd: '3', day: 47482 }));
        await assertFails(db(env, 'admin').ref('calendar/20990102').set({ wd: '9', day: 1 }));
        await assertFails(db(env, 'cust1').ref('grid/0900/min').set(1));
    });
});
