// Phase 11 / fix 2: hard per-business limits on staff and services (limits live in public/js/limits.js).
// Rules cannot count children, so new records must use a key from a fixed set; older records keep working.
const { test, describe, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { assertFails, assertSucceeds } = require('@firebase/rules-unit-testing');
const { newEnv, db, USERS, seedBusiness } = require('./helpers');
const { futureDate, bookingUpdate, seedBookingWorld } = require('./booking-fixtures');

let env, L;
before(async () => { env = await newEnv(); L = await import(pathToFileURL(path.join(__dirname, '..', '..', 'public', 'js', 'limits.js')).href); });
after(async () => { await env.cleanup(); });
const seed = (u) => env.withSecurityRulesDisabled((c) => c.database().ref().update(u));
const dump = async () => { let out; await env.withSecurityRulesDisabled(async (c) => { out = (await c.database().ref().get()).val() || {}; }); return out; };
const staff = (i = 0) => ({ name: 'Staff ' + i, active: true, createdAt: Date.now() });
const service = (i = 0, extra = {}) => ({ name: 'Svc ' + i, price: 10, durationMin: 30, active: true, createdAt: Date.now(), ...extra });

beforeEach(async () => { await env.clearDatabase(); await seedBookingWorld(env); await seedBusiness(env, 'bizP', USERS.ownerB, 'salon-p', 'pending'); });

describe('staff limit', () => {
    test('a (pending or approved) owner can fill the allowed ids; one more is refused', async () => {
        const owner = db(env, 'ownerB');
        const u = {};
        for (const id of L.allowedIds('staff')) u[`businesses/bizP/staff/${id}`] = staff();
        await assertSucceeds(owner.ref().update(u));
        assert.equal(Object.keys((await dump()).businesses.bizP.staff).length, L.LIMITS.staff);
        await assertFails(owner.ref(`businesses/bizP/staff/s${L.LIMITS.staff + 1}`).set(staff()));
        await assertFails(owner.ref('businesses/bizP/staff/s0').set(staff()));
    });

    test('attack: free-form / long / push-style keys cannot create staff (the 300-staff storage spam)', async () => {
        const owner = db(env, 'ownerB');
        const bulk = {}; for (let i = 0; i < 300; i++) bulk[`businesses/bizP/staff/st${i}`] = staff(i);
        await assertFails(owner.ref().update(bulk));
        await assertFails(owner.ref('businesses/bizP/staff/-NoVwx1234567890abcd').set(staff()));
        await assertFails(owner.ref('businesses/bizP/staff/' + 'k'.repeat(700)).set(staff()));
        await assertFails(owner.ref('businesses/bizP/staff/S1').set(staff()));
        await assertFails(owner.ref('businesses/bizP/staff/s01').set(staff()));
        assert.equal((await dump()).businesses.bizP.staff, undefined);
    });

    test('attack: creating a staff record by writing only a child path is refused too', async () => {
        await assertFails(db(env, 'ownerB').ref('businesses/bizP/staff/zzz/name').set('x'));
    });

    test('attack: only the owner of THIS business may create staff (other owner, staff, customer, admin, visitor)', async () => {
        for (const who of ['ownerA', 'staffA', 'cust1', 'admin', null]) await assertFails(db(env, who).ref('businesses/bizP/staff/s1').set(staff()));
    });

    test('attack: a colliding id cannot overwrite an existing staff member (createdAt is immutable)', async () => {
        await seed({ 'businesses/bizP/staff/s1': { name: 'Original', active: true, createdAt: 111 } });
        await assertFails(db(env, 'ownerB').ref('businesses/bizP/staff/s1').set({ name: 'Replaced', active: true, createdAt: 222 }));
        assert.equal((await dump()).businesses.bizP.staff.s1.name, 'Original');
    });

    test('regression: existing staff (older ids) stay editable, hideable and bookable; staff still cannot be deleted', async () => {
        const OLD = '-NlegacyStaffId00001';
        await seed({ [`businesses/bizA/staff/${OLD}`]: { name: 'Legacy', active: true, createdAt: 5 },
            'businesses/bizA/services/v1/staffIds': { s1: true, [OLD]: true } });
        const o = db(env, 'ownerA');
        await assertSucceeds(o.ref(`businesses/bizA/staff/${OLD}`).update({ name: 'Legacy renamed', title: 'Usta' }));
        await assertSucceeds(o.ref(`businesses/bizA/staff/${OLD}/active`).set(false));
        await assertSucceeds(o.ref(`businesses/bizA/staff/${OLD}/active`).set(true));
        await assertFails(o.ref(`businesses/bizA/staff/${OLD}`).remove());
        await assertSucceeds(db(env, 'cust1').ref().update(bookingUpdate({ sid: OLD, date: futureDate(1), start: '1000', aid: 'legacyApt', over: { staffName: 'Legacy renamed' } }).updates));
    });

    test('regression: normal staff creation with the next id works and customers still see only approved staff', async () => {
        await assertSucceeds(db(env, 'ownerA').ref('businesses/bizA/staff/s5').set(staff(5)));
        await assertSucceeds(db(env, null).ref('businesses/bizA/staff').get());
        await assertFails(db(env, null).ref('businesses/bizP/staff').get());
    });
});

describe('service limit', () => {
    test('the allowed ids can be filled; one more is refused; a removed service frees its id', async () => {
        const owner = db(env, 'ownerB');
        const u = {}; for (const id of L.allowedIds('services')) u[`businesses/bizP/services/${id}`] = service();
        await assertSucceeds(owner.ref().update(u));
        assert.equal(Object.keys((await dump()).businesses.bizP.services).length, L.LIMITS.services);
        await assertFails(owner.ref(`businesses/bizP/services/v${L.LIMITS.services + 1}`).set(service()));
        await assertSucceeds(owner.ref('businesses/bizP/services/v7').remove());
        await assertSucceeds(owner.ref('businesses/bizP/services/v7').set(service(7)));
        await assertFails(owner.ref('businesses/bizP/services/-Nxxxxxxxxxxxxxxxxxx').set(service()));
    });

    test('attack: 300 free-form services (storage spam) and long keys are refused', async () => {
        const owner = db(env, 'ownerB');
        const bulk = {}; for (let i = 0; i < 300; i++) bulk[`businesses/bizP/services/sv${i}`] = service(i);
        await assertFails(owner.ref().update(bulk));
        await assertFails(owner.ref('businesses/bizP/services/' + 'k'.repeat(700)).set(service()));
        await assertFails(owner.ref('businesses/bizP/services/zzz/name').set('x'));
        assert.equal((await dump()).businesses.bizP.services, undefined);
    });

    test('attack: only the owner of THIS business creates services', async () => {
        for (const who of ['ownerA', 'staffA', 'cust1', 'admin', null]) await assertFails(db(env, who).ref('businesses/bizP/services/v1').set(service()));
    });

    test('regression: existing services (older ids) stay editable and removable; assignment to staff still validated', async () => {
        const OLD = '-NlegacyServiceId001';
        await seed({ [`businesses/bizA/services/${OLD}`]: service(1, { staffIds: { s1: true } }) });
        const o = db(env, 'ownerA');
        await assertSucceeds(o.ref(`businesses/bizA/services/${OLD}`).update({ price: 300, updatedAt: 2000 }));
        await assertFails(o.ref(`businesses/bizA/services/${OLD}/staffIds/ghost`).set(true));
        await assertSucceeds(o.ref(`businesses/bizA/services/${OLD}`).remove());
        await assertSucceeds(o.ref('businesses/bizA/services/v4').set(service(4, { staffIds: { s1: true } })));
    });

    test('regression: bookings of an existing service are unaffected', async () => {
        await assertSucceeds(db(env, 'cust1').ref().update(bookingUpdate({ date: futureDate(1), start: '1000', aid: 'ok1' }).updates));
    });
});
