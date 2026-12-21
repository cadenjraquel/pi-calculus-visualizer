/**
 * The typeset expression, painted onto the export canvas below the diagram.
 *
 * The live pane renders SVG in a scroll box; an export needs one paint per
 * frame, so this reuses the pane's layout, interpolation and colour functions
 * (`typeset`, `expressionFrame`, `expressionProgress`, `linkHighlights`)
 * directly and adds only canvas equivalents: measurement happens once per
 * state (never per frame), the pane's monotonic scroll extent is sampled from
 * the timeline clock, and everything is a pure function of the sampled time --
 * reversible, no wall time, no DOM reads.
 */

import type { State } from "../core/syntax.ts";
import { mixColor, type Theme } from "../diagram/paint.ts";
import type { Rec, Timeline } from "../diagram/timeline.ts";
import {
  type Expression,
  expressionFrame,
  expressionProgress,
  linkHighlights,
  type Measure,
  type TokenFrame,
  typeset,
} from "../ui/expression.ts";

const FONT = (italic: boolean) =>
  `${italic ? "italic " : ""}24px Georgia, "Times New Roman", serif`;

let measureCtx: CanvasRenderingContext2D | null = null;

/** The same offscreen measurement the live pane performs, with the same font. */
export const canvasMeasure: Measure = (text, italic) => {
  measureCtx ??= document.createElement("canvas").getContext("2d") as CanvasRenderingContext2D;
  measureCtx.font = FONT(italic);
  return measureCtx.measureText(text).width;
};

/** Widths memoized per timeline (keyed also by measure, so tests can swap one in). */
const caches = new WeakMap<Timeline, { measure: Measure; layouts: Map<State, Expression> }>();

function layoutOf(tl: Timeline, state: State, measure: Measure): Expression {
  let cache = caches.get(tl);
  if (!cache || cache.measure !== measure) {
    cache = { measure, layouts: new Map() };
    caches.set(tl, cache);
  }
  let out = cache.layouts.get(state);
  if (!out) {
    out = typeset(state, measure);
    cache.layouts.set(state, out);
  }
  return out;
}

/** The pane's scroll extent only ever grows; in an export it is a function of the clock. */
function extentUpTo(tl: Timeline, t: number, measure: Measure): number {
  let m = 0;
  for (const r of tl.recs) {
    if (r.time > t + 0.5) break; // records are time-ordered
    if (r.kind === "unfold") continue;
    m = Math.max(m, layoutOf(tl, r.state, measure).width);
  }
  return m;
}

/** The token strip exactly as the live pane composes it at clock position `t`,
 * plus the scroll extent the pane would have reached there.
 */
export function exportExpression(
  tl: Timeline,
  t: number,
  measure: Measure = canvasMeasure,
): { tokens: TokenFrame[]; extent: number } {
  const s = tl.sample(t);
  const rec = tl.recs[s.state] as Rec;
  let before = layoutOf(tl, rec.state, measure);
  let after = before;
  let progress = 1;
  let change = 1;
  if (s.seg) {
    before = layoutOf(tl, (tl.recs[s.seg.from] as Rec).state, measure);
    after = layoutOf(tl, (tl.recs[s.seg.to] as Rec).state, measure);
    ({ progress, change } = expressionProgress(
      s.seg.tr.kind,
      (t - s.seg.t0) / (s.seg.t1 - s.seg.t0),
    ));
  }
  const tokens = linkHighlights(expressionFrame(before, after, progress, change), s.frame);
  const extent = Math.max(
    before.width,
    after.width,
    extentUpTo(tl, t, measure),
    ...tokens.map((tok) => tok.x + tok.width + 16),
  );
  return { tokens, extent };
}

/** The band of the export frame reserved for the strip, proportional to the canvas
 * so a 720-wide export paints the strip exactly at the pane's size.
 */
export function expressionBand(width: number): number {
  return 104 * (width / 720);
}

/**
 * Paint the strip into the bottom band of the canvas. The pane scrolls
 * horizontally; an export cannot, so when the strip overflows the frame the
 * window anchors to the growing right edge (new tokens appear there) instead
 * of following a user's scroll.
 */
export function paintExpressionStrip(
  ctx: CanvasRenderingContext2D,
  tl: Timeline,
  t: number,
  o: { width: number; height: number; theme: Theme; measure?: Measure },
): void {
  const k = o.width / 720;
  const band = expressionBand(o.width);
  const { tokens, extent } = exportExpression(tl, t, o.measure);
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, o.height - band, o.width, band);
  ctx.clip();
  // The pane sits on a bordered panel; a hairline separates strip from diagram.
  ctx.globalAlpha = 0.5;
  ctx.fillStyle = o.theme.free;
  ctx.fillRect(0, o.height - band, o.width, 1);
  ctx.translate(16 * k - Math.max(0, extent - (o.width / k - 32)) * k, o.height - band + 8 * k);
  ctx.scale(k, k);
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  for (const tok of tokens) {
    if (tok.alpha <= 0.004) continue;
    // Each token paints from its own slot, exactly like the pane's per-glyph
    // `translate(${t.x},${t.y})`: baseline at (0,0), pill above, bar above that.
    ctx.save();
    ctx.translate(tok.x, tok.y);
    // Exact occurrences glow through the same stroke-driven mix as the diagram.
    const color = mixColor(mixColor(o.theme.ink, o.theme.hot, tok.hot), o.theme.carry, tok.carry);
    const glow = Math.max(tok.hot, tok.carry);
    if (glow > 0.004) {
      ctx.globalAlpha = tok.alpha * glow * 0.12;
      ctx.fillStyle = color;
      ctx.beginPath();
      if (typeof ctx.roundRect === "function") {
        ctx.roundRect(0, -29, Math.max(tok.width - 3, 2), 37, 5);
      } else ctx.rect(0, -29, Math.max(tok.width - 3, 2), 37);
      ctx.fill();
    }
    if (tok.bar) {
      ctx.globalAlpha = tok.alpha;
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(3, -23);
      ctx.lineTo(Math.max(4, tok.width - 6), -23);
      ctx.stroke();
    }
    ctx.font = FONT(tok.italic);
    ctx.fillStyle = color;
    // Replacement crossfades within the reserved width, exactly as in the pane.
    if (tok.previous !== undefined) {
      ctx.globalAlpha = tok.alpha * (1 - tok.replacement);
      ctx.fillText(tok.previous, 3, 0);
      ctx.globalAlpha = tok.alpha * tok.replacement;
      ctx.fillText(tok.text, 3, 0);
    } else {
      ctx.globalAlpha = tok.alpha;
      ctx.fillText(tok.text, 3, 0);
    }
    ctx.restore();
  }
  ctx.restore();
}
