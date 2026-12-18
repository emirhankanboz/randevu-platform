import { db } from '../firebase.js';
import { textIssue } from '../text.js';
import { el, mount, field, alertBox, toast } from '../ui.js';
import { availability, nowIn, addDays, DEFAULT_SETTINGS, DEFAULT_TIMEZONE } from '../availability.js';
import { DAYS, defaultWeek, validateDay, applyToOpenDays, summarize } from '../weekHours.js';

// Owner "Ayarlar" tab: working hours (compact weekly editor), booking rules and, collapsed under "Gelişmiş",
// per-staff hours, time off and the availability preview. Staff (when allowed) get only their own hours and time off.
const fail = (e) => { console.error(e); toast('İşlem kaydedilemedi. Bilgileri kontrol edin.'); };
const dateLabel = (d) => `${d.slice(6, 8)}.${d.slice(4, 6)}.${d.slice(0, 4)}`;

// <details> wrapper: collapsed by default, with a one-line summary of the current state.
function collapsible(title, summary, body, open = false) {
    return el('details', { class: 'card fold', open: open ? true : null },
        el('summary', {}, el('span', { class: 'fold-title', text: title }), summary ? el('span', { class: 'fold-sum muted', text: summary }) : null), el('div', { class: 'stack fold-body' }, body));
}

// Compact weekly editor: one line per day (open switch + times); the break is added on demand.
// getValue() returns the day map or throws an Error with a user message.
function weekEditor(days) {
    const rows = DAYS.map((name, i) => {
        const d = days[i] || { closed: true };
        const br = d.breaks && d.breaks.b0;
        const open = el('input', { type: 'checkbox', checked: d.closed ? null : true, role: 'switch', 'aria-label': name + ' açık' });
        const from = el('input', { type: 'time', value: d.open || '09:00', 'aria-label': name + ' açılış' });
        const to = el('input', { type: 'time', value: d.close === '24:00' ? '23:59' : (d.close || '18:00'), 'aria-label': name + ' kapanış' });
        const bFrom = el('input', { type: 'time', value: br ? br.from : '12:00', 'aria-label': name + ' mola başlangıç' });
        const bTo = el('input', { type: 'time', value: br ? br.to : '13:00', 'aria-label': name + ' mola bitiş' });
        const state = el('span', { class: 'day-state muted' });
        const breakBox = el('div', { class: 'day-break' }, el('span', { class: 'muted', text: 'Mola' }), bFrom, el('span', { text: '–' }), bTo,
            el('button', { type: 'button', class: 'link-back', text: 'Kaldır', onclick: () => { hasBreak = false; sync(); } }));
        const addBreak = el('button', { type: 'button', class: 'link-back', text: '+ Mola ekle', onclick: () => { hasBreak = true; sync(); } });
        let hasBreak = !!br;
        function sync() {
            const on = open.checked;
            state.textContent = on ? 'Açık' : 'Kapalı';
            from.disabled = to.disabled = !on;
            row.classList.toggle('is-closed', !on);
            breakBox.hidden = !(on && hasBreak);
            addBreak.hidden = !(on && !hasBreak);
        }
        const row = el('div', { class: 'day-row' },
            el('label', { class: 'day-name' }, open, el('strong', { text: name }), state),
            el('div', { class: 'day-times' }, from, el('span', { text: '–' }), to), addBreak, breakBox);
        open.addEventListener('change', sync); sync();
        row.read = () => {
            if (!open.checked) return { closed: true };
            const out = { open: from.value, close: to.value };
            if (hasBreak) out.breaks = { b0: { from: bFrom.value, to: bTo.value } };
            const err = validateDay(name, out); if (err) throw new Error(err);
            return out;
        };
        row.write = (v) => {   // used by "apply to all"
            if (!open.checked) return;
            from.value = v.open; to.value = v.close; hasBreak = !!(v.breaks && v.breaks.b0);
            if (hasBreak) { bFrom.value = v.breaks.b0.from; bTo.value = v.breaks.b0.to; }
            sync();
        };
        return row;
    });
    const getValue = () => Object.fromEntries(rows.map((r, i) => [i, r.read()]));
    const applyAll = el('button', { type: 'button', class: 'btn secondary small', text: 'İlk açık günün saatini diğer açık günlere uygula', onclick: () => {
        let week; try { week = getValue(); } catch (e) { return toast(e.message); }
        const src = Object.keys(week).find((k) => !week[k].closed);
        if (src === undefined) return toast('Önce en az bir günü açık yapın.');
        const copied = applyToOpenDays(week, src);
        rows.forEach((r, i) => { if (!week[i].closed) r.write(copied[i]); });
        toast(`${DAYS[src]} saatleri diğer açık günlere uygulandı. Kaydetmeyi unutmayın.`);
    } });
    const box = el('div', { class: 'stack' }, applyAll, el('div', { class: 'week' }, ...rows));
    box.getValue = getValue;
    return box;
}

