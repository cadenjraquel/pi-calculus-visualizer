/**
 * Transitions: how one scene becomes another, as data.
 *
 * A transition is two scenes plus a *choreography*: per-stroke time windows, glow
 * curves and travelling pulses. Nothing here runs a clock. `evaluate(tr, p)` is a
 * pure function of progress `p ∈ [0,1]`, so the same code plays forwards, plays
 * backwards, and scrubs -- reversing a reduction is just decreasing `p`.
 *
 * A reduction step is built as two transitions, and the split is the important
 * part:
 *
 *   A ──fire──▶ M ──settle──▶ B
 *
 * `B` is the next state drawn properly. `M` is the next state drawn with the
 * *previous* state's slots: same places, nothing moved. So the `fire` transition
 * contains only what the rule does (the prefixes let go, the received name's
 * uses are re-hung on the sent name, a dead restriction goes out) and the `settle`
 * transition contains only the tidy-up (what was below slides up into the space
 * that freed). Doing both at once makes it impossible to see either.
 */

import { headsOfRedex, origin } from "../core/reduce.ts";
import type { Redex, Stage } from "../core/reduce.ts";
import type { State } from "../core/syntax.ts";
import { type Layout, layout, lineKey } from "./layout.ts";
import { type Bounds, buildScene, type Prim, type Scene, unionBounds } from "./scene.ts";

export interface EvalPrim extends Prim {
  alpha: number;
  /** 0..1 amount of the "interaction" color. */
  hot: number;
  /** 0..1 amount of the "value in transit" color. */
  carry: number;
  /** A drop being re-hung: the extra stretch, growing down from the new binder. */
  grow?: { y0: number; y1: number };
  /** A τ going out: 0..1 expansion. */
  pop?: number;
}

export interface Pulse {
  x: number;
  y: number;
  alpha: number;
  color: "hot" | "carry";
  /** Older points first; `a` is how bright that part of the tail is. */
  trail: { x: number; y: number; a: number }[];
}

export interface Frame {
  prims: EvalPrim[];
  pulses: Pulse[];
  bounds: Bounds;
}

interface Glow {
  keys: string[];
  t0: number;
  t1: number;
  rise: number;
  fall: number;
  color: "hot" | "carry";
}

interface PulsePath {
  pts: [number, number][];
  t0: number;
  t1: number;
  color: "hot" | "carry";
}

export interface Caption {
  p0: number;
  p1: number;
  text: string;
}

export type TransitionKind = "fire" | "settle" | "unfold" | "tau";

export interface Transition {
  kind: TransitionKind;
  from: Scene;
  to: Scene;
  /** Milliseconds at 1x. */
  duration: number;
  windows: Map<string, [number, number]>;
  /** Enter key -> key in `from` to emerge from. */
  spawn: Map<string, string>;
  /** Exit keys that are being *used up*, as opposed to discarded. */
  consumed: Set<string>;
  glows: Glow[];
  pulses: PulsePath[];
  captions: Caption[];
  cam: [Bounds, Bounds];
}

// --- math -----------------------------------------------------------------------

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
export const ease = (t: number) => {
  const x = clamp01(t);
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
};
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const smooth = (x: number) => {
  const t = clamp01(x);
  return t * t * (3 - 2 * t);
};

function lerpBounds(a: Bounds, b: Bounds, t: number): Bounds {
  return {
    x0: lerp(a.x0, b.x0, t),
    y0: lerp(a.y0, b.y0, t),
    x1: lerp(a.x1, b.x1, t),
    y1: lerp(a.y1, b.y1, t),
  };
}

/** What a stroke shrinks to when it is used up, or grows from when it appears. */
function collapsed(a: Prim): Prim {
  switch (a.kind) {
    case "drop":
    case "stem":
      return { ...a, y1: a.y0 };
    case "line":
    case "rail": {
      if (a.line === "hook") return { ...a, x1: a.x0 };
      const c = (a.x0 + a.x1) / 2;
      return { ...a, x0: c, x1: c };
    }
    case "link":
      return { ...a, x1: a.x0 };
    default:
      return a;
  }
}

