/**
 * The app: a canvas, a clock, and the controls that move the clock.
 *
 * Everything that is true about the picture lives in `Timeline` (pure) and
 * `paintFrame` (pure). This file owns only time -- playing, scrubbing, stepping
 * back -- and the pointer: hovering a name follows it, clicking a glowing pair
 * fires it. There is one source of truth for "where are we": `t`, in
 * milliseconds along the timeline.
 */

import { exampleById, EXAMPLES } from "../core/examples.ts";
import { parse, ParseError } from "../core/parse.ts";
import { initialState, maximalSet, type Redex, unambiguous } from "../core/reduce.ts";
import {
  CanvasPainter,
  DARK,
  fitView,
  type Halo,
  LIGHT,
  paintFrame,
  SvgPainter,
  type Theme,
  type View,
} from "../diagram/paint.ts";
import { type Rec, type Sample, Timeline } from "../diagram/timeline.ts";
import type { EvalPrim } from "../diagram/transition.ts";
import { renderGif } from "../export/render.ts";
import { gifAutoRange, gifRunRange } from "../export/range.ts";
import { renderVideo } from "../export/video.ts";
import {
  specimenFocusParams,
  specimenFollowed,
  type SpecimenIdentity,
  specimenIdentity,
  SPECIMENS,
  specimenSvg,
  specimenSyntax,
} from "./help.ts";
import {
  expressionFrame,
  expressionProgress,
  ExpressionView,
  linkHighlights,
} from "./expression.ts";

type Mode = "idle" | "play" | "goto";
export type Policy = "first" | "random" | "ask";

/**
 * Everything the idle picture depends on. While the clock rests, a frame whose
 * rest state signs equal to the previous frame's draws identical pixels, so the
 * frame loop may skip the paint entirely -- the ready-ring pulse (driven by
 * wall-clock time) intentionally freezes while paused.
 *
 * Fields that change outside the frame loop (toast expiry via its timeout,
 * hover state via DOM events on the canvas and the expression, the export
 * dialog's busy flag) are included so those changes are picked up by the next
 * signature check. The help popup's specimens redraw on their own pointer
 * events and never depend on a frame, so they need no term here.
 */
export interface RestState {
  mode: Mode;
  /** Rounded clock position: sub-millisecond drift while resting is not a repaint. */
  t: number;
  total: number;
  recs: number;
  /** Bumped on every program load: a fresh timeline with equal lengths is still a new picture. */
  epoch: number;
  w: number;
  h: number;
  dpr: number;
  zoom: number;
  panX: number;
  panY: number;
  mouse: { x: number; y: number } | null;
  focus: string | null;
  hoverChip: string | null;
  pending: string | null;
  toast: string;
  theme: string;
  names: boolean;
  /** All-at-once mode: it changes which pairs a hover lights. */
  parallel: boolean;
  /** Shift is down: a click fires one interaction alone, so the hover preview shrinks to it. */
  shift: boolean;
  gifBusy: boolean;
  drag: boolean;
  exprName: string | null;
  exprStrokes: string[];
}

export function restSignature(s: RestState): string {
  return [
    s.mode,
    String(Math.round(s.t)),
    String(s.total),
    String(s.recs),
    String(s.epoch),
    String(s.w),
    String(s.h),
    String(s.dpr),
    String(s.zoom),
    String(s.panX),
    String(s.panY),
    s.mouse === null ? "" : `${Math.round(s.mouse.x)},${Math.round(s.mouse.y)}`,
    s.focus ?? "",
    s.hoverChip ?? "",
    s.pending ?? "",
    s.toast,
    s.theme,
    s.names ? "1" : "0",
    s.parallel ? "1" : "0",
    s.shift ? "1" : "0",
    s.gifBusy ? "1" : "0",
    s.drag ? "1" : "0",
    s.exprName ?? "",
    s.exprStrokes.join(" "),
  ].join("|");
}

const ICON = {
  play: `<svg viewBox="0 0 24 24"><path d="M8 5.5v13l11-6.5z" fill="currentColor"/></svg>`,
  pause:
    `<svg viewBox="0 0 24 24"><path d="M7 5h3.6v14H7zM13.4 5H17v14h-3.6z" fill="currentColor"/></svg>`,
  back:
    `<svg viewBox="0 0 24 24"><path d="M17 5.5v13L8 12z M6 5h2.2v14H6z" fill="currentColor"/></svg>`,
  fwd:
    `<svg viewBox="0 0 24 24"><path d="M7 5.5v13L16 12z M15.8 5H18v14h-2.2z" fill="currentColor"/></svg>`,
  start:
    `<svg viewBox="0 0 24 24"><path d="M6 5h2.2v14H6z M18 5.5v13L9.5 12z" fill="currentColor"/></svg>`,
  end:
    `<svg viewBox="0 0 24 24"><path d="M15.8 5H18v14h-2.2z M6 5.5v13L14.5 12z" fill="currentColor"/></svg>`,
};

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const SAVE_EXTS: Record<string, string> = {
  "image/gif": "gif",
  "video/webm": "webm",
  "image/svg+xml": "svg",
};

/** The file-type filter offered by the Save As dialog for a mime type. */
export function saveTypes(mime: string): { accept: Record<string, string[]> }[] {
  const ext = SAVE_EXTS[mime];
  return ext ? [{ accept: { [mime]: [`.${ext}`] } }] : [];
}

interface SaveHandle {
  createWritable(): { write(chunk: Blob): Promise<void>; close(): Promise<void> };
}

interface SavePickerOptions {
  suggestedName?: string;
  types?: { accept: Record<string, string[]> }[];
}

/**
 * Save through the browser's own Save As dialog when it exists (File System
 * Access API on secure origins such as localhost); the user picks the name and
 * location, and cancelling saves nothing, as chosen. Elsewhere (for instance
 * opening the app over the Tailscale address, which is plain http) the dialog
 * is unavailable and the suggested name downloads directly instead.
 */
export async function saveAs(blob: Blob, suggestedName: string, mime: string): Promise<void> {
  const pick = (globalThis as unknown as {
    showSaveFilePicker?: (opts?: SavePickerOptions) => Promise<SaveHandle>;
  }).showSaveFilePicker;
  if (!pick) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = suggestedName;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
    return;
  }
  const handle = await pick({ suggestedName, types: saveTypes(mime) });
  const io = handle.createWritable();
  await io.write(blob);
  await io.close();
}

