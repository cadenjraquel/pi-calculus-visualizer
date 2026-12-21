/**
 * The timeline: every state visited so far, and the transitions between them,
 * laid end to end on one clock.
 *
 * It is a model with no DOM and no clock of its own -- `frameAt(t)` is a pure
 * lookup -- so the player, the scrubber, step-back and the tests all share it.
 * Going back is not a special feature: a frame at time `t` is the same thing
 * whether `t` got there by counting up or down.
 */

import { canonical, hashString } from "../core/hash.ts";
import { findRedexes, printState, type Redex, stepAllStages } from "../core/reduce.ts";
import type { State } from "../core/syntax.ts";
import { type Layout, layout } from "./layout.ts";
import { buildScene, type Scene } from "./scene.ts";
import {
  buildFire,
  buildUnfold,
  type EvalPrim,
  evaluate,
  type Frame,
  type Transition,
} from "./transition.ts";

export interface Rec {
  state: State;
  layout: Layout;
  scene: Scene;
  kind: "start" | "unfold" | "fire";
  /** Time at which this state is fully drawn and at rest. */
  time: number;
  text: string;
  /** Which user-level step produced it (0 for the start). */
  move: number;
  redexes: Redex[];
  /**
   * What was fired from here, if the timeline continues past it: the ids of the
   * redexes, sorted and joined by spaces (one redex is just its id).
   */
  chosen?: string;
  /** The ids of the redexes that were fired from here. */
  chosenIds?: string[];
  /** How many interactions the move that produced this record fired (0 for the start). */
  fired: number;
  /** Hash of the canonical form of `state` (see `core/hash.ts`). */
  hash: string;
  /** The canonical form itself, to rule out a hash collision. */
  canon: string;
  /**
   * Set when this state is one the run has already been in: the index of the
   * earlier resting state it equals. Such a record is the end of the timeline and
   * is drawn identically to its twin, so the clock wraps from here to there
   * instead of the run growing identical steps. It has no redexes of its own.
   */
  loopTo?: number;
}

export interface Seg {
  tr: Transition;
  t0: number;
  t1: number;
  /** Rec index this segment starts from and (once it and its siblings finish) reaches. */
  from: number;
  to: number;
  move: number;
}

export interface Sample {
  frame: Frame;
  caption: string;
  seg: Seg | null;
  /** Index of the latest state fully reached at this time. */
  state: number;
  /** Is the picture at rest on a state? */
  resting: boolean;
}

export function staticFrame(scene: Scene): Frame {
  const prims: EvalPrim[] = scene.prims.map((p) => ({ ...p, alpha: 1, hot: 0, carry: 0 }));
  return { prims, pulses: [], bounds: scene.bounds };
}

export const MAX_STATES = 4000;
/** A run is not extended past this many records (see `Timeline.stopReason`). */
export const MAX_RECS = 3500;
/**
 * A run is not extended from a state with more top-level agents than this: a
 * program that doubles its agents every step (all at once, `!a(x).(a<x>.0 | a<x>.0)`)
 * would otherwise lay out and hash ever larger states until the page froze.
 */
export const MAX_AGENTS = 200;

export class Timeline {
  recs: Rec[] = [];
  segs: Seg[] = [];
  /** hash -> resting records (start/fire) with that hash. Unfold states are never matched. */
  private seen = new Map<string, number[]>();
  /** Indices of resting records, in time order: the binary-search spine of `restingAtOrBefore`. */
  private restingIdx: number[] = [];
  /** Bumped by every mutation (fire, truncate), so memoized lookups detect change cheaply. */
  private version = 0;
  private sampleMemo: { version: number; t: number; sample: Sample } | null = null;

  constructor(initial: State) {
    const l = layout(initial);
    const canon = canonical(initial);
    const hash = hashString(canon);
    this.recs.push({
      state: initial,
      layout: l,
      scene: buildScene(initial, l.slots),
      kind: "start",
      time: 0,
      text: printState(initial),
      move: 0,
      redexes: findRedexes(initial),
      fired: 0,
      hash,
      canon,
    });
    this.seen.set(hash, [0]);
    this.restingIdx.push(0);
  }

  /** The earlier state the run has looped back to, if the timeline ends in a repeat. */
  get loopTo(): number | null {
    return (this.recs[this.recs.length - 1] as Rec).loopTo ?? null;
  }

  /**
   * Why the run cannot be extended past its last state although it could still
   * fire: "steps" (too many records) or "growth" (too many agents). `null` when
   * nothing is in the way, or when the run simply has nothing left to fire.
   */
  get stopReason(): "steps" | "growth" | null {
    const last = this.recs[this.recs.length - 1] as Rec;
    if (last.loopTo !== undefined || last.redexes.length === 0) return null;
    if (this.recs.length > MAX_RECS) return "steps";
    return last.state.agents.length > MAX_AGENTS ? "growth" : null;
  }

  /** Time at which the clock should resume when it runs off the end of a looping timeline. */
  get loopTime(): number | null {
    const i = this.loopTo;
    return i === null ? null : (this.recs[i] as Rec).time;
  }

  /** Every state hash so far, in order. */
  get hashes(): string[] {
    return this.recs.map((r) => r.hash);
  }

  private find(hash: string, canon: string): number | undefined {
    return this.seen.get(hash)?.find((i) => (this.recs[i] as Rec).canon === canon);
  }

  get total(): number {
    return this.segs.length ? (this.segs[this.segs.length - 1] as Seg).t1 : 0;
  }

  get moves(): number {
    return (this.recs[this.recs.length - 1] as Rec).move;
  }

