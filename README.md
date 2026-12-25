# luru-bus

Live at <https://lurubus.in/>.

Bengaluru bus times that work without a connection. Pick two stops, a day and a time, and it
lists the next BMTC buses, with changes where they help, on a map of the city.

The engine is written in [Blood](https://github.com/anomalyco/blood) and compiled to WebAssembly.
One 0.27 MB file, `bus.wasm`, holds the engine, 9,979 stops, 5,005 routes, 67,343 trips and the map.
The whole app is a download of about 256 KB. After the first visit it needs no network.

## Stop search

Tap **From** or **To** and type a stop name or ID. On touchscreens with enough
height, the built-in keypad shows letters and numbers together. **Next** picks
the highlighted origin and **Search** picks the destination. Tap **Phone keys**
for your usual keyboard, including other languages. This keeps your text and
selection and applies to both fields until you reload.

## Location

On opening, the app asks the browser for a fresh, high-accuracy location. Use HTTPS or
localhost. The browser decides whether to prompt again. The circle shows the reported
accuracy. Tap **Use my location** to set the nearest stop as From.

If location is blocked, too imprecise or outside the bus network, the map starts in
central Bengaluru. On a phone, tap **Map** to see it. Shared trips keep their own view.
Search works without location. Coordinates stay in memory on the device. As with a
typed search, picking a stop puts its ID in the link and recent stops.

With accuracy of 100 m or better, the preview shows the nearest stop. When the stop
is beyond the accuracy radius and within 2 km, it shows the direct distance and a
rough walking time offline. The estimate allows 30% for detours at 1.2 m/s. It
doesn't change departure times or check whether you can reach the bus in time.

The map groups overlapping bus paths for orientation. It has no footway or crossing
network. **Walk with Google Maps** opens external directions only when tapped and
may need a connection. The link includes only the destination coordinates. Google
Maps determines the starting point. Check the first stop in a selected trip for the
exact boarding point, since a stop name can cover both sides of the road.

## What the times mean

- These are timetable times, not live ones.
- The time a bus leaves its first stop is the published one, to the minute.
- Times at later stops are BMTC's own estimates at a steady speed. The app keeps them within
  30 seconds of the feed, 12 seconds on average. Traffic is not in them.
- The feed has no holiday calendar, so holidays show the normal timetable.
- Drawn routes stay within about 80 m of the feed's lines.
- The moving dots are buses where the timetable puts them at that moment, not live positions.

## IDs

- A stop ID, such as `906CET`, is the stop's place on a 5 m grid. It is this app's own, not BMTC's,
  and stays the same for as long as the stop does not move.
- A bus ID, such as `KBS-1K/A/1415`, is the route, the direction (A or B) and the time the trip
  leaves its first stop. The feed does not say which vehicle runs a trip.

For page changes, see the [design guide](DESIGN.md) for which patterns to use and
[AGENTS.md](AGENTS.md) for setup and checks.

## Build

    ./build.sh GTFS_DIR                       # unzipped bmtc.zip; writes dist/
    python3 test/verify.py GTFS_DIR out/bus.wasm
    blood test
    npm run check

`verify.py` compares every stop time in the app with the feed and runs several hundred searches
against a plain scan of it.

`.github/workflows/publish.yml` runs every Monday. It fetches the newest feed and, if its version
changed, rebuilds, checks and publishes the site. If a check fails, the old site stays up.

The map changes rarely, so it is stored in `data/map.bin`. To renew it, run `pipeline/fetch_map.py`
and then `pipeline/build_map.py` (these need pyarrow and shapely).

## Code

| Part | What it does |
| --- | --- |
| `pipeline/build_arena.py` | Turns the feed into flat columns, described in `src/layout.blood` |
| `src/codec.blood`, `src/pack.blood`, `src/chart.blood` | Pack and unpack the timetable and the map |
| `src/index.blood`, `src/plan.blood`, `src/find.blood`, `src/fleet.blood` | Look-up tables, journeys, stop search, where every bus is |
| `pipeline/lean.py` | Trims the engine for the browser build |
| `web/` | The page, its canvas map and the service worker |

## Data

Timetable: [Vonter/bmtc-gtfs](https://github.com/Vonter/bmtc-gtfs), collected from BMTC's Namma BMTC app.
Map: © OpenStreetMap contributors, Overture Maps Foundation. Both, and the data in this repository
made from them, are under the [ODbL](https://opendatacommons.org/licenses/odbl/1-0/).
This is not an official BMTC app.
