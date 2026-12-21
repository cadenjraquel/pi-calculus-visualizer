/**
 * A small, dependency-free GIF89a encoder.
 *
 * The app ships as one HTML file with no runtime dependencies, so the exporter is
 * written out rather than imported. Three parts, all pure:
 *
 * - `buildPalette` -- median cut over a sample of pixels, so the colors in the
 *   GIF are the colors the animation actually uses (ink, the orange and blue of
 *   a firing step, and every anti-aliased shade between them and the paper).
 * - `Quantizer`    -- RGBA -> palette indices through a lazily filled lookup table.
 * - `GifWriter`    -- LZW, and **frame differencing**: each frame after the first
 *   stores only the rectangle that changed, and identical frames are merged into
 *   a longer delay. A diagram is mostly still, so this is most of the file size.
 */

// --- palette --------------------------------------------------------------------

/** Median cut over the pixels of `samples` (RGBA). Returns `n * 3` RGB bytes, n ≤ 256. */
export function buildPalette(samples: ArrayLike<number>[], maxColors = 256): Uint8Array {
  // Histogram on 5 bits per channel, remembering the true mean of each bin so the
  // palette holds real colors (the paper stays exactly the paper).
  const N = 1 << 15;
  const count = new Float64Array(N);
  const sr = new Float64Array(N);
  const sg = new Float64Array(N);
  const sb = new Float64Array(N);
  for (const px of samples) {
    for (let i = 0; i + 3 < px.length; i += 4) {
      const r = px[i] as number;
      const g = px[i + 1] as number;
      const b = px[i + 2] as number;
      const k = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
      count[k]! += 1;
      sr[k]! += r;
      sg[k]! += g;
      sb[k]! += b;
    }
  }
  const bins: number[] = [];
  for (let k = 0; k < N; k++) if (count[k]! > 0) bins.push(k);
  if (bins.length === 0) return new Uint8Array([0, 0, 0]);

  const chan = (k: number, c: number) => (c === 0 ? k >> 10 : c === 1 ? (k >> 5) & 31 : k & 31);
  const pop = (box: number[]) => box.reduce((s, k) => s + (count[k] as number), 0);
  const range = (box: number[]) => {
    let best = 0;
    let bestC = 0;
    for (let c = 0; c < 3; c++) {
      let lo = 31;
      let hi = 0;
      for (const k of box) {
        const v = chan(k, c);
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
      if (hi - lo >= best) {
        best = hi - lo;
        bestC = c;
      }
    }
    return { best, c: bestC };
  };

  const boxes: number[][] = [bins];
  while (boxes.length < maxColors) {
    // Split the most populous box that can still be split.
    let pick = -1;
    let pickPop = -1;
    boxes.forEach((b, i) => {
      if (b.length > 1 && pop(b) > pickPop) {
        pick = i;
        pickPop = pop(b);
      }
    });
    if (pick < 0) break;
    const box = boxes[pick] as number[];
    const { c } = range(box);
    box.sort((a, b) => chan(a, c) - chan(b, c));
    const half = pickPop / 2;
    let acc = 0;
    let cut = 1;
    for (let i = 0; i < box.length - 1; i++) {
      acc += count[box[i] as number] as number;
      cut = i + 1;
      if (acc >= half) break;
    }
    boxes.splice(pick, 1, box.slice(0, cut), box.slice(cut));
  }

  const out = new Uint8Array(boxes.length * 3);
  boxes.forEach((box, i) => {
    let n = 0;
    let r = 0;
    let g = 0;
    let b = 0;
    for (const k of box) {
      n += count[k] as number;
      r += sr[k] as number;
      g += sg[k] as number;
      b += sb[k] as number;
    }
    out[i * 3] = Math.round(r / n);
    out[i * 3 + 1] = Math.round(g / n);
    out[i * 3 + 2] = Math.round(b / n);
  });
  return out;
}

/** RGBA -> palette index, nearest color, memoised on 6 bits per channel. */
export class Quantizer {
  private lut = new Uint8Array(1 << 18).fill(255);
  private filled = new Uint8Array(1 << 18);
  readonly size: number;

  constructor(private palette: Uint8Array) {
    this.size = palette.length / 3;
  }

  private nearest(r: number, g: number, b: number): number {
    let best = 0;
    let bd = Infinity;
    for (let i = 0; i < this.size; i++) {
      const dr = (this.palette[i * 3] as number) - r;
      const dg = (this.palette[i * 3 + 1] as number) - g;
      const db = (this.palette[i * 3 + 2] as number) - b;
      // Weighted a little towards green, where the eye is sharpest.
      const d = dr * dr * 0.3 + dg * dg * 0.59 + db * db * 0.11;
      if (d < bd) {
        bd = d;
        best = i;
        if (d === 0) break;
      }
    }
    return best;
  }

  map(rgba: ArrayLike<number>, out: Uint8Array): void {
    for (let i = 0, j = 0; j < out.length; i += 4, j++) {
      const r = rgba[i] as number;
      const g = rgba[i + 1] as number;
      const b = rgba[i + 2] as number;
      const k = ((r >> 2) << 12) | ((g >> 2) << 6) | (b >> 2);
      if (!this.filled[k]) {
        this.lut[k] = this.nearest(r, g, b);
        this.filled[k] = 1;
      }
      out[j] = this.lut[k] as number;
    }
  }
}

// --- LZW ------------------------------------------------------------------------

class Bytes {
  buf = new Uint8Array(1 << 16);
  len = 0;
  push(b: number) {
    if (this.len === this.buf.length) {
      const n = new Uint8Array(this.buf.length * 2);
      n.set(this.buf);
      this.buf = n;
    }
    this.buf[this.len++] = b;
  }
  u16(v: number) {
    this.push(v & 255);
    this.push((v >> 8) & 255);
  }
  str(s: string) {
    for (const ch of s) this.push(ch.charCodeAt(0));
  }
  bytes(a: ArrayLike<number>) {
    for (let i = 0; i < a.length; i++) this.push(a[i] as number);
  }
  done() {
    return this.buf.slice(0, this.len);
  }
}

/** GIF-flavoured LZW of `pixels` (palette indices) at `minCode` bits, as sub-blocks. */
export function lzw(pixels: Uint8Array, minCode: number, out: Bytes): void {
  const clear = 1 << minCode;
  const eoi = clear + 1;
  out.push(minCode);

  let block: number[] = [];
  let bitBuf = 0;
  let bitLen = 0;
  const flushBlock = () => {
    if (block.length === 0) return;
    out.push(block.length);
    for (const b of block) out.push(b);
    block = [];
  };
  const emit = (code: number, size: number) => {
    bitBuf |= code << bitLen;
    bitLen += size;
    while (bitLen >= 8) {
      block.push(bitBuf & 255);
      bitBuf >>>= 8;
      bitLen -= 8;
      if (block.length === 255) flushBlock();
    }
  };

  let dict = new Map<number, number>();
  let next = eoi + 1;
  let size = minCode + 1;
  emit(clear, size);

  let prefix = pixels[0] as number;
  for (let i = 1; i < pixels.length; i++) {
    const c = pixels[i] as number;
    const key = (prefix << 8) | c;
    const hit = dict.get(key);
    if (hit !== undefined) {
      prefix = hit;
      continue;
    }
    emit(prefix, size);
    if (next < 4096) {
      dict.set(key, next++);
      // The decoder adds its entry one code later than we do, so the width grows
      // when the *previous* slot reaches a power of two.
      if (next - 1 === 1 << size && size < 12) size++;
    } else {
      emit(clear, size);
      dict = new Map();
      next = eoi + 1;
      size = minCode + 1;
    }
    prefix = c;
  }
  emit(prefix, size);
  emit(eoi, size);
  if (bitLen > 0) block.push(bitBuf & 255);
  flushBlock();
  out.push(0);
}

// --- writer ---------------------------------------------------------------------

interface Pending {
  x: number;
  y: number;
  w: number;
  h: number;
  pixels: Uint8Array;
  delay: number;
}

export class GifWriter {
  private out = new Bytes();
  private prev: Uint8Array | null = null;
  private pending: Pending | null = null;
  private minCode: number;
  frames = 0;

  constructor(
    readonly width: number,
    readonly height: number,
    private palette: Uint8Array,
    loop = 0,
  ) {
    const colors = palette.length / 3;
    let bits = 1;
    while (1 << bits < colors) bits++;
    this.minCode = Math.max(bits, 2);
    const table = 1 << this.minCode;
    const o = this.out;
    o.str("GIF89a");
    o.u16(width);
    o.u16(height);
    o.push(0x80 | 0x70 | (this.minCode - 1)); // global table, 8-bit color, table size
    o.push(0); // background
    o.push(0); // square pixels
    o.bytes(palette);
    for (let i = colors; i < table; i++) o.bytes([0, 0, 0]);
    // Loop count: 0 is forever.
    o.bytes([0x21, 0xff, 0x0b]);
    o.str("NETSCAPE2.0");
    o.bytes([3, 1]);
    o.u16(loop);
    o.push(0);
  }

  /**
   * Add a full frame of palette indices shown for `delay` centiseconds. A frame
   * identical to the last one just extends it.
   */
  addFrame(indices: Uint8Array, delay: number): void {
    const { width: W, height: H } = this;
    if (this.prev && this.pending) {
      let same = true;
      for (let i = 0; i < indices.length; i++) {
        if (indices[i] !== this.prev[i]) {
          same = false;
          break;
        }
      }
      if (same) {
        this.pending.delay += delay;
        return;
      }
    }
    let x0 = 0, y0 = 0, x1 = W, y1 = H;
    if (this.prev) {
      x0 = W;
      y0 = H;
      x1 = -1;
      y1 = -1;
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          if (indices[y * W + x] !== this.prev[y * W + x]) {
            if (x < x0) x0 = x;
            if (x > x1) x1 = x;
            if (y < y0) y0 = y;
            if (y > y1) y1 = y;
          }
        }
      }
      x1 += 1;
      y1 += 1;
    }
    const w = x1 - x0;
    const h = y1 - y0;
    const pixels = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      pixels.set(indices.subarray((y0 + y) * W + x0, (y0 + y) * W + x0 + w), y * w);
    }
    this.flush();
    this.pending = { x: x0, y: y0, w, h, pixels, delay };
    this.prev = indices.slice();
  }

  private flush(): void {
    const p = this.pending;
    if (!p) return;
    const o = this.out;
    o.bytes([0x21, 0xf9, 4, 0x04]); // graphic control: leave in place
    o.u16(Math.min(p.delay, 65535));
    o.push(0);
    o.push(0);
    o.push(0x2c);
    o.u16(p.x);
    o.u16(p.y);
    o.u16(p.w);
    o.u16(p.h);
    o.push(0);
    lzw(p.pixels, this.minCode, o);
    this.frames++;
    this.pending = null;
  }

  finish(): Uint8Array {
    this.flush();
    this.out.push(0x3b);
    return this.out.done();
  }
}
