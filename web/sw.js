const VERSION = "dev";
const cache = "bus-" + VERSION;
const files = ["./", "app.js", "style.css", "bus.wasm", "icon.svg", "manifest.webmanifest"];

self.oninstall = e => e.waitUntil(caches.open(cache).then(c =>
  c.addAll(files.map(f => new Request(f, { cache: "reload" })))));
self.onactivate = e => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k.startsWith("bus-") && k !== cache) await caches.delete(k);
  await self.clients.claim();
})());
self.onmessage = e => { if (e.data === "update") self.skipWaiting(); };
self.onfetch = e => {
  const r = e.request;
  if (r.method === "GET" && new URL(r.url).origin === location.origin)
    e.respondWith(caches.open(cache).then(c => c.match(r.mode === "navigate" ? "./" : r, { ignoreSearch: true })).then(hit => hit ?? fetch(r)));
};
