// Phase 11 / fix 3: the customer's mirror (customerAppointments) must stay in step with the appointment on reschedule and close.
// Before: a reschedule could leave the mirror at its old (later "past") time, which made an active appointment look over and let
// its anti-spam hold be taken over -> more than 3 active bookings per customer and business.
const { test, describe, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { assertFails, assertSucceeds } = require('@firebase/rules-unit-testing');
const { newEnv, db, USERS } = require('./helpers');
const { futureDate, daysFromNow, bookingUpdate, seedBookingWorld } = require('./booking-fixtures');
const { cancelUpdate, rescheduleUpdate, violations } = require('./booking-actions');

let env;
before(async () => { env = await newEnv(); });
after(async () => { await env.cleanup(); });
const seed = (u) => env.withSecurityRulesDisabled((c) => c.database().ref().update(u));
const dump = async () => { let out; await env.withSecurityRulesDisabled(async (c) => { out = (await c.database().ref().get()).val() || {}; }); return out; };
const TUE = () => futureDate(1), WED = () => futureDate(2), THU = () => futureDate(3);
const book = (who, o) => db(env, who).ref().update(bookingUpdate({ uid: USERS[who], ...o }).updates);
const withoutMirror = (u) => Object.fromEntries(Object.entries(u).filter(([k]) => !k.startsWith('customerAppointments/')));

beforeEach(async () => { await env.clearDatabase(); await seedBookingWorld(env); await assertSucceeds(book('cust1', { date: TUE(), start: '1000', aid: 'a1', hold: 's0' })); });
const OLD = () => ({ date: TUE(), cells: ['1000'] });

describe('reschedule must carry the mirror along', () => {
    test('attack: customer reschedules but leaves the mirror at the old time -> refused, nothing changes', async () => {
        const r = rescheduleUpdate({ aid: 'a1', old: OLD(), date: THU(), start: '1000' });
        await assertFails(db(env, 'cust1').ref().update(withoutMirror(r.updates)));
        const d = await dump();
        assert.equal(d.appointments.bizA.s1.a1.date, TUE());
        assert.deepEqual(violations(d), []);
    });

    test('attack: the business reschedules without touching the mirror -> refused', async () => {
        await assertFails(db(env, 'ownerA').ref().update(withoutMirror(rescheduleUpdate({ aid: 'a1', old: OLD(), date: THU(), start: '1000' }).updates)));
        await assertFails(db(env, 'staffA').ref().update(withoutMirror(rescheduleUpdate({ aid: 'a1', old: OLD(), date: THU(), start: '1000' }).updates)));
    });

    test('attack: mirror moved to a different time than the appointment, or only the date/only the start moved -> refused', async () => {
        const r = rescheduleUpdate({ aid: 'a1', old: OLD(), date: THU(), start: '1000' });
        for (const bad of [{ [`customerAppointments/${USERS.cust1}/a1/start`]: '1100' }, { [`customerAppointments/${USERS.cust1}/a1/date`]: WED() }]) {
            await assertFails(db(env, 'cust1').ref().update({ ...r.updates, ...bad }));
        }
        const onlyDate = { ...r.updates }; delete onlyDate[`customerAppointments/${USERS.cust1}/a1/start`];
        await assertSucceeds(db(env, 'cust1').ref().update(onlyDate));     // start is unchanged (same 10:00), so date alone is consistent
    });

    test('attack: stale mirror can no longer be produced, so a 4th active booking is refused', async () => {
        await assertSucceeds(book('cust1', { date: WED(), start: '1000', aid: 'a2', hold: 's1' }));
        await assertSucceeds(book('cust1', { date: THU(), start: '1000', aid: 'a3', hold: 's2' }));
        await assertFails(db(env, 'cust1').ref().update(withoutMirror(rescheduleUpdate({ aid: 'a1', old: OLD(), date: futureDate(4), start: '1000' }).updates)));
        await assertFails(book('cust1', { date: futureDate(4), start: '1100', aid: 'a4', hold: 's0' }));       // all three holds are active
        await assertFails(book('cust1', { date: futureDate(4), start: '1100', aid: 'a5', hold: 's1' }));
    });

    test('regression: a proper reschedule (appointment + mirror + locks) works, up to 3 times, and stays consistent', async () => {
        let cur = OLD();
        for (const [i, d, st] of [[1, WED(), '1400'], [2, THU(), '1400'], [3, WED(), '1500']]) {
            await assertSucceeds(db(env, 'cust1').ref().update(rescheduleUpdate({ aid: 'a1', old: cur, date: d, start: st, rescheduleCount: i }).updates));
            cur = { date: d, cells: [st] };
        }
        await assertFails(db(env, 'cust1').ref().update(rescheduleUpdate({ aid: 'a1', old: cur, date: THU(), start: '1500', rescheduleCount: 4 }).updates));
        assert.deepEqual(violations(await dump()), []);
    });

    test('regression: the business can reschedule with the mirror', async () => {
        await assertSucceeds(db(env, 'ownerA').ref().update(rescheduleUpdate({ aid: 'a1', old: OLD(), date: WED(), start: '1100' }).updates));
        assert.deepEqual(violations(await dump()), []);
    });
});

describe('closing must carry the mirror along', () => {
    test('attack: cancelling / completing without the mirror status -> refused (also when the hold was already taken over)', async () => {
        const cancel = cancelUpdate({ aid: 'a1', date: TUE(), cells: ['1000'], hold: 's0' });
        const noMirror = withoutMirror(cancel);
        await assertFails(db(env, 'cust1').ref().update(noMirror));
        await assertFails(db(env, 'ownerA').ref().update({ ...withoutMirror(cancelUpdate({ aid: 'a1', date: TUE(), cells: ['1000'], hold: 's0', by: 'business' })) }));
        // the hold is taken over by a newer booking (phase 10): closing without the hold path must STILL update the mirror
        const past = daysFromNow(-3);
        if (past.slice(0, 4) === String(new Date().getUTCFullYear())) {
            await seed(bookingUpdate({ date: past, start: '1000', aid: 'old', hold: 's1' }).updates);
            await assertSucceeds(book('cust1', { date: WED(), start: '1000', aid: 'fresh', hold: 's1' }));
            const { [`customerHolds/${USERS.cust1}/bizA/s1`]: _h, ...closeOld } = cancelUpdate({ aid: 'old', date: past, cells: ['1000'], hold: 's1', by: 'business' });
            await assertFails(db(env, 'ownerA').ref().update(withoutMirror(closeOld)));
            await assertSucceeds(db(env, 'ownerA').ref().update(closeOld));
        }
        const done = { 'appointments/bizA/s1/a1/status': 'completed' };
        await assertFails(db(env, 'ownerA').ref().update({ ...done, [`customerHolds/${USERS.cust1}/bizA/s0`]: null }));
        await assertSucceeds(db(env, 'ownerA').ref().update({ ...done, [`customerAppointments/${USERS.cust1}/a1/status`]: 'completed', [`customerHolds/${USERS.cust1}/bizA/s0`]: null }));
    });

    test('regression: customer and owner cancellations (appointment + mirror + locks + hold) still work, freeing the hold', async () => {
        await assertSucceeds(db(env, 'cust1').ref().update(cancelUpdate({ aid: 'a1', date: TUE(), cells: ['1000'], hold: 's0' })));
        assert.deepEqual(violations(await dump()), []);
        await assertSucceeds(book('cust1', { date: TUE(), start: '1000', aid: 'a1b', hold: 's0' }));
        await assertSucceeds(db(env, 'ownerA').ref().update(cancelUpdate({ aid: 'a1b', date: TUE(), cells: ['1000'], hold: 's0', by: 'business' })));
        assert.deepEqual(violations(await dump()), []);
    });
});

describe('active booking limit (3 per customer and business)', () => {
    test('a 4th active booking is refused; freeing one hold (cancel) makes room; other customers are independent', async () => {
        await assertSucceeds(book('cust1', { date: WED(), start: '1000', aid: 'a2', hold: 's1' }));
        await assertSucceeds(book('cust1', { date: THU(), start: '1000', aid: 'a3', hold: 's2' }));
        await assertFails(book('cust1', { date: futureDate(4), start: '1000', aid: 'a4', hold: 's0' }));
        await assertFails(book('cust1', { date: futureDate(4), start: '1000', aid: 'a4', hold: 's1' }));
        await assertSucceeds(book('cust2', { date: futureDate(4), start: '1000', aid: 'c2a', hold: 's0' }));
        await assertSucceeds(db(env, 'cust1').ref().update(cancelUpdate({ aid: 'a2', date: WED(), cells: ['1000'], hold: 's1' })));
        await assertSucceeds(book('cust1', { date: futureDate(4), start: '1100', aid: 'a4', hold: 's1' }));
        assert.deepEqual(violations(await dump()), []);
    });
});
