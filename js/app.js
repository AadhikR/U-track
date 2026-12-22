// U-track: screens, sheets and actions. No framework: views return HTML, one listener handles taps.
import { loadState, saveState, persist } from './db.js';
import * as C from './calc.js';
import * as R from './reminders.js';
import { readTracker, codeKey } from './importer.js';
import * as S from './sync.js';

const $ = (s, el = document) => el.querySelector(s);
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const n1 = (n) => (n == null ? '–' : String(C.round(n, 1)));

// Bump together with CACHE in sw.js on every release; shown at the bottom of Settings.
const VERSION = 9;
const COLORS = ['#F9AFBE', '#7CC6FE', '#A78BFA', '#FACC15', '#4ADE80', '#FB923C', '#2DD4BF', '#F472B6', '#E879F9', '#94A3B8'];
const PRI = { H: 'High', M: 'Medium', L: 'Low' };
const DONE_DEFAULT = ['Submitted', 'Completed', 'Graded'];

function defaultState() {
  const termId = uid();
  return {
    v: 1,
    terms: [{ id: termId, name: 'Current term', start: C.isoDate(), end: '' }],
    termId,
    subjects: [],
    tasks: [],
    options: {
      types: ['Project', 'Essay', 'Report', 'Research', 'Presentation', 'Blogs', 'MCQ/ Short Answers', 'Exam', 'Quiz'],
      statuses: ['Not started', 'In progress', 'Submitted', 'Completed'],
      where: ['Online submission', 'In lecture', 'In tutorials'],
      done: DONE_DEFAULT.slice(),
    },
    settings: {
      name: '',
      target: 50,
      bands: [{ label: 'HD', min: 85 }, { label: 'D', min: 75 }, { label: 'C', min: 65 }, { label: 'P', min: 50 }, { label: 'F', min: 0 }],
      remind: { on: false, offsets: [4320, 1440, 180] },
    },
    notified: {},
  };
}

let state;
let tab = localStorage.getItem('tab') || 'home';
const ui = { subj: 'all', show: 'todo', sort: 'due', cal: null, day: C.isoDate(), calcSubj: null, whatIf: {}, openTerms: {} };

// Every save stamps what changed (for sync), stores locally, then sends it to the account if signed in.
let snap = { items: {}, meta: '' };
async function save() {
  S.stamp(state, snap);
  snap = S.snapshot(state);
  await saveState(state);
  schedulePush();
}

// ---------- account sync ----------
let pushTimer, pushing = false;
function schedulePush(ms = 1200) {
  if (!S.status.user) return;
  clearTimeout(pushTimer);
  pushTimer = setTimeout(pushNow, ms);
}
async function pushNow() {
  if (!S.status.user || pushing) return;
  pushing = true;
  try { const m = await S.push(state); if (m) await adopt(m); }
  catch { /* status shows the error; retried on the next change, focus or reconnect */ }
  finally { pushing = false; refreshAccount(); }
}
// Take in data from the account without stamping it as a local edit.
async function adopt(remote) {
  const merged = S.merge(S.synced(state), remote);
  if (S.same(state, merged)) return;
  Object.assign(state, merged);
  snap = S.snapshot(state);
  await saveState(state);
  rerender();
}
async function onAuth(user) {
  if (user) {
    if (state.owner && state.owner !== user.uid) {
      // another account's data is on this device (they signed out without clearing): start clean
      const keep = { notified: {} };
      state = { ...defaultState(), ...keep };
      state.terms = []; state.termId = null;
    }
    state.owner = user.uid;
    snap = S.snapshot(state);
    await saveState(state);
    S.listen((remote) => adopt(remote));
    await pushNow();
    if (!state.terms.length) { const d = defaultState(); state.terms = d.terms; state.termId = d.termId; await save(); }
    render();
  }
  refreshAccount();
}
function refreshAccount() {
  const box = $('#account-box');
  if (box) box.innerHTML = accountBox();
}

// ---------- lookups ----------
const term = () => state.terms.find((t) => t.id === state.termId) || state.terms[0];
// Terms newest first, by the month they started (terms without one sort as oldest).
const sortedTerms = () => state.terms.map((t, i) => [t, i]).sort((a, b) => termStart(b[0]).localeCompare(termStart(a[0])) || b[1] - a[1]).map(([t]) => t);
const termOptions = (sel) => sortedTerms().map((t) => `<option value="${t.id}" ${t.id === sel ? 'selected' : ''}>${esc(t.name)}</option>`).join('');
const monthLabel = (ym) => { if (!/^\d{4}-\d{2}$/.test(ym || '')) return ''; const [y, m] = ym.split('-').map(Number); return `${C.MONTHS[m - 1].slice(0, 3)} ${y}`; };
// Term dates: start is YYYY-MM-DD (older terms may only have YYYY-MM), end is YYYY-MM-DD or empty.
const termStart = (t) => (/^\d{4}-\d{2}$/.test(t.start || '') ? t.start + '-01' : t.start || '');
const termEnded = (t, today = C.isoDate()) => !!t.end && t.end < today;
const termUpcoming = (t, today = C.isoDate()) => !!termStart(t) && termStart(t) > today;
const daysTo = (iso) => Math.round((C.parseISO(iso) - C.parseISO(C.isoDate())) / 86400000);
function termRange(t) {
  const s = termStart(t);
  if (!s) return t.end ? `Ends ${C.fmtDate(t.end, false)}` : '';
  const from = /^\d{4}-\d{2}$/.test(t.start) ? monthLabel(t.start) : C.fmtDate(s, false);
  return t.end ? `${from} – ${C.fmtDate(t.end, false)}` : `From ${from}`;
}
// When the current term's end date has passed, move on to the term that's running now (or the next one
// that has started). Returns the ended term, so the caller can say what happened.
function rollTerm() {
  const cur = term(), today = C.isoDate();
  if (!cur || !termEnded(cur, today)) return null;
  const next = sortedTerms().find((t) => t !== cur && !termEnded(t, today) && !termUpcoming(t, today) && termStart(t) >= termStart(cur));
  if (!next) return null;
  state.termId = next.id;
  return { from: cur, to: next };
}
const subjectsOf = (termId) => state.subjects.filter((s) => s.termId === termId);
const curSubjects = () => subjectsOf(state.termId);
const subjectOf = (t) => state.subjects.find((s) => s.id === t.subjectId);
const tasksOf = (sid) => state.tasks.filter((t) => t.subjectId === sid);
const curTasks = () => { const ids = new Set(curSubjects().map((s) => s.id)); return state.tasks.filter((t) => ids.has(t.subjectId)); };
const isDone = (t) => (state.options.done || DONE_DEFAULT).includes(t.status);
const byDue = (a, b) => (a.due || '9999').localeCompare(b.due || '9999') || (a.time || '23:59').localeCompare(b.time || '23:59');
const targetOf = (s) => (s && s.target != null ? s.target : state.settings.target);
const bandLabel = (mark) => C.gradeFor(mark, state.settings.bands);

