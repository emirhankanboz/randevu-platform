import { db } from '../firebase.js';
import { session } from '../session.js';
import { el, mount, alertBox, toast, CATEGORIES } from '../ui.js';
import { checklist } from '../onboarding.js';

export const STATUS = {
    pending: ['Onay bekliyor', 'warn'], approved: ['Yayında', 'ok'], suspended: ['Askıya alındı', 'bad']
};

// "Page shared" is the one checklist fact that is not stored in the database: the browser remembers it.
const sharedKey = (bid) => 'randevu.shared.' + bid;
const wasShared = (bid) => { try { return localStorage.getItem(sharedKey(bid)) === '1'; } catch (e) { return false; } };
const markShared = (bid) => { try { localStorage.setItem(sharedKey(bid), '1'); } catch (e) { /* private mode: the list simply stays */ } };
const publicLink = (slug) => `${location.origin}${location.pathname}#/b/${encodeURIComponent(slug)}`;

async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; }
    catch (e) { window.prompt('Bağlantıyı kopyalayın:', text); return true; }
}

function checklistCard(list, { bid, slug, redraw }) {
    const pct = Math.round((list.done / list.total) * 100);
    return el('section', { class: 'getting-started', 'aria-label': 'Başlangıç listesi' },
        el('div', { class: 'row between' }, el('h3', { text: 'İşletmenizi hazırlayın' }), el('span', { class: 'muted', text: `${list.done}/${list.total} tamamlandı` })),
        el('div', { class: 'progress', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': String(list.total), 'aria-valuenow': String(list.done) }, el('span', { style: `width:${pct}%` })),
        el('ol', { class: 'steps' }, ...list.steps.map((s, i) => {
            const action = s.id === 'share'
                ? (!s.done && !s.blocked ? el('button', { type: 'button', class: 'btn small' + (s.current ? '' : ' secondary'), text: s.action, onclick: async () => {
                    await copyText(publicLink(slug)); markShared(bid); toast('Bağlantı kopyalandı. İşletmeniz hazır!'); redraw(); } }) : null)
                : (!s.done ? el('a', { class: 'btn small' + (s.current ? '' : ' secondary'), href: s.href, text: s.action }) : null);
            return el('li', { class: 'step' + (s.done ? ' done' : '') + (s.current ? ' current' : '') + (s.blocked ? ' blocked' : '') },
                el('span', { class: 'step-icon', 'aria-hidden': 'true', text: s.done ? '✓' : String(i + 1) }),
                el('div', { class: 'step-main' },
                    el('div', { class: 'step-title', text: s.title }),
                    s.done ? el('span', { class: 'sr-only', text: 'Tamamlandı' }) : el('div', { class: 'muted step-hint', text: s.hint }), action));
        })));
}

// Owner/staff home: one card per business, with the getting-started checklist until it is complete.
export async function dashboardView(app) {
    const ids = Object.keys(session.memberships);
    if (!ids.length) return mount(app, el('div', { class: 'narrow stack' }, el('h1', { text: 'Panelim' }),
        el('p', { class: 'muted', text: 'Henüz bir işletmeniz yok.' }), el('a', { class: 'btn', href: '#/business/register', text: 'İşletme ekle' })));
    const roles = Object.values(session.memberships);
    if (ids.length === 1 && roles[0] === 'staff') { location.replace(`#/dashboard/${ids[0]}/appointments`); return; }   // replace: Back must not bounce here again
    mount(app, el('p', { class: 'muted', text: 'Yükleniyor…' }));
    const cards = await Promise.all(ids.map(async (bid) => {
        const owner = session.memberships[bid] === 'owner';
        const read = (p) => db.ref(`businesses/${bid}/${p}`).get().then((x) => x.val()).catch(() => null);
        const [prof0, s, services, staff, hours] = await Promise.all([read('profile'), db.ref(`businessStatus/${bid}`).get().catch(() => null),
            owner ? read('services') : null, owner ? read('staff') : null, owner ? read('hours') : null]);
        const prof = prof0 || {}, status = s && s.val(), st = STATUS[status] || ['—', ''];
        const card = el('div', { class: 'card stack' });
        const draw = () => {
            const list = owner ? checklist({ bid, services, staff, hours, status, shared: wasShared(bid) }) : null;
            mount(card,
                el('div', { class: 'row between' }, el('h2', { text: prof.name || bid }), el('span', { class: 'badge ' + st[1], text: st[0] })),
                el('p', { class: 'muted', text: `${CATEGORIES[prof.category] || ''} · ${prof.city || ''} · ${owner ? 'Sahip' : 'Çalışan'}` }),
                status === 'pending' ? alertBox('', 'Başvurunuz inceleniyor. Onaylanana kadar işletmeniz herkese açık listede görünmez. Bu sırada aşağıdaki hazırlıkları yapabilirsiniz.') : null,
                status === 'suspended' ? alertBox('error', 'İşletmeniz askıya alındı. Ayrıntı için platform yöneticisiyle iletişime geçin.') : null,
                list && list.visible ? checklistCard(list, { bid, slug: prof.slug, redraw: draw }) : null,
                el('div', { class: 'row' },
                    el('a', { class: 'btn', href: `#/dashboard/${bid}/appointments`, text: owner ? 'Takvimi aç' : 'Takvimim' }),
                    owner ? el('a', { class: 'btn secondary', href: `#/dashboard/${bid}/settings`, text: 'Ayarlar' }) : null,
                    status === 'approved' && prof.slug ? el('a', { class: 'btn secondary', href: '#/b/' + encodeURIComponent(prof.slug), text: 'Sayfayı gör' }) : null));
        };
        draw();
        return card;
    }));
    mount(app, el('div', { class: 'stack' }, el('h1', { text: 'Panelim' }), ...cards));
}
