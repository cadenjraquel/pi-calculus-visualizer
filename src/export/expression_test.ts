import { assert, assertEquals } from "@std/assert";
import { parse } from "../core/parse.ts";
import { initialState } from "../core/reduce.ts";
import { LIGHT } from "../diagram/paint.ts";
import { Timeline } from "../diagram/timeline.ts";
import { evaluate } from "../diagram/transition.ts";
import {
  expressionFrame,
  expressionProgress,
  linkHighlights,
  type Measure,
  typeset,
} from "../ui/expression.ts";
import { exportExpression, expressionBand, paintExpressionStrip } from "./expression.ts";

/** Fixed-width measuring, independent of any font or DOM. */
const measure: Measure = (s) => s.length * 14;

/** Records fillText calls in device space, composing translate/scale like a real canvas. */
class StripCtx {
  private stack: number[] = [];
  private ox = 0;
  private oy = 0;
  private s = 1;
  texts: { text: string; x: number; y: number }[] = [];
  save(): void {
    this.stack.push(this.ox, this.oy, this.s);
  }
  restore(): void {
    this.s = this.stack.pop()!;
    this.oy = this.stack.pop()!;
    this.ox = this.stack.pop()!;
  }
  translate(dx: number, dy: number): void {
    this.ox += dx * this.s;
    this.oy += dy * this.s;
  }
  scale(f: number): void {
    this.s *= f;
  }
  fillText(text: string, x: number, y: number): void {
    this.texts.push({ text, x: this.ox + x * this.s, y: this.oy + y * this.s });
  }
  beginPath(): void {}
  rect(): void {}
  clip(): void {}
  fillRect(): void {}
  fill(): void {}
  stroke(): void {}
  moveTo(): void {}
  lineTo(): void {}
}

function run(src: string, moves: number) {
  const tl = new Timeline(initialState(parse(src)));
  for (let i = 0; i < moves; i++) {
    const idx = tl.recs.length - 1;
    const r = tl.recs[idx]!.redexes[0];
    if (!r) break;
    tl.fire(idx, r);
  }
  return tl;
}

Deno.test("the export strip equals the live pane's composition at the same clock position", () => {
  const tl = run("nu a. (a<m>.0 | a(x).x<n>.0 | a<y>.0)", 2);
  for (const seg of tl.segs) {
    for (const raw of [0, 0.1, 0.37, 0.6, 0.83, 0.97]) {
      const t = seg.t0 + raw * (seg.t1 - seg.t0);
      const p = (t - seg.t0) / (seg.t1 - seg.t0);
      const { tokens } = exportExpression(tl, t, measure);
      const before = typeset((tl.recs[seg.from] as Timeline["recs"][number]).state, measure);
      const after = typeset((tl.recs[seg.to] as Timeline["recs"][number]).state, measure);
      const { progress, change } = expressionProgress(seg.tr.kind, p);
      assertEquals(
        tokens,
        linkHighlights(expressionFrame(before, after, progress, change), evaluate(seg.tr, p)),
      );
    }
  }
  // At rest, every token of the settled state is fully visible at its own slot.
  const rec = tl.recs.at(-1)!;
  const settled = exportExpression(tl, tl.total, measure);
  const at = typeset(rec.state, measure);
  assertEquals(
    settled.tokens,
    linkHighlights(expressionFrame(at, at, 1, 1), tl.sample(tl.total).frame),
  );
  for (const tok of settled.tokens) {
    assertEquals(tok.alpha, 1);
    assertEquals(tok.y, 66);
    const slot = at.tokens.find((s) => s.key === tok.key)!;
    assertEquals(tok.x, slot.x);
  }
});

Deno.test("measurement is cached per state: repeated exports re-measure nothing", () => {
  const tl = run("!a(x).a<x>.0 | a<m>.0", 2);
  let calls = 0;
  const counting: Measure = (text, italic) => {
    calls++;
    return measure(text, italic);
  };
  const t = tl.total / 3;
  const first = exportExpression(tl, t, counting);
  const afterFirst = calls;
  assertEquals(exportExpression(tl, t, counting), first);
  assertEquals(calls, afterFirst, "the same clock position measured nothing new");
  const mid = exportExpression(tl, t, counting).tokens;
  assertEquals(exportExpression(tl, t, counting).tokens, mid);
});

Deno.test("the strip paints each token at its own slot: distinct, increasing x positions", () => {
  const tl = run("nu a. (a<m>.0 | a(x).x<n>.0)", 1);
  const fake = new StripCtx();
  const W = 720, H = 450;
  paintExpressionStrip(fake as unknown as CanvasRenderingContext2D, tl, tl.total, {
    width: W,
    height: H,
    theme: LIGHT,
    measure,
  });
  // The settled pane composition supplies each token's slot x and baseline y.
  const at = typeset(tl.recs.at(-1)!.state, measure);
  // k = 1: left margin 16, glyph inset 3, band top + 8 padding.
  assertEquals(
    fake.texts.map((p) => [p.text, p.x, p.y]),
    expressionFrame(at, at, 1, 1).map((tok) => [
      tok.text,
      tok.x + 19,
      H - expressionBand(W) + 8 + tok.y,
    ]),
  );
  let previous = -Infinity;
  for (const p of fake.texts) {
    assert(p.x > previous, `token "${p.text}" at x=${p.x} does not advance past ${previous}`);
    previous = p.x;
  }
  assert(new Set(fake.texts.map((p) => p.x)).size === fake.texts.length, "x positions collapse");
});

Deno.test("the strip band scales with the export width, 720 painting at the pane's size", () => {
  assertEquals(expressionBand(720), 104);
  assertEquals(expressionBand(1440), 208);
  assert(expressionBand(720) < expressionBand(1080));
});

Deno.test("the export extent never clips the strip's own tokens", () => {
  const tl = run("a<verylongtransmittedname>.0 | a(x).x<n>.0", 1);
  for (const seg of tl.segs) {
    for (let p = 0; p <= 1; p += 0.05) {
      const t = seg.t0 + p * (seg.t1 - seg.t0);
      const { tokens, extent } = exportExpression(tl, t, measure);
      for (const tok of tokens) {
        if (tok.alpha <= 0) continue;
        assert(tok.x + tok.width <= extent - 8, `token ${tok.key} exceeds the extent at t=${t}`);
      }
    }
  }
});
