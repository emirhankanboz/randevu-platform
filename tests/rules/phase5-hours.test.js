const { test, describe, before, after, beforeEach } = require('node:test');
const { assertFails, assertSucceeds } = require('@firebase/rules-unit-testing');
const { newEnv, db, USERS, seedBusiness, seedAdmin } = require('./helpers');

let env;
before(async () => { env = await newEnv(); });
after(async () => { await env.cleanup(); });
const seed = (path, val) => env.withSecurityRulesDisabled(c => c.database().ref(path).set(val));

beforeEach(async () => {
    await env.clearDatabase(); await seedAdmin(env);
    await seedBusiness(env, 'bizA', USERS.ownerA, 'salon-a');
    await seedBusiness(env, 'bizB', USERS.ownerB, 'salon-b');
    await seed('businesses/bizA/staff/s1', { name: 'Mehmet', active: true, createdAt: 1 }); await seed('staffAccounts/bizA/s1', USERS.staffA);
    await seed('businesses/bizA/staff/s2', { name: 'Ali', active: true, createdAt: 1 });
    await seed('businesses/bizB/staff/sB', { name: 'B staff', active: true, createdAt: 1 });
    await seed('businessMembers/bizA/' + USERS.staffA, { role: 'staff', staffId: 's1', canEditHours: true });
});

const day = (over = {}) => ({ open: '09:00', close: '18:00', ...over });

describe('business weekly hours and settings', () => {
    test('owner sets a full week incl. closed day and lunch break', async () => {
        const a = db(env, 'ownerA');
        await assertSucceeds(a.ref('businesses/bizA/hours').set({
            0: day({ breaks: { b0: { from: '12:30', to: '13:30' } } }), 1: day(), 2: day(), 3: day(), 4: day(), 5: day({ close: '24:00' }), 6: { closed: true }
        }));
    });
    test('invalid day shapes are rejected', async () => {
        const r = (p, v) => db(env, 'ownerA').ref('businesses/bizA/hours/' + p).set(v);
        await assertFails(r('7', day()));                                   // weekday out of range
        await assertFails(r('1', day({ open: '18:00', close: '09:00' })));  // close before open
        await assertFails(r('1', day({ open: '9:00' })));                   // bad time format
        await assertFails(r('1', day({ open: '24:00', close: '24:00' })));  // 24:00 only as end
        await assertFails(r('1', { open: '09:00' }));                       // missing close
        await assertFails(r('1', { closed: true, open: '09:00', close: '10:00' }));
        await assertFails(r('1', { closed: false }));
        await assertFails(r('1', day({ extra: 1 })));
    });
    test('breaks must lie inside opening hours and be well formed', async () => {
        const r = (v) => db(env, 'ownerA').ref('businesses/bizA/hours/1').set(day({ breaks: v }));
        await assertSucceeds(r({ b0: { from: '12:00', to: '13:00' }, b1: { from: '15:00', to: '15:15' } }));
        await assertFails(r({ b0: { from: '08:00', to: '10:00' } }));      // starts before opening
        await assertFails(r({ b0: { from: '17:00', to: '19:00' } }));      // ends after closing
        await assertFails(r({ b0: { from: '13:00', to: '12:00' } }));      // reversed
        await assertFails(r({ b9: { from: '12:00', to: '13:00' } }));      // key not allowed (max 4 breaks)
        await assertFails(r({ b0: { from: '12:00' } }));
    });
    test('a partial update cannot break the day invariants', async () => {
        await seed('businesses/bizA/hours/1', day({ breaks: { b0: { from: '12:00', to: '13:00' } } }));
        const a = db(env, 'ownerA');
        await assertFails(a.ref('businesses/bizA/hours/1/close').set('08:00'));
        await assertFails(a.ref('businesses/bizA/hours/1/open').set('12:30'));  // would cut the break
        await assertSucceeds(a.ref('businesses/bizA/hours/1/close').set('19:00'));
    });
    test('settings validation', async () => {
        const r = (v) => db(env, 'ownerA').ref('businesses/bizA/settings').set(v);
        await assertSucceeds(r({ slotMinutes: 30, maxAdvanceDays: 60, cancelWindowHours: 2 }));
        await assertFails(r({ slotMinutes: 20, maxAdvanceDays: 60 }));
        await assertFails(r({ slotMinutes: 30, maxAdvanceDays: 0 }));
        await assertFails(r({ slotMinutes: 30, maxAdvanceDays: 181 }));
        await assertFails(r({ slotMinutes: 30, maxAdvanceDays: 10.5 }));
        await assertFails(r({ slotMinutes: 30, maxAdvanceDays: 60, other: 1 }));
        await assertFails(r({ maxAdvanceDays: 60 }));
    });
    test('only the owner writes business hours/settings (not staff, customers, other owners, admin)', async () => {
        for (const who of [null, 'cust1', 'staffA', 'ownerB', 'admin']) {
            await assertFails(db(env, who).ref('businesses/bizA/hours/1').set(day()));
            await assertFails(db(env, who).ref('businesses/bizA/settings').set({ slotMinutes: 30, maxAdvanceDays: 60 }));
        }
    });
});