// ---------- small pieces ----------
const ic = (d, cls = '') => `<svg class="ic ${cls}" viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
const I = {
  plus: '<path d="M12 5v14M5 12h14"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  bell: '<path d="M6 8a6 6 0 1 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10.3 21a1.9 1.9 0 0 0 3.4 0"/>',
  cal: '<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8 3v4M16 3v4"/>',
  pin: '<path d="M12 21s-7-6.2-7-11.5a7 7 0 0 1 14 0C19 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  left: '<path d="M15 5l-7 7 7 7"/>',
  right: '<path d="M9 5l7 7-7 7"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
  upload: '<path d="M12 15V4M7 9l5-5 5 5M5 20h14"/>',
  edit: '<path d="M4 20h4L19 9l-4-4L4 16v4zM13.5 6.5l4 4"/>',
  trend: '<path d="M3 17l6-6 4 4 8-8M15 7h6v6"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  alert: '<path d="M12 9v4M12 17h.01M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/>',
  book: '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20V3H6.5A2.5 2.5 0 0 0 4 5.5v14zM4 19.5A2.5 2.5 0 0 0 6.5 22H20v-5"/>',
};
const subjStyle = (s) => `--sc:${esc((s && s.color) || '#94A3B8')}`;
const chipSubj = (s) => s ? `<span class="sub-tag" style="${subjStyle(s)}">${esc(s.code || s.name)}</span>` : '';
const priPill = (p) => `<span class="pri pri-${p || 'M'}" title="${PRI[p || 'M']} priority">${p || 'M'}</span>`;
const dueChip = (t) => { const d = isDone(t); return `<span class="due-chip ${C.urgency(t, d)}">${C.dueLabel(t, d)}</span>`; };

function ring(p, size = 112, stroke = 10) {
  const r = (size - stroke) / 2, c = 2 * Math.PI * r, off = c * (1 - Math.max(0, Math.min(1, p)));
  return `<svg class="ring" viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" aria-hidden="true">
    <circle cx="${size / 2}" cy="${size / 2}" r="${r}" class="ring-bg" stroke-width="${stroke}"/>
    <circle cx="${size / 2}" cy="${size / 2}" r="${r}" class="ring-fg" stroke-width="${stroke}" stroke-dasharray="${c}" stroke-dashoffset="${off}" transform="rotate(-90 ${size / 2} ${size / 2})"/>
  </svg>`;
}

function taskRow(t) {
  const s = subjectOf(t), done = isDone(t);
  return `<button class="row ${done ? 'is-done' : ''}" data-action="open-task" data-id="${t.id}" style="${subjStyle(s)}">
    <span class="thumb">${esc((s && s.code) || '?').slice(0, 9)}</span>
    <span class="row-main"><b>${esc(t.title)}</b><span class="row-sub">${ic(I.cal)}${C.fmtDate(t.due)}${t.time ? ' · ' + C.fmtTime(t.time) : ''}</span></span>
    <span class="row-end">${priPill(t.priority)}${dueChip(t)}</span>
  </button>`;
}

function taskCard(t) {
  const s = subjectOf(t), done = isDone(t), p = C.pct(t);
  return `<article class="task ${done ? 'is-done' : ''}" style="${subjStyle(s)}">
    <button class="tick ${done ? 'on' : ''}" data-action="toggle-done" data-id="${t.id}" aria-label="${done ? 'Mark not done' : 'Mark done'}">${ic(I.check)}</button>
    <button class="task-body" data-action="open-task" data-id="${t.id}">
      <span class="task-top">${chipSubj(s)}${t.type ? `<span class="type">${esc(t.type)}</span>` : ''}${priPill(t.priority)}</span>
      <b class="task-title">${esc(t.title)}</b>
      <span class="task-meta">
        <span>${ic(I.cal)}${C.fmtDate(t.due)}${t.time ? ' · ' + C.fmtTime(t.time) : ''}</span>
        ${dueChip(t)}
      </span>
      <span class="task-foot">
        <span><i>Status</i>${esc(t.status)}</span>
        <span><i>Weight</i>${t.weight != null ? n1(t.weight) + '%' : '–'}</span>
        <span><i>Marks</i>${p != null ? `${n1(t.score)}/${n1(t.total)}` : t.total != null ? `/${n1(t.total)}` : '–'}</span>
        ${t.where ? `<span class="wide"><i>Where</i>${esc(t.where)}</span>` : ''}
      </span>
    </button>
  </article>`;
}

function header(title, sub, buttons = '') {
  return `<header class="top"><div><h1>${title}</h1>${sub ? `<p class="today">${sub}</p>` : ''}</div><div class="top-actions">${buttons}</div></header>`;
}
const gearBtn = `<button class="icon-btn" data-action="settings" aria-label="Settings">${ic(I.gear)}</button>`;

function emptyStart() {
  return `<section class="card hero-empty">
    <h2>Set up ${esc(term().name)}</h2>
    <p class="muted">Add the subjects you're taking, then their assignments. Or bring in the tracker you already keep in Google Sheets.</p>
    <div class="sheet-actions">
      <button class="btn" data-action="new-subject">${ic(I.plus)}Add a subject</button>
      <button class="btn ghost" data-action="import-open">${ic(I.upload)}Import from Sheets</button>
    </div>
  </section>`;
}

function termLeft() {
  const t = term();
  if (!t.end || termEnded(t)) return '';
  const n = daysTo(t.end);
  return n === 0 ? ' · last day of term' : ` · ${n} day${n === 1 ? '' : 's'} left in term`;
}
// Shown once the current term's end date has passed and no later term has started yet.
function termOverBanner() {
  const t = term();
  if (!termEnded(t)) return '';
  const next = sortedTerms().filter((x) => x !== t && termUpcoming(x)).pop();
  return `<section class="card term-over">
    <div><b>${esc(t.name)} ended on ${C.fmtDate(t.end, false)}</b>
    <p class="muted">${next ? `${esc(next.name)} takes over on ${C.fmtDate(termStart(next), false)}. Until then you can still finish off and mark ${esc(t.name)} here.`
      : `It's kept in the Archive with its marks. Start your next term and ${esc(t.name)} moves there.`}</p></div>
    <div class="sheet-actions">
      ${next ? `<button class="btn ghost sm" data-action="make-current" data-id="${next.id}">Switch now</button>` : `<button class="btn sm" data-action="new-term">${ic(I.plus)}Start next term</button>`}
      <button class="btn ghost sm" data-action="edit-term" data-id="${t.id}">${ic(I.edit)}Change dates</button>
    </div>
  </section>`;
}

// ---------- HOME ----------
function viewHome() {
  const subs = curSubjects(), tasks = curTasks();
  const greet = (() => { const h = new Date().getHours(); return h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening'; })();
  const head = header(`${greet}${state.settings.name ? ', ' + esc(state.settings.name) : ''}`,
    `${esc(term().name)} · ${C.fmtDate(C.isoDate())}${termLeft()}`,
    `<button class="icon-btn" data-action="reminders" aria-label="Reminders">${ic(I.bell)}${state.settings.remind.on && R.permission() === 'granted' ? '<i class="dot"></i>' : ''}</button>${gearBtn}`)
    + termOverBanner();
  if (!subs.length) return head + emptyStart();

  const done = tasks.filter(isDone).length, open = tasks.filter((t) => !isDone(t));
  const over = open.filter((t) => C.daysLeft(t) != null && C.daysLeft(t) < 0);
  const week = open.filter((t) => { const d = C.daysLeft(t); return d != null && d >= 0 && d <= 7; });
  // a subject's final mark if results are out, otherwise its average on marked work so far
  const marks = subs.map((s) => { if (s.final != null) return s.final; const x = C.subjectStats(tasksOf(s.id)); return x.gradedW ? x.avg : null; }).filter((m) => m != null);
  const avg = marks.length ? marks.reduce((a, m) => a + m, 0) / marks.length : null;
  const p = tasks.length ? done / tasks.length : 0;
  const next = open.slice().sort(byDue).slice(0, 5);

  const hero = `<section class="hero">
    <div class="hero-grid">
      <div>
        <p class="hero-label">This term's progress</p>
        <p class="hero-num">${Math.round(p * 100)}<small>%</small></p>
        <span class="pill-soft">${ic(I.check)}${done} of ${tasks.length} done</span>
      </div>
      <div class="ring-wrap">${ring(p)}<span class="ring-in">${ic(I.book)}</span></div>
    </div>
  </section>`;

  const stats = `<section class="stats3">
    <button class="tile" data-action="goto-tasks" data-show="todo">${ic(I.clock)}<span class="tile-lab">Due in 7 days</span><b class="tile-num">${week.length}</b></button>
    <button class="tile ${over.length ? 'warn' : ''}" data-action="goto-tasks" data-show="todo">${ic(I.alert)}<span class="tile-lab">Overdue</span><b class="tile-num">${over.length}</b></button>
    <button class="tile" data-tab="calc">${ic(I.trend)}<span class="tile-lab">Avg mark</span><b class="tile-num">${avg == null ? '–' : Math.round(avg) + '%'}</b></button>
  </section>`;

  const upnext = `<section class="card">
    <div class="card-head"><h2>Up next</h2><button class="link" data-action="goto-tasks" data-show="todo">View all</button></div>
    ${next.length ? `<div class="rows">${next.map(taskRow).join('')}</div>` : `<p class="empty">Nothing left to do this term. Nice work.</p>`}
  </section>`;

  const subjCards = `<section class="card">
    <div class="card-head"><h2>Subjects</h2><button class="link" data-action="new-subject">Add</button></div>
    <div class="subj-grid">${subs.map((s) => {
      const st = C.subjectStats(tasksOf(s.id)), all = tasksOf(s.id), d = all.filter(isDone).length;
      const mark = s.final != null ? s.final : st.gradedW ? st.earned : null;
      return `<button class="subj" data-action="open-subject" data-id="${s.id}" style="${subjStyle(s)}">
        <span class="subj-top"><span class="swatch"></span><b>${esc(s.code)}</b>${s.final != null ? `<span class="final">${esc(s.letter || bandLabel(s.final))}</span>` : ''}</span>
        <span class="subj-name">${esc(s.name || '')}</span>
        <span class="bar"><i style="width:${all.length ? (d / all.length) * 100 : 0}%"></i></span>
        <span class="subj-foot"><span>${d}/${all.length} done</span><span>${mark == null ? 'No marks yet' : s.final != null ? `Final ${n1(mark)}%` : `${n1(mark)}% banked`}</span></span>
      </button>`;
    }).join('')}</div>
  </section>`;

  return head + `<div class="home-grid"><div>${hero}${stats}${upnext}</div><div>${subjCards}</div></div>`;
}

// ---------- ASSIGNMENTS ----------
function viewTasks() {
  const subs = curSubjects();
  const head = header('Assignments', esc(term().name),
    `<button class="btn" data-action="new-task" ${subs.length ? '' : 'disabled'}>${ic(I.plus)}<span class="hide-xs">Add</span></button>${gearBtn}`);
  if (!subs.length) return head + emptyStart();
  if (ui.subj !== 'all' && !subs.some((s) => s.id === ui.subj)) ui.subj = 'all';

  let list = curTasks();
  if (ui.subj !== 'all') list = list.filter((t) => t.subjectId === ui.subj);
  const counts = { todo: list.filter((t) => !isDone(t)).length, done: list.filter(isDone).length, all: list.length };
  if (ui.show === 'todo') list = list.filter((t) => !isDone(t));
  if (ui.show === 'done') list = list.filter(isDone);
  const pr = { H: 0, M: 1, L: 2 };
  const subIdx = (t) => subs.findIndex((s) => s.id === t.subjectId);
  list.sort(ui.sort === 'priority' ? (a, b) => pr[a.priority || 'M'] - pr[b.priority || 'M'] || byDue(a, b)
    : ui.sort === 'subject' ? (a, b) => subIdx(a) - subIdx(b) || byDue(a, b)
      : ui.show === 'done' ? (a, b) => byDue(b, a) : byDue);

  const chips = `<div class="chips" role="tablist">
    <button class="chip ${ui.subj === 'all' ? 'on' : ''}" data-action="filter-subj" data-id="all">All</button>
    ${subs.map((s) => `<button class="chip ${ui.subj === s.id ? 'on' : ''}" style="${subjStyle(s)}" data-action="filter-subj" data-id="${s.id}"><span class="swatch"></span>${esc(s.code)}</button>`).join('')}
    <button class="chip add" data-action="new-subject">${ic(I.plus)}Subject</button>
  </div>`;
  const sel = ui.subj !== 'all' ? subs.find((s) => s.id === ui.subj) : null;
  const subjBar = sel ? `<button class="subj-line" data-action="open-subject" data-id="${sel.id}" style="${subjStyle(sel)}">
    <span class="swatch"></span><span><b>${esc(sel.code)}</b> ${esc(sel.name || '')}</span><span class="muted">${sel.final != null ? `Final ${n1(sel.final)}%` : 'Edit subject · final grade'}</span>${ic(I.right)}</button>` : '';

  const seg = `<div class="toolbar">
    <div class="seg">${['todo', 'done', 'all'].map((k) => `<button class="${ui.show === k ? 'on' : ''}" data-action="show" data-k="${k}">${{ todo: 'To do', done: 'Done', all: 'All' }[k]} <small>${counts[k]}</small></button>`).join('')}</div>
    <label class="sort">Sort <select data-action="sort">${[['due', 'Due date'], ['priority', 'Priority'], ['subject', 'Subject']].map(([v, l]) => `<option value="${v}" ${ui.sort === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
  </div>`;

  const body = list.length ? `<div class="task-grid">${list.map(taskCard).join('')}</div>`
    : `<p class="empty card">${ui.show === 'todo' ? 'Nothing to do here. Add an assignment with the + button.' : 'No assignments here yet.'}</p>`;
  return head + chips + subjBar + seg + body;
}

// ---------- CALENDAR ----------
function viewCalendar() {
  const now = new Date();
  if (!ui.cal) ui.cal = { y: now.getFullYear(), m: now.getMonth() };
  const { y, m } = ui.cal;
  const all = curTasks();
  const byDay = {};
  for (const t of all) if (t.due) (byDay[t.due] ||= []).push(t);
  const today = C.isoDate();
  const days = C.monthGrid(y, m);
  const cells = days.map((d) => {
    const iso = C.isoDate(d), list = (byDay[iso] || []).sort(byDue), other = d.getMonth() !== m;
    return `<button class="day ${other ? 'other' : ''} ${iso === today ? 'today' : ''} ${iso === ui.day ? 'sel' : ''} ${list.length ? 'has' : ''}" data-action="pick-day" data-day="${iso}" aria-label="${C.fmtDate(iso)}${list.length ? `, ${list.length} due` : ''}">
      <span class="dn">${d.getDate()}</span>
      <span class="dots">${list.slice(0, 3).map((t) => `<i style="${subjStyle(subjectOf(t))}" class="${isDone(t) ? 'done' : ''}"></i>`).join('')}${list.length > 3 ? '<em>+</em>' : ''}</span>
      <span class="cell-items">${list.slice(0, 3).map((t) => `<span style="${subjStyle(subjectOf(t))}" class="${isDone(t) ? 'done' : ''}">${esc((subjectOf(t) || {}).code || '')} ${esc(t.title)}</span>`).join('')}${list.length > 3 ? `<span class="more">+${list.length - 3} more</span>` : ''}</span>
    </button>`;
  }).join('');
  const selList = (byDay[ui.day] || []).sort(byDue);
  const monthCount = all.filter((t) => t.due && t.due.startsWith(`${y}-${C.pad(m + 1)}`)).length;
  const upcoming = all.filter((t) => !isDone(t) && C.daysLeft(t) != null && C.daysLeft(t) >= 0).sort(byDue).slice(0, 6);

  return header('Calendar', `${monthCount} deadline${monthCount === 1 ? '' : 's'} in ${C.MONTHS[m]}`,
    `<button class="btn ghost" data-action="export-ics" ${all.length ? '' : 'disabled'}>${ic(I.cal)}<span class="hide-xs">Add to my calendar</span></button>`) +
    `<div class="cal-layout"><section class="card cal">
      <div class="cal-head">
        <button class="icon-btn sm" data-action="cal-move" data-d="-1" aria-label="Previous month">${ic(I.left)}</button>
        <h2>${C.MONTHS[m]} ${y}</h2>
        <button class="icon-btn sm" data-action="cal-move" data-d="1" aria-label="Next month">${ic(I.right)}</button>
        <button class="link today-btn" data-action="cal-today">Today</button>
      </div>
      <div class="wk">${['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((d) => `<span>${d}</span>`).join('')}</div>
      <div class="grid">${cells}</div>
    </section>
    <div>
      <section class="card">
        <div class="card-head"><h2>${ui.day === today ? 'Today' : C.fmtDate(ui.day)}</h2><button class="link" data-action="new-task" data-due="${ui.day}" ${curSubjects().length ? '' : 'disabled'}>Add</button></div>
        ${selList.length ? `<div class="rows">${selList.map(taskRow).join('')}</div>` : '<p class="empty">Nothing due this day.</p>'}
      </section>
      <section class="card">
        <div class="card-head"><h2>Coming up</h2></div>
        ${upcoming.length ? `<div class="rows">${upcoming.map(taskRow).join('')}</div>` : '<p class="empty">No upcoming deadlines.</p>'}
      </section>
    </div></div>`;
}

// ---------- MARK CALCULATOR ----------
function viewCalc() {
  const subs = curSubjects();
  const head = header('Mark calculator', 'Marks pulled from your assignments', gearBtn);
  if (!subs.length) return head + emptyStart();
  if (!subs.some((s) => s.id === ui.calcSubj)) ui.calcSubj = subs[0].id;
  const s = subs.find((x) => x.id === ui.calcSubj);
  const tasks = tasksOf(s.id).slice().sort(byDue);
  const wi = ui.whatIf[s.id] || {};
  const st = C.subjectStats(tasks, wi);
  const target = targetOf(s);
  const need = C.needed(st, target);
  const bands = [...state.settings.bands].filter((b) => b.min > 0).sort((a, b) => a.min - b.min);

  const chips = `<div class="chips">${subs.map((x) => `<button class="chip ${x.id === s.id ? 'on' : ''}" style="${subjStyle(x)}" data-action="calc-subj" data-id="${x.id}"><span class="swatch"></span>${esc(x.code)}</button>`).join('')}</div>`;

  // once results are out, the subject's final mark is the answer; assignment maths is only a guide
  const fin = s.final, letter = fin != null ? (s.letter || bandLabel(fin)) : '';
  let verdict, cls = '';
  if (fin != null) {
    verdict = fin >= target ? `Final mark <b>${n1(fin)}%</b>${letter ? ` (${esc(letter)})` : ''}. That beats your ${target}% target by ${n1(fin - target)}.`
      : `Final mark <b>${n1(fin)}%</b>${letter ? ` (${esc(letter)})` : ''}, ${n1(target - fin)} short of your ${target}% target.`;
    cls = fin >= target ? 'good' : 'bad';
  } else if (st.totalW === 0) { verdict = 'Add weightings to this subject’s assignments to see what you need.'; }
  else if (st.earned >= target) { verdict = `You’ve already locked in ${target}%. Anything from here is a bonus.`; cls = 'good'; }
  else if (st.openW <= 0) { verdict = `All work is marked. You finished ${n1(target - st.earned)} marks short of ${target}%.`; cls = 'bad'; }
  else if (need > 100) { verdict = `Not reachable: even 100% on the rest gets you ${n1(st.max)}%.`; cls = 'bad'; }
  else { verdict = `Average <b>${n1(need)}%</b> on the remaining ${n1(st.openW)}% of the subject to reach ${target}%.`; cls = need >= 85 ? 'warn' : 'good'; }

  const summary = `<section class="hero calc-hero" style="${subjStyle(s)}">
    <div class="hero-grid">
      <div>
        <p class="hero-label">${esc(s.code)} · ${esc(s.name || '')}</p>
        ${fin != null ? `<p class="hero-num">${n1(fin)}<small>% final</small></p>
        <span class="pill-soft">${ic(I.check)}${st.gradedW ? `Assignments add up to ${n1(st.earned)}%` : 'Final mark from results'}</span>` : `<p class="hero-num">${n1(st.earned)}<small>% banked</small></p>
        <span class="pill-soft">${st.gradedW ? `${n1(st.avg)}% average on ${n1(st.gradedW)}% marked` : 'Nothing marked yet'}</span>`}
      </div>
      <div class="ring-wrap">${fin != null ? `${ring(fin / 100)}<span class="ring-in"><b>${esc(letter || '✓')}</b><small>final</small></span>`
        : `${ring(st.totalW ? st.earned / 100 : 0)}<span class="ring-in"><b>${need > 100 || !st.openW ? '–' : Math.ceil(need)}</b><small>needed</small></span>`}</div>
    </div>
  </section>`;

  const targetCard = `<section class="card">
    <div class="card-head"><h2>Target</h2><span class="aside">${s.target != null ? 'Set for this subject' : 'Default target'}</span></div>
    <div class="chips wrap">
      ${bands.map((b) => `<button class="chip ${target === b.min ? 'on' : ''}" data-action="set-target" data-v="${b.min}">${esc(b.label)} · ${b.min}%</button>`).join('')}
      <label class="chip input">Custom <input type="number" inputmode="decimal" min="0" max="100" step="0.5" value="${target}" data-action="target-input" aria-label="Custom target %">%</label>
    </div>
    <p class="verdict ${cls}">${verdict}</p>
    <div class="meter" aria-hidden="true">
      <i class="m-earned" style="width:${Math.min(100, fin ?? st.earned)}%"></i>
      ${fin != null ? '' : `<i class="m-open" style="left:${Math.min(100, st.earned)}%;width:${Math.min(100 - Math.min(100, st.earned), st.openW)}%"></i>`}
      <b class="m-target" style="left:${Math.min(100, target)}%"></b>
    </div>
    <div class="legend">${fin != null ? `<span><i class="l-earned"></i>Final ${n1(fin)}%</span><span><i class="l-target"></i>Target ${target}%</span>`
      : `<span><i class="l-earned"></i>Banked ${n1(st.earned)}%</span><span><i class="l-open"></i>Still open ${n1(st.openW)}%</span><span><i class="l-target"></i>Target ${target}%</span><span>Max possible ${n1(st.max)}%</span>`}</div>
    ${fin == null && Math.abs(st.totalW - 100) > 0.5 && st.totalW > 0 ? `<p class="fine warn-t">Weightings add up to ${n1(st.totalW)}%, not 100%. Check them in Assignments.</p>` : ''}
  </section>`;

  const rows = tasks.map((t) => {
    const p = C.pct(t), w = t.weight || 0;
    const needMarks = fin == null && p == null && t.total && need <= 100 && st.openW ? (need / 100) * t.total : null;
    return `<div class="calc-row ${p != null ? 'graded' : ''}">
      <div class="cr-title"><b>${esc(t.title)}</b><span class="muted">${n1(w)}% · ${t.total != null ? 'out of ' + n1(t.total) : 'set total marks'}${p != null ? ` · ${n1(p)}% → ${n1((w * p) / 100)} pts` : needMarks != null ? ` · need ≈ ${n1(needMarks)}/${n1(t.total)}` : ''}</span></div>
      <label class="cr-in"><span>Score</span><input type="number" inputmode="decimal" step="0.5" min="0" value="${t.score ?? ''}" placeholder="–" data-action="score-input" data-id="${t.id}" ${t.total ? '' : 'disabled'} aria-label="Score for ${esc(t.title)}"></label>
      <label class="cr-in whatif"><span>What if %</span><input type="number" inputmode="decimal" step="1" min="0" max="100" value="${p != null ? '' : wi[t.id] ?? ''}" placeholder="${p != null ? '✓' : '–'}" data-action="whatif-input" data-id="${t.id}" ${p != null ? 'disabled' : ''} aria-label="What-if percent for ${esc(t.title)}"></label>
    </div>`;
  }).join('');
  const projected = st.projW > st.gradedW ? `<p class="projection">With your what-if scores: <b>${n1(st.projected)}%</b>${st.projW < st.totalW ? ` (+ ${n1(st.totalW - st.projW)}% still open)` : ''} · ${bandLabel(st.projected) || ''}</p>` : '';

  const finalCard = `<section class="card">
    <div class="card-head"><h2>Final grade</h2><button class="link" data-action="open-subject" data-id="${s.id}">${s.final != null ? 'Edit' : 'Enter'}</button></div>
    ${s.final != null ? `<p class="big-final">${n1(s.final)}% <span class="final">${esc(s.letter || bandLabel(s.final))}</span></p>` : '<p class="empty">When results come out, enter the official final mark. It goes into the Archive.</p>'}
  </section>`;

  return head + chips + `<div class="calc-layout"><div>${summary}${targetCard}${finalCard}</div>
    <section class="card"><div class="card-head"><h2>Assignments</h2><span class="aside">Scores save to the assignment</span></div>
    ${tasks.length ? `<div class="calc-rows">${rows}</div>${projected}` : '<p class="empty">No assignments in this subject yet.</p>'}</section></div>`;
}

// ---------- ARCHIVE ----------
function viewArchive() {
  const terms = sortedTerms();
  const allSubs = state.subjects;
  const overall = C.wam(allSubs);
  const finals = allSubs.filter((s) => s.final != null);
  const head = header('Archive', 'Every term, subject and mark', `<button class="btn ghost" data-action="new-term">${ic(I.plus)}<span class="hide-xs">Term</span></button>${gearBtn}`);
  const top = `<section class="stats3">
    <div class="tile"><span class="tile-lab">Overall WAM</span><b class="tile-num">${overall == null ? '–' : n1(overall)}</b></div>
    <div class="tile"><span class="tile-lab">Subjects graded</span><b class="tile-num">${finals.length}</b></div>
    <div class="tile"><span class="tile-lab">Terms</span><b class="tile-num">${state.terms.length}</b></div>
  </section>`;

  const termBlock = (tm) => {
    const subs = subjectsOf(tm.id), w = C.wam(subs), cur = tm.id === state.termId;
    const open = ui.openTerms[tm.id] ?? cur;
    return `<details class="card term" ${open ? 'open' : ''} data-term="${tm.id}">
      <summary><span><b>${esc(tm.name)}</b>${cur && !termEnded(tm) ? '<span class="cur">Current</span>' : termEnded(tm) ? '<span class="cur ended">Ended</span>' : termUpcoming(tm) ? '<span class="cur soon">Upcoming</span>' : ''}<small class="muted">${termRange(tm) ? termRange(tm) + ' · ' : ''}${subs.length} subject${subs.length === 1 ? '' : 's'}</small></span>
        <span class="term-wam">${w == null ? '' : `<b>${n1(w)}</b><small>WAM</small>`}${ic(I.right, 'chev')}</span></summary>
      <div class="term-body">
        ${subs.length ? subs.map((s) => {
          const ts = tasksOf(s.id).slice().sort(byDue), st = C.subjectStats(ts);
          return `<details class="subj-arch" style="${subjStyle(s)}">
            <summary><span class="swatch"></span><span class="sa-name"><b>${esc(s.code)}</b><small>${esc(s.name || '')}</small></span>
              <span class="sa-mark">${s.final != null ? `<b>${n1(s.final)}%</b><span class="final">${esc(s.letter || bandLabel(s.final))}</span>` : st.gradedW ? `<span class="muted">${n1(st.earned)}% so far</span>` : '<span class="muted">No final</span>'}</span></summary>
            <div class="sa-body">
              ${ts.length ? `<table class="arch-table"><thead><tr><th>Assignment</th><th>Weight</th><th>Score</th><th>%</th></tr></thead><tbody>
              ${ts.map((t) => { const p = C.pct(t); return `<tr data-action="open-task" data-id="${t.id}"><td>${esc(t.title)}<small>${C.fmtDate(t.due, false)} · ${esc(t.type || '')}</small></td><td>${t.weight != null ? n1(t.weight) + '%' : '–'}</td><td>${p != null ? `${n1(t.score)}/${n1(t.total)}` : '–'}</td><td>${p != null ? n1(p) : '–'}</td></tr>`; }).join('')}
              </tbody></table>` : '<p class="empty">No assignments recorded.</p>'}
              <div class="sheet-actions"><button class="btn ghost sm" data-action="open-subject" data-id="${s.id}">${ic(I.edit)}Edit subject &amp; final grade</button></div>
            </div>
          </details>`;
        }).join('') : '<p class="empty">No subjects in this term.</p>'}
        <div class="sheet-actions">
          <button class="btn ghost sm" data-action="new-subject" data-term="${tm.id}">${ic(I.plus)}Add subject</button>
          ${subs.length ? `<button class="btn ghost sm" data-action="new-task" data-term="${tm.id}">${ic(I.plus)}Add assignment</button>` : ''}
          <button class="btn ghost sm" data-action="import-open" data-term="${tm.id}">${ic(I.upload)}Import sheet</button>
          ${cur ? '' : `<button class="btn ghost sm" data-action="make-current" data-id="${tm.id}">Make current term</button>`}
          <button class="btn ghost sm" data-action="edit-term" data-id="${tm.id}">${ic(I.edit)}Edit term</button>
          <button class="btn danger sm" data-action="delete-term" data-id="${tm.id}">Delete term</button>
        </div>
      </div>
    </details>`;
  };
  const past = `<div class="past-row">
    <button class="add-past" data-action="past-term">${ic(I.plus)}<span><b>Add a past term</b><small>Type in subjects and final marks</small></span></button>
    <button class="add-past" data-action="import-open" data-past="1">${ic(I.upload)}<span><b>Import a past term</b><small>From its Google Sheets tracker</small></span></button>
  </div>`;
  return head + top + terms.map(termBlock).join('') + past;
}

const views = { home: viewHome, tasks: viewTasks, calendar: viewCalendar, calc: viewCalc, archive: viewArchive };

// ---------- SHEETS ----------
function optSelect(name, list, value, allowNew = true) {
  const has = value && !list.includes(value);
  return `<span class="combo"><select name="${name}" data-combo>
    <option value="">—</option>
    ${(has ? [...list, value] : list).map((o) => `<option ${o === value ? 'selected' : ''}>${esc(o)}</option>`).join('')}
    ${allowNew ? '<option value="__new">＋ Add new…</option>' : ''}
  </select><input name="${name}_new" placeholder="New option" hidden></span>`;
}

function offsetChips(name, chosen) {
  return `<div class="chips wrap">${R.OFFSETS.map((o) => `<label class="chip check"><input type="checkbox" name="${name}" value="${o.m}" ${chosen.includes(o.m) ? 'checked' : ''}>${o.label}</label>`).join('')}</div>`;
}

function taskForm(t = {}, preset = {}) {
  const subs = preset.termId ? subjectsOf(preset.termId) : curSubjects();
  const sid = t.subjectId || preset.subjectId || (!preset.termId && ui.subj !== 'all' ? ui.subj : subs[0] && subs[0].id);
  const editing = !!t.id;
  const rem = t.remind || state.settings.remind.offsets;
  return `<h2 id="sheet-title">${editing ? 'Edit assignment' : 'New assignment'}</h2>
  <form class="form" data-form="task">
    <input type="hidden" name="id" value="${t.id || ''}">
    <label>Subject <select name="subjectId" required>${(editing ? subjectsOf((subjectOf(t) || {}).termId) : subs).map((s) => `<option value="${s.id}" ${s.id === sid ? 'selected' : ''}>${esc(s.code)}${s.name ? ' · ' + esc(s.name) : ''}</option>`).join('')}</select></label>
    <label>Assignment <input name="title" required value="${esc(t.title || '')}" placeholder="Assessment Task 1: Essay"></label>
    <div class="two">
      <label>Due date <input type="date" name="due" value="${t.due || preset.due || ''}"></label>
      <label>Time <input type="time" name="time" value="${t.time || ''}"></label>
    </div>
    <fieldset class="pri-pick"><legend>Priority</legend>
      ${['H', 'M', 'L'].map((p) => `<label class="pri-opt pri-${p}"><input type="radio" name="priority" value="${p}" ${(t.priority || 'M') === p ? 'checked' : ''}><span>${PRI[p]}</span></label>`).join('')}
    </fieldset>
    <div class="two">
      <label>Status ${optSelect('status', state.options.statuses, t.status || state.options.statuses[0])}</label>
      <label>Type ${optSelect('type', state.options.types, t.type)}</label>
    </div>
    <div class="three">
      <label>Weight % <input name="weight" inputmode="decimal" value="${t.weight ?? ''}" placeholder="25"></label>
      <label>Total marks <input name="total" inputmode="decimal" value="${t.total ?? ''}" placeholder="100"></label>
      <label>Your score <input name="score" inputmode="decimal" value="${t.score ?? ''}" placeholder="–"></label>
    </div>
    <label>Where to submit ${optSelect('where', state.options.where, t.where)}</label>
    <label>Link <input name="link" type="url" inputmode="url" value="${esc(t.link || '')}" placeholder="https://moodle…"></label>
    <label>Notes <textarea name="notes" rows="4" placeholder="Brief, word count, rubric…">${esc(t.notes || '')}</textarea></label>
    <div class="label-like">Reminders ${offsetChips('remind', rem)}<span class="fine">${state.settings.remind.on ? '' : 'Reminders are off. Turn them on from the bell on Home. '}Uses your default reminders unless you change them here.</span></div>
    <button class="btn wide">${editing ? 'Save' : 'Add assignment'}</button>
  </form>`;
}

function taskDetail(t) {
  const s = subjectOf(t), done = isDone(t), p = C.pct(t);
  const link = t.link && /^https?:\/\//i.test(t.link) ? t.link : '';
  return `<div class="detail" style="${subjStyle(s)}">
    <div class="task-top">${chipSubj(s)}${t.type ? `<span class="type">${esc(t.type)}</span>` : ''}${priPill(t.priority)}</div>
    <h2 id="sheet-title">${esc(t.title)}</h2>
    <p class="muted">${esc((s && s.name) || '')}</p>
    <div class="facts">
      <div><i>Due</i><b>${C.fmtDate(t.due)}${t.time ? ', ' + C.fmtTime(t.time) : ''}</b>${dueChip(t)}</div>
      <div><i>Status</i><b>${esc(t.status || '–')}</b></div>
      <div><i>Weight</i><b>${t.weight != null ? n1(t.weight) + '%' : '–'}</b></div>
      <div><i>Marks</i><b>${p != null ? `${n1(t.score)} / ${n1(t.total)} (${n1(p)}%)` : t.total != null ? `out of ${n1(t.total)}` : '–'}</b></div>
      <div class="wide"><i>Where</i><b>${esc(t.where || '–')}</b></div>
      ${t.link && !link ? `<div class="wide"><i>Link</i><b>${esc(t.link)}</b></div>` : ''}
    </div>
    ${t.notes ? `<h3>Notes</h3><p class="notes">${esc(t.notes)}</p>` : ''}
    <div class="sheet-actions">
      <button class="btn" data-action="toggle-done" data-id="${t.id}" data-close="1">${ic(I.check)}${done ? 'Mark not done' : 'Mark done'}</button>
      <button class="btn ghost" data-action="edit-task" data-id="${t.id}">${ic(I.edit)}Edit</button>
      ${link ? `<a class="btn ghost" href="${esc(link)}" target="_blank" rel="noopener">${ic(I.link)}Open link</a>` : ''}
      <button class="btn ghost" data-action="ics-one" data-id="${t.id}">${ic(I.cal)}Add to calendar</button>
      <button class="btn danger" data-action="delete-task" data-id="${t.id}">Delete</button>
    </div>
  </div>`;
}

function subjectForm(s = {}, termId = state.termId) {
  const color = s.color || COLORS[state.subjects.length % COLORS.length];
  const editing = !!s.id;
  const count = editing ? tasksOf(s.id).length : 0;
  return `<h2 id="sheet-title">${editing ? 'Edit subject' : 'New subject'}</h2>
  <form class="form" data-form="subject">
    <input type="hidden" name="id" value="${s.id || ''}">
    <div class="two">
      <label>Code <input name="code" required value="${esc(s.code || '')}" placeholder="VCD 101"></label>
      <label>Credit points <input name="credits" inputmode="decimal" value="${s.credits ?? 6}"></label>
    </div>
    <label>Name <input name="name" value="${esc(s.name || '')}" placeholder="Visual Communication Design"></label>
    <div class="label-like">Colour
      <div class="swatches">${COLORS.map((c) => `<label class="sw" style="--sc:${c}"><input type="radio" name="color" value="${c}" ${c.toLowerCase() === color.toLowerCase() ? 'checked' : ''} aria-label="${c}"><span></span></label>`).join('')}
        <label class="sw custom" title="Pick any colour"><input type="radio" name="color" value="custom" ${COLORS.map((c) => c.toLowerCase()).includes(color.toLowerCase()) ? '' : 'checked'}><input type="color" name="customColor" value="${esc(color)}" aria-label="Custom colour"></label>
      </div>
    </div>
    <label>Term <select name="termId">${termOptions(s.termId || termId)}</select></label>
    <label>Target mark % <input name="target" inputmode="decimal" value="${s.target ?? ''}" placeholder="Default (${state.settings.target}%)"></label>
    <h3>Final grade</h3>
    <div class="two">
      <label>Final mark % <input name="final" inputmode="decimal" value="${s.final ?? ''}" placeholder="When results are out"></label>
      <label>Grade <input name="letter" value="${esc(s.letter || '')}" placeholder="Auto (${esc(s.final != null ? bandLabel(s.final) : 'HD, D…')})"></label>
    </div>
    <button class="btn wide">${editing ? 'Save subject' : 'Add subject'}</button>
    ${editing ? `<button type="button" class="btn danger" data-action="delete-subject" data-id="${s.id}">Delete subject${count ? ` and its ${count} assignment${count === 1 ? '' : 's'}` : ''}</button>` : ''}
  </form>`;
}

function termForm(t = {}, past = false) {
  const today = C.isoDate();
  return `<h2 id="sheet-title">${t.id ? 'Edit term' : past ? 'Add a past term' : 'Start a new term'}</h2>
  ${t.id ? '' : past ? '<p class="muted">For terms you’ve already finished. It goes into the Archive, where you can add its subjects, final marks and assignment scores. Have it in Google Sheets? <button type="button" class="link" data-action="import-open" data-past="1">Import the sheet instead</button>.</p>'
    : '<p class="muted">Your current term and its marks move to the Archive. You can switch back any time.</p>'}
  <form class="form" data-form="term">
    <input type="hidden" name="id" value="${t.id || ''}">
    <label>Name <input name="name" required value="${esc(t.name || '')}" placeholder="${past ? 'Y1 T2' : 'Y2 T2'}"></label>
    <div class="two">
      <label>Starts <input type="date" name="start" value="${esc(t.id ? termStart(t) : past ? '' : today)}" ${past ? `max="${today}" required` : ''}></label>
      <label>Ends <input type="date" name="end" value="${esc(t.end || '')}" ${past ? `max="${today}"` : ''}></label>
    </div>
    <p class="fine" style="margin:0">The day after the end date, the term moves to the Archive and your next term takes over. Leave the end empty if you don’t know it yet.</p>
    ${t.id ? '' : `<label class="row-check"><input type="checkbox" name="makeCurrent" ${past ? '' : 'checked'}> Make it the current term</label>`}
    <button class="btn wide">${t.id ? 'Save' : past ? 'Add past term' : 'Create term'}</button>
    ${t.id ? `<button type="button" class="btn danger" data-action="delete-term" data-id="${t.id}">Delete term and everything in it</button>` : ''}
  </form>`;
}

function remindersSheet() {
  const perm = R.permission(), on = state.settings.remind.on;
  const ios = /iPhone|iPad/.test(navigator.userAgent);
  const standalone = navigator.standalone || matchMedia('(display-mode: standalone)').matches;
  return `<h2 id="sheet-title">Reminders</h2>
  <p class="muted">Pick when to be reminded before each deadline. You can change it per assignment too.</p>
  <form class="form" data-form="reminders">
    ${offsetChips('offsets', state.settings.remind.offsets)}
    <label class="row-check"><input type="checkbox" name="on" ${on ? 'checked' : ''}> Show notifications from U-track</label>
    <button class="btn wide">Save reminders</button>
  </form>
  <p class="fine">${perm === 'unsupported' ? (ios && !standalone ? 'On iPhone, add U-track to your Home Screen first (Share → Add to Home Screen), then open it from there to allow notifications.' : 'This browser can’t show notifications.')
    : perm === 'denied' ? 'Notifications are blocked for this site. Allow them in your browser or phone settings.'
      : perm === 'granted' ? 'Notifications are allowed.' : 'You’ll be asked to allow notifications when you save.'}
  App notifications arrive while U-track is open or running in the background. For reminders that always arrive, even with the app closed, add your deadlines to your phone’s or laptop’s calendar. Each one carries the alarms you picked above.</p>
  <div class="sheet-actions"><button class="btn ghost" data-action="export-ics">${ic(I.cal)}Add all deadlines to my calendar</button>
  ${perm === 'granted' ? '<button class="btn ghost" data-action="test-notify">Send a test</button>' : ''}</div>`;
}

function listEditor(key, label) {
  return `<div class="opt-list"><p><b>${label}</b></p><div class="chips wrap">${state.options[key].map((o, i) => `<span class="chip">${esc(o)}<button class="x" data-action="opt-del" data-k="${key}" data-i="${i}" aria-label="Remove ${esc(o)}">×</button></span>`).join('')}</div>
  <form class="inline-add" data-form="opt-add"><input type="hidden" name="k" value="${key}"><input name="v" placeholder="Add ${label.toLowerCase().replace(/s$/, '')}"><button class="btn ghost sm">Add</button></form></div>`;
}

function accountBox() {
  const st = S.status, u = st.user;
  if (!u) {
    return `<h3>Account</h3>
    <p class="fine">Sign in to use the same data on your phone and laptop. Without an account, everything stays on this device.</p>
    <form class="form" data-form="auth">
      <label>Email <input name="email" type="email" autocomplete="username" inputmode="email" required></label>
      <label>Password <input name="password" type="password" autocomplete="current-password" minlength="6" required></label>
      <div class="sheet-actions" style="margin-top:4px">
        <button class="btn">Sign in</button>
        <button type="button" class="btn ghost" data-action="auth-up">Create account</button>
        <button type="button" class="link" data-action="auth-reset">Forgot password?</button>
      </div>
    </form>`;
  }
  const when = st.at ? st.at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '';
  const line = { syncing: 'Syncing…', synced: `Synced${when ? ' at ' + when : ''}`, offline: 'Offline. Changes sync when you’re back online.', error: `Couldn’t sync: ${esc(st.error)}`, off: 'Connecting…' }[st.state] || '';
  return `<h3>Account</h3>
    <p class="acct"><span class="sync-dot ${st.state}"></span><span><b>${esc(u.email)}</b><small class="muted">${line}</small></span></p>
    <div class="sheet-actions">
      <button class="btn ghost" data-action="sync-now">Sync now</button>
      <button class="btn ghost" data-action="sign-out">Sign out</button>
      <button class="btn danger" data-action="sign-out-clear">Sign out and clear this device</button>
    </div>`;
}

function settingsSheet() {
  const st = state.settings;
  return `<h2 id="sheet-title">Settings</h2>
  ${S.configured() ? `<div id="account-box" class="account">${accountBox()}</div>` : ''}
  <form class="form" data-form="settings">
    <label>Your name <input name="name" value="${esc(st.name)}" placeholder="For the greeting"></label>
    <label>Current term <select name="termId">${termOptions(state.termId)}</select></label>
    <label>Default target mark % <input name="target" inputmode="decimal" value="${st.target}"></label>
    <div class="label-like">Grade bands (lowest mark for each)
      <div class="bands">${st.bands.map((b, i) => `<span><input name="bl${i}" value="${esc(b.label)}" aria-label="Band name"><input name="bm${i}" inputmode="decimal" value="${b.min}" aria-label="Lowest mark"></span>`).join('')}</div>
    </div>
    <button class="btn wide">Save settings</button>
  </form>
  <div class="settings-sec"><h3>Terms</h3>
    <div class="sheet-actions"><button class="btn ghost" data-action="new-term">${ic(I.plus)}Start a new term</button><button class="btn ghost" data-action="past-term">${ic(I.plus)}Add a past term</button><button class="btn ghost" data-action="edit-term" data-id="${state.termId}">${ic(I.edit)}Edit current term</button></div>
  </div>
  <div class="settings-sec"><h3>Dropdown options</h3>
    ${listEditor('types', 'Types')}${listEditor('statuses', 'Statuses')}${listEditor('where', 'Where to submit')}
    <p class="fine">Assignments with a status of ${state.options.done.map(esc).join(', ')} count as done.</p>
  </div>
  <div class="settings-sec"><h3>Backup</h3>
    <p class="fine">Your data lives only on this device. Removing the app from your Home Screen deletes it, so save a backup now and then. To move to another device, back up here and restore there.</p>
    <div class="sheet-actions">
      <button class="btn ghost" data-action="export">Save backup</button>
      <label class="btn ghost file">Restore from file<input type="file" accept=".json,application/json" data-action="import" hidden></label>
      <button class="btn ghost" data-action="import-open">${ic(I.upload)}Import Google Sheets CSV</button>
    </div>
  </div>
  <div class="settings-sec"><h3>Reset</h3><div class="sheet-actions"><button class="btn danger" data-action="wipe">Erase all data</button></div></div>
  <p class="fine">U-track version ${VERSION} · updates install by themselves when you open the app.</p>`;
}

// opts.termId: import into that term; opts.past: the sheet is for an earlier term
function importSheet(opts = {}) {
  const sel = opts.termId || (opts.past ? '__new' : state.termId);
  return `<h2 id="sheet-title">${opts.past ? 'Import a past term' : 'Import from Google Sheets'}</h2>
  <ol class="steps">
    <li>In Google Sheets, open the tracker tab for that term and choose <b>File → Download → Comma-separated values (.csv)</b>.</li>
    <li>Pick the term to put it in, then choose the file.</li>
  </ol>
  <p class="fine">Columns are matched by their headings: Subject, Assignment, Status, Due Date, Priority Level, Type, Total Marks, Weightage, Where, Notes, Link, and Score or Mark if your sheet has the marks you got. Subjects are created for you, each with its own colour. Importing the same sheet again updates it instead of doubling up.</p>
  <form class="form" data-form="noop">
    <label>Into term <select id="imp-term"><option value="__new" ${sel === '__new' ? 'selected' : ''}>A new term…</option>${termOptions(sel)}</select></label>
    <div id="imp-new" class="form" style="margin:0" ${sel === '__new' ? '' : 'hidden'}>
      <label>New term name <input id="imp-name" placeholder="${opts.past ? 'Y1 T3' : 'Y2 T2'}"></label>
      <label>Started <input type="month" id="imp-start" placeholder="2025-07"><span class="fine" style="margin:0">Leave empty to use the month of the earliest due date in the sheet.</span></label>
    </div>
    <label class="row-check"><input type="checkbox" id="imp-current" ${opts.past || (sel !== '__new' && sel !== state.termId) ? '' : 'checked'}> Make it the current term</label>
    <label class="btn wide file">Choose CSV file<input type="file" accept=".csv,text/csv" data-action="import-csv" hidden></label>
  </form>`;
}

// ---------- render ----------
const TAB_ORDER = ['home', 'tasks', 'calendar', 'calc', 'archive'];
function setNav() {
  document.querySelectorAll('.tabbar button').forEach((b) => b.setAttribute('aria-current', b.dataset.tab === tab ? 'page' : 'false'));
  $('.tabbar').style.setProperty('--i', TAB_ORDER.indexOf(tab));
}
function render(animate = false) {
  setNav();
  const v = $('#view');
  v.classList.remove('enter');
  v.innerHTML = views[tab]();
  v.dataset.view = tab;
  if (animate) { void v.offsetWidth; v.classList.add('enter'); }
}
function go(t) {
  if (t === tab) { $('#view').scrollTo({ top: 0, behavior: 'smooth' }); return; }
  tab = t; localStorage.setItem('tab', t);
  setNav();
  requestAnimationFrame(() => { render(true); $('#view').scrollTop = 0; });
}
function rerender() { const v = $('#view'), y = v.scrollTop; render(); v.scrollTop = y; }

let lastFocus;
function openSheet(html, mount) {
  lastFocus = document.activeElement;
  $('#sheet-body').innerHTML = html;
  const sh = $('#sheet');
  sh.hidden = false;
  $('.sheet-panel').scrollTop = 0;
  requestAnimationFrame(() => sh.classList.add('open'));
  document.body.classList.add('locked');
  mount && mount();
  const first = $('#sheet-body input:not([type=hidden]):not([type=radio]):not([type=checkbox]), #sheet-body button');
  if (first && !('ontouchstart' in window)) first.focus();
}
let reloadPending = null;
function closeSheet() {
  const sh = $('#sheet');
  if (sh.hidden) return;
  if (reloadPending) { setTimeout(reloadPending, 250); }
  sh.classList.remove('open');
  document.body.classList.remove('locked');
  setTimeout(() => { sh.hidden = true; $('#sheet-body').innerHTML = ''; }, 220);
  lastFocus && lastFocus.focus && lastFocus.focus();
}
let toastTimer;
function toast(msg, ms = 2600) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer);
  if (ms) toastTimer = setTimeout(() => (t.hidden = true), ms);
}

