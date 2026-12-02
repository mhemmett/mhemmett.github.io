#!/usr/bin/env node
// vaultnotes gate — post-build encryption for a public GitHub Pages notes site.
//
//   node gate/gate.mjs seal [--new-salt] [--with-index]   encrypt notes/ → vault/notes.enc (+ public/* → public/*.enc with --with-index),
//                                         patch notes.html + chat/index.html + workflow + .gitignore,
//                                         then verify nothing plaintext would be committed
//   node gate/gate.mjs seal-index          encrypt public/{search-index.json,chunks.json,embeddings.bin}
//   node gate/gate.mjs unseal-notes        decrypt vault/notes.enc → notes/ (used by the GitHub Action)
//
// Password: $VAULTNOTES_GATE_PASSWORD, else ~/.config/vaultnotes/gate.key (first line).
// Crypto: PBKDF2-SHA256 (600k iterations, 16-byte salt) → AES-256-GCM, 12-byte random IV per file.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const { subtle } = globalThis.crypto;
const getRandomValues = (a) => globalThis.crypto.getRandomValues(a);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const P = (...a) => path.join(ROOT, ...a);
const ITER = 600_000;
const INDEX_FILES = ['search-index.json', 'chunks.json', 'embeddings.bin'];
const MARK = 'vaultnotes-gate';
const b64 = (u8) => Buffer.from(u8).toString('base64');
const unb64 = (s) => new Uint8Array(Buffer.from(s, 'base64'));
const die = (m) => { console.error(`gate: ${m}`); process.exit(1); };

function password() {
  if (process.env.VAULTNOTES_GATE_PASSWORD) return process.env.VAULTNOTES_GATE_PASSWORD;
  const f = path.join(os.homedir(), '.config', 'vaultnotes', 'gate.key');
  if (fs.existsSync(f)) {
    const pw = fs.readFileSync(f, 'utf8').split(/\r?\n/)[0];
    if (pw) return pw;
  }
  die('no password: set VAULTNOTES_GATE_PASSWORD or write it to ~/.config/vaultnotes/gate.key');
}

async function deriveKey(pw, salt, iter) {
  const base = await subtle.importKey('raw', new TextEncoder().encode(pw), 'PBKDF2', false, ['deriveKey']);
  return subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter }, base,
    { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
async function encrypt(key, bytes) {
  const iv = getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv }, key, bytes));
  return { v: 1, iv: b64(iv), ct: b64(ct) };
}
async function decrypt(key, env) {
  return new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv: unb64(env.iv) }, key, unb64(env.ct)));
}

// meta.json holds the salt + a check envelope so the browser can verify a password cheaply.
async function loadKey({ create = false, newSalt = false } = {}) {
  const pw = password();
  const metaPath = P('vault', 'meta.json');
  if (fs.existsSync(metaPath) && !newSalt) {
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    const key = await deriveKey(pw, unb64(meta.salt), meta.iter);
    try { await decrypt(key, meta.check); } catch { die('password does not match vault/meta.json (use --new-salt to rotate)'); }
    return key;
  }
  if (!create) die('vault/meta.json missing — run `seal` locally first');
  const salt = getRandomValues(new Uint8Array(16));
  const key = await deriveKey(pw, salt, ITER);
  const meta = { v: 1, kdf: 'PBKDF2-SHA256', iter: ITER, salt: b64(salt),
    check: await encrypt(key, new TextEncoder().encode('vaultnotes-gate-ok')) };
  fs.mkdirSync(P('vault'), { recursive: true });
  fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2) + '\n');
  return key;
}

function folders() {
  const cfg = JSON.parse(fs.readFileSync(P('rag-config.json'), 'utf8'));
  if (!Array.isArray(cfg.folders) || !cfg.folders.length) die('rag-config.json lists no folders');
  return cfg.folders;
}

function readNotes() {
  const bundle = {};
  for (const folder of folders()) {
    const dir = P('notes', folder);
    bundle[folder] = {};
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir).sort()) {
      if (/\.(md|html)$/.test(f) && fs.statSync(path.join(dir, f)).isFile()) {
        bundle[folder][f] = fs.readFileSync(path.join(dir, f), 'utf8');
      }
    }
  }
  return bundle;
}

