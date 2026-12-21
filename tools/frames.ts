/** Render frames of a program's animation to SVG files, for looking at. */
import { parse } from "../src/core/parse.ts";
import { initialState } from "../src/core/reduce.ts";
import { Timeline } from "../src/diagram/timeline.ts";
import { fitView, LIGHT, paintFrame, SvgPainter } from "../src/diagram/paint.ts";

const [src, out, movesArg, nArg, namesArg] = Deno.args;
const moves = Number(movesArg ?? 1);
const n = Number(nArg ?? 10);
const tl = new Timeline(initialState(parse(src as string)));
for (let i = 0; i < moves; i++) {
  const idx = tl.recs.length - 1;
  const r = tl.recs[idx]!.redexes[0];
  if (!r) break;
  tl.fire(idx, r);
}
const W = 560, H = 380;
const times: number[] = [];
for (let i = 0; i <= n; i++) times.push((tl.total * i) / n);
times.forEach((t, i) => {
  const s = tl.sample(t);
  const p = new SvgPainter(W, H, LIGHT.bg);
  paintFrame(p, s.frame, {
    view: fitView(s.frame.bounds, W, H),
    theme: LIGHT,
    names: namesArg === "1",
    focus: null,
    halos: [],
    time: 0,
  });
  Deno.writeTextFileSync(`${out}-${String(i).padStart(2, "0")}.svg`, p.toString());
});
console.log(
  `total ${Math.round(tl.total)}ms; segs: ${
    tl.segs.map((s) => `${s.tr.kind}@${Math.round(s.t0)}`).join(" ")
  }`,
);
