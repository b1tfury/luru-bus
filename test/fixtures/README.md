# Timetable for page checks

The PR workflow checks the SHA-256 in `.github/workflows/check.yml` before copying the
fixture to `out/bus.wasm`. It fails on missing or changed bytes. No Pages request or
artifact service is needed. The publish workflow always builds from source and GTFS
and runs its own checks. Never copy this fixture over the output of that build.

## Provenance

`bus-20261204-3b472a3.wasm` is the unmodified `./bus.wasm` from `artifact.tar` in the
`github-pages` artifact of [publish run 51747862265](https://github.com/b1tfury/luru-bus/actions/runs/51747862265),
commit `3b472a3ebd87ded17a8f825e965ef73a926793f6`, feed `20261204`.
The file is 266,453 bytes. Its SHA-256 is
`94b2b052571f21dbc2027cca4ea710961bbaadfbf42fc42e2401ddfe91c27f9b`.
The local copy passed `test/verify.py` against the same feed version.

Timetable from [bmtc-gtfs](https://github.com/Vonter/bmtc-gtfs), collected from Namma BMTC.
Map © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright) and
[Overture Maps Foundation](https://overturemaps.org/). Data under the
[ODbL](https://opendatacommons.org/licenses/odbl/1-0/). Not an official BMTC app.

## Rotation

Keep one reference snapshot across ordinary scheduled refreshes so PR results are
repeatable. Refresh it when adopting a new timetable baseline or changing the engine
or layout. The change author should do the following in the same review.

1. Use a successful trusted publish run for the intended commit. Check its source SHA,
   feed version, Blood tests and GTFS verification. Extract only the module from that
   run's Pages artifact. If it has expired or the engine change has not shipped yet,
   use the documented source build, record the source revision and feed, and run
   `blood test` and `test/verify.py` before accepting it.
2. Verify the candidate against the matching GTFS using `python3 test/verify.py GTFS_DIR FILE`.
   Compute SHA-256 independently on the source and fixture. Replace the previous
   snapshot, update the filename and digest in the PR workflow and update this record.
3. Run the workflow's preparation step and `npm run check`. Review any changed example
   journeys against the feed. Keep the accuracy, size and offline assertions intact.
   Reviewers should compare the binary against its trusted source, since a digest
   changed in the same PR only guards against accidental drift.
