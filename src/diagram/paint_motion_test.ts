import { assert, assertEquals } from "@std/assert";
import { LIGHT, paintFrame, SvgPainter } from "./paint.ts";
import type { Frame } from "./transition.ts";

Deno.test("crossing gaps shrink continuously instead of snapping at half opacity", () => {
  const render = (alpha: number) => {
    const frame: Frame = {
      bounds: { x0: 0, y0: 0, x1: 100, y1: 100 },
      pulses: [],
      prims: [
        {
          key: "drop",
          kind: "drop",
          x0: 50,
          x1: 50,
          y0: 0,
          y1: 100,
          alpha: 1,
          hot: 0,
          carry: 0,
          rep: false,
        },
        {
          key: "line",
          kind: "line",
          line: "nu",
          x0: 0,
          x1: 100,
          y0: 50,
          y1: 50,
          alpha,
          hot: 0,
          carry: 0,
          rep: false,
        },
      ],
    };
    const svg = new SvgPainter(100, 100, LIGHT.bg);
    paintFrame(svg, frame, {
      view: { scale: 1, tx: 0, ty: 0 },
      theme: LIGHT,
      names: false,
      focus: null,
      halos: [],
      time: 0,
    });
    return [...svg.toString().matchAll(/<path d="([^"]+)"/g)].map((m) => m[1]!);
  };
  const a = render(0.499), b = render(0.501);
  assertEquals(a.length, b.length);
  const endY = (s: string) => Number(s.split(" ").at(-1));
  assert(Math.abs(endY(a[0]!) - endY(b[0]!)) < 0.03);
  assertEquals(render(0.01).length, 1); // one complete drop; the near-invisible line is omitted
});
