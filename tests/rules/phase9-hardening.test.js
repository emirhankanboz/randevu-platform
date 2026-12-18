const { test, describe, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { assertFails, assertSucceeds } = require('@firebase/rules-unit-testing');
const { newEnv, db, USERS, profile } = require('./helpers');
const { futureDate, daysFromNow, bookingUpdate, seedBookingWorld } = require('./booking-fixtures');
const { cancelUpdate, rescheduleUpdate, violations } = require('./booking-actions');

let env;
before(async () => { env = await newEnv(); });
after(async () => { await env.cleanup(); });

const seedMany = (u) => env.withSecurityRulesDisabled(c => c.database().ref().update(u));
const dump = async () => { let out; await env.withSecurityRulesDisabled(async (c) => { out = (await c.database().ref().get()).val() || {}; }); return out; };
const as = (uid, email, verified = true) => env.authenticatedContext(uid, { email, email_verified: verified }).database();
const fulfilled = (rs) => rs.filter(r => r.status === 'fulfilled').length;
const assertConsistent = async () => assert.deepEqual(violations(await dump()), []);
const V2 = { id: 'v2', name: 'Sac + Sakal', price: 400, durationMin: 90 };
const TUE = () => futureDate(1), WED = () => futureDate(2), THU = () => futureDate(3);
const book = (who, p) => db(env, who).ref().update(bookingUpdate(p).updates);

beforeEach(async () => { await env.clearDatabase(); await seedBookingWorld(env); });

// =============================================================== anti-spam: active-booking holds
describe('anti-spam: at most 3 active bookings per customer and business', () => {
    const slots = ['0900', '1000', '1100', '1400', '1500'];
    test('three bookings succeed, the fourth is refused, and cancelling frees a hold again', async () => {
        const d = TUE();
        for (let i = 0; i < 3; i++) await assertSucceeds(book('cust1', { date: d, start: slots[i], aid: 'a' + i, hold: 's' + i }));
        for (const k of ['s0', 's1', 's2']) await assertFails(book('cust1', { date: d, start: slots[3], aid: 'a3', hold: k }));   // every hold is taken by a live booking
        await assertConsistent();
        const rec = (await dump()).appointments.bizA.s1.a1;
        await assertSucceeds(db(env, 'cust1').ref().update(cancelUpdate({ aid: 'a1', date: d, cells: Object.values(rec.cells), hold: 's1' })));
        await assertSucceeds(book('cust1', { date: d, start: slots[3], aid: 'a3', hold: 's1' }));
        await assertConsistent();
    });
    test('the limit is per customer and per business', async () => {
        const d = TUE();
        for (let i = 0; i < 3; i++) await assertSucceeds(book('cust1', { date: d, start: slots[i], aid: 'a' + i, hold: 's' + i }));
        await assertSucceeds(book('cust2', { date: d, start: '1400', aid: 'c2', uid: USERS.cust2, hold: 's0' }));             // another customer
        await assertSucceeds(db(env, 'cust1').ref().update(bookingUpdate({ bid: 'bizB', sid: 'sB', date: d, start: '0900', aid: 'b0', hold: 's0',
            svc: { id: 'vB', name: 'B service', price: 10, durationMin: 30 }, over: { staffName: 'B staff', businessName: 'Test Salon salon-b' } }).updates));   // another business
        await assertConsistent();
    });
    test('a booking must claim a valid hold of its own customer and business', async () => {
        const d = TUE(), { updates } = bookingUpdate({ date: d, start: '0900', aid: 'x1', hold: 's0' });
        const noHold = { ...updates }; delete noHold['customerHolds/' + USERS.cust1 + '/bizA/s0'];
        await assertFails(db(env, 'cust1').ref().update(noHold));                                                              // no hold claimed
        await assertFails(book('cust1', { date: d, start: '0900', aid: 'x1', hold: 's3' }));                                   // no such key
        const wrongBiz = { ...updates }; delete wrongBiz['customerHolds/' + USERS.cust1 + '/bizA/s0']; wrongBiz['customerHolds/' + USERS.cust1 + '/bizB/s0'] = 'x1';
        await assertFails(db(env, 'cust1').ref().update(wrongBiz));                                                            // hold of another business
        const foreign = { ...updates }; delete foreign['customerHolds/' + USERS.cust1 + '/bizA/s0']; foreign['customerHolds/' + USERS.cust2 + '/bizA/s0'] = 'x1';
        await assertFails(db(env, 'cust1').ref().update(foreign));                                                             // somebody else's hold
        const ghost = { ...updates, ['customerHolds/' + USERS.cust1 + '/bizA/s0']: 'someone-elses-id' };
        await assertFails(db(env, 'cust1').ref().update(ghost));                                                               // hold held by another appointment id
        assert.equal((await dump()).appointments, undefined);
    });
    test('holds cannot be stolen, overwritten while live, or forged', async () => {
        const d = TUE();
        await assertSucceeds(book('cust1', { date: d, start: '0900', aid: 'a0', hold: 's0' }));
        await assertFails(db(env, 'cust2').ref(`customerHolds/${USERS.cust1}/bizA/s1`).set('a0'));
        await assertFails(db(env, 'cust2').ref(`customerHolds/${USERS.cust1}/bizA/s0`).remove());
        await assertFails(db(env, 'cust1').ref(`customerHolds/${USERS.cust1}/bizA/s0`).set('other'));
        await assertFails(db(env, 'cust1').ref(`customerHolds/${USERS.cust1}/bizA/s0`).remove());          // still booked: not releasable
        await assertFails(db(env, 'ownerA').ref(`customerHolds/${USERS.cust1}/bizA/s0`).remove());
        await assertFails(db(env, 'cust1').ref(`customerHolds/${USERS.cust1}/bizA/s2`).set('ghost'));      // no such appointment
        for (const who of [null, 'cust2', 'ownerB']) await assertFails(db(env, who).ref(`customerHolds/${USERS.cust1}`).get());
        await assertSucceeds(db(env, 'cust1').ref(`customerHolds/${USERS.cust1}`).get());
        await assertConsistent();
    });
    test('closing an appointment without giving its hold back is refused for every actor', async () => {
        const d = TUE();
        await assertSucceeds(book('cust1', { date: d, start: '0900', aid: 'a0', hold: 's0' }));
        const rec = (await dump()).appointments.bizA.s1.a0, cells = Object.values(rec.cells);
        for (const [who, by] of [['cust1', 'customer'], ['ownerA', 'business'], ['staffA', 'business']]) {
            const u = cancelUpdate({ aid: 'a0', date: d, cells, hold: 's0', by }); delete u['customerHolds/' + USERS.cust1 + '/bizA/s0'];
            await assertFails(db(env, who).ref().update(u));
        }
        await assertFails(db(env, 'ownerA').ref().update({ 'appointments/bizA/s1/a0/status': 'completed', [`customerAppointments/${USERS.cust1}/a0/status`]: 'completed' }));
        await assertSucceeds(db(env, 'ownerA').ref().update({ 'appointments/bizA/s1/a0/status': 'completed', [`customerAppointments/${USERS.cust1}/a0/status`]: 'completed', [`customerHolds/${USERS.cust1}/bizA/s0`]: null }));
        await assertConsistent();
    });
    test('a hold cannot be claimed for an appointment that is not booked any more', async () => {
        await assertSucceeds(book('cust1', { date: TUE(), start: '0900', aid: 'a0', hold: 's0' }));
        const rec = (await dump()).appointments.bizA.s1.a0;
        await assertSucceeds(db(env, 'cust1').ref().update(cancelUpdate({ aid: 'a0', date: TUE(), cells: Object.values(rec.cells), hold: 's0' })));
        await assertFails(db(env, 'cust1').ref('customerHolds/' + USERS.cust1 + '/bizA/s1').set('a0'));   // wrong key and closed
        await assertFails(db(env, 'cust1').ref('customerHolds/' + USERS.cust1 + '/bizA/s0').set('a0'));   // right key but closed
        await assertConsistent();
    });
    test('holdKey is immutable', async () => {
        await assertSucceeds(book('cust1', { date: TUE(), start: '0900', aid: 'a0', hold: 's0' }));
        await assertFails(db(env, 'ownerA').ref('appointments/bizA/s1/a0/holdKey').set('s1'));
    });
    test('holds of appointments that are over can be taken over (cancelled earlier, or already started)', async function (t) {
        const past = daysFromNow(-3);
        if (past.slice(0, 4) !== String(new Date().getUTCFullYear())) return t.skip('reference calendar starts this January');
        for (let i = 0; i < 3; i++) await seedMany(bookingUpdate({ date: past, start: ['0900', '1000', '1100'][i], aid: 'old' + i, hold: 's' + i }).updates);
        await assertSucceeds(book('cust1', { date: TUE(), start: '0900', aid: 'n0', hold: 's0' }));                    // takes over a started booking's hold
        await assertFails(book('cust1', { date: TUE(), start: '1000', aid: 'n1', hold: 's0' }));                      // s0 is live again
        await assertSucceeds(book('cust1', { date: TUE(), start: '1000', aid: 'n1', hold: 's1' }));
    });
    test('concurrency: six parallel bookings of one customer never exceed three active holds', async () => {
        const d = TUE();
        const rs = await Promise.allSettled([0, 1, 2, 3, 4, 5].map(i => book('cust1', { date: d, start: ['0900', '0930', '1000', '1030', '1100', '1130'][i], aid: 'p' + i, hold: 's' + (i % 3) })));
        assert.equal(fulfilled(rs), 3);
        await assertConsistent();
    });
    test('concurrency: two bookings racing for the same hold: exactly one wins', async () => {
        const rs = await Promise.allSettled([book('cust1', { date: TUE(), start: '0900', aid: 'r1', hold: 's0' }), book('cust1', { date: TUE(), start: '1400', aid: 'r2', hold: 's0' })]);
        assert.equal(fulfilled(rs), 1);
        await assertConsistent();
    });
    test('timestamps cannot be forged', async () => {
        await assertFails(book('cust1', { date: TUE(), start: '0900', aid: 'f1', over: { createdAt: 1 } }));
        await assertFails(book('cust1', { date: TUE(), start: '0900', aid: 'f2', over: { createdAt: Date.now() + 3600000 } }));
    });
});

// =============================================================== anti-spam: business quota
describe('anti-spam: at most 3 business registrations per owner', () => {
    const reg = (uid, bid, slug, quota = 'q0') => ({
        [`businesses/${bid}/profile`]: profile(uid, slug), [`businessStatus/${bid}`]: 'pending',
        [`businessMembers/${bid}/${uid}`]: { role: 'owner' }, [`userBusinesses/${uid}/${bid}`]: 'owner', [`slugs/${slug}`]: bid,
        ...(quota ? { [`businessQuota/${uid}/${quota}`]: bid } : {})
    });
    test('three registrations, then refused; the platform admin can free a slot', async () => {
        const c = db(env, 'cust1');
        for (let i = 0; i < 3; i++) await assertSucceeds(c.ref().update(reg(USERS.cust1, 'n' + i, 'shop-' + i, 'q' + i)));
        await assertFails(c.ref().update(reg(USERS.cust1, 'n3', 'shop-3', 'q0')));                      // q0 is taken
        await assertFails(c.ref().update(reg(USERS.cust1, 'n3', 'shop-3', 'q3')));                      // no such slot
        await assertSucceeds(db(env, 'admin').ref(`businessQuota/${USERS.cust1}/q1`).remove());
        await assertSucceeds(c.ref().update(reg(USERS.cust1, 'n3', 'shop-3', 'q1')));
    });
    test('a registration must claim a slot for its own business and its own uid', async () => {
        const c = db(env, 'cust1');
        await assertFails(c.ref().update(reg(USERS.cust1, 'n0', 'shop-0', null)));                      // no quota claimed
        const other = reg(USERS.cust1, 'n0', 'shop-0', null); other[`businessQuota/${USERS.cust1}/q0`] = 'some-other-business';
        await assertFails(c.ref().update(other));
        await assertFails(db(env, 'cust2').ref().update({ ...reg(USERS.cust2, 'n9', 'shop-9', null), [`businessQuota/${USERS.cust1}/q0`]: 'n9' }));   // burning someone else's quota
        await assertFails(c.ref(`businessQuota/${USERS.cust2}/q0`).set('x'));
        await assertFails(db(env, 'cust2').ref(`businessQuota/${USERS.cust1}`).get());
        await assertSucceeds(c.ref(`businessQuota/${USERS.cust1}`).get());
    });
    test('concurrency: four parallel registrations fit three slots', async () => {
        const c = db(env, 'cust1');
        const rs = await Promise.allSettled([0, 1, 2, 3].map(i => c.ref().update(reg(USERS.cust1, 'n' + i, 'shop-' + i, 'q' + (i % 3)))));
        assert.equal(fulfilled(rs), 3);
    });
    test('unverified accounts cannot register at all', async () => {
        await assertFails(as('uid-new', 'new@x.com', false).ref().update(reg('uid-new', 'nx', 'shop-x', 'q0')));
    });
});

// =============================================================== privilege escalation matrix
describe('privilege escalation: who may write which sensitive field', () => {
    const WHO = [null, 'cust1', 'staffA', 'ownerB', 'ownerA', 'admin'];
    // [label, path, value, principals that may do it]
    const CASES = [
        ['become platform admin', () => 'platformAdmins/' + USERS.cust1, true, []],
        ['approve own business', () => 'businessStatus/bizA', 'suspended', ['admin']],
        ['re-register an existing business id', () => 'businessStatus/bizA', 'pending', ['admin']],
        ['make someone an owner', () => `businessMembers/bizA/${USERS.cust1}`, { role: 'owner' }, []],
        ['make someone staff with an unpaired record', () => `businessMembers/bizA/${USERS.cust1}`, { role: 'staff', staffId: 's2' }, []],
        ['change the business owner uid', () => 'businesses/bizA/profile/ownerUid', USERS.cust1, []],
        ['change the business slug', () => 'businesses/bizA/profile/slug', 'stolen', []],
        ['rename an approved business (only the admin: phase 11)', () => 'businesses/bizA/profile/name', 'New Name', ['admin']],
        ['take over a slug (even the admin: phase 11)', () => 'slugs/salon-a', 'bizB', []],
        ['publish a directory entry for another business', () => 'directory/bizA', { name: 'Test Salon salon-a', slug: 'salon-a', city: 'Zonguldak', category: 'berber' }, ['ownerA', 'admin']],
        ['poison the directory', () => 'directory/bizA/name', 'Evil', []],
        ['write reference tables', () => 'calendar/20300101', { wd: '1', day: 1 }, ['admin']],
        ['write the time grid', () => 'grid/0900/label', 'x', ['admin']],
        ['grant yourself a business (even the admin: phase 11)', () => `userBusinesses/${USERS.cust1}/bizA`, 'owner', []],
        ['edit a service price', () => 'businesses/bizA/services/v1/price', 1, ['ownerA']],
        ['change the cancel window', () => 'businesses/bizA/settings/cancelWindowHours', 0, ['ownerA']],
        ['edit another user\'s profile', () => `users/${USERS.cust2}`, { displayName: 'x', createdAt: 1 }, []],
        ['take another owner\'s business quota', () => `businessQuota/${USERS.ownerB}/q0`, 'bizB', ['ownerB', 'admin']],
        ['write a staff pairing (even the admin: phase 11)', () => 'staffAccounts/bizA/s2', USERS.cust1, []],
        ['create an invitation for own business', () => 'staffInvites/bizA/s2', { email: 'a@b.com', createdAt: Date.now(), expiresAt: Date.now() + 86400000 }, ['ownerA']],
        ['write an unknown top-level node', () => 'secret/anything', 1, []],
        ['write unknown fields in a profile', () => 'businesses/bizA/profile/isVerified', true, []]
    ];
    for (const [label, path, value, allowed] of CASES) {
        test(label, async () => {
            for (const who of WHO) {
                const ok = allowed.includes(who);
                // `staffA` is paired with s1 by the world; `admin`/owners come from helpers
                const run = () => db(env, who).ref(path()).set(value);
                if (ok) { await assertSucceeds(run()); await env.clearDatabase(); await seedBookingWorld(env); }
                else await assertFails(run());
            }
        });
    }
});

// =============================================================== nothing sensitive in public nodes
describe('information leaks: a crawler tries to read everything as each principal', () => {
    const NEEDLES = ['0532 111 22 33', 'Ayse Yilmaz', 'secret.invitee@example.com', '0555 000 99 88', 'Pending Street 7', USERS.cust1, USERS.staffA, 'ABCDEFGHP1'];
    const PUBLIC = [/^grid(\/|$)/, /^calendar(\/|$)/, /^directory(\/|$)/, /^slugs\/[^/]+$/,
        /^businesses\/[^/]+\/(profile|staff|services|settings|hours|staffHours|timeOff)(\/|$)/, /^slotLocks\/[^/]+\/[^/]+\/[0-9]{8}(\/|$)/];

    async function crawl(ctx, tree, path = '', depth = 0, out = []) {
        try { const s = await ctx.ref(path || '/').get(); out.push({ path, text: JSON.stringify(s.val()) }); return out; } catch (e) { /* denied: look deeper */ }
        if (tree && typeof tree === 'object' && depth < 7)
            for (const k of Object.keys(tree)) await crawl(ctx, tree[k], path ? path + '/' + k : k, depth + 1, out);
        return out;
    }
    beforeEach(async () => {
        await assertSucceeds(book('cust1', { date: TUE(), start: '1000', aid: 'apt1', count: 3, svc: V2, hold: 's0' }));
        await assertSucceeds(db(env, 'cust2').ref().update(bookingUpdate({ date: WED(), start: '1400', aid: 'apt2', uid: USERS.cust2, hold: 's0', over: { customerName: 'Burak Demir', customerPhone: '0533 222 33 44' } }).updates));
        await seedMany({
            'businessStatus/bizP': 'pending', 'businesses/bizP/profile': profile(USERS.ownerB, 'pending-shop', { phone: '0555 000 99 88', address: 'Pending Street 7' }),
            'staffInvites/bizA/s2': { email: 'secret.invitee@example.com', createdAt: Date.now(), expiresAt: Date.now() + 86400000 },
            ['businessMembers/bizA/' + USERS.staffA]: { role: 'staff', staffId: 's1' }, ['userBusinesses/' + USERS.staffA + '/bizA']: 'staff'
        });
    });
    for (const who of [null, 'cust2', 'ownerB']) {
        test(`as ${who || 'a visitor'}: no personal data is readable and only public nodes open`, async () => {
            const tree = await dump();
            const found = await crawl(db(env, who), tree);
            const text = found.map(f => f.text).join('\n');
            for (const n of NEEDLES) assert.ok(!text.includes(n), `leaked "${n}" to ${who || 'visitor'} via ${found.filter(f => f.text.includes(n)).map(f => f.path).join(', ')}`);
            for (const f of found) {
                if (who === 'ownerB' && /^(businessStatus\/bizB|businessMembers\/bizB|userBusinesses\/uid-owner-b|appointments\/bizB|staffAccounts\/bizB|staffInvites\/bizB|businesses\/bizP|businessQuota\/uid-owner-b)/.test(f.path)) continue;   // their own data
                if (who === 'cust2' && /^(customerAppointments|customerHolds|users)\/uid-cust-2|^appointments\/bizA\/s1\/apt2/.test(f.path)) continue;
                assert.ok(PUBLIC.some(rx => rx.test(f.path)), `unexpectedly readable by ${who || 'visitor'}: ${f.path}`);
            }
            assert.ok(found.length > 5, 'the crawler found the public nodes');
        });
    }
    test('positive control: the owner and the customer do see their own data', async () => {
        const tree = await dump();
        const owner = (await crawl(db(env, 'ownerA'), tree)).map(f => f.text).join('\n');
        assert.ok(owner.includes('0532 111 22 33') && owner.includes('secret.invitee@example.com'));
        const cust = (await crawl(db(env, 'cust1'), tree)).map(f => f.text).join('\n');
        assert.ok(cust.includes('Ayse Yilmaz') && !cust.includes('secret.invitee'));
    });
    test('pending and suspended businesses are invisible to the public', async () => {
        await assertFails(db(env).ref('businesses/bizP/profile').get());
        await seedMany({ 'businessStatus/bizA': 'suspended' });
        await assertFails(db(env).ref('businesses/bizA/profile').get());
        await assertFails(db(env).ref('businesses/bizA/staff').get());
        await assertFails(db(env).ref('slotLocks/bizA/s1/' + TUE()).get());
    });
});

// =============================================================== past appointments
describe('past appointments', () => {
    const past = daysFromNow(-3);
    const usable = past.slice(0, 4) === String(new Date().getUTCFullYear());
    beforeEach(async (t) => { if (usable) await seedMany(bookingUpdate({ date: past, start: '1000', aid: 'old', hold: 's0' }).updates); });
    test('customers cannot cancel or reschedule an appointment that already started', async function (t) {
        if (!usable) return t.skip('reference calendar starts this January');
        await assertFails(db(env, 'cust1').ref().update(cancelUpdate({ aid: 'old', date: past, cells: ['1000'], hold: 's0' })));
        await assertFails(db(env, 'cust1').ref().update(rescheduleUpdate({ aid: 'old', old: { date: past, cells: ['1000'] }, date: TUE(), start: '1400', count: 1 }).updates));
    });
    test('the business can still complete or cancel it; closing frees the hold', async function (t) {
        if (!usable) return t.skip('reference calendar starts this January');
        await assertSucceeds(db(env, 'ownerA').ref().update({ 'appointments/bizA/s1/old/status': 'completed', [`customerAppointments/${USERS.cust1}/old/status`]: 'completed', [`customerHolds/${USERS.cust1}/bizA/s0`]: null }));
        await assertFails(db(env, 'ownerA').ref('appointments/bizA/s1/old/status').set('booked'));
        await assertConsistent();
    });
    test('nobody can book or move into the past', async () => {
        await assertFails(book('cust1', { date: daysFromNow(-1), start: '1000', aid: 'late', hold: 's1' }));
        await assertSucceeds(book('cust1', { date: TUE(), start: '1000', aid: 'x', hold: 's1' }));
        await assertFails(db(env, 'ownerA').ref().update(rescheduleUpdate({ aid: 'x', old: { date: TUE(), cells: ['1000'] }, date: daysFromNow(-1), start: '1000', count: 1 }).updates));
    });
});

// =============================================================== invitations: more consistency
describe('invitation consistency', () => {
    const EMAIL = 'mehmet@example.com', ME = 'uid-mehmet';
    const inv = { email: EMAIL, createdAt: Date.now(), expiresAt: Date.now() + 86400000 };
    const claim = { 'staffAccounts/bizA/s2': ME, [`businessMembers/bizA/${ME}`]: { role: 'staff', staffId: 's2' }, [`userBusinesses/${ME}/bizA`]: 'staff', 'staffInvites/bizA/s2': null };
    beforeEach(async () => { await seedMany({ 'staffInvites/bizA/s2': inv }); });
    test('the invitee can neither rewrite nor extend the invitation', async () => {
        await assertFails(as(ME, EMAIL).ref('staffInvites/bizA/s2').set({ ...inv, expiresAt: Date.now() + 7 * 86400000 }));
        await assertFails(as(ME, EMAIL).ref('staffInvites/bizA/s2/expiresAt').set(Date.now() + 7 * 86400000));
        await assertFails(as(ME, EMAIL).ref('staffInvites/bizA/s2').remove());                   // deleting is only allowed as part of the pairing
    });
    test('concurrency: the same account claiming twice pairs exactly once', async () => {
        const rs = await Promise.allSettled([as(ME, EMAIL).ref().update(claim), as(ME, EMAIL).ref().update(claim)]);
        assert.ok(fulfilled(rs) >= 1);
        const v = await dump(); assert.equal(v.staffAccounts.bizA.s2, ME); assert.equal(v.staffInvites, undefined);
    });
    test('concurrency: claim racing a revoke leaves a consistent state', async () => {
        await Promise.allSettled([as(ME, EMAIL).ref().update(claim), db(env, 'ownerA').ref('staffInvites/bizA/s2').remove()]);
        const v = await dump(), paired = !!(v.staffAccounts && v.staffAccounts.bizA && v.staffAccounts.bizA.s2);
        assert.equal(!!(v.businessMembers && v.businessMembers.bizA && v.businessMembers.bizA[ME]), paired);
        assert.equal(!!(v.userBusinesses && v.userBusinesses[ME]), paired);
        assert.equal(!!(v.staffInvites && v.staffInvites.bizA && v.staffInvites.bizA.s2), false);
    });
    test('an unlinked staff account keeps no access and cannot re-pair without a new invitation', async () => {
        await assertSucceeds(as(ME, EMAIL).ref().update(claim));
        await assertSucceeds(as(ME, EMAIL).ref('appointments/bizA/s2').get());
        await assertSucceeds(db(env, 'ownerA').ref().update({ 'staffAccounts/bizA/s2': null, [`businessMembers/bizA/${ME}`]: null, [`userBusinesses/${ME}/bizA`]: null }));
        await assertFails(as(ME, EMAIL).ref('appointments/bizA/s2').get());
        await assertFails(as(ME, EMAIL).ref().update(claim));
    });
});

// =============================================================== randomised consistency (booking, cancel, reschedule, complete)
describe('randomised concurrent operations keep the schedule consistent', () => {
    function rng(seed) { let s = seed >>> 0; return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32; }
    const NAME = { [USERS.cust1]: 'cust1', [USERS.cust2]: 'cust2' };

    for (const seed of [11, 2026, 90210]) {
        test(`seed ${seed}: 14 rounds x 8 parallel operations`, async () => {
            const rand = rng(seed), pick = (a) => a[Math.floor(rand() * a.length)];
            const dates = [TUE(), WED(), THU()], starts = ['0900', '1000', '1100', '1400', '1500'];
            let ok = 0;
            for (let round = 0; round < 14; round++) {
                const state = await dump();
                const booked = [];
                for (const [sid, byId] of Object.entries((state.appointments || {}).bizA || {}))
                    for (const [aid, a] of Object.entries(byId)) if (a.status === 'booked') booked.push({ sid, aid, a });
                const ops = [];
                for (let i = 0; i < 8; i++) {
                    const kind = booked.length ? pick(['book', 'book', 'cancel', 'move', 'complete']) : 'book';
                    if (kind === 'book') {
                        const who = pick(['cust1', 'cust2']), uid = USERS[who], holds = ((state.customerHolds || {})[uid] || {}).bizA || {};
                        const free = ['s0', 's1', 's2'].filter(k => !holds[k]), long = rand() < 0.4;
                        ops.push(book(who, { uid, date: pick(dates), start: pick(starts), count: long ? 3 : 1, svc: long ? V2 : {}, aid: `r${round}_${i}`, hold: free.length ? pick(free) : 's0' }));
                    } else {
                        const { sid, aid, a } = pick(booked), cells = Object.values(a.cells), cust = NAME[a.customerUid];
                        if (kind === 'cancel') {
                            const bizSide = rand() < 0.5;
                            ops.push(db(env, bizSide ? 'ownerA' : cust).ref().update(cancelUpdate({ sid, aid, uid: a.customerUid, date: a.date, cells, hold: a.holdKey, by: bizSide ? 'business' : 'customer' })));
                        } else if (kind === 'complete') {
                            ops.push(db(env, 'ownerA').ref().update({ [`appointments/bizA/${sid}/${aid}/status`]: 'completed', [`customerAppointments/${a.customerUid}/${aid}/status`]: 'completed', [`customerHolds/${a.customerUid}/bizA/${a.holdKey}`]: null }));
                        } else {
                            const bizSide = rand() < 0.5;
                            ops.push(db(env, bizSide ? 'ownerA' : cust).ref().update(rescheduleUpdate({ sid, aid, uid: a.customerUid, old: { date: a.date, cells }, date: pick(dates), start: pick(starts), count: a.cellCount, rescheduleCount: (a.rescheduleCount || 0) + 1 }).updates));
                        }
                    }
                }
                ok += fulfilled(await Promise.allSettled(ops));
                const bad = violations(await dump());
                assert.deepEqual(bad, [], `round ${round}: ${bad.join('; ')}`);
            }
            assert.ok(ok > 10, 'a meaningful share of the operations succeeded (' + ok + ')');
            const v = await dump();
            for (const uid of [USERS.cust1, USERS.cust2]) assert.ok(Object.keys((((v.customerHolds || {})[uid] || {}).bizA) || {}).length <= 3);
        });
    }
});
