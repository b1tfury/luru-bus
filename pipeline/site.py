#!/usr/bin/env python3
"""Writes the folder that gets published: the page, its script as one small file, and the module.

usage: site.py BUS.wasm WEB_DIR OUT_DIR
Needs esbuild: from `npm install`, from ESBUILD, or on PATH.
"""
import gzip
import hashlib
import os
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
subprocess.run([*small, "--bundle", "--format=esm", web / "app.js", f"--outfile={out / 'app.js'}"], check=True)
subprocess.run([*small, web / "style.css", f"--outfile={out / 'style.css'}"], check=True)
for name in ["index.html", "icon.svg", "manifest.webmanifest"]:
    shutil.copy(web / name, out)
shutil.copy(wasm, out / "bus.wasm")
digest = hashlib.sha256()
for p in [*sorted(out.iterdir()), web / "sw.js"]:
    digest.update(p.name.encode() + p.read_bytes())
worker = (web / "sw.js").read_text()
assert 'VERSION = "dev"' in worker
(out / "sw.js").write_text(worker.replace('VERSION = "dev"', f'VERSION = "{digest.hexdigest()[:12]}"'))
sizes = {p.name: len(gzip.compress(p.read_bytes(), 9)) for p in sorted(out.iterdir())}
for name, n in sizes.items():
    print(f"{n:>9,}  {name}")
print(f"{sum(sizes.values()):>9,}  to download, gzipped")
