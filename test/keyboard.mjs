import assert from "node:assert/strict";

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
