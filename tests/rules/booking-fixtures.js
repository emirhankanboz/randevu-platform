// Shared fixtures for the booking tests: a bookable business, reference tables and date helpers.
const { USERS, seedBusiness, seedAdmin } = require('./helpers');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const loadRef = () => import(pathToFileURL(path.join(__dirname, '..', '..', 'public', 'js', 'reference.js')).href);

const pad = (n) => String(n).padStart(2, '0');
const fmt = (d) => d.getUTCFullYear() + pad(d.getUTCMonth() + 1) + pad(d.getUTCDate());

// First date at least `minDays` ahead (UTC calendar day, safely in the future for Istanbul) with the given weekday (0 = Monday).
function futureDate(weekday, minDays = 2) {
    const d = new Date(Date.now() + minDays * 86400000);
    while ((d.getUTCDay() + 6) % 7 !== weekday) d.setUTCDate(d.getUTCDate() + 1);
    return fmt(d);
}
const daysFromNow = (n) => fmt(new Date(Date.now() + n * 86400000));

function cellsFor(start, count, slot = 30) {
    const m = Number(start.slice(0, 2)) * 60 + Number(start.slice(2));
    const key = (x) => pad(Math.floor(x / 60)) + pad(x % 60);
    return { cells: Array.from({ length: count }, (_, i) => key(m + i * slot)), endKey: key(m + count * slot) };
}

// Anti-spam holds: each customer has 3 hold keys per business; fixtures hand them out round-robin (reset per world).
const holdCounter = new Map();
const nextHold = (uid, bid) => { const k = uid + '|' + bid, n = holdCounter.get(k) || 0; holdCounter.set(k, n + 1); return 's' + (n % 3); };

// Builds the multi-path update a client would send for a booking.
function bookingUpdate({ bid = 'bizA', sid = 's1', uid = USERS.cust1, aid = 'apt1', date, start, count = 1, slot = 30, svc = {}, over = {}, locks = true, hold = nextHold(uid, bid) }) {
    const { cells, endKey } = cellsFor(start, count, slot);
    const rec = {
        customerUid: uid, customerName: 'Ayse Yilmaz', customerPhone: '0532 111 22 33',
        serviceId: svc.id || 'v1', serviceName: svc.name || 'Sac Kesimi', staffName: 'Mehmet', businessName: 'Test Salon salon-a',
        price: svc.price ?? 250, durationMin: svc.durationMin ?? 30, date, start, endKey, cellCount: count,
        cells: Object.fromEntries(cells.map((c, i) => ['c' + i, c])), status: 'booked',
        holdKey: hold, code: 'ABCDEFGH' + String(aid).slice(-2).toUpperCase().replace(/[^A-Z0-9]/g, '0').padEnd(2, '0'), createdAt: Date.now(), ...over
    };
    const u = {};
    u[`appointments/${bid}/${sid}/${aid}`] = rec;
    u[`customerAppointments/${uid}/${aid}`] = {
        bid, staffId: sid, businessName: rec.businessName, serviceName: rec.serviceName, staffName: rec.staffName, date, start,
        status: 'booked', holdKey: hold, code: rec.code, price: rec.price, durationMin: rec.durationMin, createdAt: rec.createdAt
    };
    u[`customerHolds/${uid}/${bid}/${hold}`] = aid;
    if (locks) for (const c of cells) u[`slotLocks/${bid}/${sid}/${date}/${c}`] = aid;
    return { updates: u, rec, cells };
}

const allDays = (o) => Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map(i => [i, o]));

// bizA: approved, 30-min grid, open Mon-Sat 09:00-18:00 (Monday lunch break 12:00-13:00), one active staff member
// s1 (+ inactive s2), services v1 (30 min), v2 (90 min), v3 (inactive); reference tables for this and the next years.
async function seedBookingWorld(env) {
    holdCounter.clear();
    const ref = await loadRef();
    const year = new Date().getUTCFullYear();
    await seedAdmin(env);
    await seedBusiness(env, 'bizA', USERS.ownerA, 'salon-a');
    await seedBusiness(env, 'bizB', USERS.ownerB, 'salon-b');
    await env.withSecurityRulesDisabled(async (ctx) => {
        const hours = Object.fromEntries([0, 1, 2, 3, 4, 5].map(i => [i, { open: '09:00', close: '18:00' }]));
        hours[0].breaks = { b0: { from: '12:00', to: '13:00' } };
        hours[6] = { closed: true };
        await ctx.database().ref().update({
            ...ref.referenceUpdates(year, year + 2),
            'businesses/bizA/settings': { slotMinutes: 30, maxAdvanceDays: 60 },
            'businesses/bizA/hours': hours,
            'businesses/bizA/staff/s1': { name: 'Mehmet', active: true, createdAt: 1 },
            'staffAccounts/bizA/s1': USERS.staffA,
            'businesses/bizA/staff/s2': { name: 'Ali', active: false, createdAt: 2 },
            'businesses/bizA/services/v1': { name: 'Sac Kesimi', price: 250, durationMin: 30, active: true, createdAt: 1, staffIds: { s1: true, s2: true } },
            'businesses/bizA/services/v2': { name: 'Sac + Sakal', price: 400, durationMin: 90, active: true, createdAt: 2, staffIds: { s1: true } },
            'businesses/bizA/services/v3': { name: 'Eski', price: 100, durationMin: 30, active: false, createdAt: 3, staffIds: { s1: true } },
            ['businessMembers/bizA/' + USERS.staffA]: { role: 'staff', staffId: 's1' },
            // business B: its own staff/service, to prove isolation
            'businesses/bizB/settings': { slotMinutes: 30, maxAdvanceDays: 60 },
            'businesses/bizB/hours': hours,
            'businesses/bizB/staff/sB': { name: 'B staff', active: true, createdAt: 1 },
            'businesses/bizB/services/vB': { name: 'B service', price: 10, durationMin: 30, active: true, createdAt: 1, staffIds: { sB: true } }
        });
    });
}

module.exports = { futureDate, daysFromNow, bookingUpdate, cellsFor, seedBookingWorld, allDays };
