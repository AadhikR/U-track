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

export function readTracker(text) {
  const rows = parseCSV(text);
  const h = rows.findIndex((r) => r.some((c) => /^subject$/i.test(clean(c))) && r.some((c) => /^assignment$/i.test(clean(c))));
  if (h < 0) throw new Error('No header row with “Subject” and “Assignment” found.');
  const head = rows[h].map((c) => clean(c).toLowerCase());
  const col = (...names) => head.findIndex((c) => names.some((n) => c === n || c.startsWith(n)));
  const C = {
    subject: col('subject'), title: col('assignment'), status: col('status'), due: col('due'),
    priority: col('priority'), type: col('type'), total: col('total'), weight: col('weight'),
    where: col('where'), notes: col('notes'), link: col('link'),
    // older sheets may have a column for the mark you got
    score: head.findIndex((c) => /^(score|my score|my mark|mark received|marks received|marks obtained|marks achieved|result|mark)$|score|obtained|received|achieved/.test(c) && !/total|weight/.test(c)),
  };
  const get = (r, k) => (C[k] >= 0 ? r[C[k]] : '');
  const items = [];
  for (const r of rows.slice(h + 1)) {
    const subject = clean(get(r, 'subject')), title = clean(get(r, 'title'));
    if (!subject || !title) continue;
    items.push({
      subject, title,
      status: clean(get(r, 'status')) || 'Not started',
      due: date(get(r, 'due')),
      priority: PRI[clean(get(r, 'priority')).toLowerCase()] || 'M',
      type: clean(get(r, 'type')),
      total: lead(get(r, 'total')),
      weightRaw: clean(get(r, 'weight')),
      weight: lead(get(r, 'weight')),
      where: clean(get(r, 'where')),
      notes: String(get(r, 'notes') || '').trim(),
      link: clean(get(r, 'link')),
      ...score(get(r, 'score'), lead(get(r, 'total'))),
    });
  }
  // "40% (3.1 - 3.2)" means one weighting shared by several parts: split it between them.
  const groups = {};
  for (const it of items) if (/\(.*-.*\)/.test(it.weightRaw)) (groups[it.subject + '|' + it.weightRaw] ||= []).push(it);
  for (const g of Object.values(groups)) if (g.length > 1) for (const it of g) it.weight = Math.round((it.weight / g.length) * 100) / 100;
  return items;
}
