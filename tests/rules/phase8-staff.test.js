const { test, describe, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { assertFails, assertSucceeds } = require('@firebase/rules-unit-testing');
const { newEnv, db, USERS } = require('./helpers');
const { futureDate, bookingUpdate, seedBookingWorld } = require('./booking-fixtures');
const { cancelUpdate } = require('./booking-actions');

let env;
before(async () => { env = await newEnv(); });
after(async () => { await env.cleanup(); });

const seedRaw = (path, val) => env.withSecurityRulesDisabled(c => c.database().ref(path).set(val));
const seedMany = (u) => env.withSecurityRulesDisabled(c => c.database().ref().update(u));
const dump = async () => { let out; await env.withSecurityRulesDisabled(async (c) => { out = (await c.database().ref().get()).val() || {}; }); return out; };
// any account, with a chosen e-mail / verification state (the stock helper builds verified `<name>@test.dev` accounts)
const as = (uid, email, verified = true) => env.authenticatedContext(uid, { email, email_verified: verified }).database();

const SB = 'uid-staff-b';                       // a second, unrelated staff account (paired with s2)
const IN = 3600 * 1000, DAY = 24 * IN;
const invite = (email, over = {}) => ({ email, createdAt: Date.now(), expiresAt: Date.now() + 7 * DAY, ...over });
const claim = (uid, sid = 's1', bid = 'bizA') => ({
    [`staffAccounts/${bid}/${sid}`]: uid,
    [`businessMembers/${bid}/${uid}`]: { role: 'staff', staffId: sid },
    [`userBusinesses/${uid}/${bid}`]: 'staff',
    [`staffInvites/${bid}/${sid}`]: null
});

let date;
beforeEach(async () => {
    await env.clearDatabase(); await seedBookingWorld(env);
    // seedBookingWorld pairs staffA with s1; start every test from "nobody is paired yet"
    await seedMany({ 'staffAccounts/bizA/s1': null, ['businessMembers/bizA/' + USERS.staffA]: null });
    date = futureDate(1);
});

// ------------------------------------------------------------------ invitations & pairing
describe('inviting a staff member', () => {
    test('the owner invites an existing staff record; nobody else can', async () => {
        const inv = invite('mehmet@example.com');
        await assertSucceeds(db(env, 'ownerA').ref('staffInvites/bizA/s1').set(inv));
        for (const who of [null, 'staffA', 'cust1', 'ownerB']) await assertFails(db(env, who).ref('staffInvites/bizA/s2').set(inv));
    });
    test('invitation content is validated', async () => {
        const o = db(env, 'ownerA').ref('staffInvites/bizA/s1');
        await assertFails(o.set(invite('Mehmet@Example.com')));                              // must be lower-case
        await assertFails(o.set(invite('not-an-email')));
        await assertFails(o.set(invite('a@b.com', { expiresAt: Date.now() - 1000 })));        // already expired
        await assertFails(o.set(invite('a@b.com', { expiresAt: Date.now() + 30 * DAY })));    // too long-lived
        await assertFails(o.set({ email: 'a@b.com', createdAt: Date.now() }));                // missing expiry
        await assertFails(o.set({ ...invite('a@b.com'), role: 'owner' }));                    // no extra fields
        await assertSucceeds(o.set(invite('a@b.com')));
    });
    test('only for a staff record that exists and is not paired yet', async () => {
        await assertFails(db(env, 'ownerA').ref('staffInvites/bizA/nope').set(invite('a@b.com')));
        await assertFails(db(env, 'ownerA').ref('staffInvites/bizB/s1').set(invite('a@b.com')));     // not their business
        await seedRaw('staffAccounts/bizA/s1', USERS.staffA);
        await assertFails(db(env, 'ownerA').ref('staffInvites/bizA/s1').set(invite('a@b.com')));      // already paired
    });
    test('invitations are private: owner lists them, the invitee reads only their own, nobody else sees them', async () => {
        await seedRaw('staffInvites/bizA/s1', invite('mehmet@example.com'));
        await assertSucceeds(db(env, 'ownerA').ref('staffInvites/bizA').get());
        await assertSucceeds(as('x1', 'Mehmet@Example.com').ref('staffInvites/bizA/s1').get());       // e-mail compared case-insensitively
        for (const who of [null, 'cust1', 'staffA', 'ownerB']) await assertFails(db(env, who).ref('staffInvites/bizA/s1').get());
        await assertFails(as('x1', 'mehmet@example.com').ref('staffInvites/bizA').get());              // no listing
        await assertFails(as('x2', 'mehmet@example.com', false).ref('staffInvites/bizA/s1').get());    // unverified e-mail
        await assertFails(db(env, 'ownerB').ref('staffInvites').get());
    });
    test('the owner can revoke; other owners cannot', async () => {
        await seedRaw('staffInvites/bizA/s1', invite('a@b.com'));
        await assertFails(db(env, 'ownerB').ref('staffInvites/bizA/s1').remove());
        await assertFails(db(env, 'cust1').ref('staffInvites/bizA/s1').remove());
        await assertSucceeds(db(env, 'ownerA').ref('staffInvites/bizA/s1').remove());
    });
});

describe('claiming an invitation (pairing the account with the staff record)', () => {
    const EMAIL = 'mehmet@example.com', ME = 'uid-mehmet';
    beforeEach(async () => { await seedRaw('staffInvites/bizA/s1', invite(EMAIL)); });
    const me = (email = EMAIL, verified = true) => as(ME, email, verified);

    test('happy path: one atomic update pairs, creates the membership and consumes the invitation', async () => {
        await assertSucceeds(me().ref().update(claim(ME)));
        const v = await dump();
        assert.equal(v.staffAccounts.bizA.s1, ME);
        assert.deepEqual(v.businessMembers.bizA[ME], { role: 'staff', staffId: 's1' });
        assert.equal(v.userBusinesses[ME].bizA, 'staff');
        assert.equal(v.staffInvites, undefined);
        // and the new account can now read its own appointments node but nothing else
        await assertSucceeds(me().ref('appointments/bizA/s1').get());
    });
    test('the e-mail match ignores case', async () => {
        await assertSucceeds(as(ME, 'Mehmet@EXAMPLE.com').ref().update(claim(ME)));
    });
    test('wrong e-mail, unverified e-mail and anonymous users cannot claim', async () => {
        await assertFails(me('other@example.com').ref().update(claim(ME)));
        await assertFails(me(EMAIL, false).ref().update(claim(ME)));
        await assertFails(db(env, null).ref().update(claim(ME)));
        assert.equal((await dump()).staffAccounts, undefined);
    });
    test('expired invitations cannot be claimed', async () => {
        await seedRaw('staffInvites/bizA/s1/expiresAt', Date.now() - 1000);
        await assertFails(me().ref().update(claim(ME)));
    });
    test('an invitation is for ONE staff record: cannot claim another one', async () => {
        await assertFails(me().ref().update(claim(ME, 's2')));
        // nor claim s1 while the invitation was written for a different e-mail
        await seedRaw('staffInvites/bizA/s2', invite('someone@else.com'));
        await assertFails(me().ref().update(claim(ME, 's2')));
    });
    test('pairing for somebody else\'s uid is impossible', async () => {
        await assertFails(me().ref().update(claim('uid-victim')));
    });
    test('all-or-nothing: partial claims are rejected', async () => {
        const full = claim(ME);
        for (const drop of ['staffAccounts/bizA/s1', 'businessMembers/bizA/' + ME]) {
            const u = { ...full }; delete u[drop];
            await assertFails(me().ref().update(u));
        }
        const keepInvite = { ...full }; delete keepInvite['staffInvites/bizA/s1'];
        await assertFails(me().ref().update(keepInvite));                                    // the invitation must be consumed
        assert.equal((await dump()).staffAccounts, undefined);
    });
    test('a claim cannot smuggle in extra rights', async () => {
        const u = claim(ME); u[`businessMembers/bizA/${ME}`] = { role: 'staff', staffId: 's1', canEditHours: true };
        await assertFails(me().ref().update(u));
        const o = claim(ME); o[`businessMembers/bizA/${ME}`] = { role: 'owner' };
        await assertFails(me().ref().update(o));
        const w = claim(ME); w[`userBusinesses/${ME}/bizA`] = 'owner';
        await assertFails(me().ref().update(w));
    });
    test('without an invitation nobody can pair themselves, even in a fully consistent update', async () => {
        await seedRaw('staffInvites/bizA/s1', null);
        await assertFails(me().ref().update(claim(ME)));
        await assertFails(db(env, 'cust1').ref().update(claim(USERS.cust1)));
    });
    test('an invitation cannot be reused after it was consumed, nor can a paired record be re-claimed', async () => {
        await assertSucceeds(me().ref().update(claim(ME)));
        await seedRaw('staffInvites/bizA/s1', invite('thief@example.com'));                  // even a fresh invitation for another person
        await assertFails(as('uid-thief', 'thief@example.com').ref().update(claim('uid-thief')));
        assert.equal((await dump()).staffAccounts.bizA.s1, ME);
    });
    test('suspended or pending businesses cannot onboard staff', async () => {
        await seedRaw('businessStatus/bizA', 'suspended');
        await assertFails(me().ref().update(claim(ME)));
    });
    test('the claim cannot touch another business', async () => {
        await assertFails(me().ref().update(claim(ME, 'sB', 'bizB')));                        // bizB never invited this account
        const u = { ...claim(ME), ['businessMembers/bizB/' + ME]: { role: 'staff', staffId: 's1' } };
        await assertFails(me().ref().update(u));
    });
    test('the owner can still not write staffAccounts directly; they can unlink', async () => {
        await assertFails(db(env, 'ownerA').ref('staffAccounts/bizA/s1').set(USERS.cust1));
        await assertSucceeds(me().ref().update(claim(ME)));
        const o = db(env, 'ownerA');
        await assertSucceeds(o.ref().update({ 'staffAccounts/bizA/s1': null, [`businessMembers/bizA/${ME}`]: null, [`userBusinesses/${ME}/bizA`]: null }));
        await assertFails(me().ref('appointments/bizA/s1').get());                            // access is gone immediately
        await assertSucceeds(o.ref('staffInvites/bizA/s1').set(invite('new@example.com')));   // and the record can be invited again
    });
});

// ------------------------------------------------------------------ what a paired staff member may and may not do
describe('staff isolation', () => {
    const ME = 'uid-mehmet', ME2 = SB;
    let a, b;                                             // staff of s1 / staff of s2 (same business)
    beforeEach(async () => {
        await seedMany({
            'businesses/bizA/staff/s2/active': true,
            'businesses/bizA/services/v1/staffIds/s2': true,
            'staffAccounts/bizA/s1': ME, [`businessMembers/bizA/${ME}`]: { role: 'staff', staffId: 's1' }, [`userBusinesses/${ME}/bizA`]: 'staff',
            'staffAccounts/bizA/s2': ME2, [`businessMembers/bizA/${ME2}`]: { role: 'staff', staffId: 's2' }, [`userBusinesses/${ME2}/bizA`]: 'staff',
            ...bookingUpdate({ date, start: '1000', aid: 'aptS1' }).updates,
            ...bookingUpdate({ sid: 's2', uid: USERS.cust2, date, start: '1000', aid: 'aptS2' }).updates
        });
        a = as(ME, 'mehmet@example.com'); b = as(ME2, 'ali@example.com');
    });
    const slot = (sid, aid, uid) => ({ sid, aid, uid, date, cells: ['1000'] });

    test('a staff member reads only their own appointments (and only through their own staff node)', async () => {
        const mine = await assertSucceeds(a.ref('appointments/bizA/s1').get());
        assert.deepEqual(Object.keys(mine.val()), ['aptS1']);
        await assertFails(a.ref('appointments/bizA/s2').get());
        await assertFails(a.ref('appointments/bizA/s2/aptS2').get());
        await assertFails(a.ref('appointments/bizA').get());
        await assertFails(a.ref('appointments/bizB/sB').get());
        await assertFails(a.ref('appointments').get());
        // and the colleague sees the mirror image
        await assertSucceeds(b.ref('appointments/bizA/s2').get());
        await assertFails(b.ref('appointments/bizA/s1/aptS1').get());
        await assertFails(b.ref('appointments/bizA/s1').get());
    });
    test('indexed queries cannot bypass it (date range on another staff node)', async () => {
        await assertFails(a.ref('appointments/bizA/s2').orderByChild('date').startAt(date).endAt(date).get());
        await assertSucceeds(a.ref('appointments/bizA/s1').orderByChild('date').startAt(date).endAt(date).get());
    });
    test('no access to other people\'s customer records or the pairing data', async () => {
        await assertFails(a.ref(`customerAppointments/${USERS.cust2}`).get());
        await assertFails(a.ref(`customerAppointments/${USERS.cust1}/aptS1`).get());
        await assertFails(a.ref('staffAccounts/bizA').get());
        await assertSucceeds(a.ref('staffAccounts/bizA/s1').get());                          // their own pairing only
        await assertFails(a.ref('staffAccounts/bizA/s2').get());
        await assertFails(a.ref('staffInvites/bizA').get());
        await assertFails(a.ref('businessMembers/bizA').get());
        await assertSucceeds(a.ref(`businessMembers/bizA/${ME}`).get());
        await assertFails(a.ref(`businessMembers/bizA/${ME2}`).get());
        await assertFails(a.ref(`userBusinesses/${ME2}`).get());
        await assertFails(a.ref('users/' + USERS.cust1).get());
    });
    test('the public staff list contains no account identifiers', async () => {
        const snap = await assertSucceeds(as('anyone', 'x@y.com').ref('businesses/bizA/staff').get());
        for (const s of Object.values(snap.val())) assert.deepEqual(Object.keys(s).filter(k => !['name', 'title', 'active', 'createdAt'].includes(k)), []);
    });
    test('a staff member works only on their own appointments', async () => {
        await assertSucceeds(a.ref().update(cancelUpdate({ ...slot('s1', 'aptS1', USERS.cust1), by: 'business' })));
        await assertFails(a.ref().update(cancelUpdate({ ...slot('s2', 'aptS2', USERS.cust2), by: 'business' })));    // colleague's
        await assertFails(a.ref('appointments/bizA/s2/aptS2/status').set('completed'));
        await assertSucceeds(b.ref().update({ 'appointments/bizA/s2/aptS2/status': 'completed', [`customerAppointments/${USERS.cust2}/aptS2/status`]: 'completed', [`customerHolds/${USERS.cust2}/bizA/s0`]: null }));
    });
    test('no business settings, prices, services, other staff, profile or hours of the business', async () => {
        await assertFails(a.ref('businesses/bizA/settings/slotMinutes').set(60));
        await assertFails(a.ref('businesses/bizA/settings/cancelWindowHours').set(0));
        await assertFails(a.ref('businesses/bizA/services/v1/price').set(1));
        await assertFails(a.ref('businesses/bizA/services/v1/active').set(false));
        await assertFails(a.ref('businesses/bizA/services/new').set({ name: 'x', price: 1, durationMin: 30, active: true, createdAt: 1 }));
        await assertFails(a.ref('businesses/bizA/staff/s2/active').set(false));
        await assertFails(a.ref('businesses/bizA/staff/s1/name').set('Boss'));
        await assertFails(a.ref('businesses/bizA/profile/name').set('Hijacked'));
        await assertFails(a.ref('businesses/bizA/hours/0').set({ closed: true }));
        await assertFails(a.ref('businessStatus/bizA').set('suspended'));
        await assertFails(a.ref('directory/bizA/name').set('x'));
    });
    test('no way to promote themselves or add/remove members', async () => {
        await assertFails(a.ref(`businessMembers/bizA/${ME}`).set({ role: 'owner' }));
        await assertFails(a.ref(`businessMembers/bizA/${ME}/canEditHours`).set(true));
        await assertFails(a.ref(`businessMembers/bizA/${ME}`).set({ role: 'staff', staffId: 's2' }));         // take over the colleague's calendar
        await assertFails(a.ref(`businessMembers/bizA/${ME}`).remove());
        await assertFails(a.ref('staffAccounts/bizA/s2').set(ME));
        await assertFails(a.ref('platformAdmins/' + ME).set(true));
        await assertFails(a.ref('grid/0900/label').set('x'));
        await assertFails(a.ref('calendar/20300101').set({ wd: '1', day: 1 }));
        await assertFails(a.ref('slugs/new-slug').set('bizA'));
    });
    test('hours and time off: only with the canEditHours grant, and only their own', async () => {
        const mine = { open: '10:00', close: '16:00' };
        await assertFails(a.ref('businesses/bizA/staffHours/s1/0').set(mine));                              // no grant yet
        await assertFails(a.ref(`businesses/bizA/timeOff/s1/${date}/t0`).set({ from: '13:00', to: '15:00' }));
        await assertSucceeds(db(env, 'ownerA').ref(`businessMembers/bizA/${ME}/canEditHours`).set(true));   // only the owner grants it
        await assertSucceeds(a.ref('businesses/bizA/staffHours/s1/0').set(mine));
        await assertSucceeds(a.ref(`businesses/bizA/timeOff/s1/${date}/t0`).set({ from: '13:00', to: '15:00' }));
        await assertFails(a.ref('businesses/bizA/staffHours/s2/0').set(mine));                              // colleague's schedule
        await assertFails(a.ref(`businesses/bizA/timeOff/s2/${date}/t0`).set({ from: '13:00', to: '15:00' }));
        await assertFails(a.ref('businesses/bizA/hours/0').set({ open: '00:00', close: '24:00' }));         // business hours stay with the owner
        await assertFails(b.ref('businesses/bizA/staffHours/s1/0').set(mine));                              // the colleague has no grant either
        await assertSucceeds(db(env, 'ownerA').ref(`businessMembers/bizA/${ME}/canEditHours`).remove());
        await assertFails(a.ref('businesses/bizA/staffHours/s1/1').set(mine));                              // revoked again
    });
    test('their own time off really removes slots from the booking rules', async () => {
        await seedMany({ [`businessMembers/bizA/${ME}/canEditHours`]: true });
        await assertSucceeds(a.ref(`businesses/bizA/timeOff/s1/${date}/t0`).set({ from: '09:00', to: '24:00' }));
        await assertFails(db(env, 'cust2').ref().update(bookingUpdate({ date, start: '1400', aid: 'aptX', uid: USERS.cust2 }).updates));
    });
    test('a staff member of another business has none of this', async () => {
        const other = as('uid-other-staff', 'o@x.com');
        await seedMany({ 'staffAccounts/bizB/sB': 'uid-other-staff', 'businessMembers/bizB/uid-other-staff': { role: 'staff', staffId: 'sB' } });
        await assertFails(other.ref('appointments/bizA/s1').get());
        await assertFails(other.ref().update(cancelUpdate({ ...slot('s1', 'aptS1', USERS.cust1), by: 'business' })));
        await assertFails(other.ref('businesses/bizA/staffHours/s1/0').set({ closed: true }));
        await assertSucceeds(other.ref('appointments/bizB/sB').get());
    });
    test('an owner sees all staff of their business and nothing of other businesses', async () => {
        const o = db(env, 'ownerA');
        await assertSucceeds(o.ref('appointments/bizA').get());
        await assertSucceeds(o.ref('staffAccounts/bizA').get());
        await assertFails(db(env, 'ownerB').ref('appointments/bizA').get());
        await assertFails(db(env, 'ownerB').ref('staffAccounts/bizA').get());
        await assertFails(db(env, 'ownerB').ref('businessMembers/bizA').get());
    });
});
