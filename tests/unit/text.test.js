import test from 'node:test';
import assert from 'node:assert/strict';
import { textIssue } from '../../public/js/text.js';

test('ordinary names, punctuation and Turkish letters pass', () => {
    for (const v of ['Çağlar Berber', "O'Brien & Sons", 'Saç + Sakal (VIP)', 'Ali-Veli 2', 'Dr. Ayşe — Kuaför', '100% Güven, 24/7', 'Şişli: Merkez', '']) assert.equal(textIssue(v, 'Ad'), null, v);
});

test('markup, links and control characters are refused with a Turkish message naming the field', () => {
    for (const v of ['<b>x</b>', 'a>b', '<img src=x onerror=alert(1)>']) assert.match(textIssue(v, 'İşletme adı'), /^İşletme adı “<” veya “>”/);
    for (const v of ['http://evil.tld', 'https://evil.tld/x', 'ftp://a', 'javascript://x']) assert.match(textIssue(v, 'Ad'), /bağlantı/);
    for (const v of ['new\nline', 'tab\there', 'cr\r', 'bell\u0007', 'nul\u0000', 'del\u007f']) assert.match(textIssue(v, 'Ad'), /geçersiz karakter/);
});

test('multi-line text may contain line breaks and tabs but nothing else dangerous', () => {
    assert.equal(textIssue('line one\nline two\r\n\tindented', 'Açıklama', { multiline: true }), null);
    assert.match(textIssue('a\u0007b', 'Açıklama', { multiline: true }), /geçersiz/);
    assert.match(textIssue('<script>', 'Açıklama', { multiline: true }), /“<”/);
    assert.match(textIssue('see http://x.y', 'Açıklama', { multiline: true }), /bağlantı/);
});

test('null / undefined are treated as empty', () => {
    assert.equal(textIssue(null, 'Ad'), null);
    assert.equal(textIssue(undefined, 'Ad'), null);
});
