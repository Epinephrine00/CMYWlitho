// Image → CMYW layer stack.
//
// 1. adjust the image (brightness / contrast / saturation / gamma) and go to linear light
// 2. per pixel, solve how much white, cyan, magenta and yellow the light has to pass
//    through so that the backlit transmission matches the pixel (Beer–Lambert model,
//    projected coordinate descent, box constrained)
// 3. smooth the color maps to what the nozzle can draw
// 4. stack the bodies from the bed (= flat light side): white base, colors, white relief
//    (viewing side), and snap every interface to the layer grid (optionally error-diffused)
// 5. simulate the backlit result from the quantized stack

import { srgbToLinear, linearToSrgb, filamentAlpha } from './color.js';
import { filterImage } from './filters.js';
import { insideArea } from './cut.js';

export const ORDERS = ['CMY', 'CYM', 'MCY', 'MYC', 'YCM', 'YMC'];
const LETTER_TO_BODY = { C: 0, M: 1, Y: 2 };

// Thickness plan. `total` is the hard maximum (and the frame thickness). In auto mode the
// base, the minimum relief and the per-color maximum are derived from it; the solver then
// keeps every pixel's stack within the budget left after base + minimum relief.
export function thicknessPlan(P) {
  const T = Math.max(0.2, +P.total || 4);
  const layer = Math.max(1e-3, P.layer);
  const first = Math.max(1e-3, P.firstLayer);
  let wBase, wMin, wMax, cMax;
  if (P.autoThick !== false) {
    const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
    wBase = clamp(0.1 * T, first, 0.8);
    wMin = clamp(0.1 * T, Math.max(0.3, 2 * layer), 0.8);
    const B = Math.max(0, T - wBase - wMin - layer);
    cMax = Math.min(1, 0.3 * B);
    wMax = wMin + B;
    const r = (v) => Math.round(v * 100) / 100;
    wBase = r(wBase); wMin = r(wMin); wMax = r(wMax); cMax = r(cMax);
  } else {
    ({ wBase, wMin, wMax, cMax } = P);
  }
  // one layer of margin so that rounding to the layer grid stays under the maximum
  const budget = Math.max(0, T - wBase - wMin - layer);
  return { total: T, wBase, wMin, wMax, cMax, budget };
}

export function makeLevels(firstLayer, layer) {
  const h1 = Math.max(1e-3, firstLayer);
  const h = Math.max(1e-3, layer);
  return {
    h1,
    h,
    z: (k) => (k <= 0 ? 0 : h1 + (k - 1) * h),
    u: (z) => (z <= h1 ? z / h1 : 1 + (z - h1) / h),
  };
}

function boxBlur1D(src, dst, w, h, r, horizontal) {
  const n = horizontal ? w : h;
  const lines = horizontal ? h : w;
  const stride = horizontal ? 1 : w;
  const lineStride = horizontal ? w : 1;
  for (let l = 0; l < lines; l++) {
    const base = l * lineStride;
    let acc = 0;
    // clamp-to-edge window
    for (let k = -r; k <= r; k++) acc += src[base + Math.min(n - 1, Math.max(0, k)) * stride];
    for (let i = 0; i < n; i++) {
      dst[base + i * stride] = acc / (2 * r + 1);
      const out = Math.max(0, i - r);
      const inn = Math.min(n - 1, i + r + 1);
      acc += src[base + inn * stride] - src[base + out * stride];
    }
  }
}

/** In-place box blur of a single-channel float image. */
export function boxBlur(arr, w, h, r, passes = 1) {
  if (r < 1) return arr;
  const tmp = new Float32Array(arr.length);
  for (let p = 0; p < passes; p++) {
    boxBlur1D(arr, tmp, w, h, r, true);
    boxBlur1D(tmp, arr, w, h, r, false);
  }
  return arr;
}

/** Approximate Gaussian blur (three box passes). */
export function gaussBlur(arr, w, h, sigma) {
  if (sigma < 0.35) return arr;
  const r = Math.max(1, Math.round(Math.sqrt((12 * sigma * sigma) / 3 + 1) / 2));
  return boxBlur(arr, w, h, r, 3);
}

