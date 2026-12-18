import { db } from '../firebase.js';
import { session, refreshSession } from '../session.js';
import { el, mount, alertBox } from '../ui.js';
import { go } from '../router.js';

// /join/:bid/:sid -- a staff member accepts the owner's invitation.
// The invitation can be read, and claimed, only by the account whose VERIFIED e-mail equals the invited address
// (enforced by the database rules). Pairing, membership and consuming the invitation happen in ONE atomic update.
export async function joinView(app, { bid, sid }) {
    const back = el('a', { class: 'muted', href: '#/', text: '← Ana sayfa' });
    if (!session.user.emailVerified) {
        return mount(app, el('div', { class: 'narrow stack' }, el('h1', { text: 'Daveti kabul et' }),
            alertBox('', 'Daveti kabul etmek için önce e-posta adresinizi doğrulamanız gerekir.'),
            el('a', { class: 'btn', href: '#/verify', text: 'E-postamı doğrula' })));
    }
    mount(app, el('p', { class: 'muted', text: 'Yükleniyor…' }));
    const uid = session.user.uid;
    if (session.memberships[bid]) return go(`/dashboard/${bid}/appointments`);
    let invite = null, denied = false;
    try { invite = (await db.ref(`staffInvites/${bid}/${sid}`).get()).val(); } catch (e) { denied = true; }
    if (!invite || denied || invite.expiresAt <= Date.now()) {
        return mount(app, el('div', { class: 'narrow stack' }, el('h1', { text: 'Davet bulunamadı' }),
            alertBox('error', 'Bu davet bulunamadı, süresi dolmuş veya bu hesaba ait değil.'),
            el('p', { class: 'muted', text: `Şu an ${session.user.email} hesabıyla giriş yaptınız. Davet, işletmenin yazdığı e-posta adresiyle açılmalıdır.` }), back));
    }
    const [biz, who] = await Promise.all([db.ref(`businesses/${bid}/profile/name`).get().catch(() => null), db.ref(`businesses/${bid}/staff/${sid}/name`).get().catch(() => null)]);
    const msg = el('div');
    mount(app, el('div', { class: 'narrow stack' }, el('h1', { text: 'Çalışan daveti' }),
        el('div', { class: 'card stack' },
            el('p', {}, el('strong', { text: (biz && biz.val()) || 'İşletme' }), ' sizi ', el('strong', { text: (who && who.val()) || 'çalışan' }), ' olarak davet etti.'),
            el('p', { class: 'hint', text: 'Kabul ederseniz bu hesap yalnızca kendi randevularınızı görür ve yönetir. Diğer çalışanların randevularına, fiyatlara ve işletme ayarlarına erişemez.' }),
            msg,
            el('button', { class: 'btn', type: 'button', text: 'Daveti kabul et', onclick: async (e) => {
                e.target.disabled = true;
                try {
                    await db.ref().update({
                        [`staffAccounts/${bid}/${sid}`]: uid,
                        [`businessMembers/${bid}/${uid}`]: { role: 'staff', staffId: sid },
                        [`userBusinesses/${uid}/${bid}`]: 'staff',
                        [`staffInvites/${bid}/${sid}`]: null
                    });
                    await refreshSession();
                    go(`/dashboard/${bid}/appointments`);
                } catch (err) {
                    console.error(err); e.target.disabled = false;
                    mount(msg, alertBox('error', 'Davet kabul edilemedi. Süresi dolmuş veya zaten kullanılmış olabilir.'));
                }
            } }))));
}
