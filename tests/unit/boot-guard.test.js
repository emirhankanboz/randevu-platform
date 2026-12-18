// A blank page after an update (stale cached modules, blocked CDN, emulators down) must never be silent.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const page = fs.readFileSync(new URL('../../public/index.html', import.meta.url), 'utf8');
const html = fs.readFileSync(new URL('../../public/boot-guard.js', import.meta.url), 'utf8');   // the guard lives in an external script (no inline script under the CSP)
const hosting = JSON.parse(fs.readFileSync(new URL('../../firebase.json', import.meta.url), 'utf8')).hosting;

test('the start-up guard (public/boot-guard.js) that heals stale caches once and otherwise explains the problem', () => {
    assert.match(html, /Start-up guard/);
    assert.match(html, /cache: 'reload'/);                       // refreshes stale modules
    assert.match(html, /bootRetry/);                              // ...but only once (no reload loop)
    assert.match(html, /Firebase kütüphaneleri yüklenemedi/);     // CDN blocked / offline
    assert.match(html, /npm run emulators/);                      // emulators not running
    assert.ok(page.indexOf('src="boot-guard.js"') !== -1 && page.indexOf('src="boot-guard.js"') < page.indexOf('js/main.js'), 'guard script must come before the app module');
});

test('hosting revalidates html/js/css so a deploy never serves a mix of old and new modules', () => {
    const rule = hosting.headers.find((h) => /js/.test(h.source) && h.headers.some((x) => x.key === 'Cache-Control' && x.value === 'no-cache'));
    assert.ok(rule, 'Cache-Control: no-cache rule for js/css/html');
    assert.ok(hosting.headers.some((h) => h.source === '**' && h.headers.some((x) => x.key === 'X-Frame-Options')), 'security headers kept');
});
