// Per-business catalog limits: the ONE place to change them.
//   * The database rules enforce them (rules/build.js imports this file when it generates database.rules.json),
//   * the owner screens use the same numbers to explain the limit and to pick a free id.
// After changing a number run `node rules/build.js` (also done by `npm test`), then re-check the tests.
//
// How a limit is enforced: Realtime Database rules cannot count children, so NEW staff/service records must use a key from a
// small fixed set (staff: s1..s{staff}, services: v1..v{services}). Records that already exist under any other key
// (older push() ids) stay valid: they can still be updated and, for services, removed -- they just cannot be created again.
export const LIMITS = Object.freeze({
    staff: 30,      // staff members per business (never deleted, only hidden -> the limit is lifetime)
    services: 50    // services per business (deleting one frees its id)
});

export const ID_PREFIX = Object.freeze({ staff: 's', services: 'v' });

export const LIMIT_TEXT = Object.freeze({
    staff: (n = LIMITS.staff) => `Bir işletmede en fazla ${n} çalışan olabilir.`,
    services: (n = LIMITS.services) => `Bir işletmede en fazla ${n} hizmet olabilir.`
});

// Allowed ids for NEW records of one kind, in the order they are handed out: s1, s2, ... s30
export function allowedIds(kind, limits = LIMITS) {
    return Array.from({ length: limits[kind] }, (_, i) => ID_PREFIX[kind] + (i + 1));
}

// Regular-expression source (no slashes) that matches exactly the allowed ids; used by the database rules.
export function idRegexSource(kind, limits = LIMITS) {
    return '^(' + allowedIds(kind, limits).join('|') + ')$';
}

// Next free id for a new record, or null when the catalog is full.
// `existingKeys` = every key currently under the parent (including older push() ids).
export function nextFreeId(kind, existingKeys, limits = LIMITS) {
    if (existingKeys.length >= limits[kind]) return null;
    const taken = new Set(existingKeys);
    return allowedIds(kind, limits).find((id) => !taken.has(id)) || null;
}
