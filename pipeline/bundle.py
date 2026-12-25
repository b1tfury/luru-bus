#!/usr/bin/env python3
"""Puts the packed timetable and map inside the WebAssembly module, as custom sections.

usage: bundle.py CODE.wasm PLAN.pack MAP.pack OUT.wasm
"""
import sys
from pathlib import Path


def leb(n):
    out = b""
    while True:
        out += bytes([n & 127 | (128 if n > 127 else 0)])
        n >>= 7
        if not n:
            return out


def section(name, data):
    body = leb(len(name)) + name.encode() + data
    return b"\0" + leb(len(body)) + body


code, plan, chart = (Path(p).read_bytes() for p in sys.argv[1:4])
assert code[:4] == b"\0asm"
Path(sys.argv[4]).write_bytes(code + section("timetable", plan) + section("map", chart))
print(f"code {len(code):,} + timetable {len(plan):,} + map {len(chart):,} bytes")
