// Keeps the whole app on the device. The build replaces VERSION, so a new timetable makes a new
// cache; the old one keeps serving until every file of the new one has arrived.
const VERSION = "dev";
const FILES = ["./", "app.js", "style.css", "bus.wasm", "icon.svg", "manifest.webmanifest"];

self.addEventListener("install", (e) => e.waitUntil(
  caches.open("bus-" + VERSION).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: "reload" }))))));
self.addEventListener("activate", (e) => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k.startsWith("bus-") && k !== "bus-" + VERSION) await caches.delete(k);
  await self.clients.claim();
})()));
self.addEventListener("message", (e) => { if (e.data === "update") self.skipWaiting(); });
self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET" || new URL(e.request.url).origin !== location.origin) return;
  const page = e.request.mode === "navigate";
  e.respondWith(caches.open("bus-" + VERSION).then((c) => c.match(page ? "./" : e.request, { ignoreSearch: true })).then((r) => r ?? fetch(e.request)));
});
