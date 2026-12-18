import { db, ts } from '../firebase.js';
import { session } from '../session.js';
import { el, mount, field, alertBox, toast } from '../ui.js';
import { go } from '../router.js';
import { hoursTab } from './hours.js';
import { appointmentsTab } from './appointments.js';
import { icon } from '../icons.js';
import { LIMITS, LIMIT_TEXT, nextFreeId } from '../limits.js';
import { textIssue } from '../text.js';

const TAB_ICON = { appointments: 'calendar', staff: 'users', services: 'scissors', settings: 'settings', hours: 'clock' };

// Owner management area for one business: /dashboard/:bid/staff and /dashboard/:bid/services.
// (Authorization is enforced by the database rules; the checks here only shape the UI.)
export async function manageView(app, { bid, tab }) {
    const role = session.memberships[bid];
    if (role !== 'owner' && role !== 'staff') return go('/dashboard');
    const tabsFor = (list) => el('nav', { class: 'tabs', 'aria-label': 'Bölümler' }, ...list.map(([t, label]) =>
        el('a', { href: `#/dashboard/${bid}/${t}`, class: tab === t ? 'active' : '' }, icon(TAB_ICON[t] || 'list', 18), label)));

    if (role === 'staff') {
        // Staff panel: only their own calendar and (when the owner granted it) their own hours / time off.
        // Everything else is refused by the database rules as well, not just hidden here.
        let member;
        try { member = (await db.ref(`businessMembers/${bid}/${session.user.uid}`).get()).val(); } catch (e) { member = null; }
        if (!member || member.role !== 'staff') return go('/dashboard');
        const tabs = [['appointments', 'Takvimim']];
        if (member.canEditHours) tabs.push(['hours', 'Çalışma saatlerim']);
        if (!tabs.some(([t]) => t === tab)) return go(`/dashboard/${bid}/appointments`);
        const [nameSnap, staffSnap] = await Promise.all([db.ref(`businesses/${bid}/profile/name`).get().catch(() => null), db.ref(`businesses/${bid}/staff/${member.staffId}`).get()]);
        const content = el('div', { class: 'stack' });
        const single = Object.keys(session.memberships).length === 1;       // one workplace: no "back to panel" detour
        mount(app, el('div', { class: 'stack' },
            single ? null : el('a', { class: 'muted', href: '#/dashboard', text: '← Panelim' }),
            el('div', {}, el('h1', { text: (staffSnap.val() || {}).name || 'Çalışan' }), el('p', { class: 'muted', text: nameSnap && nameSnap.val() ? nameSnap.val() : '' })),
            tabs.length > 1 ? tabsFor(tabs) : null, content));
        if (tab === 'hours') return hoursTab(content, bid, { selfSid: member.staffId });
        const calendar = el('div', { class: 'stack' });
        content.append(calendar);
        await appointmentsTab(calendar, bid, { selfSid: member.staffId });
        if (!member.canEditHours) content.append(el('p', { class: 'hint', text: 'Çalışma saatlerinizi ve izinlerinizi işletme sahibi yönetir.' }));
        return;
    }

    if (tab === 'hours') return go(`/dashboard/${bid}/settings`);   // old address of the working-hours tab
    if (!['appointments', 'staff', 'services', 'settings'].includes(tab)) return go(`/dashboard/${bid}/appointments`);
    const [profileSnap] = await Promise.all([db.ref(`businesses/${bid}/profile/name`).get()]);
    const content = el('div', { class: 'stack' });
    // SaaS-style panel: dark sidebar on desktop, a scrolling pill bar on phones (same links, same routes).
    mount(app, el('div', { class: 'panel' },
        el('aside', { class: 'panel-side' },
            el('div', { class: 'panel-biz' }, el('span', { class: 'panel-logo' }, icon('scissors', 20)),
                el('div', {}, el('strong', { text: profileSnap.val() || 'İşletme' }), el('small', { text: 'İşletme sahibi' }))),
            tabsFor([['appointments', 'Takvim'], ['staff', 'Ekip'], ['services', 'Hizmetler'], ['settings', 'Ayarlar']]),
            el('a', { class: 'panel-back', href: '#/dashboard' }, icon('home', 16), 'Panelim')),
        el('div', { class: 'panel-main stack' }, el('h1', { class: 'panel-title', text: { appointments: 'Takvim', staff: 'Ekip', services: 'Hizmetler', settings: 'Ayarlar' }[tab] }), content)));
    await ({ appointments: appointmentsTab, staff: staffTab, services: servicesTab, settings: hoursTab }[tab])(content, bid);
}

