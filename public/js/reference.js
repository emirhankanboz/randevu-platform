// Reference data the security rules need but cannot compute themselves:
//   grid/{HHMM}      -> { min, label }   minutes since midnight and "HH:MM" text for every quarter hour (0000 .. 2400)
//   calendar/{date}  -> { wd, day }      weekday ("0" = Monday .. "6" = Sunday) and days since 1970-01-01
// Both are public, read-only for clients and written once by the platform administrator.

export function buildGrid() {
    const out = {};
    for (let m = 0; m <= 1440; m += 15) {
        const hh = String(Math.floor(m / 60)).padStart(2, '0'), mm = String(m % 60).padStart(2, '0');
        out[hh + mm] = { min: m, label: `${hh}:${mm}` };
    }
    return out;
}

export function buildCalendar(fromYear, toYear) {
    const out = {};
    for (let t = Date.UTC(fromYear, 0, 1); t < Date.UTC(toYear + 1, 0, 1); t += 86400000) {
        const d = new Date(t);
        const key = d.getUTCFullYear() + String(d.getUTCMonth() + 1).padStart(2, '0') + String(d.getUTCDate()).padStart(2, '0');
        out[key] = { wd: String((d.getUTCDay() + 6) % 7), day: t / 86400000 };
    }
    return out;
}

// One multi-path update payload that installs/refreshes both tables.
export function referenceUpdates(fromYear, toYear) {
    const u = {};
    for (const [k, v] of Object.entries(buildGrid())) u['grid/' + k] = v;
    for (const [k, v] of Object.entries(buildCalendar(fromYear, toYear))) u['calendar/' + k] = v;
    return u;
}

// Booking key helpers shared by the UI and tests: "09:30" <-> "0930"
export const keyOf = (hhmm) => hhmm.replace(':', '');
export const labelOf = (key) => key.slice(0, 2) + ':' + key.slice(2);
