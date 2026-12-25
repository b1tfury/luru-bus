// Exercise the built page with a fixed Monday afternoon in Bengaluru.
import assert from "node:assert/strict";
import fs from "node:fs";
import { open } from "../web/engine.js";

const monday = minute => new Date(Date.UTC(2026, 11, 7, 9, 30 + minute));
const trip = "#from=906CET&to=9AEB54&day=mon&at=15:00";
// Use the active feed for expected times, since publishing tests a freshly built module.
async function walkingExample() {
  const engine = await open(fs.readFileSync("dist/bus.wasm"));
  const t = engine.t, place = id => t.place[t.stopById(id)];
  const at = 15 * 3600;
  const hm = s => new Date(s * 1000).toISOString().slice(11, 16);
  const minutes = s => Math.max(1, Math.round(s / 60)) + " min";
  // Town Hall to Dairy Circle, or Majestic to KR Market on a changed timetable.
  for (const [a,b] of [["91QBCV","8G2BQT"], ["9AEB54","8YZB8P"]]) {
    const direct = engine.plan(place(a), place(b), 0, at).filter(j => j.legs.length === 1);
    const index = direct.slice(0,20).findIndex(j => j.walkIn >= 120 && j.leave - at >= 60 && j.leave - at < 5400);
    if (index < 0) continue;
    const j = direct[index], [leg] = j.legs;
    return {
      hash: `#from=${a}&to=${b}`, leave: hm(leg.dep - j.walkIn), arrival: hm(j.arrive),
      duration: minutes(j.arrive - leg.dep + j.walkIn), wait: minutes(leg.dep - j.walkIn - at),
      walk: minutes(j.walkIn), board: hm(leg.dep)
    };
  }
  assert.fail("Expected a direct journey with an initial walk");
}