const num = (v) => Number(String(v).replace(',', '.'));
const money = (n) => new Intl.NumberFormat('tr-TR', { style: 'currency', currency: 'TRY', maximumFractionDigits: 2 }).format(n);
const fail = (e) => { console.error(e); toast(e && e.limit ? e.message : 'İşlem kaydedilemedi. Bilgileri kontrol edin.'); };

// New staff / service records take the next free id from a small fixed set (that is how the database rules enforce the per-business
// limit, see js/limits.js). If two devices pick the same id the rules refuse the overwrite (createdAt must not change): pick again.
async function addRecord(parentPath, kind, rec) {
    for (let attempt = 0; attempt < 3; attempt++) {
        const id = nextFreeId(kind, Object.keys((await db.ref(parentPath).get()).val() || {}));
        if (!id) { const e = new Error(LIMIT_TEXT[kind]()); e.limit = true; throw e; }
        try { await db.ref(`${parentPath}/${id}`).set(rec); return id; } catch (err) { if (attempt === 2) throw err; }
    }
}

async function loadCatalog(bid) {
    const [s, v] = await Promise.all([db.ref(`businesses/${bid}/staff`).get(), db.ref(`businesses/${bid}/services`).get()]);
    return { staff: s.val() || {}, services: v.val() || {} };
}

// "+ Add" form: open when the list is empty, otherwise folded under the list so the list is what you see first.
function foldedAdd(title, form) {
    return el('details', { class: 'card fold' }, el('summary', {}, el('span', { class: 'fold-title', text: title })), el('div', { class: 'fold-body' }, form));
}

// ---------------- staff ----------------
async function staffTab(root, bid) {
    const { staff } = await loadCatalog(bid);
    // pairing data is private: only the owner can read it (rules)
    const [acc, inv, mem] = await Promise.all(['staffAccounts', 'staffInvites', 'businessMembers'].map(async (p) => (await db.ref(`${p}/${bid}`).get()).val() || {}));
    const pairing = { acc, inv, mem };
    const reload = () => staffTab(root, bid);
    const msg = el('div');

    const addForm = el('form', { class: 'card', novalidate: true, onsubmit: async (e) => {
        e.preventDefault();
        const f = e.target, name = f.elements.name.value.trim(), title = f.elements.title.value.trim();
        if (!name) return mount(msg, alertBox('error', 'Çalışan adı gerekli.'));
        { const bad = textIssue(name, 'Çalışan adı') || textIssue(title, 'Unvan'); if (bad) return mount(msg, alertBox('error', bad)); }
        const rec = { name, active: true, createdAt: ts() };
        if (title) rec.title = title;
        try { await addRecord(`businesses/${bid}/staff`, 'staff', rec); toast('Çalışan eklendi'); reload(); } catch (err) { fail(err); }
    } }, el('h2', { text: 'Çalışan ekle' }), msg,
        field('Ad soyad', 'name', { type: 'text', maxlength: 60, required: true }),
        field('Unvan (isteğe bağlı)', 'title', { type: 'text', maxlength: 60, placeholder: 'Örn: Usta berber' }),
        el('button', { class: 'btn', type: 'submit', text: 'Ekle' }));

    const rows = Object.entries(staff).sort((a, b) => (a[1].createdAt || 0) - (b[1].createdAt || 0)).map(([id, s]) => staffRow(bid, id, s, reload, pairing));
    mount(root,
        rows.length ? [el('h2', { text: `Çalışanlar (${rows.length}/${LIMITS.staff})` }), ...rows, rows.length >= LIMITS.staff ? el('p', { class: 'hint', text: LIMIT_TEXT.staff() }) : foldedAdd('+ Çalışan ekle', addForm)] : [addForm, el('p', { class: 'muted', text: 'Henüz çalışan yok. Randevu alınabilmesi için en az bir çalışan ekleyin.' })],
        el('p', { class: 'hint', text: 'Çalışanlar silinmez, gizlenir; böylece geçmiş randevu kayıtları korunur. Gizli çalışandan randevu alınamaz.' }));
}

