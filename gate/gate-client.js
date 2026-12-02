// vaultnotes gate — browser side. Derives an AES-256-GCM key from the site password
// (PBKDF2-SHA256) and decrypts the envelopes written by gate/gate.mjs.
// The derived key (not the password) is cached in sessionStorage for this tab only.
(function () {
  const META_URL = '/vault/meta.json';
  const SS_KEY = 'vaultnotes-gate-key';

  const b64ToBytes = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  const bytesToB64 = (b) => {
    let s = '';
    const u = new Uint8Array(b);
    for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
    return btoa(s);
  };

  let metaPromise = null;
  const getMeta = () =>
    (metaPromise ||= fetch(META_URL, { cache: 'no-cache' }).then((r) => {
      if (!r.ok) throw new Error(`meta.json ${r.status}`);
      return r.json();
    }));

  let key = null;
  let resolveReady;
  const ready = new Promise((r) => (resolveReady = r));

  async function decryptEnvelope(env, k) {
    return crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64ToBytes(env.iv) }, k || key, b64ToBytes(env.ct));
  }

  async function accept(k) {
    const meta = await getMeta();
    await decryptEnvelope(meta.check, k); // throws on wrong key
    key = k;
    resolveReady(k);
    return k;
  }

  async function unlockWithPassword(pw) {
    const meta = await getMeta();
    const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(pw), 'PBKDF2', false, ['deriveKey']);
    const k = await crypto.subtle.deriveKey(
      { name: 'PBKDF2', hash: 'SHA-256', salt: b64ToBytes(meta.salt), iterations: meta.iter },
      base,
      { name: 'AES-GCM', length: 256 },
      true,
      ['decrypt'],
    );
    try {
      await accept(k);
    } catch {
      throw new Error('Wrong password.');
    }
    try {
      sessionStorage.setItem(SS_KEY, JSON.stringify({ salt: meta.salt, raw: bytesToB64(await crypto.subtle.exportKey('raw', k)) }));
    } catch {}
    return k;
  }

  async function tryStoredKey() {
    try {
      const s = JSON.parse(sessionStorage.getItem(SS_KEY) || 'null');
      if (!s) return false;
      const meta = await getMeta();
      if (s.salt !== meta.salt) return false;
      const k = await crypto.subtle.importKey('raw', b64ToBytes(s.raw), 'AES-GCM', true, ['decrypt']);
      await accept(k);
      return true;
    } catch {
      sessionStorage.removeItem(SS_KEY);
      return false;
    }
  }

  async function fetchDecrypted(url) {
    const k = await ready;
    const r = await fetch(url, { cache: 'no-cache' });
    if (!r.ok) throw new Error(`${url} ${r.status}`);
    return decryptEnvelope(await r.json(), k);
  }

  function lock() {
    sessionStorage.removeItem(SS_KEY);
    location.reload();
  }

  window.VaultGate = { ready, unlockWithPassword, tryStoredKey, fetchDecrypted, lock, get unlocked() { return !!key; } };
})();
