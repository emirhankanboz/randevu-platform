// Pure helpers for the weekly working-hours editor. A week is { "0".."6": day } with 0 = Monday,
// where day = { closed: true } | { open: "HH:MM", close: "HH:MM", breaks?: { b0: { from, to } } } (same shape as the database).

export const DAYS = ['Pazartesi', 'Salı', 'Çarşamba', 'Perşembe', 'Cuma', 'Cumartesi', 'Pazar'];
export const SHORT = ['Pzt', 'Sal', 'Çar', 'Per', 'Cum', 'Cmt', 'Paz'];

export const defaultWeek = () => Object.fromEntries(DAYS.map((_, i) => [i, i === 6 ? { closed: true } : { open: '09:00', close: '18:00' }]));

// Returns a user-facing message or null.
export function validateDay(name, d) {
    if (!d || d.closed) return null;
    if (!d.open || !d.close || d.open >= d.close) return `${name}: kapanış, açılıştan sonra olmalı.`;
    const b = d.breaks && d.breaks.b0;
    if (b) {
        if (!b.from || !b.to || b.from >= b.to) return `${name}: mola saatleri geçersiz.`;
        if (b.from < d.open || b.to > d.close) return `${name}: mola çalışma saatleri içinde olmalı.`;
    }
    return null;
}

const clone = (d) => JSON.parse(JSON.stringify(d));

// Copy one day's hours onto every other OPEN day (closed days stay closed). Returns a new week.
export function applyToOpenDays(week, fromIndex) {
    const src = week[fromIndex];
    if (!src || src.closed) return clone(week);
    const out = {};
    for (const [i, d] of Object.entries(week)) out[i] = d.closed ? clone(d) : clone(src);
    return out;
}

const sameDay = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// Human summary, consecutive identical days grouped: ["Pzt–Cmt 09:00–18:00", "Paz kapalı"].
export function summarize(week) {
    const out = [];
    let i = 0;
    while (i < 7) {
        const d = week[i] || { closed: true };
        let j = i;
        while (j + 1 < 7 && sameDay(week[j + 1] || { closed: true }, d)) j++;
        const range = i === j ? SHORT[i] : `${SHORT[i]}–${SHORT[j]}`;
        const br = d.breaks && d.breaks.b0;
        out.push(d.closed ? `${range} kapalı` : `${range} ${d.open}–${d.close}${br ? ` (mola ${br.from}–${br.to})` : ''}`);
        i = j + 1;
    }
    return out;
}
