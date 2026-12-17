'use strict';
// Run with:  node --test test/
// Starts the server on a spare port with a throwaway data folder and drives the API.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PORT = 3900 + Math.floor(Math.random() * 90);
const BASE = `http://127.0.0.1:${PORT}`;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'libtest-'));
let proc;

function client() {
  let cookie = '';
  return async (method, url, body) => {
    const res = await fetch(BASE + url, {
      method, headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const sc = res.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0];
    const text = await res.text();
    let data; try { data = JSON.parse(text); } catch { data = text; }
    return { status: res.status, data, headers: res.headers };
  };
}
async function login(username, pin) {
  const c = client();
  const r = await c('POST', '/api/login', { username, pin });
  assert.equal(r.status, 200, `login ${username}: ${JSON.stringify(r.data)}`);
  return c;
}

before(async () => {
  proc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js'), `--port=${PORT}`], { env: { ...process.env, DATA_DIR: DATA }, stdio: 'pipe' });
  for (let i = 0; i < 50; i++) {
    try { await fetch(BASE + '/api/info'); return; } catch { await new Promise(r => setTimeout(r, 100)); }
  }
  throw new Error('server did not start');
});
after(() => { proc.kill(); fs.rmSync(DATA, { recursive: true, force: true }); });

let sup, clerk, patron, book;

test('first run: default supervisor must change PIN before anything else', async () => {
  assert.ok(fs.existsSync(path.join(DATA, 'OVERRIDE-PIN.txt')));
  const c = await login('admin', '12345678');
  assert.equal((await c('GET', '/api/session')).data.user.mustChangePin, true);
  assert.equal((await c('GET', '/api/books')).status, 403);
  assert.equal((await c('PUT', '/api/me/pin', { currentPin: '12345678', newPin: '11111111' })).status, 400, 'repeated digits refused');
  assert.equal((await c('PUT', '/api/me/pin', { currentPin: '12345678', newPin: '1234567' })).status, 400, 'too short for a supervisor');
  assert.equal((await c('PUT', '/api/me/pin', { currentPin: '12345678', newPin: '20481937' })).status, 200);
  assert.equal((await c('GET', '/api/books')).status, 200);
  sup = c;
});

test('supervisor creates a clerk; clerk must set own PIN', async () => {
  const r = await sup('POST', '/api/staff', { name: 'Clerk One', username: 'clerk1', role: 'clerk', pin: '582913' });
  assert.equal(r.status, 201);
  const c = await login('clerk1', '582913');
  assert.equal((await c('GET', '/api/dashboard')).status, 403);
  assert.equal((await c('PUT', '/api/me/pin', { currentPin: '582913', newPin: '736102' })).status, 200);
  clerk = c;
});

test('clerks manage books and patrons, but not accounts, settings, audit or data', async () => {
  const p = await clerk('POST', '/api/patrons', { number: 'A123', lastName: 'Smith', firstName: 'John', housing: 'Unit B' });
  assert.equal(p.status, 201);
  patron = p.data;
  assert.equal((await clerk('POST', '/api/patrons', { number: 'a123', lastName: 'Dup' })).status, 400, 'duplicate ID refused (case-insensitive)');
  // ISBN-10 with dashes is stored as ISBN-13
  const b = await clerk('POST', '/api/books', { title: 'The Count of Monte Cristo', author: 'Dumas', category: 'Fiction', isbn: '0-14-044926-4', copies: 2 });
  assert.equal(b.status, 201, JSON.stringify(b.data));
  assert.equal(b.data.isbn, '9780140449266');
  assert.equal(b.data.available, 2);
  book = b.data;
  assert.equal((await clerk('POST', '/api/books', { title: 'Typo', isbn: '9780140449267' })).status, 400, 'bad check digit refused');
  const dup = await clerk('POST', '/api/books', { title: 'Again', isbn: '978-0-14-044926-6' });
  assert.equal(dup.status, 400, 'same ISBN twice refused');
  assert.equal(dup.data.duplicate, book.id);
  assert.equal((await clerk('PUT', '/api/books/' + book.id, { ...book, copies: 3 })).data.copies, 3);
  assert.equal((await clerk('GET', '/api/isbn/0140449264')).data.book.id, book.id, 'ISBN-10 lookup finds the ISBN-13 book');
  assert.equal((await clerk('GET', '/api/books?q=0140449264')).data.items[0].id, book.id);
  for (const [m, u] of [['GET', '/api/staff'], ['PUT', '/api/settings'], ['GET', '/api/audit'], ['GET', '/api/data/files'], ['POST', '/api/data/backup'], ['GET', '/api/loans?status=all']]) {
    assert.equal((await clerk(m, u, m === 'GET' ? undefined : {})).status, 403, `${m} ${u}`);
  }
  // A clerk can't raise a patron's personal loan limit.
  await clerk('PUT', '/api/patrons/' + patron.id, { ...patron, maxLoans: 10 });
  assert.equal((await clerk('GET', '/api/patrons/' + patron.id)).data.maxLoans, 0);
});

test('checkout, limits, renew, return, overdue blocking', async () => {
  let r = await clerk('POST', '/api/checkout', { patronId: patron.id, isbn: '978-0140449266' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.patron.onLoan, 1);
  r = await clerk('POST', '/api/checkout', { patronId: patron.id, isbn: '0140449264' });
  assert.equal(r.status, 409, 'same patron cannot take two copies of one book');
  assert.equal((await clerk('POST', '/api/checkout', { patronId: patron.id, isbn: '9780441013593' })).status, 404, 'unknown ISBN');
  const two = (await clerk('POST', '/api/books', { title: 'Book Two', copies: 1 })).data;   // no ISBN: checked out by id
  const three = (await clerk('POST', '/api/books', { title: 'Book Three', isbn: '9780451524935', copies: 1 })).data;
  assert.equal((await clerk('POST', '/api/checkout', { patronId: patron.id, bookId: two.id })).status, 200);
  assert.equal((await clerk('POST', '/api/checkout', { patronId: patron.id, bookId: three.id })).status, 200);
  // limit is 3
  const b2 = (await clerk('POST', '/api/books', { title: 'Dune', isbn: '9780441013593', copies: 1 })).data;
  r = await clerk('POST', '/api/checkout', { patronId: patron.id, isbn: '9780441013593' });
  assert.equal(r.status, 409);
  assert.match(r.data.error, /supervisor/);
  r = await sup('POST', '/api/checkout', { patronId: patron.id, isbn: '9780441013593', overrideReason: 'Class assignment' });
  assert.equal(r.status, 200);
  const overridden = r.data;
  // all copies out
  const other = (await sup('POST', '/api/patrons', { number: 'B5', lastName: 'Other' })).data;
  r = await clerk('POST', '/api/checkout', { patronId: other.id, isbn: '9780441013593' });
  assert.equal(r.status, 409);
  assert.match(r.data.error, /checked out/);
  assert.equal((await clerk('PUT', '/api/books/' + b2.id, { ...b2, copies: 0 })).status, 400, 'cannot drop copies below the number out');
  // renew once, then refused for clerk
  const loan = overridden.patron.loans[0];
  assert.equal((await clerk('POST', `/api/loans/${loan.id}/renew`, {})).status, 200);
  assert.equal((await clerk('POST', `/api/loans/${loan.id}/renew`, {})).status, 409);
  // reading history is hidden from clerks
  assert.equal((await clerk('GET', '/api/patrons/' + patron.id)).data.history, undefined);
  // return damaged: find the loan by ISBN, then return it
  const look = (await clerk('GET', '/api/return-lookup?q=' + encodeURIComponent('978-0-441-01359-3'))).data;
  assert.equal(look.items.length, 1);
  r = await clerk('POST', '/api/return', { loanId: look.items[0].id, condition: 'damaged' });
  assert.equal(r.status, 200);
  assert.equal(r.data.book.copies, 0, 'damaged copy comes off the shelf');
  assert.equal(r.data.book.damaged, 1);
  assert.equal((await clerk('POST', '/api/return', { loanId: look.items[0].id })).status, 404, 'already returned');
  assert.equal((await clerk('GET', '/api/return-lookup?q=book%20t')).data.items.length, 2, 'title search finds loans of matching books');
  assert.ok(Array.isArray((await sup('GET', '/api/patrons/' + patron.id)).data.history));
  // make a loan overdue by editing the file, restart not needed for this check: use the overdue endpoint after forcing a date
  assert.equal(b2.title, 'Dune');
});

test('lost books and deleting rules', async () => {
  const p = (await clerk('GET', '/api/patrons/' + patron.id)).data;
  assert.equal((await clerk('DELETE', '/api/patrons/' + patron.id, {})).status, 409, 'cannot remove a patron with books out');
  assert.equal((await clerk('DELETE', '/api/books/' + book.id, {})).status, 409, 'cannot delete a book with copies out');
  const l = p.loans.find(x => x.title === 'Book Three');
  assert.equal((await clerk('POST', `/api/loans/${l.id}/lost`, { note: 'Destroyed in shakedown' })).status, 200);
  const b3 = (await clerk('GET', '/api/books/' + l.bookId)).data;
  assert.equal(b3.copies, 0); assert.equal(b3.lost, 1);
  for (const x of p.loans.filter(x => x.id !== l.id)) assert.equal((await clerk('POST', '/api/return', { loanId: x.id })).status, 200);
  assert.equal((await clerk('DELETE', '/api/patrons/' + patron.id, {})).status, 200);
});

test('wrong PINs lock the account; supervisor can unlock', async () => {
  const c = client();
  for (let i = 0; i < 4; i++) assert.equal((await c('POST', '/api/login', { username: 'clerk1', pin: '000001' })).status, 401);
  assert.equal((await c('POST', '/api/login', { username: 'clerk1', pin: '000001' })).status, 401);
  assert.equal((await c('POST', '/api/login', { username: 'clerk1', pin: '736102' })).status, 429, 'locked even with the right PIN');
  // unknown users get the same message as wrong PINs
  const u = await c('POST', '/api/login', { username: 'nobody', pin: '123456' });
  assert.equal(u.data.error, 'Username or PIN is incorrect.');
  const staff = (await sup('GET', '/api/staff')).data.items.find(s => s.username === 'clerk1');
  assert.equal(staff.locked, true);
  assert.equal((await sup('PUT', '/api/staff/' + staff.id, { unlock: true })).status, 200);
  clerk = await login('clerk1', '736102');
  const audit = (await sup('GET', '/api/audit')).data.items;
  assert.ok(audit.some(e => e.action === 'login-failed'));
  assert.ok(audit.some(e => e.action === 'checkout' && e.who.includes('clerk1')));
});

test('override PIN only manages accounts', async () => {
  const pin = fs.readFileSync(path.join(DATA, 'OVERRIDE-PIN.txt'), 'utf8').match(/Override PIN:\s+(\d+)/)[1];
  const c = client();
  assert.equal((await c('POST', '/api/login-override', { pin })).status, 200);
  assert.equal((await c('GET', '/api/staff')).status, 200);
  assert.equal((await c('GET', '/api/books')).status, 403);
  assert.equal((await c('GET', '/api/settings')).status, 403);
});

test('there is always an active supervisor', async () => {
  const me = (await sup('GET', '/api/staff')).data.items.find(s => s.username === 'admin');
  assert.equal((await sup('PUT', '/api/staff/' + me.id, { active: false })).status, 400);
});

test('CSV import (preview, then import) and safe CSV export', async () => {
  fs.writeFileSync(path.join(DATA, 'import', 'catalog.csv'),
    '\uFEFFTitle,Author,ISBN,Genre,Copies\r\n"Of Mice and Men","Steinbeck, John",9780140177398,Fiction,2\r\n=HYPERLINK("x"),Evil,,,\r\nOf Mice and Men,"Steinbeck, John",0-14-017739-6,Fiction,1\r\n,No title,,,\r\nBad,X,12345,,\r\n');
  let r = await sup('POST', '/api/data/import', { name: 'catalog.csv', kind: 'books', dryRun: true });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.newTitles, 2);
  assert.equal(r.data.addedCopies, 4);
  assert.equal(r.data.errors.length, 2);
  assert.equal((await sup('GET', '/api/books?q=mice')).data.total, 0, 'preview saves nothing');
  r = await sup('POST', '/api/data/import', { name: 'catalog.csv', kind: 'books' });
  const mice = (await sup('GET', '/api/books?q=mice')).data.items[0];
  assert.equal(mice.copies, 3, 'ISBN-10 row adds copies to the ISBN-13 book');
  fs.writeFileSync(path.join(DATA, 'import', 'roster.csv'), 'Inmate Number,Name,Unit\n1001,"Doe, Jane",C-12\n1002,Bob Ray Jones,D-4\n');
  r = await sup('POST', '/api/data/import', { name: 'roster.csv', kind: 'patrons' });
  assert.equal(r.data.added, 2);
  const jones = (await sup('GET', '/api/patrons?q=jones')).data.items[0];
  assert.equal(jones.firstName, 'Bob Ray');
  assert.equal((await sup('POST', '/api/data/import', { name: '../config.json', kind: 'books' })).status, 404, 'no path traversal');
  r = await sup('POST', '/api/data/export', { what: 'books' });
  const csv = fs.readFileSync(path.join(DATA, 'export', r.data.name), 'utf8');
  assert.match(csv, /'=HYPERLINK/, 'formula is neutralised');
});

test('backup and restore', async () => {
  const b = await sup('POST', '/api/data/backup', {});
  assert.equal(b.status, 200);
  const before = (await sup('GET', '/api/books')).data.total;
  await sup('POST', '/api/books', { title: 'Temporary' });
  const r = await sup('POST', '/api/data/restore', { name: b.data.name });
  assert.equal(r.status, 200);
  assert.equal((await sup('GET', '/api/books')).data.total, before);
});

test('security headers and request rules', async () => {
  const r = await fetch(BASE + '/');
  assert.match(r.headers.get('content-security-policy'), /script-src 'self'/);
  assert.equal(r.headers.get('x-frame-options'), 'DENY');
  const form = await fetch(BASE + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'username=admin&pin=1' });
  assert.equal(form.status, 415);
  assert.equal((await fetch(BASE + '/../server.js')).status, 404);
  assert.equal((await fetch(BASE + '/api/books')).status, 401);
});

test('overdue books block borrowing and show on the overdue report', async () => {
  const day = n => { const d = new Date(); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); };
  const backup = {
    books: [{ id: 'b1', title: 'Old Book', author: '', isbn: '9780140177398', copies: 2 }, { id: 'b2', title: 'Other Book', isbn: '', copies: 1 }],
    patrons: [{ id: 'p1', number: 'X1', lastName: 'Late', firstName: 'Larry', housing: 'Unit A', status: 'active' }],
    loans: [{ id: 'l1', isbn: '9780140177398', bookId: 'b1', title: 'Old Book', patronId: 'p1', out: day(-30), due: day(-16), returned: '', renewals: 0 }],
  };
  fs.writeFileSync(path.join(DATA, 'backups', 'library-backup-test.json'), JSON.stringify(backup));
  assert.equal((await sup('POST', '/api/data/restore', { name: 'library-backup-test.json' })).status, 200);
  const p = (await clerk('GET', '/api/patrons/lookup/x1')).data;
  assert.equal(p.overdue, 1);
  assert.equal(p.canBorrow, false);
  assert.equal((await clerk('POST', '/api/checkout', { patronId: 'p1', bookId: 'b2' })).status, 409);
  assert.equal((await clerk('POST', '/api/loans/l1/renew', {})).status, 409, 'clerk cannot renew an overdue book');
  const rep = (await clerk('GET', '/api/reports/overdue')).data;
  assert.equal(rep.items[0].daysOverdue, 16);
  assert.equal(rep.items[0].housing, 'Unit A');
  const ret = (await clerk('POST', '/api/return', { loanId: 'l1' })).data;
  assert.equal(ret.loan.daysOverdue, 16);
  assert.equal((await clerk('POST', '/api/checkout', { patronId: 'p1', bookId: 'b2' })).status, 200);
});
