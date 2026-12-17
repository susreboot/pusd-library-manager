'use strict';
/*
 * PUSD Library Manager
 * Zero-dependency Node.js server (Node 18+). No "npm install" required.
 *
 *   node server.js                     -> http://localhost:3000
 *   node server.js --port=8080         -> custom port
 *   node server.js --new-override-pin  -> make a new override PIN, save it to data/OVERRIDE-PIN.txt, exit
 *
 * Built for a single, locked-down kiosk PC in a correctional library, operated by inmate
 * library clerks under civilian supervisors. Security rules that follow from that:
 *   - The server only listens on this PC's loopback address; no other device can reach it.
 *   - Every person has their own account and PIN; every change is written to the audit log.
 *   - Clerks run the library day to day; only supervisors see reading history, accounts and settings.
 *   - The browser never uploads or downloads files (kiosk file dialogs are an escape route):
 *     imports, exports and backups use folders inside data/, which only Windows admins can open.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// ---------- configuration ----------
const argPort = (process.argv.find(a => a.startsWith('--port=')) || '').split('=')[1];
const PORT = parseInt(argPort || process.env.PORT, 10) || 3000;
const LOOPBACK_HOSTS = ['127.0.0.1', '::1'];
const isLoopback = ip => /^(127\.|::1$|::ffff:127\.)/.test(ip || '');
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const PUBLIC_DIR = path.join(__dirname, 'public');
const FILES = {
  config: path.join(DATA_DIR, 'config.json'),
  staff: path.join(DATA_DIR, 'staff.json'),
  books: path.join(DATA_DIR, 'books.json'),
  patrons: path.join(DATA_DIR, 'patrons.json'),
  loans: path.join(DATA_DIR, 'loans.json'),
  override: path.join(DATA_DIR, 'OVERRIDE-PIN.txt'),
};
const AUDIT_DIR = path.join(DATA_DIR, 'audit');
const BACKUP_DIR = path.join(DATA_DIR, 'backups');
const IMPORT_DIR = path.join(DATA_DIR, 'import');
const EXPORT_DIR = path.join(DATA_DIR, 'export');

const DEFAULT_USERNAME = 'admin';
const DEFAULT_PIN = '12345678';
const MAX_FAILED_LOGINS = 5;
const LOCKOUT_MS = 15 * 60 * 1000;
const MAX_BODY_BYTES = 256 * 1024;
const PAGE_SIZE = 50;
const BACKUPS_KEPT = 30;
const PIN_RULES = { clerk: [6, 8], supervisor: [8, 12] };

const DEFAULT_CATEGORIES = [
  'Fiction', 'Non-fiction', 'Mystery', 'Science Fiction', 'Fantasy', 'Western', 'Romance', 'Urban Fiction',
  'Biography', 'History', 'Religion', 'Self-help', 'Education', 'Law', 'Reference', 'Spanish', 'Graphic Novel',
];
const DEFAULT_SETTINGS = {
  libraryName: 'PUSD Library',
  facilityName: '',
  loanDays: 14,
  maxLoans: 3,
  blockAtOverdue: 1,      // a patron with this many overdue books can't borrow more (0 = never block)
  maxRenewals: 1,
  idleMinutes: 5,         // log out after this many minutes without use
  categories: DEFAULT_CATEGORIES,
};

// ---------- storage ----------
for (const d of [DATA_DIR, AUDIT_DIR, BACKUP_DIR, IMPORT_DIR, EXPORT_DIR]) fs.mkdirSync(d, { recursive: true });

function readJSON(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) {
    if (e.code !== 'ENOENT') console.error(`Could not read ${file}:`, e.message);
    return fallback;
  }
}
function writeJSON(file, data) {
  // Write to a temp file then rename, so a power cut never leaves a half-written file.
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 1));
  if (fs.existsSync(file)) fs.copyFileSync(file, file + '.bak');
  fs.renameSync(tmp, file);
}

const hashPin = (pin, salt) => crypto.scryptSync(String(pin), salt, 32).toString('hex');
function hashMatches(pin, salt, hash) {
  if (typeof pin !== 'string' || !salt || !hash) return false;
  const a = Buffer.from(hashPin(pin, salt), 'hex');
  const b = Buffer.from(hash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
function newPinHash(pin) { const pinSalt = crypto.randomBytes(16).toString('hex'); return { pinSalt, pinHash: hashPin(pin, pinSalt) }; }
// Spend the same time on unknown usernames, so response times don't reveal which accounts exist.
const DUMMY = newPinHash('0000000000');

const db = {
  config: readJSON(FILES.config, null) || {},
  staff: readJSON(FILES.staff, []),
  books: readJSON(FILES.books, []),
  patrons: readJSON(FILES.patrons, []),
  loans: readJSON(FILES.loans, []),
};
for (const k of ['staff', 'books', 'patrons', 'loans']) if (!Array.isArray(db[k])) db[k] = [];
db.config.settings = { ...DEFAULT_SETTINGS, ...(db.config.settings || {}) };
const save = name => writeJSON(FILES[name], db[name]);

if (!db.staff.length) {
  db.staff.push({
    id: crypto.randomUUID(), username: DEFAULT_USERNAME, name: 'Library Supervisor', role: 'supervisor',
    active: true, mustChangePin: true, pinIsDefault: true, created: new Date().toISOString(), ...newPinHash(DEFAULT_PIN),
  });
  save('staff');
}

/*
 * Override PIN: a random 10-digit PIN made on first run, for a manager to keep. It only allows
 * managing staff accounts (for example resetting a supervisor's forgotten PIN or unlocking an account).
 */
function setOverridePin(pin, { writeFile }) {
  db.config.overrideSalt = crypto.randomBytes(16).toString('hex');
  db.config.overrideHash = hashPin(pin, db.config.overrideSalt);
  save('config');
  if (writeFile) {
    fs.writeFileSync(FILES.override, [
      'PUSD Library Manager - OVERRIDE PIN',
      '===================================',
      '',
      `Override PIN:  ${pin}`,
      `Created:       ${new Date().toLocaleString()}`,
      '',
      'If a supervisor PIN is forgotten or an account is locked, choose "Use override PIN" on the',
      'login screen. It only allows managing staff accounts: reset PINs, unlock and add supervisors.',
      '',
      '1. Write this PIN down and keep it locked away (for example, with the principal).',
      '2. Then DELETE this file.',
      '',
      'Lost it? Sign in to Windows as an administrator and run windows\\new-override-pin.bat as administrator.',
      '',
    ].join('\r\n'));
  } else if (fs.existsSync(FILES.override)) {
    fs.unlinkSync(FILES.override);
  }
}
function newRandomOverridePin() {
  const pin = String(crypto.randomInt(1e9, 1e10));
  setOverridePin(pin, { writeFile: true });
  return pin;
}
if (!db.config.overrideHash) newRandomOverridePin();
else save('config');

if (process.argv.includes('--new-override-pin')) {
  newRandomOverridePin();
  console.log('A new override PIN was created. The old override PIN no longer works.');
  console.log(`It is saved in: ${FILES.override}`);
  console.log('Write it down, keep it safe, then delete that file.');
  process.exit(0);
}
function refreshOverrideFromDisk() {
  const disk = readJSON(FILES.config, null);
  if (disk && disk.overrideHash) { db.config.overrideSalt = disk.overrideSalt; db.config.overrideHash = disk.overrideHash; }
}
const overrideMatches = pin => { refreshOverrideFromDisk(); return hashMatches(pin, db.config.overrideSalt, db.config.overrideHash); };

// ---------- audit log (one JSON line per action, one file per month) ----------
function audit(who, action, detail = '') {
  const t = new Date();
  const line = JSON.stringify({ t: t.toISOString(), who, action, detail: String(detail).slice(0, 500) }) + '\n';
  try { fs.appendFileSync(path.join(AUDIT_DIR, `${ymd(t).slice(0, 7)}.jsonl`), line); }
  catch (e) { console.error('Could not write the audit log:', e.message); }
}
const whoOf = u => (u ? `${u.name} (${u.username})` : 'unknown');

