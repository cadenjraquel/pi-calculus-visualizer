/**
 * Reduction: the standard pi-calculus, no surprises.
 *
 *   x̄⟨y⟩.P | x(z).Q   →   P | Q{y/z}            the name `y` *itself* is received
 *   x̄⟨y⟩.P | !x(z).Q  →   P | Q{y/z} | !x(z).Q  a replica is peeled off, then fires
 *   τ.P               →   P
 *   π.P + …           →   P                      choosing a branch discards the rest
 *
 * Restrictions are kept lifted to the top of the program (`State.nus`). That is
 * structural congruence, applied eagerly, and it means scope extrusion needs no
 * rule of its own: a `ν` that was inside a sender's continuation is already at the
 * top by the time it is sent.
 *
 * Replication is taken one replica at a time: a step that involves `!π.P` first
 * produces an `unfold` state (the replica is alive, the server untouched), then
 * the communication. They are separate states so the diagram can show the replica
 * leaving the server before it does anything.
 *
 * Several redexes may also fire in one parallel step, provided they are pairwise
 * independent: each agent (one prefix, or one whole choice) is consumed by firing,
 * so two redexes that share an agent conflict -- except a replicated prefix, which
 * is `!P ≡ P | !P`: every use of that server takes its own replica.
 */

import type { In, Name, Out, Prefixed, Proc, State } from "./syntax.ts";
import { freeNames, isPrefixed, mapChildren, uses } from "./syntax.ts";

// --- building states ------------------------------------------------------------

/** Structure only: flatten nested parallel, drop idle leaves. Never touches `ν`. */
export function simplify(p: Proc): Proc {
  const q = mapChildren(p, simplify);
  if (q.k === "par") {
    const kids: Proc[] = [];
    const add = (c: Proc) => {
      if (c.k === "par") c.kids.forEach(add);
      else if (c.k !== "nil") kids.push(c);
    };
    q.kids.forEach(add);
    if (kids.length === 0) return { k: "nil", uid: q.uid };
    if (kids.length === 1) return kids[0] as Proc;
    return { ...q, kids };
  }
  return q;
}

interface Spread {
  nus: Name[];
  agents: Proc[];
}

/** Lift restrictions to the top and flatten the parallel skeleton. */
function spread(p: Proc, acc: Spread): void {
  switch (p.k) {
    case "nil":
      return;
    case "par":
      p.kids.forEach((c) => spread(c, acc));
      return;
    case "nu":
      acc.nus.push(p.name);
      spread(p.body, acc);
      return;
    default:
      acc.agents.push(p);
  }
}

/** Put agents that share names next to each other: a one-time, deterministic tidy. */
function tidy(agents: Proc[]): Proc[] {
  if (agents.length < 3) return agents;
  const names = agents.map((a) =>
    new Set(freeNames({ nus: [], agents: [a], seq: 0 }).map((n) => n.id))
  );
  const rest = agents.map((_, i) => i);
  const out = [rest.shift() as number];
  while (rest.length > 0) {
    const last = names[out[out.length - 1] as number] as Set<string>;
    let best = 0;
    let bestScore = -1;
    rest.forEach((i, k) => {
      let s = 0;
      for (const id of names[i] as Set<string>) if (last.has(id)) s++;
      if (s > bestScore) {
        bestScore = s;
        best = k;
      }
    });
    out.push(rest.splice(best, 1)[0] as number);
  }
  return out.map((i) => agents[i] as Proc);
}

export function initialState(p: Proc): State {
  const acc: Spread = { nus: [], agents: [] };
  spread(simplify(p), acc);
  return { nus: acc.nus, agents: tidy(acc.agents), seq: 0 };
}

/** Drop restrictions nothing uses: `νx.P ≡ P` when `x` is not free in `P`. */
function dropDead(nus: readonly Name[], agents: readonly Proc[]): Name[] {
  return nus.filter((n) => agents.some((a) => uses(a, n.id)));
}

// --- substitution and replication -----------------------------------------------