describe('staff-specific hours', () => {
    test('owner sets an override and can remove it', async () => {
        const a = db(env, 'ownerA');
        await assertSucceeds(a.ref('businesses/bizA/staffHours/s2/2').set(day({ open: '10:00' })));
        await assertSucceeds(a.ref('businesses/bizA/staffHours/s2/3').set({ closed: true }));
        await assertSucceeds(a.ref('businesses/bizA/staffHours/s2').remove());
    });
    test('override must reference an existing staff member of the same business', async () => {
        const a = db(env, 'ownerA');
        await assertFails(a.ref('businesses/bizA/staffHours/ghost/1').set(day()));
        await assertFails(a.ref('businesses/bizA/staffHours/sB/1').set(day()));
    });
    test('staff may edit only their own schedule, and only with canEditHours', async () => {
        const s = db(env, 'staffA');
        await assertSucceeds(s.ref('businesses/bizA/staffHours/s1/1').set(day({ open: '10:00' })));
        await assertFails(s.ref('businesses/bizA/staffHours/s2/1').set(day()));          // colleague
        await assertFails(s.ref('businesses/bizA/hours/1').set(day()));                  // business hours
        await seed('businessMembers/bizA/' + USERS.staffA, { role: 'staff', staffId: 's1', canEditHours: false });
        await assertFails(s.ref('businesses/bizA/staffHours/s1/1').set(day()));
        await seed('businessMembers/bizA/' + USERS.staffA, { role: 'staff', staffId: 's1' });
        await assertFails(s.ref('businesses/bizA/staffHours/s1/1').set(day()));
    });
    test('customers, other owners and visitors cannot write staff hours', async () => {
        for (const who of [null, 'cust1', 'ownerB', 'admin'])
            await assertFails(db(env, who).ref('businesses/bizA/staffHours/s1/1').set(day()));
    });
    test('staff of business B cannot touch business A', async () => {
        await seed('businessMembers/bizB/' + USERS.cust2, { role: 'staff', staffId: 'sB', canEditHours: true });
        await assertFails(db(env, 'cust2').ref('businesses/bizA/staffHours/s1/1').set(day()));
        await assertFails(db(env, 'cust2').ref('businesses/bizA/staffHours/sB/1').set(day()));
        await assertSucceeds(db(env, 'cust2').ref('businesses/bizB/staffHours/sB/1').set(day()));
    });
});

describe('time off and non-working intervals', () => {
    const off = (over = {}) => ({ from: '00:00', to: '24:00', ...over });
    test('owner and the staff member themselves add and remove blocks', async () => {
        await assertSucceeds(db(env, 'ownerA').ref('businesses/bizA/timeOff/s1/20270105/t1').set(off()));
        await assertSucceeds(db(env, 'staffA').ref('businesses/bizA/timeOff/s1/20270106/t1').set(off({ from: '14:00', to: '16:00', note: 'Doktor' })));
        await assertSucceeds(db(env, 'staffA').ref('businesses/bizA/timeOff/s1/20270106/t1').remove());
        await assertSucceeds(db(env, 'ownerA').ref('businesses/bizA/timeOff/s2/20270107/t1').set(off()));
    });
    test('validation: date key, ordering, format, extra fields', async () => {
        const r = (date, v, blk = 't1') => db(env, 'ownerA').ref(`businesses/bizA/timeOff/s1/${date}/${blk}`).set(v);
        await assertFails(r('2027-01-05', off()));
        await assertFails(r('20271305', off()));
        await assertFails(r('20270105', off({ from: '16:00', to: '14:00' })));
        await assertFails(r('20270105', off({ from: '9:00' })));
        await assertFails(r('20270105', off({ x: 1 })));
        await assertFails(r('20270105', off(), 'bad key!'));
        await assertFails(r('20270105', off(), 't4'));                       // at most four blocks per day
    });
    test('staff cannot manage a colleague, other tenants cannot manage anyone', async () => {
        await assertFails(db(env, 'staffA').ref('businesses/bizA/timeOff/s2/20270105/t1').set(off()));
        await assertFails(db(env, 'ownerB').ref('businesses/bizA/timeOff/s1/20270105/t1').set(off()));
        await assertFails(db(env, 'cust1').ref('businesses/bizA/timeOff/s1/20270105/t1').set(off()));
        await assertFails(db(env, 'ownerB').ref('businesses/bizA/timeOff/s1/20270105/t1').remove());
        await assertFails(db(env, 'ownerA').ref('businesses/bizA/timeOff/sB/20270105/t1').set(off()));
    });
});

describe('visibility of schedule data', () => {
    beforeEach(async () => {
        await seed('businesses/bizA/hours/1', day());
        await seed('businesses/bizA/settings', { slotMinutes: 30, maxAdvanceDays: 60 });
        await seed('businesses/bizA/staffHours/s1/1', day());
        await seed('businesses/bizA/timeOff/s1/20270105/t1', { from: '00:00', to: '24:00' });
    });
    test('public for approved businesses (needed to compute availability)', async () => {
        for (const p of ['hours', 'settings', 'staffHours', 'timeOff']) {
            await assertSucceeds(db(env).ref('businesses/bizA/' + p).get());
            await assertSucceeds(db(env, 'cust1').ref('businesses/bizA/' + p).get());
        }
    });
    test('hidden while pending/suspended, except owner, members and admin', async () => {
        for (const st of ['pending', 'suspended']) {
            await seed('businessStatus/bizA', st);
            for (const p of ['hours', 'settings', 'staffHours', 'timeOff']) {
                await assertFails(db(env).ref('businesses/bizA/' + p).get());
                await assertFails(db(env, 'ownerB').ref('businesses/bizA/' + p).get());
                await assertSucceeds(db(env, 'ownerA').ref('businesses/bizA/' + p).get());
                await assertSucceeds(db(env, 'staffA').ref('businesses/bizA/' + p).get());
                await assertSucceeds(db(env, 'admin').ref('businesses/bizA/' + p).get());
            }
        }
    });
});
