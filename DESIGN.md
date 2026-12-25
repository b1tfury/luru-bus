# Luru Bus design guide

**Help someone at a bus stop decide when to leave and which bus to catch.**
Start with the rider’s question. Reuse the matching pattern in [the page](web/index.html)
or [the results code](web/app.js).

| When the rider wants to… | Use | Show first |
| --- | --- | --- |
| Find a stop | `.ends`, `#hits` | From and To, with swap. Use locality and stop ID to distinguish similar names. |
| Walk to a bus | `walk()` | Show the nearest stop first. Once a bus is chosen, use its exact boarding point. Label direct distance and estimated walking time separately. |
| See what leaves here | `showBoard()` | With only From filled, show departures, route numbers and destinations. Keep **Near me** available. |
| Compare trips | `row()`, `.bus` | Leave time → arrival, duration, then route and walk or change instructions. Highlight the first choice with `.next`. |
| Follow a trip | `detail()`, `.stops` | Match the map to the chosen bus. List stops in order. **All buses** returns focus to the row. |

**Example · Town Hall to Bengaluru Dairy Circle**

> **15:04 → 15:22** · 18 min<br>
> **KBS-3A** · Walk 6 min to Corporation · Board 15:10

Count down to leaving on foot. Include the walk in the duration. Label timetable results
**Scheduled** and moving buses **Simulation**. Playback keeps the search time and selection intact.

## Use the existing styles

Use the variables in [style.css](web/style.css) so both themes work. Keep colours solid.

| Use | For |
| --- | --- |
| `--night` and `--sun` | Navy header and yellow swap button. Use navy on yellow for route numbers (`.plate`). |
| `--sheet`, `--ink`, `--mute`, `--line` | Reading surface, main text, supporting text and dividers |
| `--go` | Actions, selected route and timeline. Use `.tag` for service labels like **AC Airport**. |
| `--pick` | Soft background for the highlighted result or suggestion |
| System font and `--pad` | 21 px bold result times, 16 px body, 14 px notes. Align rows to the same side padding. |

Below 700 px, show a location preview above search when a fix is available. Give
results the full screen. Show the chosen route above its timeline. Tap or drag **Map**
to expand. At 700 px and up, put the map beside the list.
Use 46 px controls, visible keyboard focus and labels for icons. Respect reduced motion.

## Stop entry

Use the compact keypad on touchscreens with at least 500 CSS px of visible height.
Keep digits in their own row for stop IDs. Use **Next** for the origin and **Search**
for the destination. Keep **Phone keys** visible for other languages and native input.
Preserve text and selection when switching, and remember the choice for both fields
until reload. Use native input on shorter screens and non-touch devices.

While typing, fit `#sheet.typing` to the visible area. Keep both fields and the keys
in place, hide the header and time controls, and let the list scroll. Restore the
usual layout after selection or dismissal. Both keyboards use the same search fields
and highlighted match.

## Map at each zoom

- **City** · Use a single backdrop of main corridors. Skip rare variants that double back under busy routes. Use `--road` for edges and `--bus` for the centre. Cap the centre at 9 px when zooming in.
- **Neighbourhood** · Show stop rings before names. Put a name above or below a stop where it clears markers, controls and other names. Hide simulated dots that cover them.
- **Trip** · Draw the selected shape in `--go`. Give boarding and alighting points first choice of label position. Keep their coordinates fixed.
- **Nearby** · Fade large accuracy circles as you zoom in. Only suggest the nearest stop automatically with accuracy of 100 m or better. Keep street directions an explicit external action.

## Before shipping

Run `npm run check`. Inspect the screenshots in `out/shots/` in both themes,
especially at 320 px. Try a fresh search offline. When a shared pattern changes,
update this guide alongside it. See [AGENTS.md](AGENTS.md) for setup and checks.
