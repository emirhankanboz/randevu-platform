import { auth } from './firebase.js';
import { session, onSession } from './session.js';
import { route, render, go } from './router.js';
import { el, mount } from './ui.js';
import { homeView } from './views/home.js';
import { loginView, registerView, verifyView, accountView, forgotView } from './views/auth.js';
import { businessRegisterView } from './views/businessRegister.js';
import { dashboardView } from './views/dashboard.js';
import { manageView } from './views/manage.js';
import { platformView } from './views/platform.js';
import { bookView } from './views/book.js';
import { myAppointmentsView } from './views/myAppointments.js';
import { businessPageView } from './views/businessPage.js';
import { joinView } from './views/join.js';
import { navModel } from './nav.js';

const needLogin = (s) => (s.user ? null : '/login');
const needAdmin = (s) => (!s.user ? '/login' : s.isAdmin ? null : '/');

route('/', homeView);
route('/login', loginView);
route('/register', registerView);
route('/forgot', forgotView);
route('/verify', verifyView, needLogin);
route('/account', accountView, needLogin);
route('/b/:slug', businessPageView);
route('/book/:slug', bookView, needLogin);
route('/my', myAppointmentsView, needLogin);
route('/business/register', businessRegisterView, needLogin);
route('/dashboard', dashboardView, needLogin);
route('/join/:bid/:sid', joinView, needLogin);
route('/dashboard/:bid/:tab', manageView, needLogin);
route('/platform', platformView, needAdmin);

function renderNav() {
    const model = navModel(session);
    const nav = document.getElementById('nav');
    const items = model.primary.map((l) => el('a', { href: l.href, class: l.cta ? 'btn small' : null, text: l.text }));
    if (model.account) {
        const close = () => { menu.hidden = true; trigger.setAttribute('aria-expanded', 'false'); };
        const trigger = el('button', {
            type: 'button', class: 'avatar', 'aria-haspopup': 'true', 'aria-expanded': 'false', 'aria-label': 'Hesap menüsü: ' + model.account.label,
            text: model.account.initial,
            onclick: (e) => { e.stopPropagation(); const open = menu.hidden; menu.hidden = !open; trigger.setAttribute('aria-expanded', String(open)); }
        });
        const menu = el('div', { class: 'menu', role: 'menu', hidden: true, onclick: close },
            el('div', { class: 'menu-who', text: model.account.label }),
            model.account.menu.map((l) => el('a', { href: l.href, role: 'menuitem', text: l.text })),
            el('button', { type: 'button', role: 'menuitem', text: 'Çıkış yap', onclick: async () => { await auth.signOut(); go('/'); } }));
        menuCleanup(close);
        items.push(el('div', { class: 'account' }, trigger, menu));
    }
    mount(nav, items);
    const footer = document.getElementById('site-footer');
    mount(footer, model.footer.map((l) => el('a', { href: l.href, text: l.text })));
    footer.hidden = !model.footer.length;
}

// Close the account menu on outside click, Escape and navigation (one set of listeners, replaced on every render).
let removeMenuListeners = () => {};
function menuCleanup(close) {
    removeMenuListeners();
    const onDoc = () => close();
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    document.addEventListener('click', onDoc); document.addEventListener('keydown', onKey); window.addEventListener('hashchange', onDoc);
    removeMenuListeners = () => { document.removeEventListener('click', onDoc); document.removeEventListener('keydown', onKey); window.removeEventListener('hashchange', onDoc); };
}

let first = true;
onSession(() => { renderNav(); if (first) { first = false; render(); } });
renderNav();
