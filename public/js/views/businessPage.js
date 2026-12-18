import { db } from '../firebase.js';
import { el, mount, CATEGORIES, alertBox } from '../ui.js';
import { preselectService } from '../wizard.js';
import { icon } from '../icons.js';
import { cover } from './home.js';

// Public business page. Services, staff and booking are added in the next phases.
export async function businessPageView(app, { slug }) {
    mount(app, el('p', { class: 'muted', text: 'Yükleniyor…' }));
    const bidSnap = await db.ref('slugs/' + slug).get();
    if (!bidSnap.exists()) return mount(app, alertBox('error', 'İşletme bulunamadı.'));
    let profile;
    try { profile = (await db.ref(`businesses/${bidSnap.val()}/profile`).get()).val(); }
    catch (e) { return mount(app, alertBox('error', 'Bu işletme şu anda görüntülenemiyor.')); }
    if (!profile) return mount(app, alertBox('error', 'İşletme bulunamadı.'));
    const bid = bidSnap.val();
    const status = 'approved'; // profile/catalog reads are only possible for approved businesses (or members)
    const [sv, st] = await Promise.all([db.ref(`businesses/${bid}/services`).get(), db.ref(`businesses/${bid}/staff`).get()]);
    const staff = st.val() || {};
    const money = (n) => new Intl.NumberFormat('tr-TR', { style: 'currency', currency: 'TRY', maximumFractionDigits: 2 }).format(n);
    const services = Object.entries(sv.val() || {}).filter(([, v]) => v.active && Object.keys(v.staffIds || {}).some(sid => staff[sid] && staff[sid].active));
    const team = Object.values(staff).filter(s => s.active);
    const info = (ic, node) => el('div', { class: 'info-row' }, icon(ic, 18, 'info-ico'), node);
    mount(app, el('div', { class: 'stack' },
        el('a', { href: '#/', class: 'back-link' }, icon('back', 16), 'Tüm işletmeler'),
        el('section', { class: 'biz-hero' }, cover(profile.category, 'cover-lg'),
            el('div', { class: 'biz-hero-body' },
                el('div', {}, el('span', { class: 'badge brand', text: CATEGORIES[profile.category] || profile.category }), el('h1', { text: profile.name }),
                    profile.description ? el('p', { class: 'muted', text: profile.description }) : null),
                status === 'approved' ? el('a', { class: 'btn', href: '#/book/' + encodeURIComponent(slug), text: 'Randevu al' }) : null)),
        el('div', { class: 'card info-card' },
            info('pin', el('span', { text: [profile.address, profile.city].filter(Boolean).join(', ') })),
            profile.phone ? info('phone', el('a', { href: 'tel:' + profile.phone.replace(/[^0-9+]/g, ''), text: profile.phone })) : null),
        el('h2', { text: 'Hizmetler' }),
        services.length ? el('div', { class: 'stack' }, ...services.map(([id, v]) => el('a', { class: 'card choice service-card', href: '#/book/' + encodeURIComponent(slug),
            'aria-label': `${v.name}, ${money(v.price)}, ${v.durationMin} dakika. Randevu al`, onclick: () => preselectService(slug, id) },
            el('div', { class: 'row between' }, el('strong', { text: v.name }), el('span', { class: 'price', text: money(v.price) })),
            el('p', { class: 'muted', text: `${v.durationMin} dk` + (v.description ? ' · ' + v.description : '') }),
            el('span', { class: 'service-cta' }, 'Randevu al', icon('arrow', 16))))) : el('p', { class: 'muted', text: 'Henüz randevuya açık hizmet yok.' }),
        el('h2', { text: 'Ekip' }),
        team.length ? el('div', { class: 'grid' }, ...team.map(s => el('div', { class: 'card person' }, el('span', { class: 'avatar-lg', text: (s.name || '?').trim().charAt(0).toLocaleUpperCase('tr') }), el('div', {}, el('strong', { text: s.name }), s.title ? el('div', { class: 'muted', text: s.title }) : null)))) : el('p', { class: 'muted', text: 'Henüz çalışan eklenmemiş.' })));
}
