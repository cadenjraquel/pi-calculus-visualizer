/**
 * Surface syntax -> `Proc`.
 *
 *   0                    nil
 *   x(y).P   x(y)        input, binds y          (`.0` may be left off)
 *   x<y>.P   x̄⟨y⟩.P      output                  (`x<y>` alone is `x<y>.0`)
 *   tau.P    τ.P         internal action
 *   !x(y).P              replicated prefix (also !x<y>.P, !tau.P)
 *   P + Q                guarded choice; every branch must start with an action
 *   P | Q                parallel; binds looser than +
 *   (nu x) P             restriction of the next unit only
 *   nu x. P              restriction of everything to its right
 *   (* ... *)  // ...    comments
 *
 * Every binder gets its own `Name`, so the same letter bound twice is two names
 * (shown as `x`, `x₂`). A name that is bound nowhere is free.
 */

import type { In, Name, Nu, Out, Prefixed, Proc, Sum, Tau } from "./syntax.ts";

export class ParseError extends Error {
  constructor(message: string, readonly pos: number, readonly line: number, readonly col: number) {
    super(`${message} (line ${line}, column ${col})`);
  }
}

type Tok =
  | { t: "id"; v: string; pos: number }
  | { t: "sym"; v: string; pos: number }
  | { t: "eof"; v: ""; pos: number };

const SUBSCRIPT = "₀₁₂₃₄₅₆₇₈₉";
const subscript = (n: number) => [...String(n)].map((d) => SUBSCRIPT[Number(d)]).join("");

/** Fold combining marks so `x̄` (x + macron) and `x` are one identifier. */
const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "");

