// vaultnotes gate — notes.html side. Runs after the page script: unlocks, decrypts the
// notes bundle, fills PROJECTS[*].files, serves /notes/* from memory, then re-routes.
(function () {
  const overlay = document.getElementById('vn-gate');
  const form = document.getElementById('vn-gate-form');
  const input = document.getElementById('vn-gate-pw');
  const err = document.getElementById('vn-gate-err');
  let NOTES = null; // { project: { filename: text } }

  const realFetch = window.fetch.bind(window);
  window.fetch = function (resource, init) {
    const url = new URL(typeof resource === 'string' ? resource : resource.url, location.href);
    if (NOTES && url.origin === location.origin && url.pathname.startsWith('/notes/')) {
      const [, , proj, ...rest] = url.pathname.split('/');
      const text = NOTES[decodeURIComponent(proj)]?.[decodeURIComponent(rest.join('/'))];
      return Promise.resolve(
        text === undefined
          ? new Response('Not found', { status: 404 })
          : new Response(text, { status: 200, headers: { 'content-type': 'text/markdown; charset=utf-8' } }),
      );
    }
    return realFetch(resource, init);
  };

  // .html notes render in an iframe by URL; point it at the decrypted text instead.
  const origLoadFile = loadFile;
  loadFile = async function (project, filename, itemEl) {
    await origLoadFile(project, filename, itemEl);
    if (filename.endsWith('.html') && NOTES?.[project]?.[filename] !== undefined) {
      const f = document.querySelector('#content-area iframe');
      if (f) { f.removeAttribute('src'); f.srcdoc = NOTES[project][filename]; }
    }
  };

  async function open() {
    const buf = await VaultGate.fetchDecrypted('/vault/notes.enc');
    NOTES = JSON.parse(new TextDecoder().decode(buf));
    for (const [proj, data] of Object.entries(PROJECTS)) {
      data.files = Object.keys(NOTES[proj] || {}).sort();
    }
    overlay.remove();
    document.documentElement.classList.remove('vn-locked');
    // Re-run the page's hash routing now that file lists exist.
    if (typeof stopConstellation === 'function') stopConstellation();
    const hash = location.hash.slice(1);
    const slash = hash.indexOf('/');
    const project = slash > 0 ? decodeURIComponent(hash.slice(0, slash)) : null;
    const tabEl = project && document.querySelector(`.tab[data-project="${project}"]`);
    if (tabEl) {
      selectProject(project, tabEl);
      setTimeout(() => loadFileByName(project, decodeURIComponent(hash.slice(slash + 1))), 0);
    } else {
      calYear = undefined;
      showDashboard();
    }
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    err.textContent = '';
    form.querySelector('button').disabled = true;
    try {
      await VaultGate.unlockWithPassword(input.value);
      await open();
    } catch (ex) {
      err.textContent = ex.message || String(ex);
      input.value = '';
      form.querySelector('button').disabled = false;
    }
  });

  window.vnLock = () => VaultGate.lock();

  VaultGate.tryStoredKey().then((ok) => (ok ? open() : input.focus())).catch(() => input.focus());
})();