function staffRow(bid, id, s, reload, pairing) {
    const box = el('div', { class: 'card' });
    const view = () => mount(box, el('div', { class: 'row between' },
        el('div', {}, el('strong', { text: s.name }), s.title ? el('div', { class: 'muted', text: s.title }) : null),
        el('span', { class: 'badge ' + (s.active ? 'ok' : ''), text: s.active ? 'Görünür' : 'Gizli' })),
        el('div', { class: 'row', style: 'margin-top:.75rem' },
            el('button', { class: 'btn secondary small', type: 'button', text: 'Düzenle', onclick: edit }),
            el('button', { class: 'btn secondary small', type: 'button', text: s.active ? 'Gizle' : 'Göster', onclick: async () => {
                try { await db.ref(`businesses/${bid}/staff/${id}/active`).set(!s.active); reload(); } catch (e) { fail(e); }
            } })),
        pairBox(bid, id, s, reload, pairing));
    const edit = () => mount(box, el('form', { novalidate: true, onsubmit: async (e) => {
        e.preventDefault();
        const name = e.target.elements.name.value.trim(), title = e.target.elements.title.value.trim();
        if (!name) return toast('Çalışan adı gerekli');
        { const bad = textIssue(name, 'Çalışan adı') || textIssue(title, 'Unvan'); if (bad) return toast(bad); }
        try { await db.ref(`businesses/${bid}/staff/${id}`).update({ name, title: title || null }); reload(); } catch (err) { fail(err); }
    } },
        field('Ad soyad', 'name', { type: 'text', maxlength: 60, required: true, value: s.name }),
        field('Unvan', 'title', { type: 'text', maxlength: 60, value: s.title || '' }),
        el('div', { class: 'row' }, el('button', { class: 'btn small', type: 'submit', text: 'Kaydet' }),
            el('button', { class: 'btn secondary small', type: 'button', text: 'Vazgeç', onclick: view }))));
    view();
    return box;
}

