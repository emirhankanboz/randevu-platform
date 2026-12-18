// Right to erasure / access for customers (KVKK / GDPR-style). Pure planning code: no Firebase here, so it is unit-tested.
//
// What "delete my data" does (see docs/SECURITY.md section 9):
//   * future bookings are cancelled first (the slot becomes free again; the cancel window of the business still applies),
//   * every appointment of the customer is ANONYMISED, not deleted: name, phone and the link to the account are replaced by the
//     constants below, so the business keeps a consistent record (time, service, price) without personal data,
//   * the customer's own copies (profile, "my appointments" mirror, anti-spam holds) are deleted,
//   * finally the sign-in account itself is deleted.
// The database rules allow exactly this and nothing more (tests/rules/phase11-erasure.test.js); the constants must match rules/booking.js.
export const ANON = Object.freeze({ uid: 'deleted-customer', name: 'Silinen müşteri', phone: '0000000' });

export const isAnonymised = (rec) => !!rec && rec.customerUid === ANON.uid;

// items: the customer's mirror records [{ id, bid, staffId, status, date, start, holdKey }].
// started(item) / locked(item): predicates supplied by the caller (time and cancel window of the business).
export function planErasure(items, { started, locked }) {
    const toCancel = [], blocked = [];
    for (const it of items) {
        if (it.status !== 'booked' || started(it)) continue;
        (locked(it) ? blocked : toCancel).push(it);
    }
    return { toCancel, blocked, ok: blocked.length === 0 };
}

// One atomic update for one appointment: anonymise the record, delete the mirror, give back the hold (only if it is still ours).
export function erasureUpdates({ uid, item, holds = {} }) {
    const base = `appointments/${item.bid}/${item.staffId}/${item.id}`;
    const u = {
        [`${base}/customerUid`]: ANON.uid,
        [`${base}/customerName`]: ANON.name,
        [`${base}/customerPhone`]: ANON.phone,
        [`customerAppointments/${uid}/${item.id}`]: null
    };
    if (item.holdKey && ((holds[item.bid] || {})[item.holdKey]) === item.id) u[`customerHolds/${uid}/${item.bid}/${item.holdKey}`] = null;
    return u;
}

// Holds that still point at one of the erased appointments or at nothing useful: removed at the end so no row of the account remains.
export function leftoverHolds(uid, holds, erasedIds) {
    const u = {};
    for (const [bid, byKey] of Object.entries(holds || {})) for (const [k, aid] of Object.entries(byKey || {})) if (erasedIds.has(aid)) u[`customerHolds/${uid}/${bid}/${k}`] = null;
    return u;
}

// Everything the platform stores about the customer, as a JSON-able object (right of access).
export function buildExport({ user, profile, appointments, now = Date.now() }) {
    return {
        exportedAt: new Date(now).toISOString(),
        account: { email: user.email, emailVerified: !!user.emailVerified },
        profile: profile ? { displayName: profile.displayName || null, phone: profile.phone || null, createdAt: profile.createdAt || null } : null,
        appointments: appointments.map((a) => ({
            business: a.businessName, service: a.serviceName, staff: a.staffName, date: a.date, start: a.start, status: a.status,
            price: a.price, durationMin: a.durationMin, code: a.code, nameOnRecord: a.customerName ?? null, phoneOnRecord: a.customerPhone ?? null, createdAt: a.createdAt
        }))
    };
}
