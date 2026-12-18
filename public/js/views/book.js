import { chooseHold } from '../holds.js';
import { db, ts } from '../firebase.js';
import { session } from '../session.js';
import { el, mount, field, alertBox, toast } from '../ui.js';
import { availability, nowIn, addDays, toMin, DEFAULT_SETTINGS, DEFAULT_TIMEZONE } from '../availability.js';
import { takePreselectedService, wizardSteps, progressLabel, previousStep, nextStep, dayOptions, firstOpenDay, phoneChoice, applyChange } from '../wizard.js';
import { keyOf, labelOf } from '../reference.js';
import { icon } from '../icons.js';
import { textIssue } from '../text.js';

const STEP_ICON = { service: 'scissors', staff: 'users', time: 'calendar', confirm: 'check' };

// Customer booking wizard: one question per screen (service -> staff -> day & time -> confirm).
// Steps with nothing to choose are skipped, "Geri" never loses a choice, and only times that are really free are offered.
// The security rules re-check every condition shown here, so the UI is a convenience, not the protection.

const money = (n) => new Intl.NumberFormat('tr-TR', { style: 'currency', currency: 'TRY', maximumFractionDigits: 2 }).format(n);
const dateLabel = (d) => `${d.slice(6, 8)}.${d.slice(4, 6)}.${d.slice(0, 4)}`;
const isoOf = (d) => `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function newBookingCode() {
    const bytes = crypto.getRandomValues(new Uint8Array(10));
    return Array.from(bytes, b => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
}
export const formatCode = (c) => c.slice(0, 5) + '-' + c.slice(5);

export async function bookView(app, { slug }) {
    mount(app, el('p', { class: 'muted', text: 'Yükleniyor…' }));
    const bidSnap = await db.ref('slugs/' + slug).get();
    if (!bidSnap.exists()) return mount(app, alertBox('error', 'İşletme bulunamadı.'));
    const bid = bidSnap.val();
    let data;
    try {
        const read = async (p) => (await db.ref(`businesses/${bid}/${p}`).get()).val();
        const [profile, staff, services, settings, hours, staffHours, timeOff] = await Promise.all(
            ['profile', 'staff', 'services', 'settings', 'hours', 'staffHours', 'timeOff'].map(read));
        data = { profile, staff: staff || {}, services: services || {}, settings: { ...DEFAULT_SETTINGS, ...(settings || {}) }, hours: hours || {}, staffHours: staffHours || {}, timeOff: timeOff || {} };
        if (!profile) throw new Error('no profile');
    } catch (e) { return mount(app, alertBox('error', 'Bu işletme şu anda randevu almıyor.')); }

    if (!session.user.emailVerified) {
        return mount(app, el('div', { class: 'narrow stack' }, el('h1', { text: 'Randevu almak için e-postanızı doğrulayın' }),
            el('a', { class: 'btn', href: '#/verify', text: 'E-postamı doğrula' })));
    }
    const bookable = Object.entries(data.services).filter(([, v]) => v.active && Object.keys(v.staffIds || {}).some(sid => data.staff[sid] && data.staff[sid].active));
    const eligibleStaff = (serviceId) => Object.entries(data.staff).filter(([sid, s]) => s.active && data.services[serviceId] && data.services[serviceId].staffIds?.[sid])
        .sort((a, b) => (a[1].createdAt || 0) - (b[1].createdAt || 0));
    const today = nowIn(DEFAULT_TIMEZONE).date;
    const maxDate = addDays(today, data.settings.maxAdvanceDays);

    // Everything the customer picked lives here, so going back and forth keeps it.
    let sel = { serviceId: bookable.length === 1 ? bookable[0][0] : null, staffId: 'any', date: null, start: null, name: session.profile?.displayName || '', phone: session.profile?.phone || '', savePhone: true };
    let steps = [];
    let current = null;

    const stepsNow = () => wizardSteps({ serviceCount: bookable.length, staffCount: sel.serviceId ? eligibleStaff(sel.serviceId).length : 2 });
    function show(id) { current = id; steps = stepsNow(); draw(); window.scrollTo({ top: 0 }); }
    const advance = () => { steps = stepsNow(); show(nextStep(steps, current)); };

    function shell(title, ...body) {
        steps = stepsNow();
        const prev = previousStep(steps, current);
        const idx = steps.indexOf(current);
        return el('div', { class: 'stack wizard' },
            el('div', { class: 'wiz-top' },
                prev ? el('button', { type: 'button', class: 'link-back', onclick: () => show(prev) }, icon('back', 16), 'Geri')
                    : el('a', { class: 'link-back', href: '#/b/' + encodeURIComponent(slug) }, icon('back', 16), data.profile.name),
                el('span', { class: 'wiz-step', text: progressLabel(steps, current) })),
            el('div', { class: 'wiz-bar', role: 'progressbar', 'aria-valuemin': '1', 'aria-valuemax': String(steps.length), 'aria-valuenow': String(idx + 1) },
                ...steps.map((_, i) => el('span', { class: i <= idx ? 'on' : '' }))),
            el('h1', { class: 'wiz-title' }, icon(STEP_ICON[current] || 'check', 26, 'wiz-ico'), title), ...body);
    }
    const choice = (selected) => ({ type: 'button', class: 'card choice' + (selected ? ' selected' : ''), 'aria-pressed': String(!!selected) });

    // ---- service ----
    function drawService() {
        mount(app, shell('Hizmet seçin', bookable.length
            ? el('div', { class: 'stack' }, ...bookable.map(([id, v]) =>
                el('button', { ...choice(sel.serviceId === id), onclick: () => {
                    if (sel.serviceId !== id) { sel.serviceId = id; sel = applyChange(sel, 'service', { eligibleStaffIds: eligibleStaff(id).map(([sid]) => sid) }); }
                    advance(); } },
                    el('div', { class: 'row between' }, el('strong', { text: v.name }), el('span', { text: money(v.price) })),
                    el('div', { class: 'muted', text: `${v.durationMin} dk${v.description ? ' · ' + v.description : ''}` }))))
            : el('p', { class: 'muted', text: 'Bu işletmede şu anda randevuya açık hizmet yok.' })));
    }

    // ---- staff ----
    function drawStaff() {
        const opts = [['any', 'Fark etmez', 'Uygun olan ilk çalışan atanır'], ...eligibleStaff(sel.serviceId).map(([sid, s]) => [sid, s.name, s.title || ''])];
        mount(app, shell('Çalışan seçin', el('div', { class: 'stack' }, ...opts.map(([id, name, sub]) =>
            el('button', { ...choice(sel.staffId === id), onclick: () => { if (sel.staffId !== id) { sel.staffId = id; sel = applyChange(sel, 'staff'); } advance(); } },
                el('strong', { text: name }), sub ? el('div', { class: 'muted', text: sub }) : null)))));
    }

    // ---- day & time ----
    const staffFilter = () => (sel.staffId === 'any' ? null : sel.staffId);
    const hasPlan = (date) => Object.values(availability({ data: { ...data, booked: {} }, serviceId: sel.serviceId, date, staffId: staffFilter() })).some(s => s.length);
    async function loadSlots() {
        const staffIds = sel.staffId === 'any' ? eligibleStaff(sel.serviceId).map(([sid]) => sid) : [sel.staffId];
        const booked = {};
        await Promise.all(staffIds.map(async (sid) => {
            const snap = await db.ref(`slotLocks/${bid}/${sid}/${sel.date}`).get();
            booked[sid] = Object.keys(snap.val() || {}).map(labelOf);
        }));
        return { avail: availability({ data: { ...data, booked }, serviceId: sel.serviceId, date: sel.date, staffId: staffFilter() }), booked };
    }
    function drawTime() {
        const days = dayOptions({ today, maxDate, count: 14, hasPlan });
        if (!sel.date) sel.date = firstOpenDay(days);
        const slotBox = el('div', { class: 'stack' });
        const pickDate = (date) => { if (date !== sel.date) { sel = applyChange(sel, 'date'); } sel.date = date; drawTime(); };
        const input = el('input', { type: 'date', value: sel.date ? isoOf(sel.date) : '', min: isoOf(today), max: isoOf(maxDate), 'aria-label': 'Başka bir gün seçin' });
        input.addEventListener('change', () => { if (input.value) pickDate(input.value.replace(/-/g, '')); });
        const strip = el('div', { class: 'daystrip', role: 'group', 'aria-label': 'Gün seçin' }, ...days.map((d) =>
            el('button', { type: 'button', class: 'daychip' + (d.date === sel.date ? ' selected' : ''), disabled: !d.open, 'aria-pressed': String(d.date === sel.date),
                'aria-label': `${dateLabel(d.date)} ${d.weekday}${d.open ? '' : ' (kapalı)'}`, onclick: () => pickDate(d.date) },
                el('span', { class: 'dn', text: d.today ? 'Bugün' : d.weekday }), el('span', { class: 'dd', text: d.day }))));
        mount(app, shell('Gün ve saat seçin', strip,
            el('div', { class: 'row between' }, el('span', { class: 'muted', text: sel.date ? dateLabel(sel.date) : 'Uygun gün bulunamadı' }),
                el('label', { class: 'muted small-input' }, 'Başka tarih ', input)),
            slotBox));
        const chip = strip.querySelector('.selected'); if (chip) chip.scrollIntoView({ inline: 'center', block: 'nearest' });
        if (sel.date) drawSlots(slotBox); else mount(slotBox, el('p', { class: 'muted', text: 'Önümüzdeki günlerde bu seçim için müsait saat yok. Başka bir çalışan veya hizmet deneyin.' }));
    }
    async function drawSlots(box) {
        mount(box, el('p', { class: 'muted', text: 'Müsait saatler yükleniyor…' }));
        const date = sel.date;
        let r;
        try {
            if (!(await db.ref('calendar/' + date + '/wd').get()).exists()) return mount(box, alertBox('error', 'Bu tarih için takvim henüz hazırlanmamış. Lütfen platform yöneticisine bildirin.'));
            r = await loadSlots();
        } catch (e) { console.error(e); return mount(box, alertBox('error', 'Müsait saatler yüklenemedi.')); }
        if (current !== 'time' || sel.date !== date) return;            // the customer moved on while we were loading
        const starts = [...new Set(Object.values(r.avail).flat())].sort();
        sel.avail = r.avail; sel.booked = r.booked;
        if (sel.start && !starts.includes(sel.start)) sel.start = null;
        mount(box, starts.length
            ? el('div', { class: 'slots' }, ...starts.map(t => el('button', { type: 'button', class: 'btn small ' + (sel.start === t ? '' : 'secondary'), text: t,
                'aria-pressed': String(sel.start === t), onclick: () => { sel.start = t; show('confirm'); } })))
            : el('p', { class: 'muted', text: 'Bu gün için müsait saat kalmadı. Başka bir gün seçin.' }));
    }

    // ---- confirm ----
    function pickStaff() {
        if (sel.staffId !== 'any') return sel.staffId;
        const candidates = Object.entries(sel.avail).filter(([, slots]) => slots.includes(sel.start)).map(([sid]) => sid);
        // spread the load: the staff member with the fewest booked cells that day
        return candidates.sort((a, b) => (sel.booked[a] || []).length - (sel.booked[b] || []).length)[0];
    }
    function drawConfirm() {
        if (!sel.start) return show('time');
        const svc = data.services[sel.serviceId], msg = el('div'), btn = el('button', { class: 'btn block', type: 'submit', text: 'Randevuyu onayla' });
        const who = sel.staffId === 'any' ? 'Fark etmez' : data.staff[sel.staffId].name;
        const row = (label, value, step) => el('div', { class: 'row between summary-row' }, el('div', {}, el('div', { class: 'muted', text: label }), el('strong', { text: value })),
            steps.includes(step) ? el('button', { type: 'button', class: 'link-back', text: 'Değiştir', onclick: () => show(step) }) : null);
        const phoneNote = el('div', { class: 'stack' });
        const nameInput = field('Ad soyad', 'name', { type: 'text', maxlength: 60, autocomplete: 'name', required: true, value: sel.name });
        const phoneInput = field('Telefon', 'phone', { type: 'tel', maxlength: 20, autocomplete: 'tel', required: true, value: sel.phone, placeholder: '05xx xxx xx xx' });
        const saved = (session.profile?.phone || '').trim();
        function drawPhoneNote() {
            const c = phoneChoice({ saved, entered: sel.phone });
            const parts = [];
            if (c.mode === 'same') parts.push(el('p', { class: 'hint', text: 'Hesabınızda kayıtlı numara kullanılıyor. Farklı bir numara yazarsanız yalnızca bu randevu için kullanılır; isterseniz yenisini kaydedebilirsiniz.' }));
            else {
                parts.push(el('p', { class: 'hint', text: c.mode === 'changed'
                    ? `Hesabınızda kayıtlı numara: ${c.saved}. Değiştirdiğiniz numara işletmeyle paylaşılır.`
                    : 'Telefon numaranız yalnızca bu randevu için işletmeyle paylaşılır.' }));
                if (c.canSave) parts.push(el('label', { class: 'check' },
                    el('input', { type: 'checkbox', checked: sel.savePhone, onchange: (e) => { sel.savePhone = e.target.checked; } }),
                    el('span', { text: c.mode === 'changed' ? 'Yeni numarayı hesabıma kaydet' : 'Numaramı hesabıma kaydet, sonraki randevularda otomatik dolsun' })));
            }
            if (c.mode !== 'none' || c.canSave) parts.push(el('p', { class: 'hint', text: 'Kayıtlı numarayı Hesabım sayfasından istediğiniz zaman değiştirebilir veya silebilirsiniz.' }));
            mount(phoneNote, parts);
        }
        phoneInput.querySelector('input').addEventListener('input', (e) => { sel.phone = e.target.value; drawPhoneNote(); });
        nameInput.querySelector('input').addEventListener('input', (e) => { sel.name = e.target.value; });
        drawPhoneNote();
        mount(app, shell('Randevuyu onaylayın',
            el('div', { class: 'card stack' }, row('Hizmet', `${svc.name} · ${svc.durationMin} dk · ${money(svc.price)}`, 'service'),
                row('Çalışan', who, 'staff'), row('Gün ve saat', `${dateLabel(sel.date)} · ${sel.start}`, 'time')),
            msg,
            el('form', { novalidate: true, class: 'card', onsubmit: async (e) => {
                e.preventDefault();
                const name = sel.name.trim(), phone = sel.phone.trim();
                if (!name || name.length > 60) return mount(msg, alertBox('error', 'Lütfen adınızı girin.'));
                { const bad = textIssue(name, 'Ad'); if (bad) return mount(msg, alertBox('error', bad)); }
                if (!/^[0-9+() -]{7,20}$/.test(phone)) return mount(msg, alertBox('error', 'Geçerli bir telefon numarası girin.'));
                btn.disabled = true; mount(msg);
                const sid = pickStaff();
                let done;
                try { done = await submit(sid, name, phone); }
                catch (err) {
                    btn.disabled = false;
                    if (!(err && err.code === 'HOLD_LIMIT')) console.error(err);
                    if (err && err.code === 'HOLD_LIMIT') return mount(msg, alertBox('error', 'Bu işletmede en fazla 3 aktif randevunuz olabilir. Yeni randevu için mevcut bir randevunuzu iptal edin veya tamamlanmasını bekleyin.'));
                    sel.start = null; show('time');
                    return toast('Seçtiğiniz saat az önce doldu. Lütfen güncel saatlerden birini seçin.');
                }
                showConfirmation(done, await savePhone(phone, saved));
            } }, nameInput, phoneInput, phoneNote, btn)));
    }

    // Saving the number is optional, best effort and separate from the booking: a failure here never affects the appointment.
    async function savePhone(phone, saved) {
        if (!sel.savePhone || !phoneChoice({ saved, entered: phone }).canSave) return false;
        try { await db.ref('users/' + session.user.uid).update({ phone }); session.profile = { ...(session.profile || {}), phone }; return true; }
        catch (e) { console.error(e); return false; }
    }

    function draw() { ({ service: drawService, staff: drawStaff, time: drawTime, confirm: drawConfirm })[current](); }

    // One atomic multi-path write: appointment + customer mirror + one lock per time cell.
    async function submit(sid, name, phone) {
        const svc = data.services[sel.serviceId], slot = data.settings.slotMinutes, member = data.staff[sid];
        const count = Math.ceil(svc.durationMin / slot), startMin = toMin(sel.start);
        const key = (m) => keyOf(String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0'));
        const cells = Array.from({ length: count }, (_, i) => key(startMin + i * slot));
        const uid = session.user.uid, aid = db.ref('appointments').push().key, code = newBookingCode(), createdAt = ts();
        // anti-spam: claim one of the customer's 3 active-booking holds for this business (atomic with the booking)
        const holdsSnap = (await db.ref(`customerHolds/${uid}/${bid}`).get()).val() || {};
        const mirrors = {};
        await Promise.all(Object.values(holdsSnap).map(async (hid) => { const m = (await db.ref(`customerAppointments/${uid}/${hid}`).get()).val(); if (m) mirrors[hid] = m; }));
        const holdKey = chooseHold(holdsSnap, mirrors);
        if (!holdKey) throw Object.assign(new Error('hold limit'), { code: 'HOLD_LIMIT' });
        const rec = {
            customerUid: uid, customerName: name, customerPhone: phone, serviceId: sel.serviceId, serviceName: svc.name, staffName: member.name,
            businessName: data.profile.name, price: svc.price, durationMin: svc.durationMin, date: sel.date, start: keyOf(sel.start),
            endKey: key(startMin + count * slot), cellCount: count, cells: Object.fromEntries(cells.map((c, i) => ['c' + i, c])), status: 'booked', code, createdAt, holdKey
        };
        const u = {
            [`appointments/${bid}/${sid}/${aid}`]: rec,
            [`customerAppointments/${uid}/${aid}`]: { bid, staffId: sid, businessName: rec.businessName, serviceName: rec.serviceName, staffName: rec.staffName,
                date: rec.date, start: rec.start, status: 'booked', holdKey, code, price: rec.price, durationMin: rec.durationMin, createdAt },
            [`customerHolds/${uid}/${bid}/${holdKey}`]: aid
        };
        for (const c of cells) u[`slotLocks/${bid}/${sid}/${sel.date}/${c}`] = aid;
        await db.ref().update(u);
        return { code, serviceName: svc.name, staffName: member.name, date: sel.date, start: sel.start, price: svc.price, durationMin: svc.durationMin };
    }

    function showConfirmation(a, phoneSaved) {
        mount(app, el('div', { class: 'narrow stack' },
            el('div', { class: 'alert ok', role: 'status', text: 'Randevunuz oluşturuldu.' }),
            el('h1', { text: 'Randevu onayı' }),
            el('div', { class: 'card stack' },
                el('div', { class: 'muted', text: 'Randevu kodu' }), el('div', { style: 'font-size:1.6rem;font-weight:700;letter-spacing:.08em', text: formatCode(a.code) }),
                el('hr', { style: 'border:0;border-top:1px solid var(--border);width:100%' }),
                el('div', {}, el('strong', { text: data.profile.name }), el('div', { class: 'muted', text: [data.profile.address, data.profile.city].filter(Boolean).join(', ') })),
                el('div', { text: `${a.serviceName} · ${a.staffName}` }),
                el('div', { text: `${dateLabel(a.date)} saat ${a.start} (${a.durationMin} dk)` }),
                el('div', { text: money(a.price) })),
            phoneSaved ? el('p', { class: 'hint', text: 'Telefon numaranız hesabınıza kaydedildi; Hesabım sayfasından değiştirebilir veya silebilirsiniz.' }) : null,
            el('p', { class: 'hint', text: 'Randevunuzu “Randevularım” sayfasından takip edebilirsiniz. Randevu kodunu işletmeye gösterin.' }),
            el('div', { class: 'row' }, el('a', { class: 'btn', href: '#/my', text: 'Randevularım' }), el('a', { class: 'btn secondary', href: '#/', text: 'Ana sayfa' }))));
    }

    const pre = takePreselectedService(slug);
    if (pre && bookable.some(([id]) => id === pre)) {          // came from a service card: that service is already chosen
        sel.serviceId = pre; current = 'service'; steps = stepsNow();
        return show(nextStep(steps, 'service') || steps[0]);
    }
    show(stepsNow()[0]);
}
