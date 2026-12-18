import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { initAppCheck } from '../../public/js/appcheck.js';
import { createThrottle } from '../../public/js/throttle.js';
import { chooseHold } from '../../public/js/holds.js';

describe('App Check bootstrap', () => {
    const fake = () => { const calls = []; const f = () => ({ activate: (p, auto) => calls.push([p, auto]) }); f.ReCaptchaEnterpriseProvider = class { constructor(k) { this.key = k; } }; return { f, calls }; };
    test('stays off without a site key', () => {
        const { f, calls } = fake();
        assert.deepEqual(initAppCheck({ firebase: { appCheck: f }, config: {}, local: false }), { enabled: false, reason: 'no-site-key' });
        assert.equal(calls.length, 0);
    });
    test('never activates against the local emulators, even with a key', () => {
        const { f, calls } = fake();
        assert.equal(initAppCheck({ firebase: { appCheck: f }, config: { appCheckSiteKey: 'k' }, local: true }).enabled, false);
        assert.equal(calls.length, 0);
    });
    test('activates the reCAPTCHA Enterprise provider with auto refresh when configured', () => {
        const { f, calls } = fake();
        assert.deepEqual(initAppCheck({ firebase: { appCheck: f }, config: { appCheckSiteKey: 'site-key' }, local: false }), { enabled: true });
        assert.equal(calls[0][0].key, 'site-key'); assert.equal(calls[0][1], true);
    });
    test('a blocked / missing SDK does not break the app', () => {
        assert.equal(initAppCheck({ firebase: {}, config: { appCheckSiteKey: 'k' }, local: false }).reason, 'sdk-missing');
    });
});

describe('client-side throttle', () => {
    test('locks after max failures, unlocks after the lock time, success resets', () => {
        let t = 0; const th = createThrottle({ max: 3, windowMs: 1000, lockMs: 5000, now: () => t });
        th.fail(); th.fail(); assert.equal(th.check().allowed, true);
        th.fail(); const c = th.check(); assert.equal(c.allowed, false); assert.equal(c.retryInSec, 5);
        t = 4000; assert.equal(th.check().allowed, false);
        t = 5001; assert.equal(th.check().allowed, true);
        th.fail(); th.success(); th.fail(); th.fail(); assert.equal(th.check().allowed, true);
    });
    test('old failures expire out of the window', () => {
        let t = 0; const th = createThrottle({ max: 3, windowMs: 1000, lockMs: 5000, now: () => t });
        th.fail(); th.fail(); t = 2000; th.fail(); assert.equal(th.check().allowed, true);
    });
});

describe('active-booking hold selection', () => {
    const future = '20990101', past = '20000101';
    test('uses a free key first', () => {
        assert.equal(chooseHold({}, {}), 's0');
        assert.equal(chooseHold({ s0: 'a' }, { a: { status: 'booked', date: future, start: '1000' } }), 's1');
    });
    test('refuses when all three holders are active', () => {
        const m = (id) => ({ status: 'booked', date: future, start: '1000' });
        assert.equal(chooseHold({ s0: 'a', s1: 'b', s2: 'c' }, { a: m(), b: m(), c: m() }), null);
    });
    test('takes over a hold whose appointment is cancelled, completed or already started', () => {
        const act = { status: 'booked', date: future, start: '1000' };
        assert.equal(chooseHold({ s0: 'a', s1: 'b', s2: 'c' }, { a: act, b: { ...act, status: 'cancelled' }, c: act }), 's1');
        assert.equal(chooseHold({ s0: 'a', s1: 'b', s2: 'c' }, { a: act, b: act, c: { ...act, date: past } }), 's2');
    });
});
