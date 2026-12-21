/**
 * Programs worth watching. `steps` is asserted by the tests, so a card can never
 * promise something the reducer does not do.
 */

export interface Example {
  id: string;
  name: string;
  source: string;
  /** What to look for. One or two sentences. */
  blurb: string;
  /** Number of reduction steps (unfolding a replica is not a step), or `"forever"`. */
  steps: number | "forever";
}

// Booleans are selector channels; `out` is consumed by a simulated output listener.
// Swap only the initial message to exercise the same machine with the other input.
const truthMachine = (input: "zero" | "one") =>
  `// Input: ${input}. Change input<${input}> to input<${
    input === "zero" ? "one" : "zero"
  }> to switch.\n` +
  `nu input. nu zero. nu one. nu loop. (\n` +
  `  input<${input}>.0 |\n` +
  `  input(bit).bit<unit>.0 |\n` +
  `  (zero(z).out<zero>.0 + one(o).loop<unit>.0) |\n` +
  `  !loop(t).out<one>.loop<t>.0 |\n` +
  `  !out(value).0\n` +
  `)`;

// Arithmetic. The observable numeral is a normal-form process:
//   0 = 0; n+1 = unit(u).0 | n. There is no sender on the free name `unit`.
// Private linked cells are only the working representation during computation:
//
//   A working number is a name. `zero` is served by   !zero(k).k(w).0     -- it listens;
//   n+1 is a name x served by                 !x(k).k<n>.0        -- it answers with n.
//
// To ask x what it is, send a fresh k and offer both:  x<k>.(k(p).IF_SUCC + k<k>.IF_ZERO).
// A successor sends its predecessor p; zero receives instead. Number servers are
// replicated, so a number can be read any number of times, and a result can share
// cells with an argument (2 + 1 is two new cells in front of `one`). The operations
// are servers too: a call sends one private channel q, then its arguments and a
// reply channel down q, so nested calls cannot steal each other's arguments.
const NUMERALS = ["zero", "one", "two", "three"] as const;
type Numeral = (typeof NUMERALS)[number];

const numeralServers = (upTo: Numeral) =>
  NUMERALS.slice(0, NUMERALS.indexOf(upTo) + 1).map((x, i) =>
    i === 0 ? `!zero(k).k(w).0` : `!${x}(k).k<${NUMERALS[i - 1]}>.0`
  );

// a + b: zero + b = b; (p+1) + b = (p + b) + 1, built as a new cell s.
const ADD = `!add(q).q(a).q(b).q(r).(nu k) a<k>.(
      k(p).(nu j)(nu c)(add<j>.j<p>.j<b>.j<c>.0 | c(m).(nu s)(r<s>.0 | !s(h).h<m>.0))
    + k<k>.r<b>.0)`;

// a × b: zero × b = zero; (p+1) × b = b + (p × b).
const MUL = `!mul(q).q(a).q(b).q(r).(nu k) a<k>.(
      k(p).(nu j)(nu c)(mul<j>.j<p>.j<b>.j<c>.0 | c(m).(nu i) add<i>.i<b>.i<m>.i<r>.0)
    + k<k>.r<zero>.0)`;

// n!: zero! = one; (p+1)! = (p+1) × p!.
const FACT = `!fact(q).q(n).q(r).(nu k) n<k>.(
      k(p).(nu j)(nu c)(fact<j>.j<p>.j<c>.0 | c(f).(nu i) mul<i>.i<n>.i<f>.i<r>.0)
    + k<k>.r<one>.0)`;

// Turn a working number into its normal-form numeral, one inert input per successor.
// The zero branch leaves 0, not a zero token or an unconsumed output. `emit` is private;
// communication here drives reduction, but the answer itself consists solely of inputs.
const EMIT = `!emit(n).(nu k) n<k>.(
      k(p).(unit(u).0 | emit<p>.0)
    + k<k>.0)`;

