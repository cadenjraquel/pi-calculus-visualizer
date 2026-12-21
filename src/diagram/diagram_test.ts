import { assert, assertEquals } from "@std/assert";
import { EXAMPLES } from "../core/examples.ts";
import { parse } from "../core/parse.ts";
import { initialState } from "../core/reduce.ts";
import { layout } from "./layout.ts";
import { buildScene } from "./scene.ts";
import { evaluate } from "./transition.ts";
import { fitView, LIGHT, paintFrame, SvgPainter } from "./paint.ts";
import { staticFrame, Timeline } from "./timeline.ts";

const tl = (src: string) => new Timeline(initialState(parse(src)));

function runAll(src: string, moves: number): Timeline {
  const t = tl(src);
  for (let i = 0; i < moves; i++) {
    const idx = t.recs.length - 1;
    const r = t.recs[idx]!.redexes[0];
    if (!r) break;
    t.fire(idx, r);
  }
  return t;
}

Deno.test("layout: one column per occurrence, no two drops share a cell", () => {
  const s = initialState(parse("nu a. nu b. (a<b>.b<a>.0 | a(c).c<c>.0 | !b(e).e<e>.0)"));
  const scene = buildScene(s, layout(s).slots);
  const cells = new Set<string>();
  for (const p of scene.prims.filter((q) => q.kind === "drop")) {
    const k = `${p.x0},${p.y1}`;
    assert(!cells.has(k), `two drops at ${k}`);
    cells.add(k);
    assert(p.y0 <= p.y1);
  }
});

Deno.test("layout: lines that do not overlap share a band row", () => {
  const s = initialState(parse("(nu a)(a<a>.0) | (nu b)(b<b>.0)"));
  const l = layout(s);
  assertEquals(l.bandRows, 1);
});

Deno.test("every transition starts on the previous scene and ends on the next", () => {
  for (const e of EXAMPLES) {
    const t = runAll(e.source, 5);
    for (const seg of t.segs) {
      const a = evaluate(seg.tr, 0);
      const b = evaluate(seg.tr, 1);
      for (const p of seg.tr.from.prims) {
        const q = a.prims.find((x) => x.key === p.key)!;
        assert(
          q && Math.abs(q.x0 - p.x0) < 1e-6 && Math.abs(q.y1 - p.y1) < 1e-6,
          `${e.id} start ${p.key}`,
        );
        assertEquals(q.alpha, 1);
      }
      for (const p of seg.tr.to.prims) {
        const q = b.prims.find((x) => x.key === p.key)!;
        assert(
          q && Math.abs(q.x0 - p.x0) < 1e-6 && Math.abs(q.y0 - p.y0) < 1e-6 &&
            Math.abs(q.x1 - p.x1) < 1e-6 && Math.abs(q.y1 - p.y1) < 1e-6,
          `${e.id} end ${p.key}`,
        );
        assertEquals(q.alpha, 1);
      }
      // Whatever is not in the next scene must be invisible by the end.
      for (const q of b.prims) {
        if (!seg.tr.to.byKey.has(q.key)) assert(q.alpha < 0.01, `${e.id} ghost ${q.key}`);
      }
    }
  }
});

Deno.test("consecutive transitions join without a jump", () => {
  for (const e of EXAMPLES) {
    const t = runAll(e.source, 5);
    for (let i = 1; i < t.segs.length; i++) {
      const prev = evaluate(t.segs[i - 1]!.tr, 1);
      const next = evaluate(t.segs[i]!.tr, 0);
      for (const q of next.prims) {
        const p = prev.prims.find((x) => x.key === q.key);
        if (p && p.alpha > 0.99) {
          assert(
            Math.abs(p.x0 - q.x0) < 1e-6 && Math.abs(p.y1 - q.y1) < 1e-6,
            `${e.id} seg ${i} ${q.key}`,
          );
        }
      }
    }
  }
});

Deno.test("frames never contain non-finite numbers", () => {
  for (const e of EXAMPLES) {
    const t = runAll(e.source, 4);
    for (let ms = 0; ms <= t.total; ms += 37) {
      for (const p of t.sample(ms).frame.prims) {
        for (const v of [p.x0, p.y0, p.x1, p.y1, p.alpha]) {
          assert(Number.isFinite(v), `${e.id} ${p.key} @${ms}`);
        }
        assert(p.alpha >= -1e-9 && p.alpha <= 1 + 1e-9);
      }
    }
  }
});

