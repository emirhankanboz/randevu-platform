// Minimal hash router: routes like '/b/:slug' -> view(container, params).
import { session } from './session.js';
import { mount, el } from './ui.js';

const routes = [];
let cleanup = null;

export function route(pattern, view, guard) {
    const keys = [];
    const rx = new RegExp('^' + pattern.replace(/:[^/]+/g, (m) => { keys.push(m.slice(1)); return '([^/]+)'; }) + '/?$');
    routes.push({ rx, keys, view, guard });
}

export const go = (path) => { location.hash = '#' + path; };

export async function render() {
    const app = document.getElementById('app');
    const path = (location.hash.slice(1) || '/').split('?')[0];
    if (cleanup) { try { cleanup(); } catch (e) { console.error(e); } cleanup = null; }
    for (const r of routes) {
        const m = path.match(r.rx);
        if (!m) continue;
        const params = {};
        r.keys.forEach((k, i) => { params[k] = decodeURIComponent(m[i + 1]); });
        if (r.guard) {
            const redirect = r.guard(session);
            if (redirect) { if (redirect === '/login') sessionStorage.setItem('returnTo', path); go(redirect); return; }
        }
        window.scrollTo(0, 0);
        try { cleanup = (await r.view(app, params)) || null; }
        catch (e) { console.error(e); mount(app, el('div', { class: 'alert error', text: 'Sayfa yüklenirken bir hata oluştu.' })); }
        return;
    }
    mount(app, el('div', { class: 'narrow' }, el('h1', { text: 'Sayfa bulunamadı' }), el('a', { href: '#/', text: 'Ana sayfaya dön' })));
}

window.addEventListener('hashchange', render);
