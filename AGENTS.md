# Working on luru-bus

An offline bus planner for Bengaluru. People open it on a phone at a bus stop, often with a poor
connection, and ask: what is the next bus from here to there?

Read `README.md` for what the times and IDs mean. This file is about changing things safely.

## Set up

    npm install
    npx playwright install chromium   # once, for the checks
    npm run wasm                      # fetches the published engine and timetable to out/bus.wasm

Work on the page needs nothing else: no Blood compiler and no timetable download.

    npm start                         # builds dist/ and serves it at http://localhost:8000
    npm run check                     # builds, then tests every screen size and offline use

`npm run build` needs Python 3 and no packages. `npm run check` writes screenshots of eight screen
sizes in light and dark to `out/shots/`. Look at them after every visual change.

If your environment cuts the network after setup, run the first three commands in the setup script.

## The open task: redesign the page

The current look works but is bland, and it is not good enough on phones. What is wanted:

- A design with character, made for phones first. It should feel like an app, not a form over a map.
- Solid colours. No gradients.
- It must also look right on small phones, phones held sideways, iPads, MacBooks and Windows
  laptops and monitors.
- A smaller download than today.

Known weak points on a phone:

- The question form always takes about 190 px, even once it is answered. With the map above it,
  only three or four buses fit on the screen.
- The map is always in view, even when the list matters more.
- Long stop and route names wrap badly in the rows.
- The time and day use the browser's plain controls.
- Nothing remembers the places a person uses often.

Feel free to replace the layout, markup, styles and interactions entirely.

## Where things are

| File | What it is |
| --- | --- |
| `web/index.html`, `web/style.css` | Markup and styles |
| `web/app.js` | Searching, results, time, sharing, updates. Also runs as the worker that unpacks data |
| `web/map.js` | The canvas map, the moving buses and the animations |
| `web/engine.js` | Wraps the WebAssembly calls. A redesign should not need to change it |
| `web/sw.js` | Keeps the app on the device |
| `pipeline/site.py` | Bundles `web/` into `dist/`. List new files here and in `web/sw.js` |
| `src/`, `pipeline/`, `data/` | Engine, packer and data. Leave these alone for page work |

What `engine.js` offers:

- `find(text)`: places that match, best first, as stop numbers. It forgives typing mistakes.
- `plan(from, to, day, at)`: journeys. `day` 0 is Monday; `at` is seconds after midnight.
- `board(place, day, at)`: the next buses from a place.
- `fleet(day, at)`: latitude and longitude of every bus on the road, by the timetable.
- `t`: the timetable's columns, with `stopName`, `routeName`, `stopId` and `stopById`.

## Rules that must hold

1. **Works offline.** After one visit the app opens and answers with no network. Nothing may load
   from another site: no web fonts, analytics, map tiles or CDN scripts.
2. **Works at any path.** It runs at `/luru-bus/` and at the root of its own domain, so every URL
   in the page, the manifest and the service worker is relative.
3. **Small.** `npm run check` fails above 257,000 bytes gzipped. Most of that is data, so the page has
   about 17,000 bytes. Lower the limit in `test/ui.mjs` when you make the app smaller. Don't raise it.
   No frameworks.
4. **Honest about times.** They are timetable times, not live. Say so wherever a time could be
   taken for a live one, moving buses included. Keep the note that later stops are estimates and
   that public holidays are not marked.
5. **Keeps its credits.** The links to bmtc-gtfs, OpenStreetMap, Overture Maps and the ODbL, and
   "Not an official BMTC app", stay reachable from the first screen. The data licence asks for this.
6. **Works for everyone.** Keyboard use, screen reader labels, readable contrast in light and dark,
   and `prefers-reduced-motion` keep working. Touch targets are at least 44 px where there is room.
7. **Shared links keep working:** `#from=906CET&to=9AEB54&day=mon&at=15:00`.
8. The element with the id `loading` leaves the page when the timetable is ready. The checks wait
   for that.
9. The unpacking worker loads the same bundle, so code that runs on import must not need `document`
   or `matchMedia`.

Don't weaken a check to make it pass.

## Changing the engine or the data

This needs [Blood](https://github.com/anomalyco/blood) 0.0.22, clang, wasm-ld, and Python with
numpy and pandas. Unzip [bmtc.zip](https://github.com/Vonter/bmtc-gtfs/raw/main/gtfs/bmtc.zip), then:

    ./build.sh GTFS_DIR
    blood test
    python3 test/verify.py GTFS_DIR out/bus.wasm

`verify.py` compares all 2.1 million stop times with the feed and must pass. The columns in
`src/layout.blood`, `pipeline/build_arena.py`, `web/engine.js` and `test/verify.py` change together,
with a new version number.

What has been tried for size, so nobody repeats it: more and longer contexts, a third mixer, a
second correction stage, coding each route's last stop first, start times guessed from the trips
the other way, stop positions guessed from similar names, and packing the engine with its own
coder. Each saved under 0.5% or made the app larger.

## Publishing

A push to `main` builds, checks and publishes the site. Work on a branch and open a pull request;
the same page checks run there.
