import { assert, assertEquals } from "@std/assert";
import { buildPalette, GifWriter, Quantizer } from "./gif.ts";

/** A reference decoder, written independently of the encoder, to prove the bytes are a GIF. */
function decode(bytes: Uint8Array) {
  const u16 = (i: number) => (bytes[i] as number) | ((bytes[i + 1] as number) << 8);
  assertEquals(String.fromCharCode(...bytes.slice(0, 6)), "GIF89a");
  const W = u16(6);
  const H = u16(8);
  const packed = bytes[10] as number;
  let i = 13;
  const tableSize = 3 * (1 << ((packed & 7) + 1));
  const palette = bytes.slice(i, i + tableSize);
  i += tableSize;
  const canvas = new Uint8Array(W * H);
  const frames: { delay: number; snapshot: Uint8Array }[] = [];
  let delay = 0;
  while (bytes[i] !== 0x3b) {
    const b = bytes[i++] as number;
    if (b === 0x21) {
      const label = bytes[i++] as number;
      if (label === 0xf9) delay = u16(i + 2);
      let n = bytes[i++] as number;
      while (n) {
        i += n;
        n = bytes[i++] as number;
      }
    } else if (b === 0x2c) {
      const x = u16(i), y = u16(i + 2), w = u16(i + 4), h = u16(i + 6);
      i += 9;
      const min = bytes[i++] as number;
      const data: number[] = [];
      let n = bytes[i++] as number;
      while (n) {
        for (let k = 0; k < n; k++) data.push(bytes[i + k] as number);
        i += n;
        n = bytes[i++] as number;
      }
      // LZW decode.
      const clear = 1 << min;
      const eoi = clear + 1;
      let size = min + 1;
      let table: number[][] = [];
      const reset = () => {
        table = [];
        for (let c = 0; c < clear; c++) table.push([c]);
        table.push([], []);
        size = min + 1;
      };
      reset();
      const px: number[] = [];
      let bitPos = 0;
      let prev: number[] | null = null;
      for (;;) {
        let code = 0;
        for (let k = 0; k < size; k++) {
          code |= ((data[(bitPos + k) >> 3]! >> ((bitPos + k) & 7)) & 1) << k;
        }
        bitPos += size;
        if (code === clear) {
          reset();
          prev = null;
          continue;
        }
        if (code === eoi) break;
        let entry: number[];
        if (code < table.length) entry = table[code] as number[];
        else entry = [...(prev as number[]), (prev as number[])[0] as number];
        px.push(...entry);
        if (prev) table.push([...prev, entry[0] as number]);
        prev = entry;
        if (table.length === 1 << size && size < 12) size++;
      }
      assertEquals(px.length, w * h, "decoded the right number of pixels");
      for (let r = 0; r < h; r++) {
        for (let c = 0; c < w; c++) canvas[(y + r) * W + x + c] = px[r * w + c] as number;
      }
      frames.push({ delay, snapshot: canvas.slice() });
    } else throw new Error(`unexpected block ${b.toString(16)}`);
  }
  return { W, H, palette, frames };
}

function noise(seed: number, n: number, colors: number) {
  let s = seed;
  return Uint8Array.from(
    { length: n },
    () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) >>> 24) % colors,
  );
}

Deno.test("round trip: the decoder recovers every frame exactly", () => {
  const W = 37, H = 23;
  const palette = Uint8Array.from({ length: 16 * 3 }, (_, i) => i * 5);
  const w = new GifWriter(W, H, palette);
  const frames = [noise(1, W * H, 16), noise(2, W * H, 4), new Uint8Array(W * H).fill(3)];
  frames.forEach((f, i) => w.addFrame(f, 5 + i));
  const d = decode(w.finish());
  assertEquals([d.W, d.H], [W, H]);
  assertEquals(d.frames.length, 3);
  frames.forEach((f, i) => assertEquals(d.frames[i]!.snapshot, f, `frame ${i}`));
  assertEquals(d.frames.map((f) => f.delay), [5, 6, 7]);
});

Deno.test("long noisy frames survive the 4096-entry dictionary reset", () => {
  const W = 200, H = 150;
  const palette = Uint8Array.from({ length: 256 * 3 }, (_, i) => i % 251);
  const w = new GifWriter(W, H, palette);
  const f = noise(9, W * H, 256);
  w.addFrame(f, 3);
  assertEquals(decode(w.finish()).frames[0]!.snapshot, f);
});

Deno.test("an unchanged frame extends the previous delay instead of adding a frame", () => {
  const W = 10, H = 10;
  const w = new GifWriter(W, H, new Uint8Array(12));
  const a = new Uint8Array(W * H);
  w.addFrame(a, 4);
  w.addFrame(a.slice(), 4);
  w.addFrame(a.slice(), 4);
  const d = decode(w.finish());
  assertEquals(d.frames.length, 1);
  assertEquals(d.frames[0]!.delay, 12);
});

Deno.test("only the changed rectangle is stored after the first frame", () => {
  const W = 100, H = 100;
  const w = new GifWriter(W, H, new Uint8Array(12));
  const a = new Uint8Array(W * H);
  const b = a.slice();
  b[50 * W + 50] = 1;
  b[52 * W + 53] = 2;
  w.addFrame(a, 2);
  w.addFrame(b, 2);
  const bytes = w.finish();
  const d = decode(bytes);
  assertEquals(d.frames[1]!.snapshot, b);
  assert(bytes.length < 600, `delta frames should be tiny, got ${bytes.length} bytes`);
});

Deno.test("palette keeps the exact paper color and the colors that matter", () => {
  const px = new Uint8ClampedArray(4 * 1000);
  for (let i = 0; i < 1000; i++) {
    const c = i < 900 ? [251, 250, 246] : i < 950 ? [232, 89, 12] : [28, 126, 214];
    px.set([...c, 255], i * 4);
  }
  const pal = buildPalette([px]);
  const q = new Quantizer(pal);
  const out = new Uint8Array(1000);
  q.map(px, out);
  const color = (i: number) => [pal[out[i]! * 3], pal[out[i]! * 3 + 1], pal[out[i]! * 3 + 2]];
  assertEquals(color(0), [251, 250, 246]);
  assertEquals(color(920), [232, 89, 12]);
  assertEquals(color(990), [28, 126, 214]);
});