async function sealIndex(key) {
  let n = 0;
  for (const f of INDEX_FILES) {
    const src = P('public', f);
    if (!fs.existsSync(src)) continue;
    fs.writeFileSync(src + '.enc', JSON.stringify(await encrypt(key, fs.readFileSync(src))));
    n++;
  }
  console.log(`gate: sealed ${n} index file(s) → public/*.enc`);
}

function patchNotesHtml() {
  const f = P('notes.html');
  let html = fs.readFileSync(f, 'utf8');
  if (html.includes(MARK)) return console.log('gate: notes.html already patched');
  // Hide file names: the lists are filled from the decrypted bundle after unlock.
  html = html.replace(/(\/\/ AUTO-FILES:(.+?):START)[\s\S]*?(\] \/\/ AUTO-FILES:\2:END)/g, '$1\n    $3');
  const style = `<style id="${MARK}">
html.vn-locked body > *:not(#vn-gate) { visibility: hidden; }
#vn-gate { position: fixed; inset: 0; z-index: 99999; display: flex; align-items: center; justify-content: center;
  background: var(--bg, #0b0f17); color: var(--text, #e6e6e6); font-family: var(--font-sans, system-ui, sans-serif); }
#vn-gate form { display: flex; flex-direction: column; gap: 12px; width: min(320px, 86vw); }
#vn-gate h1 { font-family: var(--font-serif, Georgia, serif); font-weight: 500; font-size: 22px; margin: 0 0 4px; }
#vn-gate p { margin: 0; font-size: 13px; color: var(--text-2, #9aa4b2); }
#vn-gate input, #vn-gate button { font: inherit; padding: 10px 12px; border-radius: 8px;
  border: 1px solid var(--border-2, #2a3342); background: var(--bg2, #111827); color: inherit; }
#vn-gate button { cursor: pointer; background: var(--accent, #4f8cff); border-color: transparent; color: #fff; }
#vn-gate .err { color: #ff6b6b; min-height: 1em; }
</style>
<script>document.documentElement.classList.add('vn-locked');</script>
</head>`;
  const overlay = `<body>
<div id="vn-gate"><form id="vn-gate-form" autocomplete="on">
  <h1>Private notes</h1><p>Enter the password to decrypt.</p>
  <input id="vn-gate-pw" type="password" name="password" autocomplete="current-password" placeholder="password" required>
  <button type="submit">Unlock</button><p id="vn-gate-err" class="err" role="alert"></p>
</form></div>`;
  const scripts = `<script src="/gate/gate-client.js"></script>
<script src="/gate/notes-gate.js"></script>
</body>`;
  const before = html;
  html = html.replace('</head>', style).replace('<body>', overlay).replace(/<\/body>(?![\s\S]*<\/body>)/, scripts);
  if (html === before || !html.includes('vn-gate-form') || !html.includes('notes-gate.js')) die('could not patch notes.html');
  fs.writeFileSync(f, html);
  console.log('gate: patched notes.html');
}

function patchChat() {
  const f = P('chat', 'index.html');
  if (!fs.existsSync(f)) return;
  let html = fs.readFileSync(f, 'utf8');
  if (html.includes('chat-render.js')) return;
  // Drop an older gate block (decrypt only) before inserting the current one.
  html = html.replace(/[ \t]*<script src="\/gate\/gate-client\.js"><\/script>\n[ \t]*<script src="\/gate\/chat-gate\.js"><\/script>\n/, '');
  const tag = '<script type="module" src="chat.js"></script>';
  if (!html.includes(tag) || !html.includes('</head>')) die('could not patch chat/index.html');
  const head = `  <link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/katex.min.css">
  <link rel="stylesheet" href="/gate/chat-render.css">
</head>`;
  const scripts = `<script src="https://cdn.jsdelivr.net/npm/marked/marked.min.js"></script>
  <script src="https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/katex.min.js"></script>
  <script src="https://cdn.jsdelivr.net/npm/dompurify@3.2.4/dist/purify.min.js"></script>
  <script src="/gate/gate-client.js"></script>
  <script src="/gate/chat-gate.js"></script>
  <script src="/gate/chat-render.js"></script>
  ${tag}`;
  html = html.replace('</head>', head).replace(tag, scripts);
  fs.writeFileSync(f, html);
  console.log('gate: patched chat/index.html');
}

