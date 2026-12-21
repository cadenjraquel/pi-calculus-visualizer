/**
 * Painting: an `EvalPrim` frame -> strokes, through a tiny `Painter` interface.
 *
 * There are two painters -- canvas for the live view, SVG for export and for
 * tests -- and all of the *decisions* (color, weight, where a drop is cut, what
 * a lid looks like) are made once, here. A picture that looks right on canvas is
 * therefore the same picture in the exported SVG, and tests can read the SVG.
 */

import type { Bounds } from "./scene.ts";
import type { EvalPrim, Frame, Pulse } from "./transition.ts";

export interface Theme {
  bg: string;
  ink: string;
  free: string;
  hot: string;
  carry: string;
  focus: string;
  ready: string;
  text: string;
}

export const LIGHT: Theme = {
  bg: "#fbfaf6",
  ink: "#1d1d20",
  free: "#8d8d86",
  hot: "#e8590c",
  carry: "#1c7ed6",
  focus: "#7048e8",
  ready: "#f08c00",
  text: "#6b6b66",
};

export const DARK: Theme = {
  bg: "#15161a",
  ink: "#e8e6e1",
  free: "#7b7b76",
  hot: "#ff8a4c",
  carry: "#5aa9ff",
  focus: "#b197fc",
  ready: "#ffc145",
  text: "#9a9a94",
};

export interface Stroke {
  color: string;
  width: number;
  alpha?: number;
  dash?: number[];
  cap?: "round" | "butt";
}

export interface Shape {
  fill?: string;
  stroke?: string;
  width?: number;
  alpha?: number;
}

export interface Painter {
  polyline(pts: [number, number][], s: Stroke): void;
  circle(x: number, y: number, r: number, s: Shape): void;
  diamond(x: number, y: number, r: number, s: Shape): void;
  text(
    s: string,
    x: number,
    y: number,
    o: { color: string; size: number; align: "left" | "right" | "center"; alpha?: number },
  ): void;
  /** A soft round glow, brightest in the middle. */
  glow(x: number, y: number, r: number, color: string, alpha: number): void;
  beginPrim?(prim: EvalPrim): void;
  hitPrim?(prim: EvalPrim, view: View): void;
  endPrim?(): void;
}

/** World -> screen: `x * scale + tx`. */
export interface View {
  scale: number;
  tx: number;
  ty: number;
}

export interface Halo {
  x: number;
  y: number;
  /** 0..1: how strongly to draw the ring. */
  strength: number;
  /** Ring fully lit: this one is what the hovered chip or pending click refers to. */
  lit?: boolean;
}

export interface PaintOpts {
  view: View;
  theme: Theme;
  /** Write each binder's name beside its line. */
  names: boolean;
  /** The name whose line and uses to light up; everything else is pushed back. */
  focus: string | null;
  /** Expression punctuation can select a stroke without selecting a whole name. */
  focusKeys?: readonly string[];
  halos: Halo[];
  /** Milliseconds, for the ready-ring pulse. */
  time: number;
}

// --- color ---------------------------------------------------------------------

function rgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function mixColor(a: string, b: string, t: number): string {
  if (t <= 0) return a;
  const [r1, g1, b1] = rgb(a);
  const [r2, g2, b2] = rgb(b);
  const m = (x: number, y: number) => Math.round(x + (y - x) * Math.min(t, 1));
  return `rgb(${m(r1, r2)},${m(g1, g2)},${m(b1, b2)})`;
}

// --- fit ------------------------------------------------------------------------

export interface Margins {
  x: number;
  top: number;
  bottom: number;
}

/** The view that centres `b` in a `w × h` canvas, with margins, never zooming past `maxScale`. */
export function fitView(
  b: Bounds,
  w: number,
  h: number,
  margin: number | Margins = 48,
  maxScale = 1.7,
): View {
  const m = typeof margin === "number" ? { x: margin, top: margin, bottom: margin } : margin;
  const bw = Math.max(b.x1 - b.x0, 1);
  const bh = Math.max(b.y1 - b.y0, 1);
  const aw = w - 2 * m.x;
  const ah = h - m.top - m.bottom;
  const s = Math.max(Math.min(aw / bw, ah / bh, maxScale), 0.05);
  const cx = m.x + (aw - bw * s) / 2;
  const cy = m.top + (ah - bh * s) / 2;
  return { scale: s, tx: cx - b.x0 * s, ty: cy - b.y0 * s };
}

