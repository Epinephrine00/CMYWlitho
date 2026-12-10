// Column mesher.
//
// A body is a set of pixel columns: pixel (i, j) occupies one or more disjoint level
// intervals [bot, top] (the white body has a base under the colors and a relief above).
// The surface is built from per-pixel top/bottom quads and vertical walls where the
// neighbouring column does not cover the same z range. Every wall is triangulated as
// a "zipper" through all z break points that exist on its two vertical edges, so no
// T-junctions are created and the result is watertight.
//
// A shaped model passes `cut`: cells the vector outline crosses are split into pieces
// (see cut.js) with their own content, and the outline becomes slanted walls between the
// pieces. Vertices then live at grid corners and at crossing points on grid edges; both
// kinds carry four "slots" (the faces around them) for the local component logic.
//
// Model frame (mm): z = 0 is the flat light side on the print bed; the relief on top (+z)
// is the viewing side, so the image reads correctly when looked at from above.

import { cellCase, cellT, refXY } from './cut.js';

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
 * @param {object} [opts]
 * @param {{type: Uint8Array, phiIn: Float32Array, phiOut: Float32Array}|null} [cut]
 *        type per cell: 0 whole, 1 split by φin, 2 split by φout (fields at grid corners)
 * @param {{bot: Uint16Array, top: Uint16Array}[]} [outLayers]  content of the outer piece
 * @returns {{positions: Float32Array, uvs: Float32Array, indices: Uint32Array,
 *            polys?: {start: Uint32Array, idx: Uint32Array}}}
 */
