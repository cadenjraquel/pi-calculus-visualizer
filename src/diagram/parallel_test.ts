import { assert, assertEquals } from "@std/assert";
import { EXAMPLES } from "../core/examples.ts";
import { parse } from "../core/parse.ts";
import { findRedexes, initialState, maximalSet, type Redex } from "../core/reduce.ts";
import { type Rec, Timeline } from "./timeline.ts";
import { evaluate } from "./transition.ts";

const tl = (src: string) => new Timeline(initialState(parse(src)));
const hot = (t: { pulses: { color: string }[] }) => t.pulses.filter((p) => p.color === "hot");
const carry = (t: { pulses: { color: string }[] }) => t.pulses.filter((p) => p.color === "carry");

const independent = "nu a. nu b. (a<m>.0 | a(x).x<x>.0 | b<n>.0 | b(y).0)";

Deno.test("a parallel move is one move: one fire segment and one record for the whole set", () => {
  const t = tl("nu a. nu b. (a<m>.0 | a(x).0 | b<n>.0 | b(y).0 | tau.0)");
  const start = t.recs[0] as Rec;
  assertEquals(start.redexes.length, 3);
  const set = maximalSet(start.redexes);
  assertEquals(set.length, 3);
  assertEquals(t.fireAll(0, set), 0);

  assertEquals(t.moves, 1);
  assertEquals(t.recs.map((r) => r.kind), ["start", "fire"]);
  assertEquals(t.segs.map((s) => [s.tr.kind, s.move]), [["fire", 1], ["settle", 1]]);
  assertEquals(start.chosenIds, set.map((r) => r.id));
  assertEquals(start.fired, 0);
  assertEquals((t.recs[1] as Rec).fired, 3);
  assertEquals((t.recs[1] as Rec).state.agents.length, 0);

  // The same set again is the same move; another choice from the same state replaces it.
  const n = t.recs.length;
  t.fireAll(0, [...set].reverse());
  assertEquals(t.recs.length, n, "the same set, in any order, is not fired twice");
  t.fire(0, set[0] as Redex);
  assertEquals(t.moves, 1);
  assertEquals(start.chosen, (set[0] as Redex).id, "a single redex keeps its own id");
  assertEquals(start.chosenIds, [(set[0] as Redex).id]);
  assertEquals((t.recs[1] as Rec).fired, 1);
  assertEquals((t.recs[1] as Rec).state.agents.length, 4, "only one interaction fired");
});

Deno.test("a set that uses a server several times has one unfold segment, then one fire", () => {
  const t = tl("nu s. (!s(r).r<ok>.0 | s<a>.0 | s<b>.0 | s<c>.0)");
  const set = maximalSet((t.recs[0] as Rec).redexes);
  assertEquals(set.length, 3);
  t.fireAll(0, set);
  assertEquals(t.recs.map((r) => r.kind), ["start", "unfold", "fire"]);
  assertEquals(t.segs.map((s) => s.tr.kind), ["unfold", "fire", "settle"]);
  assert(t.segs.every((s) => s.move === 1));
  assertEquals(t.moves, 1);
  assertEquals((t.recs[1] as Rec).fired, 3);

  const unfold = t.segs[0]!.tr;
  const server = (t.recs[0] as Rec).state.agents[0]!.uid;
  const replicas = new Set(
    [...unfold.spawn.keys()].filter((k) => k.startsWith(`${server}~`)).map((k) => k.split(":")[0]),
  );
  assertEquals(replicas.size, 3, "three replicas emerge from the one server");
  assert(
    [...unfold.spawn.values()].every((k) => unfold.from.byKey.has(k)),
    "from existing strokes",
  );
});

const cycle = "nu a. nu b. (!a(x).b<x>.0 | !b(y).a<y>.0 | a<m>.0 | b<n>.0)";

Deno.test("a parallel step that returns to an earlier state ends the run in a loop", () => {
  const t = tl(cycle);
  for (let i = 0; i < 3; i++) {
    const idx = t.recs.length - 1;
    assertEquals(t.loopTo, null);
    t.fireAll(idx, maximalSet((t.recs[idx] as Rec).redexes));
  }
  assertEquals(t.moves, 3);
  assertEquals(t.loopTo, 2, "the swapped tokens of move 1 come back after move 3");
  assertEquals((t.recs[2] as Rec).kind, "fire");
  assertEquals(t.loopTime, (t.recs[2] as Rec).time);
  const last = t.recs[t.recs.length - 1] as Rec;
  assertEquals(last.redexes.length, 0);
  assertEquals(last.fired, 2);
  assertEquals(last.canon, (t.recs[2] as Rec).canon);

  const n = t.recs.length;
  t.fireAll(n - 1, maximalSet((t.recs[2] as Rec).redexes));
  assertEquals(t.recs.length, n, "the repeat cannot be extended");

  // Truncating and firing again forgets the loop, as before.
  t.fireAll(2, maximalSet((t.recs[2] as Rec).redexes).slice(0, 1));
  assertEquals(t.loopTo, null);
  assertEquals(t.moves, 2);
});

