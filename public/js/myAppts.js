// Pure helpers for the customer's "Randevularım" list and the staff "today" summary (no DOM, no Firebase).
import { weekdayOf } from './availability.js';

const SHORT_DAYS = ['Pzt', 'Sal', 'Çar', 'Per', 'Cum', 'Cmt', 'Paz'];
const SHORT_MONTHS = ['Oca', 'Şub', 'Mar', 'Nis', 'May', 'Haz', 'Tem', 'Ağu', 'Eyl', 'Eki', 'Kas', 'Ara'];

// "Sal, 22 Ara" (year added only when it is not the current one).
export function dayLabel(date, today) {
    const base = `${SHORT_DAYS[weekdayOf(date)]}, ${+date.slice(6, 8)} ${SHORT_MONTHS[+date.slice(4, 6) - 1]}`;
    return today && date.slice(0, 4) !== today.slice(0, 4) ? `${base} ${date.slice(0, 4)}` : base;
}

// Upcoming = still booked and not before today (soonest first); everything else is history (newest first).
export function splitAppointments(items, today) {
    const key = (a) => a.date + a.start;
    const upcoming = items.filter((a) => a.status === 'booked' && a.date >= today).sort((a, b) => key(a).localeCompare(key(b)));
    const past = items.filter((a) => !upcoming.includes(a)).sort((a, b) => key(b).localeCompare(key(a)));
    return { upcoming, past };
}

// Staff "today" line: how many active appointments and which one is next. `nowMin` = minutes since midnight.
export function todaySummary(rows, nowMin, labelOf) {
    const active = rows.filter((a) => a.status === 'booked').sort((a, b) => a.start.localeCompare(b.start));
    if (!active.length) return { count: 0, text: 'Bugün randevu yok.' };
    const minutes = (a) => +a.start.slice(0, 2) * 60 + +a.start.slice(2, 4);
    const next = active.find((a) => minutes(a) >= nowMin);
    const head = `Bugün ${active.length} randevu`;
    return { count: active.length, next: next || null,
        text: next ? `${head} · Sıradaki: ${labelOf(next.start)} ${String(next.customerName || '').split(' ')[0]}` : `${head} · Günün randevuları tamamlandı` };
}
