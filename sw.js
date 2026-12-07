const prefix = 'dstech-amm:' + self.registration.scope + ':'
const cacheName = prefix + 'd941f6fea6040b69-journal-view'
const assets = ["assets/index-yzCEUbSt.css","assets/index.vite-BV0Obppc-journal-view.js","cassette-192.png","cassette-512.png","cassette.svg","index.html","manifest.webmanifest"].map(path => new URL(path, self.registration.scope).href)
const index = new URL('index.html', self.registration.scope).href

self.addEventListener('install', event => {
  event.waitUntil(caches.open(cacheName).then(cache => cache.addAll(
    assets.map(url => new Request(url, { cache: 'reload' })),
  )))
})
self.addEventListener('message', event => {
  if (event.data === 'activate') event.waitUntil(self.skipWaiting())
})
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith(prefix) && key !== cacheName) await caches.delete(key)
    }
    await self.clients.claim()
  })())
})
self.addEventListener('fetch', event => {
  const { request } = event
  if (request.method !== 'GET' || !request.url.startsWith(self.registration.scope)) return
  const isAppShell = request.mode === 'navigate'
    && (new URL(request.url).pathname === new URL(self.registration.scope).pathname || request.url.split('?')[0] === index)
  if (!isAppShell && !assets.includes(request.url)) return
  event.respondWith((async () => {
    const cache = await caches.open(cacheName)
    return await cache.match(isAppShell ? index : request) ?? fetch(request)
  })())
})
