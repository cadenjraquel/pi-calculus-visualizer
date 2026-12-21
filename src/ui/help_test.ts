import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { parse } from "../core/parse.ts";
import { initialState } from "../core/reduce.ts";
import { buildScene } from "../diagram/scene.ts";
import { layout } from "../diagram/layout.ts";
import { LIGHT } from "../diagram/paint.ts";
import { typeset } from "./expression.ts";
import {
  specimenFocusParams,
  specimenFollowed,
  specimenIdentity,
  SPECIMENS,
  specimenSvg,
  specimenSyntax,
  specimenTokenMatches,
} from "./help.ts";

Deno.test("help specimens show names and link diagram strokes to syntax occurrences", () => {
  for (const specimen of SPECIMENS) {
    const state = initialState(parse(specimen.src));
    const tokens = typeset(state, () => 0).tokens;
    const svg = specimenSvg(specimen.src, LIGHT);
    const syntax = specimenSyntax(specimen.src);
    assertStringIncludes(svg, 'data-key="');
    assertStringIncludes(syntax, 'data-strokes="');
    const prims = buildScene(state, layout(state).slots).prims;
    for (const prim of prims) {
      assertStringIncludes(svg, `data-key="${prim.key}"`);
      if (prim.line === "free") continue; // A free-name header has no syntax binder.
      assert(
        tokens.some((token) => specimenTokenMatches(token, prim.key, prim.name ?? "")),
        `${specimen.src}: unmapped ${prim.key}`,
      );
    }
    for (const prim of prims.filter((p) => p.kind === "line" && p.label)) {
      assertStringIncludes(svg, `>${prim.label}</text>`);
    }
  }
});

Deno.test("specimen identity and focus params use the canvas wire: name first, keys otherwise", () => {
  assertEquals(specimenIdentity({ key: "a1:ch", name: "x" }), { name: "x", keys: [] });
  assertEquals(specimenIdentity({ key: "a1:link", name: "" }), {
    name: null,
    keys: ["a1:link"],
  });
  assertEquals(specimenIdentity({ strokes: "a1:ch a1:stem a1:link" }), {
    name: null,
    keys: ["a1:ch", "a1:stem", "a1:link"],
  });
  assertEquals(specimenIdentity({ strokes: "  " }), { name: null, keys: [] });
  assertEquals(specimenIdentity({}), { name: null, keys: [] });
  assertEquals(specimenFocusParams({ name: "x", keys: [] }), {
    focus: "x",
    focusKeys: [],
  });
  assertEquals(specimenFocusParams({ name: null, keys: ["a1:link"] }), {
    focus: null,
    focusKeys: ["a1:link"],
  });
});

Deno.test("specimen followed picks syntax tokens by occurrence, never by label", () => {
  // Same program as the repeat-label regression: two bound x's, two channels.
  const state = initialState(parse("nu x. (x<x>.0 | (nu x)(x<x>.0))"));
  const tokens = typeset(state, () => 0).tokens;
  const channels = tokens.filter((t) => t.key.endsWith(":ch"));
  assert(channels.length >= 2);
  // A name identity follows the line and every use of one binder only.
  const byName = tokens.filter((token) =>
    specimenFollowed(token, { name: channels[1]!.name!, keys: [] })
  );
  assert(byName.every((token) => token.name === channels[1]!.name));
  // An occurrence identity follows exactly the tokens sharing that key.
  const chi = channels[0]!.strokes[0]!;
  const byKey = tokens.filter((token) => specimenFollowed(token, { name: null, keys: [chi] }));
  assert(byKey.some((t) => t.key.endsWith(":ch")));
  assert(channels.every((c) => c.key !== channels[0]!.key || byKey.includes(c)));
  assertEquals(
    tokens.filter((token) => specimenFollowed(token, { name: null, keys: [] })).length,
    0,
  );
});

Deno.test("focus re-renders the specimen with identical occurrence keys and no out-of-scope lighting", () => {
  const src = "tau.0 + x(y).0";
  const neutral = specimenSvg(src, LIGHT);
  assert(!neutral.includes(LIGHT.focus), "neutral specimen must not carry the focus color");
  // Prim and token names share one internal identity (app.ts hitName/expression.name).
  const state = initialState(parse(src));
  const prims = buildScene(state, layout(state).slots).prims;
  const xId = prims.find((p) => p.name !== undefined)!.name!;
  const byName = specimenSvg(src, LIGHT, 220, 130, xId);
  // The named line and its one use are purple; the rest of the picture dims.
  assertStringIncludes(byName, `stroke="${LIGHT.focus}"`);
  assertStringIncludes(byName, `opacity="0.28"`);
  const tau = prims.find((p) => p.kind === "tau")!;
  // Whatever the focus, the occurrence keys survive untouched.
  for (const svg of [neutral, byName, specimenSvg(src, LIGHT, 220, 130, null, [tau.key])]) {
    for (const prim of prims) assertStringIncludes(svg, `data-key="${prim.key}"`);
  }
  // A bare occurrence lights exactly that stroke: not the channel, not the rail.
  const withTau = specimenSvg(src, LIGHT, 220, 130, null, [tau.key]);
  assertStringIncludes(withTau, `stroke="${LIGHT.focus}"`);
  assertStringIncludes(withTau, `opacity="0.28"`);
  assertEquals(neutral.split(`data-key="`).length, withTau.split(`data-key="`).length);
  // Re-rendering the same focus twice is byte-identical: fixed clock, no drift.
  assertEquals(
    specimenSvg(src, LIGHT, 220, 130, null, [tau.key]),
    withTau,
  );
});

Deno.test("specimen syntax marks interactive tokens for keyboard focus, inert ones not", () => {
  const src = "tau.0 + x(y).0";
  const tokens = typeset(initialState(parse(src)), () => 0).tokens;
  const spans = specimenSyntax(src).match(/<span[^>]*>/g) ?? [];
  assertEquals(spans.length, tokens.length);
  tokens.forEach((token, i) => {
    const interactive = !!token.name || token.strokes.length > 0;
    assertEquals(spans[i]!.includes('tabindex="0"'), interactive, token.key);
  });
});

Deno.test("help hover matches occurrence identity rather than repeated labels", () => {
  const state = initialState(parse("nu x. (x<x>.0 | (nu x)(x<x>.0))"));
  const tokens = typeset(state, () => 0).tokens;
  const channels = tokens.filter((t) => t.key.endsWith(":ch"));
  const names = channels.map((t) => t.name!);
  assertEquals(new Set(names).size, 2);
  const selected = tokens.filter((token) => specimenTokenMatches(token, "line:ignored", names[0]!));
  assert(selected.length > 0);
  assert(selected.every((token) => token.name === names[0]));
  assert(tokens.some((token) => token.name === names[1] && !selected.includes(token)));
  assert(channels.length >= 2);
  assertEquals(
    tokens.filter((token) => specimenTokenMatches(token, channels[0]!.strokes[0]!, ""))
      .filter((token) => token.key.endsWith(":ch")).length,
    1,
  );
});
