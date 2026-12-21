import { assert, assertEquals, assertThrows } from "@std/assert";
import { arithmetic, exampleById, EXAMPLES } from "./examples.ts";
import { parse, ParseError } from "./parse.ts";
import { findRedexes, initialState, printState, run, step, stepStages } from "./reduce.ts";
import { freeNames, type State } from "./syntax.ts";

const st = (src: string) => initialState(parse(src));

Deno.test("parses the forgiving spellings to the same term", () => {
  const a = printState(st("(nu a)(a<b>.0 | a(c).0)"));
  assertEquals(printState(st("ν a. (a⟨b⟩ | a(c))")), a);
  assertEquals(printState(st("(nu a)(ā⟨b⟩.0 | a(c).0)")), a);
});

Deno.test("precedence: + binds tighter than |; a prefix binds tighter than both", () => {
  const s = st("a(x).0 + b(y).0 | c<d>.0");
  assertEquals(s.agents.length, 2);
  assertEquals(s.agents[0]?.k, "sum");
});

Deno.test("a choice branch must start with an action", () => {
  assertThrows(() => parse("a(x).0 + (b(y).0 | c(z).0)"), ParseError, "start with an action");
  assertThrows(() => parse("!(a(x).0 | b(y).0)"), ParseError);
});

Deno.test("errors carry a position", () => {
  try {
    parse("(nu a)(a<b>.0 |\n  a(c.0)");
    throw new Error("should not parse");
  } catch (e) {
    assert(e instanceof ParseError);
    assertEquals(e.line, 2);
  }
});

Deno.test("a rebinding is a different name with a different label", () => {
  const s = st("(nu x)(x(x).x<x>.0 | x<x>.0)");
  const labels = new Set<string>();
  const walk = (p: import("./syntax.ts").Proc) => {
    if (p.k === "in") labels.add(p.arg.label);
    if (p.k === "in" || p.k === "out") walk(p.cont);
  };
  s.agents.forEach(walk);
  assert(labels.has("x₂"));
});

Deno.test("the received name is the sent name, not a private copy", () => {
  // Textbook pi: after a<b>|a(c).c<d>, the receiver sends on b itself.
  const s = st("(nu a)(nu b)(a<b>.0 | a(c).c<d>.0 | b(e).0)");
  const r1 = step(s, findRedexes(s)[0]!);
  assertEquals(findRedexes(r1).length, 1, "b<d> can now meet b(e)");
  const r2 = step(r1, findRedexes(r1)[0]!);
  assertEquals(r2.agents.length, 0);
});

Deno.test("scope extrusion: a restriction under a prefix is lifted when it is exposed", () => {
  const s = st("nu a. nu c. (a(k).(nu s) k<s>.s<hi>.0 | a<c>.c(x).x(y).0)");
  assertEquals(s.nus.map((n) => n.label), ["a", "c"]);
  const r1 = step(s, findRedexes(s)[0]!);
  assertEquals(r1.nus.map((n) => n.label), ["c", "s"], "a is dead, and s has been lifted out");
  const r2 = step(r1, findRedexes(r1)[0]!);
  assertEquals(r2.nus.map((n) => n.label), ["s"]);
  const r3 = step(r2, findRedexes(r2)[0]!);
  assertEquals(r3.agents.length, 0);
});

Deno.test("dead restrictions disappear as soon as nothing uses them", () => {
  const s = st("(nu a)(a<m>.0 | a(x).0)");
  assertEquals(s.nus.length, 1);
  assertEquals(step(s, findRedexes(s)[0]!).nus.length, 0);
});

Deno.test("choosing one branch discards the others", () => {
  const s = st("nu a. nu b. ((a(x).0 + b(y).0) | a<m>.0 | b<n>.0)");
  assertEquals(findRedexes(s).length, 2);
  const r = step(s, findRedexes(s)[0]!);
  assertEquals(findRedexes(r).length, 0);
  assertEquals(r.agents.length, 1);
});

Deno.test("an agent cannot synchronise with its own choice", () => {
  assertEquals(findRedexes(st("(nu a)(a(x).0 + a<m>.0)")).length, 0);
});

Deno.test("a replicated prefix unfolds into a live replica before it fires", () => {
  const s = st("nu a. (!a(x).a<x>.0 | a<m>.0)");
  const stages = stepStages(s, findRedexes(s)[0]!);
  assertEquals(stages.map((g) => g.kind), ["unfold", "fire"]);
  const unfolded = stages[0]!.after;
  assertEquals(unfolded.agents.length, s.agents.length + 1);
  // The server is untouched; the replica has a fresh binder.
  assertEquals(unfolded.agents.filter((a) => a.k === "in" && a.rep).length, 1);
  const copy = stages[0]!.spawned[0]!.copy;
  assert(copy.includes("~"));
});

Deno.test("replicas get fresh binders, so two live replicas never share a name", () => {
  const s = st("nu s. (!s(r).r<ok>.0 | s<a>.0 | s<b>.0)");
  const s1 = step(s, findRedexes(s)[0]!);
  const s2 = step(s1, findRedexes(s1).find((r) => r.kind === "comm" && r.inp?.node.rep)!);
  assertEquals(findRedexes(s2).length, 0, "both replies went out on free a and b");
  const ids = new Set(freeNames(s2).map((n) => n.id));
  assert(ids.size >= 2);
});

