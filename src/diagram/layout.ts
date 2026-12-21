/**
 * Layout: decide *where*, in whole columns and rows, without knowing about pixels.
 *
 * The rules are the ones that make a Tromp diagram readable, and they are all
 * local:
 *
 * - **Each occurrence of a name gets its own column, each action its own row.**
 *   A chain of prefixes steps down and to the right, so nothing needs routing and
 *   a drop can only ever cross a line, never another drop.
 * - **Top-level restrictions and free names live in a band above the agents.**
 *   Lines that do not overlap share a row; narrower lines sit lower, so the drops
 *   of a wide line cross as few lines as possible.
 * - **Agents keep the order the state gives them.** The diagram never re-sorts,
 *   because a layout that reshuffles between steps cannot be animated -- stability
 *   across steps matters more than a slightly shorter line.
 *
 * The output is a map of *slots* keyed by node uid (and `line:<name id>` for the
 * row of a restriction or free-name line). Keeping slots separate from geometry
 * is what lets the animation build an "in place" picture of the next state out of
 * the *previous* state's slots.
 */

import type { Name, Proc, State } from "../core/syntax.ts";
import { freeNames } from "../core/syntax.ts";

export interface Slot {
  col: number;
  row: number;
}

export interface Layout {
  slots: Map<string, Slot>;
  cols: number;
  rows: number;
  /** Rows taken by the band of restrictions and free names above the agents. */
  bandRows: number;
}

export const lineKey = (id: string) => `line:${id}`;

/** Empty columns between two agents, or two branches of a choice. */
export const GAP = 1.5;

function pack(
  lines: { key: string; lo: number; hi: number }[],
): { rowOf: Map<string, number>; count: number } {
  const rowOf = new Map<string, number>();
  const rows: { lo: number; hi: number }[][] = [];
  const sorted = [...lines].sort((a, b) => (a.hi - a.lo) - (b.hi - b.lo) || a.lo - b.lo);
  for (const l of sorted) {
    let r = 0;
    for (;; r++) {
      const row = rows[r] ?? (rows[r] = []);
      if (row.every((o) => l.lo > o.hi + 0.9 || o.lo > l.hi + 0.9)) {
        row.push(l);
        break;
      }
    }
    rowOf.set(l.key, r);
  }
  return { rowOf, count: rows.length };
}

export function layout(s: State): Layout {
  const slots = new Map<string, Slot>();
  const cols = new Map<string, number[]>();
  const occur = (n: Name, col: number) => {
    const l = cols.get(n.id);
    if (l) l.push(col);
    else cols.set(n.id, [col]);
  };

  /** Place `p` with its top-left at (col,row); returns the columns and rows it took. */
  const lay = (p: Proc, col: number, row: number): { w: number; h: number } => {
    switch (p.k) {
      case "nil":
        return { w: 0, h: 0 };
      case "nu": {
        slots.set(lineKey(p.name.id), { col, row });
        const r = lay(p.body, col, row + 1);
        return { w: Math.max(r.w, 1), h: r.h + 1 };
      }
      case "in": {
        slots.set(p.uid, { col, row });
        occur(p.ch, col);
        const r = lay(p.cont, col + 1, row + 1);
        return { w: 1 + r.w, h: 1 + r.h };
      }
      case "out": {
        slots.set(p.uid, { col, row });
        occur(p.ch, col);
        occur(p.val, col + 1);
        const r = lay(p.cont, col + 2, row + 1);
        return { w: 2 + r.w, h: 1 + r.h };
      }
      case "tau": {
        slots.set(p.uid, { col, row });
        const r = lay(p.cont, col + 1, row + 1);
        return { w: 1 + r.w, h: 1 + r.h };
      }
      case "par": {
        let x = col;
        let h = 0;
        let first = true;
        for (const kid of p.kids) {
          if (kid.k === "nil") continue;
          if (!first) x += GAP;
          first = false;
          const r = lay(kid, x, row);
          x += r.w;
          h = Math.max(h, r.h);
        }
        return { w: x - col, h };
      }
      case "sum": {
        slots.set(p.uid, { col, row });
        let x = col;
        let h = 0;
        p.branches.forEach((b, i) => {
          if (i > 0) x += GAP;
          const r = lay(b, x, row + 1);
          x += r.w;
          h = Math.max(h, r.h);
        });
        return { w: x - col, h: Math.max(h, 1) + 1 };
      }
    }
  };

  let x = 0;
  let height = 0;
  s.agents.forEach((a, i) => {
    if (i > 0) x += GAP;
    const r = lay(a, x, 0);
    x += r.w;
    height = Math.max(height, r.h);
  });
  const width = Math.max(x, 1);

  // Restrictions and free names, above the agents.
  const extent = (n: Name, key: string) => {
    const cs = cols.get(n.id) ?? [0];
    return { key, lo: Math.min(...cs), hi: Math.max(...cs) };
  };
  const free = pack(freeNames(s).map((n) => extent(n, n.id)));
  const bound = pack(s.nus.map((n) => extent(n, n.id)));
  const bandRows = free.count + bound.count;

  for (const slot of slots.values()) slot.row += bandRows;
  for (const n of freeNames(s)) {
    const r = free.rowOf.get(n.id) as number;
    slots.set(lineKey(n.id), {
      col: Math.min(...(cols.get(n.id) ?? [0])),
      row: free.count - 1 - r,
    });
  }
  for (const n of s.nus) {
    const r = bound.rowOf.get(n.id) as number;
    slots.set(lineKey(n.id), {
      col: Math.min(...(cols.get(n.id) ?? [0])),
      row: free.count + bound.count - 1 - r,
    });
  }

  return { slots, cols: width, rows: Math.max(bandRows + height, 1), bandRows };
}
