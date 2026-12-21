import { assert, assertEquals, assertFalse } from "@std/assert";
import { parse } from "../core/parse.ts";
import { initialState } from "../core/reduce.ts";
import { MAX_AGENTS, type Rec, Timeline } from "../diagram/timeline.ts";
import { assertRejects, assertThrows } from "@std/assert";
import { gifAutoRange, gifRunRange } from "../export/range.ts";
import { awaitsChoice, extendRun, type Policy, readyDigit } from "./app.ts";

const timeline = (src: string) => new Timeline(initialState(parse(src)));
const last = (t: Timeline) => t.recs[t.recs.length - 1] as Rec;

const independent = "nu a. nu b. (a<m>.0 | a(x).0 | b<n>.0 | b(y).0 | tau.0)";
const conflicting = "nu a. (a<m>.0 | a(x).0 | a(y).0 | tau.0)";

Deno.test("all at once, extendRun fires a whole maximal set as one move", () => {
  for (const policy of ["first", "random", "ask"] as Policy[]) {
    const t = timeline(independent);
    assert(extendRun(t, policy, false, true), policy);
    assertEquals(t.moves, 1, policy);
    assertEquals(last(t).fired, 3, policy);
    assertEquals(last(t).state.agents.length, 0, policy);
  }
  // One at a time stays one at a time.
  const one = timeline(independent);
  assert(extendRun(one, "first"));
  assertEquals(last(one).fired, 1);
});

Deno.test("all at once under 'ask' waits only when the ready interactions conflict", () => {
  const apart = timeline(independent);
  assertFalse(awaitsChoice(last(apart), "ask", true));
  assert(awaitsChoice(last(apart), "ask", false), "one at a time still asks about several");

  const clash = timeline(conflicting);
  assert(awaitsChoice(last(clash), "ask", true));
  assertFalse(extendRun(clash, "ask", false, true), "it waits for the user");
  assertEquals(clash.recs.length, 1);
  assert(extendRun(clash, "ask", true, true), "force overrides");
  assertEquals(last(clash).fired, 2, "the tau and one of the inputs");

  assertFalse(awaitsChoice(last(clash), "first", true), "only 'ask' ever waits");
});

Deno.test("all at once under 'first' and 'random' resolve conflicts to a maximal set", () => {
  for (const policy of ["first", "random"] as Policy[]) {
    const t = timeline(conflicting);
    assert(extendRun(t, policy, false, true), policy);
    assertEquals(last(t).fired, 2, policy);
    assertEquals(last(t).state.agents.length, 1, "the other input is left waiting");
  }
});

Deno.test("all at once runs a program to its end in fewer moves", () => {
  const src = "nu s. (!s(r).r<ok>.0 | s<a>.0 | s<b>.0 | s<c>.0)";
  const all = timeline(src);
  while (extendRun(all, "first", false, true));
  const one = timeline(src);
  while (extendRun(one, "first"));
  assertEquals(all.moves, 1);
  assertEquals(one.moves, 3);
  assertEquals(last(all).state.agents.length, last(one).state.agents.length);
});

Deno.test("export ranges extend in the current mode", async () => {
  const cycle = "nu a. nu b. (!a(x).b<x>.0 | !b(y).a<y>.0 | a<m>.0 | b<n>.0)";
  const auto = timeline(cycle);
  const range = await gifAutoRange(auto, () => extendRun(auto, "first", true, true));
  assertEquals(auto.moves, 3, "the parallel cycle closes after three moves");
  assert(range !== null && range.from === auto.loopTime && range.to === auto.total);
  assert(auto.recs.every((r) => r.move === 0 || r.fired === 2));

  const run = timeline("nu s. (!s(r).r<ok>.0 | s<a>.0 | s<b>.0 | s<c>.0)");
  const upTo = gifRunRange(run, 5, () => extendRun(run, "first", true, true));
  assertEquals(run.moves, 1, "the run stops at its normal form after one parallel step");
  assertEquals(upTo, { from: 0, to: run.total });
});

// Every move doubles the agents: two outputs meet the one server, each leaves two more.
const doubling = "nu a. (!a(x).(a<x>.0 | a<x>.0) | a<m>.0)";

Deno.test("a program that doubles every move stops under the agent cap, in both modes", () => {
  for (const policy of ["first", "random", "ask"] as Policy[]) {
    const t = timeline(doubling);
    let moves = 0;
    while (extendRun(t, policy, false, true)) moves++;
    assertEquals(t.stopReason, "growth", policy);
    assertEquals(t.moves, moves);
    assert(moves < 12, `${moves} moves`);
    const agents = last(t).state.agents.length;
    assert(agents > MAX_AGENTS && agents < 4 * MAX_AGENTS, `stopped at ${agents} agents`);
    assertFalse(extendRun(t, policy, true, true), "force does not override the cap");
  }
  // One at a time grows by one agent a move, and meets the same cap.
  const slow = timeline(doubling);
  while (extendRun(slow, "first"));
  assertEquals(slow.stopReason, "growth");
  assertEquals(last(slow).state.agents.length, MAX_AGENTS + 1);
});

Deno.test("normal forms and loops are not reported as stopped by a cap", () => {
  const done = timeline("a<m>.0 | a(x).0");
  while (extendRun(done, "first", false, true));
  assertEquals(done.stopReason, null);
  const loop = timeline("nu a. (!a(x).a<x>.0 | a<m>.0)");
  while (extendRun(loop, "first", false, true));
  assert(loop.loopTo !== null);
  assertEquals(loop.stopReason, null);
});

Deno.test("export ranges report a growing program as an error instead of hanging", async () => {
  const auto = timeline(doubling);
  await assertRejects(
    () => gifAutoRange(auto, () => extendRun(auto, "first", true, true)),
    Error,
    "grows too fast",
  );
  const run = timeline(doubling);
  assertThrows(
    () => gifRunRange(run, 100, () => extendRun(run, "first", true, true)),
    Error,
    "grows too fast",
  );
  // A step limit the program reaches before the cap still exports.
  const few = timeline(doubling);
  assertEquals(gifRunRange(few, 3, () => extendRun(few, "first", true, true))?.from, 0);
  assertEquals(few.moves, 3);
});

Deno.test("Shift+digit fires alone; a digit that already is a digit (AZERTY) does not", () => {
  const key = (key: string, code: string, shiftKey = false) => readyDigit({ key, code, shiftKey });
  assertEquals(key("2", "Digit2"), { digit: 2, alone: false });
  assertEquals(key("!", "Digit1", true), { digit: 1, alone: true });
  assertEquals(key("@", "Digit2", true), { digit: 2, alone: true });
  assertEquals(key("1", "Digit1", true), { digit: 1, alone: false }, "AZERTY needs Shift for 1");
  assertEquals(key("3", "Numpad3"), { digit: 3, alone: false });
  assertEquals(key("PageDown", "Numpad3", true), { digit: 3, alone: true });
  assertEquals(key("!", "Digit1"), null, "a symbol without Shift is not a digit");
  assertEquals(key("a", "KeyA"), null);
  assertEquals(key("0", "Digit0"), null);
});
