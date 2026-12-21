import { assert, assertEquals, assertThrows } from "@std/assert";
import { exampleById, EXAMPLES } from "./examples.ts";
import { canonical, hashString } from "./hash.ts";
import { parse } from "./parse.ts";
import {
  conflicts,
  findRedexes,
  initialState,
  maximalSet,
  printState,
  type Redex,
  step,
  stepAll,
  stepAllStages,
  stepStages,
  unambiguous,
} from "./reduce.ts";
import type { State } from "./syntax.ts";

const st = (src: string) => initialState(parse(src));
const ids = (rs: readonly Redex[]) => rs.map((r) => r.id);

/** Fire `rs` one after another, finding each again in the state the last one left. */
function sequential(s: State, rs: readonly Redex[]): State {
  let cur = s;
  for (const r of rs) {
    const live = findRedexes(cur).find((x) => x.id === r.id);
    assert(live, `${r.id} is still ready`);
    cur = step(cur, live);
  }
  return cur;
}

function permutations<T>(xs: readonly T[]): T[][] {
  if (xs.length <= 1) return [[...xs]];
  return xs.flatMap((x, i) =>
    permutations([...xs.slice(0, i), ...xs.slice(i + 1)]).map((rest) => [x, ...rest])
  );
}

/** A tiny deterministic generator, so "random" selection is reproducible. */
function lcg(seed: number): () => number {
  let x = seed;
  return () => (x = (Math.imul(x, 1664525) + 1013904223) >>> 0) / 4294967296;
}

// --- equivalence with the one-redex step ----------------------------------------

/**
 * Digests of every stage (states with their ids, the redex, the spawned replicas)
 * of the first fifteen steps of each program, taking the (i mod n)th redex at step
 * i. They were computed with the reducer of commit 4f0904a, which predates parallel
 * steps (its `stepStages`, `findRedexes` and `fire` run from a checkout of that
 * commit), so today's one-redex step must still match them exactly. The last two
 * programs replicate both ends of a redex, and extrude scope from a replica.
 */
const SINGLE_STEP_DIGESTS: Record<string, string> = {
  "handshake": "088d69965347d9",
  "mobility": "1b5b2b8d4ce014",
  "relay": "0239adfaacf1d3",
  "private": "1231ed2267b09f",
  "concurrent": "0e07c7d8db167a",
  "choice": "0ab0e6665098d2",
  "server": "015ef5b8a799f4",
  "tau": "19c22d8a80ef6d",
  "truth-machine-zero": "1ced34579327c0",
  "truth-machine": "01e9a18c25b4be",
  "pingpong": "040baee39133f0",
  "both-replicated": "07e846396a5ac9",
  "server-extrusion": "0131dd403b09d7",
};

const EXTRA_PROGRAMS: Record<string, string> = {
  "both-replicated": "nu a. (!a<x>.b<x>.0 | !a(y).c<y>.0)",
  "server-extrusion": "nu s. (!s(r).(nu k) r<k>.k(z).0 | s<a>.a(q).0 | s<b>.b(q).0)",
};

Deno.test("a one-redex step is exactly the pre-parallel step, on every example", () => {
  for (const [id, digest] of Object.entries(SINGLE_STEP_DIGESTS)) {
    let s = initialState(parse(EXTRA_PROGRAMS[id] ?? exampleById(id)!.source));
    const record: unknown[] = [];
    for (let i = 0; i < 15; i++) {
      const rs = findRedexes(s);
      if (rs.length === 0) break;
      const r = rs[i % rs.length]!;
      const stages = stepStages(s, r);
      for (const g of stages) {
        record.push({
          kind: g.kind,
          before: g.before,
          after: g.after,
          redex: g.redexes[0],
          spawned: g.spawned,
        });
      }
      assertEquals(stages.every((g) => g.redexes.length === 1), true);
      // A set of one redex is the same step, whichever way it is asked for.
      assertEquals(stepAllStages(s, [r]), stages);
      s = stages[stages.length - 1]!.after;
    }
    assertEquals(hashString(JSON.stringify(record)), digest, id);
  }
  for (const e of EXAMPLES) assert(e.id in SINGLE_STEP_DIGESTS, `${e.id} has a digest`);
});

