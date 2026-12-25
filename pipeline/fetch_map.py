#!/usr/bin/env python3
"""Extract a small basemap source set for a bbox from Overture Maps (official public S3 bucket).

  pip install pyarrow shapely
  python fetch_map.py --bbox 77.15,12.60,78.00,13.45 --out ./map [--release 2026-12-16.0 | latest]

Writes JSONL per layer (one feature per line, coords are [lon,lat] rounded to 5 dp):
  roads.jsonl        {class, link, name, ref, coords:[[lon,lat],..]}          motorway..tertiary
  roads_minor.jsonl  same schema; residential/unclassified/living_street      (skip with --no-minor)
  rail.jsonl         {kind:"metro"|"rail", class, name, coords}
  water.jsonl        {kind:"area", class, name, area_m2, rings:[[[lon,lat],..],..]}  (outer ring first)
                     {kind:"line", class, name, coords}                       river/stream/canal/drain
  parks.jsonl        {class, name, area_m2, rings}
  places.jsonl       {name, name_kn, type, class, lon, lat, population, prominence, min_zoom}
  manifest.json      release, bbox, counts, byte sizes, attribution

Data: Overture Maps Foundation; transportation/base/divisions themes are derived from
OpenStreetMap => ODbL 1.0. Attribution: "© OpenStreetMap contributors, Overture Maps Foundation".
Anonymous S3 access, no credentials. Honors HTTPS_PROXY.
"""
import argparse, json, math, os, re, sys, time, urllib.parse, urllib.request

DEFAULT_RELEASE = "2026-12-16.0"          # pinned; override with --release or OVERTURE_RELEASE
BUCKET = "overturemaps-us-west-2"
ATTRIBUTION = "© OpenStreetMap contributors, Overture Maps Foundation"
MAJOR = ("motorway", "trunk", "primary", "secondary", "tertiary")
MINOR = ("residential", "unclassified", "living_street")
METRO = ("subway", "light_rail", "monorail", "tram")
WATER_AREA = ("lake", "reservoir", "pond", "water", "river")      # subtype
WATER_LINE = ("river", "stream", "canal")                         # subtype
PARK_CLASSES = ("park", "garden", "recreation_ground", "nature_reserve", "national_park",
                "protected", "protected_landscape_seascape", "golf_course", "forest", "wood",
                "state_park", "wilderness_area", "species_management_area", "zoo")
PLACE_SUBTYPES = ("locality", "macrohood", "neighborhood", "microhood")


