import { db, ts } from '../firebase.js';
import { el, mount, alertBox, toast } from '../ui.js';
import { nowIn, addDays, weekdayOf, DEFAULT_TIMEZONE } from '../availability.js';
import { labelOf } from '../reference.js';
import { formatCode } from './book.js';
import { cancelUpdates, openReschedulePanel, openCancelConfirm, commitClosing } from './schedule.js';
import { todaySummary } from '../myAppts.js';
import { ANON, isAnonymised } from '../privacy.js';

const money = (n) => new Intl.NumberFormat('tr-TR', { style: 'currency', currency: 'TRY', maximumFractionDigits: 2 }).format(n);
const STATUS = { booked: ['Onaylandı', 'booked'], cancelled: ['İptal edildi', 'cancelled'], completed: ['Tamamlandı', 'completed'] };
const DAYS = ['Pazartesi', 'Salı', 'Çarşamba', 'Perşembe', 'Cuma', 'Cumartesi', 'Pazar'];
const SHORT = ['Pzt', 'Sal', 'Çar', 'Per', 'Cum', 'Cmt', 'Paz'];
const MONTHS = ['Ocak', 'Şubat', 'Mart', 'Nisan', 'Mayıs', 'Haziran', 'Temmuz', 'Ağustos', 'Eylül', 'Ekim', 'Kasım', 'Aralık'];
const isoOf = (d) => `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`;
const dmy = (d) => `${d.slice(6, 8)}.${d.slice(4, 6)}`;
const firstOfMonth = (d) => d.slice(0, 6) + '01';

// Visible date range of a calendar mode (the month grid always shows six full weeks).
export function rangeOf(mode, date) {
    if (mode === 'day') return [date, date];
    if (mode === 'week') { const s = addDays(date, -weekdayOf(date)); return [s, addDays(s, 6)]; }
    const s = addDays(firstOfMonth(date), -weekdayOf(firstOfMonth(date)));
    return [s, addDays(s, 41)];
}
export function shift(mode, date, dir) {
    if (mode === 'day') return addDays(date, dir);
    if (mode === 'week') return addDays(date, 7 * dir);
    const d = new Date(Date.UTC(+date.slice(0, 4), +date.slice(4, 6) - 1 + dir, 1));
    return d.getUTCFullYear() + String(d.getUTCMonth() + 1).padStart(2, '0') + '01';
}

