import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const pkg = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
const lock = JSON.parse(fs.readFileSync(new URL('../../package-lock.json', import.meta.url), 'utf8'));
const ver = (n) => lock.packages['node_modules/' + n]?.version;
const atLeast = (v, min) => { const a = v.split('.').map(Number), b = min.split('.').map(Number); for (let i = 0; i < 3; i++) { if (a[i] !== b[i]) return a[i] > b[i]; } return true; };

test('the shipped site has no runtime npm dependencies (everything in "dependencies" would be a supply-chain surface)', () => {
    assert.equal(pkg.dependencies, undefined);
});

test('vulnerable transitive dev dependencies stay pinned to patched releases of the same major version (npm overrides)', () => {
    assert.ok(pkg.overrides?.undici && pkg.overrides?.['@grpc/grpc-js']);
    assert.ok(atLeast(ver('undici'), '6.23.0') && ver('undici').startsWith('6.'), 'undici ' + ver('undici'));
    assert.ok(atLeast(ver('@grpc/grpc-js'), '1.14.0') && ver('@grpc/grpc-js').startsWith('1.'), '@grpc/grpc-js ' + ver('@grpc/grpc-js'));
    for (const name of Object.keys(lock.packages)) if (name.endsWith('/undici')) assert.ok(atLeast(lock.packages[name].version, '6.23.0'), name);
});

test('the lock file lists the two direct dev dependencies at the declared major versions', () => {
    assert.ok(ver('firebase').startsWith('10.'));
    assert.ok(ver('@firebase/rules-unit-testing').startsWith('3.'));
});
