#!/usr/bin/env python3
"""Checks the app against the source feed: every stop time, then sample searches.

A trip must leave its first stop at the feed's minute. At later stops, whose times are BMTC's
estimates, the app may differ from the feed by up to 30 seconds.

usage: verify.py GTFS_DIR bus.wasm
Everything goes through the WebAssembly module, as in a browser.
"""
import json
import subprocess
import sys
import tempfile
from pathlib import Path

import numpy as np
import pandas as pd

HERE = Path(__file__).parent
src, wasm = Path(sys.argv[1]), sys.argv[2]
tmp = Path(tempfile.mkdtemp())
subprocess.run(["node", HERE / "dump.mjs", wasm, tmp / "a.bin"], check=True)
a = np.fromfile(tmp / "a.bin", dtype=np.int32).astype(np.int64)
n = a[:14].tolist()
at, c = 32, {}
for k, z in [("no", n[3] + 1), ("nc", n[4]), ("sn", n[5]), ("la", n[5]), ("lo", n[5]), ("ro", n[6] + 1), ("rc", n[7]),
             ("rk", n[6]), ("pr", n[8]), ("pd", n[8]), ("ps", n[8] + 1), ("pt", n[8] + 1), ("ss", n[9]), ("se", n[9]), ("sd", n[9]),
             ("tm", n[10]), ("ts", n[10])]:
    c[k] = a[at:at + z]
    at += z
strings = lambda off, ch: [bytes(ch[off[i]:off[i + 1]].astype(np.uint8)).decode() for i in range(len(off) - 1)]
rname = np.array(strings(c["ro"], c["rc"]), dtype=object)

sname = np.array(strings(c["no"], c["nc"]), dtype=object)[c["sn"]]
SLACK = 30

stops = pd.read_csv(src / "stops.txt", dtype=str).set_index("stop_id")
st = pd.read_csv(src / "stop_times.txt", usecols=["trip_id", "arrival_time", "stop_id", "stop_sequence"], dtype=str)
stops = stops[stops.index.isin(st.stop_id.unique())]

# Match the feed's stops to the app's by name and place. Stops of one name less than 12 m apart
# count as one here, because the app keeps positions to 5 m.
app = {}
for i in range(n[5]):
    app.setdefault(sname[i], []).append(i)
dist = lambda i, y, x: np.hypot((c["la"][i] / 1e5 - y) * 110_600, (c["lo"][i] / 1e5 - x) * 108_400)
one = np.arange(n[5])
for group in app.values():
    for i in group:
        one[i] = min(one[j] for j in group if j <= i and dist(j, c["la"][i] / 1e5, c["lo"][i] / 1e5) < 12)
match, far = {}, 0.0
for sid, name, y, x in zip(stops.index, stops.stop_name.str.split().str.join(" "), stops.stop_lat.astype(float), stops.stop_lon.astype(float)):
    d, i = min((dist(i, y, x), i) for i in app[name])
    match[sid] = one[i]
    far = max(far, d)
print(f"stops: app {n[5]:,}, feed {len(stops):,}, farthest from its place in the feed: {far:.1f} m")

# One row per (trip, stop) from the app and from the feed, trips in an order both can work out.
plen, tcount = np.diff(c["ps"]), np.diff(c["pt"])
cum = np.concatenate([np.r_[0, np.cumsum(c["sd"][s:e - 1])] for s, e in zip(c["ps"], c["ps"][1:])])
tp = np.repeat(np.arange(n[8]), tcount)
rows = plen[tp]
trip = np.repeat(np.arange(n[10]), rows)
pos = np.arange(rows.sum()) - np.repeat(np.r_[0, np.cumsum(rows)[:-1]], rows)
q = c["ps"][tp[trip]] + pos
mine = pd.DataFrame({"route": rname[c["pr"][tp[trip]]], "dir": c["pd"][tp[trip]], "days": c["tm"][trip], "start": c["ts"][trip] * 60,
                     "pos": pos, "stop": one[c["ss"][q]], "time": c["ts"][trip] * 60 + cum[q], "trip": trip})

trips = pd.read_csv(src / "trips.txt", dtype=str).set_index("trip_id")
routes = pd.read_csv(src / "routes.txt", dtype=str).set_index("route_id").route_short_name.str.split().str.join(" ")
cal = pd.read_csv(src / "calendar.txt", dtype=str).set_index("service_id")
mask = sum((cal.iloc[:, i] == "1").astype(int) * (1 << i) for i in range(7))
p = st.arrival_time.str.split(":", expand=True).astype(int)
st["time"] = p[0] * 3600 + p[1] * 60 + p[2]
st["seq"] = st.stop_sequence.astype(int)
st = st.sort_values(["trip_id", "seq"], kind="stable")
g = st.groupby("trip_id", sort=False)
theirs = pd.DataFrame({"route": st.trip_id.map(trips.route_id.map(routes)), "dir": st.trip_id.map(trips.direction_id).astype(int),
                       "days": st.trip_id.map(trips.service_id.map(mask)).astype(int), "start": g.time.transform("first"), "pos": g.cumcount(),
                       "stop": st.stop_id.map(match), "time": st.time, "trip": g.ngroup()}).reset_index(drop=True)


