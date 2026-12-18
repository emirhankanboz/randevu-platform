import { auth, db, ts } from '../firebase.js';
import { session, refreshSession, onSession } from '../session.js';
import { landingPath } from '../nav.js';
import { el, mount, field, alertBox, authErrorMessage } from '../ui.js';
import { go } from '../router.js';
import { createThrottle } from '../throttle.js';
import { textIssue } from '../text.js';
import { erasureBlocker, exportMyData, eraseMyData } from '../erasure.js';

// client-side brakes (not a security boundary; see throttle.js)
const loginThrottle = createThrottle({ max: 5, lockMs: 60000 });
const registerThrottle = createThrottle({ max: 3, windowMs: 10 * 60000, lockMs: 300000 });
const resetThrottle = createThrottle({ max: 3, windowMs: 10 * 60000, lockMs: 120000 });
const waitMsg = (t) => `Çok fazla deneme yapıldı. Lütfen ${t.retryInSec} saniye sonra tekrar deneyin.`;

const form = (children, onSubmit) => el('form', { class: 'card', novalidate: true, onsubmit: async (e) => { e.preventDefault(); await onSubmit(e.target); } }, ...children);
const val = (f, n) => f.elements[n].value.trim();

export function loginView(app) {
    if (session.user) return go('/');
    const msg = el('div');
    const btn = el('button', { class: 'btn block', type: 'submit', text: 'Giriş yap' });
    mount(app, el('div', { class: 'narrow stack' }, el('h1', { text: 'Giriş yap' }), msg,
        form([
            field('E-posta', 'email', { type: 'email', autocomplete: 'username', required: true }),
            field('Şifre', 'password', { type: 'password', autocomplete: 'current-password', required: true }),
            btn
        ], async (f) => {
            const gate = loginThrottle.check(); if (!gate.allowed) return mount(msg, alertBox('error', waitMsg(gate)));
            btn.disabled = true; mount(msg);
            try {
                const cred = await auth.signInWithEmailAndPassword(val(f, 'email'), f.elements.password.value); loginThrottle.success();
                const back = sessionStorage.getItem('returnTo'); sessionStorage.removeItem('returnTo');
                const finish = (s) => go(back || landingPath(s));            // roles are loaded first, so staff land on their calendar
                if (session.loadedUid === cred.user.uid) finish(session);
                else { const off = onSession((s) => { if (s.loadedUid === cred.user.uid) { off(); finish(s); } }); }
            }
            catch (e) { loginThrottle.fail(); mount(msg, alertBox('error', authErrorMessage(e))); btn.disabled = false; }
        }),
        el('p', { class: 'muted' }, 'Hesabınız yok mu? ', el('a', { href: '#/register', text: 'Kayıt olun' }),
            ' · ', el('a', { href: '#/forgot', text: 'Şifremi unuttum' }))));
}

export function registerView(app) {
    if (session.user) return go('/');
    const msg = el('div');
    const btn = el('button', { class: 'btn block', type: 'submit', text: 'Kayıt ol' });
    mount(app, el('div', { class: 'narrow stack' }, el('h1', { text: 'Kayıt ol' }), msg,
        form([
            field('Ad soyad', 'name', { type: 'text', autocomplete: 'name', maxlength: 60, required: true }),
            field('Telefon', 'phone', { type: 'tel', autocomplete: 'tel', maxlength: 20, placeholder: '05xx xxx xx xx' }),
            field('E-posta', 'email', { type: 'email', autocomplete: 'email', required: true }),
            field('Şifre', 'password', { type: 'password', autocomplete: 'new-password', minlength: 6, required: true }, 'En az 6 karakter.'),
            btn
        ], async (f) => {
            const name = val(f, 'name'), phone = val(f, 'phone');
            if (!name) return mount(msg, alertBox('error', 'Lütfen adınızı girin.'));
            { const bad = textIssue(name, 'Ad'); if (bad) return mount(msg, alertBox('error', bad)); }
            if (phone && !/^[0-9+() -]{7,20}$/.test(phone)) return mount(msg, alertBox('error', 'Geçerli bir telefon numarası girin.'));
            const gate = registerThrottle.check(); if (!gate.allowed) return mount(msg, alertBox('error', waitMsg(gate)));
            registerThrottle.fail();   // every attempt counts: account creation is the abuse-prone call
            btn.disabled = true; mount(msg);
            try {
                const cred = await auth.createUserWithEmailAndPassword(val(f, 'email'), f.elements.password.value);
                const profile = { displayName: name, createdAt: ts() };
                if (phone) profile.phone = phone;
                await db.ref('users/' + cred.user.uid).set(profile);
                await cred.user.sendEmailVerification();
                await refreshSession();
                go('/verify'); // returnTo (if any) is kept for after verification
            } catch (e) { mount(msg, alertBox('error', authErrorMessage(e))); btn.disabled = false; }
        }),
        el('p', { class: 'muted' }, 'Zaten hesabınız var mı? ', el('a', { href: '#/login', text: 'Giriş yapın' }))));
}

