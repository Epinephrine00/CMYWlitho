// Column mesher.
//
// A body is a set of pixel columns: pixel (i, j) occupies one or more disjoint level
// intervals [bot, top] (the white body has a base under the colors and a relief above).
// The surface is built from per-pixel top/bottom quads and vertical walls where the
// neighbouring column does not cover the same z range. Every wall is triangulated as
// a "zipper" through all z break points that exist on its two vertical edges, so no
// T-junctions are created and the result is watertight.
//
// Model frame (mm): z = 0 is the flat light side on the print bed; the relief on top (+z)
// is the viewing side, so the image reads correctly when looked at from above.

class GrowF32 {
  constructor(n = 1 << 16) { this.a = new Float32Array(n); this.n = 0; }
  push(v) { if (this.n === this.a.length) this.grow(); this.a[this.n++] = v; }
  grow() { const b = new Float32Array(this.a.length * 2); b.set(this.a); this.a = b; }
  done() { return this.a.slice(0, this.n); }
}
class GrowU32 {
  constructor(n = 1 << 16) { this.a = new Uint32Array(n); this.n = 0; }
  push(v) { if (this.n === this.a.length) this.grow(); this.a[this.n++] = v; }
  grow() { const b = new Uint32Array(this.a.length * 2); b.set(this.a); this.a = b; }
  done() { return this.a.slice(0, this.n); }
}

/** Open addressing hash: integer key → vertex index. */
class VertexMap {
  constructor(cap = 1 << 16) {
    this.cap = cap;
    this.keys = new Int32Array(cap).fill(-1);
    this.vals = new Int32Array(cap);
    this.size = 0;
  }
  _slot(key) {
    let h = Math.imul(key, 0x9e3779b1) >>> 0;
    const mask = this.cap - 1;
    h &= mask;
    while (this.keys[h] !== -1 && this.keys[h] !== key) h = (h + 1) & mask;
    return h;
  }
  get(key) { const s = this._slot(key); return this.keys[s] === key ? this.vals[s] : -1; }
  set(key, val) {
    if ((this.size + 1) * 2 > this.cap) this._rehash();
    const s = this._slot(key);
    if (this.keys[s] === -1) this.size++;
    this.keys[s] = key;
    this.vals[s] = val;
  }
  _rehash() {
    const ok = this.keys, ov = this.vals;
    this.cap *= 2;
    this.keys = new Int32Array(this.cap).fill(-1);
    this.vals = new Int32Array(this.cap);
    this.size = 0;
    for (let i = 0; i < ok.length; i++) if (ok[i] !== -1) this.set(ok[i], ov[i]);
  }
}

/**
 * @param {{bot: Uint16Array, top: Uint16Array}[]} layers  interval layers; per pixel the
 *        non-empty intervals must be disjoint and must not touch
 * @returns {{positions: Float32Array, uvs: Float32Array, indices: Uint32Array,
 *            polys?: {start: Uint32Array, idx: Uint32Array}}}
 */
