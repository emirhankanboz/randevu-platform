const { test, describe, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { assertFails, assertSucceeds } = require('@firebase/rules-unit-testing');
const { newEnv, db, USERS } = require('./helpers');
const { futureDate, daysFromNow, bookingUpdate, seedBookingWorld, allDays } = require('./booking-fixtures');
const { cancelUpdate, rescheduleUpdate, violations } = require('./booking-actions');

let env;
before(async () => { env = await newEnv(); });
after(async () => { await env.cleanup(); });

const TUE = () => futureDate(1), WED = () => futureDate(2), MON = () => futureDate(0), SUN = () => futureDate(6);
const V2 = { id: 'v2', name: 'Sac + Sakal', price: 400, durationMin: 90 };
const seed = (path, val) => env.withSecurityRulesDisabled(c => c.database().ref(path).set(val));
const dump = async () => { let out; await env.withSecurityRulesDisabled(async (c) => { out = (await c.database().ref().get()).val() || {}; }); return out; };
const book = (who, params) => db(env, who).ref().update(bookingUpdate(params).updates);
const assertConsistent = async () => assert.deepEqual(violations(await dump()), []);

let date, old;
beforeEach(async () => {
    await env.clearDatabase(); await seedBookingWorld(env);
    date = TUE();
    await assertSucceeds(book('cust1', { date, start: '1000', count: 3, svc: V2, aid: 'apt1' }));   // 10:00-11:30, cells 1000 1030 1100
    old = { date, cells: ['1000', '1030', '1100'] };
});
const resched = (who, p) => db(env, who).ref().update(rescheduleUpdate({ old, ...p }).updates);
const cancel = (who, p = {}) => db(env, who).ref().update(cancelUpdate({ date, cells: old.cells, ...p }));

describe('customer cancellation', () => {
    test('customer cancels own appointment: locks freed, mirror in sync, slot bookable again', async () => {
        await assertSucceeds(cancel('cust1'));
        const v = await dump();
        assert.equal(v.appointments.bizA.s1.apt1.status, 'cancelled');
        assert.equal(v.appointments.bizA.s1.apt1.cancelledBy, 'customer');
        assert.equal(v.customerAppointments[USERS.cust1].apt1.status, 'cancelled');
        assert.equal(v.slotLocks, undefined);
        await assertConsistent();
        await assertSucceeds(book('cust2', { date, start: '1000', count: 3, svc: V2, aid: 'apt2', uid: USERS.cust2 }));
    });
    test('cancellation must be labelled correctly and release EVERY lock', async () => {
        await assertFails(cancel('cust1', { by: 'business' }));
        await assertFails(cancel('cust1', { omitLocks: ['1100'] }));                       // would leave an orphan lock
        await assertFails(cancel('cust1', { extra: { 'appointments/bizA/s1/apt1/cancelledBy': null } }));
        await assertConsistent();
    });
    test('partial and sneaky edits are rejected', async () => {
        const c = db(env, 'cust1');
        await assertFails(c.ref('appointments/bizA/s1/apt1/status').set('completed'));        // customers cannot complete
        await assertFails(c.ref('appointments/bizA/s1/apt1/price').set(0));
        await assertFails(c.ref('appointments/bizA/s1/apt1/customerName').set('X'));
        await assertFails(c.ref('appointments/bizA/s1/apt1').remove());
        await assertFails(c.ref(`customerAppointments/${USERS.cust1}/apt1/status`).set('cancelled')); // mirror alone cannot diverge
        await assertConsistent();
    });
    test('nobody else can cancel it: other customers, visitors, other tenants', async () => {
        for (const who of [null, 'cust2', 'ownerB']) await assertFails(cancel(who, { by: who === 'ownerB' ? 'business' : 'customer' }));
        await seed('businessMembers/bizB/' + USERS.cust2, { role: 'staff', staffId: 'sB' });
        await assertFails(cancel('cust2', { by: 'business' }));
        await assertConsistent();
    });
    test('a cancelled appointment cannot be cancelled twice or re-activated', async () => {
        await assertSucceeds(cancel('cust1'));
        await assertFails(cancel('cust1'));
        await assertFails(db(env, 'ownerA').ref('appointments/bizA/s1/apt1/status').set('booked'));
        await assertFails(db(env, 'cust1').ref(`slotLocks/bizA/s1/${date}/1000`).set('apt1'));
    });
    test('cancel window: customers blocked inside it, business never', async () => {
        await seed('businesses/bizA/settings/cancelWindowHours', 168);          // appointment is < 7 days away
        await assertFails(cancel('cust1'));
        await assertSucceeds(cancel('ownerA', { by: 'business' }));             // the business is not bound by the window
        await assertConsistent();
    });
    test('cancel window respected at the boundary (hours before start)', async () => {
        await seed('businesses/bizA/settings/cancelWindowHours', 1);
        await assertSucceeds(cancel('cust1'));                                  // days away: fine
    });
});

describe('customer rescheduling', () => {
    test('moves to another day: new cells locked, old released, mirror synced, counter incremented', async () => {
        const target = WED();
        await assertSucceeds(resched('cust1', { date: target, start: '1400' }));
        const v = await dump();
        assert.equal(v.appointments.bizA.s1.apt1.date, target);
        assert.equal(v.appointments.bizA.s1.apt1.rescheduleCount, 1);
        assert.deepEqual(Object.keys(v.slotLocks.bizA.s1[target]).sort(), ['1400', '1430', '1500']);
        assert.equal(v.slotLocks.bizA.s1[date], undefined);
        assert.equal(v.customerAppointments[USERS.cust1].apt1.start, '1400');
        await assertConsistent();
    });
    test('moves within the same day, including overlapping its own old cells', async () => {
        await assertSucceeds(resched('cust1', { date, start: '1030' }));                    // 10:30-12:00 overlaps 10:30 & 11:00
        let v = await dump();
        assert.deepEqual(Object.keys(v.slotLocks.bizA.s1[date]).sort(), ['1030', '1100', '1130']);
        await assertConsistent();
        await assertSucceeds(resched('cust1', { old: { date, cells: ['1030', '1100', '1130'] }, date, start: '0900', rescheduleCount: 2 }));
        v = await dump();
        assert.deepEqual(Object.keys(v.slotLocks.bizA.s1[date]).sort(), ['0900', '0930', '1000']);
        await assertConsistent();
    });
    test('the vacated time becomes bookable by someone else', async () => {
        await assertSucceeds(resched('cust1', { date: WED(), start: '1400' }));
        await assertSucceeds(book('cust2', { date, start: '1000', count: 3, svc: V2, aid: 'apt2', uid: USERS.cust2 }));
        await assertConsistent();
    });
    test('target time already taken: the old appointment and ALL its locks stay untouched', async () => {
        const target = WED();
        await assertSucceeds(book('cust2', { date: target, start: '1430', aid: 'apt2', uid: USERS.cust2 }));   // blocks the middle cell
        const before = await dump();
        await assertFails(resched('cust1', { date: target, start: '1400' }));                // 14:00-15:30 hits 14:30
        await assertFails(resched('cust1', { date: target, start: '1430' }));                // starts on the taken cell
        assert.deepEqual(await dump(), before);                                              // nothing changed at all
        await assertConsistent();
    });
    test('cannot reschedule into the partially overlapping time of ANOTHER appointment (same day)', async () => {
        await assertSucceeds(book('cust2', { date, start: '1200', aid: 'apt2', uid: USERS.cust2 }));         // 12:00
        const before = await dump();
        await assertFails(resched('cust1', { date, start: '1130' }));                        // 11:30-13:00 overlaps 12:00
        assert.deepEqual(await dump(), before);
        await assertSucceeds(resched('cust1', { date, start: '1030' }));                     // 10:30-12:00 is fine
    });
    test('stale locks must be released and new ones must exist', async () => {
        await assertFails(resched('cust1', { date: WED(), start: '1400', keepOldLocks: true }));        // old locks left behind
        await assertFails(resched('cust1', { date: WED(), start: '1400', skipNewLocks: ['1500'] }));    // new cell not locked
        await assertConsistent();
    });
    test('schedule rules apply to the new time (hours, break, time off, past, horizon, closed day, grid)', async () => {
        await assertFails(resched('cust1', { date: WED(), start: '0830' }));
        await assertFails(resched('cust1', { date: WED(), start: '1730' }));                // 90 min runs past closing
        await assertFails(resched('cust1', { date: MON(), start: '1130' }));                // runs into the Monday lunch break
        await assertFails(resched('cust1', { date: SUN(), start: '1000' }));
        await assertFails(resched('cust1', { date: daysFromNow(-1), start: '1000' }));
        await assertFails(resched('cust1', { date: daysFromNow(90), start: '1000' }));
        await assertFails(resched('cust1', { date: WED(), start: '1015' }));
        await seed(`businesses/bizA/timeOff/s1/${WED()}`, { t0: { from: '14:00', to: '16:00' } });
        await assertFails(resched('cust1', { date: WED(), start: '1400' }));
        await assertSucceeds(resched('cust1', { date: WED(), start: '1600' }));
        await assertConsistent();
    });
    test('service, staff, price and customer data are immutable; the number of cells must still fit the service', async () => {
        const t = { date: WED(), start: '1400' };
        await assertFails(resched('cust1', { ...t, over: { price: 1 } }));
        await assertFails(resched('cust1', { ...t, over: { serviceName: 'Other' } }));
        await assertFails(resched('cust1', { ...t, over: { customerUid: USERS.cust2 } }));
        await assertFails(resched('cust1', { ...t, over: { customerName: 'Mallory' } }));
        await assertFails(resched('cust1', { ...t, over: { code: 'ZZZZZZZZZZ' } }));
        await assertFails(resched('cust1', { ...t, count: 1 }));                            // 90 min service squeezed into 1 cell
        await assertFails(resched('cust1', { ...t, over: { status: 'completed' } }));
        await assertConsistent();
    });
    test('reschedule counter must increase by exactly one; customers get at most 3', async () => {
        await assertFails(resched('cust1', { date: WED(), start: '1400', rescheduleCount: 0 }));
        await assertFails(resched('cust1', { date: WED(), start: '1400', rescheduleCount: 5 }));
        let cur = old;
        for (let i = 1; i <= 3; i++) {
            const start = ['1400', '1500', '1600'][i - 1];
            await assertSucceeds(resched('cust1', { old: cur, date: WED(), start, rescheduleCount: i }));
            cur = { date: WED(), cells: rescheduleUpdate({ old: cur, date: WED(), start, rescheduleCount: i }).cells };
        }
        await assertFails(resched('cust1', { old: cur, date: WED(), start: '0900', rescheduleCount: 4 }));
        await assertSucceeds(db(env, 'ownerA').ref().update(rescheduleUpdate({ old: cur, date: WED(), start: '0900', rescheduleCount: 4 }).updates)); // business is not limited
        await assertConsistent();
    });
    test('reschedule window: customers blocked inside it, business allowed', async () => {
        await seed('businesses/bizA/settings/cancelWindowHours', 168);
        await assertFails(resched('cust1', { date: WED(), start: '1400' }));
        await assertSucceeds(resched('ownerA', { date: WED(), start: '1400' }));
        await assertConsistent();
    });
    test('inactive staff / deactivated service / suspended business block rescheduling', async () => {
        for (const [path, val] of [['businesses/bizA/staff/s1/active', false], ['businesses/bizA/services/v2/active', false], ['businessStatus/bizA', 'suspended']]) {
            const prev = (await dump()); await seed(path, val);
            await assertFails(resched('cust1', { date: WED(), start: '1400' }));
            await env.clearDatabase(); await env.withSecurityRulesDisabled(c => c.database().ref().set(prev));
        }
    });
    test('other customers, visitors and other tenants cannot reschedule', async () => {
        for (const who of [null, 'cust2', 'ownerB']) await assertFails(resched(who, { date: WED(), start: '1400' }));
        await assertConsistent();
    });
    test('a closed appointment cannot be rescheduled', async () => {
        await assertSucceeds(cancel('cust1'));
        await assertFails(resched('cust1', { date: WED(), start: '1400' }));
        await assertConsistent();
    });
    test('stealing another customer\'s cells through a reschedule is impossible', async () => {
        await assertSucceeds(book('cust2', { date: WED(), start: '1400', aid: 'apt2', uid: USERS.cust2 }));
        const before = await dump();
        const { updates } = rescheduleUpdate({ old, date: WED(), start: '1400' });
        updates[`slotLocks/bizA/s1/${WED()}/1400`] = 'apt1';                                     // overwrite cust2's lock
        await assertFails(db(env, 'cust1').ref().update(updates));
        assert.deepEqual(await dump(), before);
    });
});

describe('business manages appointments', () => {
    test('owner and the staff member reschedule; the customer view follows', async () => {
        await assertSucceeds(resched('ownerA', { date: WED(), start: '1400' }));
        await assertSucceeds(resched('staffA', { old: { date: WED(), cells: ['1400', '1430', '1500'] }, date: WED(), start: '1600', rescheduleCount: 2 }));
        const v = await dump();
        assert.equal(v.customerAppointments[USERS.cust1].apt1.start, '1600');
        await assertConsistent();
    });
    test('business cancellation is labelled as business and frees the locks', async () => {
        await assertSucceeds(cancel('staffA', { by: 'business' }));
        await assertFails(cancel('ownerA', { by: 'customer' }));      // (already cancelled anyway)
        await assertConsistent();
    });
    test('another business cannot reschedule or cancel', async () => {
        await assertFails(resched('ownerB', { date: WED(), start: '1400' }));
        await assertFails(cancel('ownerB', { by: 'business' }));
    });
});

describe('concurrency', () => {
    test('two customers moving different appointments to the same slot: exactly one wins', async () => {
        await assertSucceeds(book('cust2', { date, start: '1500', aid: 'apt2', uid: USERS.cust2 }));
        const old2 = { date, cells: ['1500'] };
        const results = await Promise.allSettled([
            db(env, 'cust1').ref().update(rescheduleUpdate({ old, date: WED(), start: '1400', count: 3 }).updates),
            db(env, 'cust2').ref().update(rescheduleUpdate({ old: old2, aid: 'apt2', uid: USERS.cust2, date: WED(), start: '1400', count: 1 }).updates)
        ]);
        assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
        await assertConsistent();
    });
    test('reschedule racing a brand-new booking for the target: no double booking', async () => {
        const results = await Promise.allSettled([
            db(env, 'cust1').ref().update(rescheduleUpdate({ old, date: WED(), start: '1400' }).updates),
            book('cust2', { date: WED(), start: '1430', aid: 'apt2', uid: USERS.cust2 })
        ]);
        assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
        await assertConsistent();
    });
    test('cancel racing a reschedule of the same appointment: consistent either way', async () => {
        const results = await Promise.allSettled([
            cancel('cust1'),
            db(env, 'cust1').ref().update(rescheduleUpdate({ old, date: WED(), start: '1400' }).updates)
        ]);
        assert.ok(results.filter(r => r.status === 'fulfilled').length >= 1);
        await assertConsistent();
    });
    test('double cancel (customer + owner at the same time): exactly one succeeds', async () => {
        const results = await Promise.allSettled([cancel('cust1'), cancel('ownerA', { by: 'business' })]);
        assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
        await assertConsistent();
    });
    test('cancel freeing a slot while another customer books it at the same moment', async () => {
        const results = await Promise.allSettled([
            cancel('cust1'),
            book('cust2', { date, start: '1000', count: 3, svc: V2, aid: 'apt2', uid: USERS.cust2 })
        ]);
        assert.ok(results[0].status === 'fulfilled');                  // cancellation always works
        await assertConsistent();                                      // whichever order: never a lock without a booked appointment
    });
    test('many parallel reschedules to overlapping targets never corrupt the schedule', async () => {
        const ids = ['b1', 'b2', 'b3', 'b4'];
        for (const [i, id] of ids.entries())
            await assertSucceeds(book(i === 3 ? 'cust1' : 'cust2', { date: WED(), start: ['0900', '1000', '1100', '1500'][i], aid: id, uid: i === 3 ? USERS.cust1 : USERS.cust2 }));
        const olds = { b1: ['0900'], b2: ['1000'], b3: ['1100'], b4: ['1500'] };
        const targets = { b1: '1000', b2: '1100', b3: '0900', b4: '1000' };      // a rotation plus a collision
        await Promise.allSettled(ids.map(id => db(env, id === 'b4' ? 'cust1' : 'cust2').ref().update(rescheduleUpdate({
            old: { date: WED(), cells: olds[id] }, aid: id, uid: id === 'b4' ? USERS.cust1 : USERS.cust2, date: WED(), start: targets[id], count: 1 }).updates)));
        await assertConsistent();
    });
});