  /** Drop everything after state `idx`. */
  truncate(idx: number): void {
    this.version++;
    this.recs.length = idx + 1;
    this.segs = this.segs.filter((s) => s.to <= idx);
    this.restingIdx = this.restingIdx.filter((i) => i <= idx);
    delete (this.recs[idx] as Rec).chosen;
    delete (this.recs[idx] as Rec).chosenIds;
    for (const [h, list] of this.seen) {
      const keep = list.filter((i) => i <= idx);
      if (keep.length === 0) this.seen.delete(h);
      else this.seen.set(h, keep);
    }
  }

  /** Fire `redex` from state `idx` (which must be a resting start/fire state). */
  fire(idx: number, redex: Redex): number {
    return this.fireAll(idx, [redex]);
  }

  /**
   * Fire pairwise non-conflicting `redexes` from state `idx` as one move: one
   * unfold segment if any of them is replicated, then one fire segment in which
   * they all happen. Returns the time at which the move starts.
   */
  fireAll(idx: number, redexes: readonly Redex[]): number {
    const from = this.recs[idx] as Rec;
    if (from.loopTo !== undefined) return from.time;
    // The set is a set: whatever order it arrives in, it is fired in the order
    // `findRedexes` listed it, so replicas are placed (and states hashed) alike.
    const rank = (r: Redex) => {
      const i = from.redexes.findIndex((x) => x.id === r.id);
      return i < 0 ? from.redexes.length : i;
    };
    const ordered = redexes.filter((r, i) => redexes.findIndex((x) => x.id === r.id) === i)
      .sort((a, b) => rank(a) - rank(b));
    const chosenIds = ordered.map((r) => r.id);
    const key = [...chosenIds].sort().join(" ");
    if (from.chosen === key) return from.time;
    const stages = stepAllStages(from.state, ordered);
    this.version++;
    if (idx < this.recs.length - 1) this.truncate(idx);
    const move = from.move + 1;
    const startTime = this.total;
    let t = startTime;
    let cur = idx;
    for (const stage of stages) {
      const prev = this.recs[cur] as Rec;
      const after = layout(stage.after);
      const built = stage.kind === "unfold"
        ? buildUnfold(stage, prev.scene, after)
        : buildFire(stage, prev.layout, prev.scene, after);
      const next = this.recs.length;
      for (const tr of built.transitions) {
        this.segs.push({ tr, t0: t, t1: t + tr.duration, from: cur, to: next, move });
        t += tr.duration;
      }
      const resting = stage.kind !== "unfold";
      const canon = canonical(stage.after);
      const hash = hashString(canon);
      const twin = resting ? this.find(hash, canon) : undefined;
      this.recs.push({
        state: stage.after,
        layout: after,
        scene: built.after,
        kind: stage.kind === "unfold" ? "unfold" : "fire",
        time: t,
        text: printState(stage.after),
        move,
        fired: ordered.length,
        redexes: resting && twin === undefined ? findRedexes(stage.after) : [],
        hash,
        canon,
        ...(twin === undefined ? {} : { loopTo: twin }),
      });
      if (resting && twin === undefined) this.seen.set(hash, [...this.seen.get(hash) ?? [], next]);
      if (resting) this.restingIdx.push(next);
      cur = next;
    }
    // Only a move that was built in full is recorded as taken.
    from.chosen = key;
    from.chosenIds = chosenIds;
    return startTime;
  }

  /** Time at which the last state of move `m` is at rest. */
  moveEnd(m: number): number {
    for (let i = this.recs.length - 1; i >= 0; i--) {
      if ((this.recs[i] as Rec).move === m && (this.recs[i] as Rec).kind !== "unfold") {
        return (this.recs[i] as Rec).time;
      }
    }
    return 0;
  }

  /** Latest state index fully reached at `t`. Record times are nondecreasing, so binary search. */
  stateAt(t: number): number {
    const recs = this.recs;
    let lo = 0;
    let hi = recs.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if ((recs[mid] as Rec).time <= t + 0.5) lo = mid + 1;
      else hi = mid;
    }
    return Math.max(lo - 1, 0);
  }

  /** The nearest resting start/fire state at or before `t`. */
  restingAtOrBefore(t: number): number {
    const list = this.restingIdx;
    let lo = 0;
    let hi = list.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if ((this.recs[list[mid] as number] as Rec).time <= t + 0.5) lo = mid + 1;
      else hi = mid;
    }
    return list[Math.max(lo - 1, 0)] ?? 0;
  }

  /**
   * The picture at clock position `t`, memoized: the player re-samples the same
   * frame every idle draw, so a hit returns the very same object. The key is the
   * clamped time plus `version` -- fire, truncate and any other mutation bump it.
   */
  sample(t: number): Sample {
    const tt = Math.max(0, Math.min(t, this.total));
    const m = this.sampleMemo;
    if (m !== null && m.version === this.version && m.t === tt) return m.sample;
    const sample = this.computeSample(tt);
    this.sampleMemo = { version: this.version, t: tt, sample };
    return sample;
  }

  private computeSample(tt: number): Sample {
    const seg = this.segs.find((s) => tt >= s.t0 && tt < s.t1);
    const state = this.stateAt(tt);
    if (!seg) {
      const r = this.recs[state] as Rec;
      return { frame: staticFrame(r.scene), caption: "", seg: null, state, resting: true };
    }
    const p = (tt - seg.t0) / (seg.t1 - seg.t0);
    const caption = seg.tr.captions.find((c) => p >= c.p0 && p < c.p1)?.text ?? "";
    return { frame: evaluate(seg.tr, p), caption, seg, state, resting: false };
  }
}
