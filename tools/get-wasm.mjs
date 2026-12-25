// Fetches the published engine and timetable to out/bus.wasm, so that work on the page needs no
// Blood compiler. SITE overrides where it comes from.
import fs from "node:fs";
const site = process.env.SITE ?? "https://b1tfury.github.io/luru-bus/";
const r = await fetch(new URL("bus.wasm", site));
if (!r.ok) throw new Error(`${r.url} answered ${r.status}`);
const bytes = Buffer.from(await r.arrayBuffer());
if (bytes.readUInt32BE(0) !== 0x0061736d) throw new Error(`${r.url} is not a WebAssembly module`);
fs.mkdirSync("out", { recursive: true });
fs.writeFileSync("out/bus.wasm", bytes);
console.log(`out/bus.wasm: ${bytes.length.toLocaleString("en")} bytes from ${r.url}`);
