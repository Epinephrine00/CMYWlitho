// Chunked text builder → array of UTF-8 Uint8Arrays (keeps huge files out of one JS string).

export class TextChunks {
  constructor(limit = 1 << 20) {
    this.enc = new TextEncoder();
    this.parts = [];
    this.len = 0;
    this.limit = limit;
    this.chunks = [];
  }
  add(s) {
    this.parts.push(s);
    this.len += s.length;
    if (this.len > this.limit) this.flush();
  }
  flush() {
    if (this.parts.length) this.chunks.push(this.enc.encode(this.parts.join('')));
    this.parts = [];
    this.len = 0;
  }
  done() {
    this.flush();
    return this.chunks;
  }
}

/** Compact decimal: up to 4 decimals, no trailing zeros. */
export function num(v) {
  const r = Math.round(v * 10000) / 10000;
  return Object.is(r, -0) ? '0' : String(r);
}