// Save a file: share sheet on phones (reliable in home-screen apps), download elsewhere.
async function saveFile(name, text, type) {
  const blob = new Blob([text], { type });
  const file = new File([blob], name, { type });
  const mobile = matchMedia('(pointer: coarse)').matches;
  if (mobile && navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: name }); return; }
    catch (e) { if (e.name === 'AbortError') return; }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

// ---------- actions ----------
const pickColor = (f) => (f.color.value === 'custom' ? f.customColor.value : f.color.value) || COLORS[0];

const actions = {
  'close-sheet': closeSheet,
  settings: () => openSheet(settingsSheet()),
  reminders: () => openSheet(remindersSheet()),
  'import-open': (el) => openSheet(importSheet({ termId: el && el.dataset.term, past: el && el.dataset.past === '1' })),
  'goto-tasks': (el) => { ui.show = el.dataset.show || 'todo'; ui.subj = 'all'; go('tasks'); },
  'new-task': (el) => {
    const termId = el.dataset.term || state.termId;
    if (!subjectsOf(termId).length) return openSheet(subjectForm({}, termId));
    openSheet(taskForm({}, { due: el.dataset.due, termId: el.dataset.term }));
  },
  'edit-task': (el) => openSheet(taskForm(state.tasks.find((t) => t.id === el.dataset.id))),
  'open-task': (el) => { const t = state.tasks.find((x) => x.id === el.dataset.id); if (t) openSheet(taskDetail(t)); },
  'toggle-done': async (el) => {
    const t = state.tasks.find((x) => x.id === el.dataset.id);
    if (!t) return;
    const st = state.options.statuses;
    if (isDone(t)) t.status = st.find((s) => /progress/i.test(s)) || st[0];
    else t.status = st.find((s) => /^completed$/i.test(s)) || state.options.done[0];
    await save();
    if (el.dataset.close) openSheet(taskDetail(t));
    rerender();
    toast(isDone(t) ? 'Marked done' : 'Marked not done');
  },
  'delete-task': async (el) => {
    const t = state.tasks.find((x) => x.id === el.dataset.id);
    if (!t || !confirm(`Delete “${t.title}”? This can’t be undone.`)) return;
    state.tasks = state.tasks.filter((x) => x !== t);
    await save(); closeSheet(); rerender(); toast('Assignment deleted');
  },
  'new-subject': (el) => openSheet(subjectForm({}, (el && el.dataset.term) || state.termId)),
  'open-subject': (el) => openSheet(subjectForm(state.subjects.find((s) => s.id === el.dataset.id))),
  'delete-subject': async (el) => {
    const s = state.subjects.find((x) => x.id === el.dataset.id);
    if (!s || !confirm(`Delete ${s.code} and all its assignments? This can’t be undone.`)) return;
    state.subjects = state.subjects.filter((x) => x !== s);
    state.tasks = state.tasks.filter((t) => t.subjectId !== s.id);
    await save(); closeSheet(); rerender(); toast('Subject deleted');
  },
  'filter-subj': (el) => { ui.subj = el.dataset.id; rerender(); },
  show: (el) => { ui.show = el.dataset.k; rerender(); },
  'pick-day': (el) => {
    ui.day = el.dataset.day;
    const d = C.parseISO(ui.day);
    if (d.getMonth() !== ui.cal.m) ui.cal = { y: d.getFullYear(), m: d.getMonth() };
    rerender();
  },
  'cal-move': (el) => { const d = new Date(ui.cal.y, ui.cal.m + Number(el.dataset.d), 1); ui.cal = { y: d.getFullYear(), m: d.getMonth() }; rerender(); },
  'cal-today': () => { const d = new Date(); ui.cal = { y: d.getFullYear(), m: d.getMonth() }; ui.day = C.isoDate(d); rerender(); },
  'calc-subj': (el) => { ui.calcSubj = el.dataset.id; rerender(); },
  'set-target': async (el) => {
    const s = state.subjects.find((x) => x.id === ui.calcSubj);
    s.target = Number(el.dataset.v); await save(); rerender();
  },
  'new-term': () => openSheet(termForm()),
  'past-term': () => openSheet(termForm({}, true)),
  'edit-term': (el) => openSheet(termForm(state.terms.find((t) => t.id === el.dataset.id))),
  'delete-term': async (el) => {
    const t = state.terms.find((x) => x.id === el.dataset.id);
    if (!t) return;
    const subs = subjectsOf(t.id), sids = new Set(subs.map((s) => s.id));
    const n = state.tasks.filter((x) => sids.has(x.subjectId)).length;
    const what = subs.length ? ` and everything in it (${subs.length} subject${subs.length === 1 ? '' : 's'}, ${n} assignment${n === 1 ? '' : 's'})` : '';
    if (!confirm(`Delete ${t.name}${what}? This can’t be undone.`)) return;
    state.tasks = state.tasks.filter((x) => !sids.has(x.subjectId));
    state.subjects = state.subjects.filter((s) => s.termId !== t.id);
    state.terms = state.terms.filter((x) => x !== t);
    if (!state.terms.length) { const d = defaultState(); state.terms = d.terms; state.termId = d.termId; }
    if (state.termId === t.id) state.termId = sortedTerms()[0].id;
    delete ui.openTerms[t.id];
    await save(); closeSheet(); rerender(); toast(`${t.name} deleted`);
  },
  'make-current': async (el) => { state.termId = el.dataset.id; await save(); rerender(); toast(`Now on ${term().name}`); },
  'opt-del': async (el) => {
    const list = state.options[el.dataset.k];
    list.splice(Number(el.dataset.i), 1);
    await save(); openSheet(settingsSheet()); $('.sheet-panel').scrollTop = 9999;
  },
  'export-ics': async () => {
    const list = curTasks().filter((t) => !isDone(t) && t.due && C.dueAt(t) > new Date());
    if (!list.length) return toast('No upcoming deadlines to add');
    await saveFile(`uni-deadlines-${C.isoDate()}.ics`, R.buildICS(list, subjectOf, state.settings.remind.offsets), 'text/calendar');
  },
  'ics-one': async (el) => {
    const t = state.tasks.find((x) => x.id === el.dataset.id);
    if (!t.due) return toast('Give it a due date first');
    await saveFile(`${(t.title || 'deadline').replace(/[^\w-]+/g, '-').slice(0, 40)}.ics`, R.buildICS([t], subjectOf, state.settings.remind.offsets), 'text/calendar');
  },
  'test-notify': async () => {
    const reg = navigator.serviceWorker && (await navigator.serviceWorker.getRegistration());
    const opts = { body: 'Reminders are working.', icon: 'icons/book-192.png' };
    try { reg ? await reg.showNotification('U-track', opts) : new Notification('U-track', opts); } catch { toast('Couldn’t show a notification here'); }
  },
  export: async () => {
    await saveFile(`u-track-backup-${C.isoDate()}.json`, JSON.stringify(state, null, 1), 'application/json');
  },
  wipe: async () => {
    const acct = S.status.user ? ' and from your account on every device' : ' on this device';
    if (!confirm(`Erase every term, subject and assignment${acct}? Save a backup first if you might want them back.`)) return;
    const owner = state.owner;
    state = defaultState(); state.owner = owner; await save(); closeSheet(); render(); toast('All data erased');
  },
  'auth-up': async (el) => authDo(el.closest('form'), 'up'),
  'auth-reset': async (el) => {
    const email = el.closest('form').email.value.trim();
    if (!email) return toast('Type your email first, then tap Forgot password');
    try { await S.resetPassword(email); toast('Password reset email sent. Check your inbox.', 4500); }
    catch (e) { toast(S.errorText(e), 4500); }
  },
  'sync-now': () => pushNow(),
  'sign-out': async () => { await S.signOut(); refreshAccount(); toast('Signed out. Your data stays on this device.'); },
  'sign-out-clear': async () => {
    if (!confirm('Sign out and remove your data from this device? It stays in your account, so signing in again brings it back.')) return;
    clearTimeout(pushTimer);
    await pushNow();
    await S.signOut();
    state = defaultState();
    snap = S.snapshot(state);
    await saveState(state);
    closeSheet(); render(); toast('Signed out and cleared this device');
  },
};