/**
 * Must the user choose before the run can go on? Under "ask", yes whenever the
 * ready interactions leave a choice: more than one of them, or -- all at once --
 * a conflict between them (without one, the maximal set is the only step).
 */
export function awaitsChoice(rec: Rec, policy: Policy, parallel: boolean): boolean {
  return policy === "ask" && (parallel ? !unambiguous(rec.redexes) : rec.redexes.length > 1);
}

/**
 * Fire the next step the choice policy allows from the end of the run. This is
 * the action the policy select names, and it is what the transport controls
 * perform when the clock runs off the end. One at a time, a step is one redex;
 * all at once, it is a maximal set of independent ones picked by the same policy.
 * Returns false when nothing can happen: a detected loop (the run already ends
 * in its own twin), the safety caps on records and on agents in a state (see
 * `Timeline.stopReason`), a normal form, or -- under "ask" --
 * a choice the user must make on the glowing pairs.
 */
export function extendRun(
  timeline: Timeline,
  policy: Policy,
  force = false,
  parallel = false,
): boolean {
  const rec = timeline.recs[timeline.recs.length - 1] as Rec;
  if (timeline.loopTo !== null) return false;
  if (timeline.stopReason !== null || rec.redexes.length === 0) return false;
  if (!force && awaitsChoice(rec, policy, parallel)) return false;
  const last = timeline.recs.length - 1;
  if (parallel) {
    timeline.fireAll(last, maximalSet(rec.redexes, policy === "random" ? "random" : "first"));
    return true;
  }
  const pick = policy === "random"
    ? rec.redexes[Math.floor(Math.random() * rec.redexes.length)]
    : rec.redexes[0];
  timeline.fire(last, pick as Redex);
  return true;
}

/**
 * Whether the forward control can act at clock position `t`: a next resting
 * state to animate to, a redex for the policy to pick (or, under "ask", to be
 * offered), or a detected loop the clock can wrap into. Only a true end -- no
 * loop, nothing left to fire -- leaves the forward control without an action.
 */
export function forwardable(timeline: Timeline, t: number): boolean {
  if (timeline.recs.some((r) => r.kind !== "unfold" && r.time > t + 0.6)) return true;
  if (timeline.loopTime !== null && t >= timeline.total - 0.5) return true;
  return timeline.loopTo === null &&
    (timeline.recs[timeline.recs.length - 1] as Rec).redexes.length > 0;
}

export class App {
  private tl!: Timeline;
  private lastSave: { blob: Blob; name: string; mime: string } | null = null;
  private t = 0;
  private mode: Mode = "idle";
  private goal = 0;
  private speed = 1;
  private policy: Policy = "first";
  private names = false;
  private parallel = false;
  private shift = false;
  private theme: Theme = LIGHT;
  private themeManual = false;
  private epoch = 0;
  private source = "";
  private exampleId: string | null = null;

  private expression = new ExpressionView($("expression") as unknown as SVGSVGElement);
  private cv = $<HTMLCanvasElement>("cv");
  private ctx = this.cv.getContext("2d") as CanvasRenderingContext2D;
  private w = 0;
  private h = 0;
  private dpr = 1;

  // pointer
  private mouse: { x: number; y: number } | null = null;
  private focus: string | null = null;
  private hoverChip: string | null = null;
  private pending: string | null = null;
  private zoom = 1;
  private pan = { x: 0, y: 0 };
  private drag: { x: number; y: number; px: number; py: number; moved: boolean } | null = null;

  private last = performance.now();
  private lastView: View = { scale: 1, tx: 0, ty: 0 };
  private lastSample: Sample | null = null;
  private lastHalos: { halo: Halo; key: string }[] = [];
  private uiKey = "";
  /** Signature of the last idle paint; null forces the next idle frame to paint. */
  private restSig: string | null = null;
  private toast = "";
  private lastPlayIcon = "";
  private runningToEnd = false;
  /** While playing, pause briefly on each state so the ready marks can be seen (ms timestamp). */
  private holdUntil = 0;

  constructor() {
    $("btn-start").innerHTML = ICON.start;
    $("btn-back").innerHTML = ICON.back;
    $("btn-fwd").innerHTML = ICON.fwd;
    $("btn-end").innerHTML = ICON.end;
    this.buildExamples();
    this.bind();
    this.resize();
    new ResizeObserver(() => this.resize()).observe($("stage"));
    const scheme = matchMedia("(prefers-color-scheme: dark)");
    if (scheme.matches) this.setTheme(true);
    scheme.addEventListener("change", (e) => {
      if (!this.themeManual) this.setTheme(e.matches);
    });
    this.loadFromHash();
    addEventListener("hashchange", () => this.loadFromHash());
    requestAnimationFrame((now) => this.frame(now));
  }

  // --- program ------------------------------------------------------------------

  private loadFromHash() {
    const h = new URLSearchParams(location.hash.slice(1));
    const ex = h.get("ex");
    const p = h.get("p");
    const fallback = exampleById("mobility") as NonNullable<ReturnType<typeof exampleById>>;
    const example = ex ? exampleById(ex) : undefined;
    const src = p ?? example?.source ?? fallback.source;
    this.exampleId = p ? null : (example ?? fallback).id;
    this.setProgram(src, false);
    if (h.get("names") === "1") this.setNames(true);
    this.setParallel(h.get("par") === "1", false);
    if (h.get("dark") === "1") {
      this.themeManual = true;
      this.setTheme(true);
    }
    if (h.get("dark") === "0") {
      this.themeManual = true;
      this.setTheme(false);
    }
    const moves = Number(h.get("moves") ?? 0);
    for (let i = 0; i < moves; i++) if (!extendRun(this.tl, "first", true, this.parallel)) break;
    const at = h.get("t");
    if (at !== null) this.t = Math.min(Number(at), this.tl.total);
    else if (moves > 0) this.t = this.tl.total;
    this.wrapLoop();
    if (h.get("play") === "1") this.play();
  }