// Calendar for one business: day / week / month views, colour-coded by status.
//  - owner:  all staff (optionally filtered)
//  - staff:  `selfSid` = their own staff id; they only ever query appointments/{bid}/{selfSid}
// Reads are one indexed range query per staff member (appointments/{bid}/{staffId}, orderByChild('date')).
export async function appointmentsTab(root, bid, opts = {}) {
    const selfSid = opts.selfSid || null;
    const st = opts.state || { mode: 'day', date: nowIn(DEFAULT_TIMEZONE).date, sid: 'all' };
    const redraw = (patch = {}) => appointmentsTab(root, bid, { ...opts, state: { ...st, ...patch } });
    const today = nowIn(DEFAULT_TIMEZONE).date;

    let staff;
    try { staff = (await db.ref(`businesses/${bid}/staff`).get()).val() || {}; }
    catch (e) { return mount(root, alertBox('error', 'Çalışanlar yüklenemedi.')); }
    const sids = selfSid ? [selfSid] : (st.sid !== 'all' && staff[st.sid] ? [st.sid] : Object.keys(staff));

    // ---- toolbar ----
    const [from, to] = rangeOf(st.mode, st.date);
    const title = st.mode === 'day' ? `${st.date.slice(6, 8)} ${MONTHS[+st.date.slice(4, 6) - 1]} ${st.date.slice(0, 4)}, ${DAYS[weekdayOf(st.date)]}`
        : st.mode === 'week' ? `${dmy(from)} – ${dmy(to)}.${to.slice(0, 4)}` : `${MONTHS[+st.date.slice(4, 6) - 1]} ${st.date.slice(0, 4)}`;
    const dateInput = el('input', { type: 'date', value: isoOf(st.date), 'aria-label': 'Tarih' });
    dateInput.addEventListener('change', () => { if (dateInput.value) redraw({ date: dateInput.value.replace(/-/g, '') }); });
    const modeBtn = (m, label) => el('button', { type: 'button', class: 'btn small ' + (st.mode === m ? '' : 'secondary'), text: label, 'aria-pressed': String(st.mode === m), onclick: () => redraw({ mode: m }) });
    let staffSel = null;
    if (!selfSid && Object.keys(staff).length > 1) {
        staffSel = el('select', { 'aria-label': 'Çalışan', onchange: (e) => redraw({ sid: e.target.value }) },
            el('option', { value: 'all', text: 'Tüm çalışanlar' }),
            ...Object.entries(staff).map(([id, s]) => el('option', { value: id, text: s.name })));
        staffSel.value = st.sid;
    }
    const list = el('div', { class: 'stack' });
    mount(root,
        el('div', { class: 'cal-bar' },
            el('div', { class: 'row' }, modeBtn('day', 'Gün'), modeBtn('week', 'Hafta'), modeBtn('month', 'Ay')),
            el('div', { class: 'row cal-nav' },
                el('button', { type: 'button', class: 'btn secondary small', 'aria-label': 'Önceki', text: '‹', onclick: () => redraw({ date: shift(st.mode, st.date, -1) }) }),
                el('strong', { class: 'cal-title', text: title }),
                el('button', { type: 'button', class: 'btn secondary small', 'aria-label': 'Sonraki', text: '›', onclick: () => redraw({ date: shift(st.mode, st.date, 1) }) }),
                el('button', { type: 'button', class: 'btn secondary small', text: 'Bugün', onclick: () => redraw({ date: today }) })),
            el('div', { class: 'row' }, dateInput, staffSel)),
        el('div', { class: 'cal-legend' }, ...Object.values(STATUS).map(([label, key]) => el('span', { class: 'chip st-' + key, text: label }))),
        list);
    mount(list, el('p', { class: 'muted', text: 'Yükleniyor…' }));

    // ---- data ----
    let rows;
    try {
        const per = await Promise.all(sids.map(async (sid) => {
            const snap = await db.ref(`appointments/${bid}/${sid}`).orderByChild('date').startAt(from).endAt(to).get();
            return Object.entries(snap.val() || {}).map(([id, a]) => ({ id, sid, ...a }));
        }));
        rows = per.flat().sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start));
    } catch (e) { console.error(e); return mount(list, alertBox('error', 'Randevular yüklenemedi.')); }
    const byDate = {};
    for (const a of rows) (byDate[a.date] ||= []).push(a);

    const goDay = (d) => redraw({ mode: 'day', date: d });
    const chip = (a) => el('button', { type: 'button', class: 'chip st-' + a.status, title: `${labelOf(a.start)} ${a.customerName} · ${a.serviceName}`, onclick: () => goDay(a.date) },
        el('b', { text: labelOf(a.start) }), ' ', a.customerName.split(' ')[0],
        !selfSid && sids.length > 1 ? el('span', { class: 'chip-sub', text: (staff[a.sid]?.name || '').split(' ')[0] }) : null);

    if (st.mode === 'week') {
        const days = Array.from({ length: 7 }, (_, i) => addDays(from, i));
        return mount(list, el('div', { class: 'cal-week' }, ...days.map((d, i) => el('div', { class: 'cal-day' + (d === today ? ' today' : '') },
            el('button', { type: 'button', class: 'cal-dayhead', onclick: () => goDay(d) }, el('span', { text: DAYS[i] }), el('span', { class: 'muted', text: dmy(d) })),
            ...(byDate[d] || []).map(chip),
            (byDate[d] || []).length ? null : el('span', { class: 'cal-empty', text: '—' })))));
    }
    if (st.mode === 'month') {
        const days = Array.from({ length: 42 }, (_, i) => addDays(from, i));
        const cur = st.date.slice(0, 6);
        return mount(list, el('div', { class: 'cal-month' },
            ...SHORT.map(n => el('div', { class: 'cal-mhead', text: n })),
            ...days.map(d => {
                const items = byDate[d] || [], n = (s) => items.filter(a => a.status === s).length;
                return el('button', { type: 'button', class: 'cal-cell' + (d.slice(0, 6) === cur ? '' : ' other') + (d === today ? ' today' : ''), 'aria-label': `${dmy(d)}: ${items.length} randevu`, onclick: () => goDay(d) },
                    el('span', { class: 'cal-num', text: String(+d.slice(6, 8)) }),
                    n('booked') ? el('span', { class: 'chip st-booked', text: String(n('booked')) }) : null,
                    n('completed') ? el('span', { class: 'chip st-completed', text: String(n('completed')) }) : null,
                    n('cancelled') ? el('span', { class: 'chip st-cancelled', text: String(n('cancelled')) }) : null);
            })));
    }

    // ---- day view: detailed cards with actions ----
    const items = byDate[st.date] || [];
    const sum = selfSid && st.date === today ? todaySummary(items, nowIn(DEFAULT_TIMEZONE).minutes, labelOf) : null;
    const sumLine = sum ? el('div', { class: 'today-summary' + (sum.count ? '' : ' empty'), text: sum.text }) : null;
    if (!items.length) return mount(list, sumLine || el('p', { class: 'muted', text: 'Bu tarihte randevu yok.' }));
    const close = async (a, status) => {
        // cancellation frees every time cell in the same atomic update (see schedule.js)
        const u = status === 'cancelled' ? cancelUpdates({ bid, sid: a.sid, aid: a.id, rec: a, by: 'business' }) : {
            [`appointments/${bid}/${a.sid}/${a.id}/status`]: status,
            [`appointments/${bid}/${a.sid}/${a.id}/updatedAt`]: ts(),
            ...(a.customerUid === ANON.uid ? {} : { [`customerAppointments/${a.customerUid}/${a.id}/status`]: status }),   // erased customers have no mirror
            ...(a.holdKey && a.customerUid !== ANON.uid ? { [`customerHolds/${a.customerUid}/${bid}/${a.holdKey}`]: null } : {})
        };
        try { await commitClosing(u); toast(status === 'cancelled' ? 'Randevu iptal edildi' : 'Randevu tamamlandı'); redraw(); return true; }
        catch (e) { console.error(e); toast('İşlem tamamlanamadı. Lütfen tekrar deneyin.'); return false; }
    };
    mount(list, sumLine, items.map(a => {
        const panel = el('div');
        return el('div', { class: 'card stack appt st-' + a.status },
            el('div', { class: 'row between' }, el('strong', { text: `${labelOf(a.start)} – ${labelOf(a.endKey)}` }),
                el('span', { class: 'chip st-' + a.status, text: STATUS[a.status][0] + (a.status === 'cancelled' && a.cancelledBy === 'customer' ? ' (müşteri)' : '') + (a.rescheduleCount ? ` · ${a.rescheduleCount}× ertelendi` : '') })),
            isAnonymised(a) ? el('div', {}, el('strong', { text: a.customerName }), el('span', { class: 'muted', text: ' · kişisel bilgiler silindi' }))
                : el('div', {}, el('strong', { text: a.customerName }), ' · ', el('a', { href: 'tel:' + a.customerPhone.replace(/[^0-9+]/g, ''), text: a.customerPhone })),
            el('div', { text: `${a.serviceName} · ${staff[a.sid]?.name || ''} · ${money(a.price)}` }),
            el('div', { class: 'muted', text: 'Kod: ' + formatCode(a.code) }),
            a.status === 'booked' ? el('div', { class: 'row appt-actions' },
                el('button', { class: 'btn small', type: 'button', text: 'Tamamlandı', onclick: () => close(a, 'completed') }),
                el('button', { class: 'btn secondary small', type: 'button', text: 'Ertele', onclick: () => openReschedulePanel(panel, { bid, sid: a.sid, aid: a.id, rec: a, businessActor: true, onDone: (changed) => (changed ? redraw() : mount(panel)) }) }),
                el('button', { class: 'btn-text-danger push-right', type: 'button', text: 'İptal et', onclick: () => openCancelConfirm(panel, {
                    summary: `${a.customerName} · ${labelOf(a.start)} · ${a.serviceName}`, note: 'Saat yeniden müsait olur. Müşteri randevusunun iptal edildiğini Randevularım sayfasında görür.',
                    onConfirm: async () => { if (!(await close(a, 'cancelled'))) throw new Error('cancel failed'); } }) })) : null,
            panel);
    }));
}