async function authDo(f, mode) {
  const email = f.email.value.trim(), pw = f.password.value;
  if (!email || !pw) return toast('Enter your email and a password');
  toast(mode === 'up' ? 'Creating your account…' : 'Signing in…', 0);
  try {
    await (mode === 'up' ? S.signUp(email, pw) : S.signIn(email, pw));
    toast(mode === 'up' ? 'Account created. This device’s data is now in your account.' : 'Signed in. Syncing your data…', 4000);
  } catch (e) { toast(S.errorText(e), 5000); }
}

function readNum(v) { return C.num(v); }
function comboValue(f, name, listKey) {
  const sel = f[name];
  if (sel.value !== '__new') return sel.value;
  const v = f[name + '_new'].value.trim();
  if (v && !state.options[listKey].includes(v)) state.options[listKey].push(v);
  return v;
}

const forms = {
  task: async (f) => {
    const title = f.title.value.trim();
    if (!title) return toast('Give the assignment a name');
    const weight = readNum(f.weight.value), total = readNum(f.total.value), score = readNum(f.score.value);
    if (weight != null && (weight < 0 || weight > 100)) return toast('Weight is a percentage from 0 to 100');
    if (score != null && total == null) return toast('Add the total marks so the score can be worked out');
    const rem = [...f.querySelectorAll('input[name="remind"]:checked')].map((i) => Number(i.value));
    const def = state.settings.remind.offsets;
    const same = rem.length === def.length && rem.every((m) => def.includes(m));
    const data = {
      subjectId: f.subjectId.value, title, due: f.due.value, time: f.time.value,
      priority: (f.querySelector('input[name="priority"]:checked') || {}).value || 'M',
      status: comboValue(f, 'status', 'statuses') || state.options.statuses[0],
      type: comboValue(f, 'type', 'types'), where: comboValue(f, 'where', 'where'),
      weight, total, score, link: f.link.value.trim(), notes: f.notes.value.trim(),
      remind: same ? null : rem,
    };
    const id = f.id.value;
    if (id) Object.assign(state.tasks.find((t) => t.id === id), data);
    else state.tasks.push({ id: uid(), ...data });
    await save(); closeSheet(); rerender();
    toast(id ? 'Saved' : 'Assignment added');
  },
  subject: async (f) => {
    const code = f.code.value.trim();
    if (!code) return toast('Give the subject a code or short name');
    const final = readNum(f.final.value), target = readNum(f.target.value);
    if (final != null && (final < 0 || final > 100)) return toast('Final mark is a percentage from 0 to 100');
    const data = {
      code, name: f.name.value.trim(), color: pickColor(f), termId: f.termId.value,
      credits: readNum(f.credits.value) ?? 6, target, final, letter: f.letter.value.trim(),
    };
    const id = f.id.value;
    if (id) Object.assign(state.subjects.find((s) => s.id === id), data);
    else state.subjects.push({ id: uid(), ...data });
    await save(); closeSheet(); rerender();
    toast(id ? 'Subject saved' : `${code} added`);
  },
  term: async (f) => {
    const name = f.name.value.trim();
    if (!name) return;
    const start = f.start.value.trim(), end = f.end.value.trim(), iso = /^\d{4}-\d{2}-\d{2}$/;
    if ((start && !iso.test(start)) || (end && !iso.test(end))) return toast('Pick the dates from the date picker');
    if (start && end && end < start) return toast('The end date is before the start date');
    let t;
    if (f.id.value) Object.assign((t = state.terms.find((x) => x.id === f.id.value)), { name, start, end });
    else {
      t = { id: uid(), name, start, end };
      state.terms.push(t);
      if (f.makeCurrent && f.makeCurrent.checked) state.termId = t.id;
      ui.openTerms[t.id] = true;
    }
    await save(); closeSheet();
    if (!f.id.value && t.id !== state.termId) { tab === 'archive' ? rerender() : go('archive'); toast(`${name} added. Now add its subjects.`, 4000); return; }
    const rolled = await checkTermEnd();
    rerender(); if (!rolled) toast(f.id.value ? 'Term saved' : `${name} created`);
  },
  reminders: async (f) => {
    const offs = [...f.querySelectorAll('input[name="offsets"]:checked')].map((i) => Number(i.value));
    state.settings.remind.offsets = offs.length ? offs : [1440];
    let on = f.on.checked;
    if (on && R.permission() !== 'granted') {
      const p = await R.ask();
      if (p !== 'granted') { on = false; toast(p === 'unsupported' ? 'Notifications aren’t available here. Use “Add to my calendar”.' : 'Notifications weren’t allowed', 4500); }
    }
    state.settings.remind.on = on;
    await save(); runReminders(); closeSheet(); rerender();
    if (on) toast('Reminders on');
  },
  settings: async (f) => {
    const st = state.settings;
    st.name = f.name.value.trim();
    st.target = readNum(f.target.value) ?? 50;
    st.bands = st.bands.map((b, i) => ({ label: f['bl' + i].value.trim() || b.label, min: readNum(f['bm' + i].value) ?? b.min }));
    state.termId = f.termId.value;
    await save(); closeSheet(); rerender(); toast('Settings saved');
  },
  'opt-add': async (f) => {
    const v = f.v.value.trim(), k = f.k.value;
    if (!v || state.options[k].includes(v)) return;
    state.options[k].push(v);
    await save(); openSheet(settingsSheet()); $('.sheet-panel').scrollTop = 9999;
  },
  noop: () => {},
  auth: (f) => authDo(f, 'in'),
};