function mix(a: Prim, b: Prim, t: number): Prim {
  return {
    ...b,
    x0: lerp(a.x0, b.x0, t),
    y0: lerp(a.y0, b.y0, t),
    x1: lerp(a.x1, b.x1, t),
    y1: lerp(a.y1, b.y1, t),
  };
}

// --- evaluation -----------------------------------------------------------------

function glowAt(tr: Transition, key: string, p: number): { hot: number; carry: number } {
  let hot = 0;
  let carry = 0;
  for (const g of tr.glows) {
    if (!g.keys.includes(key)) continue;
    const v = Math.min(smooth((p - g.t0) / g.rise), 1 - smooth((p - (g.t1 - g.fall)) / g.fall));
    if (g.color === "hot") hot = Math.max(hot, v);
    else carry = Math.max(carry, v);
  }
  return { hot, carry };
}

function pulseAt(path: PulsePath, p: number): Pulse | null {
  if (p < path.t0 || p > path.t1 + 0.04) return null;
  const pts = path.pts;
  const seg: number[] = [];
  let total = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1] as [number, number];
    const b = pts[i] as [number, number];
    const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
    seg.push(d);
    total += d;
  }
  if (total === 0) return null;
  const at = (dist: number): [number, number] => {
    let d = Math.max(0, Math.min(dist, total));
    for (let i = 0; i < seg.length; i++) {
      const s = seg[i] as number;
      if (d <= s || i === seg.length - 1) {
        const a = pts[i] as [number, number];
        const b = pts[i + 1] as [number, number];
        const t = s === 0 ? 0 : d / s;
        return [lerp(a[0], b[0], t), lerp(a[1], b[1], t)];
      }
      d -= s;
    }
    return pts[pts.length - 1] as [number, number];
  };
  const e = ease((p - path.t0) / (path.t1 - path.t0));
  const head = e * total;
  const tail = 90;
  const trail: Pulse["trail"] = [];
  for (let i = 0; i <= 10; i++) {
    const d = head - (tail * (10 - i)) / 10;
    if (d < 0) continue;
    const [x, y] = at(d);
    trail.push({ x, y, a: i / 10 });
  }
  const [x, y] = at(head);
  const fade = p > path.t1 ? 1 - (p - path.t1) / 0.04 : 1;
  return { x, y, alpha: clamp01(fade), color: path.color, trail };
}

export function evaluate(tr: Transition, p: number): Frame {
  const prims: EvalPrim[] = [];
  const keys = new Set<string>([...tr.to.byKey.keys(), ...tr.from.byKey.keys()]);
  for (const key of keys) {
    const a = tr.from.byKey.get(key);
    const b = tr.to.byKey.get(key);
    const [w0, w1] = tr.windows.get(key) ?? [0, 1];
    const e = ease(w1 > w0 ? (p - w0) / (w1 - w0) : p >= w1 ? 1 : 0);
    const g = glowAt(tr, key, p);
    if (a && b) {
      const m = mix(a, b, e) as EvalPrim;
      m.alpha = 1;
      m.hot = g.hot;
      m.carry = g.carry;
      // A drop re-hung on a higher line: the new stretch is drawn down from that
      // line, following the pulse, rather than the whole drop sliding up.
      if (a.kind === "drop" && a.binder !== b.binder && b.y0 < a.y0 - 1) {
        m.y0 = e >= 1 ? b.y0 : a.y0;
        if (e < 1) m.grow = { y0: b.y0, y1: b.y0 + (a.y0 - b.y0) * e };
      }
      prims.push(m);
    } else if (b) {
      const srcKey = tr.spawn.get(key);
      const src = srcKey ? tr.from.byKey.get(srcKey) : undefined;
      const start: Prim = src ? { ...b, ...pos(src) } : collapsed(b);
      const m = mix(start, b, e) as EvalPrim;
      m.alpha = e;
      m.hot = g.hot;
      m.carry = g.carry;
      prims.push(m);
    } else if (a) {
      const gone = tr.consumed.has(key);
      const m = mix(a, collapsed(a), gone || a.kind !== "line" ? e : 0) as EvalPrim;
      m.alpha = 1 - e;
      m.hot = g.hot;
      m.carry = g.carry;
      if (a.kind === "tau" && gone) m.pop = e;
      prims.push(m);
    }
  }
  const pulses: Pulse[] = [];
  for (const path of tr.pulses) {
    const pl = pulseAt(path, p);
    if (pl) pulses.push(pl);
  }
  return { prims, pulses, bounds: lerpBounds(tr.cam[0], tr.cam[1], ease(p)) };
}