Deno.test("a redex whose two ends are both replicated takes a replica of each", () => {
  const s = st("nu a. (!a<x>.b<x>.0 | !a(y).c<y>.0)");
  const [r] = findRedexes(s);
  const [unfold, fire] = stepStages(s, r!);
  assertEquals(unfold!.spawned.length, 2);
  assertEquals(unfold!.after.agents.length, 4);
  // Each replica sits right after its own server: [!out, out', !in, in'].
  assertEquals(unfold!.after.agents.map((a) => a.k), ["out", "out", "in", "in"]);
  assertEquals(unfold!.after.agents.map((a) => a.k === "out" || a.k === "in" ? a.rep : null), [
    true,
    false,
    true,
    false,
  ]);
  assertEquals(fire!.after.agents.length, 4, "both servers stay; b<x> and c<x> come out");
  assertEquals(printState(fire!.after).includes("b\u0304⟨x⟩.0"), true);
  assertEquals(printState(fire!.after).includes("c\u0304⟨x⟩.0"), true);
});

// --- conflicts ------------------------------------------------------------------

Deno.test("two branches of one choice conflict, however they are fed", () => {
  const s = st("nu a. nu b. ((a(x).0 + b(y).0) | a<m>.0 | b<n>.0)");
  const [viaA, viaB] = findRedexes(s);
  assert(viaA && viaB);
  assertEquals(viaA.inp?.agent, viaB.inp?.agent);
  assert(conflicts(viaA, viaB) && conflicts(viaB, viaA));
  assertEquals(maximalSet([viaA, viaB]).length, 1);
  assertThrows(() => stepAll(s, [viaA, viaB]), Error, "same agent");
});

Deno.test("redexes that share a plain prefix conflict; disjoint ones do not", () => {
  const shared = findRedexes(st("nu a. (a<m>.0 | a(x).0 | a(y).0)"));
  assertEquals(shared.length, 2);
  assert(conflicts(shared[0]!, shared[1]!), "one output cannot serve two inputs");
  assertEquals(unambiguous(shared), false);

  const apart = findRedexes(st("nu a. nu b. (a<m>.0 | a(x).0 | b<n>.0 | b(y).0 | tau.0)"));
  assertEquals(apart.length, 3);
  assert(apart.every((r, i) => apart.every((q, j) => i === j || !conflicts(r, q))));
  assertEquals(unambiguous(apart), true);
});

Deno.test("a shared replicated server is not a conflict, and a plain one is", () => {
  const server = findRedexes(st("nu s. (!s(r).0 | s<a>.0 | s<b>.0)"));
  assertEquals(server.length, 2);
  assertEquals(conflicts(server[0]!, server[1]!), false);
  assertEquals(maximalSet(server).length, 2);

  const plain = findRedexes(st("nu s. (s(r).0 | s<a>.0 | s<b>.0)"));
  assertEquals(plain.length, 2);
  assert(conflicts(plain[0]!, plain[1]!));

  // Replicated senders may be shared too: each use takes its own replica.
  const senders = findRedexes(st("nu s. (!s<a>.0 | s(x).0 | s(y).0)"));
  assertEquals(senders.length, 2);
  assertEquals(conflicts(senders[0]!, senders[1]!), false);
});

// --- selecting a step -----------------------------------------------------------

// ready: tau, then a<m> with x, then a<m> with y -- the last two share the output.
const crowded = "tau.0 | a<m>.0 | a(x).0 | a(y).0";

Deno.test("'first' takes redexes greedily in findRedexes order", () => {
  const rs = findRedexes(st(crowded));
  assertEquals(rs.length, 3);
  assertEquals(ids(maximalSet(rs)), [rs[0]!.id, rs[1]!.id]);
  assertEquals(ids(maximalSet(rs, "first")), ids(maximalSet(rs)));
  assertEquals(maximalSet([]), []);
});

Deno.test("a required redex is taken first, and the rest are added around it", () => {
  const rs = findRedexes(st(crowded));
  const set = maximalSet(rs, "first", rs[2]);
  assertEquals(ids(set), [rs[0]!.id, rs[2]!.id], "the tau fits, the other input does not");
  assertEquals(ids(maximalSet(rs, "first", rs[0])), ids(maximalSet(rs)));
  // The required redex wins even when it conflicts with an earlier one.
  const choice = findRedexes(st("nu a. nu b. ((a(x).0 + b(y).0) | a<m>.0 | b<n>.0)"));
  assertEquals(ids(maximalSet(choice, "first", choice[1])), [choice[1]!.id]);
});

