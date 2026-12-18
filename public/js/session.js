// Current user + role information (loaded once per sign-in).
import { auth, db } from './firebase.js';

export const session = { ready: false, user: null, loadedUid: null, profile: null, isAdmin: false, memberships: {} };
const listeners = new Set();
export const onSession = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
const emit = () => listeners.forEach(fn => fn(session));

async function load(user) {
    session.user = user;
    session.loadedUid = null;                // set again once this user's roles are loaded
    if (!user) { Object.assign(session, { profile: null, isAdmin: false, memberships: {} }); return; }
    const [p, a, m] = await Promise.all([
        db.ref('users/' + user.uid).get(),
        db.ref('platformAdmins/' + user.uid).get(),
        db.ref('userBusinesses/' + user.uid).get()
    ]);
    session.profile = p.val();
    session.isAdmin = a.val() === true;
    session.memberships = m.val() || {};
    session.loadedUid = user.uid;
}

auth.onAuthStateChanged(async (user) => {
    try { await load(user); } catch (e) { console.error(e); }
    session.ready = true;
    emit();
});

// Re-read roles (after registering a business, verifying e-mail, ...).
export async function refreshSession() {
    if (auth.currentUser) {
        await auth.currentUser.reload();
        await auth.currentUser.getIdToken(true); // refresh the email_verified claim used by security rules
        await load(auth.currentUser);
    }
    emit();
}