const pos = (s: Prim) => ({ x0: s.x0, y0: s.y0, x1: s.x1, y1: s.y1 });

// --- building ---------------------------------------------------------------------

const sameGeometry = (a: Prim, b: Prim) =>
  Math.abs(a.x0 - b.x0) < 0.5 && Math.abs(a.y0 - b.y0) < 0.5 &&
  Math.abs(a.x1 - b.x1) < 0.5 && Math.abs(a.y1 - b.y1) < 0.5;

export function scenesEqual(a: Scene, b: Scene): boolean {
  if (a.prims.length !== b.prims.length) return false;
  return a.prims.every((p) => {
    const q = b.byKey.get(p.key);
    return q !== undefined && sameGeometry(p, q);
  });
}

function base(kind: TransitionKind, from: Scene, to: Scene, duration: number): Transition {
  return {
    kind,
    from,
    to,
    duration,
    windows: new Map(),
    spawn: new Map(),
    consumed: new Set(),
    glows: [],
    pulses: [],
    captions: [],
    cam: [from.bounds, to.bounds],
  };
}

/** Everything settles together, slowly enough to follow. `null` if nothing moves. */
export function buildSettle(from: Scene, to: Scene, duration = 750): Transition | null {
  if (scenesEqual(from, to)) return null;
  const tr = base("settle", from, to, duration);
  tr.captions.push({ p0: 0, p1: 1, text: "" });
  return tr;
}

export interface Built {
  /** In playback order; the last one ends on the new state's own layout. */
  transitions: Transition[];
  after: Scene;
}

/** A replica peels off its server. */
export function buildUnfold(stage: Stage, from: Scene, toLayout: Layout): Built {
  const after = buildScene(stage.after, toLayout.slots);
  const tr = base("unfold", from, after, 1000);
  for (const key of after.byKey.keys()) {
    if (!from.byKey.has(key)) {
      const src = origin(key);
      if (src !== key && from.byKey.has(src)) tr.spawn.set(key, src);
    }
  }
  const server = [...new Set(stage.spawned.map((s) => s.server))];
  const hookLines = server.flatMap((uid) => {
    const n = findNode(stage.before, uid);
    return n && n.k === "in" ? [lineKey(n.arg.id)] : [];
  });
  tr.glows.push({
    keys: [...server.flatMap((u) => [`${u}:ch`, `${u}:link`, `${u}:tau`]), ...hookLines],
    t0: 0,
    t1: 0.7,
    rise: 0.2,
    fall: 0.4,
    color: "hot",
  });
  tr.captions.push({
    p0: 0,
    p1: 1,
    text: stage.spawned.length === 1
      ? "A replicated action is a server that never runs out: it peels off a replica to do the work, and stays as it was."
      : "Replicated actions are servers that never run out: each use peels off its own replica, and the server stays as it was.",
  });
  return { transitions: [tr], after };
}

function findNode(s: State, uid: string) {
  let found: import("../core/syntax.ts").Proc | undefined;
  const go = (p: import("../core/syntax.ts").Proc) => {
    if (p.uid === uid) found = p;
    switch (p.k) {
      case "out":
      case "in":
      case "tau":
        go(p.cont);
        break;
      case "par":
        p.kids.forEach(go);
        break;
      case "sum":
        p.branches.forEach(go);
        break;
      case "nu":
        go(p.body);
        break;
    }
  };
  s.agents.forEach(go);
  return found;
}

/** The receiver's argument line: the drops hanging from it are what a send re-hangs. */
const hookLineOf = (r: Redex) => (r.inp ? lineKey(r.inp.node.arg.id) : undefined);

/** Timing of a τ firing and of a communication, as fractions of the transition. */
const TAU = { vanish: [0.3, 0.62] as [number, number], duration: 1100 };
const COMM = { vanish: [0.36, 0.66] as [number, number], duration: 1800 };