  setProgram(src: string, pushHash = true): boolean {
    let state;
    try {
      state = initialState(parse(src));
    } catch (e) {
      this.showError(e instanceof ParseError || e instanceof Error ? e.message : String(e));
      return false;
    }
    this.showError("");
    this.source = src;
    this.epoch++;
    this.tl = new Timeline(state);
    this.expression.reset();
    $("expression-scroll").scrollLeft = 0;
    this.focus = null;
    this.hoverChip = null;
    this.mouse = null;
    this.holdUntil = 0;
    this.t = 0;
    this.mode = "idle";
    this.pending = null;
    this.zoom = 1;
    this.pan = { x: 0, y: 0 };
    ($("src") as HTMLTextAreaElement).value = src;
    const ex = this.exampleId ? exampleById(this.exampleId) : undefined;
    ($("examples") as HTMLSelectElement).value = ex ? ex.id : "custom";
    $("blurb").textContent = ex?.blurb ?? "";
    $("blurb").classList.toggle("on", !!ex);
    $("blurb").dataset.has = ex ? "1" : "";
    if (pushHash) this.writeHash();
    return true;
  }

  private writeHash() {
    const h = new URLSearchParams();
    if (this.exampleId) h.set("ex", this.exampleId);
    else h.set("p", this.source);
    if (this.parallel) h.set("par", "1");
    history.replaceState(null, "", `#${h.toString()}`);
  }

  private showError(msg: string) {
    const e = $("err");
    e.textContent = msg;
    e.classList.toggle("on", msg !== "");
  }

  private buildExamples() {
    const sel = $("examples") as HTMLSelectElement;
    sel.innerHTML = EXAMPLES.map((e) => `<option value="${e.id}">${e.name}</option>`).join("") +
      `<option value="custom">Your own…</option>`;
    sel.onchange = () => {
      if (sel.value === "custom") {
        this.toggleEditor(true);
        return;
      }
      const ex = exampleById(sel.value);
      if (ex) {
        this.exampleId = ex.id;
        this.setProgram(ex.source);
      }
    };
  }

  // --- time ---------------------------------------------------------------------

  private get resting(): boolean {
    return (this.mode === "idle" || this.holdUntil > 0) &&
      this.tl.recs.some((r) => r.kind !== "unfold" && Math.abs(r.time - this.t) < 0.6);
  }

  private get restIndex(): number {
    return this.tl.recs.findIndex((r) => r.kind !== "unfold" && Math.abs(r.time - this.t) < 0.6);
  }

  /**
   * The timeline ends in a state the run has already visited, drawn identically to
   * it. Running off that end continues from the earlier twin, so a looping program
   * cycles through the steps it already has instead of generating new ones.
   */
  private wrapLoop(): boolean {
    const to = this.tl.loopTime;
    if (to === null || this.t < this.tl.total - 0.5) return false;
    this.t = to;
    return true;
  }

  play() {
    this.wrapLoop();
    if (this.t >= this.tl.total - 0.5) this.extend();
    this.mode = "play";
    this.holdUntil = 0;
    this.pending = null;
  }

  pause() {
    this.mode = "idle";
    this.holdUntil = 0;
  }

  /** Decide what happens at the end of the timeline. Returns false if nothing can. */
  private extend(force = false): boolean {
    return extendRun(this.tl, this.policy, force, this.parallel);
  }

  private stepForward() {
    // At the end of a looping run the clock may rest on the repeat before it
    // wraps: wrap first, so stepping forward continues the cycle.
    this.wrapLoop();
    const after = this.tl.recs.find((r) => r.kind !== "unfold" && r.time > this.t + 0.6);
    if (after) {
      this.goal = after.time;
      this.mode = "goto";
      return;
    }
    if (this.extend()) {
      this.goal = this.tl.total;
      this.mode = "goto";
      return;
    }
    // Nothing can fire: the record says why, and the control must say so too.
    const rec = this.tl.recs[this.tl.recs.length - 1] as Rec;
    const stopped = this.stopMessage();
    if (stopped) {
      this.say(stopped);
    } else if (awaitsChoice(rec, this.policy, this.parallel)) {
      this.say("Several interactions are ready: click one of the glowing pairs.");
    }
  }

  /** Why the run stopped growing on its own, if a safety cap is the reason. */
  private stopMessage(): string | null {
    const why = this.tl.stopReason;
    if (why === null) return null;
    return why === "growth"
      ? "Stopped: the program is growing too fast."
      : "Stopped: that is a lot of steps.";
  }

  /** Run to the end: extend under the policy until the run cannot grow, then rest there. */
  private async runToEnd() {
    if (this.runningToEnd) return;
    this.runningToEnd = true;
    try {
      // Each step lays out and hashes a state; yielding between them keeps the
      // page responsive over up to 3,500 synchronous steps.
      while (this.extend()) await new Promise<void>((r) => setTimeout(r, 0));
    } finally {
      this.runningToEnd = false;
    }
    this.seek(this.tl.total);
    const rec = this.tl.recs[this.tl.recs.length - 1] as Rec;
    if (this.tl.loopTo === null && rec.redexes.length > 0) {
      this.say(
        this.stopMessage() ?? "Several interactions are ready: click one of the glowing pairs.",
      );
    }
  }

  private stepBack() {
    const before = [...this.tl.recs].reverse().find((r) =>
      r.kind !== "unfold" && r.time < this.t - 0.6
    );
    this.goal = before ? before.time : 0;
    this.mode = "goto";
  }

  private seek(ms: number) {
    this.t = Math.max(0, Math.min(ms, this.tl.total));
    this.wrapLoop();
    this.mode = "idle";
  }

  /**
   * Fire what the user picked. One at a time that is `r` alone; all at once it is
   * the maximal step that includes `r`, unless `alone` (Shift) asks for `r` by itself.
   */
  private fireRedex(r: Redex, alone = false) {
    const idx = this.restIndex;
    if (idx < 0) return;
    const set = this.parallel && !alone
      ? maximalSet((this.tl.recs[idx] as Rec).redexes, "first", r)
      : [r];
    const start = this.tl.fireAll(idx, set);
    this.holdUntil = 0;
    this.goal = this.tl.total;
    this.t = Math.min(this.t, start);
    this.mode = this.mode === "play" ? "play" : "goto";
    this.pending = null;
  }

  private say(msg: string) {
    this.toast = msg;
    setTimeout(() => {
      if (this.toast === msg) this.toast = "";
    }, 2600);
  }

  // --- pointer ------------------------------------------------------------------

