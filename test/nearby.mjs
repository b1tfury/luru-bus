// Check the built app against its own timetable, including opposite boarding points.
import assert from "node:assert/strict";
import fs from "node:fs";
import { open } from "../web/engine.js";
import { serve } from "../tools/serve.mjs";

const fix = { latitude: 12.9591, longitude: 77.6373, accuracy: 15 };

async function checkLink(link, t, stop) {
  const url = new URL(await link.getAttribute("href"));
  assert.equal(url.origin + url.pathname, "https://www.google.com/maps/dir/");
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    api: "1", travelmode: "walking", destination: [t.stLat[stop] / 1e5, t.stLon[stop] / 1e5].join()
  });
  assert.equal(await link.getAttribute("rel"), "noreferrer");
  assert.ok((await link.boundingBox()).height >= 44);
}

// Capture label and vehicle footprints in CSS pixels on the two canvas layers.
function observeMap() {
  const proto = CanvasRenderingContext2D.prototype;
  for (const method of ["fillRect", "fillText", "clearRect"]) {
    const draw = proto[method];
    proto[method] = function(...args) {
      if (this.canvas.id === "map") {
        if (method === "fillRect") window.names = [];
        if (method === "fillText") {
          const [text, x, y] = args, half = this.measureText(text).width / 2;
          window.names.push([x - half, y - 8, x + half, y + 8, text]);
        }
      } else if (this.canvas.id === "fleet") {
        if (method === "clearRect") window.vehicles = [];
        if (method === "fillRect") {
          const [x, y, w, h] = args;
          window.vehicles.push([x, y, x + w, y + h]);
        }
      }
      return draw.apply(this, args);
    };
  }
}

async function checkLabels(p) {
  await p.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  const { width, height, names, obstacles } = await p.evaluate(() => {
    const { width, height, left } = document.querySelector("#map").getBoundingClientRect();
    const buttons = Array.from(document.querySelectorAll("#tools button"), b => {
      const r = b.getBoundingClientRect();
      return [r.left - left, r.top, r.right - left, r.bottom];
    });
    return { width, height, names: window.names, obstacles: [...buttons, ...window.vehicles] };
  });
  assert.ok(names.length, "missing map labels");
  for (const box of names) {
    const [l, t, r, b, name] = box;
    assert.ok(l >= 0 && t >= 0 && r <= width && b <= height, "clipped " + name);
    assert.ok(!obstacles.some(([x,y,u,v]) => l < u && r > x && t < v && b > y), "covered " + name);
    obstacles.push(box);
  }
  return names.map(box => box[4]);
}

export async function nearbyChecks(browser) {
  const engine = await open(fs.readFileSync("dist/bus.wasm")), { t } = engine;
  const metres = s => Math.hypot((t.stLat[s] / 1e5 - fix.latitude) * 110600,
    (t.stLon[s] / 1e5 - fix.longitude) * 110600 * .9744);
  const nearest = Array.from(t.stLat.keys()).reduce((a,b) => metres(a) < metres(b) ? a : b);
  const rows = engine.board(t.place[nearest], 0, 15 * 3600);
  const other = rows.findIndex(row => t.sqStop[row.on] !== nearest);
  assert.ok(other >= 0, "expected another boarding point at Domlur");
  const site = await serve({ base: "/luru-bus/", offline: true });
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 }, reducedMotion: "reduce",
    geolocation: fix, permissions: ["geolocation"], hasTouch: true, isMobile: true
  });
  const p = await ctx.newPage(), errors = [];
  ctx.on("request", r => { if (/^https?:/.test(r.url()) && !r.url().startsWith(site.url)) errors.push(r.url()); });
  p.on("pageerror", e => errors.push(e));
  p.setDefaultTimeout(10000);
  await p.clock.setFixedTime(new Date("2026-12-07T09:30:00Z"));
  await p.addInitScript(observeMap);
  try {
    await p.goto(site.url);
    await p.waitForSelector(".here");
    await p.evaluate(() => navigator.serviceWorker.ready);
    await ctx.setOffline(true);
    await p.reload();
    const near = p.locator(".here + small");
    const distance = metres(nearest);
    assert.ok((await near.innerText()).includes(t.stopName(nearest)));
    assert.ok((await near.innerText()).includes(Math.round(distance) + " m direct · ~" +
      Math.round(distance * 1.3 / 1.2 / 60) + " min walk"));
    await checkLink(near.locator("a"), t, nearest);
    await p.screenshot({ path: "out/shots/walk.png" });
    await p.tap(".here");
    await p.waitForSelector(".bus");
    await checkLink(p.locator("#out > small a"), t, nearest);
    await p.locator(".bus").nth(other).tap();
    await p.waitForSelector(".stops a");
    await checkLink(p.locator(".stops a"), t, t.sqStop[rows[other].on]);
    await p.waitForFunction(() => document.querySelector("#map").width > 300 && window.names?.some(box => box[4] === "Domlur"));
    await p.screenshot({ path: "out/shots/boarding.png" });

    await ctx.setGeolocation({ latitude: 12.9607, longitude: 77.64, accuracy: 1179 });
    await p.setViewportSize({ width: 1500, height: 750 });
    await p.emulateMedia({ colorScheme: "dark" });
    await p.goto(site.url);
    await p.reload();
    await p.waitForSelector(".here");
    assert.equal(await p.locator(".here + small").count(), 0, "no precise estimate for a coarse fix");
    await checkLabels(p);
    for (let i = 0; i < 4; i++) {
      await p.click("#in");
      await checkLabels(p);
    }
    await p.screenshot({ path: "out/shots/domlur.png" });
    await p.goto(site.url + "#from=906CET&to=9AEB54&day=mon&at=15:00");
    await p.waitForSelector(".bus");
    const names = await checkLabels(p);
    for (const id of ["906CET", "9AEB54"]) assert.ok(names.includes(t.stopName(t.stopById(id))));
    assert.deepEqual(errors, []);
    console.log("Offline walk estimates, boarding coordinates, zoom and map labels passed.");
  } finally {
    site.close();
    await ctx.close();
  }
}
