import { db } from '../firebase.js';
import { session } from '../session.js';
import { el, mount, alertBox, toast } from '../ui.js';
import { nowIn, DEFAULT_TIMEZONE } from '../availability.js';
import { labelOf } from '../reference.js';
import { formatCode } from './book.js';
import { cancelUpdates, openReschedulePanel, openCancelConfirm, insideWindow, commitClosing } from './schedule.js';
import { splitAppointments, dayLabel } from '../myAppts.js';
import { icon } from '../icons.js';

const MONTHS = ['Oca', 'Şub', 'Mar', 'Nis', 'May', 'Haz', 'Tem', 'Ağu', 'Eyl', 'Eki', 'Kas', 'Ara'];
const dateBlock = (d) => el('span', { class: 'date-block' }, el('strong', { text: String(Number(d.slice(6, 8))) }), el('small', { text: MONTHS[Number(d.slice(4, 6)) - 1] }));

const money = (n) => new Intl.NumberFormat('tr-TR', { style: 'currency', currency: 'TRY', maximumFractionDigits: 2 }).format(n);
const STATUS = { booked: ['Onaylandı', 'ok'], cancelled: ['İptal edildi', 'bad'], completed: ['Tamamlandı', ''] };

// "My appointments": a customer sees only their own mirror records (customerAppointments/{uid}) and can cancel
// or reschedule them until the business' cancel window (cancelWindowHours) closes.
// Layout: upcoming first, each as a compact row that opens for details (code, price, actions); history is folded away.
export async function myAppointmentsView(app) {
    mount(app, el('p', { class: 'muted', text: 'Yükleniyor…' }));
    let items;
    try {
        const snap = await db.ref('customerAppointments/' + session.user.uid).get();
        items = Object.entries(snap.val() || {}).map(([id, a]) => ({ id, ...a }));
    } catch (e) { return mount(app, alertBox('error', 'Randevularınız yüklenemedi.')); }
    const today = nowIn(DEFAULT_TIMEZONE).date;
    const { upcoming, past } = splitAppointments(items, today);

    // cancel window per business (public setting; unreadable for suspended businesses -> rules decide)
    const windows = {};
    await Promise.all([...new Set(upcoming.map(a => a.bid))].map(async (bid) => {
        try { windows[bid] = (await db.ref(`businesses/${bid}/settings/cancelWindowHours`).get()).val() || 0; } catch (e) { windows[bid] = 0; }
    }));

    const reload = () => myAppointmentsView(app);
    const row = (a, canAct, open = false) => {
        const panel = el('div');
        const locked = canAct && insideWindow(a.date, a.start, windows[a.bid]);
        const st = STATUS[a.status];
        const summary = `${a.serviceName} · ${dayLabel(a.date, today)} · ${labelOf(a.start)}`;
        const actions = !canAct ? null : locked
            ? el('p', { class: 'hint', text: `İptal ve erteleme, randevudan en az ${windows[a.bid]} saat öncesine kadar yapılabilir. Lütfen işletmeyle iletişime geçin.` })
            : el('div', { class: 'row appt-actions' },
                el('button', { class: 'btn secondary small', type: 'button', text: 'Saati değiştir', onclick: async () => {
                    const rec = (await db.ref(`appointments/${a.bid}/${a.staffId}/${a.id}`).get()).val();
                    openReschedulePanel(panel, { bid: a.bid, sid: a.staffId, aid: a.id, rec, onDone: (changed) => (changed ? reload() : mount(panel)) });
                } }),
                el('button', { class: 'btn-text-danger push-right', type: 'button', text: 'Randevuyu iptal et', onclick: () => openCancelConfirm(panel, {
                    summary: `${a.businessName} · ${summary}`, note: 'Saat başkaları için yeniden açılır. Bu işlem geri alınamaz.',
                    onConfirm: async () => {
                        const rec = (await db.ref(`appointments/${a.bid}/${a.staffId}/${a.id}`).get()).val();
                        await commitClosing(cancelUpdates({ bid: a.bid, sid: a.staffId, aid: a.id, rec, by: 'customer' }));
                        toast('Randevunuz iptal edildi'); reload();
                    } }) }));
        return el('details', { class: 'card fold appt-row is-' + a.status, open: open ? true : null },
            el('summary', {},
                dateBlock(a.date),
                el('span', { class: 'appt-main' },
                    el('span', { class: 'appt-biz', text: a.businessName }),
                    el('span', { class: 'appt-what', text: `${a.serviceName} · ${a.staffName}` }),
                    el('span', { class: 'appt-when' }, icon('clock', 14), `${dayLabel(a.date, today)} · ${labelOf(a.start)}`)),
                canAct ? null : el('span', { class: 'badge ' + st[1], text: st[0] })),
            el('div', { class: 'stack fold-body' },
                el('div', { class: 'detail-grid' },
                    el('span', { class: 'muted', text: 'Çalışan' }), el('span', { text: a.staffName }),
                    el('span', { class: 'muted', text: 'Ücret' }), el('span', { text: money(a.price) }),
                    el('span', { class: 'muted', text: 'Randevu kodu' }), el('strong', { text: formatCode(a.code) })),
                actions, panel));
    };

    mount(app, el('div', { class: 'stack' }, el('h1', { text: 'Randevularım' }),
        upcoming.length
            ? el('div', { class: 'stack' }, ...upcoming.map((a) => row(a, true)))
            : el('div', { class: 'empty-state' }, el('p', { text: 'Yaklaşan randevunuz yok.' }), el('a', { class: 'btn', href: '#/', text: 'İşletmeleri keşfet' })),
        past.length ? el('details', { class: 'card fold' },
            el('summary', {}, el('span', { class: 'fold-title', text: `Geçmiş ve iptal edilenler (${past.length})` })),
            el('div', { class: 'stack fold-body' }, ...past.map(a => row(a, false)))) : null));
}
