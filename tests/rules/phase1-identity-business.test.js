const { test, describe, before, after, beforeEach } = require('node:test');
const { assertFails, assertSucceeds } = require('@firebase/rules-unit-testing');
const { newEnv, db, USERS, profile, seedBusiness, seedAdmin } = require('./helpers');

let env;
before(async () => { env = await newEnv(); });
after(async () => { await env.cleanup(); });
beforeEach(async () => { await env.clearDatabase(); await seedAdmin(env); });

// atomic registration update, exactly what the client will send
function registration(uid, bid, slug, over = {}) {
    const u = {};
    u[`businesses/${bid}/profile`] = profile(uid, slug, over.profile);
    u[`businessStatus/${bid}`] = over.status || 'pending';
    u[`businessMembers/${bid}/${uid}`] = { role: 'owner' };
    u[`userBusinesses/${uid}/${bid}`] = 'owner';
    u[`slugs/${slug}`] = bid;
    u[`businessQuota/${uid}/${over.quota || 'q0'}`] = bid;
    return u;
}

describe('users and platform admins', () => {
    test('user reads/writes only own profile', async () => {
        const rec = { displayName: 'Ayse', createdAt: Date.now() };
        await assertSucceeds(db(env, 'cust1').ref('users/' + USERS.cust1).set(rec));
        await assertSucceeds(db(env, 'cust1').ref('users/' + USERS.cust1).get());
        await assertFails(db(env, 'cust2').ref('users/' + USERS.cust1).get());
        await assertFails(db(env, 'cust2').ref('users/' + USERS.cust1).set(rec));
        await assertFails(db(env).ref('users/' + USERS.cust1).get());
        await assertFails(db(env, 'cust1').ref('users').get());
    });
    test('profile fields are validated', async () => {
        const r = db(env, 'cust1').ref('users/' + USERS.cust1);
        await assertFails(r.set({ displayName: '', createdAt: 1 }));
        await assertFails(r.set({ displayName: 'x'.repeat(61), createdAt: 1 }));
        await assertFails(r.set({ displayName: 'A', createdAt: 1, phone: 'abc' }));
        await assertFails(r.set({ displayName: 'A', createdAt: 1, isAdmin: true }));
    });
    test('platformAdmins: self-readable only, never writable from clients', async () => {
        await assertSucceeds(db(env, 'admin').ref('platformAdmins/' + USERS.admin).get());
        await assertFails(db(env, 'cust1').ref('platformAdmins/' + USERS.admin).get());
        await assertFails(db(env, 'cust1').ref('platformAdmins/' + USERS.cust1).set(true));
        await assertFails(db(env, 'admin').ref('platformAdmins/' + USERS.cust1).set(true));
        await assertFails(db(env, 'admin').ref('platformAdmins').get());
    });
});

describe('business registration', () => {
    test('verified user registers a pending business atomically', async () => {
        await assertSucceeds(db(env, 'ownerA').ref().update(registration(USERS.ownerA, 'bizA', 'salon-a')));
        await assertSucceeds(db(env, 'ownerA').ref('businessStatus/bizA').get());
    });
    test('unverified e-mail cannot register', async () => {
        const unverified = env.authenticatedContext(USERS.ownerA, { email_verified: false }).database();
        await assertFails(unverified.ref().update(registration(USERS.ownerA, 'bizA', 'salon-a')));
        await assertFails(db(env).ref().update(registration(USERS.ownerA, 'bizA', 'salon-a')));
    });
    test('cannot register for somebody else or self-approve', async () => {
        await assertFails(db(env, 'ownerB').ref().update(registration(USERS.ownerA, 'bizA', 'salon-a')));
        await assertFails(db(env, 'ownerA').ref().update(registration(USERS.ownerA, 'bizA', 'salon-a', { status: 'approved' })));
    });
    test('invalid profile data is rejected', async () => {
        await assertFails(db(env, 'ownerA').ref().update(registration(USERS.ownerA, 'bizA', 'salon-a', { profile: { category: 'hacker' } })));
        await assertFails(db(env, 'ownerA').ref().update(registration(USERS.ownerA, 'bizA', 'A!', { profile: { slug: 'A!' } })));
        await assertFails(db(env, 'ownerA').ref().update(registration(USERS.ownerA, 'bizA', 'salon-a', { profile: { name: 'x' } })));
        await assertFails(db(env, 'ownerA').ref().update(registration(USERS.ownerA, 'bizA', 'salon-a', { profile: { extra: 1 } })));
    });
    test('a slug can be claimed only once', async () => {
        await seedBusiness(env, 'bizA', USERS.ownerA, 'salon-a');
        await assertFails(db(env, 'ownerB').ref().update(registration(USERS.ownerB, 'bizB', 'salon-a')));
        await assertFails(db(env, 'ownerB').ref('slugs/salon-a').set('bizB'));
    });
    test('an existing business id cannot be taken over', async () => {
        await seedBusiness(env, 'bizA', USERS.ownerA, 'salon-a');
        await assertFails(db(env, 'ownerB').ref().update(registration(USERS.ownerB, 'bizA', 'salon-b')));
        await assertFails(db(env, 'ownerB').ref('businessMembers/bizA/' + USERS.ownerB).set({ role: 'owner' }));
        await assertFails(db(env, 'ownerB').ref('businesses/bizA/profile').set(profile(USERS.ownerB, 'salon-a')));
    });
});

