// Helpers for cancel / reschedule tests: build the multi-path updates a client sends, and check global invariants.
const { USERS } = require('./helpers');
const { cellsFor } = require('./booking-fixtures');

// Everything about the booking being modified (mirrors what the first booking wrote).
function cancelUpdate({ bid = 'bizA', sid = 's1', aid = 'apt1', uid = USERS.cust1, date, cells, by = 'customer', omitLocks = [], hold = 's0', extra = {} }) {
    const u = {
        [`appointments/${bid}/${sid}/${aid}/status`]: 'cancelled',
        [`appointments/${bid}/${sid}/${aid}/updatedAt`]: Date.now(),
        [`appointments/${bid}/${sid}/${aid}/cancelledBy`]: by,
        [`customerAppointments/${uid}/${aid}/status`]: 'cancelled',
        [`customerHolds/${uid}/${bid}/${hold}`]: null,
        ...extra
    };
    for (const c of cells) if (!omitLocks.includes(c)) u[`slotLocks/${bid}/${sid}/${date}/${c}`] = null;
    return u;
}

// old: { date, cells } of the current appointment; target: { date, start, count, slot }.
// Retained cells (same date, still covered) are left untouched, exactly like the real client does.
function rescheduleUpdate({ bid = 'bizA', sid = 's1', aid = 'apt1', uid = USERS.cust1, old, date, start, count = old.cells.length, slot = 30,
    rescheduleCount = 1, keepOldLocks = false, skipNewLocks = [], over = {} }) {
    const { cells, endKey } = cellsFor(start, count, slot);
    const base = `appointments/${bid}/${sid}/${aid}`;
    const u = {
        [`${base}/date`]: date, [`${base}/start`]: start, [`${base}/endKey`]: endKey, [`${base}/cellCount`]: count,
        [`${base}/cells`]: Object.fromEntries(cells.map((c, i) => ['c' + i, c])),
        [`${base}/updatedAt`]: Date.now(), [`${base}/rescheduleCount`]: rescheduleCount,
        [`customerAppointments/${uid}/${aid}/date`]: date, [`customerAppointments/${uid}/${aid}/start`]: start
    };
    for (const [k, v] of Object.entries(over)) u[k.startsWith('appointments') || k.startsWith('customerAppointments') ? k : `${base}/${k}`] = v;
    const retained = (d, c) => d === old.date && date === d && cells.includes(c);
    if (!keepOldLocks) for (const c of old.cells) if (!retained(old.date, c)) u[`slotLocks/${bid}/${sid}/${old.date}/${c}`] = null;
    for (const c of cells) if (!(date === old.date && old.cells.includes(c)) && !skipNewLocks.includes(c)) u[`slotLocks/${bid}/${sid}/${date}/${c}`] = aid;
    return { updates: u, cells };
}

// Global consistency: every lock belongs to a booked appointment that lists the cell, and every booked appointment
// owns exactly its cells. Returns a list of violations (empty = consistent).
function violations(db) {
    const out = [];
    const apps = {};
    for (const [bid, bySid] of Object.entries(db.appointments || {}))
        for (const [sid, byId] of Object.entries(bySid)) for (const [aid, a] of Object.entries(byId)) apps[`${bid}/${sid}/${aid}`] = a;
    const lockOf = {};
    for (const [bid, bySid] of Object.entries(db.slotLocks || {}))
        for (const [sid, byDate] of Object.entries(bySid))
            for (const [date, cells] of Object.entries(byDate))
                for (const [cell, aid] of Object.entries(cells)) {
                    lockOf[`${bid}/${sid}/${date}/${cell}`] = aid;
                    const a = apps[`${bid}/${sid}/${aid}`];
                    if (!a) out.push(`lock ${bid}/${sid}/${date}/${cell} -> missing appointment ${aid}`);
                    else if (a.status === 'cancelled') out.push(`lock ${cell} of cancelled appointment ${aid}`);   // completed appointments keep their time blocked
                    else if (a.date !== date || !Object.values(a.cells).includes(cell)) out.push(`lock ${date}/${cell} not listed by appointment ${aid}`);
                }
    for (const [path, a] of Object.entries(apps)) {
        if (a.status !== 'booked') continue;
        const [bid, sid, aid] = path.split('/');
        for (const c of Object.values(a.cells)) if (lockOf[`${bid}/${sid}/${a.date}/${c}`] !== aid) out.push(`booked ${aid} cell ${c} not locked by it`);
        if (Object.keys(a.cells).length !== a.cellCount) out.push(`${aid} cellCount mismatch`);
    }
    // anti-spam holds: a booked appointment owns exactly its hold; a hold never points at a closed appointment
    const holds = db.customerHolds || {};
    for (const [path, a] of Object.entries(apps)) {
        if (a.status !== 'booked') continue;
        const [bid, , aid] = path.split('/');
        if ((((holds[a.customerUid] || {})[bid]) || {})[a.holdKey] !== aid) out.push(`booked ${aid} does not own hold ${a.holdKey}`);
    }
    for (const [uid, byBid] of Object.entries(holds)) for (const [bid, byKey] of Object.entries(byBid)) for (const [k, aid] of Object.entries(byKey)) {
        const m = (db.customerAppointments || {})[uid] && db.customerAppointments[uid][aid];
        if (!m) out.push(`hold ${k} -> missing appointment ${aid}`);
        else if (m.status !== 'booked') out.push(`hold ${k} of ${m.status} appointment ${aid}`);
        else if (m.holdKey !== k || m.bid !== bid) out.push(`hold ${k} does not match appointment ${aid}`);
    }
    for (const [uid, byId] of Object.entries(db.customerAppointments || {}))
        for (const [aid, m] of Object.entries(byId)) {
            const a = apps[`${m.bid}/${m.staffId}/${aid}`];
            if (!a) out.push(`mirror ${aid} without appointment`);
            else if (a.status !== m.status || a.date !== m.date || a.start !== m.start) out.push(`mirror ${aid} out of sync`);
        }
    return out;
}

module.exports = { cancelUpdate, rescheduleUpdate, violations };
