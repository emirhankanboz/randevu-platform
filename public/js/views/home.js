import { db } from '../firebase.js';
import { el, mount, field, CATEGORIES, alertBox } from '../ui.js';
import { icon, coverFor } from '../icons.js';

// Placeholder cover (no photos are stored): category colour + icon. Shared with the business page.
export function cover(category, cls = '') {
    const c = coverFor(category);
    return el('div', { class: 'cover ' + cls, style: `--h:${c.hue}`, 'aria-hidden': 'true' }, icon(c.icon, 34));
}

export async function homeView(app) {
    const list = el('div', { class: 'grid' });
    const q = field('Ara', 'q', { type: 'search', placeholder: 'İşletme adı ara…', autocomplete: 'off' });
    const qInput = q.querySelector('input');
    qInput.setAttribute('aria-label', 'İşletme adı');
    const city = field('Şehir', 'city', { tag: 'select', options: [['', 'Tüm şehirler']] });
    const cat = field('Kategori', 'cat', { tag: 'select', options: [['', 'Tüm kategoriler'], ...Object.entries(CATEGORIES)] });
    const perk = (ic, title, text) => el('div', { class: 'perk' }, icon(ic, 20, 'perk-ico'), el('div', {}, el('strong', { text: title }), el('span', { text })));
    mount(app,
        el('section', { class: 'hero' },
            el('div', { class: 'hero-copy' },
                el('h1', {}, 'Randevunuzu ', el('em', { text: 'kolayca' }), ' alın'),
                el('p', { text: 'İşletmeleri keşfedin, hizmet ve çalışan seçin, size uygun saati ayırın.' }),
                el('div', { class: 'search-box' }, icon('search', 20, 'search-ico'), qInput)),
            el('div', { class: 'perks' },
                perk('bolt', 'Hızlı randevu', 'Dakikalar içinde'),
                perk('users', 'Çalışanını seç', 'Sevdiğiniz ustayı seçin'),
                perk('shield', 'Güvenli', 'Bilgileriniz korunur'))),
        el('div', { class: 'section-head' }, el('h2', { text: 'İşletmeler' }), el('div', { class: 'filters' }, city, cat)), list);

    let items = [];
    try {
        const snap = await db.ref('directory').get(); // one-time read keeps us well within free-tier limits
        const val = snap.val() || {};
        items = Object.entries(val).map(([id, v]) => ({ id, ...v })).sort((a, b) => a.name.localeCompare(b.name, 'tr'));
    } catch (e) { mount(list, alertBox('error', 'İşletmeler yüklenemedi.')); return; }

    const citySel = city.querySelector('select');
    [...new Set(items.map(i => i.city))].sort((a, b) => a.localeCompare(b, 'tr'))
        .forEach(c => citySel.append(el('option', { value: c, text: c })));

    const draw = () => {
        const text = qInput.value.trim().toLocaleLowerCase('tr');
        const c = citySel.value, k = cat.querySelector('select').value;
        const shown = items.filter(i => (!text || i.name.toLocaleLowerCase('tr').includes(text)) && (!c || i.city === c) && (!k || i.category === k));
        mount(list, shown.length ? shown.map(i => el('a', { class: 'card biz-card', href: '#/b/' + encodeURIComponent(i.slug) },
            cover(i.category),
            el('div', { class: 'biz-body' },
                el('div', { class: 'biz-text' }, el('h3', { text: i.name }),
                    el('p', { class: 'muted biz-city' }, icon('pin', 14), i.city),
                    el('span', { class: 'badge brand', text: CATEGORIES[i.category] || i.category })),
                el('span', { class: 'go', 'aria-hidden': 'true' }, icon('arrow', 18)))))
            : el('p', { class: 'muted', text: items.length ? 'Aramanızla eşleşen işletme yok.' : 'Henüz listelenen işletme yok.' }));
    };
    app.querySelectorAll('.search-box input, .filters select').forEach(n => n.addEventListener('input', draw));
    draw();
}
