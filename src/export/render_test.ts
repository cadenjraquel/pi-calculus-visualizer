import { assert, assertEquals } from "@std/assert";
import { parse } from "../core/parse.ts";
import { initialState } from "../core/reduce.ts";
import { Timeline } from "../diagram/timeline.ts";
import { MAX_FRAMES, schedule } from "./render.ts";

function run(src: string, moves: number) {
  const tl = new Timeline(initialState(parse(src)));
  for (let i = 0; i < moves; i++) {
    const idx = tl.recs.length - 1;
    const r = tl.recs[idx]!.redexes[0];
    if (!r) break;
    tl.fire(idx, r);
  }
  return tl;
}

Deno.test("the schedule is sorted, starts and ends on the range, and holds on every rest", () => {
  const tl = run("nu a. nu b. nu c. (a<m>.0 | a(x).b<x>.0 | b(y).c<y>.0 | c(z).0)", 3);
  const { points } = schedule(tl, { from: 0, to: tl.total, speed: 1 });
  assertEquals(points[0]!.t, 0);
  assertEquals(points.at(-1)!.t, tl.total);
  for (let i = 1; i < points.length; i++) assert(points[i]!.t > points[i - 1]!.t);
  for (const r of tl.recs.filter((r) => r.kind !== "unfold")) {
    assert(points.some((p) => Math.abs(p.t - r.time) < 0.2 && p.cs >= 60), `no hold at ${r.time}`);
  }
  assert(points.at(-1)!.cs > points[1]!.cs, "the end is held longer than a normal frame");
});

Deno.test("a long run is thinned to the frame cap rather than exploding", () => {
  const tl = run("nu a. (!a(x).a<x>.0 | a<m>.0)", 12);
  const { points } = schedule(tl, { from: 0, to: tl.total, speed: 0.1 });
  assert(points.length <= MAX_FRAMES + tl.recs.length + 2, `${points.length} frames`);
});

Deno.test("faster playback means fewer frames, not shorter ones", () => {
  const tl = run("nu a. (a<m>.0 | a(x).0)", 1);
  const slow = schedule(tl, { from: 0, to: tl.total, speed: 1 }).points;
  const fast = schedule(tl, { from: 0, to: tl.total, speed: 4 }).points;
  assert(fast.length < slow.length);
});
