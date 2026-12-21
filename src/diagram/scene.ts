/**
 * Scene: a state plus a set of slots, turned into the primitives that get drawn.
 *
 * A primitive is a single stroke -- a drop, a line, a link, a diamond -- with a
 * **key that means the same thing in every state**: drops are keyed by the node
 * occurrence they belong to, binder lines by the name they bind, links and hooks
 * by the node that is one. That stable key is the whole animation system: two
 * scenes are "the same picture, changed" exactly to the extent their keys match.
 */

import type { Name, Proc, State } from "../core/syntax.ts";
import { freeNames } from "../core/syntax.ts";
import { lineKey, type Slot } from "./layout.ts";

export const COL = 36;
export const ROW = 42;
/** How far a line sticks out past its outermost drop. */
export const OVERHANG = 11;

export type PrimKind = "drop" | "line" | "link" | "tau" | "rail" | "stem" | "nil";
export type LineStyle = "nu" | "free" | "hook";

export interface Prim {
  key: string;
  kind: PrimKind;
  /**
   * Geometry. A drop or stem is vertical (`x0 === x1`, `y0` top to `y1` bottom);
   * a line, link or rail is horizontal (`y0 === y1`); a tau or nil sits at (x0,y0).
   */
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  line?: LineStyle;
  rep: boolean;
  /** Id of the name this stroke is a line for, or a use of. Drives "follow this name". */
  name?: string;
  label?: string;
  /** For a drop: the key of the line it hangs from. */
  binder?: string;
}

