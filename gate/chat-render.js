// vaultnotes gate — chat rendering. chat.js streams answers into `.msg-assistant .text` as
// plain text; this mirrors each one into a sibling `.md` element rendered like notes.html
// (Obsidian markdown + KaTeX + wikilinks), sanitized with DOMPurify since it is model output.
// Also points citation chips (which link to raw /notes/*.md files) at notes.html instead.
(function () {
  const escHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const escAttr = escHtml;
  const normKey = (s) => String(s).toLowerCase().replace(/\.md$/, '').replace(/[_\s\-]+/g, ' ').trim();
  const noteHref = (project, file) => '/notes.html#' + encodeURIComponent(project) + '/' + encodeURIComponent(file);

  // Wikilink index from the decrypted chunk list: normalized note name → [{project, file}].
  let wiki = null;
  async function loadWiki() {
    try {
      const chunks = JSON.parse(new TextDecoder().decode(await VaultGate.fetchDecrypted('/public/chunks.json.enc')));
      const idx = {};
      for (const c of chunks) {
        const m = /^notes\/([^/]+)\/(.+)$/.exec(c.filePath || '');
        if (!m) continue;
        const list = (idx[normKey(m[2])] ||= []);
        if (!list.some((h) => h.project === m[1] && h.file === m[2])) list.push({ project: m[1], file: m[2] });
      }
      wiki = idx;
      document.querySelectorAll('.msg-assistant .md').forEach(hydrateWikilinks);
    } catch {
      wiki = {};
    }
  }
  VaultGate.ready.then(loadWiki);

  function hydrateWikilinks(container) {
    if (!wiki) return;
    container.querySelectorAll('a.wikilink[data-target]').forEach((a) => {
      let t = a.getAttribute('data-target').split('#')[0].split('^')[0];
      const slash = t.lastIndexOf('/');
      if (slash !== -1) t = t.slice(slash + 1);
      const hit = (wiki[normKey(t)] || [])[0];
      if (!hit) { a.classList.add('broken'); a.removeAttribute('href'); a.title = `No note found for "${t}"`; return; }
      a.href = noteHref(hit.project, hit.file);
      a.target = '_blank';
      a.rel = 'noopener';
      a.title = `${hit.project} › ${hit.file}`;
    });
  }

  function render(md) {
    const math = [];
    const stash = (tex, display) => `@@MATH${math.push({ tex, display }) - 1}@@`;
    let work = md
      .replace(/\$\$([\s\S]+?)\$\$/g, (_, tex) => stash(tex.trim(), true))
      .replace(/\\\[([\s\S]+?)\\\]/g, (_, tex) => stash(tex.trim(), true))
      .replace(/\\\(([\s\S]+?)\\\)/g, (_, tex) => stash(tex.trim(), false))
      .replace(/(?<![\\$])\$(?!\s)([^$\n]+?)(?<!\s)\$(?!\$)/g, (_, tex) => stash(tex, false));
    work = work
      .replace(/!\[\[([^\]]+)\]\]/g, '_[image: $1]_')
      .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, (_, t, d) => `<a class="wikilink" data-target="${escAttr(t)}">${escHtml(d)}</a>`)
      .replace(/\[\[([^\]]+)\]\]/g, (_, t) => `<a class="wikilink" data-target="${escAttr(t)}">${escHtml(t)}</a>`)
      .replace(/==([^=\n]+)==/g, '<mark>$1</mark>');
    let html = window.marked ? marked.parse(work, { breaks: true, gfm: true }) : `<p>${escHtml(work)}</p>`;
    html = window.DOMPurify ? DOMPurify.sanitize(html) : escHtml(html);
    return html.replace(/@@MATH(\d+)@@/g, (_, i) => {
      const { tex, display } = math[+i];
      const raw = display ? `$$${tex}$$` : `$${tex}$`;
      if (!window.katex) return `<code>${escHtml(raw)}</code>`;
      try { return katex.renderToString(tex, { displayMode: display, throwOnError: false }); }
      catch { return `<code>${escHtml(raw)}</code>`; }
    });
  }

  const last = new WeakMap();
  const pending = new Set();
  let scheduled = false;

  function flush() {
    scheduled = false;
    const box = document.getElementById('messages');
    const atBottom = box && box.scrollHeight - box.scrollTop - box.clientHeight < 80;
    for (const textEl of pending) {
      const raw = textEl.textContent;
      if (last.get(textEl) === raw) continue;
      last.set(textEl, raw);
      let out = textEl.nextElementSibling;
      if (!out || !out.classList.contains('md')) {
        out = document.createElement('div');
        out.className = 'md';
        textEl.after(out);
        textEl.classList.add('vn-raw');
      }
      out.innerHTML = render(raw);
      hydrateWikilinks(out);
    }
    pending.clear();
    if (box && atBottom) box.scrollTop = box.scrollHeight;
  }

  function fixChips(root) {
    root.querySelectorAll('.citations a.chip[href^="/notes/"]').forEach((a) => {
      const m = /^\/notes\/([^/]+)\/(.+)$/.exec(a.getAttribute('href'));
      if (m) a.href = noteHref(decodeURIComponent(m[1]), decodeURIComponent(m[2]));
    });
  }

  function scan() {
    document.querySelectorAll('.msg-assistant .text').forEach((el) => pending.add(el));
    fixChips(document);
    if (!scheduled) { scheduled = true; requestAnimationFrame(flush); }
  }

  document.addEventListener('DOMContentLoaded', () => {
    const box = document.getElementById('messages');
    if (box) new MutationObserver(scan).observe(box, { childList: true, subtree: true, characterData: true });
  });
})();
