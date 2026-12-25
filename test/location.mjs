import assert from "node:assert/strict";

const fix = { latitude: 12.9163, longitude: 77.57375, accuracy: 40 };

// Inspect the map's world-to-canvas transform so a label alone cannot pass the test.
export async function locationChecks(browser, url) {
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true,
    reducedMotion: "reduce", geolocation: fix, permissions: ["geolocation"]
  });
  const p = await ctx.newPage(), errors = [];
  p.on("pageerror", e => errors.push(e));
  p.setDefaultTimeout(10000);
  const painted = () => p.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  const view = () => p.evaluate(() => window.mapView);
  const open = async (hash = "") => {
    await p.goto(url + hash);
    await p.waitForSelector(".locate");
  };
  await p.addInitScript(() => {
    const proto = CanvasRenderingContext2D.prototype, transform = proto.setTransform;
    proto.setTransform = function(a, b, c, d, x, y) {
      if (this.canvas.id === "map" && x) {
        const {width, height} = this.canvas.getBoundingClientRect();
        const lon = (width / 2 - x) / a / .9744 / 1e5;
        const lat = (y - height / 2) / d / 1e5;
        window.mapView = [lat, lon, a].map(n => +n.toFixed(5));
      }
      return transform.apply(this, arguments);
    };
  });
  try {
    await open();
    await p.waitForFunction(() => window.mapView?.[2] > .3);
    assert.deepEqual((await view()).slice(0, 2), [fix.latitude, fix.longitude]);
    assert.match(await p.innerText(".locate"), /±40 m/);
    assert.equal(await p.inputValue("#from"), "");
    assert.equal(await p.evaluate(() => location.hash + Object.keys(localStorage).join()), "");
    assert.ok(await p.isVisible("#from"));
    assert.equal(await p.isVisible("#tools"), false);
    await p.screenshot({ path: "out/shots/location-phone.png" });
    await p.tap("#grip");
    await painted();
    assert.deepEqual((await view()).slice(0, 2), [fix.latitude, fix.longitude]);
    await p.tap("#grip");
    await p.tap(".locate");
    await p.waitForSelector(".bus");
    assert.match(await p.inputValue("#from"), /Banashankari/);

    // Exercise a second open at desktop size with a less precise fix.
    await p.setViewportSize({ width: 1280, height: 800 });
    await ctx.setGeolocation({ ...fix, accuracy: 600 });
    await p.emulateMedia({ colorScheme: "dark" });
    await p.goto(url);
    await p.reload();
    await p.waitForSelector(".here");
    await painted();
    const [lat, lon, scale] = await view();
    assert.deepEqual([lat, lon], [fix.latitude, fix.longitude]);
    assert.ok(scale > .1 && scale <= .63, "frame the reported accuracy radius");
    await p.screenshot({ path: "out/shots/location-desktop.png" });

    // Control permission and response timing without using the machine's location.
    await p.addInitScript(() => {
      navigator.geolocation.getCurrentPosition = (ok, fail, options) => {
        window.gps = { ok, fail, options };
      };
    });
    const restart = async () => {
      await p.reload();
      await p.waitForFunction(() => window.gps && window.mapView);
    };
    await restart();
    const city = await view();
    assert.deepEqual(city.slice(0, 2), [12.973, 77.595]);
    const options = await p.evaluate(() => gps.options);
    assert.equal(options.enableHighAccuracy, true);
    assert.equal(options.maximumAge ?? 0, 0);
    assert.ok(options.timeout > 0 && options.timeout <= 15000);
    for (const response of [{ code: 1 }, { code: 2 }, { code: 3 },
      { coords: { ...fix, accuracy: 5000 } }, { coords: { ...fix, latitude: 28 } }]) {
      await p.evaluate(r => r.code ? gps.fail(r) : gps.ok(r), response);
      await painted();
      assert.deepEqual(await view(), city);
      assert.equal(await p.locator(".here").count(), 0);
      assert.equal(await p.inputValue("#from"), "");
      await restart();
    }
    await p.click("#in");
    await painted();
    const zoomed = await view();
    assert.ok(zoomed[2] > city[2]);
    await p.evaluate(coords => gps.ok({ coords }), fix);
    await painted();
    assert.deepEqual(await view(), zoomed, "respect manual zoom");

    await restart();
    await p.fill("#from", "Doml");
    await p.evaluate(coords => gps.ok({ coords }), fix);
    assert.equal(await p.inputValue("#from"), "Doml");
    await p.press("#from", "Enter");
    await p.waitForSelector(".bus");

    await open("#from=906CET&to=9AEB54&day=mon&at=15:00");
    await p.reload();
    await p.waitForSelector(".bus");
    await painted();
    const route = await view(), link = p.url();
    await p.evaluate(coords => gps.ok({ coords }), fix);
    await painted();
    assert.deepEqual(await view(), route);
    assert.equal(p.url(), link);
    assert.deepEqual(errors, []);
    console.log("Location on open, zoom, accuracy, fallback and late fixes passed.");
  } finally {
    await ctx.close();
  }
}