// ---------- dates (plain local "YYYY-MM-DD" strings) ----------
const pad = n => String(n).padStart(2, '0');
const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const today = () => ymd(new Date());
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const toUTC = s => { const [y, m, d] = s.split('-').map(Number); return Date.UTC(y, m - 1, d); };
const validDate = s => typeof s === 'string' && DATE_RE.test(s) && new Date(toUTC(s)).toISOString().slice(0, 10) === s;
const addDays = (s, n) => new Date(toUTC(s) + n * 86400000).toISOString().slice(0, 10);
const daysBetween = (a, b) => Math.round((toUTC(b) - toUTC(a)) / 86400000);

// ---------- automatic backups ----------
function backupData() {
  return {
    app: 'PUSD Library Manager', exported: new Date().toISOString(),
    settings: db.config.settings,
    books: db.books, patrons: db.patrons, loans: db.loans,
  };
}
function writeBackup(reason) {
  const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
  const name = `library-backup-${stamp}${reason === 'auto' ? '' : '-' + reason}.json`;
  fs.writeFileSync(path.join(BACKUP_DIR, name), JSON.stringify(backupData()));
  const all = fs.readdirSync(BACKUP_DIR).filter(f => f.endsWith('.json')).sort();
  for (const old of all.slice(0, Math.max(0, all.length - BACKUPS_KEPT))) fs.unlinkSync(path.join(BACKUP_DIR, old));
  return name;
}
function autoBackup() {
  const day = today();
  if (db.config.lastAutoBackup === day) return;
  try { writeBackup('auto'); db.config.lastAutoBackup = day; save('config'); }
  catch (e) { console.error('Automatic backup failed:', e.message); }
}

// ---------- lookups ----------
const norm = s => String(s || '').trim().toLowerCase();
const str = (v, max) => (typeof v === 'string' ? v.trim().replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, max) : typeof v === 'number' ? String(v).slice(0, max) : '');
const int = (v, lo, hi, dflt) => { const n = parseInt(v, 10); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt; };
const settings = () => db.config.settings;

/*
 * Books are tracked by ISBN, not by individual copy: a book record has a number of copies, and
 * copies of the same book are interchangeable. Available = copies - copies checked out.
 */
let index = null;
function reindex() {
  const byIsbn = new Map(), activeByBook = new Map(), activeByPatron = new Map();
  for (const b of db.books) if (b.isbn) byIsbn.set(b.isbn, b);
  for (const l of db.loans) {
    if (l.returned) continue;
    if (!activeByBook.has(l.bookId)) activeByBook.set(l.bookId, []);
    activeByBook.get(l.bookId).push(l);
    if (!activeByPatron.has(l.patronId)) activeByPatron.set(l.patronId, []);
    activeByPatron.get(l.patronId).push(l);
  }
  index = { byIsbn, activeByBook, activeByPatron };
}
reindex();
const bookById = id => db.books.find(b => b.id === id);
const bookByIsbn = raw => { const r = parseIsbn(raw); return r.isbn ? index.byIsbn.get(r.isbn) : undefined; };
const patronById = id => db.patrons.find(p => p.id === id);
const patronByNumber = num => db.patrons.find(p => norm(p.number) === norm(num));
const isOverdue = l => !l.returned && l.due < today();
const outCount = b => (index.activeByBook.get(b.id) || []).length;

function bookView(b) {
  const out = outCount(b);
  return { ...b, copies: b.copies || 0, out, available: Math.max(0, (b.copies || 0) - out), lost: b.lost || 0, damaged: b.damaged || 0 };
}
function loanView(l, user) {
  const p = patronById(l.patronId);
  const v = {
    id: l.id, isbn: l.isbn || '', bookId: l.bookId, title: l.title, author: l.author || '',
    out: l.out, due: l.due, returned: l.returned || '', renewals: l.renewals || 0, lost: !!l.lost,
    overdue: isOverdue(l), daysOverdue: isOverdue(l) ? daysBetween(l.due, today()) : 0,
    patronId: l.patronId, patronNumber: p ? p.number : '', patronName: p ? `${p.lastName}, ${p.firstName}` : '(deleted patron)',
  };
  Object.assign(v, { housing: p ? p.housing : '', outBy: l.outBy || '', inBy: l.inBy || '', returnNote: l.returnNote || '' });
  return v;
}
function borrowStatus(p) {
  const s = settings();
  const active = index.activeByPatron.get(p.id) || [];
  const overdue = active.filter(isOverdue).length;
  const limit = p.maxLoans || s.maxLoans;
  const reasons = [];
  if (p.status !== 'active') reasons.push('Patron is not active.');
  if (active.length >= limit) reasons.push(`Already has ${active.length} of ${limit} books allowed.`);
  if (s.blockAtOverdue > 0 && overdue >= s.blockAtOverdue) reasons.push(`Has ${overdue} overdue book${overdue === 1 ? '' : 's'}.`);
  return { canBorrow: !reasons.length, reasons, onLoan: active.length, overdue, limit };
}
/** What a user may see of a patron. Only supervisors see past reading history. */
function patronView(p, user, { full = false } = {}) {
  const v = {
    id: p.id, number: p.number, lastName: p.lastName, firstName: p.firstName, status: p.status, housing: p.housing || '',
    notes: p.notes || '', maxLoans: p.maxLoans || 0, created: p.created, ...borrowStatus(p),
  };
  if (full) {
    v.loans = (index.activeByPatron.get(p.id) || []).map(l => loanView(l, user)).sort((a, b) => a.due.localeCompare(b.due));
    if (user.role === 'supervisor') { // reading history is private; only supervisors see it
      v.history = db.loans.filter(l => l.patronId === p.id && l.returned)
        .sort((a, b) => b.returned.localeCompare(a.returned)).slice(0, 200).map(l => loanView(l, user));
    }
  }
  return v;
}
function matchesAll(hay, q) {
  const terms = norm(q).split(/\s+/).filter(Boolean);
  const h = norm(hay);
  return terms.every(t => h.includes(t));
}
function page(list, p) {
  const pg = int(p, 1, 1e6, 1);
  return { total: list.length, page: pg, pageSize: PAGE_SIZE, items: list.slice((pg - 1) * PAGE_SIZE, pg * PAGE_SIZE) };
}

// ---------- validation ----------
/**
 * ISBN-10 or ISBN-13, with or without dashes/spaces. Returns the ISBN-13 (ISBN-10s are converted,
 * so either number printed in a book finds it), '' for blank, or an error for a mistyped number.
 */
function parseIsbn(raw) {
  const s = String(raw || '').toUpperCase().replace(/[\s-]/g, '');
  if (!s) return { isbn: '' };
  if (/^\d{9}[\dX]$/.test(s)) {
    let sum = 0;
    for (let i = 0; i < 10; i++) sum += (s[i] === 'X' ? 10 : Number(s[i])) * (10 - i);
    if (sum % 11) return { error: `ISBN ${raw} is not valid. Check that it was typed correctly.` };
    const core = '978' + s.slice(0, 9);
    return { isbn: core + isbn13Check(core) };
  }
  if (/^97[89]\d{10}$/.test(s)) {
    if (isbn13Check(s.slice(0, 12)) !== s[12]) return { error: `ISBN ${raw} is not valid. Check that it was typed correctly.` };
    return { isbn: s };
  }
  return { error: `"${String(raw).slice(0, 20)}" is not an ISBN. ISBNs have 10 or 13 digits (look on the back cover or the copyright page).` };
}
function isbn13Check(twelve) {
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(twelve[i]) * (i % 2 ? 3 : 1);
  return String((10 - (sum % 10)) % 10);
}
const looksLikeIsbn = s => /^[\dXx\s-]{10,17}$/.test(String(s || '').trim()) && String(s).replace(/\D/g, '').length >= 9;