/** Private arithmetic machinery and one call whose answer becomes a unary process. */
export const arithmetic = (comment: string, ops: string[], upTo: Numeral, call: string) => {
  const servers = [...[ADD, MUL, FACT].slice(0, ops.length), EMIT];
  const names = [...ops, "emit", ...NUMERALS.slice(0, NUMERALS.indexOf(upTo) + 1)];
  return `// ${comment}\n` +
    `// Answer: n parallel unit(u).0 inputs in normal form; zero has no unit inputs.\n` +
    `// Private number cells: zero listens, n+1 answers with n. emit unfolds the answer.\n` +
    `nu ${names.join(". nu ")}. (\n  ` +
    [...servers, ...numeralServers(upTo), `(nu q)(nu r) ${call}.r(v).emit<v>.0`].join(" |\n  ") +
    `\n)`;
};

export const EXAMPLES: readonly Example[] = [
  {
    id: "handshake",
    name: "Handshake",
    source: "(nu a)(a<m>.0 | a(x).0)",
    blurb:
      "The whole calculus in one step: a link and a hook meet on the same line, let go, and the receiver's x becomes m.",
    steps: 1,
  },
  {
    id: "mobility",
    name: "Passing a channel",
    source: "(nu a)(nu b)(a<b>.0 | a(c).c<hi>.0 | b(d).0)",
    blurb:
      "The message is itself a channel. After the first step the receiver's c is b, so its next output finds a process that couldn't have been addressed before.",
    steps: 2,
  },
  {
    id: "relay",
    name: "A relay",
    source: "nu a. nu b. nu c. (a<m>.0 | a(x).b<x>.0 | b(y).c<y>.0 | c(z).0)",
    blurb: "One value hops down a chain of processes, each step exposing the next.",
    steps: 3,
  },
  {
    id: "private",
    name: "A private channel",
    source: "nu a. nu c. (a(k).(nu s) k<s>.s<hi>.0 | a<c>.c(x).x(y).0)",
    blurb:
      "The server invents a fresh name s and sends it to a client that has never heard of it. Watch s's line rise to the top: that is scope extrusion, and it needs no special rule.",
    steps: 3,
  },
  {
    id: "concurrent",
    name: "Two conversations",
    source: "nu a. nu b. (a<m>.0 | a(x).0 | b<n>.0 | b(y).0)",
    blurb:
      "Two independent handshakes, so two interactions are ready at once. Click either pair of glowing marks to choose which goes first; the end result is the same.",
    steps: 2,
  },
  {
    id: "choice",
    name: "A choice",
    source: "nu a. nu b. ((a(x).0 + b(y).0) | a<m>.0 | b<n>.0)",
    blurb:
      "The receiver can listen on a or on b, never both. Whichever sender it meets first wins, and the dashed rail and the other branch disappear -- leaving the other sender with nobody to talk to.",
    steps: 1,
  },
  {
    id: "server",
    name: "A replicated server",
    source: "nu s. (!s(r).r<ok>.0 | (nu r1) s<r1>.r1(a).0 | (nu r2) s<r2>.r2(b).0)",
    blurb:
      "The heavy hook is a server that never runs out. Each request peels off a replica (watch it slide out), which answers on the private reply channel the client sent.",
    steps: 4,
  },
  {
    id: "tau",
    name: "Internal moves",
    source: "nu a. (tau.a<m>.0 | a(x).tau.0)",
    blurb: "A τ is a diamond: an action with no wire, which fires alone.",
    steps: 3,
  },
  {
    id: "truth-machine-zero",
    name: "Truth machine · 0",
    source: truthMachine("zero"),
    blurb:
      "Input zero takes the zero branch: one zero goes out on out, and then the machine has nothing left to do while the servers wait. Pick Truth machine · 1 to watch the same machine loop.",
    steps: 3,
  },
  {
    id: "truth-machine",
    name: "Truth machine · 1",
    source: truthMachine("one"),
    blurb:
      "Input one takes the looping branch: each turn echoes one back on out and asks for another. The out listener is the printer, and zero and one are channel names that stand for the bits. Play runs forever.",
    steps: "forever",
  },
  {
    id: "pingpong",
    name: "Forever",
    source: "nu a. (!a(x).a<x>.0 | a<m>.0)",
    blurb:
      "A server that answers a message by sending the same message back to itself, so every reply becomes a new request. It never reaches a normal form -- press play and watch it run.",
    steps: "forever",
  },
];

export const exampleById = (id: string) => EXAMPLES.find((e) => e.id === id);
