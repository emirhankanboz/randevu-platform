import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { ANON, isAnonymised, planErasure, erasureUpdates, leftoverHolds, buildExport } from '../../public/js/privacy.js';

const rules = fs.readFileSync(new URL('../../database.rules.json', import.meta.url), 'utf8');
const item = (o = {}) => ({ id: 'a1', bid: 'bizA', staffId: 's1', status: 'booked', date: '20300101', start: '1000', holdKey: 's0', ...o });

test('the anonymisation constants in the client and in the database rules are identical', () => {
    for (const v of [ANON.uid, ANON.name, ANON.phone]) assert.ok(rules.includes(`=== '${v}'`), v);
    assert.match(ANON.phone, /^[0-9+() -]{7,20}$/);             // must pass the phone rule
    assert.ok(ANON.name.length >= 1 && ANON.name.length <= 60);
});

test('only future bookings are cancelled; started ones and closed ones are just erased; locked ones block', () => {
    const items = [item({ id: 'f' }), item({ id: 'past' }), item({ id: 'done', status: 'completed' }), item({ id: 'gone', status: 'cancelled' }), item({ id: 'late' })];
    const started = (i) => i.id === 'past';
    const locked = (i) => i.id === 'late';
    const p = planErasure(items, { started, locked });
    assert.deepEqual(p.toCancel.map((i) => i.id), ['f']);
    assert.deepEqual(p.blocked.map((i) => i.id), ['late']);
    assert.equal(p.ok, false);
    assert.equal(planErasure(items.slice(0, 4), { started, locked }).ok, true);
});

test('erasure update: anonymises exactly the personal fields, deletes the mirror, frees only a hold that is still ours', () => {
    const u = erasureUpdates({ uid: 'u1', item: item(), holds: { bizA: { s0: 'a1' } } });
    assert.deepEqual(u, {
        'appointments/bizA/s1/a1/customerUid': 'deleted-customer', 'appointments/bizA/s1/a1/customerName': 'Silinen müşteri', 'appointments/bizA/s1/a1/customerPhone': '0000000',
        'customerAppointments/u1/a1': null, 'customerHolds/u1/bizA/s0': null });
    const taken = erasureUpdates({ uid: 'u1', item: item(), holds: { bizA: { s0: 'someone-else-now' } } });
    assert.ok(!('customerHolds/u1/bizA/s0' in taken), 'a hold taken over by a newer booking must not be touched');
    for (const k of Object.keys(u)) assert.ok(!/(status|price|date|start|cells|code|serviceName|durationMin)$/.test(k), 'business record fields stay: ' + k);
});

test('leftover holds of erased appointments are removed, others are not', () => {
    assert.deepEqual(leftoverHolds('u1', { bizA: { s0: 'a1', s1: 'zzz' } }, new Set(['a1'])), { 'customerHolds/u1/bizA/s0': null });
});

test('export contains the account data, nothing about other people', () => {
    const e = buildExport({ user: { email: 'a@b.c', emailVerified: true }, profile: { displayName: 'Ayşe', phone: '0532 111 22 33', createdAt: 1 },
        appointments: [{ businessName: 'Salon', serviceName: 'Saç', staffName: 'Ali', date: '20300101', start: '1000', status: 'booked', price: 10, durationMin: 30, code: 'ABC', customerName: 'Ayşe', customerPhone: '0532 111 22 33', createdAt: 2, customerUid: 'u1', cells: { c0: '1000' } }], now: 0 });
    assert.equal(e.exportedAt, '1970-01-01T00:00:00.000Z');
    assert.equal(e.appointments[0].nameOnRecord, 'Ayşe');
    assert.ok(!JSON.stringify(e).includes('customerUid') && !JSON.stringify(e).includes('"cells"'), 'internal ids stay out');
});

test('isAnonymised recognises erased records', () => {
    assert.equal(isAnonymised({ customerUid: 'deleted-customer' }), true);
    assert.equal(isAnonymised({ customerUid: 'u1' }), false);
    assert.equal(isAnonymised(null), false);
});