export interface Bounds {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface Scene {
  prims: Prim[];
  byKey: Map<string, Prim>;
  bounds: Bounds;
}

interface Binder {
  key: string;
  name: Name;
  style: LineStyle;
  y: number;
  /** Hook only: the column where the channel turns the corner. */
  cornerX: number;
  drops: Prim[];
  /** Column to centre an unused line on. */
  fallbackX: number;
}

export function buildScene(state: State, slots: Map<string, Slot>): Scene {
  const slot = (key: string): Slot => slots.get(key) ?? { col: 0, row: 0 };
  const binders = new Map<string, Binder>();
  const addBinder = (name: Name, style: LineStyle, y: number, cornerX = 0) => {
    const s = slots.get(lineKey(name.id));
    binders.set(name.id, {
      key: lineKey(name.id),
      name,
      style,
      y,
      cornerX,
      drops: [],
      fallbackX: (s?.col ?? 0) * COL,
    });
  };

  for (const n of freeNames(state)) addBinder(n, "free", slot(lineKey(n.id)).row * ROW);
  for (const n of state.nus) addBinder(n, "nu", slot(lineKey(n.id)).row * ROW);
  const collect = (p: Proc) => {
    if (p.k === "nu") addBinder(p.name, "nu", slot(lineKey(p.name.id)).row * ROW);
    else if (p.k === "in") {
      const s = slot(p.uid);
      addBinder(p.arg, "hook", s.row * ROW, s.col * COL);
    }
    kids(p).forEach(collect);
  };
  state.agents.forEach(collect);

  const prims: Prim[] = [];
  const push = (p: Prim) => {
    prims.push(p);
    return p;
  };

  const drop = (uid: string, part: "ch" | "val", name: Name, col: number, row: number) => {
    const b = binders.get(name.id);
    const y1 = row * ROW;
    const p = push({
      key: `${uid}:${part}`,
      kind: "drop",
      x0: col * COL,
      x1: col * COL,
      y0: Math.min(b?.y ?? 0, y1),
      y1,
      rep: false,
      name: name.id,
      label: name.label,
      binder: b?.key,
    });
    b?.drops.push(p);
  };

  const place = (p: Proc) => {
    switch (p.k) {
      case "out": {
        const s = slot(p.uid);
        drop(p.uid, "ch", p.ch, s.col, s.row);
        drop(p.uid, "val", p.val, s.col + 1, s.row);
        push({
          key: `${p.uid}:link`,
          kind: "link",
          x0: s.col * COL,
          x1: (s.col + 1) * COL,
          y0: s.row * ROW,
          y1: s.row * ROW,
          rep: p.rep,
        });
        break;
      }
      case "in": {
        const s = slot(p.uid);
        drop(p.uid, "ch", p.ch, s.col, s.row);
        break;
      }
      case "tau": {
        const s = slot(p.uid);
        push({
          key: `${p.uid}:tau`,
          kind: "tau",
          x0: s.col * COL,
          x1: s.col * COL,
          y0: s.row * ROW,
          y1: s.row * ROW,
          rep: p.rep,
        });
        break;
      }
      case "sum": {
        const s = slot(p.uid);
        const xs = p.branches.map((b) => slot(b.uid).col * COL - COL / 2 + 7);
        push({
          key: `${p.uid}:rail`,
          kind: "rail",
          x0: xs[0] as number,
          x1: xs[xs.length - 1] as number,
          y0: s.row * ROW,
          y1: s.row * ROW,
          rep: false,
        });
        p.branches.forEach((b, i) =>
          push({
            key: `${b.uid}:stem`,
            kind: "stem",
            x0: xs[i] as number,
            x1: xs[i] as number,
            y0: s.row * ROW,
            y1: s.row * ROW + ROW * 0.55,
            rep: false,
          })
        );
        break;
      }
      default:
        break;
    }
    kids(p).forEach(place);
  };
  state.agents.forEach(place);

  for (const b of binders.values()) {
    const xs = b.drops.map((d) => d.x0);
    let x0: number;
    let x1: number;
    if (b.style === "hook") {
      x0 = b.cornerX;
      x1 = Math.max(x0 + COL * 0.85, (xs.length ? Math.max(...xs) : 0) + OVERHANG);
    } else if (xs.length) {
      x0 = Math.min(...xs) - OVERHANG;
      x1 = Math.max(...xs) + OVERHANG;
    } else {
      x0 = b.fallbackX - 13;
      x1 = b.fallbackX + 13;
    }
    const hookRep = b.style === "hook" && hookIsRep(state, b.name);
    push({
      key: b.key,
      kind: "line",
      x0,
      x1,
      y0: b.y,
      y1: b.y,
      line: b.style,
      rep: hookRep,
      name: b.name.id,
      label: b.name.label,
    });
  }

  if (prims.length === 0) {
    push({ key: "empty", kind: "nil", x0: 0, y0: 0, x1: 0, y1: 0, rep: false });
  }
  return finish(prims);
}

function hookIsRep(state: State, arg: Name): boolean {
  let rep = false;
  const go = (p: Proc) => {
    if (p.k === "in" && p.arg.id === arg.id) rep = p.rep;
    kids(p).forEach(go);
  };
  state.agents.forEach(go);
  return rep;
}

function kids(p: Proc): readonly Proc[] {
  switch (p.k) {
    case "nil":
      return [];
    case "out":
    case "in":
    case "tau":
      return [p.cont];
    case "par":
      return p.kids;
    case "sum":
      return p.branches;
    case "nu":
      return [p.body];
  }
}

export function boundsOf(prims: readonly Prim[]): Bounds {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const p of prims) {
    // Lids stick up, diamonds stick out, labels sit to the left of a line.
    const padX = p.kind === "line" ? 26 : 8;
    const padTop = p.kind === "line" ? 9 : 8;
    x0 = Math.min(x0, p.x0 - padX);
    x1 = Math.max(x1, p.x1 + 8);
    y0 = Math.min(y0, p.y0 - padTop);
    y1 = Math.max(y1, p.y1 + 8);
  }
  return { x0, y0, x1, y1 };
}

export function finish(prims: Prim[]): Scene {
  return {
    prims,
    byKey: new Map(prims.map((p) => [p.key, p])),
    bounds: boundsOf(prims),
  };
}

export function unionBounds(a: Bounds, b: Bounds): Bounds {
  return {
    x0: Math.min(a.x0, b.x0),
    y0: Math.min(a.y0, b.y0),
    x1: Math.max(a.x1, b.x1),
    y1: Math.max(a.y1, b.y1),
  };
}
