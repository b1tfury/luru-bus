#!/usr/bin/env python3
"""Writes the folder that gets published: the page, its script as one small file, and the module.

usage: site.py BUS.wasm WEB_DIR OUT_DIR
Needs esbuild: from `npm install`, from ESBUILD, or on PATH.
"""
import gzip
import hashlib
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

wasm, web, out = map(Path, sys.argv[1:4])
shutil.rmtree(out, ignore_errors=True)
out.mkdir(parents=True)
near = Path("node_modules/.bin/esbuild")
esbuild = os.environ.get("ESBUILD") or (str(near) if near.exists() else "esbuild")
small = [esbuild, "--minify", "--log-level=warning", "--target=es2022"]
# Only use keys private to this bundle. Keep DOM, Wasm and dynamically
# indexed names (such as the column strings in engine.js) unchanged.
internal = (
    "stops|routes|patterns|trips|edges|cum|pat|place|weight|stopName|routeName|stopId|stopById|"
    "leave|arrive|walkIn|walkOut|legs|pattern|trip|dep|arr|fleet|board|chartWords|places|"
    "current|beat|draw|fit|journey|theme|zoom|preview|playing|moved|rides|walks|on|off|grid|plan|long|since|big"
)
subprocess.run([*small, "--bundle", "--format=esm", f"--mangle-props=^({internal})$",
                web / "app.js", f"--outfile={out / 'app.js'}"], check=True)
# Send the small stylesheet with the first response.
style = subprocess.check_output([*small, web / "style.css"], text=True)
html = (web / "index.html").read_text()
html = "".join(line.strip() for line in html.splitlines())
link = '<link rel="stylesheet" href="style.css">'
# Only omit quotes on simple HTML tokens, before inserting CSS.
before, after = (re.sub(r'="([\w.-]+)"', r'=\1', part) for part in html.split(link))
html = f"{before}<style>{style}</style>{after}"
(out / "index.html").write_text(html)
for name in ["icon.svg", "manifest.webmanifest"]:
    shutil.copy(web / name, out)
shutil.copy(wasm, out / "bus.wasm")
digest = hashlib.sha256()
for p in [*sorted(out.iterdir()), web / "sw.js"]:
    digest.update(p.name.encode() + p.read_bytes())
worker = (web / "sw.js").read_text()
assert 'VERSION = "dev"' in worker
worker = worker.replace('VERSION = "dev"', f'VERSION = "{digest.hexdigest()[:12]}"')
(out / "sw.js").write_text(subprocess.check_output(small, input=worker, text=True))
sizes = {p.name: len(gzip.compress(p.read_bytes(), 9)) for p in sorted(out.iterdir())}
for name, n in sizes.items():
    print(f"{n:>9,}  {name}")
print(f"{sum(sizes.values()):>9,}  to download, gzipped")
