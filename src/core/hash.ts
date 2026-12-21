/**
 * Recognising a state we have been in before.
 *
 * Reduction mints fresh uids and fresh binder ids for every replica, so a
 * program that has returned to where it started never *looks* identical as data.
 * `canonical` writes a state down in a form that forgets exactly that and
 * nothing else: ids and uids are gone, bound names are numbered by where they
 * are bound, and everything a viewer could see -- labels, agent order,
 * restriction order, replication, which names are shared -- is kept. Two states
 * with the same canonical form are drawn identically, so jumping between them
 * is invisible.
 */

import type { Name, Proc, State } from "./syntax.ts";

/** The state with identities erased (alpha-equivalence, order-sensitive). */
export function canonical(s: State): string {
  const bound = new Map<string, number>();
  let n = 0;
  const bind = (x: Name): string => {
    bound.set(x.id, n);
    return `${n++}${x.label}`;
  };
  // Free names keep their identity: `a` and `b` stay different even if unused.
  const ref = (x: Name): string => {
    const i = bound.get(x.id);
    return i === undefined ? `@${x.id}${x.label}` : `#${i}${x.label}`;
  };
  const go = (p: Proc): string => {
    switch (p.k) {
      case "nil":
        return "0";
      case "out":
        return `${p.rep ? "!" : ""}o ${ref(p.ch)} ${ref(p.val)}.${go(p.cont)}`;
      case "in": {
        const ch = ref(p.ch);
        return `${p.rep ? "!" : ""}i ${ch} ${bind(p.arg)}.${go(p.cont)}`;
      }
      case "tau":
        return `${p.rep ? "!" : ""}t.${go(p.cont)}`;
      case "par":
        return `(${p.kids.map(go).join("|")})`;
      case "sum":
        return `[${p.branches.map(go).join("+")}]`;
      case "nu":
        return `n ${bind(p.name)}.${go(p.body)}`;
    }
  };
  const nus = s.nus.map(bind).join(",");
  return `${nus};${s.agents.map(go).join("|")}`;
}

/**
 * 53-bit string hash (cyrb53), by bryc; see THIRD_PARTY_NOTICES.md.
 * https://github.com/bryc/code/blob/master/jshash/experimental/cyrb53.js
 * Not cryptographic; callers confirm with `canonical`.
 */
export function hashString(str: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, "0");
}

export function hashState(s: State): string {
  return hashString(canonical(s));
}