export function meshBody(layers, NX, NY, pitch, zLv, { polys = false, uvs = true, nudge = true } = {}) {
  const KL = zLv.length;
  const CW = NX + 1;
  const NL = layers.length;
  const pos = new GrowF32();
  const uv = uvs ? new GrowF32() : null;
  const idx = new GrowU32();
  const pStart = polys ? new GrowU32() : null;
  const pIdx = polys ? new GrowU32() : null;
  const vmap = new VertexMap(1 << 16);
  const NUDGE = nudge ? 0.001 : 0; // mm (STEP keeps exact topology, so no nudge there)

  // sorted non-empty intervals of pixel (i, j) → b[], t[]; returns the count
  function ivs(i, j, b, t) {
    if (i < 0 || j < 0 || i >= NX || j >= NY) return 0;
    const g = j * NX + i;
    let n = 0;
    for (let l = 0; l < NL; l++) {
      const lb = layers[l].bot[g], lt = layers[l].top[g];
      if (lt <= lb) continue;
      let p = n++;
      while (p > 0 && b[p - 1] > lb) { b[p] = b[p - 1]; t[p] = t[p - 1]; p--; }
      b[p] = lb; t[p] = lt;
    }
    return n;
  }
  // Pixels around a corner that only touch along a line or a point are different solids
  // locally; give each local component its own vertex so every edge stays 2-manifold.
  // q = index of a pixel around corner (ci, cj): 0 = (ci-1,cj-1), 1 = (ci,cj-1), 2 = (ci-1,cj), 3 = (ci,cj)
  const cb = new Int32Array(4), ct = new Int32Array(4), cin = new Uint8Array(4), par = new Int32Array(4);
  const sb = new Int32Array(NL), st = new Int32Array(NL);
  const find = (x) => { while (par[x] !== x) x = par[x] = par[par[x]]; return x; };
  const PAIRS = [0, 1, 0, 2, 1, 3, 2, 3];
  let offX = 0, offY = 0;
  function component(ci, cj, k, q) {
    for (let n = 0; n < 4; n++) {
      par[n] = n;
      cin[n] = 0;
      const c = ivs(ci - 1 + (n & 1), cj - 1 + (n >> 1), sb, st);
      for (let m = 0; m < c; m++) {
        if (sb[m] <= k && k <= st[m]) { cb[n] = sb[m]; ct[n] = st[m]; cin[n] = 1; break; }
      }
    }
    for (let p = 0; p < 8; p += 2) {
      const a = PAIRS[p], b = PAIRS[p + 1];
      if (cin[a] && cin[b] && Math.min(ct[a], ct[b]) - Math.max(cb[a], cb[b]) > 0) {
        const ra = find(a), rb = find(b);
        if (ra !== rb) par[Math.max(ra, rb)] = Math.min(ra, rb);
      }
    }
    const r = find(q);
    // when the corner is shared by several local solids, nudge this solid's vertex a
    // micrometre towards its own pixels so welded STL readers keep them apart
    offX = offY = 0;
    let other = false, sx = 0, sy = 0, cnt = 0;
    for (let n = 0; n < 4; n++) {
      if (!cin[n]) continue;
      if (find(n) !== r) { other = true; continue; }
      sx += (n & 1) - 0.5; sy += (n >> 1) - 0.5; cnt++;
    }
    if (other && cnt) {
      const l = Math.hypot(sx, sy);
      if (l > 1e-9) { offX = (sx / l) * NUDGE; offY = (-sy / l) * NUDGE; } // grid +i = world +x, +j = world −y
    }
    return r;
  }

  // vertex at corner (ci, cj), level k, belonging to a face of pixel (pi, pj)
  function vert(ci, cj, k, pi, pj) {
    const q = (pj - cj + 1) * 2 + (pi - ci + 1);
    const key = ((cj * CW + ci) * KL + k) * 4 + component(ci, cj, k, q);
    let v = vmap.get(key);
    if (v !== -1) return v;
    v = pos.n / 3;
    pos.push(ci * pitch + offX);
    pos.push((NY - cj) * pitch + offY);
    pos.push(zLv[k]);
    if (uv) { uv.push(ci / NX); uv.push(cj / NY); }
    vmap.set(key, v);
    return v;
  }

  function tri(a, b, c, nx, ny, nz) {
    const A = pos.a;
    const ax = A[a * 3], ay = A[a * 3 + 1], az = A[a * 3 + 2];
    const ux = A[b * 3] - ax, uy = A[b * 3 + 1] - ay, uz = A[b * 3 + 2] - az;
    const vx = A[c * 3] - ax, vy = A[c * 3 + 1] - ay, vz = A[c * 3 + 2] - az;
    const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
    idx.push(a);
    if (cx * nx + cy * ny + cz * nz >= 0) { idx.push(b); idx.push(c); }
    else { idx.push(c); idx.push(b); }
  }
  // polygon given in some order; reversed if its Newell normal disagrees with n
  function poly(list, nx, ny, nz) {
    if (!polys) return;
    const A = pos.a;
    let sx = 0, sy = 0, sz = 0;
    for (let i = 0; i < list.length; i++) {
      const p = list[i] * 3, q = list[(i + 1) % list.length] * 3;
      sx += (A[p + 1] - A[q + 1]) * (A[p + 2] + A[q + 2]);
      sy += (A[p + 2] - A[q + 2]) * (A[p] + A[q]);
      sz += (A[p] - A[q]) * (A[p + 1] + A[q + 1]);
    }
    pStart.push(pIdx.n);
    if (sx * nx + sy * ny + sz * nz >= 0) for (let i = 0; i < list.length; i++) pIdx.push(list[i]);
    else for (let i = list.length - 1; i >= 0; i--) pIdx.push(list[i]);
  }

  function quad(i, j, k, up) {
    const a = vert(i, j, k, i, j), b = vert(i + 1, j, k, i, j), c = vert(i + 1, j + 1, k, i, j), d = vert(i, j + 1, k, i, j);
    const nz = up ? 1 : -1;
    tri(a, b, c, 0, 0, nz);
    tri(a, c, d, 0, 0, nz);
    poly([a, b, c, d], 0, 0, nz);
  }

  // z break points on the vertical line through corner (ci, cj), strictly inside (k0, k1)
  const scratch = new Int32Array(8 * NL);
  const bb = new Int32Array(NL), bt = new Int32Array(NL);
  function breaks(ci, cj, k0, k1, out) {
    let n = 0;
    for (let q = 0; q < 4; q++) {
      const c = ivs(ci - 1 + (q & 1), cj - 1 + (q >> 1), bb, bt);
      for (let m = 0; m < c; m++) {
        if (bb[m] > k0 && bb[m] < k1) scratch[n++] = bb[m];
        if (bt[m] > k0 && bt[m] < k1) scratch[n++] = bt[m];
      }
    }
    for (let a = 1; a < n; a++) {
      const v = scratch[a];
      let b = a - 1;
      while (b >= 0 && scratch[b] > v) { scratch[b + 1] = scratch[b]; b--; }
      scratch[b + 1] = v;
    }
    out.length = 0;
    out.push(k0);
    for (let q = 0; q < n; q++) if (scratch[q] !== out[out.length - 1]) out.push(scratch[q]);
    out.push(k1);
    return out;
  }

  const Ls = [], Rs = [];
  // wall of pixel (oi, oj) on the edge from corner P to corner Q
  function wall(oi, oj, pi, pj, qi, qj, k0, k1, nx, ny) {
    const L = breaks(pi, pj, k0, k1, Ls);
    const R = breaks(qi, qj, k0, k1, Rs);
    let a = 0, b = 0;
    while (a < L.length - 1 || b < R.length - 1) {
      if (b === R.length - 1 || (a < L.length - 1 && L[a + 1] <= R[b + 1])) {
        tri(vert(pi, pj, L[a], oi, oj), vert(qi, qj, R[b], oi, oj), vert(pi, pj, L[a + 1], oi, oj), nx, ny, 0);
        a++;
      } else {
        tri(vert(pi, pj, L[a], oi, oj), vert(qi, qj, R[b], oi, oj), vert(qi, qj, R[b + 1], oi, oj), nx, ny, 0);
        b++;
      }
    }
    if (polys) {
      const list = [];
      for (let q = 0; q < L.length; q++) list.push(vert(pi, pj, L[q], oi, oj));
      for (let q = R.length - 1; q >= 0; q--) list.push(vert(qi, qj, R[q], oi, oj));
      poly(list, nx, ny, 0);
    }
  }

  // parts of A's intervals not covered by B's intervals (both sorted, disjoint)
  function exposed(ab, at, na, xb, xt, nb, cb2) {
    for (let m = 0; m < na; m++) {
      let lo = ab[m];
      const hi = at[m];
      for (let r = 0; r < nb && lo < hi; r++) {
        if (xt[r] <= lo || xb[r] >= hi) continue;
        if (xb[r] > lo) cb2(lo, xb[r]);
        lo = Math.max(lo, xt[r]);
      }
      if (lo < hi) cb2(lo, hi);
    }
  }

  const Ab = new Int32Array(NL), At = new Int32Array(NL), Bb = new Int32Array(NL), Bt = new Int32Array(NL);

  // top / bottom faces
  for (let j = 0; j < NY; j++) {
    for (let i = 0; i < NX; i++) {
      const c = ivs(i, j, Ab, At);
      for (let m = 0; m < c; m++) {
        quad(i, j, At[m], true);
        quad(i, j, Ab[m], false);
      }
    }
  }

  // walls between horizontally adjacent pixels: edge at corner column ci, rows j..j+1
  // grid +i direction is world +x
  for (let j = 0; j < NY; j++) {
    for (let ci = 0; ci <= NX; ci++) {
      const iA = ci - 1, iB = ci;
      const na = ivs(iA, j, Ab, At), nb = ivs(iB, j, Bb, Bt);
      if (!na && !nb) continue;
      exposed(Ab, At, na, Bb, Bt, nb, (k0, k1) => wall(iA, j, ci, j, ci, j + 1, k0, k1, 1, 0));
      exposed(Bb, Bt, nb, Ab, At, na, (k0, k1) => wall(iB, j, ci, j, ci, j + 1, k0, k1, -1, 0));
    }
  }
  // walls between vertically adjacent pixels: edge at corner row cj, cols i..i+1
  // grid +j direction is world −y
  for (let cj = 0; cj <= NY; cj++) {
    for (let i = 0; i < NX; i++) {
      const jA = cj - 1, jB = cj;
      const na = ivs(i, jA, Ab, At), nb = ivs(i, jB, Bb, Bt);
      if (!na && !nb) continue;
      exposed(Ab, At, na, Bb, Bt, nb, (k0, k1) => wall(i, jA, i, cj, i + 1, cj, k0, k1, 0, -1));
      exposed(Bb, Bt, nb, Ab, At, na, (k0, k1) => wall(i, jB, i, cj, i + 1, cj, k0, k1, 0, 1));
    }
  }

  const out = { positions: pos.done(), indices: idx.done() };
  if (uv) out.uvs = uv.done();
  if (polys) out.polys = { start: pStart.done(), idx: pIdx.done() };
  return out;
}
