// Runs the customer's "delete my data and account" flow (planning lives in privacy.js). Each step is idempotent, so a failed run can be repeated.
import { auth, db } from './firebase.js';
import { session } from './session.js';
import { planErasure, erasureUpdates, leftoverHolds, buildExport } from './privacy.js';
import { cancelUpdates, commitClosing, insideWindow } from './views/schedule.js';
import { nowIn, DEFAULT_TIMEZONE } from './availability.js';

export function erasureBlocker() {
    if (session.isAdmin) return 'Platform yöneticisi hesapları bu ekrandan silinemez.';
    if (Object.keys(session.memberships || {}).length) return 'İşletme sahibi veya çalışan hesapları bu ekrandan silinemez. Önce işletme kaydınızın kaldırılması gerekir; lütfen platform yöneticisiyle iletişime geçin.';
    return null;
}

async function loadItems(uid) {
    return Object.entries((await db.ref('customerAppointments/' + uid).get()).val() || {}).map(([id, a]) => ({ id, ...a }));
}

export async function exportMyData() {
    const uid = auth.currentUser.uid, items = await loadItems(uid);
    const appointments = await Promise.all(items.map(async (a) => { const rec = (await db.ref(`appointments/${a.bid}/${a.staffId}/${a.id}`).get()).val(); return { ...a, ...(rec || {}) }; }));
    return buildExport({ user: auth.currentUser, profile: session.profile, appointments });
}

// password: the account password (required by Firebase for this sensitive action). Returns { ok, message }.
export async function eraseMyData(password) {
    const user = auth.currentUser, uid = user.uid;
    const blocker = erasureBlocker(); if (blocker) return { ok: false, message: blocker };
    try { await user.reauthenticateWithCredential(firebase.auth.EmailAuthProvider.credential(user.email, password)); }
    catch (e) { return { ok: false, message: 'Şifre doğrulanamadı. Lütfen şifrenizi kontrol edin.' }; }

    let items = await loadItems(uid);
    const now = Date.now(), today = nowIn(DEFAULT_TIMEZONE).date;
    const startMs = (it) => Date.UTC(+it.date.slice(0, 4), +it.date.slice(4, 6) - 1, +it.date.slice(6, 8), +it.start.slice(0, 2), +it.start.slice(2, 4)) - 3 * 3600000;
    const windows = {};
    await Promise.all([...new Set(items.filter((i) => i.status === 'booked' && i.date >= today).map((i) => i.bid))].map(async (bid) => {
        try { windows[bid] = (await db.ref(`businesses/${bid}/settings/cancelWindowHours`).get()).val() || 0; } catch (e) { windows[bid] = 0; }
    }));
    const plan = planErasure(items, { started: (it) => startMs(it) <= now, locked: (it) => insideWindow(it.date, it.start, windows[it.bid], now) });
    if (!plan.ok) return { ok: false, message: `${plan.blocked.length} yaklaşan randevunuz iptal süresi içinde olduğu için iptal edilemiyor. Lütfen işletmeyle iletişime geçin; randevular tamamlandıktan veya iptal edildikten sonra tekrar deneyin.` };

    try {
        for (const it of plan.toCancel) {
            const rec = (await db.ref(`appointments/${it.bid}/${it.staffId}/${it.id}`).get()).val();
            await commitClosing(cancelUpdates({ bid: it.bid, sid: it.staffId, aid: it.id, rec, by: 'customer' }));
        }
        const holds = (await db.ref('customerHolds/' + uid).get()).val() || {};
        for (const it of items) await db.ref().update(erasureUpdates({ uid, item: it, holds }));
        const rest = leftoverHolds(uid, (await db.ref('customerHolds/' + uid).get()).val() || {}, new Set(items.map((i) => i.id)));
        if (Object.keys(rest).length) await db.ref().update(rest);
        await db.ref('users/' + uid).remove();
    } catch (e) { console.error(e); return { ok: false, message: 'Silme işlemi tamamlanamadı. Bir kısım verileriniz silinmiş olabilir; lütfen tekrar deneyin.' }; }
    try { await user.delete(); } catch (e) { console.error(e); return { ok: false, message: 'Kişisel verileriniz silindi ancak hesap silinemedi. Çıkış yapıp tekrar giriş yaparak yeniden deneyin.' }; }
    return { ok: true, message: 'Hesabınız ve kişisel verileriniz silindi.' };
}