Deno.test("loops are found across a mix of single and parallel moves", () => {
  const t = tl(cycle);
  t.fire(0, (t.recs[0] as Rec).redexes[0] as Redex);
  for (let i = 0; i < 6 && t.loopTo === null; i++) {
    const idx = t.recs.length - 1;
    const rs = (t.recs[idx] as Rec).redexes;
    if (i % 2 === 0) t.fireAll(idx, maximalSet(rs));
    else t.fire(idx, rs[0] as Redex);
  }
  assert(t.loopTo !== null, "the run closes a cycle");
  const last = t.recs[t.recs.length - 1] as Rec;
  const twin = t.recs[t.loopTo as number] as Rec;
  assertEquals(last.canon, twin.canon);
  assertEquals(t.recs.filter((r) => r.loopTo !== undefined).length, 1);
  assertEquals(
    t.recs.findIndex((r) => r.kind !== "unfold" && r.canon === last.canon),
    t.loopTo,
    "it loops to the first time the state was seen",
  );
});

Deno.test("one fire transition holds one hot pulse per handshake, all at the same time", () => {
  const t = tl(independent);
  const rs = (t.recs[0] as Rec).redexes;
  assertEquals(rs.length, 2);

  // What each handshake draws on its own.
  const alone = rs.map((r) => {
    const one = tl(independent);
    one.fire(0, r);
    return (one.segs[0] as { tr: Parameters<typeof hot>[0] }).tr;
  });
  t.fireAll(0, maximalSet(rs));
  const seg = t.segs[0]!;
  assertEquals(seg.tr.kind, "fire");
  assertEquals(hot(seg.tr).length, 2);
  assertEquals(hot(seg.tr).length, alone.reduce((n, a) => n + hot(a).length, 0));
  assertEquals(carry(seg.tr).length, alone.reduce((n, a) => n + carry(a).length, 0));
  assertEquals(seg.tr.duration, 1800);

  // Both are in flight together, and both are drawn.
  const frame = evaluate(seg.tr, 0.15);
  assertEquals(frame.pulses.filter((p) => p.color === "hot").length, 2);
  assertEquals(seg.tr.captions[0]?.text, "2 interactions fire at once.");
  assertEquals(seg.tr.captions[1]?.text.includes("handed to its listener"), true);

  // Both receivers' names are handed over: the unused one still sends a payload.
  const frameLate = evaluate(seg.tr, 0.4);
  assert(frameLate.pulses.some((p) => p.color === "carry"));
});

Deno.test("τs fire together too, and a τ with a communication shares the long timing", () => {
  const taus = tl("tau.0 | tau.0 | tau.0");
  taus.fireAll(0, maximalSet((taus.recs[0] as Rec).redexes));
  const seg = taus.segs[0]!;
  assertEquals(seg.tr.kind, "tau");
  assertEquals(seg.tr.duration, 1100);
  assertEquals(seg.tr.glows.length, 3);
  assertEquals(seg.tr.captions[0]?.text.startsWith("3 τ actions fire at once"), true);

  const mixed = tl("tau.0 | a<m>.0 | a(x).0");
  mixed.fireAll(0, maximalSet((mixed.recs[0] as Rec).redexes));
  assertEquals(mixed.segs[0]!.tr.kind, "fire");
  assertEquals(mixed.segs[0]!.tr.duration, 1800);
  assertEquals(hot(mixed.segs[0]!.tr).length, 1);
  assertEquals(mixed.segs[0]!.tr.glows.some((g) => g.keys.some((k) => k.endsWith(":tau"))), true);
});