// opts.selfSid: staff mode -- only that person's own hours and time off are shown (the rules decide what may be saved).
export async function hoursTab(root, bid, opts = {}) {
    const read = async (p) => (await db.ref(`businesses/${bid}/${p}`).get()).val();
    const [settings, hours, staffHours, timeOff, staff, services] = await Promise.all(
        ['settings', 'hours', 'staffHours', 'timeOff', 'staff', 'services'].map(read));
    const reload = () => hoursTab(root, bid, opts);
    const st = { ...DEFAULT_SETTINGS, ...(settings || {}) };
    const cancelHours = (settings && settings.cancelWindowHours) ?? 0;
    const staffEntries = Object.entries(staff || {}).filter(([id]) => !opts.selfSid || id === opts.selfSid).sort((a, b) => (a[1].createdAt || 0) - (b[1].createdAt || 0));
    const today = nowIn(DEFAULT_TIMEZONE).date;
    const own = !!opts.selfSid;                                          // staff mode: cards are shown open, not folded

    // ---- business working hours (the main thing on this tab) ----
    const bizEditor = weekEditor(hours || defaultWeek());
    const bizMsg = el('div');
    const hoursCard = el('div', { class: 'card stack' }, el('h2', { text: 'Çalışma saatleri' }),
        hours ? el('p', { class: 'muted', text: summarize(hours).join(' · ') })
              : el('p', { class: 'hint', text: 'Henüz kaydedilmedi: varsayılan saatler gösteriliyor. Kaydedene kadar müşteriler müsait saat göremez.' }),
        bizMsg, bizEditor,
        el('button', { class: 'btn', type: 'button', text: 'Saatleri kaydet', onclick: async () => {
            let v; try { v = bizEditor.getValue(); } catch (e) { return mount(bizMsg, alertBox('error', e.message)); }
            mount(bizMsg);
            try { await db.ref(`businesses/${bid}/hours`).set(v); toast('Çalışma saatleri kaydedildi'); reload(); } catch (err) { fail(err); }
        } }));

    // ---- booking rules ----
    const slotSel = field('Randevu aralığı', 'slotMinutes', { tag: 'select', options: [['15', '15 dakika'], ['30', '30 dakika'], ['60', '60 dakika']] });
    slotSel.querySelector('select').value = String(st.slotMinutes);
    const adv = field('En fazla kaç gün sonrasına randevu alınabilsin?', 'maxAdvanceDays', { type: 'number', min: 1, max: 180, value: st.maxAdvanceDays });
    const cw = field('Müşteri iptal/erteleme süresi (saat)', 'cancelWindowHours', { type: 'number', min: 0, max: 168, value: cancelHours }, 'Müşteriler randevudan en az bu kadar saat öncesine kadar iptal veya erteleme yapabilir. İşletme her zaman yapabilir.');
    const rulesForm = el('form', { class: 'stack', novalidate: true, onsubmit: async (e) => {
        e.preventDefault();
        const a = Number(e.target.elements.maxAdvanceDays.value), w = Number(e.target.elements.cancelWindowHours.value), slot = Number(e.target.elements.slotMinutes.value);
        if (!Number.isInteger(a) || a < 1 || a > 180) return toast('Gün sayısı 1 ile 180 arasında olmalı');
        if (!Number.isInteger(w) || w < 0 || w > 168) return toast('İptal süresi 0 ile 168 saat arasında olmalı');
        try {
            if (slot !== st.slotMinutes) {   // existing bookings sit on the old time grid: only change it when none are pending
                const found = await Promise.all(staffEntries.map(async ([sid]) => {
                    const s = await db.ref(`appointments/${bid}/${sid}`).orderByChild('date').startAt(today).get();
                    return Object.values(s.val() || {}).some(x => x.status === 'booked');
                }));
                if (found.some(Boolean)) return toast('Aktif randevular varken randevu aralığı değiştirilemez');
            }
            await db.ref(`businesses/${bid}/settings`).update({ slotMinutes: slot, maxAdvanceDays: a, cancelWindowHours: w }); toast('Ayarlar kaydedildi'); reload();
        } catch (err) { fail(err); }
    } }, slotSel, adv, cw, el('button', { class: 'btn', type: 'submit', text: 'Kaydet' }));
    const rulesCard = collapsible('Randevu kuralları', `${st.slotMinutes} dk aralık · ${st.maxAdvanceDays} gün önceden · iptal ${cancelHours} saat`, rulesForm);

    // ---- per-staff hours ----
    let staffCard = null, offCard = null;
    if (staffEntries.length) {
        const sel = field('Çalışan', 'staffSel', { tag: 'select', options: staffEntries.map(([id, s]) => [id, s.name + (s.active ? '' : ' (gizli)')]) });
        if (own) sel.hidden = true;                                       // staff see only themselves: no picker
        const slot = el('div', { class: 'stack' });
        const drawStaff = () => {
            const sid = sel.querySelector('select').value, mine = (staffHours || {})[sid];
            const ed = weekEditor(mine || hours || defaultWeek()), msg = el('div');
            mount(slot, el('p', { class: 'hint', text: mine ? 'Bu çalışan için özel saatler tanımlı. Özel saatler işletme saatlerinin dışına çıkamaz.' : 'Özel saat yok: işletme saatleri geçerli. Aşağıyı kaydederseniz yalnızca bu çalışan için geçerli olur.' }),
                msg, ed, el('div', { class: 'row' },
                    el('button', { class: 'btn', type: 'button', text: 'Özel saatleri kaydet', onclick: async () => {
                        let v; try { v = ed.getValue(); } catch (e) { return mount(msg, alertBox('error', e.message)); }
                        try { await db.ref(`businesses/${bid}/staffHours/${sid}`).set(v); toast('Kaydedildi'); reload(); } catch (err) { fail(err); }
                    } }),
                    mine ? el('button', { class: 'btn secondary', type: 'button', text: 'Özel saatleri kaldır', onclick: async () => {
                        try { await db.ref(`businesses/${bid}/staffHours/${sid}`).remove(); toast('Kaldırıldı'); reload(); } catch (err) { fail(err); }
                    } }) : null));
        };
        sel.querySelector('select').addEventListener('change', drawStaff); drawStaff();
        const nCustom = staffEntries.filter(([id]) => (staffHours || {})[id]).length;
        staffCard = own ? el('div', { class: 'card stack' }, el('h2', { text: 'Çalışma saatlerim' }), sel, slot)
            : collapsible('Çalışana özel saatler', nCustom ? `${nCustom} çalışanda özel saat var` : 'Herkes işletme saatlerine uyuyor', [sel, slot]);

        // ---- time off ----
        const tsel = field('Çalışan', 'offStaff', { tag: 'select', options: staffEntries.map(([id, s]) => [id, s.name]) });
        if (own) tsel.hidden = true;
        const list = el('div', { class: 'stack' }), omsg = el('div');
        const drawOff = () => {
            const sid = tsel.querySelector('select').value;
            const dates = Object.entries((timeOff || {})[sid] || {}).filter(([d]) => d >= today).sort();
            mount(list, dates.length ? dates.flatMap(([d, blocks]) => Object.entries(blocks).map(([k, b]) =>
                el('div', { class: 'row between card', style: 'padding:.6rem' },
                    el('span', { text: `${dateLabel(d)} · ${b.from === '00:00' && b.to === '24:00' ? 'Tüm gün' : b.from + '–' + b.to}${b.note ? ' · ' + b.note : ''}` }),
                    el('button', { class: 'btn danger small', type: 'button', text: 'Kaldır', onclick: async () => {
                        try { await db.ref(`businesses/${bid}/timeOff/${sid}/${d}/${k}`).remove(); reload(); } catch (err) { fail(err); }
                    } })))) : el('p', { class: 'muted', text: 'Yaklaşan izin / kapalı zaman yok.' }));
        };
        tsel.querySelector('select').addEventListener('change', drawOff); drawOff();
        const allDay = el('input', { type: 'checkbox', checked: true, style: 'width:auto' });
        const from = el('input', { type: 'time', value: '12:00', disabled: true }), to = el('input', { type: 'time', value: '14:00', disabled: true });
        allDay.addEventListener('change', () => { from.disabled = to.disabled = allDay.checked; });
        const dateIn = el('input', { type: 'date', min: `${today.slice(0, 4)}-${today.slice(4, 6)}-${today.slice(6, 8)}`, required: true });
        const note = el('input', { type: 'text', maxlength: 100, placeholder: 'Not (isteğe bağlı)' });
        const upcoming = staffEntries.reduce((n, [id]) => n + Object.keys((timeOff || {})[id] || {}).filter((d) => d >= today).length, 0);
        const offBody = [tsel, list, el('hr', { style: 'border:0;border-top:1px solid var(--border);width:100%' }), omsg,
            el('div', { class: 'field' }, el('label', { text: 'Tarih' }), dateIn),
            el('label', { class: 'row', style: 'font-weight:400;gap:.4rem' }, allDay, 'Tüm gün'),
            el('div', { class: 'row' }, el('div', { style: 'flex:1;min-width:110px' }, el('label', { text: 'Başlangıç' }), from), el('div', { style: 'flex:1;min-width:110px' }, el('label', { text: 'Bitiş' }), to)),
            note,
            el('button', { class: 'btn', type: 'button', text: 'İzin ekle', onclick: async () => {
                const sid = tsel.querySelector('select').value, d = dateIn.value.replace(/-/g, '');
                if (!d || d < today) return mount(omsg, alertBox('error', 'Geçerli bir gelecek tarih seçin.'));
                const b = allDay.checked ? { from: '00:00', to: '24:00' } : { from: from.value, to: to.value };
                if (!(b.from < b.to)) return mount(omsg, alertBox('error', 'Bitiş saati başlangıçtan sonra olmalı.'));
                { const bad = textIssue(note.value, 'Not'); if (bad) return mount(omsg, alertBox('error', bad)); }
                if (note.value.trim()) b.note = note.value.trim();
                const used = Object.keys(((timeOff || {})[sid] || {})[d] || {});
                const key = ['t0', 't1', 't2', 't3'].find(k => !used.includes(k));
                if (!key) return mount(omsg, alertBox('error', 'Bir güne en fazla 4 izin aralığı eklenebilir.'));
                try { await db.ref(`businesses/${bid}/timeOff/${sid}/${d}/${key}`).set(b); toast('İzin eklendi'); reload(); } catch (err) { fail(err); }
            } })];
        offCard = own ? el('div', { class: 'card stack' }, el('h2', { text: 'İzin günleri ve çalışma dışı zamanlar' }), offBody)
            : collapsible('İzin günleri', upcoming ? `${upcoming} yaklaşan izin` : 'Yaklaşan izin yok', offBody);
    }

    if (own) return mount(root, ...[staffCard, offCard].filter(Boolean));

    // ---- availability preview (what customers will be offered) ----
    let previewCard = null;
    const svcEntries = Object.entries(services || {});
    if (svcEntries.length) {
        const vsel = field('Hizmet', 'pvSvc', { tag: 'select', options: svcEntries.map(([id, v]) => [id, `${v.name} (${v.durationMin} dk)${v.active ? '' : ' – gizli'}`]) });
        const dsel = field('Tarih', 'pvDate', { type: 'date', value: `${addDays(today, 1).replace(/(\d{4})(\d{2})(\d{2})/, '$1-$2-$3')}` });
        const out = el('div', { class: 'stack' });
        const draw = () => {
            const date = dsel.querySelector('input').value.replace(/-/g, '');
            if (!date) return;
            const res = availability({ data: { staff, services, settings: st, hours: hours || {}, staffHours, timeOff }, serviceId: vsel.querySelector('select').value, date });
            const names = Object.keys(res);
            mount(out, names.length ? names.map(sid => el('div', { class: 'card' }, el('strong', { text: staff[sid].name }),
                el('div', { class: 'row', style: 'margin-top:.5rem;gap:.4rem' }, ...(res[sid].length ? res[sid].map(t => el('span', { class: 'badge', text: t })) : [el('span', { class: 'muted', text: 'Müsait saat yok' })]))))
                : el('p', { class: 'muted', text: 'Bu hizmet için müsaitlikte gösterilecek (aktif ve atanmış) çalışan yok.' }));
        };
        vsel.querySelector('select').addEventListener('change', draw); dsel.querySelector('input').addEventListener('change', draw); draw();
        previewCard = collapsible('Müsaitlik önizleme', 'Müşterilerin göreceği saatler', [
            el('p', { class: 'hint', text: 'Gizli çalışan/hizmet, izin, mola, geçmiş zaman ve çalışma dışı saatler elenmiştir.' }), vsel, dsel, out]);
    }
    const advanced = [staffCard, offCard, previewCard].filter(Boolean);
    mount(root, hoursCard, rulesCard, advanced.length ? el('h3', { class: 'section-label', text: 'Gelişmiş' }) : null, ...advanced);
}