export function forgotView(app) {
    const msg = el('div');
    mount(app, el('div', { class: 'narrow stack' }, el('h1', { text: 'Şifre sıfırlama' }), msg,
        form([field('E-posta', 'email', { type: 'email', required: true }), el('button', { class: 'btn block', type: 'submit', text: 'Sıfırlama bağlantısı gönder' })],
            async (f) => {
                const gate = resetThrottle.check(); if (!gate.allowed) return mount(msg, alertBox('error', waitMsg(gate)));
                resetThrottle.fail();
                try { await auth.sendPasswordResetEmail(val(f, 'email')); } catch (e) { /* do not reveal whether the account exists */ }
                mount(msg, alertBox('ok', 'Bu e-posta ile bir hesap varsa sıfırlama bağlantısı gönderildi.'));
            })));
}

export function verifyView(app) {
    const msg = el('div');
    if (session.user.emailVerified) {
        return mount(app, el('div', { class: 'narrow stack' }, el('h1', { text: 'E-postanız doğrulandı' }), el('a', { class: 'btn', href: '#/', text: 'Devam et' })));
    }
    mount(app, el('div', { class: 'narrow stack' }, el('h1', { text: 'E-postanızı doğrulayın' }),
        el('p', { text: `${session.user.email} adresine bir doğrulama bağlantısı gönderdik. İşletme kaydı ve randevu almak için doğrulama gereklidir.` }), msg,
        el('button', { class: 'btn', type: 'button', text: 'Doğruladım', onclick: async () => {
            await refreshSession();
            if (session.user.emailVerified) { const back = sessionStorage.getItem('returnTo'); sessionStorage.removeItem('returnTo'); go(back || '/'); } else mount(msg, alertBox('error', 'E-posta henüz doğrulanmamış görünüyor.'));
        } }),
        el('button', { class: 'btn secondary', type: 'button', text: 'Bağlantıyı yeniden gönder', onclick: async () => {
            try { await session.user.sendEmailVerification(); mount(msg, alertBox('ok', 'Doğrulama e-postası yeniden gönderildi.')); }
            catch (e) { mount(msg, alertBox('error', authErrorMessage(e))); }
        } })));
}

