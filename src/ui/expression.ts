/** Typeset syntax with occurrence identities shared with the diagram.
 * Pure layouts and clock-driven evaluation: no CSS transition queues, even on reverse/seek.
 */
import type { Name, Proc, State } from "../core/syntax.ts";
import { ease } from "../diagram/transition.ts";
import type { Frame, TransitionKind } from "../diagram/transition.ts";

export interface Token {
  key: string;
  text: string;
  name?: string;
  strokes: string[];
  italic: boolean;
  bar: boolean;
  x: number;
  width: number;
}
export interface Expression {
  tokens: Token[];
  width: number;
}
export interface TokenFrame extends Token {
  y: number;
  alpha: number;
  previous?: string;
  replacement: number;
  hot: number;
  carry: number;
}
export type Measure = (text: string, italic: boolean) => number;

/** A single unbroken mathematical expression; scroll rather than shrink or wrap mid-animation. */
export function typeset(state: State, measure: Measure): Expression {
  const tokens: Token[] = [];
  let x = 16;
  const add = (key: string, text: string, strokes: string[] = [], name?: Name, bar = false) => {
    const width = Math.max(5, measure(text, !!name)) + 8;
    tokens.push({ key, text, name: name?.id, strokes, italic: !!name, bar, x, width });
    x += width;
  };
  const binder = (n: Name) => {
    add(`binder:${n.id}`, `ν${n.label}`, [`line:${n.id}`], n);
  };
  const go = (p: Proc) => {
    const mark = (part: string, text: string, strokes: string[] = []) =>
      add(`${p.uid}:${part}`, text, strokes);
    const group = (q: Proc) => {
      const parens = q.k === "par" || q.k === "sum" || q.k === "nu";
      if (parens) add(`${q.uid}:open`, "(");
      go(q);
      if (parens) add(`${q.uid}:close`, ")");
    };
    switch (p.k) {
      case "nil":
        mark("nil", "0", ["empty"]);
        break;
      case "out":
      case "in": {
        const action = p.k === "out" ? `${p.uid}:link` : `${p.uid}:ch`;
        if (p.rep) mark("rep", "!", [action]);
        add(
          `${p.uid}:ch`,
          p.ch.label,
          [`${p.uid}:ch`, `${p.uid}:stem`, ...(p.k === "out" ? [action] : [])],
          p.ch,
          p.k === "out",
        );
        mark("left", p.k === "out" ? "⟨" : "(", [action]);
        const n = p.k === "out" ? p.val : p.arg;
        add(`${p.uid}:value`, n.label, [p.k === "out" ? `${p.uid}:val` : `line:${n.id}`], n);
        mark("right", p.k === "out" ? "⟩" : ")", [action]);
        mark("dot", "·", [action]);
        group(p.cont);
        break;
      }
      case "tau":
        if (p.rep) mark("rep", "!", [`${p.uid}:tau`]);
        mark("tau", "τ", [`${p.uid}:tau`, `${p.uid}:stem`]);
        mark("dot", "·", [`${p.uid}:tau`]);
        group(p.cont);
        break;
      case "nu":
        binder(p.name);
        group(p.body);
        break;
      case "par":
        p.kids.forEach((q, i) => {
          if (i) add(`${q.uid}:parallel`, "∣");
          group(q);
        });
        break;
      case "sum":
        p.branches.forEach((q, i) => {
          if (i) add(`${q.uid}:plus`, "+", [`${p.uid}:rail`, `${q.uid}:stem`]);
          go(q);
        });
        break;
    }
  };
  state.nus.forEach(binder);
  if (state.nus.length) add("scope:open", "(");
  state.agents.forEach((p, i) => {
    if (i) add(`${p.uid}:parallel`, "∣");
    const grouped = p.k === "sum";
    if (grouped) add(`${p.uid}:open`, "(");
    go(p);
    if (grouped) add(`${p.uid}:close`, ")");
  });
  if (!state.agents.length) add("state:nil", "0", ["empty"]);
  if (state.nus.length) add("scope:close", ")");
  return { tokens, width: x + 16 };
}

/** Clock mapping for one segment, shared by the live pane and the exports so the
 * syntax animates identically: fire holds the text in place, the settle moves it,
 * and substitution follows the diagram's window independently of the motion.
 */
