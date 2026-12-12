/* Cache do app: telas abrem mesmo com sinal fraco; os dados (/api) sempre vêm do servidor. */
const V = 'rp-__VERSAO__';
const BASE = ['/', '/tutorial.html', '/pwa.js', '/manifest.webmanifest', '/icons/icon-192.png', '/icons/icon-512.png'];
const CDN = /^https:\/\/(unpkg\.com|cdnjs\.cloudflare\.com|fonts\.(googleapis|gstatic)\.com)\//;

self.addEventListener('install', e => { e.waitUntil(caches.open(V).then(c => c.addAll(BASE)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== V).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== 'GET' || url.pathname.startsWith('/api')) return;
  if (url.origin === location.origin) {
    // página e arquivos do app: rede primeiro (pega a versão nova), cache se estiver sem sinal
    e.respondWith(fetch(req).then(r => { if (r.ok) { const c = r.clone(); caches.open(V).then(x => x.put(req, c)); } return r; })
      .catch(() => caches.match(req).then(r => r || caches.match('/'))));
    return;
  }
  if (CDN.test(req.url)) {   // bibliotecas (mapa, planilhas, fontes): cache primeiro
    e.respondWith(caches.match(req).then(r => r || fetch(req).then(n => { const c = n.clone(); caches.open(V).then(x => x.put(req, c)); return n; })));
  }
  // mapas (OpenStreetMap) e demais: direto da rede
});
