import { assert, assertEquals } from "@std/assert";
import { EXAMPLES } from "../core/examples.ts";
import { canonical, hashState } from "../core/hash.ts";
import { parse } from "../core/parse.ts";
import { initialState } from "../core/reduce.ts";
import { Timeline } from "./timeline.ts";

const tl = (src: string) => new Timeline(initialState(parse(src)));

/** Fire the first redex until the timeline stops growing or `max` moves. */
function drive(t: Timeline, max: number): Timeline {
  for (let i = 0; i < max; i++) {
    const idx = t.recs.length - 1;
    const r = t.recs[idx]!.redexes[0];
    if (!r) break;
    t.fire(idx, r);
  }
  return t;
}

/** What the eye sees: geometry and labels, with identities (keys, uids) erased. */
const look = (t: Timeline, i: number) =>
  t.recs[i]!.scene.prims.map((p) =>
    [p.kind, p.x0, p.y0, p.x1, p.y1, p.rep, p.label ?? "", p.line ?? ""].join(",")
  ).sort();

Deno.test("a program that loops stops generating steps and records where it loops to", () => {
  const t = drive(tl("nu a. (!a(x).a<x>.0 | a<m>.0)"), 50);
  assert(t.moves < 5, `expected a short cycle, got ${t.moves} moves`);
  const last = t.recs[t.recs.length - 1]!;
  assertEquals(last.loopTo, 0);
  assertEquals(last.redexes.length, 0);
  assertEquals(t.loopTime, 0);
  // Firing from the repeat is a no-op, so the cycle cannot be extended past itself.
  const n = t.recs.length;
  t.fire(n - 1, t.recs[0]!.redexes[0]!);
  assertEquals(t.recs.length, n);
  assertEquals(t.hashes.length, n);
});

Deno.test("the repeat is drawn exactly like the state it loops to", () => {
  for (const src of ["nu a. (!a(x).a<x>.0 | a<m>.0)", "nu a. (!a(x).(nu k) a<k>.0 | a<m>.0)"]) {
    const t = drive(tl(src), 12);
    assert(t.loopTo !== null, src);
    assertEquals(look(t, t.recs.length - 1), look(t, t.loopTo), src);
  }
});

Deno.test("a program with a lead-in loops back past its start, keeping the lead-in", () => {
  const t = drive(tl("nu a. (tau.a<m>.0 | !a(x).a<x>.0)"), 50);
  assert(t.loopTo !== null && t.loopTo > 0, `loopTo ${t.loopTo}`);
  assertEquals(t.recs[t.loopTo]!.kind, "fire");
  assertEquals(t.loopTime, t.recs[t.loopTo]!.time);
  assertEquals(look(t, t.recs.length - 1), look(t, t.loopTo));
});

Deno.test("terminating programs never loop; the examples all behave", () => {
  for (const ex of EXAMPLES) {
    const t = drive(tl(ex.source), 60);
    if (ex.id === "pingpong") assert(t.loopTo !== null, "pingpong should loop");
    for (let i = 0; i < t.recs.length; i++) {
      const r = t.recs[i]!;
      if (r.loopTo !== undefined) {
        assertEquals(i, t.recs.length - 1, "only the last record can be a repeat");
        assertEquals(r.hash, t.recs[r.loopTo]!.hash);
        assertEquals(r.canon, t.recs[r.loopTo]!.canon);
      }
    }
  }
});

Deno.test("truncating forgets states, so a branch can revisit them", () => {
  const t = drive(tl("nu a. (!a(x).a<x>.0 | a<m>.0)"), 50);
  assert(t.loopTo !== null);
  t.truncate(0);
  assertEquals(t.recs.length, 1);
  drive(t, 50);
  assertEquals(t.loopTo, 0);
});

Deno.test("canonical form ignores ids but not labels, order or sharing", () => {
  const s = (src: string) => initialState(parse(src));
  assertEquals(hashState(s("nu a. a<m>.0")), hashState(s("nu a. a<m>.0")));
  assert(hashState(s("nu a. a<m>.0")) !== hashState(s("nu a. a<n>.0")));
  assert(
    canonical(s("nu a. nu b. (a<b>.0 | b(x).0)")) !== canonical(s("nu a. nu b. (b<a>.0 | b(x).0)")),
  );
  assert(hashState(s("a<m>.0 | b<m>.0")) !== hashState(s("b<m>.0 | a<m>.0")));
});