// --- painting -------------------------------------------------------------------

interface HSeg {
  y: number;
  x0: number;
  x1: number;
  alpha: number;
}

const CUT = 6;

function cutDrop(x: number, y0: number, y1: number, segs: HSeg[]): [number, number][] {
  const cuts = segs
    .filter((s) => s.y > y0 + 1 && s.y < y1 - 1 && s.x0 < x && x < s.x1)
    .map((s) => ({
      y: s.y,
      // Crossings open/close continuously as horizontal strokes move or fade.
      radius: CUT * s.alpha * Math.min(1, (x - s.x0) / CUT, (s.x1 - x) / CUT),
    }))
    .sort((a, b) => a.y - b.y);
  const out: [number, number][] = [];
  let cur = y0;
  for (const { y, radius } of cuts) {
    if (y - radius > cur) out.push([cur, y - radius]);
    cur = Math.max(cur, y + radius);
  }
  if (y1 > cur) out.push([cur, y1]);
  return out;
}

export function paintFrame(p: Painter, frame: Frame, o: PaintOpts): void {
  const { view, theme } = o;
  const X = (x: number) => x * view.scale + view.tx;
  const Y = (y: number) => y * view.scale + view.ty;
  const sc = view.scale;
  const W = Math.max(1.6, Math.min(3.4, 2.1 * sc));
  const R = Math.max(2.8, Math.min(7.5, 4.4 * sc));

  const prims = frame.prims;
  const order: Record<EvalPrim["kind"], number> = {
    drop: 0,
    line: 1,
    rail: 2,
    stem: 2,
    link: 3,
    tau: 3,
    nil: 3,
  };
  const sorted = [...prims].sort((a, b) => order[a.kind] - order[b.kind]);

  const segs: HSeg[] = prims
    .filter((q) => (q.kind === "line" || q.kind === "link" || q.kind === "rail") && q.alpha > 0.01)
    .map((q) => ({ y: q.y0, x0: q.x0, x1: q.x1, alpha: q.alpha }));

  const base = (q: EvalPrim) => {
    let color = q.line === "free" ? theme.free : theme.ink;
    let alpha = q.alpha;
    let width = W;
    if (o.focus !== null || o.focusKeys?.length) {
      if (q.name === o.focus || o.focusKeys?.includes(q.key)) {
        color = theme.focus;
        width = W * 1.35;
      } else {
        alpha *= 0.28;
      }
    }
    color = mixColor(color, theme.hot, q.hot);
    color = mixColor(color, theme.carry, q.carry);
    if (q.hot > 0.05 || q.carry > 0.05) width = Math.max(width, W * 1.2);
    return { color, alpha, width };
  };

  for (const q of sorted) {
    if (q.alpha <= 0.01) continue;
    p.beginPrim?.(q);
    const { color, alpha, width } = base(q);
    switch (q.kind) {
      case "drop": {
        const x = X(q.x0);
        const ranges = cutDrop(q.x0, q.y0, q.y1, segs);
        for (const [a, b] of ranges) {
          p.polyline([[x, Y(a)], [x, Y(b)]], { color, width, alpha });
        }
        if (q.grow) {
          for (const [a, b] of cutDrop(q.x0, q.grow.y0, q.grow.y1, segs)) {
            p.polyline([[x, Y(a)], [x, Y(b)]], {
              color: mixColor(color, theme.carry, 1),
              width,
              alpha,
            });
          }
        }
        if (ranges.length === 0 && q.y1 - q.y0 < 1) {
          p.circle(x, Y(q.y1), width / 2, { fill: color, alpha });
        }
        break;
      }
      case "line": {
        const y = Y(q.y0);
        const x0 = X(q.x0);
        const x1 = X(q.x1);
        if (q.line === "free") {
          p.polyline([[x0, y], [x1, y]], {
            color,
            width: width * 1.15,
            alpha,
            dash: [0.1, 6.5],
            cap: "round",
          });
        } else if (q.line === "hook") {
          p.polyline([[x0, y], [x1, y]], {
            color,
            width: q.rep ? width * 2.1 : width,
            alpha,
            cap: q.rep ? "butt" : "round",
          });
        } else {
          const lid = 8 * sc;
          p.polyline([[x0, y - lid], [x0, y], [x1, y], [x1, y - lid]], { color, width, alpha });
        }
        const showLabel = (o.names || o.focus === q.name) && q.label;
        if (showLabel && x1 - x0 > 0.5) {
          p.text(q.label as string, x0 - 9 * Math.max(sc, 0.8), y + 4, {
            color: o.focus === q.name ? theme.focus : theme.text,
            size: Math.max(11, 12.5 * Math.min(sc, 1.2)),
            align: "right",
            alpha,
          });
        }
        break;
      }
      case "rail": {
        const y = Y(q.y0);
        const x0 = X(q.x0);
        const x1 = X(q.x1);
        const dash = [5 * sc + 1, 4 * sc + 1];
        p.polyline([[x0, y], [x1, y]], { color, width: W * 0.8, alpha, dash, cap: "butt" });
        const m = (x0 + x1) / 2;
        const k = 4.2 * Math.max(sc, 0.8);
        p.circle(m, y, k + 3, { fill: theme.bg, alpha });
        p.polyline([[m - k, y], [m + k, y]], { color, width: W * 0.9, alpha });
        p.polyline([[m, y - k], [m, y + k]], { color, width: W * 0.9, alpha });
        break;
      }
      case "stem": {
        const x = X(q.x0);
        p.polyline([[x, Y(q.y0)], [x, Y(q.y1)]], {
          color,
          width: W * 0.8,
          alpha,
          dash: [4 * sc + 1, 3 * sc + 1],
          cap: "butt",
        });
        break;
      }
      case "link": {
        const y = Y(q.y0);
        const x0 = X(q.x0);
        const x1 = X(q.x1);
        p.polyline([[x0, y], [x1, y]], {
          color,
          width: q.rep ? width * 2.1 : width,
          alpha,
          cap: q.rep ? "butt" : "round",
        });
        p.circle(x0, y, R, { fill: color, alpha });
        if (x1 - x0 > 2) {
          p.circle(x1, y, R * 0.86, { fill: theme.bg, stroke: color, width, alpha });
        }
        break;
      }
      case "tau": {
        const r = R * 1.35 * (1 + (q.pop ?? 0) * 1.4);
        const a = alpha * (q.pop !== undefined ? 1 - q.pop * 0.7 : 1);
        p.diamond(X(q.x0), Y(q.y0), r, { fill: theme.bg, stroke: color, width, alpha: a });
        if (q.rep) {
          p.diamond(X(q.x0), Y(q.y0), r * 0.5, { stroke: color, width: width * 0.8, alpha: a });
        }
        break;
      }
      case "nil":
        p.circle(X(q.x0), Y(q.y0), R * 0.55, { fill: theme.free, alpha: alpha * 0.8 });
        break;
    }
    p.hitPrim?.(q, view);
    p.endPrim?.();
  }

  for (const pulse of frame.pulses) paintPulse(p, pulse, theme, X, Y, R);

  for (const h of o.halos) {
    const beat = 0.5 + 0.5 * Math.sin(o.time / 260);
    const r = (R * 2.6 + beat * 3) * (h.lit ? 1.15 : 1);
    const a = h.lit ? 0.95 : h.strength * (0.35 + 0.35 * beat);
    p.glow(X(h.x), Y(h.y), r * 1.6, theme.ready, a * 0.35);
    p.circle(X(h.x), Y(h.y), r, {
      stroke: theme.ready,
      width: h.lit ? W * 1.1 : W * 0.8,
      alpha: a,
    });
  }
}

