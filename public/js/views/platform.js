import { db } from '../firebase.js';
import { el, mount, alertBox, toast, CATEGORIES } from '../ui.js';
import { STATUS } from './dashboard.js';
import { referenceUpdates } from '../reference.js';
import { nowIn, DEFAULT_TIMEZONE } from '../availability.js';

// Platform administrator panel: review applications, approve / suspend businesses.
export async function platformView(app) {
    let filter = 'pending';
    let rows = [];
    const body = el('div', { class: 'stack' });
    const tabs = el('div', { class: 'tabs' });

    async function load() {
        mount(body, el('p', { class: 'muted', text: 'Yükleniyor…' }));
        try {
            const statuses = (await db.ref('businessStatus').get()).val() || {};
            rows = await Promise.all(Object.entries(statuses).map(async ([bid, status]) => {
                const profile = (await db.ref(`businesses/${bid}/profile`).get()).val() || {};
                return { bid, status, profile };
            }));
            rows.sort((a, b) => (b.profile.createdAt || 0) - (a.profile.createdAt || 0));
        } catch (e) { return mount(body, alertBox('error', 'Liste yüklenemedi.')); }
        draw();
    }

    async function setStatus(r, status) {
        const u = { [`businessStatus/${r.bid}`]: status };
        const p = r.profile;
        // the public directory mirrors approved businesses only
        u[`directory/${r.bid}`] = status === 'approved' ? { name: p.name, slug: p.slug, city: p.city, category: p.category } : null;
        try { await db.ref().update(u); r.status = status; toast('Durum güncellendi'); draw(); }
        catch (e) { console.error(e); toast('İşlem tamamlanamadı. Lütfen tekrar deneyin.'); }
    }

    function draw() {
        mount(tabs, [['pending', 'Bekleyen'], ['approved', 'Yayında'], ['suspended', 'Askıda']].map(([k, t]) =>
            el('a', { href: '#/platform', class: filter === k ? 'active' : '', text: `${t} (${rows.filter(r => r.status === k).length})`, onclick: (e) => { e.preventDefault(); filter = k; draw(); } })));
        const shown = rows.filter(r => r.status === filter);
        mount(body, shown.length ? shown.map(r => el('div', { class: 'card stack' },
            el('div', { class: 'row between' }, el('h3', { text: r.profile.name || r.bid }), el('span', { class: 'badge ' + STATUS[r.status][1], text: STATUS[r.status][0] })),
            el('p', { class: 'muted', text: `${CATEGORIES[r.profile.category] || ''} · ${r.profile.city || ''} · /b/${r.profile.slug}` }),
            r.profile.description ? el('p', { text: r.profile.description }) : null,
            el('div', { class: 'row' },
                r.status !== 'approved' ? el('button', { class: 'btn small', type: 'button', text: r.status === 'pending' ? 'Onayla' : 'Yeniden yayınla', onclick: () => setStatus(r, 'approved') }) : null,
                r.status !== 'suspended' ? el('button', { class: r.status === 'pending' ? 'btn danger small' : 'btn secondary small', type: 'button', text: r.status === 'pending' ? 'Reddet' : 'Askıya al', onclick: () => setStatus(r, 'suspended') }) : null)))
            : el('p', { class: 'muted', text: 'Bu durumda işletme yok.' }));
    }

    mount(app, el('div', { class: 'stack' }, el('h1', { text: 'Platform Yönetimi' }), referenceCard(), tabs, body));
    await load();
}

// Reference tables used by the booking rules (weekday lookup and time grid). Written once by the platform admin;
// run again each year to extend the calendar.
function referenceCard() {
    const status = el('p', { class: 'hint', text: 'Durum kontrol ediliyor…' });
    const year = Number(nowIn(DEFAULT_TIMEZONE).date.slice(0, 4));
    (async () => {
        const last = (await db.ref('calendar/' + (year + 2) + '1231').get()).exists();
        status.textContent = last ? `Takvim hazır (${year}–${year + 2}).` : 'Takvim eksik: randevu alınabilmesi için aşağıdaki düğmeyle hazırlayın.';
    })().catch(() => { status.textContent = 'Durum okunamadı.'; });
    return el('div', { class: 'card stack' }, el('h3', { text: 'Randevu takvimi' }), status,
        el('button', { class: 'btn secondary small', type: 'button', text: `Takvimi hazırla (${year}–${year + 2})`, onclick: async () => {
            try { await db.ref().update(referenceUpdates(year, year + 2)); toast('Takvim hazırlandı'); status.textContent = 'Takvim hazır.'; }
            catch (e) { console.error(e); toast('İşlem tamamlanamadı. Lütfen tekrar deneyin.'); }
        } }));
}
