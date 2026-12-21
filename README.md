# Pi Calculus Visualizer

An interactive visualizer for the pi-calculus: write concurrent processes, choose their
interactions, and watch names move through animated diagrams and linked mathematical expressions.
The line notation is inspired by [John Tromp’s lambda diagrams][tromp].

**[Try the live visualizer](https://pi.cjr.plus)** · [MIT license](LICENSE)

![Pi Calculus Visualizer showing an animated process and its linked expression](docs/screenshot.png)

## Run locally

**Requirements:** [Deno](https://deno.com/) **2.9.7** (the version used in CI). The initial build
needs internet access to download dependencies; viewing the built page makes no network requests.

```sh
deno task build
deno task serve
# Open http://localhost:8080
```

Set another port with `PORT=8081 deno task serve`. For development, `deno task dev` rebuilds on
startup and whenever `src/`, `web/`, or `tools/` changes; refresh the browser after a rebuild.
`serve` alone serves the existing build and does not rebuild it.

The build produces **`dist/index.html`**, a self-contained page with bundled JavaScript, styles, and
third-party license notices. Open it directly in a browser (`file://`) or host it on any static web
server. No accounts, backend, CDN, or runtime package installation are needed.

### Browser support

Use a current desktop browser for the visualizer, SVG, and GIF export. WebM video export needs
WebCodecs: recent Chrome or Edge on HTTPS or localhost is recommended. Opening the downloaded HTML
directly also works in supported browsers. Unsupported video encoders produce an error; GIF and SVG
remain available.

### Development checks

```sh
deno task check    # Type-check
deno task test     # Unit and regression tests
deno task verify   # Type-check, lint, formatting, tests, and standalone build
```

CI runs `deno task verify` on pushes and pull requests and uploads the standalone HTML as a build
artifact. Screenshots are illustrative; tests are the source of truth for behavior.

## Linked expression

The expression panel renders the current normalized process, with italic names, output overbars,
angle brackets, restriction, choice, parallel composition and replication. Each symbol is keyed to
its syntax occurrence and diagram strokes, not matched by label:

- Hover a diagram name to highlight its expression occurrences; hover or keyboard-focus a symbol to
  follow its name or action in the diagram. Shadowed binders retain separate identities.
- Ready actions are amber. Interaction-chip hover identifies both prefixes. Orange and blue glows
  follow the diagram's exact firing and payload metadata.
- Both views use one reversible clock: pause, speed, step back, branching and scrubbing work without
  queued CSS animations. Names crossfade during substitution; removals fade before survivors move
  and additions appear. Wider replacements reserve space before appearing. Relocated binders rise
  into a separate lane before crossing punctuation, then land gently.
- The expression has its own fixed-height horizontal scroll region, never overlays the diagram or
  transport, and retains its scroll extent during a run to avoid sudden scroll-position clamping.
- Camera bounds now join continuously across firing, settling and resting states.

- **Loops reuse their steps.** Every resting state is hashed (`src/core/hash.ts`: ids erased,
  labels, order and name-sharing kept) and stored on the timeline. When a step reaches a state
  already seen, the timeline ends there and the clock wraps back to that earlier step, so a program
  that cycles replays existing steps instead of generating identical ones. The counter shows
  `↻ loop of N`. Branching from a step inside the loop discards the loop, as any branch discards its
  future.

GIF and WebM exports include the typeset expression below the diagram. SVG exports contain the
diagram only. Hover and keyboard interactions are available in the live/self-contained HTML view.

## The notation

Almost nothing is drawn, on purpose.

| Term          | Drawn as                                                                               |
| ------------- | -------------------------------------------------------------------------------------- |
| `νx`          | a horizontal **line with a lid**                                                       |
| a use of `x`  | a **drop** hanging from `x`'s line — one drop per use, like `λx. x x`                  |
| `x̄⟨y⟩.P`      | a **link** between two drops: the channel (●) and the value (○)                        |
| `x(y).P`      | a **hook**: the channel turns a corner and becomes `y`'s line; `y`'s uses hang from it |
| `!x(y).P`     | the same hook, heavy — a server                                                        |
| `τ.P`         | a diamond                                                                              |
| `P + Q`       | branches joined by a dashed rail with a `+`                                            |
| `P \| Q`, `0` | nothing. Processes stand side by side                                                  |
| a free name   | a dotted line above everything                                                         |

No text unless you ask (`N`); hover any line to follow that name everywhere it is used.

## What moves

A reduction step is **three short films**, because doing everything at once makes it impossible to
see anything:

1. **Fire** — the two prefixes that meet glow and a pulse runs the route between them (up one drop,
   along the channel's line, down the other). Then a second pulse carries the _sent_ name to every
   use of the _received_ one, which re-hang themselves on it while the link and hook retract.
   Nothing else moves.
2. **Settle** — what was below slides up into the space that freed.
3. For `!x(y).P` there is an **unfold** first: a replica peels off the server and slides out.

Restrictions that turn out to be unused fade out; restrictions that were inside a continuation rise
to the top band when they are exposed (scope extrusion, with no rule of its own). Choosing a branch
of a `+` fades the others.

When several interactions are ready they **pulse amber**. Click a pair (or press `1`–`9`, or use the
chips) to choose; "take the first", "pick at random" and "ask me" decide what Play does. Step back,
scrub and reverse are all the same thing: a point on one timeline.

**All at once** (the toggle beside the policy, or `P`) fires every independent ready interaction in
a single step: a maximal set in which no two redexes need the same prefix or the same choice. A
replicated server may serve several of them in one step; each use gets its own replica (`reduce.ts`:
`conflicts`, `maximalSet`, `stepAllStages`). Clicking a pair fires it together with the rest that
fit; Shift+click (or Shift+digit) fires it alone, and "ask me" waits only when the ready
interactions conflict.

## Truth machine

Choose **Truth machine · 0** or **Truth machine · 1** in the example menu. Both run the same
channel-encoded machine: the initial message on `input` selects `zero` or `one`. Zero sends
`out⟨zero⟩` once and reaches normal form after three reductions; one repeatedly sends `out⟨one⟩`
forever. The replicated `out` listener simulates printing (there is no console I/O). Idle servers
remain after the zero case halts. You can also switch the initial input message in the editor.

## Arithmetic

**Addition · 2 + 1**, **Multiplication · 2 × 3** and **Factorial · 3!** leave their answer as a
**unary normal-form process** (`src/core/examples.ts`):

```text
0 = 0
1 = unit(u).0
2 = unit(u).0 | unit(v).0
3 = unit(u).0 | unit(v).0 | unit(w).0
```

Count the parallel, non-replicated inputs on the free name `unit` (in the diagram, the inert hooks
on that line). Binder names do not matter. There is no sender on `unit`, so these inputs cannot
reduce: the completed normal form already contains the answer. Addition leaves three hooks;
multiplication and factorial leave six. No answer is sent on `result`, and no listener is needed.
Zero leaves no unit inputs, rather than a token named `zero`.

Channels remain the **private working representation**, not the observable answer:

| Working number | Private server    | Meaning                 |
| -------------- | ----------------- | ----------------------- |
| 0              | `!zero(k).k(w).0` | zero _listens_ on k     |
| n + 1          | `!x(k).k<n>.0`    | x _answers_ on k with n |

To ask `x` what it is, send it a fresh `k` and offer both: `x<k>.(k(p).… + k<k>.…)`. A successor
sends its predecessor `p`; zero receives instead. Replication lets arithmetic reuse arguments.
`add`, `mul` and `fact` receive arguments and a reply channel through a private session `q`.
Finally, the private `emit` server walks the computed number, exposing one `unit(u).0` process per
successor and stopping at zero. This traversal is part of ordinary pi reduction, not a UI decoder or
a host-language calculation.

**Idle private servers and intermediate cells still remain** alongside the numeral in the full
normal form; they are not counted as units. They are not erased by a special garbage-collection
rule. The examples take 33, 96 and 204 reductions respectively, including the final traversal.

## Exporting

Playback and export have decimal speed entries (0.01×–100×, e.g. 1.25×). Opening the export window
copies your playback speed; changing export speed does not affect live playback. Motion scales with
speed while export readability pauses are retained.

**Video** exports a seekable WebM file at a constant **30 fps**, without GIF's 900-motion-frame
budget. This is the recommended format for long computations such as factorial. It uses offline
WebCodecs encoding (VP9, with VP8 fallback), bounded raw-frame buffering, compressed inter-frame
video, and a resolution-scaled bitrate (about 1.2 Mbps at 720 px). Rendering need not run in real
time. The same range, step limit / until-normal-form, size, theme, speed and caption controls apply;
settled states still pause for readability. Cancel discards the partial video. Recent Chrome/Edge on
HTTPS, localhost, or the downloaded HTML are recommended; unsupported browsers show an error instead
of silently producing a choppy recording. Video has no audio and does not auto-loop. The small
pinned `webm-muxer` dependency is bundled into the standalone HTML, with no CDN requests.

**SVG** saves the current frame. **GIF** renders the animation: a chosen number of steps from the
beginning (1–1,000, default 12; stops earlier at normal form), loop or normal form, or just the
current step. Loop-or-normal-form extends the run until the evaluator discovers a repeated state and
exports the first occurrence of that state through the repeat, or runs to normal form and exports
the whole computation. It is cancellable and stops at the 1,000-step safety limit rather than
exporting an unfinished computation. Existing choices are reused; new steps follow the selected
first/random policy (ask uses the first). Exports stop at the requested step even if playback has
already gone further. At 560/720/960 px, with captions if you like, at the speed and theme you are
using. Every frame is painted by the same `paintFrame` as the live view, each settled state is held
for a beat, and the GIF loops.

The encoder (`src/export/gif.ts`) is written out rather than imported, so the app stays one
self-contained file: median-cut palette from a spread of the animation's own frames, LZW, and frame
differencing (only the changed rectangle is stored, identical frames merge into a longer delay — a
diagram is mostly still, so a 10 s run is ~400 kB). Its tests decode the output with an independent
LZW decoder and compare every pixel.

## Semantics

Standard monadic pi-calculus with guarded choice and replicated prefixes.

```
x̄⟨y⟩.P | x(z).Q   →  P | Q{y/z}              the name y itself is received
x̄⟨y⟩.P | !x(z).Q  →  P | Q{y/z} | !x(z).Q   a replica is unfolded, then fires
τ.P               →  P
π.P + …           →  P                       the other branches are discarded
```

Restrictions are kept lifted to the top (`State.nus`) — structural congruence applied eagerly — and
every binder has its own id, so nothing captures and "same name" is `===`. Unused restrictions are
dropped as soon as nothing mentions them.

## How the animation works

The one idea: **every stroke has a key that means the same thing in every state.**

- a drop is `<node uid>:ch` / `:val`; a binder line is `line:<name id>`; a link is `<uid>:link`
- reduction keeps every surviving node's `uid` (substitution rebuilds it, never renames it), and
  replicas are `<uid>~n`, so a replica's strokes can _emerge from_ their server's

So a transition is just two scenes plus a choreography (windows, glows, pulses), and
`evaluate(tr, p)` is a **pure function of progress** — it plays, reverses and scrubs identically.

A step `A → B` is built as `A → M → B`, where `M` is _B drawn with A's slots_: the same picture with
the rule applied and nothing moved. That split is what makes "what the rule did" and "what got
tidied" separately visible.

```
src/core/       syntax, parse, reduce (redexes, replicas, substitution), examples
src/diagram/    layout (slots) → scene (keyed strokes) → transition (A→M→B) → timeline → paint
src/export/     GIF encoder, offline WebM video encoding and timeline samplers
src/ui/         the app: clock, pointer, chips, help, export dialogs
tools/          build (deno bundle → one html), serve, frames (dump a transition as SVGs)
```

`paint.ts` decides everything visual once and draws through a tiny `Painter` interface; there is a
canvas painter for the live view and an SVG painter for export and tests, so what you export is what
you saw.

## Looking at it without a browser

```sh
deno task frames "nu a. (a<m>.0 | a(x).0)" /tmp/out 1 10 1   # source, prefix, moves, frames, names
```

writes `/tmp/out-00.svg … -10.svg`, evenly spaced through the first move. For the live page,
`#ex=server&moves=1&t=1300` opens an example at a given millisecond (`&names=1`, `&dark=1`,
`&play=1`, `&par=1` for all at once also work), and `window.piCalculus` is the running app.

[tromp]: https://tromp.github.io/cl/diagrams.html

## License and acknowledgments

Copyright © 2026 Caden. Licensed under the [MIT License](LICENSE).

The visual notation is inspired by [John Tromp’s lambda diagrams][tromp]; this project applies a
line-and-drop notation to communicating processes. It is not affiliated with or endorsed by Tromp.

WebM export bundles **webm-muxer** by Vanilagy (MIT). Loop detection uses **cyrb53** by bryc (public
domain, with an MIT fallback). Deno’s standard library modules are MIT-licensed build/test
dependencies. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for license texts and sources.
The build embeds the project license and third-party notices in the standalone HTML.
