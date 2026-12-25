// Opens the built site in Chromium at phone, tablet and desktop sizes, asks it for a journey, and
// checks what must hold whatever the design looks like. Screenshots go to out/shots/.
// usage: node test/ui.mjs   (after `npm run build`)
import fs from "node:fs";
import zlib from "node:zlib";
import { createRequire } from "node:module";
import { regressions } from "./regressions.mjs";
import { keyboardChecks, keypadChecks } from "./keyboard.mjs";
import { nearbyChecks } from "./nearby.mjs";
import { locationChecks } from "./location.mjs";
import { serve } from "../tools/serve.mjs";

const { chromium } = createRequire(import.meta.url)("playwright");
const LIMIT = 256_360; // bytes to download, gzipped (zlib builds vary)
const SIZES = {
  "phone-small": [320, 568, 1], phone: [390, 844, 1], "phone-large": [430, 932, 1], "phone-side": [844, 390, 1],
  "tablet": [820, 1180, 1], "tablet-side": [1180, 820, 1], laptop: [1440, 900, 0], desktop: [1920, 1080, 0],
};
const ASK = "#from=906CET&to=9AEB54&day=mon&at=15%3A00"; // Domlur to Kempegowda Bus Station
const problems = [];
const expect = (ok, what) => { if (!ok) problems.push(what); };

const total = fs.readdirSync("dist").reduce((n, f) => n + zlib.gzipSync(fs.readFileSync("dist/" + f), { level: 9 }).length, 0);
console.log(`download: ${total.toLocaleString("en")} of ${LIMIT.toLocaleString("en")} bytes`);
expect(total <= LIMIT, `the download is ${total} bytes, over the limit of ${LIMIT}`);

fs.rmSync("out/shots", { recursive: true, force: true });
fs.mkdirSync("out/shots", { recursive: true });
const browser = await chromium.launch();
const ready = (p) => p.waitForFunction(() => !document.getElementById("loading"), null, { timeout: 60_000 });

async function look(name, [width, height, touch], colorScheme, url) {
  const ctx = await browser.newContext({ viewport: { width, height }, hasTouch: !!touch, isMobile: !!touch, colorScheme, deviceScaleFactor: 2 });
  const page = await ctx.newPage(), at = `${name} (${width}x${height}, ${colorScheme})`;
  page.on("pageerror", (e) => problems.push(`${at}: ${e}`));
  await page.goto(url);
  await ready(page);
  await page.waitForTimeout(300);
  await page.screenshot({ path: `out/shots/${name}-${colorScheme}-home.png` });
  await page.goto(url + ASK);
  await page.waitForTimeout(2000);
  await page.screenshot({ path: `out/shots/${name}-${colorScheme}-journey.png` });
  const text = await page.innerText("body");
  expect(/15:0\d/.test(text) && text.includes("KBS-1K"), `${at}: the Domlur to Kempegowda buses are not on the page`);
  const seen = await page.evaluate(() => ({
    wide: document.documentElement.scrollWidth - innerWidth,
    small: [...document.querySelectorAll("button, input, select, a[role=button]")].map((e) => [e.id || e.className || e.textContent, e.getBoundingClientRect()])
      .filter(([, r]) => r.width && r.height && Math.min(r.width, r.height) < 24).map(([n]) => n),
  }));
  expect(seen.wide <= 0, `${at}: the page scrolls sideways by ${seen.wide} px`);
  expect(!seen.small.length, `${at}: controls under 24 px: ${seen.small}`);
  await ctx.close();
}

/** Opens the app once, cuts the network, and asks again. */
async function offline(base) {
  const site = await serve({ base, offline: true });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } }), page = await ctx.newPage();
  const outside = [];
  ctx.on("request", (r) => { if (!r.url().startsWith(site.url) && !/^(blob|data):/.test(r.url())) outside.push(r.url()); });
  await page.goto(site.url);
  await ready(page);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.waitForTimeout(1500);
  await ctx.setOffline(true);
  site.close();
  await page.goto(site.url + ASK);
  await page.reload();
  const ok = await page.waitForFunction(() => document.body.innerText.includes("KBS-1K"), null, { timeout: 15_000 }).then(() => true, () => false);
  expect(ok, `offline at ${base}: no answer without a network`);
  // Close the only tab. The next visit has to start from the worker's cache,
  // with no in-memory engine, and handle a new question from scratch.
  await page.close();
  const cold = await ctx.newPage();
  cold.on("pageerror", (e) => problems.push(`offline at ${base}: ${e}`));
  await cold.emulateMedia({ reducedMotion: "reduce", colorScheme: base === "/" ? "light" : "dark" });
  await cold.goto(site.url + "#day=mon&at=15:00");
  await ready(cold);
  await cold.fill("#from", "906CET");
  expect(!await cold.isVisible("#keys"), `offline at ${base}: keypad on a non-touch device`);
  await cold.press("#from", "Enter");
  expect((await cold.innerText("#out")).includes("906CET"), `offline at ${base}: missing stop board`);
  await cold.fill("#to", "9AEB54");
  await cold.click("#hit0");
  const first = cold.locator(".bus").first();
  expect((await first.innerText()).includes("KBS-1K"), `offline at ${base}: wrong first bus`);
  await first.click();
  const stops = await cold.locator(".stops li").allTextContents();
  expect(stops[0]?.includes("Domlur") && stops.at(-1)?.includes("Kempegowda"), `offline at ${base}: missing route ends`);
  await cold.waitForFunction(() => document.getElementById("map").width > 300);
  await cold.waitForTimeout(300);
  await cold.screenshot({ path: `out/shots/offline-${base === "/" ? "root" : "subpath"}.png` });
  await cold.click("#grip");
  expect(await cold.isVisible("#play"), `offline at ${base}: missing map controls`);
  await cold.click("#grip");
  await cold.click(".back");
  await cold.click("#swap");
  expect(await cold.inputValue("#to") === "Domlur", `offline at ${base}: swap failed`);
  expect(!outside.length, `at ${base}: the page asked other sites for ${outside}`);
  await ctx.close();
}

const site = await serve();
const jobs = Object.entries(SIZES).flatMap(([n, s]) => ["light", "dark"].map((c) => () => look(n, s, c, site.url)));
await Promise.all(Array.from({ length: 4 }, async () => { while (jobs.length) await jobs.shift()(); }));
await regressions(browser, site.url);
await locationChecks(browser, site.url);
await nearbyChecks(browser);
await keyboardChecks(browser, site.url);
await keypadChecks(browser);
site.close();
await Promise.all(["/", "/luru-bus/"].map(offline));
await browser.close();
console.log(problems.length ? problems.map((p) => "FAILED " + p).join("\n") : "All sizes, both colour schemes and offline use are fine. Screenshots: out/shots/");
process.exit(problems.length ? 1 : 0);
