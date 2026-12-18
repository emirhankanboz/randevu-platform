const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', '..', 'public', 'js', 'availability.js')).href);

// 2027-01-04 is a Monday. "now" is fixed: Sunday 2027-01-03 12:00 Istanbul (UTC+3) = 09:00Z
const NOW = Date.UTC(2027, 0, 3, 9, 0);
const MON = '20270104', TUE = '20270105', SUN = '20270110';
const day = (o = {}) => ({ open: '09:00', close: '18:00', ...o });
const week = (o = {}) => ({ 0: day(), 1: day(), 2: day(), 3: day(), 4: day(), 5: day(), 6: { closed: true }, ...o });
const baseData = (o = {}) => ({
    staff: { s1: { name: 'A', active: true }, s2: { name: 'B', active: true } },
    services: { v1: { name: 'Cut', durationMin: 30, active: true, staffIds: { s1: true, s2: true } } },
    settings: { slotMinutes: 30, maxAdvanceDays: 60 }, hours: week(), staffHours: {}, timeOff: {}, ...o
});
let A;
const run = async (data, date = MON, extra = {}) => {
    A ??= await load();
    return A.availability({ data, serviceId: 'v1', date, now: NOW, ...extra });
};

describe('availability engine', () => {
    test('weekday mapping and date helpers', async () => {
        A ??= await load();
        assert.equal(A.weekdayOf('20270104'), 0);   // Monday
        assert.equal(A.weekdayOf('20270110'), 6);   // Sunday
        assert.equal(A.addDays('20271231', 1), '20280101');
        assert.deepEqual(A.nowIn('Europe/Istanbul', Date.UTC(2027, 0, 3, 21, 30)), { date: '20270104', minutes: 30 }); // crosses midnight in UTC+3
    });
    test('full day on a 30-minute grid', async () => {
        const r = await run(baseData());
        assert.equal(r.s1[0], '09:00');
        assert.equal(r.s1.at(-1), '17:30');   // 30 min service must end by 18:00
        assert.equal(r.s1.length, 18);
    });
    test('closed day gives nothing', async () => { assert.deepEqual((await run(baseData(), SUN)).s1, []); });
    test('lunch break removes overlapping slots', async () => {
        const r = await run(baseData({ hours: week({ 0: day({ breaks: { b0: { from: '12:00', to: '13:00' } } }) }) }));
        assert.ok(!r.s1.includes('12:00') && !r.s1.includes('12:30'));
        assert.ok(r.s1.includes('11:30') && r.s1.includes('13:00'));
    });
    test('service duration needs consecutive free cells', async () => {
        const d = baseData({ hours: week({ 0: day({ breaks: { b0: { from: '12:00', to: '13:00' } } }) }) });
        d.services.v1.durationMin = 90;                                   // 3 cells
        const r = await run(d);
        assert.ok(!r.s1.includes('11:00') && !r.s1.includes('11:30') && !r.s1.includes('12:30')); // would run into the break
        assert.ok(r.s1.includes('10:30') && r.s1.includes('13:00'));
        assert.equal(r.s1.at(-1), '16:30');                               // 16:30 + 90 = 18:00
    });
    test('duration is rounded up to whole cells', async () => {
        const d = baseData(); d.services.v1.durationMin = 40;             // 2 cells = 60 min
        assert.equal((await run(d)).s1.at(-1), '17:00');
    });
    test('staff hours narrow business hours but never extend them', async () => {
        const d = baseData({ staffHours: { s1: { 0: day({ open: '10:00', close: '20:00' }), 1: { closed: true } } } });
        const r = await run(d);
        assert.equal(r.s1[0], '10:00'); assert.equal(r.s1.at(-1), '17:30'); // clipped to business 18:00
        assert.equal(r.s2[0], '09:00');                                    // colleague unaffected
        assert.deepEqual((await run(d, TUE)).s1, []);                      // personal day off
    });
    test('staff-specific breaks add to business breaks', async () => {
        const d = baseData({ staffHours: { s1: { 0: day({ breaks: { b0: { from: '15:00', to: '16:00' } } }) } } });
        const r = await run(d);
        assert.ok(!r.s1.includes('15:00') && r.s2.includes('15:00'));
    });
    test('time off: whole day and partial blocks', async () => {
        const d = baseData({ timeOff: { s1: { [MON]: { x: { from: '00:00', to: '24:00' } }, [TUE]: { y: { from: '14:00', to: '16:00' } } } } });
        assert.deepEqual((await run(d)).s1, []);
        const t = (await run(d, TUE)).s1;
        assert.ok(!t.includes('14:00') && !t.includes('15:30') && t.includes('13:30') && t.includes('16:00'));
    });
    test('inactive staff and inactive/unassigned services are never offered', async () => {
        const d = baseData(); d.staff.s1.active = false;
        assert.deepEqual(Object.keys(await run(d)), ['s2']);
        const d2 = baseData(); d2.services.v1.active = false;
        assert.deepEqual(await run(d2), {});
        const d3 = baseData(); d3.services.v1.staffIds = { s2: true };
        assert.deepEqual(Object.keys(await run(d3)), ['s2']);
        assert.deepEqual(await run(baseData(), MON, { serviceId: 'ghost' }), {});
    });
    test('past dates and elapsed time today are excluded', async () => {
        A ??= await load();
        assert.deepEqual((await run(baseData(), '20270102')).s1, []);       // yesterday
        // today = Monday 2027-01-04, now = 13:10 Istanbul
        const now = Date.UTC(2027, 0, 4, 10, 10);
        const r = A.availability({ data: baseData(), serviceId: 'v1', date: MON, now });
        assert.equal(r.s1[0], '13:30');
    });
    test('booking horizon (maxAdvanceDays)', async () => {
        const d = baseData({ settings: { slotMinutes: 30, maxAdvanceDays: 7 } });
        assert.ok((await run(d, '20270110')).s1 !== undefined);            // 7 days ahead = Sunday, closed -> []
        assert.ok((await run(d, '20270111')).s1.length === 0);             // 8 days ahead
        assert.ok((await run(d, '20270109')).s1.length > 0);               // Saturday, 6 days ahead
    });
    test('already booked cells block overlapping starts', async () => {
        const d = baseData({ booked: { s1: ['10:00', '10:30'] } });
        d.services.v1.durationMin = 60;
        const r = await run(d);
        assert.ok(!r.s1.includes('09:30') && !r.s1.includes('10:00') && !r.s1.includes('10:30'));
        assert.ok(r.s1.includes('09:00') && r.s1.includes('11:00') && r.s2.includes('10:00'));
    });
    test('15 and 60 minute grids', async () => {
        const d15 = baseData({ settings: { slotMinutes: 15, maxAdvanceDays: 60 } });
        assert.ok((await run(d15)).s1.includes('09:15'));
        const d60 = baseData({ settings: { slotMinutes: 60, maxAdvanceDays: 60 } });
        assert.deepEqual((await run(d60)).s1.slice(0, 2), ['09:00', '10:00']);
    });
    test('opening time off the grid starts at the next grid cell', async () => {
        const d = baseData({ hours: week({ 0: day({ open: '09:10' }) }) });
        assert.equal((await run(d)).s1[0], '09:30');
    });
    test('missing hours (no schedule configured) means no availability', async () => {
        assert.deepEqual((await run(baseData({ hours: {} }))).s1, []);
    });
});
