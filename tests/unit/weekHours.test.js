import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultWeek, validateDay, applyToOpenDays, summarize, DAYS } from '../../public/js/weekHours.js';

test('default week: Monday-Saturday 09:00-18:00, Sunday closed', () => {
    const w = defaultWeek();
    assert.equal(Object.keys(w).length, 7);
    assert.deepEqual(w[0], { open: '09:00', close: '18:00' });
    assert.deepEqual(w[6], { closed: true });
});

test('validation messages name the day', () => {
    assert.equal(validateDay('Salı', { closed: true }), null);
    assert.equal(validateDay('Salı', { open: '09:00', close: '18:00' }), null);
    assert.match(validateDay('Salı', { open: '18:00', close: '09:00' }), /^Salı: kapanış/);
    assert.match(validateDay('Salı', { open: '', close: '18:00' }), /^Salı: kapanış/);
    assert.match(validateDay('Cuma', { open: '09:00', close: '18:00', breaks: { b0: { from: '13:00', to: '12:00' } } }), /mola saatleri geçersiz/);
    assert.match(validateDay('Cuma', { open: '09:00', close: '18:00', breaks: { b0: { from: '08:00', to: '10:00' } } }), /içinde olmalı/);
    assert.equal(validateDay('Cuma', { open: '09:00', close: '18:00', breaks: { b0: { from: '12:00', to: '13:00' } } }), null);
});

test('"apply to all" copies hours and breaks to open days only and never mutates the input', () => {
    const w = { ...defaultWeek(), 0: { open: '10:00', close: '19:00', breaks: { b0: { from: '13:00', to: '14:00' } } }, 3: { closed: true } };
    const before = JSON.stringify(w);
    const out = applyToOpenDays(w, 0);
    assert.equal(JSON.stringify(w), before);
    assert.deepEqual(out[1], w[0]);
    assert.deepEqual(out[5], w[0]);
    assert.deepEqual(out[3], { closed: true });
    assert.deepEqual(out[6], { closed: true });
    out[1].breaks.b0.from = '99:00';                              // deep copy
    assert.equal(out[2].breaks.b0.from, '13:00');
    assert.deepEqual(applyToOpenDays(w, 3), w);                   // a closed source changes nothing
});

test('summary groups consecutive identical days', () => {
    assert.deepEqual(summarize(defaultWeek()), ['Pzt–Cmt 09:00–18:00', 'Paz kapalı']);
    const w = { ...defaultWeek(), 2: { open: '10:00', close: '16:00', breaks: { b0: { from: '12:00', to: '13:00' } } } };
    assert.deepEqual(summarize(w), ['Pzt–Sal 09:00–18:00', 'Çar 10:00–16:00 (mola 12:00–13:00)', 'Per–Cmt 09:00–18:00', 'Paz kapalı']);
    assert.deepEqual(summarize({}), ['Pzt–Paz kapalı']);
    assert.equal(DAYS.length, 7);
});
