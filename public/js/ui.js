// Tiny DOM helpers. Data is never interpreted as HTML (XSS-safe by construction).
export function el(tag, props = {}, ...children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
        if (v === undefined || v === null || v === false) continue;
        if (k === 'class') node.className = v;
        else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
        else if (k === 'text') node.textContent = v;
        else if (k === 'style') node.style.cssText = v;      // CSSOM, not an inline style attribute: works under `style-src 'self'`
        else node.setAttribute(k, v === true ? '' : v);
    }
    for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) node.append(c);
    return node;
}

export function mount(container, ...nodes) { container.replaceChildren(...nodes.flat().filter(Boolean)); }

export function toast(message) {
    const t = el('div', { class: 'toast', role: 'status', text: message });
    document.body.append(t);
    setTimeout(() => t.remove(), 3200);
}

export function alertBox(kind, message) { return el('div', { class: 'alert ' + (kind || ''), role: kind === 'error' ? 'alert' : 'status', text: message }); }

// Form field with label (id derived from name)
export function field(label, name, attrs = {}, hint) {
    const id = 'f-' + name;
    const input = attrs.tag === 'textarea' ? el('textarea', { id, name, ...attrs, tag: undefined })
        : attrs.tag === 'select' ? el('select', { id, name, ...attrs, tag: undefined }, (attrs.options || []).map(([v, t]) => el('option', { value: v, text: t })))
        : el('input', { id, name, ...attrs });
    return el('div', { class: 'field' }, el('label', { for: id, text: label }), input, hint ? el('div', { class: 'hint', text: hint }) : null);
}

export const CATEGORIES = {
    'berber': 'Berber', 'kuafor': 'Kuaför', 'guzellik-merkezi': 'Güzellik Merkezi',
    'tirnak': 'Tırnak', 'masaj': 'Masaj', 'diger': 'Diğer'
};

// Turkish-aware slug: "Çağlar Berber" -> "caglar-berber"
export function slugify(text) {
    const map = { 'ç': 'c', 'ğ': 'g', 'ı': 'i', 'ö': 'o', 'ş': 's', 'ü': 'u', 'â': 'a', 'î': 'i', 'û': 'u' };
    return text.toLowerCase().replace(/[çğıöşüâîû]/g, ch => map[ch])
        .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
}

export function authErrorMessage(err) {
    const code = err && err.code || '';
    const m = {
        'auth/invalid-email': 'Geçersiz e-posta adresi.',
        'auth/email-already-in-use': 'Bu e-posta ile zaten bir hesap var.',
        'auth/weak-password': 'Şifre en az 6 karakter olmalı.',
        'auth/invalid-credential': 'E-posta veya şifre hatalı.',
        'auth/wrong-password': 'E-posta veya şifre hatalı.',
        'auth/user-not-found': 'E-posta veya şifre hatalı.',
        'auth/too-many-requests': 'Çok fazla deneme. Lütfen biraz sonra tekrar deneyin.',
        'auth/network-request-failed': 'Ağ hatası. Bağlantınızı kontrol edin.'
    };
    return m[code] || 'Bir hata oluştu. Lütfen tekrar deneyin.';
}