export async function regressions(browser, url) {
  const walk = await walkingExample();
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 }, reducedMotion: "reduce",
    permissions: ["geolocation"], geolocation: { latitude: 12.9163, longitude: 77.57375 }
  });
  const page = await ctx.newPage(), errors = [];
  page.on("pageerror", e => errors.push(e));
  page.setDefaultTimeout(10000);
  const first = page.locator(".bus").first();
  const painted = () => page.evaluate(() => new Promise(ok => requestAnimationFrame(() => requestAnimationFrame(ok))));
  const goto = async hash => {
    await page.goto(url + hash);
    await page.waitForFunction(() => !document.getElementById("loading"));
    await first.waitFor();
  };
  const key = (selector, key = "Enter") => page.press(selector, key);
  const shot = name => page.screenshot({ path: "out/shots/" + name + ".png" });
  const resume = () => page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  const ax = await ctx.newCDPSession(page);
  async function accessible(label, description) {
    const { nodes } = await ax.send("Accessibility.getFullAXTree");
    const button = nodes.find(n => n.role?.value === "button" && n.name?.value === label);
    assert.ok(button, label);
    assert.match(button.description?.value ?? "", description, label);
  }

  try {
    await page.clock.setFixedTime(monday(0));
    await goto(walk.hash);
    const card = page.locator(".bus").filter({ hasText: "Board " + walk.board }).first();
    await shot("walk");
    assert.deepEqual(await card.locator("time").allTextContents(), [walk.leave, walk.arrival]);
    const text = (await card.innerText()).replaceAll("\u00a0", " ");
    for (const part of [walk.duration, "in " + walk.wait, "Walk " + walk.walk, "Board " + walk.board]) {
      assert.ok(text.includes(part), `Missing ${part} in ${text}`);
    }
    await card.press("Enter");
    await page.waitForFunction(() => document.querySelector("#map").width > 300);
    await painted();
    await shot("walk-detail");
    assert.ok((await page.innerText("#out")).includes(walk.leave + " · Walk " + walk.walk));
    assert.equal(await page.locator(".stops time").first().innerText(), walk.board);
    await key(".back");
    assert.ok(await card.evaluate(b => b === document.activeElement));

    await goto(trip);
    const original = page.url();
    const second = page.locator(".bus").nth(1);
    await second.press("Enter");
    const selected = await page.innerText(".leg");
    await key("#grip");
    await page.waitForFunction(() => document.querySelector("#clock").textContent.includes("15:00"));
    await accessible("Play timetable simulation", /Mon 15:00/);
    for (const exit of ["#play", "#grip"]) {
      await key("#play");
      await page.waitForFunction(() => !document.querySelector("#clock").textContent.includes("15:00"));
      await key(exit);
      assert.equal(await page.getAttribute("#play", "aria-pressed"), "false");
      if (exit === "#play") await key("#grip");
      assert.equal(page.url(), original);
      assert.equal(await page.innerText(".leg"), selected);
      assert.match(await page.innerText("#when"), /Mon · 15:00/);
      if (exit === "#play") await key("#grip");
    }
    await key(".back");

    // Check the actual computed keyboard focus ring in each colour scheme.
    await accessible("Change departure time", /Mon · 15:00/);
    for (const colorScheme of ["light", "dark"]) {
      await page.emulateMedia({ colorScheme });
      for (const selector of ["#swap", "#set"]) {
        if (selector === "#set") await key("#when");
        await page.focus(selector);
        const contrast = await page.$eval(selector, b => {
          const luminance = css => css.match(/\d+/g).slice(0, 3).reduce((sum, value, i) => {
            const x = value / 255;
            return sum + [0.2126, 0.7152, 0.0722][i] * (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);
          }, 0);
          const s = getComputedStyle(b);
          if (!b.matches(":focus-visible") || !parseFloat(s.outlineWidth)) return 0;
          const a = luminance(s.outlineColor), c = luminance(s.backgroundColor);
          return (Math.max(a, c) + .05) / (Math.min(a, c) + .05);
        });
        assert.ok(contrast >= 3, `${selector} focus in ${colorScheme}: ${contrast}`);
        if (selector === "#set") await key(selector, "Escape");
      }
    }

    // At this viewport the KBS-1K map shows only route pins (~6 metres per pixel).
    // The first tap is at hidden stop 90NBNP, the second at Richmond Circle.
    await page.setViewportSize({ width: 1700, height: 900 });
    await page.waitForFunction(() => document.querySelector("#map").width === 1220);
    await painted();
    const map = page.locator("#map");
    await map.click({ position: { x: 483, y: 588 } });
    assert.equal(await page.locator(".bus .plate").first().innerText(), "KBS-1K");
    await map.click({ position: { x: 599, y: 516 } });
    assert.match(await page.innerText("h2"), /Richmond Circle/i);
    await page.setViewportSize({ width: 320, height: 568 });
    await goto("#from=906CET&to=9AEB54&day=mon&at=15:01");
    await shot("near");
    await key(".locate");
    await page.waitForFunction(() => document.querySelector("#from").value.includes("Banashankari"));
    assert.match(await page.inputValue("#to"), /Kempegowda/);
    assert.match(page.url(), /from=846B6K&to=9AEB54/);

    await goto("#from=906CET");
    await first.press("Enter");
    await page.clock.setFixedTime(monday(5));
    await resume();
    assert.ok(await page.isVisible(".leg"), "resume should retain the selected bus");
    await key(".back");
    assert.match(await page.innerText("#when"), /15:05/);
    assert.ok(await first.locator("time").first().innerText() >= "15:05");

    // An unrelated button (e.g. a pending service worker update) must not freeze the board.
    await page.evaluate(() => document.querySelector("#out").prepend(Object.assign(document.createElement("button"), { className: "back" })));
    await page.clock.setFixedTime(monday(10));
    await resume();
    assert.match(await page.innerText("#when"), /15:10/);
    await page.fill("#to", "Majest");
    await page.clock.setFixedTime(monday(12));
    await resume();
    assert.equal(await page.inputValue("#to"), "Majest");
    await key("#to", "Escape");
    await page.waitForFunction(() => document.querySelector("#when").textContent.includes("15:12"));
    assert.deepEqual(errors, []);
    console.log("Walking, playback, keyboard, accessibility, map targets, location and refresh passed.");
  } finally {
    await ctx.close();
  }
}
