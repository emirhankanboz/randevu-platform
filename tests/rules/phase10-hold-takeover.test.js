// Phase 10 (UX): closing an appointment whose anti-spam hold was meanwhile taken over by a newer booking.
// A booked appointment that already started frees its hold slot for a newer booking (see phase 9). If the business
// later cancels/completes the old one, it must NOT touch the hold (it now belongs to the new booking) - and the
// client therefore retries without the hold path when the first attempt is refused.
const { test, describe, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { assertFails, assertSucceeds } = require('@firebase/rules-unit-testing');
const { newEnv, db, USERS } = require('./helpers');
const { futureDate, daysFromNow, bookingUpdate, seedBookingWorld } = require('./booking-fixtures');
const { cancelUpdate, violations } = require('./booking-actions');

let env;
before(async () => { env = await newEnv(); });
after(async () => { await env.cleanup(); });
const seedMany = (u) => env.withSecurityRulesDisabled((c) => c.database().ref().update(u));
const dump = async () => { let out; await env.withSecurityRulesDisabled(async (c) => { out = (await c.database().ref().get()).val() || {}; }); return out; };

const past = daysFromNow(-3);
const usable = past.slice(0, 4) === String(new Date().getUTCFullYear());
const TUE = () => futureDate(1);

beforeEach(async () => {
    await env.clearDatabase(); await seedBookingWorld(env);
    if (!usable) return;
    await seedMany(bookingUpdate({ date: past, start: '1000', aid: 'old', hold: 's0' }).updates);          // started, still "booked"
    await seedMany(bookingUpdate({ date: past, start: '1100', aid: 'old1', hold: 's1' }).updates);
    await seedMany(bookingUpdate({ date: past, start: '1200', aid: 'old2', hold: 's2' }).updates);
    await assertSucceeds(db(env, 'cust1').ref().update(bookingUpdate({ date: TUE(), start: '1000', aid: 'fresh', hold: 's0' }).updates));   // takes over s0
});

describe('closing an old appointment after its hold was taken over', () => {
    test('the hold now belongs to the new booking', async (t) => {
        if (!usable) return t.skip('reference calendar starts this January');
        assert.equal((await dump()).customerHolds[USERS.cust1].bizA.s0, 'fresh');
    });

    test('nulling the hold is refused (it is not the old appointment\'s any more); closing without it works', async (t) => {
        if (!usable) return t.skip('reference calendar starts this January');
        const withHold = cancelUpdate({ aid: 'old', date: past, cells: ['1000'], hold: 's0', by: 'business' });
        await assertFails(db(env, 'ownerA').ref().update(withHold));                           // the client's first attempt
        const { [`customerHolds/${USERS.cust1}/bizA/s0`]: _drop, ...withoutHold } = withHold;
        await assertSucceeds(db(env, 'ownerA').ref().update(withoutHold));                      // the client's retry
        const d = await dump();
        assert.equal(d.appointments.bizA.s1.old.status, 'cancelled');
        assert.equal(d.customerHolds[USERS.cust1].bizA.s0, 'fresh');                            // new booking keeps its hold
        assert.deepEqual(violations(d), []);
    });

    test('completing works the same way', async (t) => {
        if (!usable) return t.skip('reference calendar starts this January');
        const done = { 'appointments/bizA/s1/old/status': 'completed', [`customerAppointments/${USERS.cust1}/old/status`]: 'completed' };
        await assertFails(db(env, 'ownerA').ref().update({ ...done, [`customerHolds/${USERS.cust1}/bizA/s0`]: null }));
        await assertSucceeds(db(env, 'ownerA').ref().update(done));
        assert.equal((await dump()).customerHolds[USERS.cust1].bizA.s0, 'fresh');
    });

    test('closing an old appointment that still owns its hold must release it', async (t) => {
        if (!usable) return t.skip('reference calendar starts this January');
        const done = { 'appointments/bizA/s1/old1/status': 'completed', [`customerAppointments/${USERS.cust1}/old1/status`]: 'completed' };
        await assertFails(db(env, 'ownerA').ref().update(done));                                // hold s1 is still old1's
        await assertSucceeds(db(env, 'ownerA').ref().update({ ...done, [`customerHolds/${USERS.cust1}/bizA/s1`]: null }));
    });

    test('a stranger cannot clear someone else\'s hold this way', async (t) => {
        if (!usable) return t.skip('reference calendar starts this January');
        await assertFails(db(env, 'cust2').ref(`customerHolds/${USERS.cust1}/bizA/s0`).remove());
        await assertFails(db(env, 'ownerB').ref(`customerHolds/${USERS.cust1}/bizA/s0`).remove());
    });
});
