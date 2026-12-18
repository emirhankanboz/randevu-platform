// Browser-hardening headers (firebase.json) and the page code they rely on.
// The CSP itself was also verified in a real browser against the local emulators (see docs/SECURITY.md section 8).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = new URL('../../', import.meta.url);
const read = (p) => fs.readFileSync(new URL(p, root), 'utf8');
const hosting = JSON.parse(read('firebase.json')).hosting;
const header = (key) => hosting.headers.find((h) => h.source === '**').headers.find((x) => x.key === key)?.value;
const csp = Object.fromEntries((header('Content-Security-Policy') || '').split(';').map((d) => d.trim()).filter(Boolean).map((d) => { const [k, ...v] = d.split(/\s+/); return [k, v]; }));

test('CSP is present and denies by default', () => {
    assert.deepEqual(csp['default-src'], ["'none'"]);
    for (const [d, v] of [['object-src', ["'none'"]], ['base-uri', ["'none'"]], ['frame-ancestors', ["'none'"]], ['form-action', ["'self'"]]]) assert.deepEqual(csp[d], v, d);
    assert.ok('upgrade-insecure-requests' in csp);
});

test('no unsafe-inline / unsafe-eval / blanket sources anywhere in the CSP', () => {
    const all = Object.values(csp).flat();
    for (const bad of ["'unsafe-inline'", "'unsafe-eval'", "'unsafe-hashes'", '*', 'https:', 'http:', 'data:*', 'blob:']) assert.ok(!all.includes(bad), bad);
    assert.deepEqual(csp['img-src'].sort(), ["'self'", 'data:']);        // data: only for the inline favicon, never for scripts
    assert.ok(!(csp['script-src'] || []).includes('data:'));
});

test('scripts may only come from the app itself and two Google hosts (Firebase SDK, Auth helper)', () => {
    assert.deepEqual([...csp['script-src']].sort(), ["'self'", 'https://apis.google.com', 'https://www.gstatic.com']);
    assert.deepEqual(csp['style-src'], ["'self'"]);
});

test('connect-src lists only own origin, Realtime Database and Auth endpoints', () => {
    for (const src of csp['connect-src']) assert.match(src, /^('self'|(https|wss):\/\/(\*\.firebaseio\.com|\*\.firebasedatabase\.app|identitytoolkit\.googleapis\.com|securetoken\.googleapis\.com|www\.googleapis\.com))$/, src);
    assert.ok(!csp['connect-src'].some((s) => /127\.0\.0\.1|localhost/.test(s)), 'no local hosts in the production policy');
});

test('the other browser-hardening headers are set', () => {
    assert.equal(header('X-Content-Type-Options'), 'nosniff');
    assert.equal(header('X-Frame-Options'), 'DENY');
    assert.match(header('Referrer-Policy'), /strict-origin/);
    assert.match(header('Permissions-Policy'), /camera=\(\)/);
    assert.equal(header('Cross-Origin-Opener-Policy'), 'same-origin');
    assert.equal(header('Cross-Origin-Resource-Policy'), 'same-origin');
    assert.match(header('Strict-Transport-Security'), /max-age=\d{7,}/);
});

test('the pages contain nothing the CSP would block: no inline scripts, handlers or style attributes', () => {
    for (const f of ['public/index.html', 'public/404.html']) {
        const html = read(f);
        assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>/i.test(html), f + ': inline <script>');
        assert.ok(!/\son[a-z]+\s*=/i.test(html), f + ': inline event handler');
        assert.ok(!/\sstyle\s*=/i.test(html), f + ': style attribute');
        assert.ok(!/<style[\s>]/i.test(html), f + ': <style> element');
    }
    const icons = read('public/js/icons.js');
    assert.ok(!/\sstyle\s*=|\son[a-z]+\s*=/i.test(icons), 'icon markup must stay attribute-clean');
});

test('app code never builds inline style attributes or evaluates strings', () => {
    const walk = (dir) => fs.readdirSync(new URL(dir, root), { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(dir + e.name + '/') : [dir + e.name]);
    for (const f of walk('public/js/').filter((p) => p.endsWith('.js'))) {
        const src = read(f);
        assert.ok(!/setAttribute\(\s*['"]style['"]/.test(src), f + ': setAttribute(style)');
        assert.ok(!/\beval\s*\(|new Function\s*\(|document\.write\s*\(/.test(src), f + ': string evaluation');
        assert.ok(!/\.(innerHTML|outerHTML)\s*=|insertAdjacentHTML/.test(src) || f.endsWith('icons.js'), f + ': HTML injection sink');
    }
    assert.match(read('public/js/ui.js'), /style'\)?\s*node\.style\.cssText|k === 'style'\) node\.style\.cssText/);
});

test('every external host used by index.html is allowed by the CSP and pinned to one Firebase SDK version', () => {
    const html = read('public/index.html');
    const urls = [...html.matchAll(/<script[^>]+src="(https:[^"]+)"/g)].map((m) => m[1]);
    assert.ok(urls.length >= 3);
    for (const u of urls) { assert.equal(new URL(u).origin, 'https://www.gstatic.com'); assert.match(u, /\/firebasejs\/\d+\.\d+\.\d+\//); }
    assert.equal(new Set(urls.map((u) => u.match(/firebasejs\/([\d.]+)\//)[1])).size, 1, 'one SDK version');
});