export function expressionProgress(
  kind: TransitionKind,
  p: number,
): { progress: number; change: number } {
  return {
    progress: kind === "unfold" ? p : kind === "settle" ? 0.32 + 0.68 * p : 0.32,
    change: kind === "settle" ? 1 : p,
  };
}

/** Fade removals, slide survivors, then reveal additions. Reordered binders travel above the text.
 * `change` follows the diagram's substitution window independently of the gap-closing motion.
 */
export function expressionFrame(
  before: Expression,
  after: Expression,
  progress: number,
  change = progress,
): TokenFrame[] {
  const a = new Map(before.tokens.map((t) => [t.key, t]));
  const b = new Map(after.tokens.map((t) => [t.key, t]));
  const move = ease((progress - 0.32) / 0.48);
  const incoming = ease((progress - 0.8) / 0.2);
  const outgoing = 1 - ease((change - 0.36) / 0.44);
  const replacement = ease((change - 0.36) / 0.36);
  // Make room *before* revealing a wider received name, rather than painting it over neighbours.
  const room = ease((change - 0.24) / 0.12);
  const shifts = new Map<string, number>();
  let extra = 0;
  for (const old of before.tokens) {
    shifts.set(old.key, extra);
    const next = b.get(old.key);
    if (next) extra += Math.max(0, next.width - old.width);
  }
  return [...new Set([...a.keys(), ...b.keys()])].map((key) => {
    const old = a.get(key);
    const next = b.get(key);
    const token = next ?? old!;
    const start = old ? old.x + (shifts.get(key) ?? 0) * room : token.x;
    const reserved = old && next
      ? old.width + Math.max(0, next.width - old.width) * room
      : token.width;
    const width = old && next ? reserved + (next.width - reserved) * move : token.width;
    const lifted = old && next && key.startsWith("binder:") && Math.abs(old.x - next.x) > 1;
    return {
      ...token,
      name: old && next && old.name !== next.name && replacement < 0.5 ? old.name : token.name,
      x: old && next
        ? start + (next.x - start) * (lifted ? ease((progress - 0.42) / 0.28) : move)
        : start,
      width,
      // Lift completely before crossing other symbols, then land after crossing.
      y: 66 - (lifted ? 36 * (ease((progress - 0.32) / 0.1) - ease((progress - 0.7) / 0.1)) : 0),
      alpha: old && next ? 1 : next ? incoming : outgoing,
      previous: old && next && old.text !== next.text ? old.text : undefined,
      replacement,
      hot: 0,
      carry: 0,
    };
  });
}

/** Exact occurrences get the stroke's colors; name focus follows binding identity. */
export function linkHighlights(tokens: TokenFrame[], diagram: Frame): TokenFrame[] {
  const by = new Map(diagram.prims.map((p) => [p.key, p]));
  return tokens.map((t) => {
    let hot = 0, carry = 0;
    for (const key of t.strokes) {
      const p = by.get(key);
      if (p) {
        hot = Math.max(hot, p.hot);
        carry = Math.max(carry, p.carry);
      }
    }
    return { ...t, hot, carry };
  });
}

const NS = "http://www.w3.org/2000/svg";
interface Glyph {
  g: SVGGElement;
  old: SVGTextElement;
  text: SVGTextElement;
  bar: SVGLineElement;
  bg: SVGRectElement;
}

