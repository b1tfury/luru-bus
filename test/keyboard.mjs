import assert from "node:assert/strict";
import { serve } from "../tools/serve.mjs";

// Model keyboards which shrink the visible area only (including a panned viewport)
// and those which resize the layout. Test the actual hit boxes above the keyboard.
export async function keyboardChecks(browser, url) {
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
    geolocation: { latitude: 12.9607, longitude: 77.64, accuracy: 16 },
    permissions: ["geolocation"], reducedMotion: "reduce"
  });
  const p = await ctx.newPage();
  p.setDefaultTimeout(8000);
  const visible = (top, height) => p.evaluate(([top, height]) => {
    for (const [key, value] of Object.entries({ offsetTop: top, height })) {
      if (height) Object.defineProperty(visualViewport, key, { value, configurable: true });
      else delete visualViewport[key];
    }
    visualViewport.dispatchEvent(new Event("resize"));
    visualViewport.dispatchEvent(new Event("scroll"));
  }, [top, height]);
  const check = async (field, count, file) => {
    await p.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    const [top, bottom, shown] = await p.evaluate(() => {
      const { offsetTop: top, height } = visualViewport, bottom = top + height;
      const shown = [...document.querySelectorAll("#hits li")].filter(e => {
        const r = e.getBoundingClientRect();
        return r.top >= top && r.bottom <= bottom && r.height >= 44;
      });
      return [top, bottom, shown.length];
    });
    assert.ok(shown >= count, file + " shows " + shown + " complete suggestions");
    const rect = await p.locator("#hits").boundingBox();
    assert.ok(rect.y + rect.height <= bottom + 1);
    assert.ok((await p.locator(field).boundingBox()).y >= top);
    assert.equal(await p.getAttribute(field, "aria-expanded"), "true");
    await p.screenshot({ path: "out/shots/keys-" + file + ".png",
      clip: { x: 0, y: top, width: p.viewportSize().width, height: bottom - top } });
  };
  try {
    await p.goto(url);
    await p.waitForSelector(".here");
    await p.tap("#from");
    await visible(0, 430);
    assert.equal(await p.isVisible("#keys"), false);
    assert.equal(await p.getAttribute("#from", "inputmode"), "search");
    await p.keyboard.type("Doml");
    await check("#from", 4, "overlay");
    await visible(72, 300);
    await check("#from", 2, "offset");
    await p.tap("#to");
    await p.keyboard.type("Maje");
    await check("#to", 2, "destination");
    await p.keyboard.press("Escape");
    assert.equal(await p.getAttribute("#to", "aria-expanded"), "false");
    await visible();
    await p.setViewportSize({ width: 320, height: 236 });
    await p.emulateMedia({ colorScheme: "dark" });
    await p.fill("#from", "Doml");
    await check("#from", 2, "small");
    await p.press("#from", "ArrowUp");
    const id = await p.getAttribute("#from", "aria-activedescendant");
    const last = await p.locator("#" + id).boundingBox();
    assert.ok(last.y >= (await p.locator("#hits").boundingBox()).y && last.y + last.height <= 237);
    await p.press("#from", "ArrowDown");
    await p.setViewportSize({ width: 780, height: 166 });
    await check("#from", 1, "landscape");
    await p.tap("#hit0");
    await p.waitForSelector(".bus");
    assert.equal(await p.inputValue("#from"), "Domlur");
    await p.setViewportSize({ width: 390, height: 844 });
    await p.fill("#to", "Majestic");
    await p.tap("#hit0");
    await p.waitForSelector(".bus");
    assert.match(await p.inputValue("#to"), /Kempegowda/);
    assert.ok(await p.isVisible("#when"));
    console.log("Both stop fields, keyboard overlay, pan, resize and selection passed.");
  } finally { await ctx.close(); }
}

// Reopen in a fresh tab without a network. Touch the actual keys, including the
// handoff to native input. Chrome emulation can check focus, not the OS keyboard.
export async function keypadChecks(browser) {
  const site = await serve({ base: "/luru-bus/", offline: true });
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, reducedMotion: "reduce"
  });
  try {
    const first = await ctx.newPage();
    await first.goto(site.url);
    await first.waitForSelector(".shortcut");
    await first.evaluate(() => navigator.serviceWorker.ready);
    await first.close();
    await ctx.setOffline(true);
    const p = await ctx.newPage(), errors = [];
    p.on("pageerror", e => errors.push(e.message));
    p.setDefaultTimeout(8000);
    const tap = name => p.locator("#keys").getByRole("button", { name, exact: true }).tap();
    const type = async text => { for (const key of text) await tap(key); };
    await p.goto(site.url + "#day=mon&at=15:00");
    await p.waitForSelector(".shortcut");
    await p.tap("#from");
    assert.equal(await p.getAttribute("#from", "inputmode"), "none");
    await p.tap(".shortcut");
    assert.ok(await p.inputValue("#from"), "Shortcut must work on first tap");
    await p.tap("#from");
    await type("DOMLX");
    await tap("Backspace");
    await tap("Space");
    assert.equal(await p.inputValue("#from"), "DOML ");
    await tap("Backspace");
    await p.screenshot({ path: "out/shots/keypad-light.png" });
    await tap("Next");
    assert.equal(await p.inputValue("#from"), "Domlur");
    assert.equal(await p.evaluate(() => document.activeElement.id), "to");
    await p.tap(".bus");
    await p.tap(".back");
    await p.setViewportSize({ width: 320, height: 568 });
    await p.emulateMedia({ colorScheme: "dark" });
    await p.tap("#to");
    await type("9AEB54");
    await p.screenshot({ path: "out/shots/keypad-dark.png" });
    const pad = await p.locator("#keys").boundingBox();
    const hit = await p.locator("#hit0").boundingBox();
    assert.ok(pad.y + pad.height <= 568 && hit.y + hit.height <= pad.y);
    await tap("Search");
    assert.match(await p.inputValue("#to"), /Kempegowda/);
    assert.match(await p.innerText(".bus"), /KBS-1K/);
    assert.equal(await p.isVisible("#keys"), false);
    await p.tap("#to");
    await type("MAX");
    await p.locator("#to").evaluate(i => i.setSelectionRange(2, 3));
    await tap("Phone keys");
    assert.equal(await p.isVisible("#keys"), false);
    assert.equal(await p.inputValue("#to"), "MAX");
    for (const k of ["#from", "#to"]) assert.equal(await p.getAttribute(k, "inputmode"), "search");
    await p.keyboard.type("jestic");
    assert.equal(await p.inputValue("#to"), "MAjestic");
    await p.keyboard.press("Enter");
    assert.match(await p.inputValue("#to"), /Kempegowda/);
    await p.tap("#from");
    assert.equal(await p.isVisible("#keys"), false);
    assert.deepEqual(errors, []);
    console.log("Offline keypad, first taps, stop IDs and Phone keys handoff passed.");
  } finally {
    site.close();
    await ctx.close();
  }
}