async function importBackup(file) {
  try {
    const data = JSON.parse(await file.text());
    if (!data || !Array.isArray(data.terms) || !Array.isArray(data.tasks)) throw 0;
    if (!confirm('Restore this backup? Terms, subjects and assignments in it are merged with what’s here (matching items are replaced).')) return;
    const merge = (cur, inc) => { const m = new Map(cur.map((x) => [x.id, x])); inc.forEach((x) => m.set(x.id, x)); return [...m.values()]; };
    state.terms = merge(state.terms, data.terms);
    state.subjects = merge(state.subjects, data.subjects || []);
    state.tasks = merge(state.tasks, data.tasks);
    for (const k of ['types', 'statuses', 'where']) state.options[k] = [...new Set([...state.options[k], ...((data.options || {})[k] || [])])];
    if (data.settings) state.settings = { ...state.settings, ...data.settings, remind: { ...state.settings.remind, ...(data.settings.remind || {}) } };
    if (data.termId && state.terms.some((t) => t.id === data.termId)) state.termId = data.termId;
    // a fresh install starts with an empty placeholder term: drop it if the backup brought real ones
    state.terms = state.terms.filter((t) => subjectsOf(t.id).length || t.id === state.termId || data.terms.some((d) => d.id === t.id));
    await save(); closeSheet(); render();
    toast(`Restored ${data.terms.length} term${data.terms.length === 1 ? '' : 's'} and ${data.tasks.length} assignment${data.tasks.length === 1 ? '' : 's'}`, 4000);
  } catch { toast('That file isn’t a U-track backup.'); }
}