function cleanBook(input, existingId) {
  const parsed = parseIsbn(input.isbn);
  if (parsed.error) return { error: parsed.error };
  const b = {
    title: str(input.title, 200), author: str(input.author, 120), isbn: parsed.isbn,
    category: str(input.category, 40), callNumber: str(input.callNumber, 40), publisher: str(input.publisher, 100),
    year: str(input.year, 4).replace(/\D/g, ''), notes: str(input.notes, 500),
    copies: int(input.copies, 0, 999, 1),
  };
  if (!b.title) return { error: 'Title is required.' };
  const dup = b.isbn && index.byIsbn.get(b.isbn);
  if (dup && dup.id !== existingId) return { error: `ISBN ${b.isbn} is already in the catalog as "${dup.title}". Open that book and add copies instead.`, duplicate: dup.id };
  return { book: b };
}
function cleanPatron(input, existingId, user) {
  const p = {
    number: str(input.number, 20), lastName: str(input.lastName, 50), firstName: str(input.firstName, 50),
    housing: str(input.housing, 40), notes: str(input.notes, 300),
    status: input.status === 'inactive' ? 'inactive' : 'active', maxLoans: int(input.maxLoans, 0, 20, 0),
  };
  if (!p.number) return { error: 'ID number is required.' };
  if (!/^[A-Za-z0-9-]+$/.test(p.number)) return { error: 'ID number may only use letters, numbers and dashes.' };
  if (!p.lastName) return { error: 'Last name is required.' };
  // A patron's personal loan limit is a supervisor decision; clerks keep whatever is set.
  if (user && user.role !== 'supervisor') { const old = existingId && patronById(existingId); p.maxLoans = old ? old.maxLoans || 0 : 0; }
  const dup = patronByNumber(p.number);
  if (dup && dup.id !== existingId) return { error: `ID number ${p.number} already belongs to ${dup.lastName}, ${dup.firstName}.` };
  return { patron: p };
}
function cleanSettings(input) {
  const s = { ...settings() };
  if (input.libraryName !== undefined) s.libraryName = str(input.libraryName, 80) || s.libraryName;
  if (input.facilityName !== undefined) s.facilityName = str(input.facilityName, 80);
  if (input.loanDays !== undefined) s.loanDays = int(input.loanDays, 1, 120, s.loanDays);
  if (input.maxLoans !== undefined) s.maxLoans = int(input.maxLoans, 1, 20, s.maxLoans);
  if (input.blockAtOverdue !== undefined) s.blockAtOverdue = int(input.blockAtOverdue, 0, 20, s.blockAtOverdue);
  if (input.maxRenewals !== undefined) s.maxRenewals = int(input.maxRenewals, 0, 10, s.maxRenewals);
  if (input.idleMinutes !== undefined) s.idleMinutes = int(input.idleMinutes, 1, 30, s.idleMinutes);
  if (Array.isArray(input.categories)) {
    const cats = [...new Set(input.categories.map(c => str(c, 40)).filter(Boolean))].slice(0, 100);
    if (cats.length) s.categories = cats;
  }
  return s;
}
function pinError(pin, role) {
  const [lo, hi] = PIN_RULES[role] || PIN_RULES.clerk;
  if (typeof pin !== 'string' || !new RegExp(`^\\d{${lo},${hi}}$`).test(pin)) return `PIN must be ${lo}–${hi} digits.`;
  if (/^(\d)\1+$/.test(pin) || '01234567890123456789'.includes(pin) || '98765432109876543210'.includes(pin)) return 'PIN is too easy to guess. Avoid repeated or sequential digits.';
  if (pin === DEFAULT_PIN) return 'Choose a PIN other than the default.';
  if (overrideMatches(pin)) return 'Choose a different PIN.';
  return null;
}

