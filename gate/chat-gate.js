// vaultnotes gate — chat side. Loaded before chat.js. The password chat.js sends to the
// Worker's /embed "ping" also unlocks the encrypted index, so CHAT_PASSWORD must equal the
// site password. /public/{search-index.json,chunks.json,embeddings.bin} are served by
// decrypting the matching *.enc files.
(function () {
  const ENCRYPTED = new Set(['/public/search-index.json', '/public/chunks.json', '/public/embeddings.bin']);
  const realFetch = window.fetch.bind(window);
  VaultGate.tryStoredKey();

  window.fetch = async function (resource, init) {
    const url = new URL(typeof resource === 'string' ? resource : resource.url, location.href);

    if (url.pathname.endsWith('/embed') && init?.body && !VaultGate.unlocked) {
      try {
        const body = JSON.parse(init.body);
        if (body.text === 'ping' && body.password) {
          const res = await realFetch(resource, init);
          if (res.ok) {
            try {
              await VaultGate.unlockWithPassword(body.password);
            } catch {
              console.warn('vaultnotes gate: chat password does not decrypt the notes index (CHAT_PASSWORD ≠ site password).');
            }
          }
          return res;
        }
      } catch {}
    }

    if (url.origin === location.origin && ENCRYPTED.has(url.pathname)) {
      if (!VaultGate.unlocked) return new Response('locked', { status: 403 });
      try {
        const buf = await VaultGate.fetchDecrypted(url.pathname + '.enc');
        return new Response(buf, { status: 200 });
      } catch (e) {
        return new Response(String(e), { status: 500 });
      }
    }
    return realFetch(resource, init);
  };
})();