/** `p{to/from}`. Binders are unique, so nothing can capture and nothing shadows. */
export function subst(p: Proc, from: Name, to: Name): Proc {
  const swap = (n: Name) => (n.id === from.id ? to : n);
  switch (p.k) {
    case "out": {
      const ch = swap(p.ch);
      const val = swap(p.val);
      const cont = subst(p.cont, from, to);
      return ch === p.ch && val === p.val && cont === p.cont ? p : { ...p, ch, val, cont };
    }
    case "in": {
      const ch = swap(p.ch);
      const cont = subst(p.cont, from, to);
      return ch === p.ch && cont === p.cont ? p : { ...p, ch, cont };
    }
    default:
      return mapChildren(p, (c) => subst(c, from, to));
  }
}

/** uid/name id of the thing a replica was copied from. */
export const origin = (id: string) => id.replace(/~\d+/g, "");

/**
 * A live copy of `p` with every binder and every node renamed. Copies keep the
 * original id as a prefix (`p7~3` is a replica of `p7`) so the diagram can make a
 * replica *emerge from* its server instead of appearing from nowhere.
 */
function freshen(p: Proc, counter: { n: number }): Proc {
  const ren = new Map<string, Name>();
  const nm = (n: Name) => ren.get(n.id) ?? n;
  const uid = (u: string) => `${origin(u)}~${++counter.n}`;
  const bind = (n: Name): Name => {
    const fresh = { id: `${origin(n.id)}~${++counter.n}`, label: n.label.replace(/′+$/, "") + "′" };
    ren.set(n.id, fresh);
    return fresh;
  };
  const go = (q: Proc): Proc => {
    switch (q.k) {
      case "nil":
        return { k: "nil", uid: uid(q.uid) };
      case "out":
        return { ...q, uid: uid(q.uid), ch: nm(q.ch), val: nm(q.val), cont: go(q.cont) };
      case "in": {
        const arg = bind(q.arg);
        return { ...q, uid: uid(q.uid), ch: nm(q.ch), arg, cont: go(q.cont) };
      }
      case "tau":
        return { ...q, uid: uid(q.uid), cont: go(q.cont) };
      case "par":
        return { ...q, uid: uid(q.uid), kids: q.kids.map(go) };
      case "sum":
        return { ...q, uid: uid(q.uid), branches: q.branches.map((b) => go(b) as Prefixed) };
      case "nu": {
        const name = bind(q.name);
        return { ...q, uid: uid(q.uid), name, body: go(q.body) };
      }
    }
  };
  return go(p);
}

// --- redexes --------------------------------------------------------------------

/** One action that could fire: a whole agent, or one branch of a choice. */
export interface Head {
  agent: number;
  /** Index within the choice, or `null` when the agent is not a choice. */
  branch: number | null;
  node: Prefixed;
}

export interface Redex {
  /** Stable across renders of the same state: what a click or a chip refers to. */
  id: string;
  kind: "comm" | "tau";
  out?: Head & { node: Out };
  inp?: Head & { node: In };
  tau?: Head;
}

function headsOf(agents: readonly Proc[]): Head[] {
  const out: Head[] = [];
  agents.forEach((a, agent) => {
    if (isPrefixed(a)) out.push({ agent, branch: null, node: a });
    else if (a.k === "sum") a.branches.forEach((b, branch) => out.push({ agent, branch, node: b }));
  });
  return out;
}

export function findRedexes(s: State): Redex[] {
  const heads = headsOf(s.agents);
  const redexes: Redex[] = [];
  for (const h of heads) {
    if (h.node.k === "tau") redexes.push({ id: `tau:${h.node.uid}`, kind: "tau", tau: h });
  }
  for (const o of heads) {
    if (o.node.k !== "out") continue;
    for (const i of heads) {
      if (i.node.k !== "in" || i.agent === o.agent || i.node.ch.id !== o.node.ch.id) continue;
      redexes.push({
        id: `comm:${o.node.uid}:${i.node.uid}`,
        kind: "comm",
        out: o as Head & { node: Out },
        inp: i as Head & { node: In },
      });
    }
  }
  return redexes;
}

// --- independence ---------------------------------------------------------------

type Role = "out" | "inp" | "tau";
const ROLES: readonly Role[] = ["out", "inp", "tau"];

export const headsOfRedex = (r: Redex): Head[] =>
  [r.out, r.inp, r.tau].filter((h): h is Head => h !== undefined);

/** A whole-agent replicated prefix: a server, which several redexes may use at once. */
const isServer = (h: Head) => h.branch === null && h.node.rep;