// ---------- CSV ----------
function parseCSV(text) {
  text = text.replace(/^\uFEFF/, '');
  const rows = []; let row = [], field = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else q = false; }
      else field += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some(v => v.trim())) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some(v => v.trim())) rows.push(row);
  return rows;
}
function csvObjects(text, aliases) {
  const rows = parseCSV(text);
  if (!rows.length) return [];
  const keyOf = h => { const n = norm(h).replace(/[^a-z0-9]/g, ''); return Object.keys(aliases).find(k => aliases[k].includes(n)); };
  const keys = rows[0].map(keyOf);
  return rows.slice(1).map((r, i) => {
    const o = { _line: i + 2 };
    keys.forEach((k, j) => { if (k) o[k] = (r[j] || '').trim(); });
    return o;
  });
}
// Spreadsheet apps run cells that start with = + - @ as formulas; text typed at the kiosk must never do that.
const csvCell = v => { let s = v == null ? '' : String(v); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
const toCSV = (header, rows) => '\uFEFF' + [header, ...rows].map(r => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
const BOOK_COLUMNS = {
  title: ['title', 'booktitle', 'bookname', 'name'], author: ['author', 'authors', 'writer'], isbn: ['isbn', 'isbn13', 'isbn10'],
  category: ['category', 'genre', 'subject'], callNumber: ['callnumber', 'call', 'callno', 'shelf', 'location'],
  publisher: ['publisher'], year: ['year', 'published', 'pubyear'],
  copies: ['copies', 'quantity', 'qty', 'count', 'numberofcopies'], notes: ['notes', 'note'],
};
const PATRON_COLUMNS = {
  number: ['number', 'id', 'idnumber', 'inmateid', 'inmatenumber', 'studentid', 'scdc', 'scdcnumber', 'patronid'],
  lastName: ['lastname', 'last', 'surname'], firstName: ['firstname', 'first', 'givenname'], name: ['name', 'fullname', 'patronname'],
  housing: ['housing', 'unit', 'housingunit', 'dorm', 'cell', 'location'], status: ['status', 'active'], notes: ['notes', 'note'],
};
function safeFileIn(dir, name) {
  if (typeof name !== 'string' || !/^[\w .()-]+\.(csv|json)$/i.test(name)) return null;
  const file = path.join(dir, name);
  return path.dirname(file) === dir && fs.existsSync(file) ? file : null;
}
function listDir(dir, ext) {
  return fs.readdirSync(dir).filter(f => f.toLowerCase().endsWith(ext)).map(f => {
    const st = fs.statSync(path.join(dir, f));
    return { name: f, size: st.size, modified: st.mtime.toISOString() };
  }).sort((a, b) => b.modified.localeCompare(a.modified));
}

// ---------- sessions & login throttling ----------
const sessions = new Map(); // token -> { exp, userId | null, role }
const failures = new Map(); // username or '#override' -> { count, lockedUntil }
const idleMs = () => settings().idleMinutes * 60 * 1000;

function parseCookies(req) {
  const out = {};
  (req.headers.cookie || '').split(';').forEach(p => {
    const i = p.indexOf('=');
    if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim());
  });
  return out;
}
function currentUser(req) {
  const token = parseCookies(req).lib_session;
  const s = token && sessions.get(token);
  if (!s) return null;
  if (s.exp < Date.now()) { sessions.delete(token); return null; }
  if (s.role === 'override') { s.exp = Date.now() + idleMs(); return { id: null, username: 'override', name: 'Override PIN', role: 'override', token }; }
  const u = db.staff.find(x => x.id === s.userId && x.active);
  if (!u) { sessions.delete(token); return null; }
  s.exp = Date.now() + idleMs();
  return { ...u, token };
}
function endSessionsFor(userId) { for (const [t, s] of sessions) if (s.userId === userId) sessions.delete(t); }
function lockState(key) {
  const f = failures.get(key);
  if (f && f.lockedUntil > Date.now()) return Math.ceil((f.lockedUntil - Date.now()) / 60000);
  return 0;
}
function recordFailure(key) {
  const f = failures.get(key) && failures.get(key).lockedUntil <= Date.now() ? failures.get(key) : { count: 0, lockedUntil: 0 };
  if (f.lockedUntil && f.lockedUntil <= Date.now()) { f.count = 0; f.lockedUntil = 0; }
  f.count += 1;
  if (f.count >= MAX_FAILED_LOGINS) { f.lockedUntil = Date.now() + LOCKOUT_MS; f.count = 0; }
  failures.set(key, f);
  return f.lockedUntil > Date.now();
}
setInterval(() => {
  const now = Date.now();
  for (const [t, s] of sessions) if (s.exp < now) sessions.delete(t);
  autoBackup();
}, 60 * 1000).unref();

// ---------- HTTP helpers ----------
const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'application/javascript; charset=utf-8',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
};
const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
};
function send(res, status, body, headers = {}) {
  const isObj = typeof body === 'object' && !Buffer.isBuffer(body);
  res.writeHead(status, {
    ...SECURITY_HEADERS, 'Cache-Control': 'no-store',
    ...(isObj ? { 'Content-Type': 'application/json; charset=utf-8' } : {}), ...headers,
  });
  res.end(isObj ? JSON.stringify(body) : body);
}
const httpError = (status, message) => Object.assign(new Error(message), { status });
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => {
      size += c.length;
      if (size > MAX_BODY_BYTES) { reject(httpError(413, 'Request too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { const v = JSON.parse(Buffer.concat(chunks).toString('utf8')); resolve(v && typeof v === 'object' ? v : {}); }
      catch { reject(httpError(400, 'Invalid JSON')); }
    });
    req.on('error', reject);
  });
}
function serveFile(res, rel) {
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) return send(res, 404, 'Not found');
  fs.readFile(file, (err, buf) => {
    if (err) return send(res, 404, 'Not found');
    send(res, 200, buf, { 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream' });
  });
}

// ---------- permissions ----------
function need(user, perm) {
  const ok = {
    circulate: user.role === 'supervisor' || user.role === 'clerk',
    manage: user.role === 'supervisor' || user.role === 'clerk', // books, patrons, reports
    supervise: user.role === 'supervisor',
    accounts: user.role === 'supervisor' || user.role === 'override',
  }[perm];
  if (!ok) throw httpError(403, 'Your account is not allowed to do that.');
}

// ---------- circulation ----------
function checkout(user, body) {
  const p = patronById(body.patronId);
  if (!p) throw httpError(404, 'Patron not found.');
  let book = body.bookId ? bookById(body.bookId) : null;
  if (!book && body.isbn !== undefined) {
    const parsed = parseIsbn(body.isbn);
    if (parsed.error) throw httpError(400, parsed.error);
    book = index.byIsbn.get(parsed.isbn);
    if (!book) throw httpError(404, `No book with ISBN ${parsed.isbn} is in the catalog yet.`);
  }
  if (!book) throw httpError(404, 'Book not found.');
  const active = index.activeByBook.get(book.id) || [];
  if (active.some(l => l.patronId === p.id)) throw httpError(409, `${p.firstName || p.lastName} already has "${book.title}".`);
  if (active.length >= (book.copies || 0)) {
    throw httpError(409, `All ${book.copies || 0} cop${book.copies === 1 ? 'y' : 'ies'} of "${book.title}" are checked out.`);
  }
  const st = borrowStatus(p);
  let overrideNote = '';
  if (!st.canBorrow) {
    const reason = str(body.overrideReason, 200);
    if (user.role !== 'supervisor' || !reason) {
      throw httpError(409, `${st.reasons.join(' ')} ${user.role === 'supervisor' ? 'Enter a reason to allow it anyway.' : 'A supervisor must approve this.'}`);
    }
    overrideNote = ` LIMIT OVERRIDDEN: ${st.reasons.join(' ')} Reason: ${reason}`;
  }
  const loan = {
    id: crypto.randomUUID(), bookId: book.id, isbn: book.isbn, title: book.title, author: book.author,
    patronId: p.id, out: today(), due: addDays(today(), settings().loanDays), returned: '', renewals: 0, outBy: user.username,
  };
  db.loans.push(loan); save('loans'); reindex();
  audit(whoOf(user), 'checkout', `"${book.title}"${book.isbn ? ` (ISBN ${book.isbn})` : ''} to ${p.number}, due ${loan.due}.${overrideNote}`);
  return { loan: loanView(loan, user), patron: patronView(p, user, { full: true }) };
}
function checkin(user, body) {
  const loan = db.loans.find(l => l.id === body.loanId && !l.returned);
  if (!loan) throw httpError(404, 'That loan was not found, or the book was already returned.');
  const damaged = body.condition === 'damaged';
  const note = str(body.note, 200);
  const view = loanView(loan, user);
  loan.returned = today(); loan.inBy = user.username;
  if (damaged || note) loan.returnNote = (damaged ? 'Damaged. ' : '') + note;
  const book = bookById(loan.bookId);
  if (damaged && book) { // a damaged copy comes off the shelf
    book.copies = Math.max(0, (book.copies || 0) - 1); book.damaged = (book.damaged || 0) + 1; save('books');
  }
  save('loans'); reindex();
  audit(whoOf(user), 'return', `"${loan.title}" from ${view.patronNumber}${view.overdue ? `, ${view.daysOverdue} day(s) late` : ''}${damaged ? ', DAMAGED (removed from copies)' : ''}${note ? `: ${note}` : ''}`);
  const p = patronById(loan.patronId);
  return { loan: { ...view, returned: loan.returned }, patron: p ? patronView(p, user) : null, book: book ? bookView(book) : null };
}

// ---------- routes ----------
const routes = [];
const route = (method, pattern, fn) => routes.push({ method, re: new RegExp(`^${pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)')}$`), fn });

route('GET', '/api/info', () => ({ libraryName: settings().libraryName, facilityName: settings().facilityName, defaultPinInUse: db.staff.some(x => x.pinIsDefault) }));
route('GET', '/api/session', ({ user }) => ({
  authed: !!user,
  user: user && { name: user.name, username: user.username, role: user.role, mustChangePin: !!user.mustChangePin, pinIsDefault: !!user.pinIsDefault },
  idleMinutes: settings().idleMinutes,
}));

route('POST', '/api/login', async ({ req }) => {
  const { username, pin } = await readBody(req);
  const uname = norm(username).slice(0, 40);
  if (!uname || typeof pin !== 'string') throw httpError(400, 'Enter your username and PIN.');
  const mins = lockState(uname);
  if (mins) throw httpError(429, `This account is locked after too many wrong PINs. Try again in ${mins} minute(s), or ask a supervisor.`);
  const u = db.staff.find(x => norm(x.username) === uname);
  const ok = u ? hashMatches(pin, u.pinSalt, u.pinHash) : (hashMatches(pin, DUMMY.pinSalt, DUMMY.pinHash), false);
  if (!ok || !u.active) {
    const locked = recordFailure(uname);
    audit(uname, 'login-failed', locked ? `Account locked for ${LOCKOUT_MS / 60000} minutes` : '');
    if (u) { u.failedSince = (u.failedSince || 0) + 1; save('staff'); }
    throw httpError(401, locked ? 'Too many wrong PINs. This account is locked for 15 minutes.' : 'Username or PIN is incorrect.');
  }
  failures.delete(uname);
  endSessionsFor(u.id); // one session per account
  const token = crypto.randomBytes(32).toString('hex');
  sessions.set(token, { exp: Date.now() + idleMs(), userId: u.id, role: u.role });
  const failedSince = u.failedSince || 0;
  u.failedSince = 0; u.lastLogin = new Date().toISOString(); save('staff');
  audit(whoOf(u), 'login', failedSince ? `${failedSince} failed attempt(s) since last login` : '');
  return { body: { ok: true, failedSince }, headers: { 'Set-Cookie': `lib_session=${token}; HttpOnly; SameSite=Strict; Path=/` } };
});
route('POST', '/api/login-override', async ({ req }) => {
  const { pin } = await readBody(req);
  const mins = lockState('#override');
  if (mins) throw httpError(429, `Override login is locked. Try again in ${mins} minute(s).`);
  if (typeof pin !== 'string' || !/^\d{8,12}$/.test(pin) || !overrideMatches(pin)) {
    const locked = recordFailure('#override');
    audit('override', 'login-failed', locked ? 'Override login locked' : '');
    throw httpError(401, locked ? 'Too many wrong PINs. Override login is locked for 15 minutes.' : 'Override PIN is incorrect.');
  }
  failures.delete('#override');
  const token = crypto.randomBytes(32).toString('hex');
  sessions.set(token, { exp: Date.now() + idleMs(), userId: null, role: 'override' });
  audit('Override PIN', 'login', '');
  console.log(`[${new Date().toISOString()}] Override PIN used to log in`);
  return { body: { ok: true }, headers: { 'Set-Cookie': `lib_session=${token}; HttpOnly; SameSite=Strict; Path=/` } };
});
route('POST', '/api/logout', ({ req, user }) => {
  if (user) audit(whoOf(user), 'logout', '');
  sessions.delete(parseCookies(req).lib_session);
  return { body: { ok: true }, headers: { 'Set-Cookie': 'lib_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0' } };
});
route('PUT', '/api/me/pin', async ({ req, user }) => {
  if (user.role === 'override') throw httpError(403, 'Not available for the override login.');
  const { currentPin, newPin } = await readBody(req);
  const u = db.staff.find(x => x.id === user.id);
  if (!hashMatches(currentPin, u.pinSalt, u.pinHash)) throw httpError(400, 'Current PIN is incorrect.');
  if (newPin === currentPin) throw httpError(400, 'The new PIN must be different.');
  const err = pinError(newPin, u.role); if (err) throw httpError(400, err);
  Object.assign(u, newPinHash(newPin), { mustChangePin: false, pinIsDefault: false });
  save('staff');
  audit(whoOf(u), 'pin-changed', 'Own PIN');
  return { ok: true };
});

route('GET', '/api/settings', ({ user }) => {
  const s = settings();
  return s;
});
route('PUT', '/api/settings', async ({ req, user }) => {
  need(user, 'supervise');
  const before = settings();
  db.config.settings = cleanSettings(await readBody(req));
  save('config');
  const changed = Object.keys(db.config.settings).filter(k => JSON.stringify(before[k]) !== JSON.stringify(db.config.settings[k]));
  audit(whoOf(user), 'settings', changed.map(k => `${k}: ${JSON.stringify(db.config.settings[k])}`).join('; ').slice(0, 500));
  return { ok: true, settings: db.config.settings };
});

route('GET', '/api/dashboard', ({ user }) => {
  need(user, 'circulate');
  const t = today();
  const active = db.loans.filter(l => !l.returned);
  const out = {
    titles: db.books.length, copies: db.books.reduce((n, b) => n + (b.copies || 0), 0), onLoan: active.length,
    overdue: active.filter(isOverdue).length, dueToday: active.filter(l => l.due === t).length,
    checkoutsToday: db.loans.filter(l => l.out === t).length, returnsToday: db.loans.filter(l => l.returned === t).length,
    patrons: db.patrons.filter(p => p.status === 'active').length,
  };
  if (user.role === 'supervisor') {
    const u = db.staff.find(x => x.id === user.id);
    out.pinIsDefault = !!(u && u.pinIsDefault);
    out.lastBackup = (listDir(BACKUP_DIR, '.json')[0] || {}).modified || '';
  }
  return out;
});

// --- books ---
route('GET', '/api/books', ({ user, url }) => {
  need(user, 'circulate');
  const q = (url.searchParams.get('q') || '').trim(), cat = url.searchParams.get('category') || '', avail = url.searchParams.get('available') === '1';
  // An ISBN typed into the search box finds that book directly, whichever format was typed.
  const isbnHit = looksLikeIsbn(q) ? bookByIsbn(q) : null;
  let list = isbnHit ? [isbnHit] : db.books.filter(b => (!cat || b.category === cat) &&
    (!q || matchesAll([b.title, b.author, b.isbn, b.category, b.callNumber, b.publisher].join(' '), q)));
  list.sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }));
  let views = list.map(bookView);
  if (avail) views = views.filter(b => b.available > 0);
  return page(views, url.searchParams.get('page'));
});
route('GET', '/api/isbn/:isbn', ({ user, params }) => {
  need(user, 'circulate');
  const parsed = parseIsbn(params.isbn);
  if (parsed.error) throw httpError(400, parsed.error);
  const b = index.byIsbn.get(parsed.isbn);
  return { isbn: parsed.isbn, book: b ? bookView(b) : null };
});
route('GET', '/api/books/:id', ({ user, params }) => {
  need(user, 'circulate');
  const b = bookById(params.id);
  if (!b) throw httpError(404, 'Book not found.');
  const v = bookView(b);
  v.loans = (index.activeByBook.get(b.id) || []).map(l => loanView(l, user)).sort((a, c) => a.due.localeCompare(c.due));
  v.timesBorrowed = db.loans.filter(l => l.bookId === b.id).length;
  return v;
});
route('POST', '/api/books', async ({ req, user }) => {
  need(user, 'manage');
  const body = await readBody(req);
  const { book, error, duplicate } = cleanBook({ copies: 1, ...body });
  if (error) throw Object.assign(httpError(400, error), { extra: { duplicate } });
  if (book.copies < 1) throw httpError(400, 'A new book needs at least 1 copy.');
  const b = { id: crypto.randomUUID(), ...book, lost: 0, damaged: 0, created: new Date().toISOString(), createdBy: user.username };
  db.books.push(b); save('books'); reindex();
  audit(whoOf(user), 'book-added', `"${b.title}"${b.isbn ? ` ISBN ${b.isbn}` : ''}, ${b.copies} cop${b.copies === 1 ? 'y' : 'ies'}`);
  return { status: 201, body: bookView(b) };
});
route('PUT', '/api/books/:id', async ({ req, user, params }) => {
  need(user, 'manage');
  const b = bookById(params.id);
  if (!b) throw httpError(404, 'Book not found.');
  const { book, error } = cleanBook({ copies: b.copies, ...(await readBody(req)) }, b.id);
  if (error) throw httpError(400, error);
  if (book.copies < outCount(b)) throw httpError(400, `${outCount(b)} cop${outCount(b) === 1 ? 'y is' : 'ies are'} checked out, so there must be at least that many copies.`);
  const changed = Object.keys(book).filter(k => b[k] !== book[k]).map(k => k === 'copies' ? `copies ${b.copies} -> ${book.copies}` : k);
  Object.assign(b, book, { updated: new Date().toISOString(), updatedBy: user.username });
  save('books'); reindex();
  audit(whoOf(user), 'book-edited', `"${b.title}": ${changed.join(', ') || 'no changes'}`);
  return bookView(b);
});
route('DELETE', '/api/books/:id', ({ user, params }) => {
  need(user, 'manage');
  const b = bookById(params.id);
  if (!b) throw httpError(404, 'Book not found.');
  if (outCount(b)) throw httpError(409, 'A copy of this book is checked out. Return it first.');
  db.books = db.books.filter(x => x !== b); save('books'); reindex();
  audit(whoOf(user), 'book-deleted', `"${b.title}"${b.isbn ? ` ISBN ${b.isbn}` : ''}, ${b.copies} cop${b.copies === 1 ? 'y' : 'ies'}`);
  return { ok: true };
});

