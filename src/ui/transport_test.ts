import { assert, assertEquals, assertFalse } from "@std/assert";
import { parse } from "../core/parse.ts";
import { initialState } from "../core/reduce.ts";
import { type Rec, Timeline } from "../diagram/timeline.ts";
import { extendRun, forwardable, type Policy } from "./app.ts";

const timeline = (src: string) => new Timeline(initialState(parse(src)));

/** Extend under `policy` at most `max` moves, like the run-to-end control does. */
function drive(tl: Timeline, policy: Policy, max = 60): Timeline {
  for (let i = 0; i < max; i++) if (!extendRun(tl, policy)) break;
  return tl;
}

const choice = "nu a. nu b. ((a(x).0 + b(y).0) | a<m>.0 | b<n>.0)";

Deno.test("extendRun takes the policy's action: first fires, ask waits, force overrides", () => {
  const first = timeline(choice);
  assert((first.recs[0] as Rec).redexes.length > 1, "the program starts at a choice");
  assert(extendRun(first, "first"), `"first" acts on a choice`);
  assertEquals(first.moves, 1);

  const ask = timeline(choice);
  assertFalse(extendRun(ask, "ask"), `"ask" waits at a choice`);
  assertEquals(ask.recs.length, 1, "the run does not grow while waiting");
  assert(extendRun(ask, "ask", true), `force overrides "ask"`);
  assertEquals(ask.moves, 1);

  const single = timeline("(nu a)(a<m>.0 | a(x).0)");
  assertEquals((single.recs[0] as Rec).redexes.length, 1);
  assert(extendRun(single, "ask"), `"ask" still acts on a single redex`);
  assertEquals(single.moves, 1);
});

Deno.test("a detected loop ends the run: extending stops, but forward stays alive", () => {
  for (const src of ["nu a. (!a(x).a<x>.0 | a<m>.0)", "nu a. (tau.a<m>.0 | !a(x).a<x>.0)"]) {
    const t = drive(timeline(src), "first");
    assert(t.loopTo !== null, src);
    const n = t.recs.length;
    assertFalse(extendRun(t, "first"), `extending a loop is a no-op: ${src}`);
    assertEquals(t.recs.length, n, src);
    assert(forwardable(t, t.total), `the loop end still has a forward action: ${src}`);
    // Step-forward wraps to the twin first; from there the cycle continues.
    const twin = t.recs[t.loopTo as number] as Rec;
    assert(
      t.recs.some((r) => r.kind !== "unfold" && r.time > twin.time + 0.6),
      `a next step follows the twin: ${src}`,
    );
  }
});

Deno.test("forward is dead only at a true end: a normal form exactly", () => {
  for (
    const src of [
      "(nu a)(nu b)(a<b>.0 | a(c).c<hi>.0 | b(d).0)", // falls back to this example by default
      "nu a. nu b. nu c. (a<m>.0 | a(x).b<x>.0 | b(y).c<y>.0 | c(z).0)",
    ]
  ) {
    const t = timeline(src);
    assert(forwardable(t, 0), src);
    drive(t, "first", 1);
    assert(forwardable(t, 0), `mid-run with steps left: ${src}`);
    drive(t, "first");
    assertEquals(t.loopTo, null, src);
    assertFalse(forwardable(t, t.total), `normal form has nothing forward: ${src}`);
  }
});

const server = "nu s. (!s(r).r<ok>.0 | (nu r1) s<r1>.r1(a).0 | (nu r2) s<r2>.r2(b).0)";

Deno.test("run to the end rests where the policy stops: normal form, cap or choice", () => {
  for (const policy of ["first", "random"] as Policy[]) {
    const t = drive(timeline(server), policy);
    assertFalse(forwardable(t, t.total), `run-to-end under ${policy} reaches a true end`);
  }
  // Under "ask" the run parks at its first choice; the control offers the choice there.
  const asked = drive(timeline(server), "ask");
  assertEquals(asked.moves, 0);
  assert((asked.recs[0] as Rec).redexes.length > 1);
  assert(forwardable(asked, asked.total));
});
