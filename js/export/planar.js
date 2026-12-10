// Merge coplanar, edge-connected polygons of a conforming mesh into larger planar faces
// (outer loop + holes). Because the input has no T-junctions, removing the edges shared
// inside a plane keeps the result conforming. Most faces lie on axis-aligned planes; the
// walls along a shaped outline are vertical planes of any direction (`general`).

/**
 * @param {Float32Array} v positions
 * @param {{start: Uint32Array, idx: Uint32Array}} polys
 * @returns {{axis: number, sign: boolean, off: number, general: boolean, n: number[], d: number,
 *            key: string, outer: number[], holes: number[][]}[]}
 */
export function mergePlanar(v, polys) {
  const { start, idx } = polys;
  const nf = start.length;
  const nv = v.length / 3;
  const end = (f) => (f + 1 < nf ? start[f + 1] : idx.length);

  // plane of every polygon
  const axis = new Uint8Array(nf), sign = new Uint8Array(nf), off = new Float64Array(nf);
  const plId = new Int32Array(nf), plKeys = new Map(), plInfo = [];
  for (let f = 0; f < nf; f++) {
    const s = start[f], e = end(f);
    let nx = 0, ny = 0, nz = 0;
    for (let q = s; q < e; q++) {
      const a = idx[q] * 3, b = idx[q + 1 < e ? q + 1 : s] * 3;
      nx += (v[a + 1] - v[b + 1]) * (v[a + 2] + v[b + 2]);
      ny += (v[a + 2] - v[b + 2]) * (v[a] + v[b]);
      nz += (v[a] - v[b]) * (v[a + 1] + v[b + 1]);
    }
    const ax = Math.abs(nx), ay = Math.abs(ny), az = Math.abs(nz);
    const k = ax >= ay && ax >= az ? 0 : ay >= az ? 1 : 2;
    axis[f] = k;
    sign[f] = [nx, ny, nz][k] >= 0 ? 1 : 0;
    off[f] = Math.round(v[idx[s] * 3 + k] * 1e4) / 1e4;
    const len = Math.hypot(nx, ny, nz) || 1;
    const ux = nx / len, uy = ny / len, uz = nz / len;
    const general = Math.max(Math.abs(ux), Math.abs(uy), Math.abs(uz)) < 0.999999;
    let key, d = 0;
    if (general) {
      const p = idx[s] * 3;
      d = ux * v[p] + uy * v[p + 1] + uz * v[p + 2];
      key = `g${Math.round(ux * 1e5)},${Math.round(uy * 1e5)},${Math.round(uz * 1e5)},${Math.round(d * 1e4)}`;
    } else key = `${k}${sign[f] ? '+' : '-'}${off[f]}`;
    let id = plKeys.get(key);
    if (id === undefined) {
      id = plInfo.length;
      plKeys.set(key, id);
      plInfo.push({ general, n: general ? [ux, uy, uz] : null, d, key });
    }
    plId[f] = id;
  }
  const samePlane = (f, g) => plId[f] === plId[g];

  // directed edge → polygon
  const edgeOwner = new Map();
  for (let f = 0; f < nf; f++) {
    const s = start[f], e = end(f);
    for (let q = s; q < e; q++) edgeOwner.set(idx[q] * nv + idx[q + 1 < e ? q + 1 : s], f);
  }

  // union polygons that share an edge inside the same plane
  const par = new Int32Array(nf);
  for (let f = 0; f < nf; f++) par[f] = f;
  const find = (x) => { while (par[x] !== x) x = par[x] = par[par[x]]; return x; };
  const internal = (a, b, f) => {
    const g = edgeOwner.get(b * nv + a);
    return g !== undefined && samePlane(f, g);
  };
  for (let f = 0; f < nf; f++) {
    const s = start[f], e = end(f);
    for (let q = s; q < e; q++) {
      const a = idx[q], b = idx[q + 1 < e ? q + 1 : s];
      const g = edgeOwner.get(b * nv + a);
      if (g !== undefined && samePlane(f, g)) {
        const ra = find(f), rb = find(g);
        if (ra !== rb) par[ra] = rb;
      }
    }
  }

  // boundary edges per component
  const comp = new Map(); // root → Map(vertex → [next...])
  for (let f = 0; f < nf; f++) {
    const s = start[f], e = end(f);
    const r = find(f);
    let out = comp.get(r);
    if (!out) comp.set(r, (out = { f, next: new Map() }));
    for (let q = s; q < e; q++) {
      const a = idx[q], b = idx[q + 1 < e ? q + 1 : s];
      if (internal(a, b, f)) continue;
      const list = out.next.get(a);
      if (list) list.push(b);
      else out.next.set(a, [b]);
    }
  }

  const faces = [];
  for (const { f, next } of comp.values()) {
    const k = axis[f];
    const pl = plInfo[plId[f]];
    const n = [0, 0, 0];
    if (pl.general) { n[0] = pl.n[0]; n[1] = pl.n[1]; n[2] = pl.n[2]; } else n[k] = sign[f] ? 1 : -1;
    const base = { axis: k, sign: !!sign[f], off: off[f], general: pl.general, n: pl.general ? pl.n : n, d: pl.d, key: pl.key };
    const loops = [];
    for (const [s0, outs] of next) {
      while (outs.length) {
        const loop = [s0];
        let prev = s0;
        let cur = outs.pop();
        let guard = 0;
        while (cur !== s0 && guard++ < 1e7) {
          loop.push(cur);
          const cand = next.get(cur);
          if (!cand || !cand.length) break;
          // choose the sharpest left turn (interior is on the left for outward normal n)
          let best = 0, bestScore = -Infinity;
          const dx = v[cur * 3] - v[prev * 3], dy = v[cur * 3 + 1] - v[prev * 3 + 1], dz = v[cur * 3 + 2] - v[prev * 3 + 2];
          for (let c = 0; c < cand.length; c++) {
            const w = cand[c];
            const ex = v[w * 3] - v[cur * 3], ey = v[w * 3 + 1] - v[cur * 3 + 1], ez = v[w * 3 + 2] - v[cur * 3 + 2];
            const cr = (dy * ez - dz * ey) * n[0] + (dz * ex - dx * ez) * n[1] + (dx * ey - dy * ex) * n[2];
            const dt = dx * ex + dy * ey + dz * ez;
            const score = Math.atan2(cr, dt); // +π/2 left, 0 straight, −π/2 right
            if (score > bestScore) { bestScore = score; best = c; }
          }
          prev = cur;
          cur = cand.splice(best, 1)[0];
        }
        if (loop.length >= 3) loops.push(loop);
      }
    }
    // classify loops by signed area along n
    const outers = [], holes = [];
    for (const L of loops) {
      let sx = 0, sy = 0, sz = 0;
      for (let i = 0; i < L.length; i++) {
        const p = L[i] * 3, q = L[(i + 1) % L.length] * 3;
        sx += (v[p + 1] - v[q + 1]) * (v[p + 2] + v[q + 2]);
        sy += (v[p + 2] - v[q + 2]) * (v[p] + v[q]);
        sz += (v[p] - v[q]) * (v[p + 1] + v[q + 1]);
      }
      const area = (sx * n[0] + sy * n[1] + sz * n[2]) / 2;
      (area > 0 ? outers : holes).push({ L, area: Math.abs(area) });
    }
    if (outers.length === 1) {
      faces.push({ ...base, outer: outers[0].L, holes: holes.map((x) => x.L) });
      continue;
    }
    // several outer loops: give each hole to the smallest outer loop that contains it
    const [ua, va] = k === 0 ? [1, 2] : k === 1 ? [2, 0] : [0, 1];
    const inside = (L, pu, pv) => {
      let c = false;
      for (let i = 0, j = L.length - 1; i < L.length; j = i++) {
        const ui = v[L[i] * 3 + ua], vi = v[L[i] * 3 + va], uj = v[L[j] * 3 + ua], vj = v[L[j] * 3 + va];
        if (vi > pv !== vj > pv && pu < ((uj - ui) * (pv - vi)) / (vj - vi) + ui) c = !c;
      }
      return c;
    };
    const fs = outers.map((o) => ({ ...base, outer: o.L, holes: [], area: o.area }));
    for (const hl of holes) {
      const a = hl.L[0] * 3, b = hl.L[1] * 3;
      const pu = (v[a + ua] + v[b + ua]) / 2, pv = (v[a + va] + v[b + va]) / 2;
      let best = null;
      for (const o of fs) if (inside(o.outer, pu, pv) && (!best || o.area < best.area)) best = o;
      (best || fs[0]).holes.push(hl.L);
    }
    fs.forEach((o) => faces.push(o));
  }
  return faces;
}
