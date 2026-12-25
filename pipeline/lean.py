#!/usr/bin/env python3
"""Copies the package for the browser build, which only ever reads packed data.

usage: lean.py PACKAGE_DIR OUT_DIR
The packer runs from the original source, with every overflow check on, and unpacks what it wrote
with the same code. In this copy the writing half is switched off and arithmetic wraps, which
makes the module about a sixth smaller. test/verify.py then runs against the result.
"""
import re
import shutil
import sys
from pathlib import Path

src, out = map(Path, sys.argv[1:3])
shutil.rmtree(out, ignore_errors=True)
shutil.copytree(src / "src", out / "src")
shutil.copy(src / "package.blood", out)
for p in (out / "src").glob("*.blood"):
    s = re.sub(r"\bc\.writing\b", "false", p.read_text())
    s = re.sub(r"(?m)^((?:@inline\n)?(?:pub )?fn )", r"@overflow(wrap)\n\1", s)
    p.write_text(s.replace("@overflow(wrap)\n@overflow(wrap)\n", "@overflow(wrap)\n"))
