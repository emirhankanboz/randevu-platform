// Pure availability engine (no Firebase, no DOM) – shared by the booking UI and the unit tests.
//
// Conventions
//   date      "YYYYMMDD" in the business time zone
//   weekday   0 = Monday ... 6 = Sunday (matches the keys of `hours` / `staffHours`)
//   times     "HH:MM" strings, "24:00" allowed as an end time
//   cells     a service occupies ceil(duration / slotMinutes) consecutive grid cells; cell starts lie on a
//             slotMinutes grid counted from midnight. Phase 6 stores one lock per cell.

export const DEFAULT_SETTINGS = { slotMinutes: 30, maxAdvanceDays: 60 };
export const DEFAULT_TIMEZONE = 'Europe/Istanbul';

export const toMin = (t) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
export const toHHMM = (min) => String(Math.floor(min / 60)).padStart(2, '0') + ':' + String(min % 60).padStart(2, '0');

const dayNumber = (date) => Math.floor(Date.UTC(+date.slice(0, 4), +date.slice(4, 6) - 1, +date.slice(6, 8)) / 86400000);

export function weekdayOf(date) { return (new Date(dayNumber(date) * 86400000).getUTCDay() + 6) % 7; }
export function addDays(date, n) {
    const d = new Date((dayNumber(date) + n) * 86400000);
    return d.getUTCFullYear() + String(d.getUTCMonth() + 1).padStart(2, '0') + String(d.getUTCDate()).padStart(2, '0');
}

// Current date and minute-of-day in a given IANA time zone.
export function nowIn(timezone, now = Date.now()) {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
        timeZone: timezone || DEFAULT_TIMEZONE, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'
    }).formatToParts(new Date(now)).map(x => [x.type, x.value]));
    return { date: p.year + p.month + p.day, minutes: +p.hour * 60 + +p.minute };
}

const intersects = (a1, a2, b1, b2) => a1 < b2 && a2 > b1;

/**
 * Working window and blocked intervals of one staff member on one date.
 * Staff hours (when defined for that weekday) narrow the business hours; they can never extend them.
 * Returns null when the person does not work that day.
 */
export function dayPlan({ date, businessHours = {}, staffHours = null, timeOff = {} }) {
    const wd = weekdayOf(date);
    const biz = businessHours[wd];
    if (!biz || biz.closed) return null;
    let open = toMin(biz.open), close = toMin(biz.close);
    const blocked = Object.values(biz.breaks || {}).map(b => [toMin(b.from), toMin(b.to)]);
    const own = staffHours && staffHours[wd];
    if (own) {
        if (own.closed) return null;
        open = Math.max(open, toMin(own.open));
        close = Math.min(close, toMin(own.close));
        Object.values(own.breaks || {}).forEach(b => blocked.push([toMin(b.from), toMin(b.to)]));
    }
    Object.values((timeOff && timeOff[date]) || {}).forEach(b => blocked.push([toMin(b.from), toMin(b.to)]));
    if (open >= close) return null;
    return { open, close, blocked };
}

/**
 * Start times at which `service` can be booked with one staff member on one date.
 * @param {object} p
 *   date, now (ms), timezone, settings, businessHours, staffHours (this person's override or null),
 *   timeOff (this person's {date:{id:{from,to}}}), service {durationMin}, bookedCells (iterable of "HH:MM" cell starts)
 */
export function slotsForStaff(p) {
    const settings = { ...DEFAULT_SETTINGS, ...(p.settings || {}) };
    const slot = settings.slotMinutes;
    const today = nowIn(p.timezone, p.now);
    if (p.date < today.date) return [];                                   // past day
    if (dayNumber(p.date) - dayNumber(today.date) > settings.maxAdvanceDays) return []; // too far ahead
    const plan = dayPlan(p);
    if (!plan) return [];
    const length = Math.ceil(p.service.durationMin / slot) * slot;
    const busy = plan.blocked.slice();
    for (const c of p.bookedCells || []) busy.push([toMin(c), toMin(c) + slot]);
    const out = [];
    for (let s = Math.ceil(plan.open / slot) * slot; s + length <= plan.close; s += slot) {
        if (p.date === today.date && s <= today.minutes) continue;       // already started
        if (busy.some(([a, b]) => intersects(s, s + length, a, b))) continue;
        out.push(toHHMM(s));
    }
    return out;
}

/**
 * Availability of one service across the whole team: { staffId: ["09:00", ...] }.
 * Only ACTIVE staff assigned to an ACTIVE service are considered.
 * data: { staff, services, settings, hours, staffHours, timeOff, booked: {staffId: ["HH:MM", ...]} } (as stored in the database)
 */
export function availability({ data, serviceId, date, now = Date.now(), timezone = DEFAULT_TIMEZONE, staffId = null }) {
    const service = data.services && data.services[serviceId];
    if (!service || !service.active) return {};
    const result = {};
    for (const [sid, member] of Object.entries(data.staff || {})) {
        if (!member.active || !(service.staffIds && service.staffIds[sid])) continue;
        if (staffId && staffId !== sid) continue;
        result[sid] = slotsForStaff({
            date, now, timezone, settings: data.settings, businessHours: data.hours || {},
            staffHours: (data.staffHours || {})[sid] || null, timeOff: (data.timeOff || {})[sid] || {},
            service, bookedCells: (data.booked || {})[sid] || []
        });
    }
    return result;
}