describe('approval workflow', () => {
    beforeEach(async () => { await seedBusiness(env, 'bizA', USERS.ownerA, 'salon-a', 'pending'); });
    test('only the platform admin changes status', async () => {
        await assertFails(db(env, 'ownerA').ref('businessStatus/bizA').set('approved'));
        await assertFails(db(env, 'cust1').ref('businessStatus/bizA').set('approved'));
        await assertSucceeds(db(env, 'admin').ref('businessStatus/bizA').set('approved'));
        await assertFails(db(env, 'ownerA').ref('businessStatus/bizA').set('pending'));
        await assertSucceeds(db(env, 'admin').ref('businessStatus/bizA').set('suspended'));
        await assertFails(db(env, 'admin').ref('businessStatus/bizA').set('whatever'));
    });
    test('pending/suspended profiles are hidden from the public, approved ones are visible', async () => {
        await assertFails(db(env).ref('businesses/bizA/profile').get());
        await assertFails(db(env, 'cust1').ref('businesses/bizA/profile').get());
        await assertSucceeds(db(env, 'ownerA').ref('businesses/bizA/profile').get());
        await assertSucceeds(db(env, 'admin').ref('businesses/bizA/profile').get());
        await env.withSecurityRulesDisabled(c => c.database().ref('businessStatus/bizA').set('approved'));
        await assertSucceeds(db(env).ref('businesses/bizA/profile').get());
        await env.withSecurityRulesDisabled(c => c.database().ref('businessStatus/bizA').set('suspended'));
        await assertFails(db(env).ref('businesses/bizA/profile').get());
    });
    test('owner cannot change ownerUid or slug, can edit other fields', async () => {
        await assertFails(db(env, 'ownerA').ref('businesses/bizA/profile/ownerUid').set(USERS.ownerB));
        await assertFails(db(env, 'ownerA').ref('businesses/bizA/profile/slug').set('new-slug'));
        await assertSucceeds(db(env, 'ownerA').ref('businesses/bizA/profile/description').set('Best cuts'));
        await assertSucceeds(db(env, 'ownerA').ref('businesses/bizA/profile/name').set('Renamed Salon'));
    });
});

describe('tenant isolation (business A vs business B)', () => {
    beforeEach(async () => {
        await seedBusiness(env, 'bizA', USERS.ownerA, 'salon-a');
        await seedBusiness(env, 'bizB', USERS.ownerB, 'salon-b', 'pending');
    });
    test("owner A cannot read or write B's private data", async () => {
        const a = db(env, 'ownerA');
        await assertFails(a.ref('businesses/bizB/profile').get());
        await assertFails(a.ref('businessStatus/bizB').get());
        await assertFails(a.ref('businessMembers/bizB').get());
        await assertFails(a.ref('businessMembers/bizB/' + USERS.ownerB).get());
        await assertFails(a.ref('userBusinesses/' + USERS.ownerB).get());
        await assertFails(a.ref('businesses/bizB/profile/description').set('hacked'));
        await assertFails(a.ref('businesses/bizB/profile').remove());
        await assertFails(a.ref('businessStatus/bizB').remove());
    });
    test('owner A cannot add themselves or others to B', async () => {
        const a = db(env, 'ownerA');
        await assertFails(a.ref('businessMembers/bizB/' + USERS.ownerA).set({ role: 'owner' }));
        await assertFails(a.ref('businessMembers/bizB/' + USERS.ownerA).set({ role: 'staff', staffId: 's1' }));
        await assertFails(a.ref('businessMembers/bizB/' + USERS.cust1).set({ role: 'staff', staffId: 's1' }));
        await assertFails(a.ref('userBusinesses/' + USERS.ownerA + '/bizB').set('owner'));
        await assertFails(a.ref('directory/bizB').set({ name: 'x', slug: 'salon-b', city: 'Zonguldak', category: 'berber' }));
    });
    test('top-level collections cannot be listed', async () => {
        for (const who of [null, 'cust1', 'ownerA']) {
            for (const p of ['businesses', 'businessStatus', 'businessMembers', 'userBusinesses', 'slugs', 'users', 'platformAdmins']) {
                await assertFails(db(env, who).ref(p).get());
            }
            await assertFails(db(env, who).ref('/').get());
        }
    });
    test('only the platform admin may list all business statuses', async () => {
        await assertSucceeds(db(env, 'admin').ref('businessStatus').get());
        await assertFails(db(env, 'ownerA').ref('businessStatus').get());
        await assertFails(db(env).ref('businessStatus').get());
    });
    test('admin approval + directory entry in one atomic update', async () => {
        const u = {
            'businessStatus/bizB': 'approved',
            'directory/bizB': { name: 'Test Salon salon-b', slug: 'salon-b', city: 'Zonguldak', category: 'berber' }
        };
        await assertFails(db(env, 'ownerB').ref().update(u));
        await assertSucceeds(db(env, 'admin').ref().update(u));
    });
    test('a user sees only their own business memberships', async () => {
        await assertSucceeds(db(env, 'ownerA').ref('userBusinesses/' + USERS.ownerA).get());
        await assertFails(db(env, 'cust1').ref('userBusinesses/' + USERS.ownerA).get());
    });
});

