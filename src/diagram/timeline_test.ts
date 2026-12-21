import { assert, assertEquals } from "@std/assert";
import { parse } from "../core/parse.ts";
import { initialState, type Redex } from "../core/reduce.ts";
import { type Rec, Timeline } from "./timeline.ts";

const tl = (src: string) => new Timeline(initialState(parse(src)));

function drive(t: Timeline, moves: number): Timeline {
  for (let i = 0; i < moves; i++) {
    const idx = t.recs.length - 1;
    const r = (t.recs[idx] as Rec).redexes[0];
    if (!r) break;
    t.fire(idx, r);
  }
  return t;
}

Deno.test("sample is memoized: same object while unchanged, fresh after fire", () => {
  // A choice with two redexes: firing one way, then the other, forces truncate + regrow.
  const t = tl("nu a. nu b. ((a(x).0 + b(y).0) | a<m>.0 | b<n>.0)");
  const start = t.sample(0);
  assertEquals(t.sample(0), start, "a repeat sample returns the memoized object");

  drive(t, 1);
  assert(t.total > 0, "the run has a clock to sample");
  const end = t.sample(t.total);
  assert(end !== start, "firing invalidates the memo");
  assertEquals(t.sample(t.total), end, "each time is memoized separately");

  // Firing the other choice truncates and regrows: the memo must drop again.
  const other = (t.recs[0] as Rec).redexes.find((r) => r.id !== (t.recs[0] as Rec).chosen);
  assert(other !== undefined, "the start still offers a different redex");
  t.fire(0, other as Redex);
  const after = t.sample(t.total);
  assert(after !== end, "a mutation invalidates the memo");
  assertEquals(after.state, t.recs.length - 1);
  assertEquals(t.sample(t.total), after, "the post-mutation sample is memoized again");
});

Deno.test("stateAt and restingAtOrBefore match a linear scan, including unfold-heavy runs", () => {
  // Replication fires pass through unfold records, which must never win stateAt.
  const t = drive(tl("nu a. (!a(x).a<x>.0 | a<m>.0)"), 5);
  assert(t.recs.some((r) => r.kind === "unfold"), "the run contains unfold records");
  for (let ms = 0; ms <= t.total + 10; ms += 7) {
    let state = 0;
    let rest = 0;
    for (let i = 0; i < t.recs.length; i++) {
      const r = t.recs[i] as Rec;
      if (r.time <= ms + 0.5) {
        state = i;
        if (r.kind !== "unfold") rest = i;
      }
    }
    assertEquals(t.stateAt(ms), state, `stateAt(${ms})`);
    assertEquals(t.restingAtOrBefore(ms), rest, `restingAtOrBefore(${ms})`);
  }
});