Deno.test("'random' picks maximal sets of non-conflicting redexes, and reaches each of them", () => {
  const rs = findRedexes(st(crowded));
  const seen = new Set<string>();
  const rng = lcg(7);
  for (let i = 0; i < 40; i++) {
    const set = maximalSet(rs, "random", undefined, rng);
    assert(set.every((a, k) => set.every((b, j) => k === j || !conflicts(a, b))));
    for (const r of rs) {
      assert(set.includes(r) || set.some((c) => conflicts(c, r)), `${r.id} would still fit`);
    }
    assertEquals(ids(set), ids(rs.filter((r) => set.includes(r))), "in findRedexes order");
    seen.add(ids(set).join(" "));
  }
  assertEquals(seen.size, 2, "either input can be the one that fires");
  const required = maximalSet(rs, "random", rs[2], lcg(3));
  assert(required.includes(rs[2]!));
});

// --- firing a set ---------------------------------------------------------------

const PROGRAMS = [
  "nu a. nu b. (a<m>.0 | a(x).x<x>.0 | b<n>.(nu c) c<c>.0 | b(y).0)",
  "tau.a<m>.0 | tau.b<n>.0 | a(x).0 | b(y).0",
  "nu a. nu b. ((a(x).0 + b(y).0) | a<m>.0 | c<d>.0 | c(e).0)",
  "nu s. (!s(r).r<ok>.0 | s<a>.0 | s<b>.0 | s<c>.0)",
  "nu a. nu b. (!a(x).b<x>.0 | !b<a>.0 | a<b>.0 | b(z).0)",
  "nu a. nu k. (a<k>.0 | a(x).x<x>.0 | k(w).0 | tau.0)",
];

Deno.test("firing a set together equals firing its members one after another", () => {
  const sources = [...PROGRAMS, ...EXAMPLES.map((e) => e.source)];
  let multi = 0;
  for (const src of sources) {
    let s = st(src);
    for (let i = 0; i < 12; i++) {
      const rs = findRedexes(s);
      if (rs.length === 0) break;
      const set = maximalSet(rs);
      if (set.length > 1) {
        multi++;
        const together = canonical(stepAll(s, set));
        // Canonical forms are order-sensitive (replicas, restrictions), so any
        // firing order may be the one that lays the result out the same way.
        const matches = permutations(set).some((order) =>
          canonical(sequential(s, order)) === together
        );
        assert(matches, `${src} at step ${i}`);
      }
      s = stepAll(s, set);
    }
  }
  assert(multi >= 6, `only ${multi} multi-redex steps were exercised`);
});

Deno.test("two independent communications are a diamond, with scope extrusion in one", () => {
  const s = st(PROGRAMS[0]!);
  const rs = findRedexes(s);
  assertEquals(rs.length, 2);
  const together = canonical(stepAll(s, rs));
  assertEquals(canonical(sequential(s, rs)), together);
  assertEquals(canonical(sequential(s, [...rs].reverse())), together);
  assertEquals(stepAll(s, rs).agents.length, 2, "x<x> remains, and the extruded c<c>");
});