/** Exact squared Euclidean distance to the nearest `inside` cell (Felzenszwalb–Huttenlocher). */
function distanceSq(inside, W, H) {
  const INF = 1e20;
  const D = new Float64Array(W * H);
  for (let i = 0; i < W * H; i++) D[i] = inside[i] ? 0 : INF;
  const n = Math.max(W, H);
  const f = new Float64Array(n), d = new Float64Array(n), v = new Int32Array(n), z = new Float64Array(n + 1);
  const pass = (len) => {
    let k = 0;
    v[0] = 0; z[0] = -Infinity; z[1] = Infinity;
    for (let q = 1; q < len; q++) {
      let s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      while (s <= z[k]) {
        k--;
        s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      }
      k++;
      v[k] = q; z[k] = s; z[k + 1] = Infinity;
    }
    k = 0;
    for (let q = 0; q < len; q++) {
      while (z[k + 1] < q) k++;
      const p = v[k];
      d[q] = (q - p) * (q - p) + f[p];
    }
  };
  for (let x = 0; x < W; x++) {
    for (let y = 0; y < H; y++) f[y] = D[y * W + x];
    pass(H);
    for (let y = 0; y < H; y++) D[y * W + x] = d[y];
  }
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) f[x] = D[y * W + x];
    pass(W);
    for (let x = 0; x < W; x++) D[y * W + x] = d[x];
  }
  return D;
}

/**
 * Vector outline → signed distance at the grid corners (cell units, < 0 inside).
 * `bits` is the shape rasterised at `s` samples per cell over the image area (it is already
 * inset by half a cell, so straight edges of the box run through cell middles).
 * φin is the shape itself, φout = φin − border is the outer edge of the frame.
 */
function shapeField({ s, bits }, nx, ny, bp, NX, NY) {
  const SW = NX * s, SH = NY * s, IW = nx * s;
  const set = new Uint8Array(SW * SH);
  for (let y = 0; y < ny * s; y++) {
    const row = (y + bp * s) * SW + bp * s;
    for (let x = 0; x < IW; x++) set[row + x] = bits[y * IW + x] ? 1 : 0;
  }
  const Dout = distanceSq(set, SW, SH); // to the nearest inside sample
  for (let q = 0; q < set.length; q++) set[q] ^= 1;
  const Din = distanceSq(set, SW, SH); // to the nearest outside sample (set = outside now)
  const sd = new Float32Array(SW * SH);
  for (let q = 0; q < sd.length; q++) sd[q] = set[q] ? Math.sqrt(Dout[q]) - 0.5 : 0.5 - Math.sqrt(Din[q]);

  const CW = NX + 1, CH = NY + 1;
  const EPS = 0.02; // keep corners off the outline (no zero-length edges)
  const snap = (v) => (v < 0 ? (v > -EPS ? -EPS : v) : v < EPS ? EPS : v);
  const phiIn = new Float32Array(CW * CH), phiOut = new Float32Array(CW * CH);
  for (let cj = 0; cj < CH; cj++) {
    const Y = Math.min(SH - 1, Math.max(0, cj * s - 0.5));
    const y0 = Math.min(SH - 2, Math.floor(Y)), fy = Y - y0;
    for (let ci = 0; ci < CW; ci++) {
      const X = Math.min(SW - 1, Math.max(0, ci * s - 0.5));
      const x0 = Math.min(SW - 2, Math.floor(X)), fx = X - x0;
      const q = y0 * SW + x0;
      let v = (sd[q] * (1 - fx) + sd[q + 1] * fx) * (1 - fy) + (sd[q + SW] * (1 - fx) + sd[q + SW + 1] * fx) * fy;
      v /= s;
      // the image area's own border is outside the (inset) shape
      if (ci <= bp || cj <= bp || ci >= bp + nx || cj >= bp + ny) v = Math.max(v, 0.25);
      const c = cj * CW + ci;
      phiIn[c] = snap(v);
      phiOut[c] = bp > 0 ? snap(v - bp) : phiIn[c];
    }
  }
  // cell types: 0 empty, 1 image, 2 frame, 3 split by the shape, 4 split by the frame's edge
  const NN = NX * NY;
  const ctype = new Uint8Array(NN), cutType = new Uint8Array(NN), inFrac = new Float32Array(NN);
  const imgMask = new Uint8Array(nx * ny);
  for (let j = 0; j < NY; j++) {
    for (let i = 0; i < NX; i++) {
      const c0 = j * CW + i, cs = [c0, c0 + 1, c0 + CW + 1, c0 + CW];
      let nIn = 0, nOut = 0;
      for (const c of cs) { if (phiIn[c] < 0) nIn++; if (phiOut[c] < 0) nOut++; }
      const g = j * NX + i;
      let t = 0;
      if (nIn > 0 && nIn < 4) t = 3;
      else if (nIn === 4) t = 1;
      else if (nOut > 0 && nOut < 4) t = 4;
      else if (nOut === 4) t = 2;
      ctype[g] = t;
      if (t === 3) { cutType[g] = 1; inFrac[g] = insideArea(phiIn, CW, i, j); }
      else if (t === 4) { cutType[g] = 2; inFrac[g] = insideArea(phiOut, CW, i, j); }
      else inFrac[g] = 1;
      if (t === 1 || t === 3) imgMask[(j - bp) * nx + (i - bp)] = 1;
    }
  }
  return { phiIn, phiOut, ctype, cutType, inFrac, imgMask };
}