/** The glow of one τ going out. */
function glowTau(tr: Transition, r: Redex) {
  const t = r.tau as NonNullable<typeof r.tau>;
  tr.glows.push({
    keys: [`${t.node.uid}:tau`],
    t0: 0,
    t1: 0.55,
    rise: 0.15,
    fall: 0.25,
    color: "hot",
  });
}

/**
 * The handshake of one communication: the hot pulse down the channel, the carry
 * pulse for the name sent, and the glows that go with them. `rewired` are the drops
 * that hung from this receiver's binder and now hang from the sent name.
 */
function handshake(tr: Transition, r: Redex, from: Scene, inPlace: Scene, rewired: string[]) {
  const o = r.out as NonNullable<typeof r.out>;
  const i = r.inp as NonNullable<typeof r.inp>;
  const hookLine = hookLineOf(r);
  const get = (key: string) => from.byKey.get(key);
  const link = get(`${o.node.uid}:link`);
  const dS = get(`${o.node.uid}:ch`);
  const dR = get(`${i.node.uid}:ch`);
  const dV = get(`${o.node.uid}:val`);
  const chanLine = get(lineKey(o.node.ch.id));
  const valLine = get(lineKey(o.node.val.id));

  tr.glows.push({
    keys: [
      `${o.node.uid}:link`,
      `${o.node.uid}:ch`,
      `${i.node.uid}:ch`,
      lineKey(o.node.ch.id),
      ...(hookLine ? [hookLine] : []),
    ],
    t0: 0,
    t1: 0.66,
    rise: 0.1,
    fall: 0.22,
    color: "hot",
  });
  tr.glows.push({
    keys: [`${o.node.uid}:val`, lineKey(o.node.val.id), ...rewired],
    t0: 0.24,
    t1: 0.8,
    rise: 0.12,
    fall: 0.22,
    color: "carry",
  });

  if (link && dS && dR && chanLine) {
    tr.pulses.push({
      pts: [
        [link.x0, link.y0],
        [dS.x0, chanLine.y0],
        [dR.x0, chanLine.y0],
        [dR.x0, dR.y1],
      ],
      t0: 0.02,
      t1: 0.3,
      color: "hot",
    });
  }
  if (link && dV && valLine) {
    const base: [number, number][] = [[link.x1, link.y0], [dV.x0, valLine.y0]];
    if (rewired.length === 0) {
      // The argument is never used, so nothing is re-hung -- but the send is
      // still the point: the payload leaves the output, travels the link and
      // the channel wire to the receiver, and fades on arrival (dropped, not
      // handed on). Same route as the handshake, later in time.
      tr.pulses.push({
        pts: dS && dR && chanLine
          ? [
            [link.x1, link.y0],
            [link.x0, link.y0],
            [dS.x0, chanLine.y0],
            [dR.x0, chanLine.y0],
            [dR.x0, dR.y1],
          ]
          : base,
        t0: 0.26,
        t1: 0.52,
        color: "carry",
      });
    }
    for (const key of rewired) {
      const u = inPlace.byKey.get(key) as Prim;
      tr.pulses.push({
        pts: [...base, [u.x0, valLine.y0], [u.x0, u.y1]],
        t0: 0.26,
        t1: 0.68,
        color: "carry",
      });
    }
  }
}

/** What the narration says about one communication. */
function commCaptions(r: Redex, rewired: number): Caption[] {
  const o = r.out as NonNullable<typeof r.out>;
  const i = r.inp as NonNullable<typeof r.inp>;
  const ch = o.node.ch.label;
  const val = o.node.val.label;
  const arg = i.node.arg.label;
  const viaChoice = o.branch !== null || i.branch !== null;
  return [
    {
      p0: 0,
      p1: 0.26,
      text:
        `${ch}\u0304⟨${val}⟩ meets ${ch}(${arg}): one side sends, the other listens, on the same name.`,
    },
    {
      p0: 0.26,
      p1: 1,
      text:
        (rewired > 0
          ? `${val} is handed over: every use of ${arg} now hangs from ${val}.`
          : `${val} is handed over, but ${arg} is never used, so nothing changes hands.`) +
        (viaChoice ? " Taking this branch discards the rest of the choice." : ""),
    },
  ];
}