Deno.test("a server used three times unfolds three replicas in one stage, then fires all", () => {
  const s = st("nu s. (!s(r).r<ok>.0 | s<a>.0 | s<b>.0 | s<c>.0)");
  const rs = findRedexes(s);
  assertEquals(rs.length, 3);
  const stages = stepAllStages(s, rs);
  assertEquals(stages.map((g) => g.kind), ["unfold", "fire"]);
  const [unfold, fire] = stages as [typeof stages[0], typeof stages[0]];

  assertEquals(unfold.spawned.length, 3);
  assertEquals(new Set(unfold.spawned.map((x) => x.server)).size, 1, "one server");
  assertEquals(new Set(unfold.spawned.map((x) => x.copy)).size, 3, "three distinct replicas");
  assertEquals(unfold.after.agents.length, s.agents.length + 3);
  // Replicas sit right after the server and keep their redex order.
  const server = s.agents[0]!;
  assertEquals(unfold.after.agents[0]!.uid, server.uid);
  const copies = unfold.after.agents.slice(1, 4);
  assert(copies.every((c) => c.k === "in" && !c.rep && c.uid.startsWith(`${server.uid}~`)));
  const binders = copies.map((c) => c.k === "in" ? c.arg.id : "");
  assertEquals(new Set(binders).size, 3, "each replica binds its own name");
  assertEquals(
    fire.redexes.map((r) => r.inp?.node.uid),
    copies.map((c) => c.uid),
    "the fire stage points at the replicas, one per redex",
  );
  assertEquals(
    fire.redexes.map((r) => r.out?.node.val.label),
    ["a", "b", "c"],
  );

  // The server stays; every reply went out on the name it was sent.
  assertEquals(fire.after.agents.length, 4);
  assertEquals(fire.after.agents[0]!.uid, server.uid);
  assertEquals(
    fire.after.agents.slice(1).map((a) => a.k === "out" ? `${a.ch.label}<${a.val.label}>` : "?"),
    ["a<ok>", "b<ok>", "c<ok>"],
  );
});

Deno.test("a set with no replication goes straight to the fire stage", () => {
  const s = st("tau.0 | a<m>.0 | a(x).0 | b<n>.0 | b(y).0");
  const stages = stepAllStages(s, findRedexes(s));
  assertEquals(stages.map((g) => g.kind), ["fire"]);
  assertEquals(stages[0]!.after.agents.length, 0);
  assertThrows(() => stepAllStages(s, []), Error, "at least one");
});

Deno.test("two uses of a server that each extrude a restriction: hand-checked result", () => {
  const s = st("nu s. (!s(r).(nu k) r<k>.0 | s<a>.0 | s<b>.0)");
  const rs = findRedexes(s);
  assertEquals(rs.length, 2);
  const [unfold, fire] = stepAllStages(s, rs);
  assertEquals(unfold!.after.agents.map((a) => a.k), ["in", "in", "in", "out", "out"]);
  assertEquals(unfold!.after.agents.map((a) => a.k === "in" && a.rep), [
    true,
    false,
    false,
    false,
    false,
  ]);

  const after = fire!.after;
  // The restrictions inside both replicas were lifted to the top, one per replica.
  assertEquals(after.nus.map((n) => n.label), ["s", "k′", "k′"]);
  assertEquals(new Set(after.nus.map((n) => n.id)).size, 3, "the two k′ are different names");
  // The server is untouched; each reply goes out on its own sender's name, carrying its own k′.
  const [server, first, second] = after.agents;
  assertEquals(after.agents.length, 3);
  assertEquals(server, s.agents[0]);
  assert(first?.k === "out" && second?.k === "out");
  assertEquals([first.ch.label, second.ch.label], ["a", "b"]);
  assertEquals([first.val.id, second.val.id], [after.nus[1]!.id, after.nus[2]!.id]);
});

Deno.test("a name sent in one redex is the channel of another redex in the same set", () => {
  // b is sent over a and, in the same step, used as a channel by a different pair.
  const src = "nu a. nu b. (a<b>.0 | a(x).x<c>.0 | b<m>.0 | b(w).0 | d<e>.0 | d(f).0)";
  const s = st(src);
  const rs = findRedexes(s);
  assertEquals(rs.map((r) => r.id.split(":")[0]), ["comm", "comm", "comm"]);
  assertEquals(rs.map((r) => r.out!.node.ch.label), ["a", "b", "d"]);
  assertEquals(maximalSet(rs).length, 3);

  const after = stepAll(s, rs);
  // a is dead; x<c> became b<c>; everything else was used up.
  assertEquals(after.nus.map((n) => n.label), ["b"]);
  assertEquals(after.agents.length, 1);
  assertEquals(printState(after), "νb. b\u0304⟨c⟩.0");
  const out = after.agents[0]!;
  assert(out.k === "out" && out.ch.id === after.nus[0]!.id);

  for (const order of permutations(rs)) {
    assertEquals(canonical(sequential(s, order)), canonical(after), ids(order).join(" "));
  }
});