function paintPulse(
  p: Painter,
  pulse: Pulse,
  theme: Theme,
  X: (x: number) => number,
  Y: (y: number) => number,
  R: number,
): void {
  const color = pulse.color === "hot" ? theme.hot : theme.carry;
  for (const t of pulse.trail) {
    p.circle(X(t.x), Y(t.y), R * (0.25 + 0.55 * t.a), {
      fill: color,
      alpha: t.a * 0.5 * pulse.alpha,
    });
  }
  p.glow(X(pulse.x), Y(pulse.y), R * 4, color, 0.55 * pulse.alpha);
  p.circle(X(pulse.x), Y(pulse.y), R * 0.95, { fill: color, alpha: pulse.alpha });
  p.circle(X(pulse.x), Y(pulse.y), R * 0.4, { fill: theme.bg, alpha: pulse.alpha * 0.9 });
}

// --- painters -------------------------------------------------------------------

export class CanvasPainter implements Painter {
  constructor(private ctx: CanvasRenderingContext2D) {}

  polyline(pts: [number, number][], s: Stroke): void {
    const c = this.ctx;
    c.save();
    c.globalAlpha = s.alpha ?? 1;
    c.strokeStyle = s.color;
    c.lineWidth = s.width;
    c.lineCap = s.cap ?? "round";
    c.lineJoin = "round";
    c.setLineDash(s.dash ?? []);
    c.beginPath();
    pts.forEach(([x, y], i) => (i === 0 ? c.moveTo(x, y) : c.lineTo(x, y)));
    c.stroke();
    c.restore();
  }

