import { assert, assertEquals, assertRejects, assertThrows } from "@std/assert";
import { parse } from "../core/parse.ts";
import { initialState } from "../core/reduce.ts";
import { Timeline } from "../diagram/timeline.ts";
import { gifAutoRange, gifRunRange, MAX_GIF_STEPS } from "./range.ts";

function setup(source: string) {
  const tl = new Timeline(initialState(parse(source)));
  const extend = () => {
    const idx = tl.recs.length - 1;
    const redex = tl.recs[idx]!.redexes[0];
    if (!redex) return false;
    tl.fire(idx, redex);
    return true;
  };
  return { tl, extend };
}

Deno.test("GIF step count clips a longer existing timeline without changing its future", () => {
  const { tl, extend } = setup("tau.tau.tau.0");
  while (extend());
  const total = tl.total;
  assertEquals(gifRunRange(tl, 1, extend), { from: 0, to: tl.moveEnd(1) });
  assert(tl.moveEnd(1) < total);
  assertEquals(tl.moves, 3);
  assertEquals(tl.total, total);
});

Deno.test("GIF run extends only to the requested count and stops at normal form", () => {
  const { tl, extend } = setup("tau.tau.tau.0");
  assertEquals(gifRunRange(tl, 2, extend), { from: 0, to: tl.total });
  assertEquals(tl.moves, 2);
  assertEquals(gifRunRange(tl, 100, extend), { from: 0, to: tl.total });
  assertEquals(tl.moves, 3);
  const stuck = setup("a(x).0");
  assertEquals(gifRunRange(stuck.tl, 12, stuck.extend), null);
});

Deno.test("GIF step counts include replica unfolding and final settling", () => {
  const { tl, extend } = setup("!a(x).0 | a<m>.a<n>.0");
  const range = gifRunRange(tl, 1, extend)!;
  assert(tl.segs.some((s) => s.tr.kind === "unfold"));
  assertEquals(range.to, tl.total);
  assertEquals(tl.recs.at(-1)!.kind, "fire");
  assertEquals(tl.moves, 1);
});

Deno.test("GIF auto export extends a partial run to normal form and exports from the start", async () => {
  const { tl, extend } = setup("tau.tau.tau.0");
  extend();
  assertEquals(await gifAutoRange(tl, extend), { from: 0, to: tl.total });
  assertEquals(tl.moves, 3);
  assertEquals(tl.recs.at(-1)!.redexes.length, 0);
  assertEquals(await gifAutoRange(tl, extend), { from: 0, to: tl.total });
  const stuck = setup("a(x).0");
  assertEquals(await gifAutoRange(stuck.tl, stuck.extend), null);
});

Deno.test("GIF auto export exports the evaluator's first repeated state through the repeat", async () => {
  const loop = setup("tau.!a(x).a<x>.0 | a<m>.0");
  const range = await gifAutoRange(loop.tl, loop.extend);
  assert(loop.tl.loopTo !== null);
  assert(loop.tl.loopTime !== null && loop.tl.loopTime > 0);
  assertEquals(range, { from: loop.tl.loopTime, to: loop.tl.total });
  assertEquals(await gifAutoRange(loop.tl, loop.extend), range);
});

Deno.test("GIF auto export reports an error when neither normal form nor a loop is reached", async () => {
  const stopped = setup("tau.0");
  await assertRejects(
    () => gifAutoRange(stopped.tl, () => false),
    Error,
    "safety limit",
  );
  assertEquals(stopped.tl.moves, 0);
  const capped = setup("tau.0");
  // Simulate an already recorded run at the limit, with an option still available.
  Object.defineProperty(capped.tl, "moves", { value: MAX_GIF_STEPS });
  await assertRejects(
    () => gifAutoRange(capped.tl, capped.extend),
    Error,
    "safety limit",
  );
});

Deno.test("GIF auto export supports cancellation before extending", async () => {
  const cancelled = setup("tau.0");
  assertEquals(await gifAutoRange(cancelled.tl, cancelled.extend, () => true), null);
  assertEquals(cancelled.tl.moves, 0);
});

Deno.test("GIF step count rejects empty, fractional, nonfinite and out-of-range values", () => {
  const { tl, extend } = setup("tau.0");
  for (const count of [0, -1, 1.5, NaN, Infinity, 1001]) {
    assertThrows(() => gifRunRange(tl, count, extend), RangeError);
  }
  assertEquals(tl.moves, 0);
});