/** Do two redexes need the same agent, so that at most one of them can fire? */
export function conflicts(a: Redex, b: Redex): boolean {
  const hb = headsOfRedex(b);
  return headsOfRedex(a).some((x) => !isServer(x) && hb.some((y) => y.agent === x.agent));
}

export type StepPolicy = "first" | "random";

/**
 * A maximal set of pairwise non-conflicting redexes: `include` first if given,
 * then every other ready redex that still fits, greedily. "first" tries them in
 * `findRedexes` order, "random" in a shuffled order. The result is always in
 * `findRedexes` order, so equal sets read the same.
 */
export function maximalSet(
  ready: readonly Redex[],
  policy: StepPolicy = "first",
  include?: Redex,
  random: () => number = Math.random,
): Redex[] {
  const order = [...ready];
  if (policy === "random") {
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [order[i], order[j]] = [order[j] as Redex, order[i] as Redex];
    }
  }
  const chosen: Redex[] = include ? [include] : [];
  for (const r of order) {
    if (r.id !== include?.id && chosen.every((c) => !conflicts(c, r))) chosen.push(r);
  }
  const ids = new Set(chosen.map((r) => r.id));
  return ready.filter((r) => ids.has(r.id));
}

/** Is there only one maximal set, because no two ready redexes conflict? */
export function unambiguous(ready: readonly Redex[]): boolean {
  return ready.every((a, i) => ready.slice(i + 1).every((b) => !conflicts(a, b)));
}

// --- stepping -------------------------------------------------------------------

export interface Stage {
  kind: "unfold" | "fire";
  before: State;
  after: State;
  /** The redexes as they stand in `before` (for `unfold`, the original ones). */
  redexes: Redex[];
  /** For `unfold`: the replicas that were peeled off, by the uid of their server. */
  spawned: { server: string; copy: string }[];
}

function locate(s: State, uid: string): Head {
  for (let agent = 0; agent < s.agents.length; agent++) {
    const a = s.agents[agent] as Proc;
    if (isPrefixed(a) && a.uid === uid) return { agent, branch: null, node: a };
    if (a.k === "sum") {
      const branch = a.branches.findIndex((b) => b.uid === uid);
      if (branch >= 0) return { agent, branch, node: a.branches[branch] as Prefixed };
    }
  }
  throw new Error(`no action ${uid} in this state`);
}

/** `old` as it stands in `s`, where the heads named in `copies` were replaced by those replicas. */
function rebuild(old: Redex, s: State, copies: Partial<Record<Role, string>>): Redex {
  const re = (role: Role) => {
    const h = old[role];
    return h ? locate(s, copies[role] ?? h.node.uid) : undefined;
  };
  const out = re("out") as Redex["out"];
  const inp = re("inp") as Redex["inp"];
  const tau = re("tau");
  const id = old.kind === "tau" ? `tau:${tau?.node.uid}` : `comm:${out?.node.uid}:${inp?.node.uid}`;
  return { id, kind: old.kind, out, inp, tau };
}

/** Everything that happens when `redex` fires, as one or two states. */
export function stepStages(s: State, redex: Redex): Stage[] {
  return stepAllStages(s, [redex]);
}

/**
 * Everything that happens when pairwise non-conflicting `redexes` fire together:
 * one `unfold` state that peels one replica per use of a server (when any head is
 * replicated), then one `fire` state in which every redex has fired.
 */
