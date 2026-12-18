const { test, describe, before, after, beforeEach } = require('node:test');
const { assertFails, assertSucceeds } = require('@firebase/rules-unit-testing');
const { newEnv, db, USERS, seedBusiness, seedAdmin } = require('./helpers');

let env;
before(async () => { env = await newEnv(); });
after(async () => { await env.cleanup(); });
beforeEach(async () => {
    await env.clearDatabase(); await seedAdmin(env);
    await seedBusiness(env, 'bizA', USERS.ownerA, 'salon-a');
    await seedBusiness(env, 'bizB', USERS.ownerB, 'salon-b');
});

const staff = (over = {}) => ({ name: 'Mehmet', title: 'Usta', active: true, createdAt: 1000, ...over });
const service = (over = {}) => ({ name: 'Sac Kesimi', description: 'Klasik', price: 250, durationMin: 30, active: true, createdAt: 1000, ...over });
const seed = (path, val) => env.withSecurityRulesDisabled(c => c.database().ref(path).set(val));

describe('staff management', () => {
    test('owner creates, edits and deactivates staff', async () => {
        const a = db(env, 'ownerA');
        await assertSucceeds(a.ref('businesses/bizA/staff/s1').set(staff()));
        await assertSucceeds(a.ref('businesses/bizA/staff/s1/name').set('Mehmet Usta'));
        await assertSucceeds(a.ref('businesses/bizA/staff/s1/active').set(false));
    });
    test('staff records can never be deleted, only deactivated', async () => {
        await seed('businesses/bizA/staff/s1', staff());
        await assertFails(db(env, 'ownerA').ref('businesses/bizA/staff/s1').remove());
        await assertFails(db(env, 'ownerA').ref('businesses/bizA/staff/s1/name').remove());
    });
    test('invalid staff data is rejected', async () => {
        const r = db(env, 'ownerA').ref('businesses/bizA/staff/s1');
        await assertFails(r.set(staff({ name: '' })));
        await assertFails(r.set(staff({ name: 'x'.repeat(61) })));
        await assertFails(r.set(staff({ active: 'yes' })));
        await assertFails(r.set(staff({ isAdmin: true })));
        await assertFails(r.set({ name: 'No flags' }));
    });
    test('createdAt cannot be rewritten', async () => {
        await seed('businesses/bizA/staff/s1', staff());
        await assertFails(db(env, 'ownerA').ref('businesses/bizA/staff/s1/createdAt').set(5));
    });
    test('customers, staff members and other owners cannot write staff', async () => {
        await seed('businessMembers/bizA/' + USERS.staffA, { role: 'staff', staffId: 's1' });
        await seed('businesses/bizA/staff/s1', staff({ uid: USERS.staffA }));
        for (const who of [null, 'cust1', 'staffA', 'ownerB', 'admin']) {
            await assertFails(db(env, who).ref('businesses/bizA/staff/s2').set(staff()));
            await assertFails(db(env, who).ref('businesses/bizA/staff/s1/name').set('Hijack'));
        }
    });
});

describe('service management', () => {
    beforeEach(async () => { await seed('businesses/bizA/staff/s1', staff()); });
    test('owner creates, edits, deactivates and deletes a service', async () => {
        const a = db(env, 'ownerA');
        await assertSucceeds(a.ref('businesses/bizA/services/v1').set(service()));
        await assertSucceeds(a.ref('businesses/bizA/services/v1').update({ price: 300, durationMin: 45, updatedAt: 2000 }));
        await assertSucceeds(a.ref('businesses/bizA/services/v1/active').set(false));
        await assertSucceeds(a.ref('businesses/bizA/services/v1').remove());
    });
    test('price, duration and text constraints', async () => {
        const r = db(env, 'ownerA').ref('businesses/bizA/services/v1');
        await assertFails(r.set(service({ price: -1 })));
        await assertFails(r.set(service({ price: 100001 })));
        await assertFails(r.set(service({ price: '250' })));
        await assertFails(r.set(service({ durationMin: 7 })));
        await assertFails(r.set(service({ durationMin: 0 })));
        await assertFails(r.set(service({ durationMin: 485 })));
        await assertFails(r.set(service({ durationMin: 12.5 })));
        await assertFails(r.set(service({ name: '' })));
        await assertFails(r.set(service({ description: 'x'.repeat(301) })));
        await assertFails(r.set(service({ extra: 1 })));
        await assertSucceeds(r.set(service({ price: 0, durationMin: 5 })));
        await assertSucceeds(r.set(service({ price: 100000, durationMin: 480 })));
    });
    test('staff assignment: only existing staff of the same business', async () => {
        const a = db(env, 'ownerA');
        await seed('businesses/bizB/staff/sB', staff({ name: 'Other business' }));
        await assertSucceeds(a.ref('businesses/bizA/services/v1').set(service({ staffIds: { s1: true } })));
        await assertFails(a.ref('businesses/bizA/services/v2').set(service({ staffIds: { ghost: true } })));
        await assertFails(a.ref('businesses/bizA/services/v2').set(service({ staffIds: { sB: true } })));
        await assertFails(a.ref('businesses/bizA/services/v2').set(service({ staffIds: { s1: false } })));
        await assertSucceeds(a.ref('businesses/bizA/services/v1/staffIds/s1').remove()); // unassign
        await assertSucceeds(a.ref('businesses/bizA/services/v1/staffIds/s1').set(true)); // assign again
    });
    test('creating a staff member and a service assigned to them in one atomic update', async () => {
        await assertSucceeds(db(env, 'ownerA').ref().update({
            'businesses/bizA/staff/s9': staff({ name: 'New' }),
            'businesses/bizA/services/v9': service({ staffIds: { s9: true } })
        }));
    });
    test('customers, staff members and other owners cannot write services', async () => {
        await seed('businesses/bizA/services/v1', service());
        await seed('businessMembers/bizA/' + USERS.staffA, { role: 'staff', staffId: 's1' });
        for (const who of [null, 'cust1', 'staffA', 'ownerB', 'admin']) {
            await assertFails(db(env, who).ref('businesses/bizA/services/v2').set(service()));
            await assertFails(db(env, who).ref('businesses/bizA/services/v1/price').set(1));
            await assertFails(db(env, who).ref('businesses/bizA/services/v1').remove());
        }
    });
});