async function importCSV(file) {
  let items, grades;
  try { ({ items, grades } = readTracker(await file.text())); } catch (e) { return toast(e.message || 'Couldn’t read that file', 4500); }
  if (!items.length && !grades.length) return toast('No assignments found in that file');
  let termId = $('#imp-term').value;
  const makeCurrent = $('#imp-current').checked;
  if (termId === '__new') {
    const name = $('#imp-name').value.trim() || file.name.replace(/\.csv$/i, '').replace(/^.*-\s*/, '') || 'Imported term';
    const first = items.map((i) => i.due).filter(Boolean).sort()[0];
    const typed = $('#imp-start').value.trim();
    const t = { id: uid(), name, start: /^\d{4}-\d{2}$/.test(typed) ? typed : first ? first.slice(0, 7) : '' }; state.terms.push(t); termId = t.id;
  }
  const subs = subjectsOf(termId);
  let added = 0, updated = 0, scored = 0, finals = 0;
  const subjectFor = (code) => {
    let s = subs.find((x) => codeKey(x.code) === codeKey(code));
    if (!s) {
      s = { id: uid(), termId, code, name: '', color: COLORS[state.subjects.length % COLORS.length], credits: 6, target: null, final: null, letter: '' };
      state.subjects.push(s); subs.push(s);
    }
    return s;
  };
  // same assignment = same subject, name, type and due date (two parts can share a name)
  const key = (t) => [t.subjectId, (t.title || '').toLowerCase(), (t.type || '').toLowerCase(), t.due || ''].join('|');
  const existing = new Map(state.tasks.filter((t) => subs.some((x) => x.id === t.subjectId)).map((t) => [key(t), t]));
  for (const it of items) {
    const s = subjectFor(it.subject);
    for (const [k, list] of [['type', 'types'], ['status', 'statuses'], ['where', 'where']]) {
      if (it[k] && !state.options[list].some((o) => o.toLowerCase() === it[k].toLowerCase())) state.options[list].push(it[k]);
    }
    const data = { subjectId: s.id, title: it.title, status: it.status, due: it.due, time: '', priority: it.priority, type: it.type, total: it.total ?? it.scoreOf ?? null, weight: it.weight, where: it.where, notes: it.notes, link: it.link };
    if (it.score != null) { data.score = it.score; if (data.total == null) data.total = 100; scored++; }
    const ex = existing.get(key(data));
    if (ex) { Object.assign(ex, data); existing.delete(key(data)); updated++; }
    else { state.tasks.push({ id: uid(), score: null, remind: null, ...data }); added++; }
  }
  for (const g of grades) {
    const s = subjectFor(g.subject);
    if (g.final != null) s.final = g.final;
    if (g.letter) s.letter = g.letter;
    finals++;
  }
  if (makeCurrent) state.termId = termId;
  ui.openTerms[termId] = true;
  await save(); closeSheet();
  const tm = state.terms.find((t) => t.id === termId);
  const msg = `Imported ${added} assignment${added === 1 ? '' : 's'}${updated ? `, updated ${updated}` : ''}${scored ? ` (${scored} with marks)` : ''}${finals ? ` and ${finals} final grade${finals === 1 ? '' : 's'}` : ''} into ${tm.name}`;
  if (termId !== state.termId) { tab === 'archive' ? render() : go('archive'); toast(msg + (finals ? '' : '. Add final grades from the Archive.'), 5000); }
  else { render(); toast(msg, 4000); }
}