export function meshBody(layers, NX, NY, pitch, zLv, { polys = false, uvs = true, nudge = true } = {}, cut = null, outLayers = []) {
  const KL = zLv.length;
  const CW = NX + 1;
  const NL = layers.length;
  const NLM = Math.max(1, NL, outLayers.length);
  const pos = new GrowF32();
  const uv = uvs ? new GrowF32() : null;
  const idx = new GrowU32();
  const pStart = polys ? new GrowU32() : null;
  const pIdx = polys ? new GrowU32() : null;
  const vmap = new VertexMap(1 << 16);
  const xmap = new Map(); // vertices on crossing points
  const NUDGE = nudge ? 0.001 : 0; // mm (STEP keeps exact topology, so no nudge there)
  const ctype = cut ? cut.type : null;
  const phiIn = cut ? cut.phiIn : null, phiOut = cut ? cut.phiOut : null;

  // sorted non-empty intervals of pixel (i, j), side 1 = inner piece (or whole cell),
  // 0 = outer piece of a split cell → b[], t[]; returns the count
  function ivs(i, j, side, b, t) {
    if (i < 0 || j < 0 || i >= NX || j >= NY) return 0;
    const g = j * NX + i;
    const src = side === 0 && ctype && ctype[g] ? outLayers : layers;
    let n = 0;
    for (let l = 0; l < src.length; l++) {
      const lb = src[l].bot[g], lt = src[l].top[g];
      if (lt <= lb) continue;
      let p = n++;
      while (p > 0 && b[p - 1] > lb) { b[p] = b[p - 1]; t[p] = t[p - 1]; p--; }
      b[p] = lb; t[p] = lt;
    }
    return n;
  }
  const fieldOf = (i, j) => (ctype[j * NX + i] === 1 ? phiIn : phiOut);
  // the piece of cell (i, j) that contains corner (ci, cj)
  function sideAt(i, j, ci, cj) {
    if (!ctype || i < 0 || j < 0 || i >= NX || j >= NY || !ctype[j * NX + i]) return 1;
    return fieldOf(i, j)[cj * CW + ci] < 0 ? 1 : 0;
  }
  // field that crosses edge (kind 1: (ci,cj)→(ci+1,cj), kind 2: (ci,cj)→(ci,cj+1)), or null
  function edgeField(kind, ci, cj) {
    if (!cut) return null;
    const a = cj * CW + ci, b = kind === 1 ? a + 1 : a + CW;
    if (phiIn[a] < 0 !== phiIn[b] < 0) return phiIn;
    if (phiOut[a] < 0 !== phiOut[b] < 0) return phiOut;
    return null;
  }

  // Faces around a vertex sit in 4 slots. Corner (kind 0): slot n = pixel
  // (ci-1+(n&1), cj-1+(n>>1)). Crossing (kind 1/2): A = cell before the edge (−j / −i),
  // B = after; slots A-in, A-out, B-in, B-out. In both cases the adjacent slot pairs are
  // 0-1, 0-2, 1-3, 2-3.
  const sN = new Int32Array(4), sB = new Int32Array(4 * NLM), sT = new Int32Array(4 * NLM);
  const sdx = new Float32Array(4), sdy = new Float32Array(4);
  function fillSlots(kind, ci, cj) {
    if (kind === 0) {
      for (let n = 0; n < 4; n++) {
        const i = ci - 1 + (n & 1), j = cj - 1 + (n >> 1);
        sN[n] = ivs(i, j, sideAt(i, j, ci, cj), sB.subarray(n * NLM), sT.subarray(n * NLM));
        sdx[n] = (n & 1) - 0.5; sdy[n] = (n >> 1) - 0.5;
      }
      return;
    }
    const ai = kind === 1 ? ci : ci - 1, aj = kind === 1 ? cj - 1 : cj;
    const f = edgeField(kind, ci, cj);
    const startIn = f[cj * CW + ci] < 0;
    for (let n = 0; n < 4; n++) {
      const i = n < 2 ? ai : ci, j = n < 2 ? aj : cj;
      const side = n & 1 ? 0 : 1;
      sN[n] = ivs(i, j, side, sB.subarray(n * NLM), sT.subarray(n * NLM));
      const across = n < 2 ? -0.5 : 0.5;
      const along = (side === 1) === startIn ? -0.5 : 0.5; // towards the corner of that side
      if (kind === 1) { sdx[n] = along; sdy[n] = across; } else { sdx[n] = across; sdy[n] = along; }
    }
  }

  // Faces around a vertex that only touch along a line or a point are different solids
  // locally; give each local component its own vertex so every edge stays 2-manifold.
  const cb = new Int32Array(4), ct = new Int32Array(4), cin = new Uint8Array(4), par = new Int32Array(4);
  const find = (x) => { while (par[x] !== x) x = par[x] = par[par[x]]; return x; };
  const PAIRS = [0, 1, 0, 2, 1, 3, 2, 3];
  let offX = 0, offY = 0;
  function component(kind, ci, cj, k, q) {
    fillSlots(kind, ci, cj);
    for (let n = 0; n < 4; n++) {
      par[n] = n;
      cin[n] = 0;
      for (let m = 0; m < sN[n]; m++) {
        const b = sB[n * NLM + m], t = sT[n * NLM + m];
        if (b <= k && k <= t) { cb[n] = b; ct[n] = t; cin[n] = 1; break; }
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
    // when the vertex is shared by several local solids, nudge this solid's vertex a
    // micrometre towards its own faces so welded STL readers keep them apart
    offX = offY = 0;
    let other = false, sx = 0, sy = 0, cnt = 0;
    for (let n = 0; n < 4; n++) {
      if (!cin[n]) continue;
      if (find(n) !== r) { other = true; continue; }
      sx += sdx[n]; sy += sdy[n]; cnt++;
    }
    if (other && cnt) {
      const l = Math.hypot(sx, sy);
      if (l > 1e-9) { offX = (sx / l) * NUDGE; offY = (-sy / l) * NUDGE; } // grid +i = world +x, +j = world −y
    }
    return r;
  }

  // vertex of kind 0 (corner), 1 (crossing on a horizontal edge), 2 (vertical edge)
  function vtx(kind, ci, cj, k, q) {
    const comp = component(kind, ci, cj, k, q);
    let v;
    if (kind === 0) {
      const key = ((cj * CW + ci) * KL + k) * 4 + comp;
      v = vmap.get(key);
      if (v !== -1) return v;
      v = pos.n / 3;
      vmap.set(key, v);
      pushV(ci, cj, k);
      return v;
    }
    const key = (((cj * CW + ci) * 2 + kind - 1) * KL + k) * 4 + comp;
    v = xmap.get(key);
    if (v !== undefined) return v;
    v = pos.n / 3;
    xmap.set(key, v);
    const f = edgeField(kind, ci, cj);
    const a = cj * CW + ci, b = kind === 1 ? a + 1 : a + CW;
    const t = f[a] / (f[a] - f[b]);
    if (kind === 1) pushV(ci + t, cj, k); else pushV(ci, cj + t, k);
    return v;
  }
  function pushV(gx, gy, k) {
    pos.push(gx * pitch + offX);
    pos.push((NY - gy) * pitch + offY);
    pos.push(zLv[k]);
    if (uv) { uv.push(gx / NX); uv.push(gy / NY); }
  }
  // slot of pixel (pi, pj) at corner (ci, cj)
  const cslot = (ci, cj, pi, pj) => (pj - cj + 1) * 2 + (pi - ci + 1);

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
    const a = vtx(0, i, j, k, 3), b = vtx(0, i + 1, j, k, 2), c = vtx(0, i + 1, j + 1, k, 0), d = vtx(0, i, j + 1, k, 1);
    const nz = up ? 1 : -1;
    tri(a, b, c, 0, 0, nz);
    tri(a, c, d, 0, 0, nz);
    poly([a, b, c, d], 0, 0, nz);
  }

  // z break points on the vertical line through a vertex, strictly inside (k0, k1)
  const scratch = new Int32Array(8 * NLM);
  function breaks(kind, ci, cj, k0, k1, out) {
    fillSlots(kind, ci, cj);
    let n = 0;
    for (let q = 0; q < 4; q++) {
      for (let m = 0; m < sN[q]; m++) {
        const b = sB[q * NLM + m], t = sT[q * NLM + m];
        if (b > k0 && b < k1) scratch[n++] = b;
        if (t > k0 && t < k1) scratch[n++] = t;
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
  // wall between vertex P (kind pk, slot pq) and vertex Q, from level k0 to k1
  function wall(pk, pi, pj, pq, qk, qi, qj, qq, k0, k1, nx, ny) {
    const L = breaks(pk, pi, pj, k0, k1, Ls);
    const R = breaks(qk, qi, qj, k0, k1, Rs);
    let a = 0, b = 0;
    while (a < L.length - 1 || b < R.length - 1) {
      if (b === R.length - 1 || (a < L.length - 1 && L[a + 1] <= R[b + 1])) {
        tri(vtx(pk, pi, pj, L[a], pq), vtx(qk, qi, qj, R[b], qq), vtx(pk, pi, pj, L[a + 1], pq), nx, ny, 0);
        a++;
      } else {
        tri(vtx(pk, pi, pj, L[a], pq), vtx(qk, qi, qj, R[b], qq), vtx(qk, qi, qj, R[b + 1], qq), nx, ny, 0);
        b++;
      }
    }
    if (polys) {
      const list = [];
      for (let q = 0; q < L.length; q++) list.push(vtx(pk, pi, pj, L[q], pq));
      for (let q = R.length - 1; q >= 0; q--) list.push(vtx(qk, qi, qj, R[q], qq));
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

  const Ab = new Int32Array(NLM), At = new Int32Array(NLM), Bb = new Int32Array(NLM), Bt = new Int32Array(NLM);

  // ---------------- top / bottom faces
  // crossing ref (4..7) of cell (i, j) → [kind, ci, cj, slot base (A=0 / B=2)]
  const EREF = [
    (i, j) => [1, i, j, 2], // e0: top edge, the cell is after it (B)
    (i, j) => [2, i + 1, j, 0], // e1: right edge, the cell is before it (A)
    (i, j) => [1, i, j + 1, 0], // e2: bottom edge (A)
    (i, j) => [2, i, j, 2], // e3: left edge (B)
  ];
  const CREF = [[0, 0], [1, 0], [1, 1], [0, 1]];
  function refVtx(i, j, ref, side, k) {
    if (ref < 4) {
      const ci = i + CREF[ref][0], cj = j + CREF[ref][1];
      return vtx(0, ci, cj, k, cslot(ci, cj, i, j));
    }
    const [kind, ci, cj, base] = EREF[ref - 4](i, j);
    return vtx(kind, ci, cj, k, base + (side ? 0 : 1));
  }
  const tt = [0, 0, 0, 0], P0 = [0, 0], P1 = [0, 0], PC = [0, 0];

  for (let j = 0; j < NY; j++) {
    for (let i = 0; i < NX; i++) {
      if (!ctype || !ctype[j * NX + i]) {
        const c = ivs(i, j, 1, Ab, At);
        for (let m = 0; m < c; m++) {
          quad(i, j, At[m], true);
          quad(i, j, Ab[m], false);
        }
        continue;
      }
      // split cell: pieces and the contour walls between them
      const f = fieldOf(i, j);
      const c0 = j * CW + i;
      const cs = cellCase(f[c0], f[c0 + 1], f[c0 + CW + 1], f[c0 + CW]);
      cellT(f, CW, i, j, tt);
      for (const pc of cs.pieces) {
        const c = ivs(i, j, pc.side, Ab, At);
        for (let m = 0; m < c; m++) {
          for (const [k, nz] of [[At[m], 1], [Ab[m], -1]]) {
            const list = pc.refs.map((r) => refVtx(i, j, r, pc.side, k));
            for (let q = 1; q + 1 < list.length; q++) tri(list[0], list[q], list[q + 1], 0, 0, nz);
            poly(list, 0, 0, nz);
          }
        }
      }
      const ni = ivs(i, j, 1, Ab, At), no = ivs(i, j, 0, Bb, Bt);
      for (const [ea, eb] of cs.segs) {
        // outward normal of the inner piece across this segment (grid coords)
        refXY(ea, tt, P0);
        refXY(eb, tt, P1);
        const inner = cs.pieces.find((pc) => pc.side === 1 && pc.refs.includes(ea) && pc.refs.includes(eb));
        let cx = 0, cy = 0;
        for (const r of inner.refs) { refXY(r, tt, PC); cx += PC[0]; cy += PC[1]; }
        cx /= inner.refs.length; cy /= inner.refs.length;
        let gx = P1[1] - P0[1], gy = -(P1[0] - P0[0]);
        if (gx * ((P0[0] + P1[0]) / 2 - cx) + gy * ((P0[1] + P1[1]) / 2 - cy) < 0) { gx = -gx; gy = -gy; }
        const wx = gx, wy = -gy; // world normal
        const [ka, ai, aj, abase] = EREF[ea - 4](i, j);
        const [kb2, bi, bj, bbase] = EREF[eb - 4](i, j);
        exposed(Ab, At, ni, Bb, Bt, no, (k0, k1) => wall(ka, ai, aj, abase, kb2, bi, bj, bbase, k0, k1, wx, wy));
        exposed(Bb, Bt, no, Ab, At, ni, (k0, k1) => wall(ka, ai, aj, abase + 1, kb2, bi, bj, bbase + 1, k0, k1, -wx, -wy));
      }
    }
  }

  // ---------------- walls on grid edges
  // edge from corner (pi,pj) to corner (qi,qj) between cell A (before) and B (after);
  // `kind` is the crossing kind of this edge; normal of A's wall is (nx, ny) (world)
  function gridEdge(kind, pi, pj, qi, qj, ai, aj, bi, bj, nx, ny) {
    const f = edgeField(kind, pi, pj);
    if (!f) {
      const sa = sideAt(ai, aj, pi, pj), sb = sideAt(bi, bj, pi, pj);
      const na = ivs(ai, aj, sa, Ab, At), nb = ivs(bi, bj, sb, Bb, Bt);
      if (!na && !nb) return;
      exposed(Ab, At, na, Bb, Bt, nb, (k0, k1) => wall(0, pi, pj, cslot(pi, pj, ai, aj), 0, qi, qj, cslot(qi, qj, ai, aj), k0, k1, nx, ny));
      exposed(Bb, Bt, nb, Ab, At, na, (k0, k1) => wall(0, pi, pj, cslot(pi, pj, bi, bj), 0, qi, qj, cslot(qi, qj, bi, bj), k0, k1, -nx, -ny));
      return;
    }
    // split at the crossing X: P→X on P's side, X→Q on the other side
    const sP = f[pj * CW + pi] < 0 ? 1 : 0;
    for (const [side, ck, cci, ccj] of [[sP, 0, pi, pj], [1 - sP, 0, qi, qj]]) {
      const na = ivs(ai, aj, side, Ab, At), nb = ivs(bi, bj, side, Bb, Bt);
      if (!na && !nb) continue;
      const xs = side ? 0 : 1;
      exposed(Ab, At, na, Bb, Bt, nb, (k0, k1) => wall(ck, cci, ccj, cslot(cci, ccj, ai, aj), kind, pi, pj, xs, k0, k1, nx, ny));
      exposed(Bb, Bt, nb, Ab, At, na, (k0, k1) => wall(ck, cci, ccj, cslot(cci, ccj, bi, bj), kind, pi, pj, 2 + xs, k0, k1, -nx, -ny));
    }
  }
  // vertical grid lines (column ci, rows j..j+1); grid +i direction is world +x
  for (let j = 0; j < NY; j++) {
    for (let ci = 0; ci <= NX; ci++) gridEdge(2, ci, j, ci, j + 1, ci - 1, j, ci, j, 1, 0);
  }
  // horizontal grid lines (row cj, cols i..i+1); grid +j direction is world −y
  for (let cj = 0; cj <= NY; cj++) {
    for (let i = 0; i < NX; i++) gridEdge(1, i, cj, i + 1, cj, i, cj - 1, i, cj, 0, -1);
  }

  const out = { positions: pos.done(), indices: idx.done() };
  if (uv) out.uvs = uv.done();
  if (polys) out.polys = { start: pStart.done(), idx: pIdx.done() };
  return out;
}
