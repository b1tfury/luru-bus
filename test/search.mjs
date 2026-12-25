// Runs searches for verify.py: [from stop, to stop, day, seconds] in, answers out as JSON.
import fs from "node:fs";
import { open } from "../web/engine.js";
const e = await open(fs.readFileSync(process.argv[2])), { t } = e;
const members = (p) => { const m = []; for (let s = 0; s < t.stops; s++) if (t.place[s] === p) m.push(s); return m; };
const res = JSON.parse(fs.readFileSync(process.argv[3])).map(([f, g, day, at]) => {
  const from = t.place[f], to = t.place[g], js = e.plan(from, to, day, at);
  const legs = (j) => j.legs.map((l) => [t.routeName(t.paRoute[l.pattern]), l.dep, l.arr, t.sqStop[l.on], t.sqStop[l.off]]);
  return {
    from: members(from), to: members(to), best: Math.min(1e9, ...js.map((j) => j.arrive)),
    direct: js.filter((j) => j.legs.length === 1 && !j.walkIn && !j.walkOut).map((j) => legs(j)[0]),
    change: js.filter((j) => j.legs.length > 1).map(legs),
  };
});
const ids = new Set(Array.from({ length: t.stops }, (_, s) => t.stopId(s)));
const lost = [...ids].filter((id, i) => i % 97 === 0 && !e.find(id).includes(t.place[t.stopById(id)]));
console.log(JSON.stringify({ res, stops: t.stops, ids: ids.size, lost }));
