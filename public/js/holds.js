// Anti-spam "active booking" holds: each customer may hold at most 3 active bookings per business.
// customerHolds/{uid}/{bid}/{s0|s1|s2} = appointmentId (enforced by the database rules; see rules/booking.js).
export const HOLD_KEYS = ['s0', 's1', 's2'];

const startMs = (date, startKey) => Date.UTC(+date.slice(0, 4), +date.slice(4, 6) - 1, +date.slice(6, 8), +startKey.slice(0, 2), +startKey.slice(2, 4)) - 3 * 3600000;

// holds: { s0: aid, ... } ; mirrors: { aid: {status, date, start} } of the holders. Returns the key to claim, or null when the limit is reached.
// A hold whose appointment is over (not booked any more, or already started) may be taken over.
export function chooseHold(holds = {}, mirrors = {}, now = Date.now()) {
    for (const k of HOLD_KEYS) if (!holds[k]) return k;
    for (const k of HOLD_KEYS) {
        const m = mirrors[holds[k]];
        if (!m || m.status !== 'booked' || startMs(m.date, m.start) < now) return k;   // an unreadable holder is treated as stale only by the rules; be strict here
    }
    return null;
}
