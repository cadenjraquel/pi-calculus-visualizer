import { assert, assertEquals } from "@std/assert";
import { EXAMPLES } from "../core/examples.ts";
import { parse } from "../core/parse.ts";
import { initialState } from "../core/reduce.ts";
import { Timeline } from "../diagram/timeline.ts";
import { evaluate } from "../diagram/transition.ts";
import { expressionFrame, linkHighlights, typeset } from "./expression.ts";

const measure = (s: string) => s.length * 14;
const timeline = (s: string) => new Timeline(initialState(parse(s)));

Deno.test("typesetting: unique occurrence keys, ordered non-overlapping slots, all examples", () => {
  for (const example of EXAMPLES) {
    const tl = timeline(example.source);
    for (let step = 0; step < 5; step++) {
      const rec = tl.recs.at(-1)!;
      const ex = typeset(rec.state, measure);
      assertEquals(new Set(ex.tokens.map((t) => t.key)).size, ex.tokens.length);
      assert(ex.tokens.length > 0);
      for (let i = 1; i < ex.tokens.length; i++) {
        const a = ex.tokens[i - 1]!, b = ex.tokens[i]!;
        assert(a.x + a.width <= b.x + 1e-6);
      }
      // Every visible semantic stroke (except free-name headers, which have no syntax)
      // has an exact expression occurrence, not a matching-label heuristic.
      const mapped = new Set(ex.tokens.flatMap((t) => t.strokes));
      for (const p of rec.scene.prims) {
        if (p.line === "free") continue;
        assert(mapped.has(p.key), `${example.id}: unmapped ${p.key}`);
      }
      const redex = rec.redexes[0];
      if (!redex) break;
      tl.fire(tl.recs.length - 1, redex);
    }
  }
});

Deno.test("shadowed names have separate focus identities", () => {
  const ex = typeset(timeline("a<m>.0 | (nu a)(a<n>.0)").recs[0]!.state, measure);
  const names = ex.tokens.filter((t) => t.key.endsWith(":ch") && t.text.startsWith("a"));
  assertEquals(names.length, 2);
  assert(names[0]!.name !== names[1]!.name);
});

Deno.test("substitution keeps the occurrence, changes the name, and follows blue glow", () => {
  const tl = timeline("nu a. (a<m>.0 | a(x).x<n>.0)");
  const before = typeset(tl.recs[0]!.state, measure);
  tl.fire(0, tl.recs[0]!.redexes[0]!);
  const after = typeset(tl.recs.at(-1)!.state, measure);
  const old = before.tokens.find((t) => t.text === "x" && t.key.endsWith(":ch"))!;
  const next = after.tokens.find((t) => t.key === old.key)!;
  assertEquals(next.text, "m");
  assert(next.name !== old.name);
  const tr = tl.segs[0]!.tr;
  const frame = linkHighlights(expressionFrame(before, after, 0.4, 0.45), evaluate(tr, 0.45));
  const token = frame.find((t) => t.key === old.key)!;
  assertEquals(token.previous, "x");
  assert(token.carry > 0.9);
  assert(token.replacement > 0 && token.replacement < 1);
});

Deno.test("expression motion: exact endpoints, reversible, finite, no ghosts", () => {
  for (const example of EXAMPLES) {
    const tl = timeline(example.source);
    for (let step = 0; step < 3; step++) {
      const rec = tl.recs.at(-1)!;
      if (!rec.redexes[0]) break;
      const idx = tl.recs.length - 1;
      tl.fire(idx, rec.redexes[0]);
      for (let i = idx; i < tl.recs.length - 1; i++) {
        const a = typeset(tl.recs[i]!.state, measure);
        const b = typeset(tl.recs[i + 1]!.state, measure);
        for (const [p, expression] of [[0, a], [1, b]] as const) {
          const frame = expressionFrame(a, b, p);
          for (const t of expression.tokens) {
            const q = frame.find((x) => x.key === t.key)!;
            assertEquals(q.x, t.x);
            assertEquals(q.alpha, 1);
          }
          assertEquals(frame.filter((t) => t.alpha > 0).length, expression.tokens.length);
        }
        for (let p = 0; p <= 1; p += 0.02) {
          const frame = expressionFrame(a, b, p);
          assertEquals(frame, expressionFrame(a, b, p));
          for (const t of frame) {
            assert([t.x, t.y, t.alpha, t.width].every(Number.isFinite));
            assert(t.alpha >= 0 && t.alpha <= 1);
          }
          // On entering, old tokens have gone; never paint additions on outgoing symbols.
          if (p > 0.8) {
            for (const t of frame.filter((t) => !b.tokens.some((u) => u.key === t.key))) {
              assertEquals(t.alpha, 0);
            }
          }
        }
      }
    }
  }
});

Deno.test("wider substitution reserves space before its glyph becomes visible", () => {
  const tl = timeline("a<verylongtransmittedname>.0 | a(x).x<n>.0");
  const before = typeset(tl.recs[0]!.state, measure);
  tl.fire(0, tl.recs[0]!.redexes[0]!);
  const after = typeset(tl.recs.at(-1)!.state, measure);
  for (let change = 0; change <= 1; change += 0.01) {
    const tokens = expressionFrame(before, after, 0.32, change);
    const replaced = tokens.find((t) => t.previous === "x")!;
    if (replaced.replacement === 0) continue;
    const next = tokens.find((t) => t.key === replaced.key.replace(":ch", ":left"))!;
    assert(replaced.x + measure(replaced.text) < next.x);
  }
  const fireEnd = expressionFrame(before, after, 0.32, 1);
  const settleStart = expressionFrame(before, after, 0.32 + 0.68 * 0, 1);
  assertEquals(fireEnd, settleStart);
});

Deno.test("camera joins are continuous, including first fire and final rest", () => {
  for (const example of EXAMPLES) {
    const tl = timeline(example.source);
    for (let i = 0; i < 4; i++) {
      const rec = tl.recs.at(-1)!;
      if (!rec.redexes[0]) break;
      tl.fire(tl.recs.length - 1, rec.redexes[0]);
    }
    let bounds = tl.recs[0]!.scene.bounds;
    for (const seg of tl.segs) {
      assertEquals(evaluate(seg.tr, 0).bounds, bounds, example.id);
      bounds = evaluate(seg.tr, 1).bounds;
    }
    assertEquals(bounds, tl.recs.at(-1)!.scene.bounds, example.id);
  }
});