// ---------------- services ----------------
async function servicesTab(root, bid) {
    const { staff, services } = await loadCatalog(bid);
    const reload = () => servicesTab(root, bid);
    const staffEntries = Object.entries(staff).sort((a, b) => (a[1].createdAt || 0) - (b[1].createdAt || 0));

    // one form used for both create and edit
    function serviceForm(id, svc, onDone) {
        const msg = el('div');
        const assigned = svc.staffIds || {};
        const checks = staffEntries.map(([sid, s]) => el('label', { class: 'row', style: 'font-weight:400;gap:.5rem' },
            el('input', { type: 'checkbox', name: 'staff', value: sid, checked: assigned[sid] ? true : null, style: 'width:auto' }),
            s.name + (s.active ? '' : ' (gizli)')));
        const descField = field('Açıklama (isteğe bağlı)', 'description', { tag: 'textarea', maxlength: 300 });
        descField.querySelector('textarea').value = svc.description || '';
        return el('form', { class: 'card', novalidate: true, onsubmit: async (e) => {
            e.preventDefault();
            const f = e.target;
            const name = f.elements.name.value.trim(), description = f.elements.description.value.trim();
            const price = num(f.elements.price.value), durationMin = num(f.elements.durationMin.value);
            if (!name) return mount(msg, alertBox('error', 'Hizmet adı gerekli.'));
            { const bad = textIssue(name, 'Hizmet adı') || textIssue(description, 'Açıklama', { multiline: true }); if (bad) return mount(msg, alertBox('error', bad)); }
            if (!(price >= 0 && price <= 100000)) return mount(msg, alertBox('error', 'Fiyat 0 ile 100.000 arasında olmalı.'));
            if (!(Number.isInteger(durationMin) && durationMin >= 5 && durationMin <= 480 && durationMin % 5 === 0)) return mount(msg, alertBox('error', 'Süre 5 ile 480 dakika arasında ve 5\'in katı olmalı.'));
            const staffIds = {};
            f.querySelectorAll('input[name=staff]:checked').forEach(c => { staffIds[c.value] = true; });
            const data = { name, description: description || null, price, durationMin, staffIds: Object.keys(staffIds).length ? staffIds : null, updatedAt: ts() };
            try {
                if (id) await db.ref(`businesses/${bid}/services/${id}`).update(data);
                else await addRecord(`businesses/${bid}/services`, 'services', { ...data, active: true, createdAt: ts() });
                toast(id ? 'Hizmet güncellendi' : 'Hizmet eklendi'); onDone();
            } catch (err) { fail(err); }
        } },
            el('h2', { text: id ? 'Hizmeti düzenle' : 'Hizmet ekle' }), msg,
            field('Hizmet adı', 'name', { type: 'text', maxlength: 80, required: true, value: svc.name || '' }),
            descField,
            el('div', { class: 'row' },
                el('div', { class: 'field', style: 'flex:1;min-width:120px' }, field('Fiyat (₺)', 'price', { type: 'number', inputmode: 'decimal', min: 0, max: 100000, step: '0.01', required: true, value: svc.price ?? '' })),
                el('div', { class: 'field', style: 'flex:1;min-width:120px' }, field('Süre (dk)', 'durationMin', { type: 'number', inputmode: 'numeric', min: 5, max: 480, step: 5, required: true, value: svc.durationMin ?? 30 }))),
            el('div', { class: 'field' }, el('label', { text: 'Hizmeti verecek çalışanlar' }),
                checks.length ? el('div', { class: 'stack', style: 'margin-top:.4rem' }, ...checks) : el('p', { class: 'hint', text: 'Önce Çalışanlar sekmesinden çalışan ekleyin.' })),
            el('div', { class: 'row' }, el('button', { class: 'btn', type: 'submit', text: 'Kaydet' }),
                id ? el('button', { class: 'btn secondary', type: 'button', text: 'Vazgeç', onclick: onDone }) : null));
    }
    const list = el('div', { class: 'stack' });
    const entries = Object.entries(services).sort((a, b) => (a[1].createdAt || 0) - (b[1].createdAt || 0));
    const addSlot = el('div');
    mount(addSlot, serviceForm(null, {}, reload));
    if (!entries.length) { mount(root, addSlot, el('h2', { text: 'Hizmetler (0)' }), list); return mount(list, el('p', { class: 'muted', text: 'Henüz hizmet yok. Randevu alınabilmesi için en az bir hizmet ekleyin.' })); }
    mount(root, el('h2', { text: `Hizmetler (${entries.length}/${LIMITS.services})` }), list, entries.length >= LIMITS.services ? el('p', { class: 'hint', text: LIMIT_TEXT.services() }) : foldedAdd('+ Hizmet ekle', addSlot));
    mount(list, entries.map(([id, v]) => {
        const box = el('div');
        const show = () => mount(box, el('div', { class: 'card' },
            el('div', { class: 'row between' }, el('strong', { text: v.name }), el('span', { class: 'badge ' + (v.active ? 'ok' : ''), text: v.active ? 'Görünür' : 'Gizli' })),
            el('p', { class: 'muted', text: `${money(v.price)} · ${v.durationMin} dk` }),
            v.description ? el('p', { text: v.description }) : null,
            el('p', { class: 'hint', text: 'Çalışanlar: ' + (Object.keys(v.staffIds || {}).map(k => staff[k]?.name).filter(Boolean).join(', ') || 'atanmamış') }),
            el('div', { class: 'row' },
                el('button', { class: 'btn secondary small', type: 'button', text: 'Düzenle', onclick: () => mount(box, serviceForm(id, v, reload)) }),
                el('button', { class: 'btn secondary small', type: 'button', text: v.active ? 'Gizle' : 'Göster', onclick: async () => {
                    try { await db.ref(`businesses/${bid}/services/${id}/active`).set(!v.active); reload(); } catch (e) { fail(e); } } }),
                el('button', { class: 'btn danger small', type: 'button', text: 'Sil', onclick: async () => {
                    if (!confirm(`"${v.name}" hizmeti silinecek. Emin misiniz?`)) return;
                    try { await db.ref(`businesses/${bid}/services/${id}`).remove(); reload(); } catch (e) { fail(e); } } }))));
        show();
        return box;
    }));
}