describe('visibility and tenant isolation', () => {
    beforeEach(async () => {
        await seed('businesses/bizA/staff/s1', staff());
        await seed('businesses/bizA/services/v1', service({ staffIds: { s1: true } }));
        await seed('businesses/bizB/staff/sB', staff({ name: 'B staff' }));
        await seed('businesses/bizB/services/vB', service({ name: 'B service' }));
    });
    test('approved business: staff and services are public', async () => {
        for (const who of [null, 'cust1', 'ownerB']) {
            await assertSucceeds(db(env, who).ref('businesses/bizA/staff').get());
            await assertSucceeds(db(env, who).ref('businesses/bizA/services').get());
        }
    });
    test('pending or suspended business hides its catalog from outsiders', async () => {
        for (const st of ['pending', 'suspended']) {
            await seed('businessStatus/bizA', st);
            for (const who of [null, 'cust1', 'ownerB']) {
                await assertFails(db(env, who).ref('businesses/bizA/staff').get());
                await assertFails(db(env, who).ref('businesses/bizA/services').get());
                await assertFails(db(env, who).ref('businesses/bizA/services/v1').get());
            }
            await assertSucceeds(db(env, 'ownerA').ref('businesses/bizA/services').get());
            await assertSucceeds(db(env, 'admin').ref('businesses/bizA/staff').get());
        }
    });
    test('owner A cannot touch business B catalog (read hidden, write denied)', async () => {
        await seed('businessStatus/bizB', 'pending');
        const a = db(env, 'ownerA');
        await assertFails(a.ref('businesses/bizB/staff').get());
        await assertFails(a.ref('businesses/bizB/services').get());
        await assertFails(a.ref('businesses/bizB/staff/sB/name').set('x'));
        await assertFails(a.ref('businesses/bizB/staff/s2').set(staff()));
        await assertFails(a.ref('businesses/bizB/services/vB/price').set(1));
        await assertFails(a.ref('businesses/bizB/services/vB').remove());
        await assertFails(a.ref().update({ 'businesses/bizB/services/vNew': service() }));
    });
    test('a staff member of a pending business can read its catalog', async () => {
        await seed('businessStatus/bizA', 'pending');
        await seed('businessMembers/bizA/' + USERS.staffA, { role: 'staff', staffId: 's1' });
        await assertSucceeds(db(env, 'staffA').ref('businesses/bizA/services').get());
        await assertFails(db(env, 'cust1').ref('businesses/bizA/services').get());
    });
});

describe('staff <-> membership consistency', () => {
    test('a staff membership needs an existing staff record paired (privately) with that uid', async () => {
        const a = db(env, 'ownerA');
        const m = { role: 'staff', staffId: 's1' };
        await assertFails(a.ref('businessMembers/bizA/' + USERS.staffA).set(m));                    // no staff record
        await seed('businesses/bizA/staff/s1', staff());
        await assertFails(a.ref('businessMembers/bizA/' + USERS.staffA).set(m));                    // record not paired
        await seed('staffAccounts/bizA/s1', USERS.cust1);
        await assertFails(a.ref('businessMembers/bizA/' + USERS.staffA).set(m));                    // paired to someone else
        await seed('staffAccounts/bizA/s1', USERS.staffA);
        await assertSucceeds(a.ref('businessMembers/bizA/' + USERS.staffA).set(m));
    });
    test('the owner can no longer pair an account directly: only the invitation flow (or removal) writes staffAccounts', async () => {
        await seed('businesses/bizA/staff/s1', staff());
        await assertFails(db(env, 'ownerA').ref('staffAccounts/bizA/s1').set(USERS.staffA));
        await assertFails(db(env, 'ownerA').ref('businesses/bizA/staff/s1/uid').set(USERS.staffA));   // uids never live in the public record
        await seed('staffAccounts/bizA/s1', USERS.staffA);
        await assertSucceeds(db(env, 'ownerA').ref('staffAccounts/bizA/s1').remove());
    });
    test("a membership cannot point at another business's staff record", async () => {
        await seed('businesses/bizB/staff/sB', staff()); await seed('staffAccounts/bizB/sB', USERS.staffA);
        await assertFails(db(env, 'ownerA').ref('businessMembers/bizA/' + USERS.staffA).set({ role: 'staff', staffId: 'sB' }));
    });
});