  private bind() {
    const on = (id: string, f: () => void) => ($(id).onclick = f);
    on("btn-start", () => this.seek(0));
    on("btn-back", () => this.stepBack());
    on("btn-play", () => (this.mode === "play" ? this.pause() : this.play()));
    on("btn-fwd", () => this.stepForward());
    on("btn-end", () => void this.runToEnd());
    on("btn-names", () => this.setNames(!this.names));
    on("par-one", () => this.setParallel(false));
    on("par-all", () => this.setParallel(true));
    on("btn-theme", () => {
      this.themeManual = true;
      this.setTheme(this.theme === LIGHT);
    });
    on("btn-edit", () => this.toggleEditor());
    on("btn-apply", () => {
      this.exampleId = null;
      this.setProgram(($("src") as HTMLTextAreaElement).value);
    });
    on("btn-export", () => this.exportSvg());
    on("btn-animation", () => this.toggleGif(true));
    ($("export-format") as HTMLSelectElement).onchange = () => {
      $("gif-go").textContent = ($("export-format") as HTMLSelectElement).value === "video"
        ? "Render video"
        : "Render GIF";
    };
    on("gif-close", () => this.toggleGif(false));
    on("gif-go", () => void this.exportGif());
    on("gif-cancel", () => (this.gifCancel = true));
    $("gif-save").onclick = (e) => {
      e.preventDefault();
      if (this.lastSave) {
        const { blob, name, mime } = this.lastSave;
        void saveAs(blob, name, mime).catch(() => {});
      }
    };
    ($("gif-range") as HTMLSelectElement).onchange = () => {
      ($("gif-steps") as HTMLInputElement).disabled =
        ($("gif-range") as HTMLSelectElement).value !== "run";
    };
    $("gif").onclick = (e) => {
      if (e.target === $("gif") && !this.gifBusy) this.toggleGif(false);
    };
    on("btn-help", () => this.toggleHelp(true));
    on("help-close", () => this.toggleHelp(false));
    $("help").onclick = (e) => {
      if (e.target === $("help")) this.toggleHelp(false);
    };

    const range = $("scrub") as HTMLInputElement;
    range.oninput = () => this.seek(Number(range.value));
    const speed = $("speed") as HTMLInputElement;
    speed.oninput = () => {
      // Incomplete/invalid edits must not poison the playback clock.
      if (speed.validity.valid) this.speed = speed.valueAsNumber;
    };
    speed.onchange = () => {
      if (!speed.reportValidity()) speed.value = String(this.speed);
    };
    ($("policy") as HTMLSelectElement).onchange = (e) => {
      this.policy = (e.target as HTMLSelectElement).value as Policy;
    };
    ($("src") as HTMLTextAreaElement).onkeydown = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter") $("btn-apply").click();
      e.stopPropagation();
    };

    const cv = this.cv;
    cv.onpointermove = (e) => {
      const r = cv.getBoundingClientRect();
      this.mouse = { x: e.clientX - r.left, y: e.clientY - r.top };
      this.shift = e.shiftKey;
      if (this.drag) {
        const dx = e.clientX - this.drag.x;
        const dy = e.clientY - this.drag.y;
        if (Math.abs(dx) + Math.abs(dy) > 4) this.drag.moved = true;
        this.pan = { x: this.drag.px + dx, y: this.drag.py + dy };
      }
    };
    cv.onpointerleave = () => {
      this.mouse = null;
      this.focus = null;
    };
    cv.onpointerdown = (e) => {
      cv.setPointerCapture(e.pointerId);
      this.drag = { x: e.clientX, y: e.clientY, px: this.pan.x, py: this.pan.y, moved: false };
    };
    cv.onpointerup = (e) => {
      const d = this.drag;
      this.drag = null;
      cv.releasePointerCapture(e.pointerId);
      this.shift = e.shiftKey;
      if (d && !d.moved) this.click(e.shiftKey);
    };
    cv.ondblclick = () => {
      this.zoom = 1;
      this.pan = { x: 0, y: 0 };
    };
    cv.onwheel = (e) => {
      e.preventDefault();
      const r = cv.getBoundingClientRect();
      const mx = e.clientX - r.left;
      const my = e.clientY - r.top;
      const k = Math.exp(-e.deltaY * 0.0015);
      const nz = Math.max(0.3, Math.min(6, this.zoom * k));
      const f = nz / this.zoom;
      // Keep the point under the cursor fixed.
      const cx = mx - this.w / 2;
      const cy = my - this.h / 2;
      this.pan = { x: cx - f * (cx - this.pan.x), y: cy - f * (cy - this.pan.y) };
      this.zoom = nz;
    };

