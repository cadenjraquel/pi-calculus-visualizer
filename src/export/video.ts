import { ArrayBufferTarget, Muxer } from "webm-muxer";
import type { Timeline } from "../diagram/timeline.ts";
import { drawFrame, type GifOptions } from "./render.ts";

export const VIDEO_FPS = 30;

/** Compact output-clock map: smooth motion plus readable pauses, with no frame thinning. */
export function videoSchedule(tl: Timeline, o: Pick<GifOptions, "from" | "to" | "speed">) {
  if (![o.from, o.to, o.speed].every(Number.isFinite) || o.speed <= 0 || o.to < o.from) {
    throw new RangeError("Invalid video range or speed.");
  }
  const spans: { start: number; end: number; from: number; to: number }[] = [];
  let elapsed = 0;
  const add = (from: number, to: number, duration: number) => {
    if (duration <= 0) return;
    spans.push({ start: elapsed, end: elapsed + duration, from, to });
    elapsed += duration;
  };
  add(o.from, o.from, 600);
  let previous = o.from;
  for (const rec of tl.recs) {
    if (rec.kind === "unfold" || rec.time <= o.from || rec.time >= o.to) continue;
    add(previous, rec.time, (rec.time - previous) / o.speed);
    add(rec.time, rec.time, 700);
    previous = rec.time;
  }
  add(previous, o.to, (o.to - previous) / o.speed);
  add(o.to, o.to, 1600);
  const frames = Math.ceil(elapsed * VIDEO_FPS / 1000);
  return {
    frames,
    seconds: frames / VIDEO_FPS,
    timeAt(frame: number): number {
      const ms = Math.max(0, frame) * 1000 / VIDEO_FPS;
      if (ms >= elapsed) return o.to;
      let lo = 0, hi = spans.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (spans[mid]!.end <= ms) lo = mid + 1;
        else hi = mid;
      }
      const s = spans[lo]!;
      return s.from + (s.to - s.from) * (ms - s.start) / (s.end - s.start);
    },
  };
}

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** Offline VP9/VP8 encoding: precise timestamps, bounded raw-frame queue, seekable WebM. */
export async function renderVideo(
  tl: Timeline,
  o: GifOptions,
  onProgress: (fraction: number) => void,
  cancelled: () => boolean,
): Promise<{ bytes: Uint8Array; seconds: number } | null> {
  if (typeof VideoEncoder === "undefined" || typeof VideoFrame === "undefined") {
    throw new Error(
      "Video export needs WebCodecs. Try a recent Chrome or Edge on localhost or HTTPS.",
    );
  }
  const plan = videoSchedule(tl, o);
  let config: VideoEncoderConfig | undefined;
  // VP9 compresses diagrams well; VP8 covers browsers/devices without a VP9 encoder.
  for (const codec of ["vp09.00.10.08", "vp8"]) {
    const candidate: VideoEncoderConfig = {
      codec,
      width: o.width,
      height: o.height,
      framerate: VIDEO_FPS,
      bitrate: Math.round(1_200_000 * o.width * o.height / (720 * 450)),
      latencyMode: "quality",
    };
    if ((await VideoEncoder.isConfigSupported(candidate)).supported) {
      config = candidate;
      break;
    }
  }
  if (!config) throw new Error("No supported WebM video encoder. Try a recent Chrome or Edge.");
  if (cancelled()) return null;
  const target = new ArrayBufferTarget();
  const muxer = new Muxer({
    target,
    video: {
      codec: config.codec === "vp8" ? "V_VP8" : "V_VP9",
      width: o.width,
      height: o.height,
      frameRate: VIDEO_FPS,
    },
    firstTimestampBehavior: "strict",
  });
  let failure: Error | undefined;
  const encoder = new VideoEncoder({
    output: (chunk, meta) => {
      try {
        muxer.addVideoChunk(chunk, meta);
      } catch (error) {
        failure = error instanceof Error ? error : new Error(String(error));
      }
    },
    error: (error) => {
      failure = error;
    },
  });
  const canvas = document.createElement("canvas");
  canvas.width = o.width;
  canvas.height = o.height;
  const ctx = canvas.getContext("2d")!;
  try {
    encoder.configure(config);
    for (let i = 0; i < plan.frames; i++) {
      if (cancelled()) return null;
      if (failure) throw failure;
      // Never queue the whole run's raw frames; keep memory independent of duration.
      while (encoder.encodeQueueSize >= 8) {
        await tick();
        if (cancelled()) return null;
        if (failure) throw failure;
      }
      drawFrame(tl, plan.timeAt(i), ctx, o);
      const timestamp = Math.round(i * 1_000_000 / VIDEO_FPS);
      const frame = new VideoFrame(canvas, {
        timestamp,
        duration: Math.round((i + 1) * 1_000_000 / VIDEO_FPS) - timestamp,
      });
      try {
        encoder.encode(frame, { keyFrame: i % (VIDEO_FPS * 2) === 0 });
      } finally {
        frame.close();
      }
      if (i % 8 === 0) {
        onProgress(i / plan.frames);
        await tick();
      }
    }
    await encoder.flush();
    if (cancelled()) return null;
    if (failure) throw failure;
    muxer.finalize();
    onProgress(1);
    return { bytes: new Uint8Array(target.buffer), seconds: plan.seconds };
  } finally {
    if (encoder.state !== "closed") encoder.close();
  }
}
