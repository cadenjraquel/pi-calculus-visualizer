/**
 * The legend. Every specimen is drawn by the same code as the live diagram, from
 * a tiny program, so the legend cannot drift from the notation.
 */

import { parse } from "../core/parse.ts";
import { initialState } from "../core/reduce.ts";
import { layout } from "../diagram/layout.ts";
import { buildScene } from "../diagram/scene.ts";
import { fitView, paintFrame, SvgPainter, type Theme } from "../diagram/paint.ts";
import { staticFrame } from "../diagram/timeline.ts";
import { type Token, typeset } from "./expression.ts";

export interface Specimen {
  src: string;
  title: string;
  text: string;
}

export const SPECIMENS: Specimen[] = [
  {
    src: "nu x. (x<x>.0)",
    title: "νx",
    text: "A restriction is a line with a lid; each use of x hangs from it as its own drop.",
  },
  {
    src: "x<y>.0",
    title: "x̄⟨y⟩",
    text: "An output is a link between two drops: the channel (●) and the value sent (○).",
  },
  {
    src: "x(y).y<y>.0",
    title: "x(y)",
    text:
      "An input is a hook: the channel turns a corner into y's line, and y's uses hang from it.",
  },
  {
    src: "!x(y).0",
    title: "!x(y)",
    text: "A replicated input is the same hook, drawn heavy: a server that never runs out.",
  },
  {
    src: "tau.0 + x(y).0",
    title: "τ and +",
    text: "τ is a diamond: an action with no wire. A dashed rail joins the branches of a choice.",
  },
];

/**
 * What a hovered prim or syntax symbol stands for. With a name, the whole line
 * and all of its uses light up, exactly as app.ts does with `focus`; otherwise
 * the identity carries the exact occurrence keys of one subcomponent.
 */
export interface SpecimenIdentity {
  name: string | null;
  keys: string[];
}

/** Read an identity from a diagram `g[data-key][data-name]` or a syntax `span[data-strokes][data-name]`. */
export function specimenIdentity(
  el: { key?: string; name?: string; strokes?: string },
): SpecimenIdentity {
  if (el.name) return { name: el.name, keys: [] };
  if (el.key) return { name: null, keys: [el.key] };
  if (el.strokes) return { name: null, keys: el.strokes.split(" ").filter((k) => k !== "") };
  return { name: null, keys: [] };
}

/**
 * The wire the live canvas uses (app.ts `draw`): a name identity follows the
 * line and every use (`focus`); bare occurrence keys select those strokes only
 * (`focusKeys`, `expression.strokes`). Empty on both means the neutral picture.
 */
export function specimenFocusParams(id: SpecimenIdentity): {
  focus: string | null;
  focusKeys: readonly string[];
} {
  return id.name !== null && id.name !== ""
    ? { focus: id.name, focusKeys: [] }
    : { focus: null, focusKeys: id.keys };
}

/** Which syntax tokens an identity marks, by occurrence -- never by label. */
export function specimenFollowed(
  token: Pick<Token, "name" | "strokes">,
  id: SpecimenIdentity,
): boolean {
  if (id.name !== null && id.name !== "") return token.name === id.name;
  return id.keys.some((key) => token.strokes.includes(key));
}

export function specimenSvg(
  src: string,
  theme: Theme,
  w = 220,
  h = 130,
  focus: string | null = null,
  focusKeys: readonly string[] = [],
): string {
  const s = initialState(parse(src));
  const frame = staticFrame(buildScene(s, layout(s).slots));
  const p = new SvgPainter(w, h, theme.bg, true);
  paintFrame(p, frame, {
    view: fitView(frame.bounds, w, h, 18, 1.15),
    theme,
    names: true,
    focus,
    // A name already lights its whole family (see app.ts `draw`); keys only for
    // an occurrence picked on its own.
    focusKeys: focus !== null ? [] : focusKeys,
    halos: [],
    time: 0,
  });
  return p.toString(src);
}

/** Diagram and syntax share occurrence keys; name identity follows the line and all its uses. */
export function specimenTokenMatches(
  token: Pick<Token, "name" | "strokes">,
  key: string,
  name: string,
): boolean {
  return name !== "" ? token.name === name : token.strokes.includes(key);
}

export function specimenSyntax(src: string): string {
  const state = initialState(parse(src));
  const escape = (text: string) =>
    text.replace(/&/g, "&amp;").replace(/</g, "&lt;")
      .replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  return typeset(state, () => 0).tokens.map((token) => {
    const interactive = !!token.name || token.strokes.length > 0;
    return `<span data-strokes="${escape(token.strokes.join(" "))}" data-name="${
      escape(token.name ?? "")
    }"${interactive ? ` tabindex="0"` : ""} class="${token.bar ? "output " : ""}${
      token.italic ? "name" : ""
    }">${escape(token.text)}</span>`;
  }).join("");
}