def latest_release():
    url = f"https://{BUCKET}.s3.amazonaws.com/?list-type=2&prefix=release/&delimiter=/"
    with urllib.request.urlopen(url, timeout=60) as r:
        rels = re.findall(r"<Prefix>release/([0-9][0-9.\-]+)/</Prefix>", r.read().decode())
    if not rels:
        sys.exit("no releases listed")
    return sorted(rels)[-1]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--bbox", default="77.15,12.60,78.00,13.45", help="minlon,minlat,maxlon,maxlat")
    ap.add_argument("--out", default=".")
    ap.add_argument("--release", default=os.environ.get("OVERTURE_RELEASE", DEFAULT_RELEASE))
    ap.add_argument("--no-minor", action="store_true")
    ap.add_argument("--min-water-m2", type=float, default=2000)
    ap.add_argument("--min-park-m2", type=float, default=5000)
    a = ap.parse_args()
    x0, y0, x1, y1 = map(float, a.bbox.split(","))
    rel = latest_release() if a.release == "latest" else a.release
    if not re.fullmatch(r"[0-9][0-9.\-]+", rel):
        sys.exit("bad release")
    os.makedirs(a.out, exist_ok=True)

    import pyarrow.compute as pc, pyarrow.dataset as ds, pyarrow.fs as pafs
    import shapely
    from shapely.geometry import box

    kw = {}
    px = os.environ.get("HTTPS_PROXY") or os.environ.get("https_proxy")
    if px:
        q = urllib.parse.urlparse(px)
        kw["proxy_options"] = {"scheme": q.scheme, "host": q.hostname, "port": q.port}
    s3 = pafs.S3FileSystem(anonymous=True, region="us-west-2", **kw)
    flt = ((pc.field("bbox", "xmin") < x1) & (pc.field("bbox", "xmax") > x0) &
           (pc.field("bbox", "ymin") < y1) & (pc.field("bbox", "ymax") > y0))
    clip = box(x0, y0, x1, y1)
    m2 = 111320.0 * 110574.0 * math.cos(math.radians((y0 + y1) / 2))   # deg^2 -> m^2 (approx)

    def load(theme, typ, cols, extra=None):
        d = ds.dataset(f"{BUCKET}/release/{rel}/theme={theme}/type={typ}/", filesystem=s3, format="parquet")
        cols = [c for c in cols if c in d.schema.names]
        f = flt if extra is None else flt & extra
        t = d.to_table(columns=cols, filter=f).to_pydict()
        t["geom"] = shapely.from_wkb(t.pop("geometry"))
        return t

    def rnd(cs):
        out = []
        for x, y in cs:
            p = [round(x, 5), round(y, 5)]
            if not out or out[-1] != p:
                out.append(p)
        return out

    def lines(g):
        g = g.intersection(clip)
        parts = getattr(g, "geoms", [g])
        return [c for c in (rnd(p.coords) for p in parts if p.geom_type == "LineString") if len(c) > 1]

    def polys(g):
        if not g.is_valid:
            g = g.buffer(0)
        g = g.intersection(clip)
        return [p for p in getattr(g, "geoms", [g]) if p.geom_type == "Polygon" and not p.is_empty]

    def rings(p):
        return [rnd(r.coords) for r in [p.exterior, *p.interiors]]

    def nm(n):
        return (n or {}).get("primary")

    counts, sizes = {}, {}

    def write(name, rows):
        p = os.path.join(a.out, name)
        n = 0
        with open(p, "w", encoding="utf-8") as f:
            for r in rows:
                f.write(json.dumps(r, ensure_ascii=False, separators=(",", ":")) + "\n")
                n += 1
        counts[name], sizes[name] = n, os.path.getsize(p)
        print(f"{name}: {n} features, {sizes[name]} bytes", flush=True)

    T = time.time()
    # --- transportation -----------------------------------------------------
    want = list(MAJOR) + ([] if a.no_minor else list(MINOR))
    seg = load("transportation", "segment", ["subtype", "class", "subclass", "names", "routes", "geometry"],
               (pc.field("subtype") == "rail") | pc.field("class").isin(want))
    n = len(seg["geom"])
    routes = seg.get("routes") or [None] * n

    def ref(rt):
        for r in rt or []:
            if r.get("ref"):
                return r["ref"]
        return None

    def road_rows(classes):
        for i in range(n):
            if seg["subtype"][i] == "road" and seg["class"][i] in classes:
                for c in lines(seg["geom"][i]):
                    yield {"class": seg["class"][i], "link": seg["subclass"][i] == "link",
                           "name": nm(seg["names"][i]), "ref": ref(routes[i]), "coords": c}

    def rail_rows():
        for i in range(n):
            if seg["subtype"][i] == "rail":
                for c in lines(seg["geom"][i]):
                    yield {"kind": "metro" if seg["class"][i] in METRO else "rail",
                           "class": seg["class"][i], "name": nm(seg["names"][i]), "coords": c}

    write("roads.jsonl", road_rows(MAJOR))
    if not a.no_minor:
        write("roads_minor.jsonl", road_rows(MINOR))
    write("rail.jsonl", rail_rows())
    del seg

    # --- water --------------------------------------------------------------
    w = load("base", "water", ["subtype", "class", "names", "geometry"])

    def water_rows():
        for st, cl, na, g in zip(w["subtype"], w["class"], w["names"], w["geom"]):
            if g.geom_type in ("Polygon", "MultiPolygon"):
                if st in WATER_AREA and cl not in ("swimming_pool", "wastewater"):
                    for p in polys(g):
                        ar = p.area * m2
                        if ar >= a.min_water_m2:
                            yield {"kind": "area", "class": cl, "name": nm(na), "area_m2": round(ar), "rings": rings(p)}
            elif g.geom_type in ("LineString", "MultiLineString") and st in WATER_LINE:
                for c in lines(g):
                    yield {"kind": "line", "class": cl, "name": nm(na), "coords": c}

    write("water.jsonl", water_rows())
    del w

    # --- parks / green ------------------------------------------------------
    def park_rows():
        for typ in ("land_use", "land"):
            t = load("base", typ, ["subtype", "class", "names", "geometry"], pc.field("class").isin(PARK_CLASSES))
            for cl, na, g in zip(t["class"], t["names"], t["geom"]):
                if g.geom_type in ("Polygon", "MultiPolygon"):
                    for p in polys(g):
                        ar = p.area * m2
                        if ar >= a.min_park_m2:
                            yield {"class": cl, "name": nm(na), "area_m2": round(ar), "rings": rings(p)}

    write("parks.jsonl", park_rows())

    # --- places -------------------------------------------------------------
    d = load("divisions", "division", ["subtype", "class", "names", "population", "cartography", "geometry"],
             pc.field("subtype").isin(PLACE_SUBTYPES))

    def place_rows():
        for i, g in enumerate(d["geom"]):
            na = d["names"][i] or {}
            if g.geom_type != "Point" or not na.get("primary") or not clip.contains(g):
                continue
            common = dict(na.get("common") or [])
            ca = d["cartography"][i] or {}
            yield {"name": na["primary"], "name_kn": common.get("kn"), "type": d["subtype"][i],
                   "class": d["class"][i], "lon": round(g.x, 5), "lat": round(g.y, 5),
                   "population": d["population"][i], "prominence": ca.get("prominence"),
                   "min_zoom": ca.get("min_zoom")}

    write("places.jsonl", place_rows())

    with open(os.path.join(a.out, "manifest.json"), "w") as f:
        json.dump({"source": f"s3://{BUCKET}/release/{rel}/", "release": rel, "bbox": [x0, y0, x1, y1],
                   "license": "ODbL-1.0 (OpenStreetMap-derived Overture themes)", "attribution": ATTRIBUTION,
                   "counts": counts, "bytes": sizes, "fetched_unix": int(time.time())}, f, indent=1)
    print(f"done in {time.time() - T:.0f}s, release {rel}")


if __name__ == "__main__":
    main()