// --- patrons ---
route('GET', '/api/patrons', ({ user, url }) => {
  need(user, 'circulate');
  const q = (url.searchParams.get('q') || '').trim();
  const status = url.searchParams.get('status') || '';
  const list = db.patrons.filter(p => (!status || p.status === status) && (!q || matchesAll(`${p.number} ${p.lastName} ${p.firstName} ${p.housing}`, q)))
    .sort((a, b) => a.lastName.localeCompare(b.lastName) || a.firstName.localeCompare(b.firstName));
  const pg = page(list, url.searchParams.get('page'));
  pg.items = pg.items.map(p => patronView(p, user));
  return pg;
});
route('GET', '/api/patrons/lookup/:number', ({ user, params }) => {
  need(user, 'circulate');
  const p = patronByNumber(decodeURIComponent(params.number));
  if (!p) throw httpError(404, 'No patron has that ID number.');
  return patronView(p, user, { full: true });
});
route('GET', '/api/patrons/:id', ({ user, params }) => {
  need(user, 'circulate');
  const p = patronById(params.id);
  if (!p) throw httpError(404, 'Patron not found.');
  return patronView(p, user, { full: true });
});
route('POST', '/api/patrons', async ({ req, user }) => {
  need(user, 'manage');
  const { patron, error } = cleanPatron(await readBody(req), null, user);
  if (error) throw httpError(400, error);
  const p = { id: crypto.randomUUID(), ...patron, created: new Date().toISOString() };
  db.patrons.push(p); save('patrons');
  audit(whoOf(user), 'patron-added', `${p.number} ${p.lastName}, ${p.firstName}`);
  return { status: 201, body: patronView(p, user) };
});
route('PUT', '/api/patrons/:id', async ({ req, user, params }) => {
  need(user, 'manage');
  const p = patronById(params.id);
  if (!p) throw httpError(404, 'Patron not found.');
  const { patron, error } = cleanPatron(await readBody(req), p.id, user);
  if (error) throw httpError(400, error);
  const changed = Object.keys(patron).filter(k => p[k] !== patron[k]);
  Object.assign(p, patron, { updated: new Date().toISOString() });
  save('patrons');
  audit(whoOf(user), 'patron-edited', `${p.number}: ${changed.join(', ') || 'no changes'}`);
  return patronView(p, user);
});
route('DELETE', '/api/patrons/:id', ({ user, params }) => {
  need(user, 'manage');
  const p = patronById(params.id);
  if (!p) throw httpError(404, 'Patron not found.');
  if ((index.activeByPatron.get(p.id) || []).length) throw httpError(409, 'This patron still has books checked out. Return them or mark them lost first.');
  db.patrons = db.patrons.filter(x => x !== p); save('patrons');
  audit(whoOf(user), 'patron-deleted', `${p.number} ${p.lastName}, ${p.firstName}`);
  return { ok: true };
});

