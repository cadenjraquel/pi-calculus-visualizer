import { assert, assertEquals, assertNotEquals } from "@std/assert";
import { DARK, LIGHT } from "../diagram/paint.ts";
import { App, restSignature, type RestState, saveTypes } from "./app.ts";

const restState = (): RestState => ({
  mode: "idle",
  t: 120,
  total: 3000,
  recs: 5,
  epoch: 0,
  w: 800,
  h: 500,
  dpr: 2,
  zoom: 1,
  panX: 0,
  panY: 0,
  mouse: null,
  focus: null,
  hoverChip: null,
  pending: null,
  toast: "",
  theme: LIGHT.bg,
  names: false,
  parallel: false,
  shift: false,
  gifBusy: false,
  drag: false,
  exprName: null,
  exprStrokes: [],
});

Deno.test("the rest signature is stable for equal states", () => {
  assertEquals(restSignature(restState()), restSignature(restState()));
});

Deno.test("the rest signature changes when any tracked idle input changes", () => {
  const base = restState();
  const sig = restSignature(base);
  const variants: [string, Partial<RestState>][] = [
    ["mode", { mode: "play" }],
    ["t", { t: base.t + 3 }],
    ["total", { total: base.total + 100 }],
    ["recs", { recs: base.recs + 1 }],
    ["epoch", { epoch: base.epoch + 1 }],
    ["w", { w: base.w + 10 }],
    ["h", { h: base.h + 10 }],
    ["dpr", { dpr: 1 }],
    ["zoom", { zoom: 1.5 }],
    ["panX", { panX: 4 }],
    ["panY", { panY: 4 }],
    ["mouse", { mouse: { x: 10, y: 10 } }],
    ["focus", { focus: "x" }],
    ["hoverChip", { hoverChip: "a1:tau" }],
    ["pending", { pending: "a1:tau" }],
    ["toast", { toast: "Stopped: that is a lot of steps." }],
    ["theme", { theme: DARK.bg }],
    ["names", { names: true }],
    ["parallel", { parallel: true }],
    ["shift", { shift: true }],
    ["gifBusy", { gifBusy: true }],
    ["drag", { drag: true }],
    ["exprName", { exprName: "x" }],
    ["exprStrokes", { exprStrokes: ["a1:ch"] }],
  ];
  assert(variants.length > 0);
  for (const [field, change] of variants) {
    assertNotEquals(restSignature({ ...base, ...change }), sig, `signature missed ${field}`);
  }
});

Deno.test("save-as filters cover the export mime types", () => {
  assertEquals(saveTypes("image/gif"), [{ accept: { "image/gif": [".gif"] } }]);
  assertEquals(saveTypes("video/webm"), [{ accept: { "video/webm": [".webm"] } }]);
  assertEquals(saveTypes("image/svg+xml"), [{ accept: { "image/svg+xml": [".svg"] } }]);
  assertEquals(saveTypes("application/octet-stream"), []);
});

Deno.test("resizing invalidates the idle paint cache even when dimensions are unchanged", () => {
  const originals = ["document", "devicePixelRatio"].map((key) =>
    [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const
  );
  try {
    Object.defineProperty(globalThis, "document", {
      configurable: true,
      value: { getElementById: () => ({ clientWidth: 800, clientHeight: 500 }) },
    });
    Object.defineProperty(globalThis, "devicePixelRatio", { configurable: true, value: 1 });
    // Only resize's inputs are needed; do not construct the DOM-driven application.
    const app = Object.assign(Object.create(App.prototype), {
      w: 800,
      h: 500,
      dpr: 1,
      cv: { width: 800, height: 500 },
      restSig: "already painted",
    }) as { resize(): void; restSig: string | null; cv: { width: number; height: number } };
    app.resize();
    assertEquals(app.cv, { width: 800, height: 500 });
    assertEquals(app.restSig, null, "clearing the canvas must force the next idle frame to paint");
  } finally {
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