// ---------------- staff account pairing (invitation by e-mail) ----------------
// The owner invites an e-mail address for an existing staff record. Whoever signs in with that VERIFIED address can open
// the invitation link and pair their account with the record (the rules check e-mail, expiry and that the record is unpaired).
const INVITE_DAYS = 7;
function pairBox(bid, sid, s, reload, { acc, inv, mem }) {
    const uid = acc[sid], invite = inv[sid];
    const link = `${location.origin}${location.pathname}#/join/${bid}/${sid}`;
    if (uid) {
        const grant = mem[uid] && mem[uid].canEditHours === true;
        return el('div', { class: 'pair-box' },
            el('div', { class: 'row' }, el('span', { class: 'badge ok', text: 'Hesap bağlı' }), el('span', { class: 'hint', text: 'Çalışan kendi hesabıyla giriş yapıp yalnızca kendi randevularını görür.' })),
            el('label', { class: 'row', style: 'font-weight:400;gap:.5rem' },
                el('input', { type: 'checkbox', style: 'width:auto', checked: grant ? true : null, onchange: async (e) => {
                    try { await db.ref(`businessMembers/${bid}/${uid}/canEditHours`).set(e.target.checked ? true : null); toast(e.target.checked ? 'Yetki verildi' : 'Yetki kaldırıldı'); } catch (err) { e.target.checked = !e.target.checked; fail(err); }
                } }), 'Kendi çalışma saatlerini ve izinlerini düzenleyebilir'),
            el('div', { class: 'row' }, el('button', { class: 'btn danger small', type: 'button', text: 'Hesabı ayır', onclick: async () => {
                if (!confirm('Çalışanın hesabı ayrılsın mı? Çalışan paneline erişimi hemen sona erer; randevu kayıtları korunur.')) return;
                try { await db.ref().update({ [`staffAccounts/${bid}/${sid}`]: null, [`businessMembers/${bid}/${uid}`]: null, [`userBusinesses/${uid}/${bid}`]: null }); toast('Hesap ayrıldı'); reload(); } catch (e) { fail(e); }
            } })));
    }
    if (invite && invite.expiresAt > Date.now()) {
        return el('div', { class: 'pair-box' },
            el('div', { class: 'row' }, el('span', { class: 'badge warn', text: 'Davet gönderildi' }), el('span', { class: 'hint', text: `${invite.email} · ${new Date(invite.expiresAt).toLocaleDateString('tr-TR')} tarihine kadar geçerli` })),
            el('input', { type: 'text', readonly: true, value: link, 'aria-label': 'Davet bağlantısı', onfocus: (e) => e.target.select() }),
            el('p', { class: 'hint', text: 'Bağlantıyı çalışana kendiniz iletin (e-posta gönderilmez). Çalışan, davet edilen e-posta adresiyle kayıt olup e-postasını doğrulamalıdır.' }),
            el('div', { class: 'row' },
                el('button', { class: 'btn secondary small', type: 'button', text: 'Bağlantıyı kopyala', onclick: async () => { try { await navigator.clipboard.writeText(link); toast('Kopyalandı'); } catch (e) { toast('Bağlantıyı elle kopyalayın'); } } }),
                el('button', { class: 'btn secondary small', type: 'button', text: 'Daveti iptal et', onclick: async () => { try { await db.ref(`staffInvites/${bid}/${sid}`).remove(); reload(); } catch (e) { fail(e); } } })));
    }
    const msg = el('div');
    return el('form', { class: 'pair-box', novalidate: true, onsubmit: async (e) => {
        e.preventDefault();
        const email = e.target.elements.email.value.trim().toLowerCase();
        if (!/^[^@ ]+@[^@ ]+\.[^@ ]+$/.test(email)) return mount(msg, alertBox('error', 'Geçerli bir e-posta adresi girin.'));
        try { await db.ref(`staffInvites/${bid}/${sid}`).set({ email, createdAt: ts(), expiresAt: Date.now() + INVITE_DAYS * 86400000 }); toast('Davet oluşturuldu'); reload(); } catch (err) { fail(err); }
    } }, el('strong', { text: 'Hesap bağla' }), msg,
        el('p', { class: 'hint', text: invite ? 'Önceki davetin süresi doldu; yeni davet oluşturabilirsiniz.' : 'Çalışanın kendi hesabıyla giriş yapabilmesi için e-posta adresiyle davet edin.' }),
        el('div', { class: 'row' }, el('input', { type: 'email', name: 'email', placeholder: 'calisan@ornek.com', maxlength: 254, 'aria-label': 'Çalışanın e-postası', style: 'flex:1;min-width:12rem' }),
            el('button', { class: 'btn small', type: 'submit', text: 'Davet et' })));
}
