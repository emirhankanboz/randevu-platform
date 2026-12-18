import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { LIMITS, allowedIds, idRegexSource, nextFreeId, LIMIT_TEXT } from '../../public/js/limits.js';

const rules = JSON.parse(fs.readFileSync(new URL('../../database.rules.json', import.meta.url), 'utf8')).rules;

test('limits are defined in one place and are sane', () => {
    assert.deepEqual({ ...LIMITS }, { staff: 30, services: 50 });
    assert.ok(Object.isFrozen(LIMITS));
    assert.equal(allowedIds('staff').length, LIMITS.staff);
    assert.equal(allowedIds('services').length, LIMITS.services);
    assert.equal(allowedIds('staff')[0], 's1');
    assert.equal(allowedIds('services').at(-1), 'v50');
});

test('the id regular expression matches exactly the allowed ids', () => {
    const re = new RegExp(idRegexSource('staff'));
    for (const id of allowedIds('staff')) assert.ok(re.test(id), id);
    for (const bad of ['s0', 's31', 's01', 's100', 'S1', 'v1', '-NabcdefghijklmnopQR', 's1 ', 's1/x', '', 'ss1']) assert.ok(!re.test(bad), bad);
    const rv = new RegExp(idRegexSource('services'));
    assert.ok(rv.test('v50') && !rv.test('v51') && !rv.test('s1'));
});

test('a different limit changes the allowed set (easy to tune)', () => {
    const small = { staff: 3, services: 2 };
    assert.deepEqual(allowedIds('staff', small), ['s1', 's2', 's3']);
    assert.ok(!new RegExp(idRegexSource('staff', small)).test('s4'));
});

test('nextFreeId hands out the first gap and refuses when full (older ids count too)', () => {
    assert.equal(nextFreeId('staff', []), 's1');
    assert.equal(nextFreeId('staff', ['s1', 's2', 's4']), 's3');
    assert.equal(nextFreeId('staff', ['-OldPushId1', 's1']), 's2');
    const full = allowedIds('staff');
    assert.equal(nextFreeId('staff', full), null);
    assert.equal(nextFreeId('staff', [...full.slice(0, 5), ...Array.from({ length: 25 }, (_, i) => '-old' + i)]), null);   // 30 records in total
    assert.equal(nextFreeId('services', allowedIds('services').slice(1)), 'v1');
});

test('limit messages name the numbers', () => {
    assert.match(LIMIT_TEXT.staff(), /30 çalışan/);
    assert.match(LIMIT_TEXT.services(), /50 hizmet/);
});

test('the generated database rules were built from these limits (run `node rules/build.js` after changing them)', () => {
    const biz = rules.businesses.$bid;
    assert.ok(biz.staff.$staffId['.write'].includes(`$staffId.matches(/${idRegexSource('staff')}/)`));
    assert.ok(biz.services.$svcId['.write'].includes(`$svcId.matches(/${idRegexSource('services')}/)`));
});

test('the owner screens use the shared limit instead of their own numbers', () => {
    const src = fs.readFileSync(new URL('../../public/js/views/manage.js', import.meta.url), 'utf8');
    assert.match(src, /from '\.\.\/limits\.js'/);
    assert.doesNotMatch(src, /\.push\(rec\)|services`\)\.push\(/);     // no more free-form push() ids for staff / services
    assert.match(src, /LIMITS\.staff/);
    assert.match(src, /LIMITS\.services/);
});