/** Persistent DOM nodes. Only attributes change per frame; text is never parsed as HTML. */
export class ExpressionView {
  private glyphs = new Map<string, Glyph>();
  private extent = 0;
  private active: string | null = null;
  private cache = new WeakMap<State, Expression>();
  private measureContext = document.createElement("canvas").getContext("2d")!;
  name: string | null = null;
  strokes: string[] = [];
  constructor(private svg: SVGSVGElement) {
    const clear = () => {
      this.active = null;
      this.name = null;
      this.strokes = [];
    };
    svg.addEventListener("pointerleave", clear);
    svg.addEventListener("focusout", clear);
  }
  layout(state: State): Expression {
    let out = this.cache.get(state);
    if (!out) {
      out = typeset(state, (text, italic) => {
        this.measureContext.font = `${
          italic ? "italic " : ""
        }24px Georgia, 'Times New Roman', serif`;
        return this.measureContext.measureText(text).width;
      });
      this.cache.set(state, out);
    }
    return out;
  }
  reset() {
    this.active = null;
    this.name = null;
    this.strokes = [];
    this.cache = new WeakMap();
    this.svg.replaceChildren();
    this.glyphs.clear();
    this.extent = 0;
  }
  render(
    tokens: TokenFrame[],
    width: number,
    focus: string | null,
    ready: Set<string>,
    lit: Set<string>,
  ) {
    // Keep the scroll range stable when a term shrinks; never clamp the user's scroll mid-step.
    this.extent = Math.max(this.extent, width);
    this.svg.setAttribute("width", String(this.extent));
    this.svg.setAttribute("viewBox", `0 0 ${this.extent} 92`);
    const seen = new Set<string>();
    for (const t of tokens) {
      seen.add(t.key);
      let glyph = this.glyphs.get(t.key);
      if (!glyph) {
        const make = <K extends keyof SVGElementTagNameMap>(tag: K) =>
          document.createElementNS(NS, tag);
        const g = make("g"),
          bg = make("rect"),
          old = make("text"),
          text = make("text"),
          bar = make("line");
        g.dataset.key = t.key;
        g.append(bg, old, text, bar);
        bg.setAttribute("y", "-29");
        bg.setAttribute("height", "37");
        bg.setAttribute("rx", "5");
        bar.setAttribute("y1", "-23");
        bar.setAttribute("y2", "-23");
        bar.setAttribute("stroke-width", "1.4");
        this.svg.append(g);
        glyph = { g, bg, old, text, bar };
        this.glyphs.set(t.key, glyph);
      }
      const { g, bg, old, text, bar } = glyph;
      const follow = () => {
        this.active = t.key;
        this.name = t.name ?? null;
        this.strokes = t.strokes;
      };
      if (this.active === t.key) {
        if (t.alpha > 0.1) follow();
        else {
          this.active = null;
          this.name = null;
          this.strokes = [];
        }
      }
      g.onpointerenter = follow;
      g.onfocus = follow;
      const interactive = !!t.name || t.strokes.length > 0;
      g.setAttribute("tabindex", interactive && t.alpha > 0.5 ? "0" : "-1");
      g.setAttribute("aria-label", t.bar ? `output on ${t.text}` : t.text);
      g.dataset.name = t.name ?? "";
      g.dataset.strokes = t.strokes.join(" ");
      g.setAttribute("transform", `translate(${t.x},${t.y})`);
      const focused = focus !== null && t.name === focus;
      const selected = t.strokes.some((key) => lit.has(key));
      const isReady = t.strokes.some((key) => ready.has(key));
      g.style.opacity = String(t.alpha * (focus !== null && !focused ? 0.3 : 1));
      // CSS color-mix tracks fractional glows exactly without frame-to-frame color jumps.
      const base = focused ? "var(--focus)" : selected || isReady ? "var(--ready)" : "var(--ink)";
      const hot = `color-mix(in srgb, var(--hot) ${t.hot * 100}%, ${base})`;
      const color = `color-mix(in srgb, var(--carry) ${t.carry * 100}%, ${hot})`;
      g.style.color = color;
      bg.setAttribute("width", String(Math.max(t.width - 3, 2)));
      bg.style.fill = "currentColor";
      bg.style.opacity = String(
        Math.max(t.hot, t.carry, focused ? 1 : 0, selected ? 1 : isReady ? 0.5 : 0) * 0.12,
      );
      for (const el of [text, old]) {
        el.setAttribute("x", "3");
        el.setAttribute("font-style", t.italic ? "italic" : "normal");
        el.style.fill = "currentColor";
      }
      if (text.textContent !== t.text) text.textContent = t.text;
      if (old.textContent !== (t.previous ?? "")) old.textContent = t.previous ?? "";
      text.style.opacity = String(t.previous ? t.replacement : 1);
      old.style.opacity = String(t.previous ? 1 - t.replacement : 0);
      bar.setAttribute("x1", "3");
      bar.setAttribute("x2", String(Math.max(4, t.width - 6)));
      bar.style.stroke = "currentColor";
      bar.style.opacity = t.bar ? "1" : "0";
    }
    for (const [key, glyph] of this.glyphs) {
      if (!seen.has(key)) {
        glyph.g.remove();
        this.glyphs.delete(key);
        if (this.active === key) {
          this.active = null;
          this.name = null;
          this.strokes = [];
        }
      }
    }
  }
}