Deno.test("parallel transitions start on the previous scene and end on the next", () => {
  const sources = [
    independent,
    "nu s. (!s(r).r<ok>.0 | s<a>.0 | s<b>.0 | s<c>.0)",
    "nu a. nu b. ((a(x).0 + b(y).0) | a<m>.0 | c<d>.0 | c(e).0)",
    ...EXAMPLES.map((e) => e.source),
  ];
  for (const src of sources) {
    const t = tl(src);
    for (let i = 0; i < 8; i++) {
      const idx = t.recs.length - 1;
      const rs = (t.recs[idx] as Rec).redexes;
      if (rs.length === 0) break;
      t.fireAll(idx, maximalSet(rs));
    }
    for (const seg of t.segs) {
      const a = evaluate(seg.tr, 0);
      const b = evaluate(seg.tr, 1);
      for (const p of seg.tr.from.prims) {
        const q = a.prims.find((x) => x.key === p.key);
        assert(q && Math.abs(q.x0 - p.x0) < 1e-6 && Math.abs(q.y1 - p.y1) < 1e-6, `start ${p.key}`);
      }
      for (const p of seg.tr.to.prims) {
        const q = b.prims.find((x) => x.key === p.key);
        assert(q && Math.abs(q.x0 - p.x0) < 1e-6 && Math.abs(q.y1 - p.y1) < 1e-6, `end ${p.key}`);
      }
    }
  }
});

Deno.test("the choice a set discards is faded, not consumed", () => {
  const t = tl("nu a. nu b. ((a(x).0 + b(y).0) | a<m>.0 | c<d>.0 | c(e).0)");
  const rs = (t.recs[0] as Rec).redexes;
  assertEquals(rs.length, 2);
  t.fireAll(0, maximalSet(rs));
  const tr = t.segs[0]!.tr;
  assertEquals(tr.captions[1]?.text.endsWith("Every choice taken discards the rest."), true);
  const discarded = [...tr.windows.keys()].filter((k) => !tr.consumed.has(k));
  assert(discarded.length > 0, "the other branch is discarded");
  assertEquals(findRedexes((t.recs[1] as Rec).state).length, 0);
});

Deno.test("the same set in any order is the same move, down to replica placement", () => {
  const src = "nu s. (!s(r).r<ok>.0 | s<a>.0 | s<b>.0 | s<c>.0)";
  const forward = tl(src);
  const backward = tl(src);
  const set = (forward.recs[0] as Rec).redexes;
  forward.fireAll(0, set);
  backward.fireAll(0, [...set].reverse());
  assertEquals(backward.recs.map((r) => r.canon), forward.recs.map((r) => r.canon));
  assertEquals(
    backward.recs.map((r) => r.text),
    forward.recs.map((r) => r.text),
  );
  assertEquals((backward.recs[0] as Rec).chosenIds, set.map((r) => r.id));
  // A repeated redex is one redex.
  const dup = tl(src);
  dup.fireAll(0, [...set, set[0] as Redex]);
  assertEquals((dup.recs[1] as Rec).fired, 3);
  assertEquals(dup.recs.map((r) => r.canon), forward.recs.map((r) => r.canon));
});

Deno.test("a set that cannot fire leaves the timeline and its record untouched", () => {
  const t = tl("nu a. (a<m>.0 | a(x).0 | a(y).0)");
  const [one, two] = (t.recs[0] as Rec).redexes as [Redex, Redex];
  let threw = false;
  try {
    t.fireAll(0, [one, two]);
  } catch {
    threw = true;
  }
  assert(threw, "two inputs of one output conflict");
  assertEquals(t.recs.length, 1);
  assertEquals((t.recs[0] as Rec).chosen, undefined);
  assertEquals((t.recs[0] as Rec).chosenIds, undefined);
});

Deno.test("captions: a τ taken from a choice discards the rest; mixed sets are worded neutrally", () => {
  const choice = tl("nu a. ((tau.0 + b(y).0) | a<m>.0 | a(x).0)");
  choice.fireAll(0, maximalSet((choice.recs[0] as Rec).redexes));
  const text = choice.segs[0]!.tr.captions.map((c) => c.text).join(" ");
  assert(text.includes("2 interactions fire at once"), text);
  assert(text.includes("Every choice taken discards the rest."), text);
  assert(text.includes("τ actions fire"), "a τ is in the set");
  assert(!text.includes("Each name sent"), text);

  const plain = tl("nu a. nu b. (a<m>.0 | a(x).0 | b<n>.0 | b(y).0)");
  plain.fireAll(0, maximalSet((plain.recs[0] as Rec).redexes));
  const words = plain.segs[0]!.tr.captions.map((c) => c.text).join(" ");
  assert(words.includes("Each name sent is handed to its listener"), words);
  assert(!words.includes("discards"), words);
});
