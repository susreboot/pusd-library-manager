'use strict';
(() => {
  const port = Number(new URLSearchParams(location.search).get('port')) || 3000;
  const target = `http://localhost:${port}/`;
  const started = Date.now();

  async function check() {
    try {
      // "no-cors" is enough: the request only succeeds if the server is up.
      await fetch(`${target}api/info?t=${Date.now()}`, { mode: 'no-cors', cache: 'no-store' });
      location.replace(target);
      return;
    } catch { /* not up yet */ }
    if (Date.now() - started > 60 * 1000) {
      document.getElementById('msg').textContent =
        'Still waiting for the library server. If this stays up, ask a supervisor to restart the PC.';
    }
    setTimeout(check, 2000);
  }
  check();
})();
