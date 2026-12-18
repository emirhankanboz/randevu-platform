// Pure helpers for the booking wizard (no DOM, no Firebase) so they can be unit tested.
import { addDays, weekdayOf } from './availability.js';

// Ordered steps for this business. Steps with nothing to choose are skipped:
// one bookable service -> no service step; one eligible staff member -> no staff step.
export function wizardSteps({ serviceCount, staffCount }) {
    const steps = [];
    if (serviceCount !== 1) steps.push('service');
    if (staffCount > 1) steps.push('staff');
    steps.push('time', 'confirm');
    return steps;
}

export const progressLabel = (steps, id) => `Adım ${steps.indexOf(id) + 1}/${steps.length}`;
export const previousStep = (steps, id) => steps[steps.indexOf(id) - 1] || null;
export const nextStep = (steps, id) => steps[steps.indexOf(id) + 1] || null;

const DAY_NAMES = ['Pzt', 'Sal', 'Çar', 'Per', 'Cum', 'Cmt', 'Paz'];

// Day chips for the time step: today .. today+count-1, never beyond `maxDate`; `hasPlan(date)` marks open days.
export function dayOptions({ today, maxDate, count = 14, hasPlan = () => true }) {
    const out = [];
    for (let i = 0; i < count; i++) {
        const date = addDays(today, i);
        if (date > maxDate) break;
        out.push({ date, weekday: DAY_NAMES[weekdayOf(date)], day: String(+date.slice(6, 8)), open: !!hasPlan(date), today: i === 0 });
    }
    return out;
}

// First open day, used to preselect a date so the customer sees times immediately.
export const firstOpenDay = (days) => (days.find((d) => d.open) || {}).date || null;

// What to tell the customer about the phone number. `saved` is the profile phone, `entered` the field value.
//   none    nothing saved yet            -> offer to save it
//   same    field equals the saved one   -> just say it is used, nothing to save
//   changed field differs from saved     -> offer to replace the saved one
export function phoneChoice({ saved, entered }) {
    const s = (saved || '').trim(), e = (entered || '').trim();
    if (!s) return { mode: 'none', canSave: !!e };
    if (s === e) return { mode: 'same', canSave: false };
    return { mode: 'changed', canSave: !!e, saved: s };
}

// The booking form only keeps selections that are still valid when the customer navigates back and forth.
// Returns the selection after `changed` ('service' | 'staff' | 'date') was edited.
export function applyChange(sel, changed, { eligibleStaffIds = [] } = {}) {
    const next = { ...sel };
    if (changed === 'service') {
        if (next.staffId !== 'any' && !eligibleStaffIds.includes(next.staffId)) next.staffId = 'any';
        next.start = null;                       // times depend on the service length; the day survives
    } else if (changed === 'staff' || changed === 'date') {
        next.start = null;
    }
    return next;
}

// Hand-off from the public business page: tapping a service opens the wizard with that service chosen.
// Lives in memory only (one page visit), keyed by business slug; `take` consumes it.
let preselected = null;
export const preselectService = (slug, serviceId) => { preselected = { slug, serviceId }; };
export function takePreselectedService(slug) {
    const p = preselected; preselected = null;
    return p && p.slug === slug ? p.serviceId : null;
}
