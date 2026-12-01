// The showcase's service worker (written into the built site as sw.js by tools/build-showcase.mjs, which fills in
// __BUILD__ and __MEDIA__): what a visitor has seen is kept on their device, so a second visit does not ask the
// host for it again (GitHub Pages lets browsers keep files only 10 minutes).
//   the page and its data (.html, .json)   from the host when it answers, else the copy kept
//   the scripts and styles (assets/)       kept for good (their names change with every build)
//   pictures and fonts                     kept, up to CAP in all: the longest unused go first
//   films                                  kept whole and served in parts, as video players ask for them; not on
//                                          Safari (iPhones), whose players are left to the host
// A new build replaces the kept scripts at once; the pictures and films are kept across builds unless they changed.
// ?nosw in the page's address takes the worker away (main.tsx).
const BUILD = "mx4gqvrs";
const MEDIA_VER = "a5fafc199c";
const SCOPE = new URL(self.registration.scope).pathname;
const CODE = 'pv:' + SCOPE + ':code:' + BUILD;
const MEDIA = 'pv:' + SCOPE + ':media:' + MEDIA_VER;
const INDEX = SCOPE + '__kept.json';
const PHONE = /Mobi|Android|iPhone|iPad/i.test(self.navigator.userAgent);
const CAP = (PHONE ? 120 : 300) * 1048576;
const SAFARI = /Safari/i.test(self.navigator.userAgent) && !/Chrome|Chromium|Edg|Android/i.test(self.navigator.userAgent);

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith('pv:' + SCOPE + ':') && k !== CODE && k !== MEDIA) await caches.delete(k);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || url.search.includes('nosw')) return;
  const p = url.pathname;
  if (/\.mp4$/.test(p)) { if (!SAFARI) e.respondWith(film(req)); return; }
  if (/\/assets\//.test(p)) { e.respondWith(kept(req, CODE, false)); return; }
  if (/\.(jpe?g|webp|png|woff2?)$/.test(p)) { e.respondWith(kept(req, MEDIA, true)); return; }
  if (p.startsWith(SCOPE)) e.respondWith(fresh(req));
});

// the page and its data: the host's copy when it answers, else the one kept
async function fresh(req) {
  const c = await caches.open(CODE);
  try {
    const r = await fetch(req);
    if (r.ok) c.put(req, r.clone());
    return r;
  } catch (err) {
    const k = await c.match(req, { ignoreSearch: true });
    if (k) return k;
    throw err;
  }
}

// kept files: from the device when there, else from the host (and kept)
async function kept(req, name, counted) {
  const c = await caches.open(name);
  const key = req.url.split('#')[0];
  const k = await c.match(key);
  if (k) { if (counted) touch(key, 0); return k; }
  const r = await fetch(req);
  if (r.ok && r.status === 200) {
    const copy = r.clone();
    (async () => {
      const b = await copy.blob();
      await c.put(key, new Response(b, { headers: copy.headers }));
      if (counted) await touch(key, b.size);
    })().catch(() => {});
  }
  return r;
}

// films: fetched whole once (a fetch for the same film already under way is shared), then served in the parts the
// player asks for
const whole = new Map();
function filmFile(url) {
  let p = whole.get(url);
  if (!p) {
    p = (async () => {
      const c = await caches.open(MEDIA);
      const k = await c.match(url);
      if (k) { touch(url, 0); return k.blob(); }
      const r = await fetch(url);
      if (!r.ok) throw new Error(String(r.status));
      const b = await r.blob();
      await c.put(url, new Response(b, { headers: { 'Content-Type': 'video/mp4' } }));
      await touch(url, b.size);
      return b;
    })();
    whole.set(url, p);
    p.finally(() => whole.delete(url)).catch(() => {});
  }
  return p;
}
async function film(req) {
  const url = req.url.split('#')[0];
  let b;
  try { b = await filmFile(url); } catch { return fetch(req); }
  const range = /bytes=(\d*)-(\d*)/.exec(req.headers.get('range') || '');
  if (!range) return new Response(b, { status: 200, headers: { 'Content-Type': 'video/mp4', 'Content-Length': String(b.size), 'Accept-Ranges': 'bytes' } });
  let start = range[1] === '' ? Math.max(0, b.size - +range[2]) : +range[1];
  let end = range[1] !== '' && range[2] !== '' ? Math.min(+range[2], b.size - 1) : b.size - 1;
  if (start >= b.size) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${b.size}` } });
  const part = b.slice(start, end + 1);
  return new Response(part, {
    status: 206,
    headers: { 'Content-Type': 'video/mp4', 'Content-Length': String(part.size), 'Content-Range': `bytes ${start}-${end}/${b.size}`, 'Accept-Ranges': 'bytes' }
  });
}

// what is kept, its size and when it was last used; past CAP the longest unused go
let index = null;
let saving = Promise.resolve();
async function load() {
  if (index) return index;
  try { const r = await (await caches.open(MEDIA)).match(INDEX); index = r ? await r.json() : {}; } catch { index = {}; }
  return index;
}
function touch(url, size) {
  saving = saving.then(async () => {
    const ix = await load();
    ix[url] = { s: size || ix[url]?.s || 0, t: Date.now() };
    let total = 0;
    for (const u in ix) total += ix[u].s;
    const c = await caches.open(MEDIA);
    if (total > CAP) {
      for (const u of Object.keys(ix).sort((a, b) => ix[a].t - ix[b].t)) {
        if (total <= CAP * 0.85 || u === url) continue;
        await c.delete(u); total -= ix[u].s; delete ix[u];
      }
    }
    await c.put(INDEX, new Response(JSON.stringify(ix), { headers: { 'Content-Type': 'application/json' } }));
  }).catch(() => {});
  return saving;
}