// ---------- reminders loop ----------
let remindTimer;
// Move past an ended term. Runs on open, on return to the app and after a term's dates change.
async function checkTermEnd(quiet = false) {
  const r = rollTerm();
  if (!r) return false;
  await save();
  if (!quiet) toast(`${r.from.name} has ended and is in the Archive. Now on ${r.to.name}.`, 5000);
  return true;
}

function runReminders() {
  clearInterval(remindTimer);
  const go = () => { if (R.tick(state, isDone, subjectOf)) save(); };
  go();
  remindTimer = setInterval(go, 60000);
}

// ---------- events ----------
document.addEventListener('click', (e) => {
  const tabBtn = e.target.closest('[data-tab]');
  if (tabBtn && !e.target.closest('#sheet')) { e.preventDefault(); go(tabBtn.dataset.tab); return; }
  const el = e.target.closest('[data-action]');
  if (!el || el.tagName === 'INPUT' || el.tagName === 'SELECT' || el.disabled) return;
  const fn = actions[el.dataset.action];
  if (fn) { e.preventDefault(); fn(el); }
});
document.addEventListener('change', async (e) => {
  const el = e.target;
  if (el.matches('input[data-action="import"]') && el.files[0]) importBackup(el.files[0]);
  if (el.matches('input[data-action="import-csv"]') && el.files[0]) importCSV(el.files[0]);
  if (el.matches('#imp-term')) $('#imp-new').hidden = el.value !== '__new';
  if (el.matches('select[data-action="sort"]')) { ui.sort = el.value; rerender(); }
  if (el.matches('select[data-combo]')) {
    const inp = el.parentElement.querySelector('input');
    inp.hidden = el.value !== '__new';
    if (!inp.hidden) inp.focus();
  }
  if (el.matches('input[name="customColor"]')) el.parentElement.querySelector('input[type=radio]').checked = true;
  if (el.matches('input[data-action="score-input"]')) {
    const t = state.tasks.find((x) => x.id === el.dataset.id);
    const v = C.num(el.value);
    if (v != null && t.total && v > t.total) { toast(`The most you can get is ${t.total}`); el.value = t.score ?? ''; return; }
    t.score = v;
    if (v != null && !isDone(t)) t.status = state.options.statuses.find((s) => /^completed$/i.test(s)) || t.status;
    await save(); rerender();
  }
  if (el.matches('input[data-action="whatif-input"]')) {
    const s = ui.calcSubj; (ui.whatIf[s] ||= {});
    const v = C.num(el.value);
    if (v == null) delete ui.whatIf[s][el.dataset.id]; else ui.whatIf[s][el.dataset.id] = Math.max(0, Math.min(100, v));
    rerender();
  }
  if (el.matches('input[data-action="target-input"]')) {
    const v = C.num(el.value);
    if (v == null || v < 0 || v > 100) return toast('Target is a percentage from 0 to 100');
    state.subjects.find((x) => x.id === ui.calcSubj).target = v;
    await save(); rerender();
  }
});
// remember which archive terms are open
document.addEventListener('toggle', (e) => { if (e.target.matches && e.target.matches('details.term')) ui.openTerms[e.target.dataset.term] = e.target.open; }, true);
document.addEventListener('submit', (e) => {
  const f = e.target.closest('form[data-form]');
  if (!f) return;
  e.preventDefault();
  forms[f.dataset.form] && forms[f.dataset.form](f);
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeSheet();
  if (e.key === 'Enter' && e.target.matches('input[data-action$="-input"]')) e.target.blur();
});

