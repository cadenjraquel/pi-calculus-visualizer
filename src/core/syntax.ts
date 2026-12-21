/**
 * Abstract syntax for the (monadic, guarded-choice) pi-calculus.
 *
 *   P ::= 0 | x(y).P | x̄⟨y⟩.P | τ.P | !π.P | π.P + π.Q | P | Q | νx.P
 *
 * Two representation decisions carry the whole project:
 *
 * - **Names are objects.** `id` is identity, `label` is what a human sees. Every
 *   binder in a program gets its own id at parse time, so substitution can never
 *   capture anything and "same name" is just `a.id === b.id`.
 * - **Every node has a `uid` that survives reduction.** Substitution rebuilds a
 *   node but keeps its uid; that is what lets the diagram say "this same link,
 *   this same hook" from one frame to the next and animate the difference instead
 *   of redrawing.
 */

export interface Name {
  readonly id: string;
  readonly label: string;
}

export interface Nil {
  readonly k: "nil";
  readonly uid: string;
}

/** `x̄⟨val⟩.cont` */
export interface Out {
  readonly k: "out";
  readonly uid: string;
  readonly ch: Name;
  readonly val: Name;
  readonly cont: Proc;
  /** Replicated: `!x̄⟨val⟩.cont`. */
  readonly rep: boolean;
}

/** `ch(arg).cont`, binding `arg` in `cont`. */
export interface In {
  readonly k: "in";
  readonly uid: string;
  readonly ch: Name;
  readonly arg: Name;
  readonly cont: Proc;
  readonly rep: boolean;
}

export interface Tau {
  readonly k: "tau";
  readonly uid: string;
  readonly cont: Proc;
  readonly rep: boolean;
}

export interface Par {
  readonly k: "par";
  readonly uid: string;
  readonly kids: readonly Proc[];
}

/** Guarded choice: every branch is a prefix (never replicated, never nil). */
export interface Sum {
  readonly k: "sum";
  readonly uid: string;
  readonly branches: readonly Prefixed[];
}

export interface Nu {
  readonly k: "nu";
  readonly uid: string;
  readonly name: Name;
  readonly body: Proc;
}

export type Prefixed = Out | In | Tau;
export type Proc = Nil | Out | In | Tau | Par | Sum | Nu;

/**
 * A program in the shape reduction and drawing both want: every restriction that
 * is not under a prefix lifted to the top, and the rest a flat parallel list of
 * agents. Lifting is structural congruence, and it is what makes scope extrusion
 * invisible -- a restriction is a line, and lines do not have a box to escape from.
 */
export interface State {
  /** Top-level restrictions, outermost first. */
  readonly nus: readonly Name[];
  /** Flat parallel composition; each is a prefix, a choice, never par/nu/nil. */
  readonly agents: readonly Proc[];
  /** Counter for fresh uids and names. Part of the state so `step` stays pure. */
  readonly seq: number;
}

export function isPrefixed(p: Proc): p is Prefixed {
  return p.k === "out" || p.k === "in" || p.k === "tau";
}

/** Rebuild `p` with new children, keeping its uid. */
export function mapChildren(p: Proc, f: (c: Proc) => Proc): Proc {
  switch (p.k) {
    case "nil":
      return p;
    case "out":
    case "in":
    case "tau": {
      const cont = f(p.cont);
      return cont === p.cont ? p : { ...p, cont };
    }
    case "par": {
      const kids = p.kids.map(f);
      return kids.every((c, i) => c === p.kids[i]) ? p : { ...p, kids };
    }
    case "sum": {
      const branches = p.branches.map((b) => f(b) as Prefixed);
      return branches.every((c, i) => c === p.branches[i]) ? p : { ...p, branches };
    }
    case "nu": {
      const body = f(p.body);
      return body === p.body ? p : { ...p, body };
    }
  }
}

/** Every name that occurs in `p` in a channel or value slot, binders excluded. */
export function occurrences(p: Proc, out: Name[] = []): Name[] {
  switch (p.k) {
    case "out":
      out.push(p.ch, p.val);
      break;
    case "in":
      out.push(p.ch);
      break;
    default:
      break;
  }
  for (const c of children(p)) occurrences(c, out);
  return out;
}

export function children(p: Proc): readonly Proc[] {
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

/** Free names of a whole state, in first-occurrence order (restrictions excluded). */
export function freeNames(s: State): Name[] {
  const bound = new Set(s.nus.map((n) => n.id));
  const seen = new Set<string>();
  const out: Name[] = [];
  const add = (n: Name) => {
    if (!bound.has(n.id) && !seen.has(n.id)) {
      seen.add(n.id);
      out.push(n);
    }
  };
  const go = (p: Proc, local: Set<string>) => {
    let here = local;
    const use = (n: Name) => {
      if (!here.has(n.id)) add(n);
    };
    if (p.k === "out") {
      use(p.ch);
      use(p.val);
    } else if (p.k === "in") {
      use(p.ch);
      here = new Set(local).add(p.arg.id);
    } else if (p.k === "nu") {
      here = new Set(local).add(p.name.id);
    }
    for (const c of children(p)) go(c, here);
  };
  for (const a of s.agents) go(a, new Set());
  return out;
}

/** Is `id` used (as a channel or value) anywhere in `p`? */
export function uses(p: Proc, id: string): boolean {
  if ((p.k === "out" && (p.ch.id === id || p.val.id === id)) || (p.k === "in" && p.ch.id === id)) {
    return true;
  }
  return children(p).some((c) => uses(c, id));
}
