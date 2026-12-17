'use strict';
(() => {
  // ---------------- helpers ----------------
  const $ = id => document.getElementById(id);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const pad = n => String(n).padStart(2, '0');
  const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const todayStr = () => ymd(new Date());
  const addDays = (s, n) => { const [y, m, d] = s.split('-').map(Number); return ymd(new Date(y, m - 1, d + n)); };
  const fmtDate = s => { if (!s) return ''; const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }); };
  const fmtTime = iso => iso ? new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  const PIN_RULES = { clerk: '6–8 digits', supervisor: '8–12 digits' };

  async function api(url, opts = {}) {
    const res = await fetch(url, {
      credentials: 'same-origin', ...opts,
      headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    });
    let data = {};
    try { data = await res.json(); } catch { /* empty */ }
    if (res.status === 401 && !url.includes('/api/login') && !url.includes('/api/me/pin')) { sessionEnded('Session ended. Please log in again.'); throw Object.assign(new Error('Please log in.'), { quiet: true }); }
    if (!res.ok) throw Object.assign(new Error(data.error || `Request failed (${res.status})`), { status: res.status, data });
    return data;
  }
  function toast(msg, kind) {
    const t = $('toast'); t.textContent = msg; t.className = 'toast ' + (kind || ''); t.hidden = false;
    clearTimeout(toast._t); toast._t = setTimeout(() => (t.hidden = true), 3500);
  }
  const fail = e => { if (!e.quiet) toast(e.message, 'bad'); };
  const formData = f => Object.fromEntries(new FormData(f).entries());
  document.addEventListener('click', e => {
    const c = e.target.closest('[data-close]');
    if (c) c.closest('dialog').close();
  });
  function debounce(fn, ms = 250) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }
  function confirmBox(title, text, { okLabel = 'OK', ask = '', danger = true } = {}) {
    return new Promise(resolve => {
      const d = $('confirmDialog');
      $('confirmTitle').textContent = title; $('confirmText').textContent = text;
      $('confirmOk').textContent = okLabel; $('confirmOk').className = 'btn ' + (danger ? 'danger' : 'primary');
      $('confirmInputLabel').hidden = !ask; $('confirmInputText').textContent = ask; $('confirmInput').value = '';
      $('confirmError').textContent = '';
      const onSubmit = e => {
        e.preventDefault();
        if (ask && !$('confirmInput').value.trim()) { $('confirmError').textContent = 'This is required.'; return; }
        cleanup(); d.close(); resolve(ask ? $('confirmInput').value.trim() : true);
      };
      const onClose = () => { cleanup(); resolve(false); };
      const cleanup = () => { $('confirmForm').removeEventListener('submit', onSubmit); d.removeEventListener('close', onClose); };
      $('confirmForm').addEventListener('submit', onSubmit);
      d.addEventListener('close', onClose);
      d.showModal();
      (ask ? $('confirmInput') : $('confirmOk')).focus();
    });
  }
  function pager(data, onPage) {
    const pages = Math.ceil(data.total / data.pageSize);
    if (pages <= 1) return '';
    const id = 'pg' + Math.random().toString(36).slice(2);
    setTimeout(() => {
      const el = $(id); if (!el) return;
      el.addEventListener('click', e => { const p = e.target.dataset.page; if (p) onPage(Number(p)); });
    });
    return `<div class="pager" id="${id}">
      <button class="btn small" data-page="${data.page - 1}" ${data.page <= 1 ? 'disabled' : ''}>← Previous</button>
      <span>Page ${data.page} of ${pages} · ${data.total} total</span>
      <button class="btn small" data-page="${data.page + 1}" ${data.page >= pages ? 'disabled' : ''}>Next →</button></div>`;
  }
  const availPill = b => `<span class="pill ${b.available ? 'available' : 'out'}">${b.available} of ${b.copies} available</span>`;
  // Looks like an ISBN (10 or 13 digits, maybe with dashes or spaces)? Otherwise it's treated as a title search.
  const looksLikeIsbn = s => /^[\dXx\s-]{10,17}$/.test(s.trim()) && s.replace(/\D/g, '').length >= 9;
  const fmtIsbn = i => i || '<span class="sub">no ISBN</span>';
  const dueText = l => l.overdue ? `<span class="pill overdue">${plural(l.daysOverdue, 'day')} overdue</span>` : `due ${esc(fmtDate(l.due))}`;

  // ---------------- state ----------------
  let me = null;          // { name, username, role }
  let settings = {};
  let idleTimer = null;
  let idleMinutes = 5;
  const isSup = () => me && me.role === 'supervisor';

  // ---------------- idle logout ----------------
  function resetIdle() {
    clearTimeout(idleTimer);
    if (!me) return;
    idleTimer = setTimeout(() => logout('You were logged out after ' + plural(idleMinutes, 'minute') + ' without use.'), idleMinutes * 60 * 1000);
  }
  ['click', 'keydown', 'pointermove', 'wheel'].forEach(ev => document.addEventListener(ev, resetIdle, { passive: true }));

  // ---------------- screens ----------------
  function screen(name) {
    for (const v of ['loginView', 'pinView', 'appView']) $(v).hidden = v !== name;
  }
  function sessionEnded(msg) {
    me = null; clearTimeout(idleTimer);
    document.querySelectorAll('dialog[open]').forEach(d => d.close());
    showLogin(msg);
  }
  async function showLogin(msg) {
    me = null;
    screen('loginView');
    $('loginForm').reset(); $('overrideLoginForm').reset();
    $('loginForm').hidden = false; $('overrideLoginForm').hidden = true; $('toggleOverride').textContent = 'Use override PIN';
    $('loginError').textContent = msg || ''; $('overrideError').textContent = '';
    for (const id of ['patronCard', 'patronMatches', 'returnResult', 'lookupResult', 'returnLog']) $(id).innerHTML = '';
    try {
      const info = await api('/api/info');
      $('loginTitle').textContent = info.libraryName; $('loginFacility').textContent = info.facilityName || '';
      document.title = info.libraryName;
    } catch { /* offline */ }
    $('loginForm').username.focus();
  }
  async function logout(msg) {
    try { await api('/api/logout', { method: 'POST', body: {} }); } catch { /* ignore */ }
    sessionEnded(msg);
  }
  document.querySelectorAll('[data-logout]').forEach(b => b.addEventListener('click', () => logout()));

  $('toggleOverride').addEventListener('click', () => {
    const toOverride = $('overrideLoginForm').hidden;
    $('overrideLoginForm').hidden = !toOverride; $('loginForm').hidden = toOverride;
    $('toggleOverride').textContent = toOverride ? '← Back to normal login' : 'Use override PIN';
    (toOverride ? $('overrideLoginForm').pin : $('loginForm').username).focus();
  });
  $('loginForm').addEventListener('submit', async e => {
    e.preventDefault();
    const f = e.target;
    try {
      const r = await api('/api/login', { method: 'POST', body: { username: f.username.value, pin: f.pin.value } });
      f.reset();
      await boot(r.failedSince);
    } catch (err) { f.pin.value = ''; $('loginError').textContent = err.message; f.pin.focus(); }
  });
  $('overrideLoginForm').addEventListener('submit', async e => {
    e.preventDefault();
    try { await api('/api/login-override', { method: 'POST', body: { pin: e.target.pin.value } }); e.target.reset(); await boot(); }
    catch (err) { e.target.reset(); $('overrideError').textContent = err.message; }
  });

  function checkNewPin(f, errEl) {
    if (f.newPin.value !== f.confirmPin.value) { errEl.textContent = 'The two new PINs do not match.'; return false; }
    return true;
  }
  $('firstPinForm').addEventListener('submit', async e => {
    e.preventDefault();
    const f = e.target; $('firstPinError').textContent = '';
    if (!checkNewPin(f, $('firstPinError'))) return;
    try {
      await api('/api/me/pin', { method: 'PUT', body: { currentPin: f.currentPin.value, newPin: f.newPin.value } });
      f.reset(); toast('PIN saved.'); await boot();
    } catch (err) { $('firstPinError').textContent = err.message; }
  });

  // ---------------- boot ----------------
  async function boot(failedSince) {
    const s = await api('/api/session');
    if (!s.authed) return showLogin();
    me = s.user; idleMinutes = s.idleMinutes || 5;
    resetIdle();
    if (me.mustChangePin) {
      screen('pinView');
      $('pinRule').textContent = `(${PIN_RULES[me.role] || ''}, not easy to guess)`;
      $('pinViewText').textContent = me.pinIsDefault
        ? 'This account still has the default PIN. Choose a new PIN before you start.'
        : 'Your PIN was set by someone else. Choose a new PIN that only you know.';
      $('firstPinForm').currentPin.focus();
      return;
    }
    screen('appView');
    $('whoName').textContent = `${me.name} · ${me.role === 'override' ? 'override' : me.role}`;
    $('myPinBtn').hidden = me.role === 'override';
    $('overrideNotice').hidden = me.role !== 'override';
    document.querySelectorAll('[data-role]').forEach(el => { el.hidden = !el.dataset.role.split(' ').includes(me.role); });
    document.querySelectorAll('#mainNav .tab:not([data-role])').forEach(el => { el.hidden = me.role === 'override'; });
    if (me.role === 'override') { $('appTitle').textContent = 'Library Manager'; return go('staff'); }
    settings = await api('/api/settings');
    $('appTitle').textContent = settings.libraryName; $('appFacility').textContent = settings.facilityName || '';
    document.title = settings.libraryName;
    const catOpts = settings.categories.map(c => `<option>${esc(c)}</option>`).join('');
    $('bookCategory').innerHTML = `<option value="">All categories</option>${catOpts}`;
    $('bookCategorySelect').innerHTML = `<option value="">(none)</option>${catOpts}`;
    if (failedSince) toast(`${plural(failedSince, 'failed login attempt')} on your account since your last login.`, 'bad');
    go('desk');
  }

  // ---------------- navigation ----------------
  let current = '';
  const loaders = {};
  function go(view) {
    current = view;
    document.querySelectorAll('#mainNav .tab').forEach(t => t.classList.toggle('active', t.dataset.view === view));
    document.querySelectorAll('[data-panel]').forEach(p => { p.hidden = p.dataset.panel !== view; });
    (loaders[view] || (() => {}))();
  }
  $('mainNav').addEventListener('click', e => { const v = e.target.dataset.view; if (v) go(v); });

  // ---------------- desk ----------------
  let deskPatron = null;
  loaders.desk = async () => {
    refreshStats();
    (deskPatron && $('bookScan') ? $('bookScan') : $('patronScan')).focus();
  };
  async function refreshStats() {
    try {
      const d = await api('/api/dashboard');
      $('deskStats').innerHTML = [
        ['Books out', d.onLoan], ['Overdue', d.overdue, d.overdue ? 'bad' : ''], ['Due today', d.dueToday],
        ['Checked out today', d.checkoutsToday], ['Returned today', d.returnsToday], ['Titles', d.titles], ['Copies', d.copies], ['Active patrons', d.patrons],
      ].map(([k, v, c]) => `<div class="stat ${c || ''}"><b>${esc(v)}</b><span>${esc(k)}</span></div>`).join('');
      if (d.pinIsDefault !== undefined) {
        $('defaultPinWarning').hidden = !d.pinIsDefault;
      }
    } catch (e) { fail(e); }
  }
  $('patronScanForm').addEventListener('submit', async e => {
    e.preventDefault();
    const q = $('patronScan').value.trim();
    $('patronMatches').innerHTML = '';
    if (!q) return;
    try { await loadDeskPatron(await api('/api/patrons/lookup/' + encodeURIComponent(q))); }
    catch (err) {
      if (err.status !== 404) return fail(err);
      // Not an ID number: search by name.
      const r = await api('/api/patrons?status=active&q=' + encodeURIComponent(q)).catch(fail);
      if (!r) return;
      if (r.items.length === 1) return loadDeskPatron(await api('/api/patrons/' + r.items[0].id));
      $('patronMatches').innerHTML = r.items.length
        ? `<p class="sub">Choose a patron:</p><div class="matches">${r.items.slice(0, 12).map(p => `<button class="match" data-id="${esc(p.id)}"><b>${esc(p.lastName)}, ${esc(p.firstName)}</b> <span>${esc(p.number)}${p.housing ? ' · ' + esc(p.housing) : ''}</span></button>`).join('')}</div>`
        : `<p class="error">No active patron matches "${esc(q)}".</p>`;
    }
  });
  $('patronMatches').addEventListener('click', async e => {
    const b = e.target.closest('.match'); if (!b) return;
    $('patronMatches').innerHTML = '';
    loadDeskPatron(await api('/api/patrons/' + b.dataset.id).catch(fail));
  });
  function loadDeskPatron(p) {
    if (!p) return;
    deskPatron = p;
    $('patronScan').value = '';
    const blocked = !p.canBorrow;
    $('patronCard').innerHTML = `
      <div class="patron ${blocked ? 'blocked' : ''}">
        <div class="patron-head">
          <div><h3>${esc(p.lastName)}, ${esc(p.firstName)}</h3><span class="sub">ID ${esc(p.number)}${p.housing ? ' · ' + esc(p.housing) : ''}</span></div>
          <button class="btn small ghost" id="clearPatron">Done ✕</button>
        </div>
        <p class="limits">${p.onLoan} of ${p.limit} books out${p.overdue ? ` · <b class="bad-text">${p.overdue} overdue</b>` : ''}</p>
        ${blocked ? `<p class="block-msg">⛔ Can't borrow: ${esc(p.reasons.join(' '))}</p>` : ''}
        ${p.notes ? `<p class="note">📝 ${esc(p.notes)}</p>` : ''}
        <form id="bookScanForm" class="scan" autocomplete="off">
          <label>Book to check out: ISBN or title <input id="bookScan" placeholder="Type the ISBN or title, then Enter" maxlength="200"></label>
        </form>
        <p id="checkoutMsg" class="error" role="alert"></p>
        <div id="bookChoices"></div>
        ${loanTable(p.loans, { renew: true, lost: true, ret: true })}
      </div>`;
    $('clearPatron').addEventListener('click', clearDeskPatron);
    $('bookScanForm').addEventListener('submit', findBookToLend);
    $('bookChoices').addEventListener('click', e => {
      const b = e.target.closest('[data-lend]'); if (b) lend({ bookId: b.dataset.lend });
      const a = e.target.closest('[data-add-isbn]'); if (a) openBook(null, { isbn: a.dataset.addIsbn });
    });
    $('patronCard').querySelector('table') && wireLoanTable($('patronCard'), () => refreshDeskPatron());
    $('bookScan').focus();
  }
  function clearDeskPatron() { deskPatron = null; $('patronCard').innerHTML = ''; $('patronScan').focus(); }
  async function refreshDeskPatron() {
    if (!deskPatron) return;
    try { loadDeskPatron(await api('/api/patrons/' + deskPatron.id)); refreshStats(); } catch (e) { fail(e); }
  }
  async function findBookToLend(e) {
    e.preventDefault();
    const q = $('bookScan').value.trim();
    $('checkoutMsg').textContent = ''; $('bookChoices').innerHTML = '';
    if (!q || !deskPatron) return;
    if (looksLikeIsbn(q)) {
      try {
        const r = await api('/api/isbn/' + encodeURIComponent(q));
        if (r.book) return lend({ bookId: r.book.id });
        $('bookChoices').innerHTML = `<div class="result warn">No book with ISBN ${esc(r.isbn)} is in the catalog yet.
          <div><button class="btn small" data-add-isbn="${esc(r.isbn)}">Add this book</button></div></div>`;
      } catch (err) { $('checkoutMsg').textContent = err.message; $('bookScan').select(); }
      return;
    }
    const r = await api('/api/books?q=' + encodeURIComponent(q)).catch(fail);
    if (!r) return;
    if (!r.items.length) { $('bookChoices').innerHTML = `<p class="error">No book matches "${esc(q)}".</p>`; return; }
    $('bookChoices').innerHTML = `<p class="sub">Choose the book:</p><div class="matches">${r.items.slice(0, 15).map(b => `
      <div class="match"><div><b>${esc(b.title)}</b> <span>${esc(b.author)}${b.isbn ? ' · ' + esc(b.isbn) : ''}</span></div>
      <div>${availPill(b)} ${b.available ? `<button class="btn small primary" data-lend="${esc(b.id)}">Check out</button>` : ''}</div></div>`).join('')}</div>`;
  }
  async function lend(target, overrideReason) {
    try {
      const r = await api('/api/checkout', { method: 'POST', body: { patronId: deskPatron.id, ...target, overrideReason } });
      toast(`Checked out "${r.loan.title}" · due ${fmtDate(r.loan.due)}`, 'good');
      loadDeskPatron(r.patron); refreshStats();
    } catch (err) {
      if (err.status === 409 && isSup() && !overrideReason && /reason to allow/.test(err.message)) {
        const reason = await confirmBox('Borrowing limit', err.message, { okLabel: 'Allow anyway', ask: 'Reason (saved in the audit log)', danger: false });
        if (reason) return lend(target, reason);
      }
      $('checkoutMsg').textContent = err.message; $('bookScan').select();
    }
  }
  async function returnLoan(loanId) {
    const damaged = $('returnDamaged').checked;
    try {
      const r = await api('/api/return', { method: 'POST', body: { loanId, condition: damaged ? 'damaged' : 'good' } });
      const l = r.loan;
      $('returnResult').innerHTML = `<div class="result ${l.overdue ? 'warn' : 'ok'}">
        <b>✓ Returned:</b> ${esc(l.title)}<br>
        From ${esc(l.patronName)} · ${esc(l.patronNumber)}${l.overdue ? ` · <b>${plural(l.daysOverdue, 'day')} late</b>` : ''}${damaged ? ' · marked <b>damaged</b> and taken off the shelf' : ''}</div>`;
      $('returnLog').insertAdjacentHTML('afterbegin', `<li>${esc(l.title)} <span class="sub">${esc(l.patronName)} · ${esc(l.patronNumber)}</span></li>`);
      $('returnDamaged').checked = false; $('returnScan').value = '';
      refreshStats();
      if (deskPatron && deskPatron.id === l.patronId) refreshDeskPatron();
      if (current === 'loans') loadLoans();
    } catch (err) { $('returnResult').innerHTML = `<div class="result bad">${esc(err.message)}</div>`; }
    $('returnScan').focus();
  }
  $('returnForm').addEventListener('submit', async e => {
    e.preventDefault();
    const q = $('returnScan').value.trim(); if (!q) return;
    try {
      const r = await api('/api/return-lookup?q=' + encodeURIComponent(q));
      if (!r.items.length) { $('returnResult').innerHTML = `<div class="result bad">${r.books ? 'That book is not checked out to anyone.' : `No book matches "${esc(q)}".`}</div>`; return; }
      if (r.items.length === 1 && looksLikeIsbn(q)) return returnLoan(r.items[0].id);
      $('returnResult').innerHTML = `<p class="sub">Who is returning it?</p><div class="matches">${r.items.map(l => `
        <div class="match"><div><b>${esc(l.title)}</b> <span>${esc(l.patronName)} · ${esc(l.patronNumber)} · ${l.overdue ? `${plural(l.daysOverdue, 'day')} overdue` : 'due ' + esc(fmtDate(l.due))}</span></div>
        <button class="btn small primary" data-return="${esc(l.id)}">Return</button></div>`).join('')}</div>`;
    } catch (err) { $('returnResult').innerHTML = `<div class="result bad">${esc(err.message)}</div>`; }
  });
  $('returnResult').addEventListener('click', e => { const b = e.target.closest('[data-return]'); if (b) returnLoan(b.dataset.return); });
  $('lookupForm').addEventListener('submit', async e => {
    e.preventDefault();
    const q = $('lookupScan').value.trim(); if (!q) return;
    try {
      let items;
      if (looksLikeIsbn(q)) {
        const r = await api('/api/isbn/' + encodeURIComponent(q));
        if (!r.book) { $('lookupResult').innerHTML = `<div class="result warn">ISBN ${esc(r.isbn)} is not in the catalog. <button class="link" data-add-isbn="${esc(r.isbn)}">Add it</button></div>`; return; }
        items = [r.book];
      } else items = (await api('/api/books?q=' + encodeURIComponent(q))).items.slice(0, 10);
      $('lookupResult').innerHTML = items.length ? items.map(b => `<div class="result"><button class="link" data-open-book="${esc(b.id)}">${esc(b.title)}</button>${b.author ? ' · ' + esc(b.author) : ''}<br>
        ${availPill(b)} <span class="sub">${b.callNumber ? 'Shelf ' + esc(b.callNumber) : ''}</span></div>`).join('') : `<div class="result bad">No book matches "${esc(q)}".</div>`;
    } catch (err) { $('lookupResult').innerHTML = `<div class="result bad">${esc(err.message)}</div>`; }
  });
  $('lookupResult').addEventListener('click', e => { const a = e.target.closest('[data-add-isbn]'); if (a) openBook(null, { isbn: a.dataset.addIsbn }); });
  document.addEventListener('click', e => { const b = e.target.closest('[data-open-book]'); if (b) openBook(b.dataset.openBook); });
  document.addEventListener('click', e => { const b = e.target.closest('[data-open-patron]'); if (b) openPatron(b.dataset.openPatron); });

  function loanTable(loans, { renew, lost, patron, ret } = {}) {
    if (!loans || !loans.length) return '<p class="sub">No books checked out.</p>';
    return `<table class="grid"><thead><tr><th>Book</th>${patron ? '<th>Patron</th>' : ''}<th>Out</th><th>Due</th><th></th></tr></thead><tbody>
      ${loans.map(l => `<tr class="${l.overdue ? 'overdue-row' : ''}">
        <td><button class="link" data-open-book="${esc(l.bookId)}">${esc(l.title)}</button><br><span class="sub">${l.isbn ? 'ISBN ' + esc(l.isbn) : esc(l.author)}${l.renewals ? ` · renewed ${l.renewals}×` : ''}</span></td>
        ${patron ? `<td><button class="link" data-open-patron="${esc(l.patronId)}">${esc(l.patronName)}</button><br><span class="sub">${esc(l.patronNumber)}${l.housing ? ' · ' + esc(l.housing) : ''}</span></td>` : ''}
        <td>${esc(fmtDate(l.out))}</td><td>${l.returned ? 'returned ' + esc(fmtDate(l.returned)) : dueText(l)}</td>
        <td class="row-actions">${!l.returned && ret ? `<button class="btn small primary" data-return-loan="${esc(l.id)}" data-title="${esc(l.title)}">Return</button>` : ''}${!l.returned && renew ? `<button class="btn small" data-renew="${esc(l.id)}">Renew</button>` : ''}${!l.returned && lost ? `<button class="btn small ghost" data-lost="${esc(l.id)}" data-title="${esc(l.title)}">Lost</button>` : ''}</td>
      </tr>`).join('')}</tbody></table>`;
  }
  function wireLoanTable(root, after) {
    root.addEventListener('click', async e => {
      const r = e.target.closest('[data-renew]'), l = e.target.closest('[data-lost]'), rt = e.target.closest('[data-return-loan]');
      try {
        if (rt) {
          const ok = await confirmBox('Return book', `Return "${rt.dataset.title}"?`, { okLabel: 'Return', danger: false });
          if (ok) { await api('/api/return', { method: 'POST', body: { loanId: rt.dataset.returnLoan, condition: 'good' } }); toast('Returned.', 'good'); refreshStats(); after(); }
        }
        if (r) { const v = await api(`/api/loans/${r.dataset.renew}/renew`, { method: 'POST', body: {} }); toast(`Renewed · now due ${fmtDate(v.due)}`, 'good'); after(); }
        if (l) {
          const note = await confirmBox('Mark as lost', `Mark "${l.dataset.title}" as lost? The loan is closed and the copy is taken off the shelf.`, { okLabel: 'Mark lost', ask: 'Note (for example, what happened)' });
          if (note) { await api(`/api/loans/${l.dataset.lost}/lost`, { method: 'POST', body: { note } }); toast('Marked lost.'); after(); }
        }
      } catch (err) { fail(err); }
    });
  }

  // ---------------- books ----------------
  let bookPage = 1;
  loaders.books = () => loadBooks();
  const loadBooksSoon = debounce(() => { bookPage = 1; loadBooks(); });
  ['bookSearch'].forEach(id => $(id).addEventListener('input', loadBooksSoon));
  ['bookCategory', 'bookAvail'].forEach(id => $(id).addEventListener('change', () => { bookPage = 1; loadBooks(); }));
  async function loadBooks() {
    try {
      const qs = new URLSearchParams({ q: $('bookSearch').value, category: $('bookCategory').value, available: $('bookAvail').checked ? '1' : '', page: bookPage });
      const r = await api('/api/books?' + qs);
      $('bookList').innerHTML = r.items.length ? `<table class="grid clickable"><thead><tr><th>Title</th><th>Author</th><th>ISBN</th><th>Category</th><th>Shelf</th><th>Copies</th></tr></thead><tbody>
        ${r.items.map(b => `<tr data-open-book="${esc(b.id)}"><td><b>${esc(b.title)}</b></td><td>${esc(b.author)}</td><td>${b.isbn ? esc(b.isbn) : ''}</td><td>${esc(b.category)}</td><td>${esc(b.callNumber)}</td>
          <td>${availPill(b)}</td></tr>`).join('')}</tbody></table>${pager(r, p => { bookPage = p; loadBooks(); })}`
        : '<div class="empty">No books found.</div>';
    } catch (e) { fail(e); }
  }
  let editingBook = null;
  $('addBookBtn').addEventListener('click', () => openBook(null));
  async function openBook(id, prefill = {}) {
    const f = $('bookForm'); f.reset(); $('bookError').textContent = '';
    editingBook = id ? await api('/api/books/' + id).catch(fail) : null;
    if (id && !editingBook) return;
    $('bookDialogTitle').textContent = editingBook ? 'Book' : 'Add book';
    $('deleteBookBtn').hidden = !editingBook;
    if (editingBook) for (const k of ['title', 'author', 'category', 'isbn', 'callNumber', 'publisher', 'year', 'notes', 'copies']) f[k].value = editingBook[k] == null ? '' : editingBook[k];
    else { f.copies.value = 1; if (prefill.isbn) f.isbn.value = prefill.isbn; }
    renderBookExtras();
    if (!$('bookDialog').open) $('bookDialog').showModal();
    (prefill.isbn ? f.title : f.title).focus();
  }
  function renderBookExtras() {
    const b = editingBook;
    $('bookCounts').innerHTML = b ? `<div class="counts-box">${availPill(b)}<span>${b.out} checked out</span>${b.lost ? `<span>${b.lost} lost</span>` : ''}${b.damaged ? `<span>${b.damaged} damaged</span>` : ''}<span>borrowed ${plural(b.timesBorrowed, 'time')}</span></div>` : '';
    $('bookLoans').innerHTML = b && b.loans.length ? `<h3>Checked out to</h3>${loanTable(b.loans, { patron: true })}` : '';
  }
  $('bookForm').addEventListener('submit', async e => {
    e.preventDefault();
    const d = formData(e.target);
    try {
      if (editingBook) {
        await api('/api/books/' + editingBook.id, { method: 'PUT', body: d });
        toast('Book saved.', 'good');
        editingBook = await api('/api/books/' + editingBook.id); renderBookExtras();
      } else {
        const b = await api('/api/books', { method: 'POST', body: d });
        toast(`Added "${b.title}" (${plural(b.copies, 'copy')})`, 'good');
        $('bookDialog').close();
        // Adding a book from the check-out box? Go straight back to lending it.
        if (deskPatron && current === 'desk' && $('bookScan')) { $('bookChoices').innerHTML = ''; lend({ bookId: b.id }); }
      }
      if (current === 'books') loadBooks();
    } catch (err) {
      $('bookError').innerHTML = esc(err.message) + (err.data && err.data.duplicate ? ` <button type="button" class="link" data-open-book="${esc(err.data.duplicate)}">Open it</button>` : '');
    }
  });
  $('deleteBookBtn').addEventListener('click', async () => {
    if (!await confirmBox('Delete book', `Delete "${editingBook.title}" from the catalog? To keep a record, set its copies to 0 instead.`, { okLabel: 'Delete book' })) return;
    try { await api('/api/books/' + editingBook.id, { method: 'DELETE', body: {} }); $('bookDialog').close(); toast('Book deleted.'); if (current === 'books') loadBooks(); }
    catch (err) { $('bookError').textContent = err.message; }
  });

  // ---------------- patrons ----------------
  let patronPage = 1;
  loaders.patrons = () => loadPatrons();
  $('patronSearch').addEventListener('input', debounce(() => { patronPage = 1; loadPatrons(); }));
  $('patronStatus').addEventListener('change', () => { patronPage = 1; loadPatrons(); });
  async function loadPatrons() {
    try {
      const r = await api('/api/patrons?' + new URLSearchParams({ q: $('patronSearch').value, status: $('patronStatus').value, page: patronPage }));
      $('patronList').innerHTML = r.items.length ? `<table class="grid clickable"><thead><tr><th>Name</th><th>ID number</th><th>Housing</th><th>Books out</th><th>Status</th></tr></thead><tbody>
        ${r.items.map(p => `<tr data-open-patron="${esc(p.id)}"><td><b>${esc(p.lastName)}</b>, ${esc(p.firstName)}</td><td>${esc(p.number)}</td><td>${esc(p.housing)}</td>
          <td>${p.onLoan}${p.overdue ? ` <span class="pill overdue">${p.overdue} overdue</span>` : ''}</td><td>${p.status === 'active' ? 'Active' : '<span class="pill withdrawn">Inactive</span>'}</td></tr>`).join('')}</tbody></table>${pager(r, p => { patronPage = p; loadPatrons(); })}`
        : '<div class="empty">No patrons found.</div>';
    } catch (e) { fail(e); }
  }
  let editingPatron = null;
  $('addPatronBtn').addEventListener('click', () => openPatron(null));
  async function openPatron(id) {
    const f = $('patronForm'); f.reset(); $('patronError').textContent = '';
    editingPatron = id ? await api('/api/patrons/' + id).catch(fail) : null;
    if (id && !editingPatron) return;
    $('patronDialogTitle').textContent = editingPatron ? `${editingPatron.lastName}, ${editingPatron.firstName}` : 'Add patron';
    $('deletePatronBtn').hidden = !editingPatron;
    if (editingPatron) for (const k of ['number', 'status', 'lastName', 'firstName', 'housing', 'maxLoans', 'notes']) f[k].value = editingPatron[k] == null ? '' : editingPatron[k];
    renderPatronLoans();
    if (!$('patronDialog').open) $('patronDialog').showModal();
    f.number.focus();
  }
  function renderPatronLoans() {
    const p = editingPatron;
    if (!p) { $('patronLoans').innerHTML = ''; return; }
    $('patronLoans').innerHTML = `<h3>Checked out (${p.onLoan} of ${p.limit})</h3>${loanTable(p.loans, { renew: true, lost: true })}
      ${p.history ? `<details><summary>Reading history (${p.history.length})</summary>${loanTable(p.history)}</details>` : ''}`;
  }
  wireLoanTable($('patronLoans'), async () => { editingPatron = await api('/api/patrons/' + editingPatron.id); renderPatronLoans(); });
  $('patronForm').addEventListener('submit', async e => {
    e.preventDefault();
    const d = formData(e.target);
    try {
      if (editingPatron) await api('/api/patrons/' + editingPatron.id, { method: 'PUT', body: d });
      else await api('/api/patrons', { method: 'POST', body: d });
      toast('Patron saved.', 'good'); $('patronDialog').close();
      if (current === 'patrons') loadPatrons();
    } catch (err) { $('patronError').textContent = err.message; }
  });
  $('deletePatronBtn').addEventListener('click', async () => {
    const p = editingPatron;
    if (!await confirmBox('Remove patron', `Remove ${p.lastName}, ${p.firstName} (${p.number})? To keep their record, set them to Inactive instead.`, { okLabel: 'Remove patron' })) return;
    try { await api('/api/patrons/' + p.id, { method: 'DELETE', body: {} }); $('patronDialog').close(); toast('Patron removed.'); if (current === 'patrons') loadPatrons(); }
    catch (err) { $('patronError').textContent = err.message; }
  });

  // ---------------- loans ----------------
  let loanPage = 1;
  loaders.loans = () => loadLoans();
  $('loanStatus').addEventListener('change', () => { loanPage = 1; loadLoans(); });
  $('loanSearch').addEventListener('input', debounce(() => { loanPage = 1; loadLoans(); }));
  async function loadLoans() {
    try {
      const r = await api('/api/loans?' + new URLSearchParams({ status: $('loanStatus').value, q: $('loanSearch').value, page: loanPage }));
      $('loanList').innerHTML = r.items.length ? loanTable(r.items, { patron: true, renew: true, lost: true }) + pager(r, p => { loanPage = p; loadLoans(); }) : '<div class="empty">No loans.</div>';
    } catch (e) { fail(e); }
  }
  wireLoanTable($('loanList'), () => loadLoans());

  // ---------------- reports ----------------
  loaders.reports = () => {
    loadOverdue();
    if (!$('statsTo').value) { $('statsTo').value = todayStr(); $('statsFrom').value = addDays(todayStr(), -90); }
    runStats();
  };
  async function loadOverdue() {
    const r = await api('/api/reports/overdue').catch(fail); if (!r) return;
    if (!r.items.length) { $('overdueOut').innerHTML = '<p class="sub">No overdue books. 🎉</p>'; return; }
    const groups = {};
    for (const l of r.items) (groups[l.housing || 'No housing unit'] = groups[l.housing || 'No housing unit'] || []).push(l);
    $('overdueOut').innerHTML = Object.entries(groups).map(([h, list]) => `<h3>${esc(h)} <small class="sub">(${list.length})</small></h3>${loanTable(list, { patron: true })}`).join('');
  }
  $('statsRun').addEventListener('click', runStats);
  async function runStats() {
    try {
      const s = await api('/api/reports/stats?' + new URLSearchParams({ from: $('statsFrom').value, to: $('statsTo').value }));
      const max = Math.max(1, ...s.byMonth.map(m => m.count));
      $('statsOut').innerHTML = `
        <div class="stats">${[['Checkouts', s.checkouts], ['Patrons served', s.patronsServed], ['Returned late', s.returnedLate], ['Lost', s.lost]].map(([k, v]) => `<div class="stat"><b>${v}</b><span>${k}</span></div>`).join('')}</div>
        <div class="report-grid">
          <div><h3>Checkouts by month</h3>${s.byMonth.length ? `<table class="grid bars">${s.byMonth.map(m => `<tr><td>${esc(m.month)}</td><td class="barcell"><meter min="0" max="${max}" value="${m.count}"></meter></td><td>${m.count}</td></tr>`).join('')}</table>` : '<p class="sub">None in this period.</p>'}</div>
          <div><h3>Most borrowed</h3>${s.topTitles.length ? `<table class="grid">${s.topTitles.map(t => `<tr><td>${esc(t.title)}<br><span class="sub">${esc(t.author)}</span></td><td>${t.count}</td></tr>`).join('')}</table>` : '<p class="sub">None in this period.</p>'}</div>
          <div><h3>By category</h3>${s.byCategory.length ? `<table class="grid">${s.byCategory.map(c => `<tr><td>${esc(c.category)}</td><td>${c.count}</td></tr>`).join('')}</table>` : '<p class="sub">None in this period.</p>'}</div>
          <div><h3>Collection today</h3><table class="grid"><tr><td>Books (titles)</td><td>${s.titles}</td></tr><tr><td>Copies available</td><td>${s.copyStatus.available}</td></tr><tr><td>Copies checked out</td><td>${s.copyStatus.out}</td></tr><tr><td>Lost (all time)</td><td>${s.copyStatus.lost}</td></tr><tr><td>Damaged (all time)</td><td>${s.copyStatus.damaged}</td></tr></table></div>
        </div>`;
    } catch (e) { fail(e); }
  }

  // ---------------- accounts ----------------
  let editingStaff = null;
  loaders.staff = async () => {
    try {
      const r = await api('/api/staff');
      $('staffList').innerHTML = `<table class="grid clickable"><thead><tr><th>Name</th><th>Username</th><th>Role</th><th>Last login</th><th>Status</th></tr></thead><tbody>
        ${r.items.map(s => `<tr data-staff='${esc(JSON.stringify(s))}'><td><b>${esc(s.name)}</b></td><td>${esc(s.username)}</td><td>${s.role === 'supervisor' ? 'Supervisor' : 'Clerk'}</td>
          <td>${esc(fmtTime(s.lastLogin)) || '<span class="sub">never</span>'}</td>
          <td>${!s.active ? '<span class="pill withdrawn">Inactive</span>' : s.locked ? '<span class="pill overdue">Locked</span>' : s.mustChangePin ? '<span class="pill damaged">Must set PIN</span>' : 'Active'}</td></tr>`).join('')}</tbody></table>`;
    } catch (e) { fail(e); }
  };
  $('staffList').addEventListener('click', e => { const tr = e.target.closest('[data-staff]'); if (tr) openStaff(JSON.parse(tr.dataset.staff)); });
  $('addStaffBtn').addEventListener('click', () => openStaff(null));
  function updateStaffPinRule() { $('staffPinRule').textContent = `(${PIN_RULES[$('staffForm').role.value]})`; }
  $('staffForm').role.addEventListener('change', updateStaffPinRule);
  function openStaff(s) {
    editingStaff = s;
    const f = $('staffForm'); f.reset(); $('staffError').textContent = '';
    $('staffDialogTitle').textContent = s ? s.name : 'Add account';
    f.username.disabled = !!s;
    if (s) { f.name.value = s.name; f.username.value = s.username; f.role.value = s.role; f.active.checked = s.active; }
    $('staffActiveLabel').hidden = !s;
    $('unlockStaffBtn').hidden = !(s && s.locked);
    $('staffPinLabel').textContent = s ? 'Reset PIN (leave blank to keep)' : 'Starting PIN';
    $('staffPinNote').textContent = s ? 'After a PIN reset they must choose their own PIN at their next login.' : 'They must choose their own PIN the first time they log in.';
    updateStaffPinRule();
    $('staffDialog').showModal(); f.name.focus();
  }
  $('staffForm').addEventListener('submit', async e => {
    e.preventDefault();
    const f = e.target; $('staffError').textContent = '';
    if (f.pin.value !== f.confirmPin.value) { $('staffError').textContent = 'The two PINs do not match.'; return; }
    try {
      if (editingStaff) {
        const body = { name: f.name.value, role: f.role.value, active: f.active.checked };
        if (f.pin.value) body.pin = f.pin.value;
        await api('/api/staff/' + editingStaff.id, { method: 'PUT', body });
      } else {
        await api('/api/staff', { method: 'POST', body: { name: f.name.value, username: f.username.value, role: f.role.value, pin: f.pin.value } });
      }
      $('staffDialog').close(); toast('Account saved.', 'good'); loaders.staff();
    } catch (err) { $('staffError').textContent = err.message; }
  });
  $('unlockStaffBtn').addEventListener('click', async () => {
    try { await api('/api/staff/' + editingStaff.id, { method: 'PUT', body: { unlock: true } }); $('staffDialog').close(); toast('Account unlocked.'); loaders.staff(); }
    catch (err) { $('staffError').textContent = err.message; }
  });
  $('overridePinForm').addEventListener('submit', async e => {
    e.preventDefault();
    const f = e.target; $('overridePinError').textContent = '';
    if (f.newPin.value !== f.confirmPin.value) { $('overridePinError').textContent = 'The two PINs do not match.'; return; }
    try { await api('/api/override-pin', { method: 'PUT', body: { newPin: f.newPin.value } }); f.reset(); toast('Override PIN changed. Write it down and keep it safe.', 'good'); }
    catch (err) { $('overridePinError').textContent = err.message; }
  });

  // ---------------- my PIN ----------------
  $('myPinBtn').addEventListener('click', () => {
    $('myPinForm').reset(); $('myPinError').textContent = '';
    $('myPinRule').textContent = `(${PIN_RULES[me.role] || ''})`;
    $('myPinDialog').showModal(); $('myPinForm').currentPin.focus();
  });
  $('myPinForm').addEventListener('submit', async e => {
    e.preventDefault();
    const f = e.target; $('myPinError').textContent = '';
    if (!checkNewPin(f, $('myPinError'))) return;
    try { await api('/api/me/pin', { method: 'PUT', body: { currentPin: f.currentPin.value, newPin: f.newPin.value } }); $('myPinDialog').close(); toast('PIN changed.', 'good'); refreshStats(); }
    catch (err) { $('myPinError').textContent = err.message; }
  });
  $('defaultPinWarning').textContent = '⚠ This account still has the default PIN. Click "My PIN" to change it.';

  // ---------------- audit log ----------------
  let auditPage = 1;
  loaders.audit = () => loadAudit();
  $('auditMonth').addEventListener('change', () => { auditPage = 1; loadAudit(); });
  $('auditSearch').addEventListener('input', debounce(() => { auditPage = 1; loadAudit(); }));
  async function loadAudit() {
    try {
      const r = await api('/api/audit?' + new URLSearchParams({ month: $('auditMonth').value, q: $('auditSearch').value, page: auditPage }));
      $('auditMonth').innerHTML = r.months.map(m => `<option ${m === r.month ? 'selected' : ''}>${esc(m)}</option>`).join('');
      $('auditList').innerHTML = r.items.length ? `<table class="grid"><thead><tr><th>When</th><th>Who</th><th>Action</th><th>Details</th></tr></thead><tbody>
        ${r.items.map(e => `<tr class="${/failed|lost|deleted|purged|restore|OVERRIDDEN/.test(e.action + e.detail) ? 'flag-row' : ''}"><td class="nowrap">${esc(fmtTime(e.t))}</td><td>${esc(e.who)}</td><td>${esc(e.action)}</td><td>${esc(e.detail)}</td></tr>`).join('')}
        </tbody></table>${pager(r, p => { auditPage = p; loadAudit(); })}` : '<div class="empty">Nothing logged.</div>';
    } catch (e) { fail(e); }
  }

  // ---------------- settings & data ----------------
  loaders.settings = async () => {
    try {
      settings = await api('/api/settings');
      const f = $('settingsForm');
      for (const k of ['libraryName', 'facilityName', 'loanDays', 'maxLoans', 'blockAtOverdue', 'maxRenewals', 'idleMinutes']) f[k].value = settings[k];
      f.categories.value = settings.categories.join('\n');
      await loadFiles();
    } catch (e) { fail(e); }
  };
  $('settingsForm').addEventListener('submit', async e => {
    e.preventDefault();
    const d = formData(e.target);
    d.categories = d.categories.split('\n').map(s => s.trim()).filter(Boolean);
    try {
      const r = await api('/api/settings', { method: 'PUT', body: d });
      settings = r.settings; idleMinutes = settings.idleMinutes;
      $('settingsError').textContent = ''; toast('Settings saved.', 'good');
      $('appTitle').textContent = settings.libraryName; $('appFacility').textContent = settings.facilityName || '';
      const catOpts = settings.categories.map(c => `<option>${esc(c)}</option>`).join('');
      $('bookCategory').innerHTML = `<option value="">All categories</option>${catOpts}`;
      $('bookCategorySelect').innerHTML = `<option value="">(none)</option>${catOpts}`;
    } catch (err) { $('settingsError').textContent = err.message; }
  });
  const kb = n => n > 1e6 ? (n / 1e6).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB';
  async function loadFiles() {
    const r = await api('/api/data/files');
    $('backupFolder').textContent = r.folders.backups; $('importFolder').textContent = r.folders.imports; $('exportFolder').textContent = r.folders.exports;
    $('backupList').innerHTML = r.backups.length ? `<table class="grid"><thead><tr><th>Backup</th><th>Saved</th><th>Size</th><th></th></tr></thead><tbody>
      ${r.backups.slice(0, 10).map(b => `<tr><td>${esc(b.name)}</td><td>${esc(fmtTime(b.modified))}</td><td>${kb(b.size)}</td><td><button class="btn small" data-restore="${esc(b.name)}">Restore</button></td></tr>`).join('')}
      </tbody></table>` : '<p class="sub">No backups yet.</p>';
    $('importList').innerHTML = r.imports.length ? `<table class="grid"><thead><tr><th>File</th><th>Added</th><th>Contains</th><th></th></tr></thead><tbody>
      ${r.imports.map(f => `<tr><td>${esc(f.name)}</td><td>${esc(fmtTime(f.modified))}</td>
        <td><select data-kind="${esc(f.name)}"><option value="books" ${/patron|inmate|roster/i.test(f.name) ? '' : 'selected'}>Books</option><option value="patrons" ${/patron|inmate|roster/i.test(f.name) ? 'selected' : ''}>Patrons</option></select></td>
        <td class="row-actions"><button class="btn small" data-preview="${esc(f.name)}">Preview</button><button class="btn small primary" data-import="${esc(f.name)}">Import</button></td></tr>`).join('')}
      </tbody></table>` : '<p class="sub">No CSV files in the import folder.</p>';
  }
  $('backupNow').addEventListener('click', async () => {
    try { const r = await api('/api/data/backup', { method: 'POST', body: {} }); toast('Saved ' + r.name, 'good'); loadFiles(); } catch (e) { fail(e); }
  });
  $('backupList').addEventListener('click', async e => {
    const b = e.target.closest('[data-restore]'); if (!b) return;
    if (!await confirmBox('Restore backup', `Replace ALL books, patrons and loans with the backup "${b.dataset.restore}"? A safety copy of the current data is saved first. Accounts and PINs are not changed.`, { okLabel: 'Restore' })) return;
    try { const r = await api('/api/data/restore', { method: 'POST', body: { name: b.dataset.restore } }); toast(`Restored: ${r.books} books, ${r.patrons} patrons, ${r.loans} loans.`, 'good'); loadFiles(); }
    catch (err) { fail(err); }
  });
  $('importList').addEventListener('click', async e => {
    const b = e.target.closest('[data-preview],[data-import]'); if (!b) return;
    const name = b.dataset.preview || b.dataset.import, dryRun = !!b.dataset.preview;
    const kind = $('importList').querySelector(`[data-kind="${CSS.escape(name)}"]`).value;
    if (!dryRun && !await confirmBox('Import', `Import ${kind} from "${name}"? ${kind === 'patrons' ? 'Patrons with an ID number already in the system are updated.' : 'Books are added; a row whose ISBN (or title and author) is already in the catalog adds its copies to that book.'}`, { okLabel: 'Import', danger: false })) return;
    try {
      const r = await api('/api/data/import', { method: 'POST', body: { name, kind, dryRun } });
      $('importResult').innerHTML = `<div class="result ${r.errors.length ? 'warn' : 'ok'}"><b>${dryRun ? 'Preview (nothing saved yet)' : 'Imported'}:</b> ${esc(r.summary)}
        ${r.errors.length ? `<ul>${r.errors.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}</div>`;
      if (!dryRun) toast('Import finished.', 'good');
    } catch (err) { fail(err); }
  });
  document.querySelectorAll('[data-export]').forEach(b => b.addEventListener('click', async () => {
    try { const r = await api('/api/data/export', { method: 'POST', body: { what: b.dataset.export } }); $('exportStatus').textContent = `Saved ${r.name} in ${r.folder}`; loadFiles(); }
    catch (e) { fail(e); }
  }));
  $('purgeForm').addEventListener('submit', async e => {
    e.preventDefault();
    const before = e.target.before.value; $('purgeError').textContent = '';
    if (!before) { $('purgeError').textContent = 'Choose a date.'; return; }
    if (!await confirmBox('Delete reading history', `Permanently delete every returned loan from before ${fmtDate(before)}? This cannot be undone (except by restoring a backup).`, { okLabel: 'Delete history' })) return;
    try { const r = await api('/api/data/purge-history', { method: 'POST', body: { before } }); toast(`Deleted ${plural(r.removed, 'old loan')}.`); }
    catch (err) { $('purgeError').textContent = err.message; }
  });

  // ---------------- keyboard shortcuts for the desk ----------------
  document.addEventListener('keydown', e => {
    if (!me || $('appView').hidden || document.querySelector('dialog[open]')) return;
    if (e.key === 'F2') { e.preventDefault(); go('desk'); $('patronScan').focus(); }
    if (e.key === 'F3') { e.preventDefault(); go('desk'); $('returnScan').focus(); }
    if (e.key === 'F4') { e.preventDefault(); go('books'); $('bookSearch').focus(); }
  });

  boot().catch(() => showLogin());
})();
