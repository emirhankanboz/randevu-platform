// Phase 11 / fix 1: the platform admin must not be able to reach customer data indirectly.
// Before: an admin could write staffAccounts + businessMembers, pair itself with a staff member and read that member's appointments.
const { test, describe, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { assertFails, assertSucceeds } = require('@firebase/rules-unit-testing');
const { newEnv, db, USERS } = require('./helpers');
const { futureDate, bookingUpdate, seedBookingWorld } = require('./booking-fixtures');

let env;
before(async () => { env = await newEnv(); });
after(async () => { await env.cleanup(); });
const seed = (u) => env.withSecurityRulesDisabled((c) => c.database().ref().update(u));
const dump = async () => { let out; await env.withSecurityRulesDisabled(async (c) => { out = (await c.database().ref().get()).val() || {}; }); return out; };

beforeEach(async () => {
    await env.clearDatabase(); await seedBookingWorld(env);
    await seed({ ...bookingUpdate({ date: futureDate(1), start: '1000', aid: 'a1' }).updates, 'userBusinesses/uid-staff-a/bizA': 'staff' });
});

describe('platform admin cannot link itself to a business', () => {
    test('attack: pair itself with a staff member, become staff, read customer appointments', async () => {
        const admin = db(env, 'admin');
        await assertFails(admin.ref('appointments/bizA/s1').get());                                       // no direct access
        await assertFails(admin.ref().update({ 'staffAccounts/bizA/s2': USERS.admin }));                  // pair an unpaired staff member
        await assertFails(admin.ref().update({                                                            // take over an existing pairing
            'staffAccounts/bizA/s1': USERS.admin, [`businessMembers/bizA/${USERS.admin}`]: { role: 'staff', staffId: 's1' } }));
        await assertFails(admin.ref(`businessMembers/bizA/${USERS.admin}`).set({ role: 'staff', staffId: 's1' }));
        await assertFails(admin.ref(`businessMembers/bizA/${USERS.admin}`).set({ role: 'owner' }));
        await assertFails(admin.ref(`userBusinesses/${USERS.admin}/bizA`).set('staff'));
        await assertFails(admin.ref(`userBusinesses/${USERS.admin}/bizA`).set('owner'));
        await assertFails(admin.ref('appointments/bizA/s1').get());                                       // still nothing
    });

    test('attack: admin rewrites an existing member row or pairing (hijack the staff account)', async () => {
        const admin = db(env, 'admin');
        await assertFails(admin.ref('staffAccounts/bizA/s1').set(USERS.admin));
        await assertFails(admin.ref(`businessMembers/bizA/${USERS.staffA}`).set({ role: 'staff', staffId: 's1', canEditHours: true }));
        await assertFails(admin.ref(`businessMembers/bizA/${USERS.staffA}/canEditHours`).set(true));
    });

    test('attack: admin redirects a public business address (slug) to another business', async () => {
        await assertFails(db(env, 'admin').ref('slugs/salon-a').set('bizB'));
        await assertFails(db(env, 'admin').ref('slugs/brand-new').set('bizB'));
        assert.equal((await dump()).slugs['salon-a'], 'bizA');
    });

    test('admin can still REMOVE linking rows (cleanup of a departed staff account)', async () => {
        await assertSucceeds(db(env, 'admin').ref().update({
            'staffAccounts/bizA/s1': null, [`businessMembers/bizA/${USERS.staffA}`]: null, [`userBusinesses/${USERS.staffA}/bizA`]: null }));
        const d = await dump();
        assert.equal((d.staffAccounts || {}).bizA, undefined);
        assert.equal(((d.businessMembers || {}).bizA || {})[USERS.staffA], undefined);
    });

    test('admin can still remove a slug', async () => {
        await assertSucceeds(db(env, 'admin').ref('slugs/salon-b').remove());
    });

    test('admin keeps its real duties: status, directory, quota release, reference tables', async () => {
        const admin = db(env, 'admin');
        await assertSucceeds(admin.ref('businessStatus/bizA').set('suspended'));
        await assertSucceeds(admin.ref('directory/bizA').remove());
        await assertSucceeds(admin.ref('businessStatus/bizA').set('approved'));
        await assertSucceeds(admin.ref('directory/bizA').set({ name: 'Test Salon salon-a', slug: 'salon-a', city: 'Zonguldak', category: 'berber' }));
        await seed({ 'businessQuota/uid-owner-a/q0': 'bizA' });
        await assertSucceeds(admin.ref('businessQuota/uid-owner-a/q0').remove());
        await assertSucceeds(admin.ref('calendar/20990101').set({ wd: '3', day: 1 }));
    });

    test('admin still cannot forge the owner of a business', async () => {
        await assertFails(db(env, 'admin').ref('businesses/bizA/profile/ownerUid').set(USERS.admin));
    });
});

describe('other roles are unaffected (regression)', () => {
    test('owner still manages members, pairing removal and the reverse index', async () => {
        const o = db(env, 'ownerA');
        await assertSucceeds(o.ref().update({ 'staffAccounts/bizA/s1': null, [`businessMembers/bizA/${USERS.staffA}`]: null, [`userBusinesses/${USERS.staffA}/bizA`]: null }));
    });
    test('a verified user still registers a business and claims a slug; staff still claims an invitation', async () => {
        const reg = (uid, bid, slug) => db(env, uid === 'cust1' ? 'cust1' : 'cust2').ref().update({
            [`businesses/${bid}/profile`]: { name: 'New Salon', slug, city: 'X', category: 'berber', timezone: 'Europe/Istanbul', ownerUid: USERS[uid], createdAt: Date.now() },
            [`businessStatus/${bid}`]: 'pending', [`businessMembers/${bid}/${USERS[uid]}`]: { role: 'owner' }, [`slugs/${slug}`]: bid,
            [`businessQuota/${USERS[uid]}/q0`]: bid, [`userBusinesses/${USERS[uid]}/${bid}`]: 'owner' });
        await assertSucceeds(reg('cust1', 'bizN', 'new-salon'));
        await seed({ 'staffInvites/bizA/s2': { email: 'cust2@test.dev', createdAt: Date.now(), expiresAt: Date.now() + 1e6 } });
        await assertSucceeds(db(env, 'cust2').ref().update({
            [`businessMembers/bizA/${USERS.cust2}`]: { role: 'staff', staffId: 's2' }, 'staffAccounts/bizA/s2': USERS.cust2,
            'staffInvites/bizA/s2': null, [`userBusinesses/${USERS.cust2}/bizA`]: 'staff' }));
    });
});