// --- circulation ---
route('POST', '/api/checkout', async ({ req, user }) => { need(user, 'circulate'); return checkout(user, await readBody(req)); });
route('POST', '/api/return', async ({ req, user }) => { need(user, 'circulate'); return checkin(user, await readBody(req)); });
// Who has this book? Used by the Return box: an ISBN or a title gives the loans to choose from.
route('GET', '/api/return-lookup', ({ user, url }) => {
  need(user, 'circulate');
  const q = (url.searchParams.get('q') || '').trim();
  if (!q) return { items: [] };
  let books;
  if (looksLikeIsbn(q)) {
    const parsed = parseIsbn(q);
    if (parsed.error) throw httpError(400, parsed.error);
    books = index.byIsbn.has(parsed.isbn) ? [index.byIsbn.get(parsed.isbn)] : [];
    if (!books.length) throw httpError(404, `No book with ISBN ${parsed.isbn} is in the catalog.`);
  } else books = db.books.filter(b => matchesAll(`${b.title} ${b.author}`, q));
  const items = books.flatMap(b => index.activeByBook.get(b.id) || []).map(l => loanView(l, user))
    .sort((a, b) => a.title.localeCompare(b.title) || a.patronName.localeCompare(b.patronName)).slice(0, 50);
  return { items, books: books.length };
});
route('POST', '/api/loans/:id/renew', ({ user, params }) => {
  need(user, 'circulate');
  const l = db.loans.find(x => x.id === params.id && !x.returned);
  if (!l) throw httpError(404, 'Loan not found.');
  const s = settings();
  if (user.role !== 'supervisor') {
    if ((l.renewals || 0) >= s.maxRenewals) throw httpError(409, `This book has already been renewed ${l.renewals} time(s). A supervisor must approve more.`);
    if (isOverdue(l)) throw httpError(409, 'This book is overdue. A supervisor must approve renewing it.');
  }
  const from = l.due > today() ? l.due : today();
  l.due = addDays(from, s.loanDays); l.renewals = (l.renewals || 0) + 1;
  save('loans'); reindex();
  const p = patronById(l.patronId);
  audit(whoOf(user), 'renew', `"${l.title}" for ${p ? p.number : '?'}, now due ${l.due}`);
  return loanView(l, user);
});
route('POST', '/api/loans/:id/lost', async ({ req, user, params }) => {
  need(user, 'manage');
  const l = db.loans.find(x => x.id === params.id && !x.returned);
  if (!l) throw httpError(404, 'Loan not found.');
  const note = str((await readBody(req)).note, 200);
  l.returned = today(); l.lost = true; l.inBy = user.username; l.returnNote = `Lost. ${note}`.trim();
  const book = bookById(l.bookId);
  if (book) { book.copies = Math.max(0, (book.copies || 0) - 1); book.lost = (book.lost || 0) + 1; save('books'); }
  save('loans'); reindex();
  const p = patronById(l.patronId);
  audit(whoOf(user), 'loan-lost', `"${l.title}" by ${p ? p.number : '?'} (removed from copies)${note ? `: ${note}` : ''}`);
  return { ok: true };
});
route('GET', '/api/loans', ({ user, url }) => {
  need(user, 'manage');
  const status = url.searchParams.get('status') || 'active', q = url.searchParams.get('q') || '';
  if (status === 'all' && user.role !== 'supervisor') throw httpError(403, 'Only supervisors can see past loans.');
  let list = db.loans.filter(l => status === 'all' ? true : status === 'overdue' ? isOverdue(l) : !l.returned);
  let views = list.map(l => loanView(l, user));
  if (q) views = views.filter(v => matchesAll(`${v.title} ${v.author} ${v.isbn} ${v.patronName} ${v.patronNumber} ${v.housing}`, q));
  views.sort(status === 'all' ? (a, b) => b.out.localeCompare(a.out) : (a, b) => a.due.localeCompare(b.due) || a.patronName.localeCompare(b.patronName));
  return page(views, url.searchParams.get('page'));
});

