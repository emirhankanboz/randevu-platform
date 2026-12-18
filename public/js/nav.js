// Role-based navigation model (pure: no DOM, easy to unit test).
// At most two primary links + one account menu, so the top bar stays on a single line on phones.
// Roles come from the session: `memberships` maps businessId -> 'owner' | 'staff'.
export function navModel(s) {
    const roles = Object.values((s && s.memberships) || {});
    const isOwner = roles.includes('owner');
    const isStaff = roles.includes('staff');
    const isAdmin = !!(s && s.isAdmin);

    if (!s || !s.user) {
        return { primary: [{ href: '#/login', text: 'Giriş yap', cta: true }], account: null, footer: [{ href: '#/business/register', text: 'İşletmenizi ekleyin' }] };
    }

    const primary = [];
    if (isAdmin) primary.push({ href: '#/platform', text: 'Yönetim' });
    if (isOwner) primary.push({ href: '#/dashboard', text: 'Panelim' });
    else if (isStaff) {
        const ids = Object.keys(s.memberships);
        primary.push({ href: ids.length === 1 ? `#/dashboard/${ids[0]}/appointments` : '#/dashboard', text: 'Takvimim' });   // one workplace: straight to the calendar
    }
    if (!isOwner && !isStaff && !isAdmin) primary.push({ href: '#/my', text: 'Randevularım' });

    const menu = [];
    if (isOwner || isStaff || isAdmin) menu.push({ href: '#/my', text: 'Randevularım' });
    menu.push({ href: '#/', text: 'İşletmeleri keşfet' });
    menu.push({ href: '#/account', text: 'Hesabım' });
    if (!isOwner && !isStaff) menu.push({ href: '#/business/register', text: 'İşletmenizi ekleyin' });

    const name = (s.profile && s.profile.displayName) || (s.user && s.user.email) || '?';
    return {
        primary,
        account: { initial: String(name).trim().charAt(0).toLocaleUpperCase('tr-TR') || '?', label: String(name), menu },
        footer: (isOwner || isStaff) ? [] : [{ href: '#/business/register', text: 'İşletmenizi ekleyin' }]
    };
}

// Where to land right after signing in (when no page was requested before): staff with a single workplace go
// straight to their calendar, everybody else to the home page.
export function landingPath(s) {
    const roles = Object.entries((s && s.memberships) || {});
    if (roles.length === 1 && roles[0][1] === 'staff' && !(s && s.isAdmin)) return `/dashboard/${roles[0][0]}/appointments`;
    return '/';
}
