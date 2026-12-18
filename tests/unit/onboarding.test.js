import test from 'node:test';
import assert from 'node:assert/strict';
import { checklist, hasOpenDay, bookableServices } from '../../public/js/onboarding.js';

const S = { v1: { name: 'Sac', active: true, staffIds: { s1: true } } };
const T = { s1: { name: 'Ali', active: true } };
const H = { 0: { open: '09:00', close: '18:00' }, 6: { closed: true } };
const ids = (c) => c.steps.map((s) => s.id);
const doneIds = (c) => c.steps.filter((s) => s.done).map((s) => s.id);

test('the steps come in the order service -> staff -> hours -> share', () => {
    assert.deepEqual(ids(checklist({ bid: 'b' })), ['service', 'staff', 'hours', 'share']);
});

test('a brand-new business has nothing done; the first step is the current one; sharing waits for approval', () => {
    const c = checklist({ bid: 'b', status: 'pending' });
    assert.equal(c.done, 0); assert.equal(c.visible, true);
    assert.equal(c.steps.find((s) => s.current).id, 'service');
    assert.equal(c.steps[3].blocked, true);
    assert.match(c.steps[3].hint, /onaylanınca/);
});

test('steps are ticked from existing data, so existing businesses start with the right state', () => {
    assert.deepEqual(doneIds(checklist({ bid: 'b', services: S })), ['service']);
    assert.deepEqual(doneIds(checklist({ bid: 'b', services: S, staff: T })), ['service', 'staff']);
    assert.deepEqual(doneIds(checklist({ bid: 'b', services: S, staff: T, hours: H })), ['service', 'staff', 'hours']);
});

test('adding a staff member is not enough: the service must be assigned, and the hint says so', () => {
    const c = checklist({ bid: 'b', services: { v1: { name: 'Sac', active: true } }, staff: T });
    assert.deepEqual(doneIds(c), ['service']);
    const st = c.steps.find((s) => s.id === 'staff');
    assert.match(st.hint, /hizmetinizi düzenleyip/i);
    assert.match(st.href, /\/services$/);
    assert.equal(c.steps.find((s) => s.current).id, 'staff');
});

test('inactive staff or services do not count', () => {
    assert.equal(bookableServices(S, { s1: { active: false } }).length, 0);
    assert.equal(bookableServices({ v1: { ...S.v1, active: false } }, T).length, 0);
    assert.equal(bookableServices({ v1: S.v1 }, { s1: {} }).length, 1);       // missing flag = active
});

test('hours count only when at least one day is open', () => {
    assert.equal(hasOpenDay(undefined), false);
    assert.equal(hasOpenDay({ 0: { closed: true }, 1: { closed: true } }), false);
    assert.equal(hasOpenDay(H), true);
});

test('the checklist disappears once every step is done (and not before)', () => {
    const almost = checklist({ bid: 'b', services: S, staff: T, hours: H, status: 'approved', shared: false });
    assert.equal(almost.visible, true);
    assert.equal(almost.steps.find((s) => s.current).id, 'share');
    const all = checklist({ bid: 'b', services: S, staff: T, hours: H, status: 'approved', shared: true });
    assert.equal(all.complete, true); assert.equal(all.visible, false); assert.equal(all.done, 4);
});

test('links stay inside the business dashboard', () => {
    for (const s of checklist({ bid: 'biz1' }).steps) assert.match(s.href, /^#\/dashboard\/biz1(\/(services|staff|settings))?$/);
});