// iPhone home-screen apps can draw under the status bar while reporting a zero top inset.
function fixTopInset() {
  const probe = document.createElement('div');
  probe.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:env(safe-area-inset-top);visibility:hidden;pointer-events:none';
  document.body.appendChild(probe);
  const env = probe.getBoundingClientRect().height;
  probe.remove();
  const standalone = navigator.standalone || matchMedia('(display-mode: standalone)').matches;
  const root = document.documentElement.style;
  const fullHeight = Math.max(innerHeight, document.documentElement.clientHeight) >= screen.height - 4;
  if (standalone && /iPhone/.test(navigator.userAgent) && env < 20 && fullHeight) {
    const h = screen.height;
    root.setProperty('--safe-t', `${h >= 874 ? 62 : h >= 852 ? 59 : h >= 812 ? 50 : 20}px`);
  } else root.removeProperty('--safe-t');
}

function openFromHash() {
  const m = location.hash.match(/a=([\w]+)/);
  if (!m) return;
  history.replaceState(null, '', location.pathname);
  const t = state.tasks.find((x) => x.id === m[1]);
  if (t) openSheet(taskDetail(t));
}

// ---------- start ----------
async function init() {
  try { state = await loadState(); } catch { state = null; }
  const d = defaultState();
  if (!state) state = d;
  // fill in anything added in later versions
  state.options = { ...d.options, ...state.options };
  state.settings = { ...d.settings, ...state.settings, remind: { ...d.settings.remind, ...(state.settings || {}).remind } };
  state.notified ||= {};
  if (!state.terms.length) { state.terms = d.terms; state.termId = d.termId; }
  if (!state.terms.some((t) => t.id === state.termId)) state.termId = state.terms[0].id;
  const cur = state.terms.find((t) => t.id === state.termId);
  if (cur && !cur.start) cur.start = C.isoDate();
  snap = S.snapshot(state); // what's loaded counts as unchanged
  saveState(state);
  persist();
  if (S.configured()) {
    S.watchAuth(onAuth);
    window.addEventListener('online', () => schedulePush(0));
    document.addEventListener('visibilitychange', () => { if (!document.hidden) schedulePush(300); });
  }
  fixTopInset();
  window.addEventListener('resize', fixTopInset);
  if (!views[tab]) tab = 'home';
  await checkTermEnd();
  render();
  openFromHash();
  runReminders();
  document.addEventListener('visibilitychange', async () => { if (!document.hidden) { await checkTermEnd(); runReminders(); rerender(); } });
  if ('serviceWorker' in navigator) {
    // iPhone keeps Home Screen apps running in the background, so a resumed app would keep old code.
    // Check for a new version on every return to the app, and reload once it has installed.
    const hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.register('sw.js').then((reg) => {
      const check = () => reg.update().catch(() => {});
      document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
      setInterval(check, 30 * 60000);
    }).catch(() => {});
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController || reloadPending) return; // first install, not an update
      reloadPending = () => location.reload();
      if ($('#sheet').hidden) reloadPending(); else toast('Update ready. It installs when you close this panel.', 4000);
    });
    navigator.serviceWorker.addEventListener('message', (e) => {
      const t = e.data && state.tasks.find((x) => x.id === e.data.open);
      if (t) openSheet(taskDetail(t));
    });
  }
}
init();