  private shape(s: Shape) {
    const c = this.ctx;
    c.globalAlpha = s.alpha ?? 1;
    if (s.fill) {
      c.fillStyle = s.fill;
      c.fill();
    }
    if (s.stroke) {
      c.strokeStyle = s.stroke;
      c.lineWidth = s.width ?? 2;
      c.stroke();
    }
  }

  circle(x: number, y: number, r: number, s: Shape): void {
    const c = this.ctx;
    c.save();
    c.beginPath();
    c.arc(x, y, Math.max(r, 0), 0, Math.PI * 2);
    this.shape(s);
    c.restore();
  }

  diamond(x: number, y: number, r: number, s: Shape): void {
    const c = this.ctx;
    c.save();
    c.beginPath();
    c.moveTo(x, y - r);
    c.lineTo(x + r, y);
    c.lineTo(x, y + r);
    c.lineTo(x - r, y);
    c.closePath();
    c.lineJoin = "round";
    this.shape(s);
    c.restore();
  }

  text(
    s: string,
    x: number,
    y: number,
    o: { color: string; size: number; align: "left" | "right" | "center"; alpha?: number },
  ): void {
    const c = this.ctx;
    c.save();
    c.globalAlpha = o.alpha ?? 1;
    c.fillStyle = o.color;
    c.font = `${o.size}px ui-monospace, "SF Mono", Menlo, Consolas, monospace`;
    c.textAlign = o.align;
    c.fillText(s, x, y);
    c.restore();
  }

  glow(x: number, y: number, r: number, color: string, alpha: number): void {
    const c = this.ctx;
    c.save();
    const g = c.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, color);
    g.addColorStop(1, "rgba(0,0,0,0)");
    c.globalAlpha = Math.max(0, Math.min(1, alpha));
    c.fillStyle = g;
    c.beginPath();
    c.arc(x, y, r, 0, Math.PI * 2);
    c.fill();
    c.restore();
  }
}

const n2 = (v: number) => String(Math.round(v * 100) / 100);

/** Collects SVG elements; `toString` wraps them in a complete document. */
export class SvgPainter implements Painter {
  private out: string[] = [];
  private defs: string[] = [];
  private gid = 0;

  constructor(
    private width: number,
    private height: number,
    private bg: string,
    private tagPrims = false,
  ) {}

  private esc(s: string) {
    return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(
      /"/g,
      "&quot;",
    );
  }

  beginPrim(prim: EvalPrim): void {
    if (this.tagPrims) {
      this.out.push(
        `<g data-key="${this.esc(prim.key)}" data-name="${this.esc(prim.name ?? "")}">`,
      );
    }
  }