Deno.test("a fire step keeps the survivors where they were (nothing moves until settle)", () => {
  const t = tl("nu a. nu b. (a<m>.b<n>.0 | a(x).0 | b(y).0)");
  t.fire(0, t.recs[0]!.redexes[0]!);
  const fire = t.segs[0]!;
  assertEquals(fire.tr.kind, "fire");
  for (const q of fire.tr.to.prims) {
    const p = fire.tr.from.byKey.get(q.key);
    if (p && q.kind !== "line" && q.kind !== "drop") {
      assert(Math.abs(p.x0 - q.x0) < 1e-6 && Math.abs(p.y0 - q.y0) < 1e-6, q.key);
    }
  }
});

Deno.test("the received name's uses are re-hung on the sent name", () => {
  const t = tl("(nu a)(nu b)(a<b>.0 | a(c).c<hi>.0 | b(d).0)");
  t.fire(0, t.recs[0]!.redexes[0]!);
  const fire = t.segs[0]!.tr;
  const drops = [...fire.to.byKey.values()].filter((p) =>
    p.kind === "drop" && fire.from.byKey.get(p.key)?.binder !== p.binder
  );
  assertEquals(drops.length, 1, "c<hi> now hangs from b");
  assert(fire.glows.some((g) => g.color === "carry" && g.keys.includes(drops[0]!.key)));
});

Deno.test("a payload with no use to re-hang still travels the wire to the receiver", () => {
  const t = tl("(nu a)(a<m>.0 | a(x).0)");
  const r = t.recs[0]!.redexes[0]!;
  t.fire(0, r);
  const fire = t.segs[0]!.tr;
  const link = fire.from.byKey.get(`${r.out!.node.uid}:link`)!;
  const dS = fire.from.byKey.get(`${r.out!.node.uid}:ch`)!;
  const dR = fire.from.byKey.get(`${r.inp!.node.uid}:ch`)!;
  const chanLine = fire.from.byKey.get(`line:${r.out!.node.ch.id}`)!;
  const travel = fire.pulses.filter((s) => s.color === "carry");
  assertEquals(travel.length, 1, "one carry pulse, not one per rewired use");
  const pts = travel[0]!.pts;
  // Leaves the output's payload end, crosses the link onto the channel line,
  // and arrives at the bottom of the receiver's channel drop, then fades.
  assertEquals(pts[0], [link.x1, link.y0]);
  assertEquals(pts[1], [link.x0, link.y0]);
  assertEquals(pts[2], [dS.x0, chanLine.y0]);
  assertEquals(pts[3], [dR.x0, chanLine.y0]);
  assertEquals(pts[4], [dR.x0, dR.y1]);
  assert(travel[0]!.t1 > 0.3, "it follows the handshake, not with it");
});

Deno.test("replicas emerge from their server", () => {
  const t = tl("nu a. (!a(x).a<x>.0 | a<m>.0)");
  t.fire(0, t.recs[0]!.redexes[0]!);
  const unfold = t.segs[0]!.tr;
  assertEquals(unfold.kind, "unfold");
  assert(unfold.spawn.size > 0);
  const mid = evaluate(unfold, 0);
  for (const [k, src] of unfold.spawn) {
    const p = mid.prims.find((x) => x.key === k)!;
    const s = unfold.from.byKey.get(src)!;
    assert(Math.abs(p.x0 - s.x0) < 1e-6 && Math.abs(p.y1 - s.y1) < 1e-6);
    assertEquals(p.alpha, 0);
  }
});

Deno.test("branching: firing another redex from an earlier state replaces the future", () => {
  const t = tl("nu a. nu b. (a<m>.0 | a(x).0 | b<n>.0 | b(y).0)");
  const r = t.recs[0]!.redexes;
  assertEquals(r.length, 2);
  t.fire(0, r[0]!);
  const end = t.recs.length;
  t.fire(end - 1, t.recs[end - 1]!.redexes[0]!);
  assert(t.recs.length > end);
  t.fire(0, r[1]!);
  assertEquals(t.recs.length, end, "the old future was cut away");
});

Deno.test("the svg painter emits a well-formed document", () => {
  const t = runAll("nu a. (tau.a<m>.0 | a(x).tau.0 + b(y).0)", 2);
  for (const ms of [0, 300, 900, t.total]) {
    const f = t.sample(ms).frame;
    const p = new SvgPainter(600, 400, LIGHT.bg);
    paintFrame(p, f, {
      view: fitView(f.bounds, 600, 400),
      theme: LIGHT,
      names: true,
      focus: null,
      halos: [],
      time: 0,
    });
    const svg = p.toString();
    assert(!/NaN|undefined|Infinity/.test(svg));
    assertEquals((svg.match(/<svg/g) ?? []).length, 1);
  }
});

Deno.test("static frame of the start state has every stroke fully opaque", () => {
  const t = tl("(nu a)(a<m>.0 | a(x).0)");
  assert(staticFrame(t.recs[0]!.scene).prims.every((p) => p.alpha === 1));
});