function patchRepoFiles() {
  fs.mkdirSync(P('.github', 'workflows'), { recursive: true });
  fs.copyFileSync(P('gate', 'build-index.yml'), P('.github', 'workflows', 'build-index.yml'));
  const gi = P('.gitignore');
  const need = ['/notes/', ...INDEX_FILES.map((f) => `/public/${f}`)];
  const have = fs.existsSync(gi) ? fs.readFileSync(gi, 'utf8').split('\n').filter(Boolean) : [];
  fs.writeFileSync(gi, [...have, ...need.filter((n) => !have.includes(n))].join('\n') + '\n');
}

// Refuse if anything that git would commit is plaintext note content.
function verify(bundle) {
  const files = execFileSync('git', ['ls-files', '-co', '--exclude-standard'], { cwd: ROOT, encoding: 'utf8' })
    .split('\n').filter(Boolean);
  const bad = files.filter((f) => f.startsWith('notes/') || INDEX_FILES.map((x) => `public/${x}`).includes(f));
  if (bad.length) die(`plaintext would be committed: ${bad.slice(0, 5).join(', ')}`);
  const probes = [];
  for (const proj of Object.values(bundle)) for (const text of Object.values(proj)) {
    const line = text.split('\n').map((l) => l.trim()).filter((l) => l.length >= 40).sort((a, b) => b.length - a.length)[0];
    if (line) probes.push(line.slice(0, 60));
  }
  const leaks = [];
  for (const f of files) {
    const p = P(f);
    if (!fs.existsSync(p) || fs.statSync(p).size > 5e6) continue;
    const t = fs.readFileSync(p, 'utf8');
    for (const pr of probes) if (t.includes(pr)) leaks.push(`${f}: "${pr.slice(0, 40)}…"`);
  }
  if (leaks.length) die(`note text found in committed files:\n  ${leaks.slice(0, 10).join('\n  ')}`);
  console.log(`gate: verified — ${files.length} committable files, no plaintext notes (${probes.length} probes)`);
}

const [cmd, ...flags] = process.argv.slice(2);
if (cmd === 'seal') {
  const key = await loadKey({ create: true, newSalt: flags.includes('--new-salt') });
  const bundle = readNotes();
  const count = Object.values(bundle).reduce((n, p) => n + Object.keys(p).length, 0);
  if (!count) die('no notes found under notes/ — run the vaultnotes sync step first');
  fs.writeFileSync(P('vault', 'notes.enc'), JSON.stringify(await encrypt(key, new TextEncoder().encode(JSON.stringify(bundle)))));
  console.log(`gate: sealed ${count} notes across ${Object.keys(bundle).length} projects → vault/notes.enc`);
  // The RAG index is built + encrypted by the GitHub Action; local plaintext public/* is usually stale.
  if (flags.includes("--with-index")) await sealIndex(key);
  else console.log("gate: index left as-is (built by the GitHub Action; pass --with-index to re-seal local public/*)");
  patchNotesHtml();
  patchChat();
  patchRepoFiles();
  verify(bundle);
} else if (cmd === 'seal-index') {
  await sealIndex(await loadKey());
} else if (cmd === 'unseal-notes') {
  const key = await loadKey();
  const bundle = JSON.parse(new TextDecoder().decode(await decrypt(key, JSON.parse(fs.readFileSync(P('vault', 'notes.enc'), 'utf8')))));
  let n = 0;
  for (const [proj, files] of Object.entries(bundle)) {
    fs.mkdirSync(P('notes', proj), { recursive: true });
    for (const [name, text] of Object.entries(files)) { fs.writeFileSync(P('notes', proj, name), text); n++; }
  }
  console.log(`gate: unsealed ${n} notes → notes/`);
} else {
  die('usage: gate.mjs seal [--new-salt] | seal-index | unseal-notes');
}