// --- reports (supervisors) ---
route('GET', '/api/reports/overdue', ({ user }) => {
  need(user, 'manage');
  return { asOf: today(), items: db.loans.filter(isOverdue).map(l => loanView(l, user)).sort((a, b) => (a.housing || '').localeCompare(b.housing || '') || a.patronName.localeCompare(b.patronName)) };
});
route('GET', '/api/reports/stats', ({ user, url }) => {
  need(user, 'manage');
  let from = url.searchParams.get('from'), to = url.searchParams.get('to');
  if (!validDate(to)) to = today();
  if (!validDate(from)) from = addDays(to, -365);
  const inRange = db.loans.filter(l => l.out >= from && l.out <= to);
  const byMonth = {}, byTitle = {}, byCategory = {}, patrons = new Set();
  for (const l of inRange) {
    byMonth[l.out.slice(0, 7)] = (byMonth[l.out.slice(0, 7)] || 0) + 1;
    const key = l.bookId;
    byTitle[key] = byTitle[key] || { title: l.title, author: l.author || '', count: 0 };
    byTitle[key].count++;
    const b = bookById(l.bookId);
    const cat = (b && b.category) || 'Uncategorised';
    byCategory[cat] = (byCategory[cat] || 0) + 1;
    patrons.add(l.patronId);
  }
  const copyStatus = { available: 0, out: 0, lost: 0, damaged: 0 };
  for (const b of db.books) { const v = bookView(b); copyStatus.available += v.available; copyStatus.out += v.out; copyStatus.lost += v.lost; copyStatus.damaged += v.damaged; }
  return {
    from, to, checkouts: inRange.length, patronsServed: patrons.size,
    returnedLate: inRange.filter(l => l.returned && l.returned > l.due && !l.lost).length,
    lost: inRange.filter(l => l.lost).length,
    byMonth: Object.entries(byMonth).sort().map(([month, count]) => ({ month, count })),
    topTitles: Object.values(byTitle).sort((a, b) => b.count - a.count).slice(0, 15),
    byCategory: Object.entries(byCategory).sort((a, b) => b[1] - a[1]).map(([category, count]) => ({ category, count })),
    copyStatus, titles: db.books.length,
  };
});
// --- staff accounts ---
function staffView(s) {
  return { id: s.id, username: s.username, name: s.name, role: s.role, active: s.active, mustChangePin: !!s.mustChangePin, lastLogin: s.lastLogin || '', created: s.created, locked: lockState(norm(s.username)) > 0 };
}
route('GET', '/api/staff', ({ user }) => { need(user, 'accounts'); return { items: db.staff.map(staffView).sort((a, b) => a.role.localeCompare(b.role) || a.name.localeCompare(b.name)) }; });
route('POST', '/api/staff', async ({ req, user }) => {
  need(user, 'accounts');
  const body = await readBody(req);
  const username = norm(body.username).slice(0, 30), name = str(body.name, 60), role = body.role === 'supervisor' ? 'supervisor' : 'clerk';
  if (!/^[a-z0-9._-]{3,30}$/.test(username)) throw httpError(400, 'Username must be 3–30 letters, numbers, dots, dashes or underscores.');
  if (username === 'override') throw httpError(400, 'That username is reserved.');
  if (db.staff.some(s => norm(s.username) === username)) throw httpError(400, 'That username is already taken.');
  if (!name) throw httpError(400, 'Name is required.');
  const err = pinError(body.pin, role); if (err) throw httpError(400, err);
  const s = { id: crypto.randomUUID(), username, name, role, active: true, mustChangePin: body.mustChangePin !== false, created: new Date().toISOString(), ...newPinHash(body.pin) };
  db.staff.push(s); save('staff');
  audit(whoOf(user), 'account-added', `${name} (${username}), ${role}`);
  return { status: 201, body: staffView(s) };
});
route('PUT', '/api/staff/:id', async ({ req, user, params }) => {
  need(user, 'accounts');
  const s = db.staff.find(x => x.id === params.id);
  if (!s) throw httpError(404, 'Account not found.');
  const body = await readBody(req);
  const changes = [];
  if (typeof body.name === 'string' && str(body.name, 60) && str(body.name, 60) !== s.name) { s.name = str(body.name, 60); changes.push('name'); }
  if (body.role && ['clerk', 'supervisor'].includes(body.role) && body.role !== s.role) {
    if (s.id === user.id) throw httpError(400, 'You cannot change your own role.');
    if (s.role === 'supervisor' && db.staff.filter(x => x.role === 'supervisor' && x.active).length <= 1) throw httpError(400, 'There must always be at least one active supervisor.');
    s.role = body.role; changes.push(`role -> ${s.role}`);
    if (s.role === 'supervisor') s.mustChangePin = true; // supervisor PINs must be longer
  }
  if (typeof body.active === 'boolean' && body.active !== s.active) {
    if (!body.active && s.id === user.id) throw httpError(400, 'You cannot deactivate your own account.');
    if (!body.active && s.role === 'supervisor' && db.staff.filter(x => x.role === 'supervisor' && x.active).length <= 1) throw httpError(400, 'There must always be at least one active supervisor.');
    s.active = body.active; changes.push(s.active ? 'reactivated' : 'deactivated');
  }
  if (body.pin !== undefined) {
    const err = pinError(body.pin, s.role); if (err) throw httpError(400, err);
    Object.assign(s, newPinHash(body.pin), { mustChangePin: s.id !== user.id, pinIsDefault: false });
    changes.push('PIN reset');
  }
  if (body.unlock) { failures.delete(norm(s.username)); changes.push('unlocked'); }
  save('staff');
  if (changes.some(c => /PIN|deactivated|role/.test(c))) endSessionsFor(s.id);
  audit(whoOf(user), 'account-edited', `${s.name} (${s.username}): ${changes.join(', ') || 'no changes'}`);
  return staffView(s);
});
route('PUT', '/api/override-pin', async ({ req, user }) => {
  if (user.role !== 'override') throw httpError(403, 'Log in with the override PIN to change it.');
  const { newPin } = await readBody(req);
  if (typeof newPin !== 'string' || !/^\d{10,12}$/.test(newPin)) throw httpError(400, 'Override PIN must be 10–12 digits.');
  if (db.staff.some(s => hashMatches(newPin, s.pinSalt, s.pinHash))) throw httpError(400, 'Choose a different PIN.');
  setOverridePin(newPin, { writeFile: false });
  audit('Override PIN', 'override-pin-changed', '');
  return { ok: true };
});

// --- audit log ---
route('GET', '/api/audit', ({ user, url }) => {
  need(user, 'supervise');
  const months = fs.readdirSync(AUDIT_DIR).filter(f => /^\d{4}-\d{2}\.jsonl$/.test(f)).map(f => f.slice(0, 7)).sort().reverse();
  const month = months.includes(url.searchParams.get('month')) ? url.searchParams.get('month') : months[0];
  const q = url.searchParams.get('q') || '';
  let items = [];
  if (month) {
    items = fs.readFileSync(path.join(AUDIT_DIR, `${month}.jsonl`), 'utf8').split('\n').filter(Boolean)
      .map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean).reverse();
    if (q) items = items.filter(e => matchesAll(`${e.who} ${e.action} ${e.detail}`, q));
  }
  return { months, month: month || '', ...page(items, url.searchParams.get('page')) };
});