  hitPrim(prim: EvalPrim, view: View): void {
    if (!this.tagPrims) return;
    const x0 = n2(prim.x0 * view.scale + view.tx);
    const y0 = n2(prim.y0 * view.scale + view.ty);
    if (prim.kind === "tau" || prim.kind === "nil") {
      this.out.push(`<circle cx="${x0}" cy="${y0}" r="10" fill="transparent"/>`);
    } else {
      const x1 = n2(prim.x1 * view.scale + view.tx);
      const y1 = n2(prim.y1 * view.scale + view.ty);
      this.out.push(
        `<path d="M${x0} ${y0} L${x1} ${y1}" fill="none" stroke="transparent"` +
          ` stroke-width="14" stroke-linecap="round" pointer-events="stroke"/>`,
      );
    }
  }

  endPrim(): void {
    if (this.tagPrims) this.out.push("</g>");
  }

  polyline(pts: [number, number][], s: Stroke): void {
    const d = pts.map(([x, y], i) => `${i === 0 ? "M" : "L"}${n2(x)} ${n2(y)}`).join(" ");
    const dash = s.dash && s.dash.length ? ` stroke-dasharray="${s.dash.map(n2).join(" ")}"` : "";
    this.out.push(
      `<path d="${d}" fill="none" stroke="${s.color}" stroke-width="${n2(s.width)}"` +
        ` stroke-linecap="${s.cap ?? "round"}" stroke-linejoin="round"` +
        `${dash}${s.alpha !== undefined && s.alpha < 1 ? ` opacity="${n2(s.alpha)}"` : ""}/>`,
    );
  }

  private attrs(s: Shape) {
    return `fill="${s.fill ?? "none"}"` +
      (s.stroke ? ` stroke="${s.stroke}" stroke-width="${n2(s.width ?? 2)}"` : "") +
      (s.alpha !== undefined && s.alpha < 1 ? ` opacity="${n2(s.alpha)}"` : "");
  }

  circle(x: number, y: number, r: number, s: Shape): void {
    this.out.push(
      `<circle cx="${n2(x)}" cy="${n2(y)}" r="${n2(Math.max(r, 0))}" ${this.attrs(s)}/>`,
    );
  }

  diamond(x: number, y: number, r: number, s: Shape): void {
    this.out.push(
      `<path d="M${n2(x)} ${n2(y - r)} L${n2(x + r)} ${n2(y)} L${n2(x)} ${n2(y + r)} L${
        n2(x - r)
      } ${n2(y)} Z"` +
        ` stroke-linejoin="round" ${this.attrs(s)}/>`,
    );
  }

  text(
    s: string,
    x: number,
    y: number,
    o: { color: string; size: number; align: "left" | "right" | "center"; alpha?: number },
  ): void {
    const anchor = o.align === "left" ? "start" : o.align === "right" ? "end" : "middle";
    this.out.push(
      `<text x="${n2(x)}" y="${n2(y)}" font-size="${n2(o.size)}" text-anchor="${anchor}"` +
        ` font-family="ui-monospace, Menlo, Consolas, monospace" fill="${o.color}"` +
        `${o.alpha !== undefined && o.alpha < 1 ? ` opacity="${n2(o.alpha)}"` : ""}>${
          this.esc(s)
        }</text>`,
    );
  }

  glow(x: number, y: number, r: number, color: string, alpha: number): void {
    const id = `g${this.gid++}`;
    this.defs.push(
      `<radialGradient id="${id}"><stop offset="0" stop-color="${color}" stop-opacity="${
        n2(alpha)
      }"/>` +
        `<stop offset="1" stop-color="${color}" stop-opacity="0"/></radialGradient>`,
    );
    this.out.push(`<circle cx="${n2(x)}" cy="${n2(y)}" r="${n2(r)}" fill="url(#${id})"/>`);
  }

  toString(title = "pi-calculus diagram"): string {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${n2(this.width)}" height="${
      n2(this.height)
    }"` +
      ` viewBox="0 0 ${n2(this.width)} ${n2(this.height)}" role="img" aria-label="${
        this.esc(title)
      }">` +
      `<rect width="100%" height="100%" fill="${this.bg}"/>` +
      (this.defs.length ? `<defs>${this.defs.join("")}</defs>` : "") +
      this.out.join("") +
      `</svg>`;
  }
}
