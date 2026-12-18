import { db, ts } from '../firebase.js';
import { el, mount, alertBox, toast } from '../ui.js';
import { availability, nowIn, addDays, toMin, DEFAULT_SETTINGS, DEFAULT_TIMEZONE } from '../availability.js';
import { keyOf, labelOf } from '../reference.js';
import { ANON } from '../privacy.js';

// Cancel / reschedule helpers shared by "Randevularım" (customer) and the business appointments tab.
// Every change is ONE multi-path update: the appointment, the customer's mirror and the time-cell locks
// succeed or fail together; the security rules re-verify authority, time window and availability.

const isoOf = (d) => `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`;
const keyOfMin = (m) => keyOf(String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0'));

export const MAX_CUSTOMER_RESCHEDULES = 3;

// Customers may cancel/reschedule until `windowHours` before the appointment starts (Istanbul time, UTC+3).
export function insideWindow(date, startKey, windowHours, now = Date.now()) {
    const startMs = Date.UTC(+date.slice(0, 4), +date.slice(4, 6) - 1, +date.slice(6, 8), +startKey.slice(0, 2), +startKey.slice(2, 4)) - 3 * 3600000;
    return !(startMs > now + (windowHours || 0) * 3600000);
}

export function cancelUpdates({ bid, sid, aid, rec, by }) {
    const u = {
        [`appointments/${bid}/${sid}/${aid}/status`]: 'cancelled',
        [`appointments/${bid}/${sid}/${aid}/cancelledBy`]: by,
        [`appointments/${bid}/${sid}/${aid}/updatedAt`]: ts(),
        ...(rec.customerUid === ANON.uid ? {} : { [`customerAppointments/${rec.customerUid}/${aid}/status`]: 'cancelled' })   // erased customers have no mirror
    };
    for (const c of Object.values(rec.cells || {})) u[`slotLocks/${bid}/${sid}/${rec.date}/${c}`] = null;   // free every cell
    if (rec.holdKey && rec.customerUid !== ANON.uid) u[`customerHolds/${rec.customerUid}/${bid}/${rec.holdKey}`] = null;                     // give the anti-spam hold back
    return u;
}

// Commit a cancel/complete update. The customer's hold slot is released in the same update; but when a newer booking has
// meanwhile taken that slot over (only possible for appointments that already started), the rules refuse touching it.
// In that case the hold is not ours any more, so retry once without it (the rules still check everything else).
export async function commitClosing(updates) {
    try { await db.ref().update(updates); }
    catch (e) {
        const holdPaths = Object.keys(updates).filter((k) => k.startsWith('customerHolds/'));
        if (!holdPaths.length) throw e;
        const rest = { ...updates }; holdPaths.forEach((k) => delete rest[k]);
        await db.ref().update(rest);
    }
}

export function rescheduleUpdates({ bid, sid, aid, rec, date, startLabel, slotMinutes }) {
    const count = Math.ceil(rec.durationMin / slotMinutes), startMin = toMin(startLabel);
    const cells = Array.from({ length: count }, (_, i) => keyOfMin(startMin + i * slotMinutes));
    const oldCells = Object.values(rec.cells || {});
    const base = `appointments/${bid}/${sid}/${aid}`;
    const u = {
        [`${base}/date`]: date, [`${base}/start`]: cells[0], [`${base}/endKey`]: keyOfMin(startMin + count * slotMinutes),
        [`${base}/cellCount`]: count, [`${base}/cells`]: Object.fromEntries(cells.map((c, i) => ['c' + i, c])),
        [`${base}/updatedAt`]: ts(), [`${base}/rescheduleCount`]: (rec.rescheduleCount || 0) + 1,
        [`customerAppointments/${rec.customerUid}/${aid}/date`]: date, [`customerAppointments/${rec.customerUid}/${aid}/start`]: cells[0]
    };
    // cells that stay covered keep their lock untouched; only the difference is released / created
    for (const c of oldCells) if (!(rec.date === date && cells.includes(c))) u[`slotLocks/${bid}/${sid}/${rec.date}/${c}`] = null;
    for (const c of cells) if (!(rec.date === date && oldCells.includes(c))) u[`slotLocks/${bid}/${sid}/${date}/${c}`] = aid;
    return u;
}

export async function loadScheduleData(bid) {
    const read = async (p) => (await db.ref(`businesses/${bid}/${p}`).get()).val();
    const [settings, hours, staffHours, timeOff, staff] = await Promise.all(['settings', 'hours', 'staffHours', 'timeOff', 'staff'].map(read));
    return { settings: { ...DEFAULT_SETTINGS, ...(settings || {}) }, hours: hours || {}, staffHours: staffHours || {}, timeOff: timeOff || {}, staff: staff || {} };
}

// Free start times for an existing appointment on `date` (its own current cells count as free).
async function freeStarts({ bid, sid, aid, rec, data, date }) {
    const snap = await db.ref(`slotLocks/${bid}/${sid}/${date}`).get();
    const booked = Object.entries(snap.val() || {}).filter(([, owner]) => owner !== aid).map(([cell]) => labelOf(cell));
    const synthetic = { ...data, services: { x: { durationMin: rec.durationMin, active: true, staffIds: { [sid]: true } } }, booked: { [sid]: booked } };
    return (availability({ data: synthetic, serviceId: 'x', date }) || {})[sid] || [];
}

// Inline picker: date + free times + confirm. `onDone` is called after a successful change.
export async function openReschedulePanel(container, { bid, sid, aid, rec, onDone, businessActor = false }) {
    mount(container, el('p', { class: 'muted', text: 'Yükleniyor…' }));
    let data;
    try { data = await loadScheduleData(bid); } catch (e) { return mount(container, alertBox('error', 'İşletme bilgileri okunamadı.')); }
    const today = nowIn(DEFAULT_TIMEZONE).date, maxDate = addDays(today, data.settings.maxAdvanceDays);
    const left = MAX_CUSTOMER_RESCHEDULES - (rec.rescheduleCount || 0);
    if (!businessActor && left <= 0) return mount(container, alertBox('', 'Bu randevu en fazla 3 kez ertelenebilir. Lütfen iptal edip yeni randevu alın.'));
    let chosen = null;
    const msg = el('div'), slots = el('div', { class: 'row', style: 'gap:.5rem' }), confirm = el('button', { class: 'btn small', type: 'button', text: 'Yeni saati onayla', disabled: true });
    const input = el('input', { type: 'date', min: isoOf(today), max: isoOf(maxDate) });
    const close = el('button', { class: 'btn secondary small', type: 'button', text: 'Vazgeç', onclick: () => onDone(false) });

    async function drawSlots() {
        chosen = null; confirm.disabled = true; mount(msg);
        const date = input.value.replace(/-/g, '');
        if (!date) return mount(slots);
        mount(slots, el('span', { class: 'muted', text: 'Yükleniyor…' }));
        try {
            if (!(await db.ref('calendar/' + date + '/wd').get()).exists()) return mount(slots, alertBox('error', 'Bu tarih için takvim hazır değil.'));
            const starts = await freeStarts({ bid, sid, aid, rec, data, date });
            // never offer the exact current time as a "new" time
            const free = starts.filter(t => !(date === rec.date && keyOf(t) === rec.start));
            mount(slots, free.length ? free.map(t => el('button', { type: 'button', class: 'btn secondary small', text: t, onclick: (e) => {
                chosen = { date, start: t }; confirm.disabled = false;
                slots.querySelectorAll('button').forEach(b => b.classList.add('secondary')); e.target.classList.remove('secondary');
            } })) : el('span', { class: 'muted', text: 'Bu gün için müsait saat yok.' }));
        } catch (e) { console.error(e); mount(slots, alertBox('error', 'Saatler yüklenemedi.')); }
    }
    input.addEventListener('change', drawSlots);
    confirm.addEventListener('click', async () => {
        if (!chosen) return;
        confirm.disabled = true;
        try {
            await db.ref().update(rescheduleUpdates({ bid, sid, aid, rec, date: chosen.date, startLabel: chosen.start, slotMinutes: data.settings.slotMinutes }));
            toast('Randevu ertelendi'); onDone(true);
        } catch (e) {
            console.error(e);
            await drawSlots();   // refresh the free times first (it clears the message area)
            mount(msg, alertBox('error', 'Seçtiğiniz saat artık uygun değil veya erteleme süresi geçti. Mevcut randevunuz değişmedi.'));
        }
    });
    mount(container, el('div', { class: 'card stack' }, el('strong', { text: 'Yeni tarih ve saat seçin' }), msg,
        el('div', {}, el('label', { text: 'Tarih' }), input), slots, el('div', { class: 'row' }, confirm, close),
        businessActor ? null : el('p', { class: 'hint', text: `Bu randevu en fazla ${left} kez daha ertelenebilir.` })));
}

// Inline "are you sure?" for cancelling: no browser pop-up, the safe choice ("Vazgeç") comes first and is the big one,
// the destructive one is separate and says exactly what happens. `onConfirm` may throw; the panel reports it.
export function openCancelConfirm(container, { summary, note, confirmLabel = 'Evet, iptal et', onConfirm }) {
    const msg = el('div');
    const keep = el('button', { type: 'button', class: 'btn', text: 'Vazgeç, randevu kalsın', onclick: () => mount(container) });
    const yes = el('button', { type: 'button', class: 'btn-text-danger', text: confirmLabel, onclick: async () => {
        yes.disabled = keep.disabled = true;
        try { await onConfirm(); } catch (e) { console.error(e); yes.disabled = keep.disabled = false; mount(msg, alertBox('error', 'İptal edilemedi. Süre dolmuş veya randevu değişmiş olabilir.')); }
    } });
    mount(container, el('div', { class: 'confirm-box stack', role: 'alertdialog', 'aria-label': 'İptal onayı' },
        el('strong', { text: 'Bu randevu iptal edilsin mi?' }), el('div', { text: summary }), note ? el('p', { class: 'hint', text: note }) : null, msg,
        el('div', { class: 'confirm-actions' }, keep, yes)));
    keep.focus();
}
