// Import a Google Sheets tracker exported as CSV (File → Download → .csv).
// Looks for the header row with "Subject" and "Assignment", then reads each filled row.

export function parseCSV(text) {
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; }
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const lead = (s) => { const m = String(s || '').match(/-?\d+(\.\d+)?/); return m ? parseFloat(m[0]) : null; };
function date(s) {
  s = clean(s);
  let m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/); // dd/mm/yyyy
  if (m) { const y = m[3].length === 2 ? '20' + m[3] : m[3]; return `${y}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`; }
  m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? m[0] : '';
}
// "78", "78/100", "39 / 50" or "78%" → score (and total when the sheet gives one)
function score(raw, total) {
  const s = clean(raw);
  if (!s) return { score: null };
  let m = s.match(/^(-?\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)/);
  if (m) return { score: parseFloat(m[1]), scoreOf: parseFloat(m[2]) };
  m = s.match(/^(-?\d+(?:\.\d+)?)\s*%$/);
  if (m) return total ? { score: Math.round(parseFloat(m[1]) * total) / 100 } : { score: parseFloat(m[1]), scoreOf: 100 };
  const n = lead(s);
  return { score: n };
}
const PRI = { high: 'H', h: 'H', medium: 'M', med: 'M', m: 'M', low: 'L', l: 'L' };

// Subject codes match however they're spaced or cased: "BCM115" = "BCM 115".
export const codeKey = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
// "(2.1 - 2.20)" and "(2.1 - 2.2)" name the same parts: compare the numbers, not the text.
const rangeKey = (s) => { const m = String(s || '').match(/\(([^)]*)\)/); return m ? (m[1].match(/\d+(?:\.\d+)?/g) || []).map((n) => parseFloat(n)).join('-') : ''; };
const shared = (s) => /\([^)]*\d[^)]*[-–][^)]*\d[^)]*\)/.test(String(s || ''));
const r2 = (n) => Math.round(n * 100) / 100;

// "81/D", "81 D", "D (81)", "81", "HD" → { final, letter }
function grade(s) {
  s = clean(s);
  const n = s.match(/\d+(?:\.\d+)?/), l = s.replace(/\d+(?:\.\d+)?/g, '').match(/[A-Za-z+]{1,3}/);
  return { final: n ? parseFloat(n[0]) : null, letter: l ? l[0].toUpperCase() : '' };
}

export function readTracker(text) {
  const rows = parseCSV(text);
  const h = rows.findIndex((r) => r.some((c) => /^subject$/i.test(clean(c))) && r.some((c) => /^assignment$/i.test(clean(c))));
  if (h < 0) throw new Error('No header row with “Subject” and “Assignment” found.');
  const head = rows[h].map((c) => clean(c).toLowerCase());
  const col = (...names) => head.findIndex((c) => names.some((n) => c === n || c.startsWith(n)));
  const C = {
    done: 0, subject: col('subject'), title: col('assignment'), status: col('status'), due: col('due'),
    priority: col('priority'), type: col('type'), total: col('total'), weight: col('weight'),
    where: col('where'), notes: col('notes'), link: col('link'),
    // older sheets may have a column for the mark you got
    score: head.findIndex((c) => /^(score|my score|my mark|mark received|marks received|marks obtained|marks achieved|result|mark)$|score|obtained|received|achieved/.test(c) && !/total|weight/.test(c)),
  };
  const get = (r, k) => (C[k] >= 0 ? r[C[k]] ?? '' : '');
  const items = [], grades = [];
  let inGrades = false;
  for (const r of rows.slice(h + 1)) {
    const cells = r.map(clean);
    // a "Grades:" block under the table lists each subject's final mark, like "BCM 110 | 81/D"
    if (cells.some((c) => /^(final )?grades?:?$/i.test(c))) { inGrades = true; continue; }
    if (inGrades) {
      const filled = cells.filter(Boolean);
      if (filled.length >= 2) { const g = grade(filled[1]); if (g.final != null || g.letter) grades.push({ subject: filled[0], ...g }); }
      continue;
    }
    const subject = clean(get(r, 'subject')), title = clean(get(r, 'title'));
    if (!subject || !title) continue;
    const ticked = /^true$/i.test(clean(r[0]));
    items.push({
      subject, title,
      status: clean(get(r, 'status')) || (ticked ? 'Completed' : 'Not started'),
      due: date(get(r, 'due')),
      priority: PRI[clean(get(r, 'priority')).toLowerCase()] || 'M',
      type: clean(get(r, 'type')),
      totalRaw: clean(get(r, 'total')),
      total: lead(get(r, 'total')),
      weightRaw: clean(get(r, 'weight')),
      weight: lead(get(r, 'weight')),
      where: clean(get(r, 'where')),
      notes: String(get(r, 'notes') || '').trim(),
      link: clean(get(r, 'link')),
      ...score(get(r, 'score'), lead(get(r, 'total'))),
    });
  }

  // Total marks like "70 (3.1 - 3.2)" are shared by those parts: each part gets its share.
  const markGroups = {};
  for (const it of items) if (shared(it.totalRaw) && it.total != null) (markGroups[codeKey(it.subject) + '|' + it.total + '|' + rangeKey(it.totalRaw)] ||= []).push(it);
  for (const it of items) it.marks = it.total;
  for (const g of Object.values(markGroups)) if (g.length > 1) for (const it of g) it.marks = it.total / g.length;

  // A weighting like "40% (3.1 - 3.3)" is shared by those parts: split it in proportion to
  // each part's marks (70 + 70 + 30 marks → 14% + 14% + 12%), or evenly if marks are missing.
  const wGroups = {};
  for (const it of items) if (shared(it.weightRaw) && it.weight != null) (wGroups[codeKey(it.subject) + '|' + it.weight + '|' + rangeKey(it.weightRaw)] ||= []).push(it);
  for (const g of Object.values(wGroups)) {
    if (g.length < 2) continue;
    const W = g[0].weight, sum = g.reduce((a, it) => a + (it.marks || 0), 0);
    const byMarks = g.every((it) => it.marks > 0);
    for (const it of g) it.weight = r2(byMarks ? (W * it.marks) / sum : W / g.length);
  }
  for (const it of items) {
    const note = [];
    if (shared(it.totalRaw) && it.marks !== it.total) { note.push(`total marks ${it.totalRaw}`); it.total = r2(it.marks); }
    if (shared(it.weightRaw)) note.push(`weighting ${it.weightRaw}`);
    if (note.length) it.notes = (it.notes ? it.notes + '\n\n' : '') + `From the sheet: ${note.join(', ')}.`;
    delete it.marks;
  }
  return { items, grades };
}
