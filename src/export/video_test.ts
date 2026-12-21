import { assert, assertEquals, assertThrows } from "@std/assert";
import { parse } from "../core/parse.ts";
import { initialState } from "../core/reduce.ts";
import { Timeline } from "../diagram/timeline.ts";
import { VIDEO_FPS, videoSchedule } from "./video.ts";

function timeline() {
  const tl = new Timeline(initialState(parse("tau.tau.tau.0")));
  for (let i = 0; i < 3; i++) {
    const idx = tl.recs.length - 1;
    tl.fire(idx, tl.recs[idx]!.redexes[0]!);
  }
  return tl;
}

Deno.test("video clock has smooth motion, exact endpoints and readable settled states", () => {
  const tl = timeline();
  const plan = videoSchedule(tl, { from: 0, to: tl.total, speed: 1 });
  assertEquals(plan.timeAt(0), 0);
  assertEquals(plan.timeAt(plan.frames - 1), tl.total);
  assertEquals(plan.seconds, plan.frames / VIDEO_FPS);
  let previous = 0;
  const holds = new Map<number, number>();
  for (let i = 0; i < plan.frames; i++) {
    const t = plan.timeAt(i);
    assert(t >= previous && t <= tl.total);
    assert(t - previous <= 1000 / VIDEO_FPS + 1e-8);
    holds.set(t, (holds.get(t) ?? 0) + 1);
    previous = t;
  }
  for (const rec of tl.recs) {
    if (rec.kind !== "unfold" && rec.time > 0 && rec.time < tl.total) {
      assert((holds.get(rec.time) ?? 0) >= 20);
    }
  }
});

Deno.test("video does not thin long runs and honors speed and selected range", () => {
  const tl = timeline();
  const long = videoSchedule(tl, { from: 0, to: 180_000, speed: 1 });
  assert(long.frames > 5400);
  const normal = videoSchedule(tl, { from: 0, to: tl.total, speed: 1 });
  const fast = videoSchedule(tl, { from: 0, to: tl.total, speed: 4 });
  assert(fast.frames < normal.frames);
  const fractional = videoSchedule(tl, { from: 0, to: tl.total, speed: 1.25 });
  assert(fractional.frames < normal.frames && fractional.frames > fast.frames);
  assertEquals(fractional.timeAt(fractional.frames - 1), tl.total);
  const from = tl.moveEnd(1), to = tl.moveEnd(2);
  const part = videoSchedule(tl, { from, to, speed: 2 });
  assertEquals(part.timeAt(0), from);
  assertEquals(part.timeAt(part.frames - 1), to);
  for (const speed of [0, -1, NaN, Infinity]) {
    assertThrows(() => videoSchedule(tl, { from: 0, to: tl.total, speed }), RangeError);
  }
});
