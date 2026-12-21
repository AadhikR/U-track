// Pure maths and date helpers. No screen code here.

export const pad = (n) => String(n).padStart(2, '0');
export const isoDate = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export function parseISO(s) {
  if (!s) return null;
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
}
export function dueAt(t) {
  const d = parseISO(t.due);
  if (!d) return null;
  const [h, m] = (t.time || '23:59').split(':').map(Number);
  d.setHours(h, m, 0, 0);
  return d;
}
const DAY = 86400000;
// whole calendar days from today to the due date (negative = overdue)
export function daysLeft(t, now = new Date()) {
  const d = parseISO(t.due);
  if (!d) return null;
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((d - today) / DAY);
}
export function dueLabel(t, done) {
  if (done) return 'Done';
  const d = daysLeft(t);
  if (d == null) return 'No date';
  if (d < -1) return `${-d} days overdue`;
  if (d === -1) return '1 day overdue';
  if (d === 0) return 'Due today';
  if (d === 1) return 'Tomorrow';
  return `${d} days left`;
}
export function urgency(t, done) {
  if (done) return 'done';
  const d = daysLeft(t);
  if (d == null) return '';
  if (d < 0) return 'over';
  if (d <= 3) return 'soon';
  if (d <= 7) return 'week';
  return '';
}

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export function fmtDate(iso, withDay = true) {
  const d = parseISO(iso);
  if (!d) return 'No date';
  const s = `${d.getDate()} ${MON[d.getMonth()]}`;
  const y = d.getFullYear() !== new Date().getFullYear() ? ` ${d.getFullYear()}` : '';
  return (withDay ? WD[d.getDay()] + ', ' : '') + s + y;
}
export function fmtTime(hhmm) {
  if (!hhmm) return '';
  let [h, m] = hhmm.split(':').map(Number);
  const ap = h >= 12 ? 'pm' : 'am';
  h = h % 12 || 12;
  return `${h}:${pad(m)} ${ap}`;
}

export const num = (v) => {
  if (v == null || v === '') return null;
  const n = parseFloat(String(v).replace(',', '.'));
  return Number.isFinite(n) ? n : null;
};
export const round = (n, dp = 1) => (n == null ? null : Math.round(n * 10 ** dp) / 10 ** dp);

// A task counts as graded once it has a score and a total.
export const pct = (t) => (t.score != null && t.total > 0 ? (t.score / t.total) * 100 : null);

// Where a subject stands: what is already earned, what is still open, and what is needed.
export function subjectStats(tasks, whatIf = {}) {
  let earned = 0, gradedW = 0, openW = 0, totalW = 0, projected = 0, projW = 0;
  for (const t of tasks) {
    const w = t.weight || 0;
    totalW += w;
    const p = pct(t);
    if (p != null) { earned += (w * p) / 100; gradedW += w; projected += (w * p) / 100; projW += w; }
    else {
      openW += w;
      if (whatIf[t.id] != null) { projected += (w * whatIf[t.id]) / 100; projW += w; }
    }
  }
  return {
    earned, gradedW, openW, totalW,
    avg: gradedW ? (earned / gradedW) * 100 : null, // how you are doing on what's been marked
    max: earned + openW,                            // best possible final mark
    projected, projW,
  };
}
// average % needed across the unmarked work to reach `target`
export function needed(stats, target) {
  if (stats.openW <= 0) return stats.earned >= target ? 0 : Infinity;
  return Math.max(0, ((target - stats.earned) / stats.openW) * 100);
}

export function gradeFor(mark, bands) {
  if (mark == null) return '';
  const b = [...bands].sort((a, b) => b.min - a.min).find((x) => mark >= x.min);
  return b ? b.label : '';
}

// Weighted average mark over subjects with a final mark, by credit points.
export function wam(subjects) {
  let s = 0, c = 0;
  for (const x of subjects) if (x.final != null) { const cr = x.credits || 1; s += x.final * cr; c += cr; }
  return c ? s / c : null;
}

// Month grid: 6 rows of 7 days starting on Monday.
export function monthGrid(year, month) {
  const first = new Date(year, month, 1);
  const offset = (first.getDay() + 6) % 7;
  const start = new Date(year, month, 1 - offset);
  return Array.from({ length: 42 }, (_, i) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + i));
}
