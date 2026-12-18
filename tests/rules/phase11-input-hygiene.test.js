// Phase 11 / round 2: free text shown to other people is vetted by the rules, and an approved business's identity is frozen for its owner.
const { test, describe, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { assertFails, assertSucceeds } = require('@firebase/rules-unit-testing');
const { newEnv, db, USERS, seedBusiness } = require('./helpers');
const { futureDate, bookingUpdate, seedBookingWorld } = require('./booking-fixtures');

let env;
before(async () => { env = await newEnv(); });
after(async () => { await env.cleanup(); });
const seed = (u) => env.withSecurityRulesDisabled((c) => c.database().ref().update(u));
const dump = async () => { let out; await env.withSecurityRulesDisabled(async (c) => { out = (await c.database().ref().get()).val() || {}; }); return out; };
beforeEach(async () => { await env.clearDatabase(); await seedBookingWorld(env); await seedBusiness(env, 'bizP', USERS.ownerB, 'salon-p', 'pending'); });

const GOOD = ['Çağlar Berber', "O'Brien & Sons", 'Saç + Sakal (VIP)', 'Ali-Veli 2', '100% Güven 24/7'];
const BAD = [['markup', '<img src=x onerror=alert(1)>'], ['angle', 'a>b'], ['link', 'Ödeme için https://evil.tld'], ['scheme-less link marker', 'x://y'],
    ['line break', 'a\nb'], ['tab', 'a\tb'], ['NUL', 'a\u0000b'], ['bell', 'a\u0007b'], ['DEL', 'a\u007fb']];

async function accepted(promise) { try { await assertSucceeds(promise); return true; } catch (e) { return false; } }
async function refused(promise) { try { await assertFails(promise); return true; } catch (e) { return false; } }

describe('single-line fields reject markup, links and control characters (and keep accepting normal names)', () => {
    let n = 0;      // every write uses a fresh record id (createdAt of an existing record is immutable)
    const fields = {
        'business name (pending business)': (who, v) => db(env, who).ref('businesses/bizP/profile/name').set(v),
        'business city': (who, v) => db(env, who).ref('businesses/bizP/profile/city').set(v),
        'business address': (who, v) => db(env, who).ref('businesses/bizP/profile/address').set(v),
        'staff name': (who, v) => db(env, who).ref('businesses/bizA/staff/s' + (7 + (n++ % 20))).set({ name: v, active: true, createdAt: Date.now() }),
        'staff title': (who, v) => db(env, who).ref('businesses/bizA/staff/s' + (7 + (n++ % 20))).set({ name: 'Ok', title: v, active: true, createdAt: Date.now() }),
        'service name': (who, v) => db(env, who).ref('businesses/bizA/services/v' + (7 + (n++ % 40))).set({ name: v, price: 1, durationMin: 30, active: true, createdAt: Date.now() }),
        'time-off note': (who, v) => db(env, who).ref('businesses/bizA/timeOff/s1/' + futureDate(1) + '/t0').set({ from: '10:00', to: '11:00', note: v }),
        'user display name': (who, v) => db(env, who).ref('users/uid-cust-1').set({ displayName: v, createdAt: 1 })
    };
    const owner = { 'business name (pending business)': 'ownerB', 'business city': 'ownerB', 'business address': 'ownerB', 'user display name': 'cust1' };
    for (const [label, write] of Object.entries(fields)) {
        test(label, async () => {
            const who = owner[label] || 'ownerA';
            for (const [kind, v] of BAD) assert.ok(await refused(write(who, v)), `${label}: ${kind} must be refused`);
            for (const v of GOOD) assert.ok(await accepted(write(who, v)), `${label}: ${JSON.stringify(v)} must be accepted`);
        });
    }

    test('customer name on a booking (what the business sees)', async () => {
        for (const [kind, v] of BAD) assert.ok(await refused(db(env, 'cust1').ref().update(bookingUpdate({ date: futureDate(1), start: '1000', aid: 'bad-' + kind.length, over: { customerName: v } }).updates)), kind);
        assert.ok(await accepted(db(env, 'cust1').ref().update(bookingUpdate({ date: futureDate(1), start: '1000', aid: 'good', over: { customerName: "Çağlar O'Neil" } }).updates)));
    });
});

describe('multi-line descriptions', () => {
    test('line breaks and tabs are fine; markup, links and other control characters are not', async () => {
        const set = (v) => db(env, 'ownerB').ref('businesses/bizP/profile/description').set(v);
        assert.ok(await accepted(set('Satır bir\nSatır iki\r\n\tGirintili')));
        for (const v of ['<script>alert(1)</script>', 'bkz. http://evil.tld', 'a\u0000b', 'a\u0007b']) assert.ok(await refused(set(v)), JSON.stringify(v));
        const svc = (v) => db(env, 'ownerA').ref('businesses/bizA/services/v1/description').set(v);
        assert.ok(await accepted(svc('İki\nsatır')));
        assert.ok(await refused(svc('<b>x</b>')));
        assert.ok(await refused(svc('https://x.y')));
    });
});

describe('an approved business keeps the identity it was approved with', () => {
    const attacks = {
        'rename': ['name', 'Baska Isim'], 'change description (phishing text)': ['description', 'Hesap no icin bizi arayin'],
        'change phone': ['phone', '0555 000 11 22'], 'change address': ['address', 'Yeni adres'], 'change city': ['city', 'Istanbul'], 'change category': ['category', 'masaj']
    };
    for (const [label, [field, value]] of Object.entries(attacks)) {
        test(`attack: the owner of an approved business cannot ${label}`, async () => {
            await assertFails(db(env, 'ownerA').ref('businesses/bizA/profile/' + field).set(value));
            await assertFails(db(env, 'ownerA').ref('businesses/bizA/profile').update({ [field]: value }));
        });
    }

    test('attack: replacing the whole profile or deleting it is refused too', async () => {
        const p = (await dump()).businesses.bizA.profile;
        await assertFails(db(env, 'ownerA').ref('businesses/bizA/profile').set({ ...p, name: 'Evil Co' }));
        await assertFails(db(env, 'ownerA').ref('businesses/bizA/profile').remove());
    });

    test('attack: a suspended business is frozen as well', async () => {
        await seed({ 'businessStatus/bizA': 'suspended' });
        await assertFails(db(env, 'ownerA').ref('businesses/bizA/profile/name').set('Sneaky'));
    });

    test('the platform admin still can edit it; a pending business can be edited by its owner until approval', async () => {
        await assertSucceeds(db(env, 'admin').ref('businesses/bizA/profile/name').set('Admin Corrected'));
        await assertSucceeds(db(env, 'ownerB').ref('businesses/bizP/profile/phone').set('0555 000 11 22'));
        await assertSucceeds(db(env, 'admin').ref('businessStatus/bizP').set('approved'));
        await assertFails(db(env, 'ownerB').ref('businesses/bizP/profile/phone').set('0555 999 99 99'));
    });

    test('other owner data stays editable after approval (staff, services, hours, settings), and registration still works', async () => {
        await assertSucceeds(db(env, 'ownerA').ref('businesses/bizA/staff/s8').set({ name: 'Yeni', active: true, createdAt: Date.now() }));
        await assertSucceeds(db(env, 'ownerA').ref('businesses/bizA/services/v1/price').set(300));
        await assertSucceeds(db(env, 'ownerA').ref('businesses/bizA/settings/slotMinutes').set(30));
        const reg = db(env, 'cust1').ref().update({
            'businesses/bizN/profile': { name: 'Yeni Salon', slug: 'yeni-salon', city: 'Zonguldak', category: 'berber', timezone: 'Europe/Istanbul', ownerUid: USERS.cust1, createdAt: Date.now() },
            'businessStatus/bizN': 'pending', ['businessMembers/bizN/' + USERS.cust1]: { role: 'owner' }, 'slugs/yeni-salon': 'bizN',
            ['businessQuota/' + USERS.cust1 + '/q0']: 'bizN', ['userBusinesses/' + USERS.cust1 + '/bizN']: 'owner' });
        await assertSucceeds(reg);
    });

    test('attack: registration with markup in the name is refused (the application never exists)', async () => {
        await assertFails(db(env, 'cust1').ref().update({
            'businesses/bizN/profile': { name: '<b>Evil</b>', slug: 'evil-salon', city: 'X', category: 'berber', timezone: 'Europe/Istanbul', ownerUid: USERS.cust1, createdAt: Date.now() },
            'businessStatus/bizN': 'pending', ['businessMembers/bizN/' + USERS.cust1]: { role: 'owner' }, 'slugs/evil-salon': 'bizN',
            ['businessQuota/' + USERS.cust1 + '/q0']: 'bizN', ['userBusinesses/' + USERS.cust1 + '/bizN']: 'owner' }));
        assert.equal((await dump()).businesses.bizN, undefined);
    });
});
