import test from 'node:test';
import assert from 'node:assert/strict';
import { wizardSteps, progressLabel, previousStep, nextStep, dayOptions, firstOpenDay, phoneChoice, applyChange } from '../../public/js/wizard.js';

test('steps skip choices that have nothing to choose', () => {
    assert.deepEqual(wizardSteps({ serviceCount: 3, staffCount: 2 }), ['service', 'staff', 'time', 'confirm']);
    assert.deepEqual(wizardSteps({ serviceCount: 1, staffCount: 2 }), ['staff', 'time', 'confirm']);
    assert.deepEqual(wizardSteps({ serviceCount: 3, staffCount: 1 }), ['service', 'time', 'confirm']);
    assert.deepEqual(wizardSteps({ serviceCount: 1, staffCount: 1 }), ['time', 'confirm']);
});

test('progress, back and forward follow the step list', () => {
    const s = wizardSteps({ serviceCount: 2, staffCount: 2 });
    assert.equal(progressLabel(s, 'staff'), 'Adım 2/4');
    assert.equal(previousStep(s, 'service'), null);
    assert.equal(previousStep(s, 'time'), 'staff');
    assert.equal(nextStep(s, 'confirm'), null);
    assert.equal(nextStep(s, 'service'), 'staff');
});

test('day options start today, respect the horizon and mark closed days', () => {
    const closedSunday = (d) => d !== '20261227';              // 2026-12-27 is a Sunday
    const days = dayOptions({ today: '20261224', maxDate: '20261228', count: 14, hasPlan: closedSunday });
    assert.deepEqual(days.map((d) => d.date), ['20261224', '20261225', '20261226', '20261227', '20261228']);
    assert.equal(days[0].today, true);
    assert.equal(days[0].weekday, 'Per');
    assert.equal(days[3].weekday, 'Paz');
    assert.equal(days[3].open, false);
    assert.equal(firstOpenDay(days), '20261224');
    assert.equal(firstOpenDay(days.map((d) => ({ ...d, open: false }))), null);
    assert.equal(firstOpenDay(dayOptions({ today: '20261227', maxDate: '20270110', hasPlan: closedSunday })), '20261228');
});

test('phone choice tells the customer what will happen to the number', () => {
    assert.deepEqual(phoneChoice({ saved: '', entered: '0532 111 22 33' }), { mode: 'none', canSave: true });
    assert.deepEqual(phoneChoice({ saved: undefined, entered: '' }), { mode: 'none', canSave: false });
    assert.deepEqual(phoneChoice({ saved: '0532 111 22 33', entered: ' 0532 111 22 33 ' }), { mode: 'same', canSave: false });
    assert.deepEqual(phoneChoice({ saved: '0532 111 22 33', entered: '0555 000 00 00' }), { mode: 'changed', canSave: true, saved: '0532 111 22 33' });
});

test('going back never loses valid choices', () => {
    const sel = { serviceId: 'v1', staffId: 's2', date: '20261228', start: '11:00' };
    // choosing another service keeps the day, drops the time (length changed) and keeps the staff member if still eligible
    assert.deepEqual(applyChange(sel, 'service', { eligibleStaffIds: ['s1', 's2'] }), { ...sel, start: null });
    // ... but falls back to "any" when that person does not offer the new service
    assert.equal(applyChange(sel, 'service', { eligibleStaffIds: ['s1'] }).staffId, 'any');
    assert.equal(applyChange(sel, 'staff').date, '20261228');
    assert.equal(applyChange(sel, 'date').start, null);
    assert.equal(sel.start, '11:00');                           // input untouched
});
