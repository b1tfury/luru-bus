// Serves dist/ for a look in the browser: `node tools/serve.mjs [PORT] [--offline]`.
// The service worker is left out unless --offline is given, because it would keep showing the
// page from before your last change.
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".svg": "image/svg+xml", ".webmanifest": "application/manifest+json", ".png": "image/png", ".woff2": "font/woff2" };
const root = path.resolve("dist");

/** `base` is the folder of the site the app sits in: "/" on its own domain, "/luru-bus/" on github.io. */
export function serve({ port = 0, base = "/", offline = false } = {}) {
  const server = http.createServer((req, res) => {
    const name = decodeURIComponent(new URL(req.url, "http://x").pathname);
    const file = path.join(root, name.slice(base.length) || "index.html");
    if (!name.startsWith(base) || !file.startsWith(root) || !fs.existsSync(file)) return res.writeHead(404).end();
    if (!offline && name.endsWith("/sw.js")) return res.writeHead(200, { "content-type": "text/javascript" }).end("self.skipWaiting(); self.registration.unregister();");
    res.writeHead(200, { "content-type": TYPES[path.extname(file)] ?? "application/octet-stream", "cache-control": "no-store" });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((ok) => server.listen(port, () => ok({ url: `http://localhost:${server.address().port}${base}`, close: () => { server.closeAllConnections(); server.close(); } })));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { url } = await serve({ port: +(process.argv.slice(2).find((a) => /^\d+$/.test(a)) ?? 8000), offline: process.argv.includes("--offline") });
  console.log(`Open ${url}`);
}