describe('members, slugs and the public directory', () => {
    beforeEach(async () => { await seedBusiness(env, 'bizA', USERS.ownerA, 'salon-a'); });
    test('owner manages staff rows but cannot become/remove owner rows', async () => {
        const a = db(env, 'ownerA');
        // membership must point at an existing staff record linked to the same uid (rule added in phase 4)
        await env.withSecurityRulesDisabled(c => c.database().ref().update({ 'businesses/bizA/staff/s1': { name: 'Mehmet', active: true, createdAt: 1 }, 'staffAccounts/bizA/s1': USERS.staffA }));
        await assertSucceeds(a.ref('businessMembers/bizA/' + USERS.staffA).set({ role: 'staff', staffId: 's1' }));
        await assertSucceeds(a.ref('userBusinesses/' + USERS.staffA + '/bizA').set('staff'));
        await assertFails(a.ref('businessMembers/bizA/' + USERS.cust1).set({ role: 'owner' }));
        await assertFails(a.ref('businessMembers/bizA/' + USERS.staffA).set({ role: 'staff' })); // staffId missing
        await assertFails(a.ref('businessMembers/bizA/' + USERS.ownerA).remove());
        await assertSucceeds(a.ref('businessMembers/bizA/' + USERS.staffA).remove());
    });
    test('staff cannot change their own membership or manage members', async () => {
        await env.withSecurityRulesDisabled(c => c.database().ref('businessMembers/bizA/' + USERS.staffA).set({ role: 'staff', staffId: 's1' }));
        const s = db(env, 'staffA');
        await assertSucceeds(s.ref('businessMembers/bizA/' + USERS.staffA).get());
        await assertFails(s.ref('businessMembers/bizA/' + USERS.staffA).set({ role: 'owner' }));
        await assertFails(s.ref('businessMembers/bizA/' + USERS.cust1).set({ role: 'staff', staffId: 's2' }));
        await assertFails(s.ref('businessMembers/bizA').get());
        await assertFails(s.ref('businesses/bizA/profile/name').set('Hijacked'));
    });
    test('directory is public to read, writable by approved owner with matching data only', async () => {
        await assertSucceeds(db(env).ref('directory').get());
        const good = { name: 'Test Salon salon-a', slug: 'salon-a', city: 'Zonguldak', category: 'berber' };
        await assertSucceeds(db(env, 'ownerA').ref('directory/bizA').set(good));
        await assertFails(db(env, 'ownerA').ref('directory/bizA').set({ ...good, name: 'Fake Name' }));
        await assertFails(db(env, 'ownerA').ref('directory/bizA').set({ ...good, extra: 1 }));
        await assertFails(db(env, 'ownerB').ref('directory/bizA').set(good));
        await assertFails(db(env, 'cust1').ref('directory/bizA').remove());
        await assertSucceeds(db(env, 'admin').ref('directory/bizA').remove());
    });
    test('slugs resolve publicly but cannot be listed or overwritten', async () => {
        await assertSucceeds(db(env).ref('slugs/salon-a').get());
        await assertFails(db(env, 'ownerA').ref('slugs/salon-a').set('other'));
        await assertFails(db(env, 'cust1').ref('slugs/salon-a').remove());
    });
});
