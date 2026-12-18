import test from 'node:test';
import assert from 'node:assert/strict';
import { splitAppointments, dayLabel, todaySummary } from '../../public/js/myAppts.js';
import { preselectService, takePreselectedService } from '../../public/js/wizard.js';

const A = (id, date, start, status = 'booked', extra = {}) => ({ id, date, start, status, ...extra });
const label = (k) => k.slice(0, 2) + ':' + k.slice(2);

test('upcoming = still booked and not in the past, soonest first; everything else is history, newest first', () => {
    const items = [A('a', '20261230', '1000'), A('b', '20261222', '1400'), A('c', '20261222', '0900'), A('d', '20261218', '1100', 'booked'),
        A('e', '20261217', '1000', 'booked'), A('f', '20261225', '1000', 'cancelled'), A('g', '20261220', '1000', 'completed')];
    const { upcoming, past } = splitAppointments(items, '20261218');
    assert.deepEqual(upcoming.map((x) => x.id), ['d', 'c', 'b', 'a']);
    assert.deepEqual(past.map((x) => x.id), ['f', 'g', 'e']);
    assert.equal(upcoming.length + past.length, items.length);                      // nothing lost, nothing twice
});

test('a cancelled future appointment never shows up as upcoming', () => {
    const { upcoming, past } = splitAppointments([A('x', '20270101', '1000', 'cancelled')], '20261218');
    assert.equal(upcoming.length, 0); assert.equal(past.length, 1);
});

test('day label is short and adds the year only for another year', () => {
    assert.equal(dayLabel('20261222', '20261218'), 'Sal, 22 Ara');
    assert.equal(dayLabel('20270105', '20261218'), 'Sal, 5 Oca 2027');
    assert.equal(dayLabel('20261222'), 'Sal, 22 Ara');
});

test('staff today summary: count and next appointment', () => {
    const rows = [A('1', '20261218', '0900', 'booked', { customerName: 'Zeynep Kaya' }), A('2', '20261218', '1400', 'booked', { customerName: 'Burak Demir' }),
        A('3', '20261218', '1100', 'cancelled', { customerName: 'Iptal Kisi' }), A('4', '20261218', '1000', 'completed', { customerName: 'Bitti' })];
    assert.equal(todaySummary(rows, 8 * 60, label).text, 'Bugün 2 randevu · Sıradaki: 09:00 Zeynep');
    assert.equal(todaySummary(rows, 12 * 60, label).text, 'Bugün 2 randevu · Sıradaki: 14:00 Burak');
    assert.equal(todaySummary(rows, 15 * 60, label).text, 'Bugün 2 randevu · Günün randevuları tamamlandı');
    assert.deepEqual(todaySummary([], 600, label), { count: 0, text: 'Bugün randevu yok.' });
    assert.equal(todaySummary([rows[2]], 600, label).count, 0);                   // only cancelled -> nothing to do
});

test('service pre-selection is consumed once and only for the same business', () => {
    preselectService('salon-a', 'v1');
    assert.equal(takePreselectedService('salon-b'), null);                          // wrong business (and consumed)
    assert.equal(takePreselectedService('salon-a'), null);
    preselectService('salon-a', 'v2');
    assert.equal(takePreselectedService('salon-a'), 'v2');
    assert.equal(takePreselectedService('salon-a'), null);                          // already used
});