Deno.test("every bundled example reduces as its card claims", () => {
  for (const e of EXAMPLES) {
    const r = run(initialState(parse(e.source)), 400);
    if (e.steps === "forever") assert(!r.stuck, e.id);
    else {
      assert(r.stuck, e.id);
      assertEquals(r.steps, e.steps, e.id);
    }
  }
});

Deno.test("truth machine: zero emits once and halts; one keeps emitting only ones", () => {
  for (
    const [id, value, budget] of [
      ["truth-machine-zero", "zero", 60],
      ["truth-machine", "one", 102],
    ] as const
  ) {
    let state = st(exampleById(id)!.source);
    const outputs: string[] = [];
    let reductions = 0;
    for (; reductions < budget; reductions++) {
      const redexes = findRedexes(state);
      if (redexes.length === 0) break;
      assertEquals(redexes.length, 1, "the output stream must not depend on scheduling");
      const redex = redexes[0]!;
      if (redex.out?.node.ch.label === "out") outputs.push(redex.out.node.val.label);
      state = step(state, redex);
    }
    if (value === "zero") {
      assertEquals(outputs, ["zero"]);
      assertEquals(reductions, 3);
      assertEquals(findRedexes(state).length, 0);
    } else {
      assertEquals(outputs, Array<string>(50).fill("one"));
      assertEquals(reductions, budget);
      assertEquals(findRedexes(state).length, 1);
    }
  }
});

/** The answer is the normal-form process itself: count its inert unary inputs. */
function resultNumber(s: State): number {
  assertEquals(findRedexes(s).length, 0, "the calculation has reached normal form");
  const privateNames = new Set(s.nus.map((n) => n.id));
  let value = 0;
  for (const agent of s.agents) {
    assert(agent.k === "in", "no pending outputs, choices or internal actions remain");
    if (agent.ch.label === "unit") {
      assert(!privateNames.has(agent.ch.id), "the numeral is on a free name");
      assert(!agent.rep && agent.cont.k === "nil", "one inert input represents one unit");
      value++;
    } else {
      assert(agent.rep && privateNames.has(agent.ch.id), "only idle private servers remain");
    }
  }
  assertEquals(freeNames(s).map((n) => n.label), ["unit"], "no result pointer is exposed");
  return value;
}

function calculate(source: string): State {
  let state = st(source);
  for (let n = 0; n < 1000; n++) {
    const redexes = findRedexes(state);
    if (redexes.length === 0) return state;
    assertEquals(redexes.length, 1, "the normal-form answer must not depend on scheduling");
    state = step(state, redexes[0]!);
  }
  throw new Error("arithmetic did not terminate within the step budget");
}

Deno.test("arithmetic: answers are unary normal forms, not channel outputs", () => {
  const cases: [string, number][] = [
    [arithmetic("two + one", ["add"], "two", "add<q>.q<two>.q<one>.q<r>"), 3],
    [arithmetic("two × three", ["add", "mul"], "three", "mul<q>.q<two>.q<three>.q<r>"), 6],
    [arithmetic("three!", ["add", "mul", "fact"], "three", "fact<q>.q<three>.q<r>"), 6],
  ];
  for (const [source, value] of cases) {
    const state = calculate(source);
    assertEquals(resultNumber(state), value, source);
    // Reading the answer needs neither a listener nor any further reduction.
    assertEquals(printState(run(state).final), printState(state));
  }
});

Deno.test("arithmetic: changing operands computes zero, identities and larger normal forms", () => {
  const addition = arithmetic("two + one", ["add"], "two", "add<q>.q<two>.q<one>.q<r>");
  const multiplication = arithmetic(
    "two × three",
    ["add", "mul"],
    "three",
    "mul<q>.q<two>.q<three>.q<r>",
  );
  const factorial = arithmetic("three!", ["add", "mul", "fact"], "three", "fact<q>.q<three>.q<r>");
  const cases: [string, number][] = [];

  for (
    const [a, b, value] of [
      ["zero", "zero", 0],
      ["zero", "two", 2],
      ["two", "zero", 2],
      ["two", "two", 4],
    ] as const
  ) {
    cases.push([
      addition.replace("add<q>.q<two>.q<one>.q<r>", `add<q>.q<${a}>.q<${b}>.q<r>`),
      value,
    ]);
  }
  for (
    const [a, b, value] of [
      ["zero", "three", 0],
      ["two", "zero", 0],
      ["one", "three", 3],
      ["three", "three", 9],
    ] as const
  ) {
    cases.push([
      multiplication.replace("mul<q>.q<two>.q<three>.q<r>", `mul<q>.q<${a}>.q<${b}>.q<r>`),
      value,
    ]);
  }
  for (const [n, value] of [["zero", 1], ["one", 1], ["two", 2]] as const) {
    cases.push([factorial.replace("fact<q>.q<three>.q<r>", `fact<q>.q<${n}>.q<r>`), value]);
  }
  for (const [source, value] of cases) {
    assertEquals(resultNumber(calculate(source)), value, source);
  }
});

Deno.test("running does not change a state in place", () => {
  const s = st("(nu a)(a<m>.0 | a(x).0)");
  const before = printState(s);
  step(s, findRedexes(s)[0]!);
  assertEquals(printState(s), before);
});
