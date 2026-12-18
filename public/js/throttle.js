// Small client-side brake against accidental or scripted hammering of sign-in / password-reset forms.
// It is NOT a security boundary (a script can bypass the page); real protection is Firebase Auth's own rate limiting,
// email verification, App Check and the database rules. It keeps honest users from locking themselves out and makes
// naive bots slower.
export function createThrottle({ max = 5, windowMs = 15 * 60000, lockMs = 60000, now = () => Date.now() } = {}) {
    let fails = [], lockedUntil = 0;
    return {
        check() {
            const t = now();
            if (t < lockedUntil) return { allowed: false, retryInSec: Math.ceil((lockedUntil - t) / 1000) };
            return { allowed: true, retryInSec: 0 };
        },
        fail() {
            const t = now();
            fails = fails.filter(x => t - x < windowMs); fails.push(t);
            if (fails.length >= max) { lockedUntil = t + lockMs; fails = []; }
        },
        success() { fails = []; lockedUntil = 0; }
    };
}
