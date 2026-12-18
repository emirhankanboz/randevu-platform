// Phase 10 (UX): the booking wizard and the account page save the customer's phone number in the private profile.
// The rules for users/{uid} already existed; these tests pin the behaviour the new UI relies on.
const { test, describe, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { assertFails, assertSucceeds } = require('@firebase/rules-unit-testing');
const { newEnv, db, USERS } = require('./helpers');
const { futureDate, bookingUpdate, seedBookingWorld } = require('./booking-fixtures');

let env;
before(async () => { env = await newEnv(); });
after(async () => { await env.cleanup(); });
const dump = async () => { let out; await env.withSecurityRulesDisabled(async (c) => { out = (await c.database().ref().get()).val() || {}; }); return out; };
const PHONE = '0532 777 66 55';

beforeEach(async () => {
    await env.clearDatabase();
    await seedBookingWorld(env);
    await env.withSecurityRulesDisabled((c) => c.database().ref().update({
        ['users/' + USERS.cust1]: { displayName: 'Ayse Yilmaz', createdAt: 1700000000000 },
        ['users/' + USERS.cust2]: { displayName: 'Mehmet Kaya', createdAt: 1700000000000, phone: '0555 000 99 88' }
    }));
});

describe('saving the phone number in the profile', () => {
    test('the customer adds, changes and removes only the phone; name and creation time stay', async () => {
        const me = db(env, 'cust1').ref('users/' + USERS.cust1);
        await assertSucceeds(me.update({ phone: PHONE }));
        assert.deepEqual((await dump()).users[USERS.cust1], { displayName: 'Ayse Yilmaz', createdAt: 1700000000000, phone: PHONE });
        await assertSucceeds(me.update({ phone: '+90 (532) 111-22-33' }));
        await assertSucceeds(me.update({ displayName: 'Ayse Y.', phone: null }));          // account page: edit name, delete phone
        assert.deepEqual((await dump()).users[USERS.cust1], { displayName: 'Ayse Y.', createdAt: 1700000000000 });
    });

    test('the field is validated: digits, + ( ) space dash, 7-20 characters, string only', async () => {
        const me = db(env, 'cust1').ref('users/' + USERS.cust1 + '/phone');
        for (const bad of ['abc', '12345', '1'.repeat(21), '0532 <script>', '0532;DROP', '', 5325551122, { a: 1 }, true]) await assertFails(me.set(bad));
        for (const good of ['0532 111 22 33', '+905321112233', '(0532)111-2233', '1234567']) await assertSucceeds(me.set(good));
    });

    test('name stays mandatory and unknown fields are rejected', async () => {
        const me = db(env, 'cust1').ref('users/' + USERS.cust1);
        await assertFails(me.update({ displayName: null }));
        await assertFails(me.update({ displayName: '' }));
        await assertFails(me.update({ displayName: 'x'.repeat(61) }));
        await assertFails(me.update({ phone: PHONE, isAdmin: true }));
        await assertFails(me.update({ phone: PHONE, role: 'owner' }));
        await assertFails(me.update({ createdAt: 'yesterday' }));
    });
});

describe('the profile phone is private', () => {
    beforeEach(async () => { await env.withSecurityRulesDisabled((c) => c.database().ref('users/' + USERS.cust1 + '/phone').set(PHONE)); });

    test('nobody but the owner of the profile reads or writes it', async () => {
        for (const who of [null, 'cust2', 'staffA', 'ownerA', 'ownerB', 'admin']) {
            const r = db(env, who).ref('users/' + USERS.cust1);
            await assertFails(r.get());
            await assertFails(r.child('phone').get());
            await assertFails(r.child('phone').set('0500 000 00 00'));
            await assertFails(r.child('phone').remove());
        }
        await assertFails(db(env, 'ownerA').ref('users').get());
        assert.equal((await dump()).users[USERS.cust1].phone, PHONE);
    });

    test('the number never reaches public or other tenants\' nodes', async () => {
        for (const who of [null, 'cust2', 'ownerB']) {
            for (const path of ['directory', 'businesses/bizA/profile', 'businesses/bizA/staff', 'businesses/bizA/services', 'slugs/salon-a', 'businessStatus/bizA']) {
                let text = '';
                try { text = JSON.stringify((await db(env, who).ref(path).get()).val()); } catch (e) { text = ''; }
                assert.ok(!text.includes('777 66 55'), `${path} as ${who}`);
            }
        }
    });
});

describe('profile phone and booking are independent', () => {
    test('a booking may use a different phone than the profile (the wizard lets the customer change it)', async () => {
        await env.withSecurityRulesDisabled((c) => c.database().ref('users/' + USERS.cust1 + '/phone').set(PHONE));
        const b = bookingUpdate({ sid: 's1', uid: USERS.cust1, date: futureDate(1), start: '0900', aid: 'a1', over: { customerPhone: '0500 111 22 33' } });
        await assertSucceeds(db(env, 'cust1').ref().update(b.updates));
        assert.equal((await dump()).users[USERS.cust1].phone, PHONE);              // profile untouched
    });

    test('a booking cannot smuggle a profile change, and an invalid booking phone is still refused', async () => {
        const ok = bookingUpdate({ sid: 's1', uid: USERS.cust1, date: futureDate(1), start: '0900', aid: 'a1' }).updates;
        await assertFails(db(env, 'cust1').ref().update({ ...ok, ['users/' + USERS.cust2 + '/phone']: '0500 000 00 00' }));
        const bad = bookingUpdate({ sid: 's1', uid: USERS.cust1, date: futureDate(1), start: '0900', aid: 'a2', over: { customerPhone: 'not a phone' } });
        await assertFails(db(env, 'cust1').ref().update(bad.updates));
    });

    test('saving the phone together with a booking is allowed (own profile only) and atomic', async () => {
        const b = bookingUpdate({ sid: 's1', uid: USERS.cust1, date: futureDate(1), start: '0900', aid: 'a1' }).updates;
        await assertSucceeds(db(env, 'cust1').ref().update({ ...b, ['users/' + USERS.cust1 + '/phone']: PHONE }));
        const d = await dump();
        assert.equal(d.users[USERS.cust1].phone, PHONE);
        assert.ok(d.appointments.bizA.s1.a1);
    });
});