    addEventListener("keyup", (e) => (this.shift = e.shiftKey));
    addEventListener("blur", () => (this.shift = false));
    addEventListener("keydown", (e) => {
      this.shift = e.shiftKey;
      if (this.gifBusy || e.ctrlKey || e.metaKey || e.altKey) return;
      const k = e.key;
      if (
        k !== "Escape" && e.target instanceof HTMLElement &&
        (e.target.matches("input, textarea, select") || e.target.isContentEditable)
      ) return;
      if (k === " ") {
        e.preventDefault();
        $("btn-play").click();
      } else if (k === "ArrowRight") this.stepForward();
      else if (k === "ArrowLeft") this.stepBack();
      else if (k === "Home") this.seek(0);
      else if (k === "End") $("btn-end").click();
      else if (k === "n" || k === "N") this.setNames(!this.names);
      else if (k === "t" || k === "T") {
        this.themeManual = true;
        this.setTheme(this.theme === LIGHT);
      } else if (k === "e" || k === "E") this.toggleEditor();
      else if (k === "p" || k === "P") this.setParallel(!this.parallel);
      else if (k === "?" || k === "h") this.toggleHelp(true);
      else if (k === "Escape") {
        this.pending = null;
        this.toggleHelp(false);
        if (!this.gifBusy) this.toggleGif(false);
      } else {
        const pick = readyDigit(e);
        const r = pick ? this.readyRedexes()[pick.digit - 1] : undefined;
        if (r) this.fireRedex(r, pick?.alone);
      }
    });
  }

  private setNames(on: boolean) {
    this.names = on;
    $("btn-names").classList.toggle("on", on);
  }

  private setParallel(on: boolean, write = true) {
    this.parallel = on;
    $("par-one").classList.toggle("on", !on);
    $("par-one").setAttribute("aria-pressed", String(!on));
    $("par-all").classList.toggle("on", on);
    $("par-all").setAttribute("aria-pressed", String(on));
    if (write) this.writeHash();
  }

  private setTheme(dark: boolean) {
    this.theme = dark ? DARK : LIGHT;
    document.documentElement.dataset.theme = dark ? "dark" : "light";
    $("btn-theme").classList.toggle("on", dark);
    $("btn-theme").textContent = dark ? "Light" : "Dark";
  }

  private toggleEditor(open?: boolean) {
    const ed = $("editor");
    const on = open ?? !ed.classList.contains("open");
    ed.classList.toggle("open", on);
    $("btn-edit").classList.toggle("on", on);
    if (on) ($("src") as HTMLTextAreaElement).focus();
  }

  private toggleHelp(on: boolean) {
    const h = $("help");
    if (on) {
      // Term and prose above, the drawing in the middle, the full expression below.
      $("help-specimens").innerHTML = SPECIMENS.map((s) =>
        `<figure data-src="${s.src}"><figcaption><b>${s.title}</b><span class="specimen-text">${s.text}</span></figcaption>${
          specimenSvg(s.src, this.theme)
        }<span class="specimen-syntax">${specimenSyntax(s.src)}</span></figure>`
      ).join("");
      $("help-specimens").querySelectorAll<HTMLElement>("figure").forEach((figure) =>
        this.wireSpecimen(figure)
      );
    }
    h.classList.toggle("open", on);
  }

  /**
   * One bidirectional occurrence link per specimen -- the mirror of the live
   * canvas. Hovering a stroke lights the specimen's own strokes *and* the
   * matching syntax tokens; hovering (or keyboard-focusing) a syntax symbol
   * lights the drawing's strokes back. Both directions run through
   * `specimenSvg`'s `paintFrame` focus wire (occurrence keys, never labels), so
   * the same deterministic rendering the main view uses drives the highlight,
   * and the popup clocks stay fixed and reversible.
   */
  private wireSpecimen(figure: HTMLElement) {
    const src = figure.dataset.src ?? "";
    let current = "";
    const redraw = (id: SpecimenIdentity | null) => {
      const focus = id ? specimenFocusParams(id) : { focus: null, focusKeys: [] as string[] };
      const stamp = `${focus.focus ?? ""}|${focus.focusKeys.join(" ")}`;
      if (stamp === current) return;
      current = stamp;
      const svg = figure.querySelector("svg");
      if (svg) {
        svg.outerHTML = specimenSvg(src, this.theme, 220, 130, focus.focus, focus.focusKeys);
      }
      figure.querySelectorAll<HTMLElement>(".specimen-syntax span").forEach((token) => {
        token.classList.toggle(
          "followed",
          !!id && specimenFollowed(
            {
              name: token.dataset.name || undefined,
              strokes: token.dataset.strokes?.split(" ") ?? [],
            },
            id,
          ),
        );
      });
    };
    figure.addEventListener("pointerover", (event) => {
      const target = event.target as Element;
      if (target.closest(".specimen-syntax")) {
        const token = target.closest<HTMLElement>(".specimen-syntax span[data-strokes]");
        redraw(token ? specimenIdentity(token.dataset) : null);
        return;
      }
      const prim = target.closest<SVGGElement>("g[data-key]");
      redraw(prim ? specimenIdentity(prim.dataset) : null);
    });
    figure.addEventListener("pointerleave", () => redraw(null));
    figure.addEventListener("focusin", (event) => {
      const el = event.target as Element | null;
      const token = el?.closest?.(".specimen-syntax span[data-strokes]");
      if (token) redraw(specimenIdentity((token as HTMLElement).dataset));
    });
    figure.addEventListener("focusout", (event) => {
      if (!figure.contains(event.relatedTarget as Node)) redraw(null);
    });
  }

  private gifBusy = false;
  private gifCancel = false;
  private gifUrl = "";

  private toggleGif(on: boolean) {
    if (this.gifBusy) return;
    if (on && !$("gif").classList.contains("open")) {
      ($("export-speed") as HTMLInputElement).value = String(this.speed);
    }
    $("gif").classList.toggle("open", on);
  }

  /** The part of the timeline to export, extending the run if there is nothing yet. */
  private async gifRange(kind: string): Promise<{ from: number; to: number } | null> {
    if (kind === "auto") {
      return await gifAutoRange(this.tl, () => this.extend(true), () => this.gifCancel);
    }
    if (kind === "run") {
      return gifRunRange(
        this.tl,
        Number(($("gif-steps") as HTMLInputElement).value),
        () => this.extend(true),
      );
    }
    let move = (this.tl.recs[this.lastSample?.state ?? 0] as Rec).move;
    const seg = this.lastSample?.seg;
    if (seg) move = seg.move;
    if (move === 0) {
      if (this.tl.moves === 0) this.extend(true);
      move = 1;
    }
    const segs = this.tl.segs.filter((x) => x.move === move);
    if (segs.length === 0) return null;
    return {
      from: (segs[0] as { t0: number }).t0,
      to: (segs[segs.length - 1] as { t1: number }).t1,
    };
  }

  private async exportGif() {
    if (this.gifBusy) return;
    const kind = ($("gif-range") as HTMLSelectElement).value;
    if (kind === "run" && !($("gif-steps") as HTMLInputElement).reportValidity()) return;
    const speedInput = $("export-speed") as HTMLInputElement;
    if (!speedInput.reportValidity()) return;
    const exportSpeed = speedInput.valueAsNumber;
    this.pause();
    const status = $("gif-status");
    const video = ($("export-format") as HTMLSelectElement).value === "video";
    const width = Number(($("gif-size") as HTMLSelectElement).value);
    this.gifBusy = true;
    this.gifCancel = false;
    $("gif-go").toggleAttribute("disabled", true);
    $("gif-cancel").hidden = false;
    $("gif-result").hidden = true;
    $("gif-bar").classList.add("on");
    const bar = $("gif-bar").firstElementChild as HTMLElement;
    try {
      status.textContent = kind === "auto"
        ? "Extending until a loop repeats or normal form…"
        : "Preparing…";
      const range = await this.gifRange(kind);
      if (!range) {
        status.textContent = this.gifCancel
          ? "Cancelled."
          : "Nothing to animate: no interaction is possible in this program.";
        return;
      }
      const made = await (video ? renderVideo : renderGif)(
        this.tl,
        {
          ...range,
          width,
          height: Math.round(width * 0.625),
          speed: exportSpeed,
          theme: this.theme,
          names: this.names,
          captions: ($("gif-captions") as HTMLInputElement).checked,
        },
        (f) => {
          bar.style.width = `${Math.round(f * 100)}%`;
          status.textContent = `Rendering… ${Math.round(f * 100)}%`;
        },
        () => this.gifCancel,
      );
      if (!made) {
        status.textContent = "Cancelled.";
      } else {
        if (this.gifUrl) URL.revokeObjectURL(this.gifUrl);
        this.gifUrl = URL.createObjectURL(
          new Blob([made.bytes as BlobPart], { type: video ? "video/webm" : "image/gif" }),
        );
        const image = $("gif-img") as HTMLImageElement;
        const player = $("video-preview") as HTMLVideoElement;
        image.hidden = video;
        player.hidden = !video;
        player.pause();
        image.removeAttribute("src");
        player.removeAttribute("src");
        if (video) {
          player.src = this.gifUrl;
          player.load();
        } else image.src = this.gifUrl;
        $("gif-save").textContent = video ? "Save video" : "Save GIF";
        this.lastSave = {
          blob: new Blob([made.bytes.buffer as ArrayBuffer], {
            type: video ? "video/webm" : "image/gif",
          }),
          name: video ? "pi-calculus.webm" : "pi-calculus.gif",
          mime: video ? "video/webm" : "image/gif",
        };
        $("gif-result").hidden = false;
        const size = made.bytes.length >= 1024 * 1024
          ? `${(made.bytes.length / (1024 * 1024)).toFixed(1)} MB`
          : `${(made.bytes.length / 1024).toFixed(0)} kB`;
        status.textContent = `${size} · ${made.seconds.toFixed(1)} s`;
        if (!video) (globalThis as unknown as { lastGif: Uint8Array }).lastGif = made.bytes;
      }
    } catch (e) {
      status.textContent = `Could not render: ${e instanceof Error ? e.message : e}`;
    } finally {
      this.gifBusy = false;
      $("gif-go").toggleAttribute("disabled", false);
      $("gif-cancel").hidden = true;
      bar.style.width = "0";
      setTimeout(() => $("gif-bar").classList.remove("on"), 600);
    }
  }

  private exportSvg() {
    const s = this.lastSample;
    if (!s) return;
    const W = 900;
    const H = 560;
    const p = new SvgPainter(W, H, this.theme.bg);
    paintFrame(p, s.frame, {
      view: fitView(s.frame.bounds, W, H),
      theme: this.theme,
      names: true,
      focus: null,
      halos: [],
      time: 0,
    });
    void saveAs(
      new Blob([p.toString(this.source)], { type: "image/svg+xml" }),
      "pi-calculus.svg",
      "image/svg+xml",
    ).catch(() => {});
  }

  // --- ready interactions -------------------------------------------------------

  private readyRedexes(): Redex[] {
    const i = this.restIndex;
    return i < 0 ? [] : (this.tl.recs[i] as Rec).redexes;
  }

  static keysOf(r: Redex): string[] {
    return r.kind === "tau"
      ? [`${r.tau?.node.uid}:tau`]
      : [`${r.out?.node.uid}:link`, `${r.inp?.node.uid}:ch`];
  }

  private click(alone = false) {
    const hit = this.hitHalo();
    if (!hit) {
      this.pending = null;
      return;
    }
    const rs = this.readyRedexes();
    if (this.pending) {
      const both = pairOf(rs, this.pending, hit);
      if (both) return this.fireRedex(both, alone);
      this.pending = hit;
      return;
    }
    const mine = rs.filter((r) => App.keysOf(r).includes(hit));
    if (mine.length === 1) this.fireRedex(mine[0] as Redex, alone);
    else if (mine.length > 1) this.pending = hit;
  }

  /**
   * The redexes a click here would fire, for the hover preview. One at a time (or
   * with Shift) that is the pair or chip under the pointer; all at once it is the
   * whole step that includes it. A halo shared by several pairs previews nothing
   * until the second click names the pair.
   */
  private hoverSet(rs: readonly Redex[], hit: string | null): Redex[] {
    let r: Redex | undefined;
    if (this.hoverChip) r = rs.find((x) => x.id === this.hoverChip);
    else if (hit && this.pending) r = pairOf(rs, this.pending, hit);
    else if (hit) {
      const mine = rs.filter((x) => App.keysOf(x).includes(hit));
      r = mine.length === 1 ? mine[0] : undefined;
    }
    if (!r) return [];
    return this.parallel && !this.shift ? maximalSet(rs, "first", r) : [r];
  }

  private hitHalo(): string | null {
    if (!this.mouse) return null;
    let best: string | null = null;
    let bd = 22;
    for (const { halo, key } of this.lastHalos) {
      const d = Math.hypot(
        halo.x * this.lastView.scale + this.lastView.tx - this.mouse.x,
        halo.y * this.lastView.scale + this.lastView.ty - this.mouse.y,
      );
      if (d < bd) {
        bd = d;
        best = key;
      }
    }
    return best;
  }

  /** Nearest drop or line to the pointer, in screen space. */
  private hitName(frame: EvalPrim[]): string | null {
    if (!this.mouse) return null;
    const { scale, tx, ty } = this.lastView;
    const mx = (this.mouse.x - tx) / scale;
    const my = (this.mouse.y - ty) / scale;
    const tol = 9 / scale;
    let best: string | null = null;
    let bd = tol;
    for (const p of frame) {
      if (p.alpha < 0.5 || !p.name || (p.kind !== "drop" && p.kind !== "line")) continue;
      const dx = Math.max(p.x0 - mx, 0, mx - p.x1);
      const dy = Math.max(p.y0 - my, 0, my - p.y1);
      const d = Math.hypot(dx, dy);
      if (d < bd) {
        bd = d;
        best = p.name;
      }
    }
    return best;
  }

  // --- frame loop ---------------------------------------------------------------

  private resize() {
    const stage = $("stage");
    this.dpr = Math.min(devicePixelRatio || 1, 2.5);
    this.w = Math.max(stage.clientWidth, 10);
    this.h = Math.max(stage.clientHeight, 10);
    this.cv.width = Math.round(this.w * this.dpr);
    this.cv.height = Math.round(this.h * this.dpr);
    // Assigning canvas dimensions clears its pixels, even when the size is unchanged.
    this.restSig = null;
  }

  private frame(now: number) {
    const dt = Math.min(now - this.last, 64);
    this.last = now;
    this.advance(dt);
    if (this.mode === "idle") {
      // At rest the picture only changes when something it depends on changes;
      // identical signatures skip the sample, paint and UI rewrite entirely.
      const sig = this.restSignature();
      if (sig !== this.restSig) {
        this.restSig = sig;
        this.draw(now);
        this.updateUi();
      }
    } else {
      this.restSig = null;
      this.draw(now);
      this.updateUi();
    }
    requestAnimationFrame((n) => this.frame(n));
  }

  /** The rest state of this frame, reduced to a comparable signature. */
  private restSignature(): string {
    return restSignature({
      mode: this.mode,
      t: this.t,
      total: this.tl.total,
      recs: this.tl.recs.length,
      epoch: this.epoch,
      w: this.w,
      h: this.h,
      dpr: this.dpr,
      zoom: this.zoom,
      panX: this.pan.x,
      panY: this.pan.y,
      mouse: this.mouse,
      focus: this.focus,
      hoverChip: this.hoverChip,
      pending: this.pending,
      toast: this.toast,
      theme: this.theme.bg,
      names: this.names,
      parallel: this.parallel,
      shift: this.shift,
      gifBusy: this.gifBusy,
      drag: this.drag !== null,
      exprName: this.expression.name,
      exprStrokes: this.expression.strokes,
    });
  }

  private advance(dt: number) {
    if (this.mode === "idle") return;
    const step = dt * this.speed;
    if (this.mode === "goto") {
      const d = this.goal - this.t;
      if (Math.abs(d) <= step) {
        this.t = this.goal;
        this.wrapLoop();
        this.mode = "idle";
      } else this.t += Math.sign(d) * step;
      return;
    }
    // play
    if (this.holdUntil > 0) {
      if (performance.now() < this.holdUntil) return;
      this.holdUntil = 0;
      if (this.tl.loopTo !== null) return;
      if (!this.extend()) {
        this.mode = "idle";
        const last = this.tl.recs[this.tl.recs.length - 1] as Rec;
        const stopped = this.stopMessage();
        if (stopped) this.say(stopped);
        else if (awaitsChoice(last, this.policy, this.parallel)) {
          this.say("Your turn: click one of the glowing pairs.");
        }
      }
      return;
    }
    this.t += step;
    if (this.t >= this.tl.total) {
      this.t = this.tl.total;
      // A repeated state is identical to its twin: rest on the twin and carry on from there.
      this.wrapLoop();
      this.holdUntil = performance.now() + 450 / this.speed;
    }
  }

  private draw(now: number) {
    const s = this.tl.sample(this.t);
    this.lastSample = s;
    const fit = fitView(s.frame.bounds, this.w, this.h, { x: 64, top: 84, bottom: 92 });
    const view: View = {
      scale: fit.scale * this.zoom,
      tx: fit.tx * this.zoom + this.pan.x + (this.w / 2) * (1 - this.zoom),
      ty: fit.ty * this.zoom + this.pan.y + (this.h / 2) * (1 - this.zoom),
    };
    this.lastView = view;
    this.focus = this.drag ? null : this.expression.name ?? this.hitName(s.frame.prims);

    const ctx = this.ctx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.fillStyle = this.theme.bg;
    ctx.fillRect(0, 0, this.w, this.h);

    // Ready marks, only while resting on a state and nothing is playing.
    const halos: { halo: Halo; key: string }[] = [];
    const rs = this.resting ? this.readyRedexes() : [];
    if (rs.length > 0) {
      const by = new Map(s.frame.prims.map((p) => [p.key, p]));
      const hit = this.hitHalo();
      const litKeys = new Set<string>(
        this.hoverChip || this.parallel ? this.hoverSet(rs, hit).flatMap(App.keysOf) : [],
      );
      const partners = new Set<string>();
      if (this.pending) {
        for (const r of rs) {
          const k = App.keysOf(r);
          if (k.includes(this.pending)) k.forEach((x) => partners.add(x));
        }
      }
      const seen = new Set<string>();
      for (const r of rs) {
        for (const key of App.keysOf(r)) {
          if (seen.has(key)) continue;
          seen.add(key);
          const p = by.get(key);
          if (!p) continue;
          const y = p.kind === "drop" ? p.y1 : p.y0;
          const dim = this.pending !== null && !partners.has(key);
          halos.push({
            key,
            halo: {
              x: p.x0,
              y,
              strength: dim ? 0.25 : 1,
              lit: litKeys.has(key) || this.expression.strokes.includes(key) || key === hit ||
                key === this.pending,
            },
          });
        }
      }
    }
    this.lastHalos = halos;

    paintFrame(new CanvasPainter(ctx), s.frame, {
      view,
      theme: this.theme,
      names: this.names,
      focus: this.focus,
      focusKeys: this.expression.name ? [] : this.expression.strokes,
      halos: halos.map((h) => h.halo),
      time: now,
    });
    this.cv.style.cursor = this.hitHalo() ? "pointer" : this.drag ? "grabbing" : "default";
    this.drawExpression(s, rs);
  }

  private drawExpression(s: Sample, rs: Redex[]) {
    const rec = this.tl.recs[s.state] as Rec;
    let before = this.expression.layout(rec.state);
    let after = before;
    let progress = 1;
    let change = 1;
    if (s.seg) {
      const seg = s.seg;
      before = this.expression.layout((this.tl.recs[seg.from] as Rec).state);
      after = this.expression.layout((this.tl.recs[seg.to] as Rec).state);
      const p = (this.t - seg.t0) / (seg.t1 - seg.t0);
      // Keep syntax in place during communication, just like the diagram.
      // The settle starts at exactly that intermediate pose; no boundary jump.
      ({ progress, change } = expressionProgress(seg.tr.kind, p));
    }
    const ready = new Set(rs.flatMap(App.keysOf));
    const lit = new Set(this.lastHalos.filter((h) => h.halo.lit).map((h) => h.key));
    // A selected pair identifies both full prefixes, not just its tiny port.
    for (const r of rs) {
      const keys = App.keysOf(r);
      if (keys.some((key) => lit.has(key))) keys.forEach((key) => lit.add(key));
    }
    const tokens = linkHighlights(expressionFrame(before, after, progress, change), s.frame);
    this.expression.render(
      tokens,
      Math.max(before.width, after.width, ...tokens.map((t) => t.x + t.width + 16)),
      this.focus,
      ready,
      lit,
    );
    $("expression").setAttribute("aria-label", `Current expression: ${rec.text}`);
  }

  // --- DOM chrome ---------------------------------------------------------------

  private updateUi() {
    const s = this.lastSample as Sample;
    const rec = this.tl.recs[s.state] as Rec;
    const rest = this.resting;
    const rs = rest ? this.readyRedexes() : [];
    const atEnd = this.t >= this.tl.total - 0.5;

    // scrubber
    const scrub = $("scrub") as HTMLInputElement;
    const key = `${this.tl.total}|${this.tl.recs.length}`;
    if (scrub.max !== String(Math.round(this.tl.total))) {
      scrub.max = String(Math.round(this.tl.total));
    }
    if (document.activeElement !== scrub) scrub.value = String(Math.round(this.t));
    if (key !== this.uiKey) {
      this.uiKey = key;
      $("ticks").innerHTML = this.tl.recs
        .filter((r) => r.kind !== "unfold" && r.time > 0)
        .map((r) => `<i style="left:${(r.time / Math.max(this.tl.total, 1)) * 100}%"></i>`)
        .join("");
    }
    // Rewrite the play icon only when the mode changes: assigning innerHTML
    // every frame replaces the icon's nodes between pointerdown and pointerup,
    // and the browser then finds no common ancestor on which to fire the click.
    const playIcon = this.mode === "play" ? ICON.pause : ICON.play;
    if (playIcon !== this.lastPlayIcon) {
      this.lastPlayIcon = playIcon;
      ($("btn-play") as HTMLButtonElement).innerHTML = playIcon;
      $("btn-play").title = this.mode === "play" ? "Pause (space)" : "Play (space)";
    }

    // step counter and term
    const moves = rec.move;
    const loop = this.tl.loopTo;
    const cycle = loop === null
      ? ""
      : ` · ↻ loop of ${
        (this.tl.recs[this.tl.recs.length - 1] as Rec).move - (this.tl.recs[loop] as Rec).move
      }`;
    const countText = `step ${moves}${rec.fired > 1 ? ` · ${rec.fired} at once` : ""}${
      atEnd && rec.redexes.length === 0 && loop === null ? " · done" : ""
    }${cycle}`;
    const countEl = $("count");
    if (countEl.textContent !== countText) countEl.textContent = countText;
    const from = s.seg ? (this.tl.recs[s.seg.from] as Rec) : rec;
    const termEl = $("term");
    if (termEl.textContent !== from.text) termEl.textContent = from.text;

    $("blurb").classList.toggle(
      "on",
      $("blurb").dataset.has === "1" && this.t < 0.5 && this.mode === "idle",
    );

    // caption
    let cap = s.caption;
    if (!cap && rest) {
      if (rs.length === 0) {
        cap = rec.state.agents.length === 0
          ? "Nothing is left: the program has finished."
          : "No interaction is possible: this is a normal form.";
      } else if (rs.length === 1) {
        cap = this.mode === "idle" ? "One interaction is ready: the glowing pair." : "";
      } else cap = `${rs.length} interactions are ready. Click a glowing pair, or pick one below.`;
    }
    if (this.toast) cap = this.toast;
    const capEl = $("caption");
    if (capEl.textContent !== cap) capEl.textContent = cap;
    capEl.classList.toggle("on", cap !== "");

    // chips
    const taken = (r: Redex) => rec.chosenIds?.includes(r.id) ?? false;
    const chipKey = rest ? rs.map((r) => r.id + (taken(r) ? "*" : "")).join(",") : "";
    const chips = $("chips");
    if (chips.dataset.k !== chipKey) {
      chips.dataset.k = chipKey;
      chips.innerHTML = rs.length > 1 || (rs.length === 1 && this.mode === "idle")
        ? rs.map((r, i) =>
          `<button data-id="${r.id}" class="${taken(r) ? "taken" : ""}"><kbd>${i + 1}</kbd>${
            chipLabel(r)
          }</button>`
        ).join("")
        : "";
      chips.querySelectorAll("button").forEach((b) => {
        const id = (b as HTMLElement).dataset.id as string;
        b.onmouseenter = () => (this.hoverChip = id);
        b.onmouseleave = () => (this.hoverChip = null);
        b.onclick = (e) => {
          const r = (this.tl.recs[this.restIndex] as Rec).redexes.find((x) => x.id === id);
          if (r) this.fireRedex(r, (e as MouseEvent).shiftKey);
        };
      });
    }
    $("btn-back").toggleAttribute("disabled", this.t <= 0.5);
    $("btn-start").toggleAttribute("disabled", this.t <= 0.5);
    $("btn-fwd").toggleAttribute("disabled", !forwardable(this.tl, this.t));
  }
}