// --- data: backups, imports, exports (files stay inside data/; nothing goes through the browser) ---
route('GET', '/api/data/files', ({ user }) => {
  need(user, 'supervise');
  return { backups: listDir(BACKUP_DIR, '.json'), imports: listDir(IMPORT_DIR, '.csv'), exports: listDir(EXPORT_DIR, '.csv'), folders: { backups: BACKUP_DIR, imports: IMPORT_DIR, exports: EXPORT_DIR } };
});
route('POST', '/api/data/backup', ({ user }) => {
  need(user, 'supervise');
  const name = writeBackup('manual');
  audit(whoOf(user), 'backup', name);
  return { ok: true, name };
});
route('POST', '/api/data/restore', async ({ req, user }) => {
  need(user, 'supervise');
  const { name } = await readBody(req);
  const file = safeFileIn(BACKUP_DIR, name);
  if (!file || !name.endsWith('.json')) throw httpError(404, 'Backup not found.');
  const data = readJSON(file, null);
  if (!data || !Array.isArray(data.books) || !Array.isArray(data.patrons) || !Array.isArray(data.loans)) throw httpError(400, 'That file is not a Library Manager backup.');
  const safety = writeBackup('before-restore');
  db.books = data.books; db.patrons = data.patrons; db.loans = data.loans;
  if (data.settings) db.config.settings = cleanSettings(data.settings);
  for (const k of ['books', 'patrons', 'loans', 'config']) save(k);
  reindex();
  audit(whoOf(user), 'restore', `${name} (safety copy: ${safety})`);
  return { ok: true, books: db.books.length, patrons: db.patrons.length, loans: db.loans.length, safety };
});
route('POST', '/api/data/export', async ({ req, user }) => {
  need(user, 'supervise');
  const { what } = await readBody(req);
  const stamp = today();
  let name, csv;
  if (what === 'books') {
    name = `books-${stamp}.csv`;
    csv = toCSV(['Title', 'Author', 'ISBN', 'Category', 'Call number', 'Publisher', 'Year', 'Copies', 'Checked out', 'Available', 'Lost', 'Damaged'],
      db.books.map(bookView).map(b => [b.title, b.author, b.isbn, b.category, b.callNumber, b.publisher, b.year, b.copies, b.out, b.available, b.lost, b.damaged]));
  } else if (what === 'patrons') {
    name = `patrons-${stamp}.csv`;
    csv = toCSV(['ID number', 'Last name', 'First name', 'Housing', 'Status', 'Books out', 'Overdue', 'Notes'],
      db.patrons.map(p => { const s = borrowStatus(p); return [p.number, p.lastName, p.firstName, p.housing, p.status, s.onLoan, s.overdue, p.notes]; }));
  } else if (what === 'loans' || what === 'overdue') {
    name = `${what}-${stamp}.csv`;
    const list = db.loans.filter(what === 'overdue' ? isOverdue : () => true).map(l => loanView(l, user));
    csv = toCSV(['ISBN', 'Title', 'Author', 'ID number', 'Patron', 'Housing', 'Checked out', 'Due', 'Returned', 'Days overdue', 'Lost', 'Out by', 'In by', 'Note'],
      list.map(v => [v.isbn, v.title, v.author, v.patronNumber, v.patronName, v.housing, v.out, v.due, v.returned, v.daysOverdue || '', v.lost ? 'yes' : '', v.outBy, v.inBy, v.returnNote]));
  } else throw httpError(400, 'Unknown export.');
  fs.writeFileSync(path.join(EXPORT_DIR, name), csv);
  audit(whoOf(user), 'export', name);
  return { ok: true, name, folder: EXPORT_DIR };
});
route('POST', '/api/data/import', async ({ req, user }) => {
  need(user, 'supervise');
  const { name, kind, dryRun } = await readBody(req);
  const file = safeFileIn(IMPORT_DIR, name);
  if (!file || !name.toLowerCase().endsWith('.csv')) throw httpError(404, 'File not found in the import folder.');
  const text = fs.readFileSync(file, 'utf8');
  const result = kind === 'patrons' ? importPatrons(text, !!dryRun) : kind === 'books' ? importBooks(text, !!dryRun) : null;
  if (!result) throw httpError(400, 'Choose books or patrons.');
  if (!dryRun) audit(whoOf(user), `import-${kind}`, `${name}: ${result.summary}`);
  return result;
});
function importBooks(text, dryRun) {
  const rows = csvObjects(text, BOOK_COLUMNS);
  const errors = []; let newTitles = 0, addedCopies = 0;
  const books = dryRun ? JSON.parse(JSON.stringify(db.books)) : db.books;
  const key = b => b.isbn || `${norm(b.title)}|${norm(b.author)}`;
  const byKey = new Map(books.map(b => [key(b), b]));
  for (const r of rows) {
    const parsed = parseIsbn(r.isbn);
    if (parsed.error) { errors.push(`Line ${r._line}: ${parsed.error}`); continue; }
    const book = {
      title: str(r.title, 200), author: str(r.author, 120), isbn: parsed.isbn, category: str(r.category, 40), callNumber: str(r.callNumber, 40),
      publisher: str(r.publisher, 100), year: str(r.year, 4).replace(/\D/g, ''), notes: str(r.notes, 500),
    };
    const n = int(r.copies, 0, 999, 1);
    let b = byKey.get(key(book));
    if (!b && !book.title) { errors.push(`Line ${r._line}: Title is required.`); continue; }
    if (b) { b.copies = (b.copies || 0) + n; }
    else {
      b = { id: crypto.randomUUID(), ...book, copies: n, lost: 0, damaged: 0, created: new Date().toISOString(), createdBy: 'import' };
      books.push(b); byKey.set(key(b), b); newTitles++;
    }
    addedCopies += n;
  }
  if (!dryRun) { save('books'); reindex(); }
  const summary = `${rows.length} row(s): ${newTitles} new book(s), ${addedCopies} cop(ies) added, ${errors.length} problem(s)`;
  return { ok: true, dryRun, rows: rows.length, newTitles, addedCopies, errors: errors.slice(0, 100), summary };
}
function importPatrons(text, dryRun) {
  const rows = csvObjects(text, PATRON_COLUMNS);
  const errors = []; let added = 0, updated = 0;
  const pending = new Map();
  for (const r of rows) {
    if (r.name && !r.lastName) {
      const [last, first] = r.name.includes(',') ? r.name.split(',').map(s => s.trim()) : [r.name.split(/\s+/).slice(-1)[0], r.name.split(/\s+/).slice(0, -1).join(' ')];
      r.lastName = last; r.firstName = r.firstName || first;
    }
    r.status = /^(inactive|no|false|0|released|transferred)$/i.test(r.status || '') ? 'inactive' : 'active';
    const existing = patronByNumber(r.number);
    const base = existing ? { ...existing, ...Object.fromEntries(Object.entries(r).filter(([, v]) => v !== '')) } : r;
    const { patron, error } = cleanPatron(base, existing && existing.id);
    if (error) { errors.push(`Line ${r._line}: ${error}`); continue; }
    if (pending.has(norm(patron.number))) { errors.push(`Line ${r._line}: ID ${patron.number} appears twice in the file; later line skipped.`); continue; }
    pending.set(norm(patron.number), true);
    if (existing) { if (!dryRun) Object.assign(existing, patron, { updated: new Date().toISOString() }); updated++; }
    else { if (!dryRun) db.patrons.push({ id: crypto.randomUUID(), ...patron, created: new Date().toISOString() }); added++; }
  }
  if (!dryRun) save('patrons');
  const summary = `${rows.length} row(s): ${added} added, ${updated} updated, ${errors.length} problem(s)`;
  return { ok: true, dryRun, rows: rows.length, added, updated, errors: errors.slice(0, 100), summary };
}
route('POST', '/api/data/purge-history', async ({ req, user }) => {
  need(user, 'supervise');
  const { before } = await readBody(req);
  if (!validDate(before) || before > today()) throw httpError(400, 'Choose a date in the past.');
  const n = db.loans.length;
  db.loans = db.loans.filter(l => !l.returned || l.returned >= before);
  const removed = n - db.loans.length;
  save('loans'); reindex();
  audit(whoOf(user), 'history-purged', `${removed} returned loan(s) before ${before}`);
  return { ok: true, removed };
});

// ---------- request handling ----------
const PAGES = new Set(['/', '/index.html']);
async function handle(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;
  const m = req.method;

  if (m === 'GET' && PAGES.has(p)) return serveFile(res, 'index.html');
  if (m === 'GET' && p === '/favicon.ico') return send(res, 204, '');
  if (m === 'GET' && !p.startsWith('/api/')) return serveFile(res, p.slice(1));
  if (m !== 'GET' && !(req.headers['content-type'] || '').includes('application/json')) {
    return send(res, 415, { error: 'JSON required' }); // also blocks simple cross-site form posts
  }
  const user = currentUser(req);
  for (const r of routes) {
    if (r.method !== m) continue;
    const match = p.match(r.re);
    if (!match) continue;
    const isPublic = ['/api/info', '/api/session', '/api/login', '/api/login-override', '/api/logout'].includes(p);
    if (!isPublic) {
      if (!user) throw httpError(401, 'Please log in.');
      // A new account, or a PIN reset by someone else, must set its own PIN before doing anything else.
      if (user.mustChangePin && p !== '/api/me/pin') throw httpError(403, 'Set your own PIN first.');
      if (user.role === 'override' && !/^\/api\/(staff|override-pin)/.test(p)) throw httpError(403, 'The override login can only manage accounts.');
    }
    const params = Object.fromEntries(Object.entries(match.groups || {}).map(([k, v]) => [k, decodeURIComponent(v)]));
    const out = await r.fn({ req, url, user, params });
    if (out && out.body !== undefined && (out.headers || out.status)) return send(res, out.status || 200, out.body, out.headers);
    return send(res, 200, out);
  }
  return send(res, 404, { error: 'Not found' });
}

const server = http.createServer((req, res) => {
  // Second safeguard: refuse anything that doesn't come from this PC.
  if (!isLoopback(req.socket.remoteAddress)) { req.socket.destroy(); return; }
  handle(req, res).catch(err => {
    if (!err.status) console.error(err);
    if (!res.headersSent) send(res, err.status || 500, { error: err.status ? err.message : 'Server error', ...(err.extra || {}) });
  });
});

if (require.main === module) {
  autoBackup();
  const [ipv4, ipv6] = LOOPBACK_HOSTS;
  const ipv6Server = http.createServer(server.listeners('request')[0]);
  ipv6Server.on('error', err => console.warn(`  (IPv6 loopback not available: ${err.code}; using 127.0.0.1 only)`));
  server.on('error', err => {
    console.error(err.code === 'EADDRINUSE' ? `Port ${PORT} is already in use. Try --port=8080.` : err.message);
    process.exit(1);
  });
  server.listen(PORT, ipv4, () => {
    ipv6Server.listen(PORT, ipv6);
    console.log('PUSD Library Manager running (only reachable from this PC).');
    console.log(`  Open: http://localhost:${PORT}/`);
    const def = db.staff.find(s => s.pinIsDefault);
    if (def) console.log(`  ⚠ Account "${def.username}" still has the default PIN ${DEFAULT_PIN}. Log in and change it.`);
    if (fs.existsSync(FILES.override)) console.log(`  ⚠ Override PIN is in ${FILES.override} - write it down, then delete that file.`);
  });
}

module.exports = { server, parseCSV };
