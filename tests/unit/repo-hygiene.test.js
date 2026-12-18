// Guards the "safe to publish" promise: no real Firebase identifiers or secrets in files meant for GitHub.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const IGNORED_DIRS = new Set(['node_modules', '.git', '.firebase']);
const LOCAL_ONLY = new Set(['public/firebase-config.js', '.firebaserc']);   // listed in .gitignore

function walk(dir, out = []) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (IGNORED_DIRS.has(e.name)) continue;
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p, out); else out.push(p);
    }
    return out;
}
const rel = (p) => path.relative(ROOT, p).split(path.sep).join('/');
const shareable = walk(ROOT).filter((p) => !LOCAL_ONLY.has(rel(p)) && !/\.log$/.test(p) && !/\.zip$/.test(p));

test('local-only config files are git-ignored', () => {
    const ignore = fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8');
    for (const f of LOCAL_ONLY) assert.ok(ignore.split(/\r?\n/).includes(f), `${f} must be in .gitignore`);
    for (const pat of ['node_modules/', '.env', '*.log', 'serviceAccount*.json']) assert.ok(ignore.includes(pat), pat);
});

test('shareable files contain no API keys, private keys or real project ids', () => {
    const real = [];
    for (const f of LOCAL_ONLY) {
        const p = path.join(ROOT, f);
        if (!fs.existsSync(p)) continue;
        const txt = fs.readFileSync(p, 'utf8');
        for (const m of txt.match(/AIza[0-9A-Za-z_-]{20,}|[a-z0-9-]+-[a-f0-9]{5}(?=["'.])/g) || []) real.push(m);
        const id = txt.match(/projectId:\s*"([^"]+)"/) || txt.match(/"default":\s*"([^"]+)"/);
        if (id && !/YOUR_|your-/.test(id[1])) real.push(id[1]);
    }
    const leaks = [];
    for (const p of shareable) {
        const txt = fs.readFileSync(p, 'utf8');
        if (/AIza[0-9A-Za-z_-]{20,}/.test(txt)) leaks.push(rel(p) + ': API key');
        if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(txt)) leaks.push(rel(p) + ': private key');
        for (const r of real) if (r.length > 6 && txt.includes(r)) leaks.push(`${rel(p)}: real id ${r.slice(0, 4)}…`);
    }
    assert.deepEqual(leaks, []);
});

test('example configs only hold placeholders', () => {
    const cfg = fs.readFileSync(path.join(ROOT, 'public/firebase-config.example.js'), 'utf8');
    assert.match(cfg, /YOUR_API_KEY/);
    assert.match(cfg, /YOUR_PROJECT_ID/);
    const rc = JSON.parse(fs.readFileSync(path.join(ROOT, '.firebaserc.example'), 'utf8'));
    assert.match(rc.projects.default, /your-/);
});

test('no paid-plan dependencies: no Cloud Functions, no runtime npm packages', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    assert.equal(pkg.dependencies, undefined);
    assert.deepEqual(Object.keys(pkg.devDependencies).sort(), ['@firebase/rules-unit-testing', 'firebase']);
    const fb = JSON.parse(fs.readFileSync(path.join(ROOT, 'firebase.json'), 'utf8'));
    assert.equal(fb.functions, undefined);
    assert.equal(fs.existsSync(path.join(ROOT, 'functions')), false);
    assert.equal(fb.hosting.public, 'public');
});

test('every page script is loaded from the pinned Firebase CDN or the project itself', () => {
    const html = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
    for (const src of html.match(/<script[^>]+src="([^"]+)"/g).map((s) => s.match(/src="([^"]+)"/)[1])) {
        assert.ok(/^https:\/\/www\.gstatic\.com\/firebasejs\/9\.23\.0\//.test(src) || !/^https?:/.test(src), src);
    }
});

test('hosting sends basic security headers and ships a custom 404', () => {
    const fb = JSON.parse(fs.readFileSync(path.join(ROOT, 'firebase.json'), 'utf8'));
    const keys = fb.hosting.headers.flatMap((h) => h.headers.map((x) => x.key));
    for (const k of ['X-Content-Type-Options', 'X-Frame-Options', 'Referrer-Policy']) assert.ok(keys.includes(k), k);
    assert.ok(fs.existsSync(path.join(ROOT, 'public/404.html')));
});

test('tests are bound to the emulator project "demo-randevu" everywhere (no project-id mix-ups)', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    assert.match(pkg.scripts.test, /--project demo-randevu/);
    assert.match(pkg.scripts.emulators, /--project demo-randevu/);
    assert.match(fs.readFileSync(path.join(ROOT, 'tests/rules/helpers.js'), 'utf8'), /projectId: 'demo-randevu'/);
    assert.match(fs.readFileSync(path.join(ROOT, 'public/js/firebase.js'), 'utf8'), /projectId: 'demo-randevu'/);
    const rc = fs.readFileSync(path.join(ROOT, '.firebaserc.example'), 'utf8');
    assert.doesNotMatch(rc, /demo-randevu/);                       // the example must hold a placeholder, not the emulator id
});