export function accountView(app) {
    const p = session.profile || {};
    const msg = el('div');
    const form = el('form', { novalidate: true, class: 'card stack', onsubmit: async (e) => {
        e.preventDefault();
        const name = val(e.target, 'name'), phone = val(e.target, 'phone');
        if (!name || name.length > 60) return mount(msg, alertBox('error', 'Lütfen adınızı girin.'));
        { const bad = textIssue(name, 'Ad'); if (bad) return mount(msg, alertBox('error', bad)); }
        if (phone && !/^[0-9+() -]{7,20}$/.test(phone)) return mount(msg, alertBox('error', 'Geçerli bir telefon numarası girin.'));
        try {
            await db.ref('users/' + session.user.uid).update({ displayName: name, phone: phone || null });   // empty phone = delete it
            session.profile = { ...(session.profile || {}), displayName: name };
            if (phone) session.profile.phone = phone; else delete session.profile.phone;
            mount(msg, alertBox('ok', phone ? 'Bilgileriniz kaydedildi.' : 'Bilgileriniz kaydedildi. Kayıtlı telefon numaranız silindi.'));
        } catch (err) { console.error(err); mount(msg, alertBox('error', 'Kaydedilemedi. Lütfen tekrar deneyin.')); }
    } },
        field('Ad soyad', 'name', { type: 'text', maxlength: 60, autocomplete: 'name', required: true, value: p.displayName || '' }),
        field('Telefon', 'phone', { type: 'tel', maxlength: 20, autocomplete: 'tel', placeholder: '05xx xxx xx xx' },
            'Randevu alırken otomatik doldurulur ve yalnızca randevu aldığınız işletmeyle paylaşılır. Silmek için boş bırakıp kaydedin.'),
        el('button', { class: 'btn', type: 'submit', text: 'Kaydet' }));
    mount(app, el('div', { class: 'narrow stack' }, el('h1', { text: 'Hesabım' }),
        el('div', { class: 'card' },
            el('p', { class: 'muted', text: session.user.email }),
            el('span', { class: 'badge ' + (session.user.emailVerified ? 'ok' : 'warn'), text: session.user.emailVerified ? 'E-posta doğrulandı' : 'E-posta doğrulanmadı' }),
            session.user.emailVerified ? null : el('p', {}, el('a', { href: '#/verify', text: 'Şimdi doğrula' }))),
        msg, form, privacyPanel()));
}

// "My data": download everything stored about the account, or erase it (appointments are anonymised, see js/privacy.js).
function privacyPanel() {
    const msg = el('div'), blocker = erasureBlocker();
    const download = el('button', { class: 'btn secondary', type: 'button', text: 'Verilerimi indir (JSON)', onclick: async () => {
        try {
            const blob = new Blob([JSON.stringify(await exportMyData(), null, 2)], { type: 'application/json' });
            const a = el('a', { href: URL.createObjectURL(blob), download: 'verilerim.json' }); document.body.append(a); a.click(); a.remove();
            setTimeout(() => URL.revokeObjectURL(a.href), 1000);
        } catch (e) { console.error(e); mount(msg, alertBox('error', 'Veriler hazırlanamadı. Lütfen tekrar deneyin.')); }
    } });
    const form = el('form', { class: 'stack', novalidate: true, hidden: true, onsubmit: async (e) => {
        e.preventDefault();
        const f = e.target, pw = f.elements.password.value;
        if (!pw) return mount(msg, alertBox('error', 'Şifrenizi girin.'));
        if (!f.elements.sure.checked) return mount(msg, alertBox('error', 'Devam etmek için onay kutusunu işaretleyin.'));
        const btn = f.querySelector('button[type=submit]'); btn.disabled = true; mount(msg, alertBox('', 'Siliniyor…'));
        const res = await eraseMyData(pw);
        if (res.ok) { go('/'); return; }
        btn.disabled = false; mount(msg, alertBox('error', res.message));
    } },
        el('p', { class: 'hint', text: 'Giriş hesabınız, profiliniz (ad, telefon) ve “Randevularım” kayıtlarınız silinir. Yaklaşan randevularınız iptal edilir. Geçmiş randevu kayıtları işletmelerde “Silinen müşteri” adıyla, ad ve telefon olmadan saklanır. Bu işlem geri alınamaz.' }),
        field('Şifreniz', 'password', { type: 'password', autocomplete: 'current-password', required: true }),
        el('label', { class: 'check' }, el('input', { type: 'checkbox', name: 'sure' }), el('span', { text: 'Bu işlemin geri alınamayacağını anlıyorum.' })),
        el('button', { class: 'btn danger', type: 'submit', text: 'Hesabımı ve kişisel verilerimi sil' }));
    const open = el('button', { class: 'btn-text-danger', type: 'button', text: 'Hesabımı ve kişisel verilerimi sil…', onclick: () => { open.hidden = true; form.hidden = false; } });
    return el('div', { class: 'card stack' }, el('h2', { text: 'Verilerim' }),
        el('p', { class: 'muted', text: 'Platformda sizinle ilgili tutulan bilgileri indirebilir veya silebilirsiniz.' }), download, msg,
        blocker ? el('p', { class: 'hint', text: blocker }) : [open, form]);
}