def ordered(d):
    """Trips sorted by route, direction, days, start and the stops they make, then by their times."""
    mix = ((d.stop.values + 1) * (d.pos.values * 2_654_435_761 + 97) % 1_000_000_007).astype(np.int64)
    t = d.assign(mix=mix).groupby("trip").agg(route=("route", "first"), dir=("dir", "first"), days=("days", "first"), start=("start", "first"),
                                            path=("mix", "sum"), total=("time", "sum")).reset_index()
    t = t.sort_values(["route", "dir", "days", "start", "path", "total"], kind="stable")
    rank = np.empty(len(t), dtype=np.int64)
    rank[t.trip.values] = np.arange(len(t))
    return d.assign(rank=rank[d.trip.values]).sort_values(["rank", "pos"], kind="stable").reset_index(drop=True)


x, y = ordered(mine), ordered(theirs)
keys = ["route", "dir", "days", "start", "pos", "stop"]
same = len(x) == len(y) and all((x[k].values == y[k].values).all() for k in keys)
off = np.abs(x.time.values - y.time.values) if same else np.array([10 ** 9])
exact = same and (off[x.pos.values == 0] == 0).all() and off.max() <= SLACK
print(f"stop times: app {len(x):,}, feed {len(y):,}; trips, days, stops and first departures identical: {same}; "
      f"later stops differ by {off.mean():.1f} s on average, {off.max()} s at most")

# Searches between random places, against a plain scan of the feed.
rng = np.random.default_rng(int(n[2]))
jobs = []
for _ in range(300):
    k = rng.integers(n[8])
    s, e = c["ps"][k], c["ps"][k + 1]
    if e - s < 4:
        continue
    i, j = sorted(rng.choice(e - s, 2, replace=False))
    jobs.append([int(c["ss"][s + i]), int(c["ss"][s + j]), int(rng.integers(7)), int(rng.integers(5 * 60, 23 * 60)) * 60])
for _ in range(60):     # mostly without a direct bus
    jobs.append([int(v) for v in rng.integers(n[5], size=2)] + [int(rng.integers(7)), int(rng.integers(5 * 60, 23 * 60)) * 60])
(tmp / "jobs.json").write_text(json.dumps(jobs))
back = json.loads(subprocess.run(["node", HERE / "search.mjs", wasm, tmp / "jobs.json"], check=True, capture_output=True, text=True).stdout)
by_stop = dict(tuple(theirs.groupby("stop")))
near = lambda a, b: abs(a - b) <= SLACK


def rides(on, off, day):
    """Every (route, departure, arrival) from one set of stops to another around a day."""
    A, B = (pd.concat([by_stop[s] for s in sorted({one[v] for v in side})]) for side in (on, off))
    m = A.merge(B, on="trip", suffixes=("", "_b"))
    m = m[m.pos_b > m.pos]
    out = []
    for shift in (-1, 0, 1):
        ok = m[(m.days.values >> ((day + shift) % 7)) & 1 == 1]
        out += zip(ok.route, ok.time + shift * 86400, ok.time_b + shift * 86400)
    return out


bad = checked = changes = 0
for (f, t, day, when), r in zip(jobs, back["res"]):
    exp = rides(r["from"], r["to"], day)
    wrong = [v for v in r["direct"] if v[1] < when or not any(v[0] == e[0] and near(v[1], e[1]) and near(v[2], e[2]) for e in exp)]
    # The feed's soonest arrival by a direct bus must be on the list, or beaten by one that is.
    first = min((e[2] for e in exp if when + SLACK <= e[1] < when + 86400 - SLACK), default=None)
    late = first is not None and r["best"] > first + SLACK
    checked += len(r["direct"])
    # Every leg of a journey with changes is a real bus, with two minutes or more to change.
    for legs in r["change"]:
        changes += 1
        for i, (route, dep, arr, on, off_) in enumerate(legs):
            if not any(route == e[0] and near(dep, e[1]) and near(arr, e[2]) for e in rides([on], [off_], day)):
                wrong.append(("no such bus", route, dep, arr))
            if i and dep - legs[i - 1][2] < 120:
                wrong.append(("too short a change", route, dep))
    if wrong or late:
        bad += 1
        print("MISMATCH", f, t, day, when, wrong[:2], first, r["best"])
print(f"searches: {len(jobs)}, direct buses checked: {checked}, journeys with changes: {changes}, searches with a mismatch: {bad}")
ids = back["ids"] == back["stops"] and not back["lost"]
print(f"stop IDs: {back['ids']:,} for {back['stops']:,} stops, each found by search: {not back['lost']}")
whole = n[5] > 8_000 and n[10] > 50_000
if not whole:
    print("The feed looks cut short.")
sys.exit(0 if exact and not bad and ids and whole else 1)
