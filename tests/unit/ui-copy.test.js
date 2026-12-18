// Guards for user-facing wording: one name per action, no jargon, no raw technical errors on screen.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../public/js');
const files = [...fs.readdirSync(path.join(root, 'views')).map((f) => path.join(root, 'views', f)), path.join(root, 'nav.js'), path.join(root, 'ui.js')]
    .filter((f) => f.endsWith('.js'));
const src = Object.fromEntries(files.map((f) => [path.relative(root, f).split(path.sep).join('/'), fs.readFileSync(f, 'utf8')]));
const everywhere = (re) => Object.entries(src).filter(([, s]) => re.test(s)).map(([f]) => f);

test('visibility wording: "Gizle/Göster", never "Pasifleştir/Aktifleştir/Pasif"', () => {
    assert.deepEqual(everywhere(/Pasifleştir|Aktifleştir|'Pasif'|\(pasif\)/), []);
});

test('appointment status names are the same on every screen', () => {
    for (const f of ['views/appointments.js', 'views/myAppointments.js']) {
        assert.match(src[f], /Onaylandı/); assert.match(src[f], /İptal edildi/); assert.match(src[f], /Tamamlandı/);
    }
});

test('one word per action: no old variants of the renamed buttons', () => {
    assert.deepEqual(everywhere(/Hesap bağlantısını kaldır|Davet bekliyor|Hesap oluştur/), []);
});

test('no browser pop-ups for cancelling appointments; no alert() anywhere', () => {
    assert.deepEqual(everywhere(/\balert\(/), []);
    assert.doesNotMatch(src['views/myAppointments.js'], /confirm\(/);
    assert.doesNotMatch(src['views/appointments.js'], /confirm\(/);
});

test('raw error text (codes, messages) is never put on screen from catch blocks of data calls', () => {
    // validation messages thrown by our own editors (hours.js) are allowed; Firebase errors must go through the generic messages
    assert.deepEqual(everywhere(/alertBox\('error', (e|err)\.code\)|toast\((e|err)\.code\)|text: (e|err)\.code/), []);
    assert.deepEqual(everywhere(/PERMISSION_DENIED/), []);
});

test('danger (red) styling is only used for removing things', () => {
    const red = [];
    for (const [f, s] of Object.entries(src)) for (const m of s.matchAll(/class: '(?:[^']*\s)?(?:btn danger|btn-text-danger)[^']*'[^)]*?text: '([^']+)'/g)) red.push(m[1]);
    const allowed = /^(Sil|Kaldır|İptal et|Randevuyu iptal et|Hesabı ayır|Reddet|Evet, iptal et|Hesabımı ve kişisel verilerimi sil…?)$/;
    assert.deepEqual(red.filter((t) => !allowed.test(t)), []);
});
