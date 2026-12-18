// Phase 11 / round 2: a customer can erase their personal data (anonymise appointments, delete own copies) without being able to
// harm anyone else's data or the business's records. The update shapes come from the real client module (public/js/privacy.js).
const { test, describe, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { assertFails, assertSucceeds } = require('@firebase/rules-unit-testing');
const { newEnv, db, USERS } = require('./helpers');
const { futureDate, daysFromNow, bookingUpdate, seedBookingWorld } = require('./booking-fixtures');
const { cancelUpdate } = require('./booking-actions');

let env, P;
before(async () => { env = await newEnv(); P = await import(pathToFileURL(path.join(__dirname, '..', '..', 'public', 'js', 'privacy.js')).href); });
after(async () => { await env.cleanup(); });
const seed = (u) => env.withSecurityRulesDisabled((c) => c.database().ref().update(u));
const dump = async () => { let out; await env.withSecurityRulesDisabled(async (c) => { out = (await c.database().ref().get()).val() || {}; }); return out; };
const past = daysFromNow(-3);
const usable = past.slice(0, 4) === String(new Date().getUTCFullYear());
const TUE = () => futureDate(1), WED = () => futureDate(2);
const item = (id, o = {}) => ({ id, bid: 'bizA', staffId: 's1', status: 'booked', holdKey: 's0', ...o });

// cust1: started-but-open booking `open` (hold s0), completed `done`, cancelled `gone`, future booking `fut` (hold s1) ; cust2: one future booking
beforeEach(async () => {
    await env.clearDatabase(); await seedBookingWorld(env);
    if (usable) {
        await seed(bookingUpdate({ date: past, start: '1000', aid: 'open', hold: 's0' }).updates);
        await seed(bookingUpdate({ date: past, start: '1100', aid: 'done', hold: 's2' }).updates);
        await seed({ 'appointments/bizA/s1/done/status': 'completed', [`customerAppointments/${USERS.cust1}/done/status`]: 'completed', [`customerHolds/${USERS.cust1}/bizA/s2`]: null });
        await seed(bookingUpdate({ date: past, start: '1200', aid: 'gone', hold: 's2' }).updates);
        await seed({ 'appointments/bizA/s1/gone/status': 'cancelled', 'appointments/bizA/s1/gone/cancelledBy': 'customer', [`customerAppointments/${USERS.cust1}/gone/status`]: 'cancelled',
            [`customerHolds/${USERS.cust1}/bizA/s2`]: null, [`slotLocks/bizA/s1/${past}/1200`]: null });
    }
    await assertSucceeds(db(env, 'cust1').ref().update(bookingUpdate({ date: TUE(), start: '1000', aid: 'fut', hold: 's1' }).updates));
    await assertSucceeds(db(env, 'cust2').ref().update(bookingUpdate({ uid: USERS.cust2, date: WED(), start: '1000', aid: 'c2', hold: 's0' }).updates));
});
const guard = (t) => { if (!usable) { t.skip('reference calendar starts this January'); return true; } return false; };
const erase = (id, o) => P.erasureUpdates({ uid: USERS.cust1, item: item(id, o), holds: { bizA: { s0: 'open', s1: 'fut' } } });

describe('self-service erasure (what the real client does)', () => {
    test('full run: cancel the future booking, anonymise everything, delete own copies and profile; others and business facts untouched', async (t) => {
        if (guard(t)) return;
        const me = db(env, 'cust1');
        await seed({ [`users/${USERS.cust1}`]: { displayName: 'Ayse', phone: '0532 111 22 33', createdAt: 1 } });
        await assertSucceeds(me.ref().update(cancelUpdate({ aid: 'fut', date: TUE(), cells: ['1000'], hold: 's1' })));           // 1. future booking cancelled (as the client does)
        const holds = (await dump()).customerHolds[USERS.cust1];
        for (const id of ['open', 'done', 'gone', 'fut']) await assertSucceeds(me.ref().update(P.erasureUpdates({ uid: USERS.cust1, item: item(id, { holdKey: id === 'open' ? 's0' : id === 'fut' ? 's1' : 's2' }), holds })));
        await assertSucceeds(me.ref('users/' + USERS.cust1).remove());
        const d = await dump();
        for (const id of ['open', 'done', 'gone', 'fut']) {
            const a = d.appointments.bizA.s1[id];
            assert.equal(a.customerUid, 'deleted-customer'); assert.equal(a.customerName, 'Silinen müşteri'); assert.equal(a.customerPhone, '0000000');
            assert.ok(a.price === 250 && a.date && a.start && a.cells && a.serviceName && a.status, 'business facts remain');
        }
        assert.equal(d.appointments.bizA.s1.done.status, 'completed'); assert.equal(d.appointments.bizA.s1.fut.status, 'cancelled');
        assert.equal(d.customerAppointments && d.customerAppointments[USERS.cust1], undefined);
        assert.equal(d.users && d.users[USERS.cust1], undefined);
        assert.equal(d.customerHolds && d.customerHolds[USERS.cust1] && d.customerHolds[USERS.cust1].bizA && Object.keys(d.customerHolds[USERS.cust1].bizA).length, undefined);
        // nobody can find the person any more, the other customer is untouched
        assert.ok(!JSON.stringify(d).includes('Ayse Yilmaz') || JSON.stringify(d.appointments.bizA.s1.c2).includes('Ayse Yilmaz'), 'only cust2 (same fixture name) may still carry it');
        assert.equal(d.appointments.bizA.s1.c2.customerUid, USERS.cust2);
        assert.ok(d.customerAppointments[USERS.cust2].c2);
        await assertFails(me.ref('appointments/bizA/s1/done').get());
        await assertSucceeds(db(env, 'ownerA').ref('appointments/bizA').get());          // the business still reads its (anonymised) records
    });

    test('the business can still close an anonymised appointment that was still open (no mirror, no hold left)', async (t) => {
        if (guard(t)) return;
        await assertSucceeds(db(env, 'cust1').ref().update(erase('open')));
        await assertSucceeds(db(env, 'ownerA').ref().update({ 'appointments/bizA/s1/open/status': 'completed', 'appointments/bizA/s1/open/updatedAt': Date.now() }));
        assert.equal((await dump()).appointments.bizA.s1.open.status, 'completed');
    });

    test('regression: ordinary cancel / complete of non-erased appointments still demands the mirror', async (t) => {
        if (guard(t)) return;
        await assertFails(db(env, 'ownerA').ref().update({ 'appointments/bizA/s1/open/status': 'completed', [`customerHolds/${USERS.cust1}/bizA/s0`]: null }));
        await assertSucceeds(db(env, 'ownerA').ref().update({ 'appointments/bizA/s1/open/status': 'completed', [`customerAppointments/${USERS.cust1}/open/status`]: 'completed', [`customerHolds/${USERS.cust1}/bizA/s0`]: null }));
    });
});

describe('attacks on erasure', () => {
    test('another customer, the business, a staff member, the admin or a visitor cannot anonymise someone else\'s appointment', async (t) => {
        if (guard(t)) return;
        for (const who of ['cust2', 'ownerA', 'staffA', 'ownerB', 'admin', null]) await assertFails(db(env, who).ref().update(erase('done', { holdKey: 's2' })));
        assert.equal((await dump()).appointments.bizA.s1.done.customerUid, USERS.cust1);
    });

    test('a future booking cannot be anonymised or its mirror deleted (it must be cancelled first)', async (t) => {
        if (guard(t)) return;
        await assertFails(db(env, 'cust1').ref().update(erase('fut', { holdKey: 's1' })));
        await assertFails(db(env, 'cust1').ref(`appointments/bizA/s1/fut`).update({ customerUid: 'deleted-customer', customerName: 'Silinen müşteri', customerPhone: '0000000' }));
        await assertFails(db(env, 'cust1').ref(`customerAppointments/${USERS.cust1}/fut`).remove());
        await assertFails(db(env, 'cust1').ref(`customerHolds/${USERS.cust1}/bizA/s1`).remove());
    });

    test('only the exact anonymisation is allowed: no partial erase, other names, other fields, status or time changes', async (t) => {
        if (guard(t)) return;
        const me = db(env, 'cust1'), base = 'appointments/bizA/s1/done';
        const exact = { customerUid: 'deleted-customer', customerName: 'Silinen müşteri', customerPhone: '0000000' };
        for (const bad of [{ customerName: 'Silinen müşteri' }, { customerUid: 'deleted-customer' }, { ...exact, customerName: 'Hacker' }, { ...exact, customerPhone: '0532 000 00 00' },
            { ...exact, price: 0 }, { ...exact, status: 'booked' }, { ...exact, date: TUE() }, { ...exact, serviceName: 'x' }, { ...exact, customerUid: USERS.cust2 }, { customerName: 'Ayse (edited)' }])
            await assertFails(me.ref(base).update(bad));
        await assertSucceeds(me.ref(base).update(exact));
        assert.equal((await dump()).appointments.bizA.s1.done.customerName, 'Silinen müşteri');
    });

    test('the cancel window cannot be dodged: a started booking can be erased but not cancelled, rescheduled or edited by the customer', async (t) => {
        if (guard(t)) return;
        await assertFails(db(env, 'cust1').ref().update(cancelUpdate({ aid: 'open', date: past, cells: ['1000'], hold: 's0' })));
        await assertFails(db(env, 'cust1').ref('appointments/bizA/s1/open/status').set('cancelled'));
        await assertFails(db(env, 'cust1').ref('appointments/bizA/s1/open/endKey').set('1200'));
        await assertSucceeds(db(env, 'cust1').ref().update(erase('open')));
    });

    test('after erasure nobody (not even the former customer) can re-attach or restore the record', async (t) => {
        if (guard(t)) return;
        await assertSucceeds(db(env, 'cust1').ref().update(erase('done', { holdKey: 's2' })));
        for (const who of ['cust1', 'cust2']) await assertFails(db(env, who).ref('appointments/bizA/s1/done').update({ customerUid: USERS[who], customerName: 'Ayse', customerPhone: '0532 111 22 33' }));
        await assertFails(db(env, 'cust1').ref(`customerAppointments/${USERS.cust1}/done`).set({ bid: 'bizA', staffId: 's1' }));
    });

    test('mirrors, holds and profiles of other people cannot be deleted', async (t) => {
        if (guard(t)) return;
        await assertFails(db(env, 'cust1').ref(`customerAppointments/${USERS.cust2}/c2`).remove());
        await assertFails(db(env, 'cust2').ref(`customerAppointments/${USERS.cust1}/done`).remove());
        await assertFails(db(env, 'ownerA').ref(`customerAppointments/${USERS.cust1}/done`).remove());
        await assertFails(db(env, 'cust1').ref(`customerHolds/${USERS.cust2}/bizA/s0`).remove());
        await assertFails(db(env, null).ref(`customerAppointments/${USERS.cust1}/done`).remove());
        await seed({ [`users/${USERS.cust1}`]: { displayName: 'Ayse', createdAt: 1 } });
        await assertFails(db(env, 'cust2').ref('users/' + USERS.cust1).remove());
        await assertFails(db(env, 'ownerA').ref('users/' + USERS.cust1).remove());
        await assertFails(db(env, 'admin').ref('users/' + USERS.cust1).remove());
        await assertFails(db(env, null).ref('users/' + USERS.cust1).remove());
        assert.ok((await dump()).customerAppointments[USERS.cust2].c2);
    });

    test('erasing cannot be used to take or free someone else\'s slot or hold', async (t) => {
        if (guard(t)) return;
        await assertFails(db(env, 'cust1').ref(`slotLocks/bizA/s1/${WED()}/1000`).remove());              // cust2's lock
        await assertFails(db(env, 'cust1').ref().update({ [`customerHolds/${USERS.cust1}/bizA/s1`]: null }));   // hold of a future, still-booked appointment
    });
});
