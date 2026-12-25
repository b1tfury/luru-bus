// Writes the timetable as the WebAssembly module unpacks it. usage: dump.mjs bus.wasm OUT.bin
import fs from "node:fs";
import { open } from "../web/engine.js";
const { t } = await open(fs.readFileSync(process.argv[2]));
fs.writeFileSync(process.argv[3], new Uint8Array(t.nameAt.buffer));