/** What the narration says about several redexes firing at once. */
function setCaptions(rs: readonly Redex[]): Caption[] {
  if (rs.every((r) => r.kind === "tau")) {
    return [{
      p0: 0,
      p1: 1,
      text: `${rs.length} τ actions fire at once: each fires on its own and is gone.`,
    }];
  }
  const viaChoice = rs.some((r) => headsOfRedex(r).some((h) => h.branch !== null));
  const withTau = rs.some((r) => r.kind === "tau");
  return [
    { p0: 0, p1: 0.26, text: `${rs.length} interactions fire at once.` },
    {
      p0: 0.26,
      p1: 1,
      text:
        (withTau
          ? "Names are handed to their listeners and τ actions fire, all at the same time."
          : "Each name sent is handed to its listener at the same time.") +
        (viaChoice ? " Every choice taken discards the rest." : ""),
    },
  ];
}

/**
 * Communications and τs, all of them at once, then the settle. A step of one
 * redex is the same picture it always was; a set plays every redex's own
 * choreography in the same window.
 */
export function buildFire(
  stage: Stage,
  fromLayout: Layout,
  from: Scene,
  toLayout: Layout,
): Built {
  const rs = stage.redexes;
  const slotsM = new Map([...toLayout.slots, ...fromLayout.slots]);
  const inPlace = buildScene(stage.after, slotsM);
  const finalScene = buildScene(stage.after, toLayout.slots);

  const allTau = rs.every((r) => r.kind === "tau");
  const tr = base(allTau ? "tau" : "fire", from, inPlace, allTau ? TAU.duration : COMM.duration);
  const room = unionBounds(from.bounds, inPlace.bounds);
  // Start at the actual preceding camera, not an instant zoom to the union.
  tr.cam = [from.bounds, room];

  // What goes: the prefixes themselves are used up; anything else that vanishes
  // (the rest of a choice, a restriction left with nothing on it) is discarded.
  const usedBy = (key: string) =>
    rs.find((r) =>
      key === hookLineOf(r) ||
      [r.out, r.inp, r.tau].some((h) => h !== undefined && key.startsWith(`${h.node.uid}:`))
    );
  for (const [key] of from.byKey) {
    if (inPlace.byKey.has(key)) continue;
    const user = usedBy(key);
    if (user) {
      tr.consumed.add(key);
      tr.windows.set(key, [...(user.kind === "tau" ? TAU.vanish : COMM.vanish)]);
    } else {
      tr.windows.set(key, [0.5, 0.8]);
    }
  }

  // Drops that hung from a receiver's binder and now hang from the sent name.
  const rewired: string[] = [];
  for (const [key, b] of inPlace.byKey) {
    const a = from.byKey.get(key);
    if (a && a.kind === "drop" && a.binder !== b.binder) rewired.push(key);
  }
  if (!allTau) {
    for (const key of rewired) tr.windows.set(key, [0.36, 0.72]);
    for (const [key, b] of inPlace.byKey) {
      const a = from.byKey.get(key);
      if (a && b.kind === "line" && !sameGeometry(a, b) && !tr.windows.has(key)) {
        tr.windows.set(key, [0.36, 0.72]);
      }
    }
  }

  for (const r of rs) {
    if (r.kind === "tau") {
      glowTau(tr, r);
    } else {
      const hook = hookLineOf(r);
      handshake(tr, r, from, inPlace, rewired.filter((k) => from.byKey.get(k)?.binder === hook));
    }
  }

  if (rs.length > 1) tr.captions.push(...setCaptions(rs));
  else if (allTau) {
    tr.captions.push({
      p0: 0,
      p1: 1,
      text: "τ is an action with no wire: it fires on its own and is gone.",
    });
  } else tr.captions.push(...commCaptions(rs[0] as Redex, rewired.length));

  const out: Transition[] = [tr];
  // Even when the diagram needs no tidy-up, the expression needs time to close its gaps.
  const settle = buildSettle(inPlace, finalScene) ?? base("settle", inPlace, finalScene, 750);
  settle.cam = [room, finalScene.bounds];
  out.push(settle);
  return { transitions: out, after: finalScene };
}

export { layout };
