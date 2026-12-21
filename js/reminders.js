// Reminders without a server.
// 1. While the app is open (or was opened since), it shows a notification when a reminder is due.
// 2. For reminders that must arrive when the app is closed, export deadlines to the phone's or
//    laptop's own calendar as an .ics file with alarms. That is the reliable route, on iPhone too.
import { dueAt, pad } from './calc.js';

export const OFFSETS = [
  { m: 10080, label: '1 week before' }, { m: 4320, label: '3 days before' }, { m: 1440, label: '1 day before' },
  { m: 180, label: '3 hours before' }, { m: 60, label: '1 hour before' },
];
export const supported = () => 'Notification' in window;
export const permission = () => (supported() ? Notification.permission : 'unsupported');
export async function ask() {
  if (!supported()) return 'unsupported';
  try { return await Notification.requestPermission(); } catch { return 'denied'; }
}

async function show(title, body, id) {
  const opts = { body, tag: 'ut-' + id, data: { id }, icon: 'icons/book-192.png', badge: 'icons/book-192.png' };
  try {
    const reg = navigator.serviceWorker && (await navigator.serviceWorker.getRegistration());
    if (reg) { await reg.showNotification(title, opts); return; }
  } catch { /* fall through */ }
  try { new Notification(title, opts); } catch { /* not allowed here */ }
}

function when(min) {
  if (min >= 1440) { const d = Math.round(min / 1440); return d === 1 ? 'tomorrow' : `in ${d} days`; }
  const h = Math.round(min / 60); return h <= 1 ? 'in about an hour' : `in ${h} hours`;
}

// Fire any reminder whose time has come. Returns true if state.notified changed.
export function tick(state, isDone, subjectOf) {
  if (!state.settings.remind.on || permission() !== 'granted') return false;
  const now = Date.now(); let changed = false;
  for (const t of state.tasks) {
    if (isDone(t)) continue;
    const due = dueAt(t);
    if (!due || due.getTime() < now) continue;
    const offs = (t.remind || state.settings.remind.offsets).slice().sort((a, b) => a - b);
    // only the closest reminder that has passed, so a late open doesn't fire three at once
    const passed = offs.filter((m) => now >= due.getTime() - m * 60000);
    if (!passed.length) continue;
    const m = passed[0], key = `${t.id}|${t.due}|${t.time || ''}|${m}`;
    if (state.notified[key]) continue;
    offs.forEach((o) => { if (o >= m) state.notified[`${t.id}|${t.due}|${t.time || ''}|${o}`] = 1; });
    const s = subjectOf(t);
    show(`${s ? s.code + ': ' : ''}${t.title}`, `Due ${when(Math.round((due.getTime() - now) / 60000))}${t.where ? ' · ' + t.where : ''}`, t.id);
    changed = true;
  }
  return changed;
}

// ---------- calendar export ----------
const icsEsc = (s) => String(s || '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
const stamp = (d) => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}T${pad(d.getHours())}${pad(d.getMinutes())}00`;
const fold = (line) => line.length <= 74 ? line : line.match(/.{1,73}/g).join('\r\n ');

export function buildICS(tasks, subjectOf, defaults) {
  const now = new Date();
  const utc = now.toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
  const out = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//U-track//EN', 'CALSCALE:GREGORIAN', 'X-WR-CALNAME:Uni deadlines'];
  for (const t of tasks) {
    const due = dueAt(t);
    if (!due) continue;
    const s = subjectOf(t);
    const start = new Date(due.getTime() - 30 * 60000);
    out.push('BEGIN:VEVENT', `UID:${t.id}@u-track`, `DTSTAMP:${utc}`,
      `DTSTART:${stamp(start)}`, `DTEND:${stamp(due)}`,
      fold(`SUMMARY:${icsEsc(`${s ? s.code + ' · ' : ''}${t.title} (due)`)}`),
      fold(`DESCRIPTION:${icsEsc([t.type, t.weight != null ? t.weight + '% of grade' : '', t.where, t.link].filter(Boolean).join(' · '))}`));
    if (t.where) out.push(fold(`LOCATION:${icsEsc(t.where)}`));
    for (const m of t.remind || defaults) {
      out.push('BEGIN:VALARM', 'ACTION:DISPLAY', fold(`DESCRIPTION:${icsEsc(t.title)}`), `TRIGGER;RELATED=END:-PT${m}M`, 'END:VALARM');
    }
    out.push('END:VEVENT');
  }
  out.push('END:VCALENDAR');
  return out.join('\r\n');
}
