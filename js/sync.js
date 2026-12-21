// Optional account sync through Firebase (Auth + Firestore). The app still works fully offline;
// this only copies the data to the signed-in account and pulls changes from other devices.
// Firebase loads only when someone signs in, so offline users never download it.
import { FIREBASE } from './firebase-config.js';

const SDK = 'https://www.gstatic.com/firebasejs/13.5.1/';
const COLLS = ['terms', 'subjects', 'tasks'];
export const configured = () => !!(FIREBASE && FIREBASE.apiKey && FIREBASE.projectId);

// ---------- change tracking + merge (pure, no Firebase) ----------
const sig = (o) => { const { u, ...rest } = o; return JSON.stringify(rest); };
const metaSig = (s) => JSON.stringify({ options: s.options, settings: s.settings, termId: s.termId });

// What the state looked like at the last save, so the next save can tell what changed.
export function snapshot(state) {
  const items = {};
  for (const k of COLLS) for (const x of state[k]) items[x.id] = sig(x);
  return { items, meta: metaSig(state) };
}
// Stamp edited items with the time, and remember deletions, so devices can merge item by item.
export function stamp(state, snap, now = Date.now()) {
  state.deleted ||= {};
  const seen = new Set();
  for (const k of COLLS) for (const x of state[k]) {
    seen.add(x.id);
    if (snap.items[x.id] !== sig(x)) x.u = now;
  }
  for (const id of Object.keys(snap.items)) if (!seen.has(id)) state.deleted[id] = now;
  if (metaSig(state) !== snap.meta) state.metaU = now;
}
// The part of the state that travels between devices.
export const synced = (s) => ({ terms: s.terms, subjects: s.subjects, tasks: s.tasks, deleted: s.deleted || {}, options: s.options, settings: s.settings, termId: s.termId, metaU: s.metaU || 0 });

// Newest edit of each item wins; a deletion wins over older edits.
export function merge(a, b) {
  const deleted = { ...(a.deleted || {}) };
  for (const [id, t] of Object.entries(b.deleted || {})) deleted[id] = Math.max(deleted[id] || 0, t);
  const out = { deleted };
  for (const k of COLLS) {
    const m = new Map();
    for (const x of [...(a[k] || []), ...(b[k] || [])]) {
      const cur = m.get(x.id);
      if (!cur || (x.u || 0) > (cur.u || 0)) m.set(x.id, x);
    }
    out[k] = [...m.values()].filter((x) => !(deleted[x.id] >= (x.u || 0) && deleted[x.id]));
  }
  // a brand-new device starts with an empty placeholder term: drop it once real terms arrive
  const used = new Set(out.subjects.map((s) => s.termId));
  const kept = out.terms.filter((t) => used.has(t.id) || t.u);
  if (kept.length) out.terms = kept;
  // settings: the newer side wins; on a tie the account's copy (b) wins over a fresh device
  const meta = (a.metaU || 0) > (b.metaU || 0) ? a : b;
  const options = { ...meta.options };
  // never-edited on both sides: keep every option from both, so nothing imported gets lost
  if ((a.metaU || 0) === (b.metaU || 0)) for (const k of ['types', 'statuses', 'where', 'done']) {
    const other = (meta === a ? b : a).options || {};
    if (Array.isArray(options[k]) && Array.isArray(other[k])) options[k] = [...new Set([...options[k], ...other[k]])];
  }
  Object.assign(out, { options, settings: meta.settings, termId: meta.termId, metaU: Math.max(a.metaU || 0, b.metaU || 0) });
  if (!out.terms.some((t) => t.id === out.termId)) out.termId = (out.terms[out.terms.length - 1] || {}).id;
  return out;
}
export const same = (a, b) => JSON.stringify(synced(a)) === JSON.stringify(synced(b));

// ---------- Firebase ----------
let fb = null;
async function load() {
  if (fb) return fb;
  const [{ initializeApp }, A, F] = await Promise.all([
    import(SDK + 'firebase-app.js'), import(SDK + 'firebase-auth.js'), import(SDK + 'firebase-firestore.js'),
  ]);
  const app = initializeApp(FIREBASE);
  fb = { A, F, auth: A.getAuth(app), db: F.getFirestore(app) };
  return fb;
}
const ref = (uid) => fb.F.doc(fb.db, 'users', uid);
const parse = (snap) => { try { return snap.exists() ? JSON.parse(snap.data().data) : null; } catch { return null; } };

export const status = { user: null, state: 'off', at: null, error: '' };

export async function watchAuth(cb) {
  if (!configured()) return;
  try { await load(); } catch { status.state = 'offline'; return; }
  fb.A.onAuthStateChanged(fb.auth, (u) => { status.user = u ? { uid: u.uid, email: u.email } : null; cb(status.user); });
}

const MSG = {
  'auth/invalid-credential': 'Wrong email or password.',
  'auth/wrong-password': 'Wrong email or password.',
  'auth/user-not-found': 'No account with that email. Create one instead.',
  'auth/email-already-in-use': 'There’s already an account with that email. Sign in instead.',
  'auth/weak-password': 'Use a password of at least 6 characters.',
  'auth/invalid-email': 'That email address doesn’t look right.',
  'auth/missing-password': 'Enter your password.',
  'auth/network-request-failed': 'No connection. Try again when you’re online.',
  'auth/too-many-requests': 'Too many tries. Wait a few minutes and try again.',
  'auth/api-key-not-valid.-please-pass-a-valid-api-key.': 'Sync isn’t set up correctly (check js/firebase-config.js).',
  'auth/configuration-not-found': 'Email sign-in isn’t switched on in Firebase yet.',
  'auth/operation-not-allowed': 'Email sign-in isn’t switched on in Firebase yet.',
};
export const errorText = (e) => MSG[e && e.code] || (e && e.message) || 'Something went wrong.';

export async function signIn(email, pw) { await load(); return fb.A.signInWithEmailAndPassword(fb.auth, email, pw); }
export async function signUp(email, pw) { await load(); return fb.A.createUserWithEmailAndPassword(fb.auth, email, pw); }
export async function resetPassword(email) { await load(); return fb.A.sendPasswordResetEmail(fb.auth, email); }
export async function signOut() { stop(); if (fb) await fb.A.signOut(fb.auth); }

// Merge this device's data with the account's copy and write the result back, atomically.
export async function push(local) {
  const uid = status.user && status.user.uid;
  if (!uid) return null;
  status.state = 'syncing';
  try {
    const merged = await fb.F.runTransaction(fb.db, async (tx) => {
      const remote = parse(await tx.get(ref(uid)));
      const m = remote ? merge(synced(local), remote) : synced(local);
      tx.set(ref(uid), { data: JSON.stringify(m), updatedAt: fb.F.serverTimestamp(), v: 1 });
      return m;
    });
    Object.assign(status, { state: 'synced', at: new Date(), error: '' });
    return merged;
  } catch (e) {
    Object.assign(status, { state: navigator.onLine ? 'error' : 'offline', error: errorText(e) });
    throw e;
  }
}

// Live updates from other devices.
let unsub = null;
export function listen(onRemote) {
  stop();
  const uid = status.user && status.user.uid;
  if (!uid) return;
  unsub = fb.F.onSnapshot(ref(uid), (snap) => {
    const remote = parse(snap);
    if (remote) { Object.assign(status, { state: 'synced', at: new Date() }); onRemote(remote); }
  }, () => { status.state = navigator.onLine ? 'error' : 'offline'; });
}
function stop() { if (unsub) { unsub(); unsub = null; } }
