import { db, ts } from '../firebase.js';
import { session, refreshSession } from '../session.js';
import { el, mount, field, alertBox, slugify, CATEGORIES } from '../ui.js';
import { go } from '../router.js';
import { textIssue } from '../text.js';

export function businessRegisterView(app) {
    if (!session.user.emailVerified) {
        return mount(app, el('div', { class: 'narrow stack' }, el('h1', { text: 'İşletmenizi ekleyin' }),
            alertBox('', 'İşletme başvurusu için önce e-posta adresinizi doğrulamalısınız.'), el('a', { class: 'btn', href: '#/verify', text: 'E-postamı doğrula' })));
    }
    const msg = el('div');
    const btn = el('button', { class: 'btn block', type: 'submit', text: 'Başvuruyu gönder' });
    const nameF = field('İşletme adı', 'name', { type: 'text', maxlength: 80, required: true });
    const slugF = field('Sayfa adresi', 'slug', { type: 'text', maxlength: 40, required: true, pattern: '[a-z0-9][a-z0-9\\-]{2,39}' }, 'Örn: caglar-berber. Küçük harf, rakam ve tire.');
    const nameIn = nameF.querySelector('input'), slugIn = slugF.querySelector('input');
    let slugTouched = false;
    slugIn.addEventListener('input', () => { slugTouched = true; });
    nameIn.addEventListener('input', () => { if (!slugTouched) slugIn.value = slugify(nameIn.value); });

    const form = el('form', { class: 'card', novalidate: true, onsubmit: async (e) => {
        e.preventDefault();
        const f = e.target, v = (n) => f.elements[n].value.trim();
        const slug = v('slug');
        if (v('name').length < 2) return mount(msg, alertBox('error', 'İşletme adı en az 2 karakter olmalı.'));
        if (!/^[a-z0-9][a-z0-9-]{2,39}$/.test(slug)) return mount(msg, alertBox('error', 'Sayfa adresi 3-40 karakter; küçük harf, rakam ve tire içermeli.'));
        if (v('phone') && !/^[0-9+() -]{7,20}$/.test(v('phone'))) return mount(msg, alertBox('error', 'Geçerli bir telefon numarası girin.'));
        if (!v('city')) return mount(msg, alertBox('error', 'Şehir gerekli.'));
        for (const [n, label, multi] of [['name', 'İşletme adı'], ['city', 'Şehir'], ['address', 'Adres'], ['description', 'Açıklama', true]]) {
            const bad = textIssue(v(n), label, { multiline: !!multi }); if (bad) return mount(msg, alertBox('error', bad));
        }
        btn.disabled = true; mount(msg);
        try {
            if ((await db.ref('slugs/' + slug).get()).exists()) { btn.disabled = false; return mount(msg, alertBox('error', 'Bu sayfa adresi kullanımda. Başka bir tane deneyin.')); }
            const uid = session.user.uid, bid = db.ref('businesses').push().key;
            // anti-spam: every owner has 3 business quota slots (claimed atomically with the registration)
            const used = (await db.ref('businessQuota/' + uid).get()).val() || {};
            const quotaKey = ['q0', 'q1', 'q2'].find(k => !used[k]);
            if (!quotaKey) { btn.disabled = false; return mount(msg, alertBox('error', 'En fazla 3 işletme başvurusu yapabilirsiniz. Daha fazlası için platform yöneticisiyle iletişime geçin.')); }
            const profile = { name: v('name'), slug, city: v('city'), category: v('category'), timezone: 'Europe/Istanbul', ownerUid: uid, createdAt: ts() };
            for (const k of ['description', 'address', 'phone']) if (v(k)) profile[k] = v(k);
            // One atomic update: either everything is created or nothing is (see database rules).
            await db.ref().update({
                [`businesses/${bid}/profile`]: profile,
                [`businessStatus/${bid}`]: 'pending',
                [`businessMembers/${bid}/${uid}`]: { role: 'owner' },
                [`userBusinesses/${uid}/${bid}`]: 'owner',
                [`slugs/${slug}`]: bid,
                [`businessQuota/${uid}/${quotaKey}`]: bid
            });
            await refreshSession();
            go('/dashboard');
        } catch (err) {
            console.error(err);
            mount(msg, alertBox('error', 'Başvuru kaydedilemedi. Bilgileri kontrol edip tekrar deneyin.')); btn.disabled = false;
        }
    } },
        nameF, slugF,
        field('Kategori', 'category', { tag: 'select', options: Object.entries(CATEGORIES) }),
        field('Şehir', 'city', { type: 'text', maxlength: 60, required: true }),
        field('Adres', 'address', { type: 'text', maxlength: 200 }),
        field('Telefon', 'phone', { type: 'tel', maxlength: 20 }),
        field('Kısa açıklama', 'description', { tag: 'textarea', maxlength: 500 }),
        btn);
    mount(app, el('div', { class: 'narrow stack' }, el('h1', { text: 'İşletmenizi ekleyin' }),
        el('p', { class: 'muted', text: 'Başvurunuz platform yöneticisi tarafından incelenir. Onaylandığında işletmeniz listede görünür.' }), msg, form));
}
