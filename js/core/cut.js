// Cells cut by a vector outline (marching squares).
//
// A shape is given as a signed distance field φ sampled at the grid corners (φ < 0 inside).
// A cell whose corners disagree in sign is split by straight contour segments between the
// crossing points on its edges; crossing points are interpolated from the two corners of
// the edge, so both cells sharing an edge agree on them exactly.
//
// Piece vertices are "refs": 0–3 = corners c0 (i,j), c1 (i+1,j), c2 (i+1,j+1), c3 (i,j+1);
// 4–7 = the crossing on edge e0 (c0→c1), e1 (c1→c2), e2 (c3→c2), e3 (c0→c3).
// Every edge is parameterised from its canonical start corner (the one with the smaller
// grid index), which is what the t values refer to.

const CASES = new Map();

function build(mask, centerIn) {
  const s = [mask & 1, (mask >> 1) & 1, (mask >> 2) & 1, (mask >> 3) & 1]; // 1 = inside
  if (mask === 5 || mask === 10) {
    // saddle: decided by the cell center
    if (mask === 5) {
      return centerIn
        ? { pieces: [{ side: 1, refs: [0, 4, 5, 2, 6, 7] }, { side: 0, refs: [4, 1, 5] }, { side: 0, refs: [6, 3, 7] }], segs: [[4, 5], [6, 7]] }
        : { pieces: [{ side: 1, refs: [7, 0, 4] }, { side: 1, refs: [5, 2, 6] }, { side: 0, refs: [4, 1, 5, 6, 3, 7] }], segs: [[4, 7], [5, 6]] };
    }
    return centerIn
      ? { pieces: [{ side: 1, refs: [4, 1, 5, 6, 3, 7] }, { side: 0, refs: [7, 0, 4] }, { side: 0, refs: [5, 2, 6] }], segs: [[5, 6], [4, 7]] }
      : { pieces: [{ side: 1, refs: [4, 1, 5] }, { side: 1, refs: [6, 3, 7] }, { side: 0, refs: [0, 4, 5, 2, 6, 7] }], segs: [[4, 5], [6, 7]] };
  }
  const pin = [], pout = [], cross = [];
  for (let k = 0; k < 4; k++) {
    (s[k] ? pin : pout).push(k);
    const n = (k + 1) & 3;
    if (s[k] !== s[n]) {
      pin.push(4 + k);
      pout.push(4 + k);
      cross.push(4 + k);
    }
  }
  const pieces = [];
  if (pin.length >= 3) pieces.push({ side: 1, refs: pin });
  if (pout.length >= 3) pieces.push({ side: 0, refs: pout });
  return { pieces, segs: cross.length === 2 ? [cross] : [] };
}

/** Pieces and contour segments of a cell with corner values f0..f3. */
export function cellCase(f0, f1, f2, f3) {
  const mask = (f0 < 0 ? 1 : 0) | (f1 < 0 ? 2 : 0) | (f2 < 0 ? 4 : 0) | (f3 < 0 ? 8 : 0);
  const centerIn = f0 + f1 + f2 + f3 < 0 ? 1 : 0;
  const key = mask * 2 + centerIn;
  let c = CASES.get(key);
  if (!c) CASES.set(key, (c = build(mask, centerIn)));
  return c;
}

/** Crossing parameter on an edge from a (start) to b. */
export const edgeT = (a, b) => a / (a - b);

/** Local (0..1) coordinates of a ref, given the edge parameters t[0..3]. */
export function refXY(ref, t, out) {
  switch (ref) {
    case 0: out[0] = 0; out[1] = 0; break;
    case 1: out[0] = 1; out[1] = 0; break;
    case 2: out[0] = 1; out[1] = 1; break;
    case 3: out[0] = 0; out[1] = 1; break;
    case 4: out[0] = t[0]; out[1] = 0; break;
    case 5: out[0] = 1; out[1] = t[1]; break;
    case 6: out[0] = t[2]; out[1] = 1; break;
    default: out[0] = 0; out[1] = t[3];
  }
  return out;
}

/** Edge parameters of cell (i, j) for field f (corner array, row length CW). */
export function cellT(f, CW, i, j, t) {
  const c0 = j * CW + i, c1 = c0 + 1, c2 = c0 + CW + 1, c3 = c0 + CW;
  t[0] = edgeT(f[c0], f[c1]);
  t[1] = edgeT(f[c1], f[c2]);
  t[2] = edgeT(f[c3], f[c2]);
  t[3] = edgeT(f[c0], f[c3]);
  return t;
}

/** Area (cell units) of the inside pieces of a split cell. */
export function insideArea(f, CW, i, j) {
  const c0 = j * CW + i;
  const cs = cellCase(f[c0], f[c0 + 1], f[c0 + CW + 1], f[c0 + CW]);
  const t = cellT(f, CW, i, j, [0, 0, 0, 0]);
  const p = [0, 0], q = [0, 0];
  let area = 0;
  for (const pc of cs.pieces) {
    if (!pc.side) continue;
    let a = 0;
    for (let k = 0; k < pc.refs.length; k++) {
      refXY(pc.refs[k], t, p);
      refXY(pc.refs[(k + 1) % pc.refs.length], t, q);
      a += p[0] * q[1] - q[0] * p[1];
    }
    area += Math.abs(a) / 2;
  }
  return area;
}