export function stepAllStages(s: State, redexes: readonly Redex[]): Stage[] {
  // The same redex named twice is one redex, not a conflict with itself.
  redexes = redexes.filter((r, i) => redexes.findIndex((x) => x.id === r.id) === i);
  if (redexes.length === 0) throw new Error("a step needs at least one redex");
  redexes.forEach((a, i) =>
    redexes.slice(i + 1).forEach((b) => {
      if (conflicts(a, b)) throw new Error(`${a.id} and ${b.id} use the same agent`);
    })
  );
  const stages: Stage[] = [];
  let cur = s;
  let live: Redex[] = [...redexes];
  const servings = redexes.flatMap((redex, ri) =>
    ROLES.flatMap((role) => {
      const head = redex[role];
      return head?.node.rep ? [{ ri, role, head }] : [];
    })
  );
  if (servings.length > 0) {
    const counter = { n: cur.seq };
    const spawned: Stage["spawned"] = [];
    const copies: Partial<Record<Role, string>>[] = redexes.map(() => ({}));
    // Insert replicas right after their servers, rightmost first so indices hold.
    // Uses of one server go last-to-first, so its replicas read in redex order.
    const agents = [...cur.agents];
    const order = servings.map((use, i) => ({ use, i }))
      .sort((a, b) => b.use.head.agent - a.use.head.agent || b.i - a.i);
    for (const { use: { ri, role, head } } of order) {
      const copy = freshen({ ...head.node, rep: false }, counter) as Prefixed;
      agents.splice(head.agent + 1, 0, copy);
      spawned.push({ server: head.node.uid, copy: copy.uid });
      (copies[ri] as Partial<Record<Role, string>>)[role] = copy.uid;
    }
    const after: State = { ...cur, agents, seq: counter.n };
    stages.push({ kind: "unfold", before: cur, after, redexes: [...redexes], spawned });
    cur = after;
    live = redexes.map((redex, ri) => rebuild(redex, after, copies[ri] ?? {}));
  }
  stages.push({ kind: "fire", before: cur, after: fire(cur, live), redexes: live, spawned: [] });
  return stages;
}

/** The final state after one step (for callers that do not care about stages). */
export function step(s: State, redex: Redex): State {
  return stepAll(s, [redex]);
}

/** The final state after firing a set of independent redexes together. */
export function stepAll(s: State, redexes: readonly Redex[]): State {
  const stages = stepAllStages(s, redexes);
  return (stages[stages.length - 1] as Stage).after;
}

/** Fire redexes whose heads are all non-replicated, each on its own agents, in one pass. */
export function fire(s: State, redexes: readonly Redex[]): State {
  const acc: Spread = { nus: [...s.nus], agents: [] };
  const replacements = new Map<number, Proc>();
  const replace = (agent: number, p: Proc) => {
    if (replacements.has(agent)) throw new Error(`agent ${agent} fires twice in one step`);
    replacements.set(agent, p);
  };
  for (const r of redexes) {
    if (r.kind === "tau") {
      replace((r.tau as Head).agent, (r.tau as Head).node.cont);
    } else {
      const out = r.out as Head & { node: Out };
      const inp = r.inp as Head & { node: In };
      replace(out.agent, out.node.cont);
      replace(inp.agent, subst(inp.node.cont, inp.node.arg, out.node.val));
    }
  }
  s.agents.forEach((a, i) => {
    const rep = replacements.get(i);
    spread(rep ?? a, acc);
  });
  return { nus: dropDead(acc.nus, acc.agents), agents: acc.agents, seq: s.seq };
}

/** Run to a normal form, always taking the first redex; for tests and the CLI. */
export function run(s: State, limit = 1000): { final: State; steps: number; stuck: boolean } {
  let cur = s;
  for (let n = 0; n < limit; n++) {
    const rs = findRedexes(cur);
    if (rs.length === 0) return { final: cur, steps: n, stuck: true };
    cur = step(cur, rs[0] as Redex);
  }
  return { final: cur, steps: limit, stuck: false };
}

// --- printing -------------------------------------------------------------------

const bar = (n: Name) => `${n.label}\u0304`;

export function printProc(p: Proc): string {
  const pre = (r: boolean) => (r ? "!" : "");
  switch (p.k) {
    case "nil":
      return "0";
    case "out":
      return `${pre(p.rep)}${bar(p.ch)}⟨${p.val.label}⟩.${printProc(p.cont)}`;
    case "in":
      return `${pre(p.rep)}${p.ch.label}(${p.arg.label}).${printProc(p.cont)}`;
    case "tau":
      return `${pre(p.rep)}τ.${printProc(p.cont)}`;
    case "par":
      return `(${p.kids.map(printProc).join(" | ")})`;
    case "sum":
      return `(${p.branches.map(printProc).join(" + ")})`;
    case "nu":
      return `ν${p.name.label}.${printProc(p.body)}`;
  }
}

export function printState(s: State): string {
  const body = s.agents.length === 0
    ? "0"
    : s.agents.length === 1
    ? printProc(s.agents[0] as Proc)
    : `(${s.agents.map(printProc).join(" | ")})`;
  return s.nus.length === 0 ? body : `ν${s.nus.map((n) => n.label).join(",")}. ${body}`;
}
