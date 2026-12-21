/**
 * Timeline -> GIF bytes.
 *
 * The animation is already a pure function of time, so exporting is just
 * sampling it: pick a list of times, paint each one exactly as the live view
 * would (same `paintFrame`, same camera fit, plus the typeset expression strip
 * below the diagram), and hand the pixels to the encoder.
 * Every state the run comes to rest on is held for a beat, so the ready marks and
 * the result can be read; the start and end are held longer, and the GIF loops.
 */

import { CanvasPainter, fitView, paintFrame, type Theme } from "../diagram/paint.ts";
import type { Timeline } from "../diagram/timeline.ts";
import { buildPalette, GifWriter, Quantizer } from "./gif.ts";
import { expressionBand, paintExpressionStrip } from "./expression.ts";

export interface GifOptions {
  /** Timeline milliseconds to start and stop at. */
  from: number;
  to: number;
  width: number;
  height: number;
  /** Playback speed the GIF should have, as in the app's speed control. */
  speed: number;
  theme: Theme;
  names: boolean;
  captions: boolean;
  fps?: number;
}

export interface Schedule {
  /** Timeline time to paint, and how long (centiseconds) to show it. */
  points: { t: number; cs: number }[];
}

export const MAX_FRAMES = 900;

export function schedule(
  tl: Timeline,
  o: Pick<GifOptions, "from" | "to" | "speed" | "fps">,
): Schedule {
  const fps = o.fps ?? 25;
  const span = Math.max(o.to - o.from, 0);
  let step = (1000 / fps) * o.speed;
  if (span / step > MAX_FRAMES) step = span / MAX_FRAMES;
  const cs = Math.max(2, Math.round(step / o.speed / 10));

  const times = new Map<number, number>();
  for (let t = o.from; t < o.to; t += step) times.set(Math.round(t * 10) / 10, cs);
  // Come to rest on every settled state for a moment.
  for (const r of tl.recs) {
    if (r.kind !== "unfold" && r.time > o.from && r.time < o.to) times.set(r.time, 70);
  }
  times.set(o.from, 60);
  times.set(o.to, 160);
  const points = [...times].sort((a, b) => a[0] - b[0]).map(([t, d]) => ({ t, cs: d }));
  return { points };
}

export function drawFrame(
  tl: Timeline,
  t: number,
  ctx: CanvasRenderingContext2D,
  o: GifOptions,
): void {
  const { width: W, height: H, theme } = o;
  const s = tl.sample(t);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = theme.bg;
  ctx.fillRect(0, 0, W, H);
  const k = W / 720;
  // The typeset expression strip takes a fixed band along the bottom; the
  // diagram and the captions share the space above it, so the animation stays
  // at the same export size while both are visible.
  const band = expressionBand(W);
  const view = fitView(s.frame.bounds, W, H - band, {
    x: 40 * k,
    top: 36 * k,
    bottom: (o.captions ? 84 : 40) * k,
  }, 1.5);
  paintFrame(new CanvasPainter(ctx), s.frame, {
    view,
    theme,
    names: o.names,
    focus: null,
    halos: [],
    time: 0,
  });
  if (o.captions && s.caption) {
    const size = Math.round(13.5 * k);
    ctx.font = `${size}px -apple-system, "Segoe UI", system-ui, sans-serif`;
    ctx.fillStyle = theme.ink;
    ctx.textAlign = "center";
    const lines: string[] = [];
    let cur = "";
    for (const word of s.caption.split(" ")) {
      const next = cur ? `${cur} ${word}` : word;
      if (ctx.measureText(next).width > W * 0.88 && cur) {
        lines.push(cur);
        cur = word;
      } else cur = next;
    }
    if (cur) lines.push(cur);
    lines.slice(0, 2).forEach((l, i) =>
      ctx.fillText(l, W / 2, H - band - (54 - i * (size + 4)) * k)
    );
  }
  paintExpressionStrip(ctx, tl, t, { width: W, height: H, theme });
}

const tick = () => new Promise<void>((r) => setTimeout(r, 0));

/** Returns the GIF and how long it plays, or `null` if `cancelled()` became true. */
export async function renderGif(
  tl: Timeline,
  o: GifOptions,
  onProgress: (fraction: number) => void,
  cancelled: () => boolean,
): Promise<{ bytes: Uint8Array; seconds: number } | null> {
  const canvas = document.createElement("canvas");
  canvas.width = o.width;
  canvas.height = o.height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true }) as CanvasRenderingContext2D;
  const { points } = schedule(tl, o);

  // The palette is built from a spread of frames, so a color that only shows up
  // while a step is firing (the orange, the blue, the glow) still gets a slot.
  const picks = Math.min(points.length, 28);
  const samples: Uint8ClampedArray[] = [];
  for (let i = 0; i < picks; i++) {
    const p = points[Math.round((i * (points.length - 1)) / Math.max(picks - 1, 1))] as {
      t: number;
    };
    drawFrame(tl, p.t, ctx, o);
    samples.push(ctx.getImageData(0, 0, o.width, o.height).data);
    if (cancelled()) return null;
    onProgress((0.1 * (i + 1)) / picks);
    if (i % 4 === 3) await tick();
  }
  const palette = buildPalette(samples);
  samples.length = 0;
  const quant = new Quantizer(palette);
  const gif = new GifWriter(o.width, o.height, palette);
  const indices = new Uint8Array(o.width * o.height);

  for (let i = 0; i < points.length; i++) {
    const p = points[i] as { t: number; cs: number };
    drawFrame(tl, p.t, ctx, o);
    quant.map(ctx.getImageData(0, 0, o.width, o.height).data, indices);
    gif.addFrame(indices, p.cs);
    if (i % 3 === 2) {
      onProgress(0.1 + (0.9 * (i + 1)) / points.length);
      await tick();
      if (cancelled()) return null;
    }
  }
  onProgress(1);
  const seconds = points.reduce((n, p) => n + p.cs, 0) / 100;
  return { bytes: gif.finish(), seconds };
}