/**
 * Which ready interaction a key press names, and whether it asks for it alone.
 * A bare digit fires the nth (together with its set, all at once). Shift turns
 * the digit into a symbol on most layouts, so a shifted digit is read off the
 * key's position -- and means "alone". Where the digit itself needs Shift
 * (AZERTY) `key` is already a bare digit, which is the ordinary press.
 */
export function readyDigit(
  e: { key: string; code: string; shiftKey: boolean },
): { digit: number; alone: boolean } | null {
  if (/^[1-9]$/.test(e.key)) return { digit: Number(e.key), alone: false };
  const coded = e.shiftKey ? /^(?:Digit|Numpad)([1-9])$/.exec(e.code)?.[1] : undefined;
  return coded ? { digit: Number(coded), alone: true } : null;
}

/** The pair that joins the two ready marks `a` and `b`, if there is one. */
function pairOf(rs: readonly Redex[], a: string, b: string): Redex | undefined {
  return rs.find((r) => {
    const k = App.keysOf(r);
    return k.includes(a) && k.includes(b);
  });
}

function chipLabel(r: Redex): string {
  if (r.kind === "tau") return `<span class="m">τ</span>`;
  const o = r.out?.node;
  const i = r.inp?.node;
  return `<span class="m">${o?.ch.label}</span> ${o?.val.label} <span class="arrow">→</span> ${i?.arg.label}`;
}
