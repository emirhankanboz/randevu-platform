import test from 'node:test';
import assert from 'node:assert/strict';
import { navModel, landingPath } from '../../public/js/nav.js';

const user = { uid: 'u1', email: 'ayse@example.com' };
const mk = (over = {}) => ({ user, profile: { displayName: 'Ayşe Yılmaz' }, isAdmin: false, memberships: {}, ...over });
const texts = (l) => l.map((x) => x.text);

test('visitor: one call-to-action, no account menu, business sign-up only in the footer', () => {
    const m = navModel({ user: null, memberships: {} });
    assert.deepEqual(texts(m.primary), ['Giriş yap']);
    assert.equal(m.primary[0].cta, true);
    assert.equal(m.account, null);
    assert.deepEqual(texts(m.footer), ['İşletmenizi ekleyin']);
});

test('customer: Randevularım as the only primary link; account menu offers business sign-up', () => {
    const m = navModel(mk());
    assert.deepEqual(texts(m.primary), ['Randevularım']);
    assert.deepEqual(texts(m.account.menu), ['İşletmeleri keşfet', 'Hesabım', 'İşletmenizi ekleyin']);
    assert.equal(m.account.initial, 'A');
});

test('owner: Panelim; never offered "add your business" again', () => {
    const m = navModel(mk({ memberships: { b1: 'owner' } }));
    assert.deepEqual(texts(m.primary), ['Panelim']);
    assert.ok(!texts(m.account.menu).includes('İşletmenizi ekleyin'));
    assert.deepEqual(m.footer, []);
});

test('staff only: Takvimim opens the calendar directly (one workplace), no owner/customer links in the top bar', () => {
    const m = navModel(mk({ memberships: { b1: 'staff' } }));
    assert.deepEqual(texts(m.primary), ['Takvimim']);
    assert.equal(m.primary[0].href, '#/dashboard/b1/appointments');
    assert.equal(navModel(mk({ memberships: { b1: 'staff', b2: 'staff' } })).primary[0].href, '#/dashboard');
    assert.ok(texts(m.account.menu).includes('Randevularım'));
});

test('platform admin: Yönetim first; owner admin gets both', () => {
    assert.deepEqual(texts(navModel(mk({ isAdmin: true })).primary), ['Yönetim']);
    assert.deepEqual(texts(navModel(mk({ isAdmin: true, memberships: { b1: 'owner' } })).primary), ['Yönetim', 'Panelim']);
});

test('never more than two primary links; initial falls back to e-mail and is Turkish-cased', () => {
    for (const s of [{}, { isAdmin: true }, { memberships: { a: 'owner', b: 'staff' } }, { isAdmin: true, memberships: { a: 'owner', b: 'staff' } }]) {
        assert.ok(navModel(mk(s)).primary.length <= 2);
    }
    assert.equal(navModel(mk({ profile: null, user: { uid: 'u', email: 'ismail@x.com' } })).account.initial, 'İ');
});

test('every link target is a known hash route', () => {
    const known = /^#\/(login|platform|dashboard(\/[A-Za-z0-9_-]+\/appointments)?|my|account|business\/register|)$/;
    for (const s of [{ user: null }, mk(), mk({ isAdmin: true, memberships: { a: 'owner' } }), mk({ memberships: { a: 'staff' } })]) {
        const m = navModel(s);
        for (const l of [...m.primary, ...(m.account ? m.account.menu : []), ...m.footer]) assert.match(l.href, known);
    }
});

test('landing after sign-in: staff with one workplace go to the calendar, everyone else to the home page', () => {
    assert.equal(landingPath(mk({ memberships: { b1: 'staff' } })), '/dashboard/b1/appointments');
    assert.equal(landingPath(mk({ memberships: { b1: 'staff', b2: 'staff' } })), '/');
    assert.equal(landingPath(mk({ memberships: { b1: 'owner' } })), '/');
    assert.equal(landingPath(mk({ memberships: { b1: 'staff' }, isAdmin: true })), '/');
    assert.equal(landingPath(mk()), '/');
    assert.equal(landingPath(null), '/');
});