function lex(src: string): Tok[] {
  const toks: Tok[] = [];
  let i = 0;
  const fail = (msg: string, at: number): never => {
    const before = src.slice(0, at);
    const line = before.split("\n").length;
    const col = at - before.lastIndexOf("\n");
    throw new ParseError(msg, at, line, col);
  };
  while (i < src.length) {
    const c = src[i] as string;
    if (/\s/u.test(c)) {
      i++;
    } else if (src.startsWith("(*", i)) {
      const end = src.indexOf("*)", i + 2);
      if (end < 0) fail("unterminated comment", i);
      i = end + 2;
    } else if (src.startsWith("//", i)) {
      while (i < src.length && src[i] !== "\n") i++;
    } else if ("()<>⟨⟩.|+!".includes(c)) {
      const v = c === "⟨" ? "<" : c === "⟩" ? ">" : c;
      toks.push({ t: "sym", v, pos: i });
      i++;
    } else if (c === "ν" || c === "τ") {
      toks.push({ t: "id", v: c === "ν" ? "nu" : "tau", pos: i });
      i++;
    } else if (c === "0") {
      toks.push({ t: "sym", v: "0", pos: i });
      i++;
    } else if (/[\p{L}_]/u.test(c)) {
      let j = i + 1;
      while (j < src.length && /[\p{L}\p{N}\p{M}_'′]/u.test(src[j] as string)) j++;
      const word = fold(src.slice(i, j));
      toks.push({ t: "id", v: word, pos: i });
      i = j;
    } else {
      fail(`unexpected character ${JSON.stringify(c)}`, i);
    }
  }
  toks.push({ t: "eof", v: "", pos: src.length });
  return toks;
}

class Parser {
  private i = 0;
  private uidN = 0;
  private scopes: Map<string, Name>[] = [];
  private free = new Map<string, Name>();
  private labels = new Map<string, number>();
  private nameN = 0;

  constructor(private src: string, private toks: Tok[]) {}

  private get tok(): Tok {
    return this.toks[this.i] as Tok;
  }

  private fail(msg: string, at = this.tok.pos): never {
    const before = this.src.slice(0, at);
    throw new ParseError(msg, at, before.split("\n").length, at - before.lastIndexOf("\n"));
  }

  private isSym(v: string, k = 0): boolean {
    const t = this.toks[this.i + k];
    return t !== undefined && t.t === "sym" && t.v === v;
  }
  private isWord(v: string, k = 0): boolean {
    const t = this.toks[this.i + k];
    return t !== undefined && t.t === "id" && t.v === v;
  }
  private expect(v: string): void {
    if (!this.isSym(v)) {
      this.fail(
        `expected "${v}" but found ${this.tok.t === "eof" ? "end of input" : `"${this.tok.v}"`}`,
      );
    }
    this.i++;
  }
  private uid = () => `p${++this.uidN}`;

  private mint(label: string): Name {
    const n = this.labels.get(label) ?? 0;
    this.labels.set(label, n + 1);
    return { id: `n${++this.nameN}`, label: n === 0 ? label : label + subscript(n + 1) };
  }

  private ident(what: string): string {
    const t = this.tok;
    if (t.t !== "id" || t.v === "nu" || t.v === "tau") {
      this.fail(`expected ${what} but found ${t.t === "eof" ? "end of input" : `"${t.v}"`}`);
    }
    this.i++;
    return t.v;
  }

  private ref(label: string): Name {
    for (let k = this.scopes.length - 1; k >= 0; k--) {
      const n = (this.scopes[k] as Map<string, Name>).get(label);
      if (n) return n;
    }
    let n = this.free.get(label);
    if (!n) {
      n = this.mint(label);
      this.free.set(label, n);
    }
    return n;
  }

  private bind<T>(label: string, body: (n: Name) => T): T {
    const n = this.mint(label);
    this.scopes.push(new Map([[label, n]]));
    try {
      return body(n);
    } finally {
      this.scopes.pop();
    }
  }

  parseProgram(): Proc {
    const p = this.par();
    if (this.tok.t !== "eof") this.fail(`unexpected "${this.tok.v}"`);
    return p;
  }

  private par(): Proc {
    const kids = [this.sum()];
    while (this.isSym("|")) {
      this.i++;
      kids.push(this.sum());
    }
    return kids.length === 1 ? (kids[0] as Proc) : { k: "par", uid: this.uid(), kids };
  }

  private sum(): Proc {
    const at = this.tok.pos;
    const first = this.unit();
    if (!this.isSym("+")) return first;
    const branches: Prefixed[] = [];
    const take = (p: Proc, pos: number) => {
      if (p.k === "nil") return;
      if ((p.k === "out" || p.k === "in" || p.k === "tau") && !p.rep) branches.push(p);
      else this.fail("every branch of a choice must start with an action", pos);
    };
    take(first, at);
    while (this.isSym("+")) {
      this.i++;
      const pos = this.tok.pos;
      take(this.unit(), pos);
    }
    if (branches.length === 0) return { k: "nil", uid: this.uid() };
    if (branches.length === 1) return branches[0] as Prefixed;
    const s: Sum = { k: "sum", uid: this.uid(), branches };
    return s;
  }

  private cont(): Proc {
    if (this.isSym(".")) {
      this.i++;
      return this.unit();
    }
    return { k: "nil", uid: this.uid() };
  }

  private unit(): Proc {
    const t = this.tok;
    if (this.isSym("!")) {
      this.i++;
      const at = this.tok.pos;
      const p = this.unit();
      if (p.k !== "out" && p.k !== "in" && p.k !== "tau") {
        this.fail("`!` must be followed by an action, like !x(y).P", at);
      }
      return { ...p, rep: true };
    }
    if (this.isSym("0")) {
      this.i++;
      return { k: "nil", uid: this.uid() };
    }
    if (this.isSym("(")) {
      if (this.isWord("nu", 1)) {
        this.i += 2;
        const label = this.ident("a name");
        this.expect(")");
        return this.bind(label, (name) => this.nu(name, this.unit()));
      }
      this.i++;
      const p = this.par();
      this.expect(")");
      return p;
    }
    if (this.isWord("nu")) {
      this.i++;
      const label = this.ident("a name");
      if (this.isSym(".")) this.i++;
      return this.bind(label, (name) => this.nu(name, this.par()));
    }
    if (this.isWord("tau")) {
      this.i++;
      const cont = this.cont();
      const tau: Tau = { k: "tau", uid: this.uid(), cont, rep: false };
      return tau;
    }
    if (t.t === "id") {
      const label = this.ident("a channel name");
      if (this.isSym("(")) {
        this.i++;
        const ch = this.ref(label);
        const argLabel = this.ident("a name to bind");
        this.expect(")");
        return this.bind(argLabel, (arg) => {
          const cont = this.cont();
          const inp: In = { k: "in", uid: this.uid(), ch, arg, cont, rep: false };
          return inp;
        });
      }
      if (this.isSym("<")) {
        this.i++;
        const ch = this.ref(label);
        const val = this.ref(this.ident("a name to send"));
        this.expect(">");
        const cont = this.cont();
        const out: Out = { k: "out", uid: this.uid(), ch, val, cont, rep: false };
        return out;
      }
      this.fail(`expected "(" or "<" after the channel "${label}"`);
    }
    return this.fail(
      t.t === "eof" ? "unexpected end of input" : `unexpected "${t.v}"`,
    );
  }

  private nu(name: Name, body: Proc): Nu {
    return { k: "nu", uid: this.uid(), name, body };
  }
}

export function parse(src: string): Proc {
  if (src.trim() === "") throw new ParseError("the program is empty", 0, 1, 1);
  return new Parser(src, lex(src)).parseProgram();
}