/**
 * @param {object} P   parameters (see main.js DEFAULTS)
 * @param {Uint8ClampedArray} rgba  image resampled to nx × ny
 * @param {{s: number, bits: Uint8Array}|null} shape  optional vector outline, rasterised finely
 *        (see shapeField); the model is cut along it, the frame follows it
 */
export function processImage(P, rgba, nx, ny, progress = () => {}, shape = null) {
  const pitch0 = P.pixel;
  let bp = Math.max(0, Math.round(P.border / pitch0));
  if (shape && bp > 0 && bp < 3) bp = 3; // the shape and the frame's outer edge never share a cell
  const NX = nx + 2 * bp;
  const NY = ny + 2 * bp;
  const NN = NX * NY;
  const field = shape ? shapeField(shape, nx, ny, bp, NX, NY) : null;
  const mask = field ? field.imgMask : null;
  const N = nx * ny;
  const pitch = P.pixel;
  const lv = makeLevels(P.firstLayer, P.layer);

  // ---------- 1. adjust ----------
  const flt = filterImage(rgba, nx, ny, P);
  const lin = new Float32Array(N * 3);
  const adjusted = new Uint8ClampedArray(N * 4);
  for (let i = 0; i < N; i++) {
    const r = flt[i * 3], g = flt[i * 3 + 1], b = flt[i * 3 + 2];
    adjusted[i * 4] = r * 255 + 0.5;
    adjusted[i * 4 + 1] = g * 255 + 0.5;
    adjusted[i * 4 + 2] = b * 255 + 0.5;
    adjusted[i * 4 + 3] = mask && !mask[i] ? 0 : 255;
    lin[i * 3] = srgbToLinear(r);
    lin[i * 3 + 1] = srgbToLinear(g);
    lin[i * 3 + 2] = srgbToLinear(b);
  }
  progress(0.1, '색 분해 계산 중');

  // ---------- 2. solve ----------
  const alpha = [filamentAlpha(P.fil.c), filamentAlpha(P.fil.m), filamentAlpha(P.fil.y), filamentAlpha(P.fil.w)];
  const aW = alpha[3];
  const TP = thicknessPlan(P);
  const B = TP.budget;
  const W = Math.min(B, Math.max(0, TP.wMax - TP.wMin));
  const cMax = Math.min(B, Math.max(0, TP.cMax));
  // variable order: 0 = extra white, 1 = C, 2 = M, 3 = Y
  const A = [0, 1, 2].map((ch) => [aW[ch], alpha[0][ch], alpha[1][ch], alpha[2][ch]]);
  const colsq = [0, 1, 2, 3].map((f) => A[0][f] ** 2 + A[1][f] ** 2 + A[2][f] ** 2 || 1);
  const maxd = [W, cMax, cMax, cMax];
  const lam = 0.01; // tiny preference for less color when the result is the same
  const aWmin = Math.max(1e-4, Math.min(aW[0], aW[1], aW[2]));
  const tmin = Math.exp(-aWmin * W);

  const solW = new Float32Array(N);
  const solC = [new Float32Array(N), new Float32Array(N), new Float32Array(N)];
  const D = [0, 0, 0];
  const r = [0, 0, 0];
  const d = [0, 0, 0, 0];
  // spread[a][b]: the most extra density channel a can get over channel b from the color layers
  const spread = [0, 1, 2].map((a) => [0, 1, 2].map((b) => {
    let t = 0;
    for (let f = 1; f < 4; f++) t += Math.max(0, A[a][f] - A[b][f]) * maxd[f];
    return t;
  }));
  const lip = colsq[0] + colsq[1] + colsq[2] + colsq[3]; // ≥ largest eigenvalue of AᵀA
  const y = [0, 0, 0, 0], x = [0, 0, 0, 0], xp = [0, 0, 0, 0], rr = [0, 0, 0];
  // projection onto {0 ≤ x_f ≤ maxd_f, Σx ≤ B}
  const project = (src, dst) => {
    let s = 0;
    for (let f = 0; f < 4; f++) { dst[f] = src[f] < 0 ? 0 : src[f] > maxd[f] ? maxd[f] : src[f]; s += dst[f]; }
    if (s <= B) return;
    let lo = 0, hi = Math.max(src[0], src[1], src[2], src[3]);
    for (let it = 0; it < 30; it++) {
      const tau = (lo + hi) / 2;
      let t = 0;
      for (let f = 0; f < 4; f++) { const v = src[f] - tau; t += v < 0 ? 0 : v > maxd[f] ? maxd[f] : v; }
      if (t > B) lo = tau; else hi = tau;
    }
    for (let f = 0; f < 4; f++) { const v = src[f] - hi; dst[f] = v < 0 ? 0 : v > maxd[f] ? maxd[f] : v; }
  };
  for (let i = 0; i < N; i++) {
    for (let ch = 0; ch < 3; ch++) D[ch] = -Math.log(tmin + (1 - tmin) * lin[i * 3 + ch]);
    // gamut map in density space: a channel can only be darker than the lightest channel by
    // what the color layers can filter. Asking for more would just pile on white and darken
    // the whole pixel (saturated colors turning muddy).
    const lo = D[0] <= D[1] ? (D[0] <= D[2] ? 0 : 2) : D[1] <= D[2] ? 1 : 2;
    for (let ch = 0; ch < 3; ch++) if (ch !== lo) D[ch] = Math.min(D[ch], D[lo] + spread[ch][lo]);
    // gray component first: white carries what all channels share
    let w0 = Infinity;
    for (let ch = 0; ch < 3; ch++) w0 = Math.min(w0, D[ch] / Math.max(1e-6, aW[ch]));
    d[0] = Math.min(W, Math.max(0, w0));
    d[1] = d[2] = d[3] = 0;
    for (let ch = 0; ch < 3; ch++) r[ch] = A[ch][0] * d[0] - D[ch];
    let sum = d[0];
    for (let it = 0; it < 12; it++) {
      let moved = 0;
      for (let f = 0; f < 4; f++) {
        const g = A[0][f] * r[0] + A[1][f] * r[1] + A[2][f] * r[2] + (f > 0 ? lam * 0.5 : 0);
        const hiF = Math.min(maxd[f], B - (sum - d[f]));
        let nd = d[f] - g / colsq[f];
        nd = nd < 0 ? 0 : nd > hiF ? hiF : nd;
        const delta = nd - d[f];
        if (delta !== 0) {
          r[0] += A[0][f] * delta;
          r[1] += A[1][f] * delta;
          r[2] += A[2][f] * delta;
          d[f] = nd;
          sum += delta;
          moved += Math.abs(delta);
        }
      }
      if (moved < 1e-5) break;
    }
    if (sum > B - 1e-4) {
      // the thickness budget is binding: coordinate steps cannot trade white for color,
      // so finish with accelerated projected gradient (FISTA) on the full constraint set
      for (let f = 0; f < 4; f++) { x[f] = y[f] = d[f]; }
      let tk = 1;
      for (let it = 0; it < 60; it++) {
        for (let ch = 0; ch < 3; ch++) rr[ch] = A[ch][0] * y[0] + A[ch][1] * y[1] + A[ch][2] * y[2] + A[ch][3] * y[3] - D[ch];
        for (let f = 0; f < 4; f++) xp[f] = y[f] - (A[0][f] * rr[0] + A[1][f] * rr[1] + A[2][f] * rr[2] + (f > 0 ? lam * 0.5 : 0)) / lip;
        project(xp, xp);
        const tn = (1 + Math.sqrt(1 + 4 * tk * tk)) / 2;
        const mom = (tk - 1) / tn;
        for (let f = 0; f < 4; f++) { y[f] = xp[f] + mom * (xp[f] - x[f]); x[f] = xp[f]; }
        tk = tn;
      }
      for (let f = 0; f < 4; f++) d[f] = x[f];
    }
    solW[i] = d[0];
    solC[0][i] = d[1];
    solC[1][i] = d[2];
    solC[2][i] = d[3];
  }
  progress(0.35, '노즐 해상도에 맞추는 중');

  // ---------- 3. nozzle smoothing ----------
  const rad = Math.round((P.smooth * P.nozzle) / (2 * pitch));
  if (rad >= 1) for (let k = 0; k < 3; k++) boxBlur(solC[k], nx, ny, rad, 1);

  // ---------- 4. stack + quantize ----------
  const order = (ORDERS.includes(P.order) ? P.order : 'CMY').split('').map((ch) => LETTER_TO_BODY[ch]);
  // every body is a list of interval layers per pixel; colors use one, white uses two
  // (flat base on the light side + relief on the viewing side)
  const mk = () => ({ bot: new Uint16Array(NN), top: new Uint16Array(NN) });
  const L = [[mk()], [mk()], [mk()], [mk(), mk()]];
  // content of the outer piece of cells the shape cuts (only the frame, white)
  const Wout = field && bp > 0 ? mk() : null;

  // light-side white base: constant, snapped to the layer grid
  const kb = Math.max(0, Math.round(lv.u(Math.max(0, TP.wBase || 0))));
  const kT = Math.max(kb + 1, Math.round(lv.u(TP.total)));
  const zb = lv.z(kb);

  // continuous cumulative interfaces (from the bed) in "level units"
  const U = [new Float32Array(N), new Float32Array(N), new Float32Array(N)];
  for (let i = 0; i < N; i++) {
    let z = zb;
    for (let s = 0; s < 3; s++) {
      z += solC[order[s]][i];
      U[s][i] = lv.u(z);
    }
  }
  const K = [new Int32Array(N), new Int32Array(N), new Int32Array(N)];
  for (let s = 0; s < 3; s++) {
    const u = U[s];
    const k = K[s];
    if (P.dither) {
      const err = new Float32Array(N);
      for (let y = 0; y < ny; y++) {
        const ltr = (y & 1) === 0;
        for (let xi = 0; xi < nx; xi++) {
          const x = ltr ? xi : nx - 1 - xi;
          const i = y * nx + x;
          const want = u[i] + err[i];
          const q = Math.max(kb, Math.round(want));
          k[i] = q;
          const e = want - q;
          const dx = ltr ? 1 : -1;
          if (x + dx >= 0 && x + dx < nx) err[i + dx] += (e * 7) / 16;
          if (y + 1 < ny) {
            if (x - dx >= 0 && x - dx < nx) err[i + nx - dx] += (e * 3) / 16;
            err[i + nx] += (e * 5) / 16;
            if (x + dx >= 0 && x + dx < nx) err[i + nx + dx] += (e * 1) / 16;
          }
        }
      }
    } else {
      for (let i = 0; i < N; i++) k[i] = Math.max(kb, Math.round(u[i]));
    }
  }

  let maxTop = 0;
  const minWhite = TP.wMin - 1e-6;
  const W0 = L[3][0], W1 = L[3][1];
  for (let y = 0; y < ny; y++) {
    for (let x = 0; x < nx; x++) {
      const i = y * nx + x;
      if (mask && !mask[i]) continue; // outside the shape: no material at all
      const k1 = K[0][i];
      const k2 = Math.max(k1, K[1][i]);
      const k3 = Math.max(k2, K[2][i]);
      let k4 = Math.round(lv.u(lv.z(k3) + TP.wMin + solW[i]));
      while (lv.z(k4) - lv.z(k3) < minWhite) k4++;
      if (k4 > kT && lv.z(kT) - lv.z(k3) >= minWhite) k4 = kT; // stay within the maximum
      if (k4 <= k3) k4 = k3 + 1; // the viewing side is always covered by white
      const g = (y + bp) * NX + (x + bp);
      L[order[0]][0].bot[g] = kb;
      L[order[0]][0].top[g] = k1;
      L[order[1]][0].bot[g] = k1;
      L[order[1]][0].top[g] = k2;
      L[order[2]][0].bot[g] = k2;
      L[order[2]][0].top[g] = k3;
      if (k3 === kb) {
        // no color here: base and relief are one solid column
        W0.bot[g] = 0; W0.top[g] = k4;
      } else {
        W0.bot[g] = 0; W0.top[g] = kb;
        W1.bot[g] = k3; W1.top[g] = k4;
      }
      if (k4 > maxTop) maxTop = k4;
    }
  }
  // A white column whose top lands exactly on a neighbour's relief bottom would touch it
  // along a single edge (non-manifold). Raise such tops by one layer until none is left.
  for (let pass = 0; pass < 8; pass++) {
    let changed = 0;
    for (let y = 0; y < ny; y++) {
      for (let x = 0; x < nx; x++) {
        if (mask && !mask[y * nx + x]) continue;
        const g = (y + bp) * NX + (x + bp);
        const upper = W1.top[g] > W1.bot[g] ? W1 : W0;
        const t = upper.top[g];
        for (let d = 0; d < 4; d++) {
          const xx = x + (d === 0 ? 1 : d === 1 ? -1 : 0), yy = y + (d === 2 ? 1 : d === 3 ? -1 : 0);
          if (xx < 0 || yy < 0 || xx >= nx || yy >= ny) continue;
          const h = (yy + bp) * NX + (xx + bp);
          if (W1.top[h] > W1.bot[h] && W1.bot[h] === t && t + 1 <= Math.max(kT, maxTop)) {
            upper.top[g] = t + 1;
            if (t + 1 > maxTop) maxTop = t + 1;
            changed++;
            break;
          }
        }
      }
    }
    if (!changed) break;
  }
  const frameK = kT; // the frame is exactly the maximum thickness
  if (field) {
    // the frame follows the vector outline: cells of the frame band, and the outer part of
    // cells the shape cuts
    for (let g = 0; g < NN; g++) {
      const t = field.ctype[g];
      if (t === 2 || t === 4) { W0.bot[g] = 0; W0.top[g] = frameK; }
      else if (t === 3 && Wout) { Wout.bot[g] = 0; Wout.top[g] = frameK; }
    }
  } else if (bp > 0) {
    for (let y = 0; y < NY; y++) {
      for (let x = 0; x < NX; x++) {
        if (x >= bp && x < bp + nx && y >= bp && y < bp + ny) continue;
        const g = y * NX + x;
        W0.bot[g] = 0;
        W0.top[g] = frameK;
      }
    }
  }
  const Kmax = Math.max(maxTop, bp > 0 ? frameK : 0);
  const zLv = new Float32Array(Kmax + 1);
  for (let k = 0; k <= Kmax; k++) zLv[k] = lv.z(k);
  progress(0.5, '백라이트 시뮬레이션');

  // ---------- 5. simulate transmission ----------
  // normalized so that the thinnest possible stack (base + minimum relief, no color) is 1
  const base = aW.map((a) => Math.exp(a * (zb + TP.wMin)));
  const T = [new Float32Array(NN), new Float32Array(NN), new Float32Array(NN)];
  const vol = [0, 0, 0, 0];
  const layerCount = [0, 0, 0, 0];
  for (let g = 0; g < NN; g++) {
    let o0 = 0, o1 = 0, o2 = 0;
    const wIn = field ? field.inFrac[g] : 1;
    if (Wout && Wout.top[g] > Wout.bot[g]) vol[3] += (zLv[Wout.top[g]] - zLv[Wout.bot[g]]) * (1 - wIn);
    for (let b = 0; b < 4; b++) {
      for (const iv of L[b]) {
        const t = zLv[iv.top[g]] - zLv[iv.bot[g]];
        if (t <= 0) continue;
        vol[b] += t * wIn;
        o0 += alpha[b][0] * t;
        o1 += alpha[b][1] * t;
        o2 += alpha[b][2] * t;
        if (iv.top[g] > layerCount[b]) layerCount[b] = iv.top[g];
      }
    }
    const solid = W0.top[g] > W0.bot[g] || W1.top[g] > W1.bot[g];
    T[0][g] = solid ? Math.exp(-o0) * base[0] : 0;
    T[1][g] = solid ? Math.exp(-o1) * base[1] : 0;
    T[2][g] = solid ? Math.exp(-o2) * base[2] : 0;
  }
  const sigma = P.diffuse / pitch;
  for (let ch = 0; ch < 3; ch++) gaussBlur(T[ch], NX, NY, sigma);
  const trans = new Uint8ClampedArray(NN * 4);
  for (let g = 0; g < NN; g++) {
    trans[g * 4] = linearToSrgb(T[0][g]) * 255 + 0.5;
    trans[g * 4 + 1] = linearToSrgb(T[1][g]) * 255 + 0.5;
    trans[g * 4 + 2] = linearToSrgb(T[2][g]) * 255 + 0.5;
    trans[g * 4 + 3] = W0.top[g] > W0.bot[g] || W1.top[g] > W1.bot[g] ? 255 : 0;
  }
  // original (adjusted) at the same grid incl. border, for side-by-side comparison
  const orig = new Uint8ClampedArray(NN * 4);
  for (let g = 0; g < NN; g++) {
    orig[g * 4] = orig[g * 4 + 1] = orig[g * 4 + 2] = 24;
    orig[g * 4 + 3] = trans[g * 4 + 3];
  }
  for (let y = 0; y < ny; y++) {
    orig.set(adjusted.subarray(y * nx * 4, (y + 1) * nx * 4), ((y + bp) * NX + bp) * 4);
  }
  if (field) {
    // frame cells that fall inside the image area but outside the shape
    for (let g = 0; g < NN; g++) {
      if (trans[g * 4 + 3] && !orig[g * 4 + 3]) {
        orig[g * 4] = orig[g * 4 + 1] = orig[g * 4 + 2] = 24;
        orig[g * 4 + 3] = 255;
      }
    }
  }

  const area = pitch * pitch;
  return {
    nx, ny, NX, NY, bp, pitch,
    zLv,
    bodies: L, // bodies[b] = [{ bot, top }, ...] interval layers per pixel
    // cells cut by the outline: which field splits them, and the outer piece's content
    cut: field ? { type: field.cutType, phiIn: field.phiIn, phiOut: field.phiOut } : null,
    bodiesOut: [[], [], [], Wout ? [Wout] : []],
    trans,
    orig,
    stats: {
      // with an outline the solid stops half a cell inside the grid on every side
      widthMM: (field ? NX - 1 : NX) * pitch,
      heightMM: (field ? NY - 1 : NY) * pitch,
      thicknessMM: zLv[Kmax],
      layers: Kmax,
      volumeMM3: vol.map((v) => v * area),
      topLayer: layerCount,
      colorRadiusPx: rad,
    },
  };
}
