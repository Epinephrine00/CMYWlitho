// Photo filters shared by the editor preview (main thread) and the pipeline (worker), so
// what the editor shows is exactly what gets printed.
//
// Order: contrast/brightness → warmth → hue → saturation → clamp → gamma → sharpen.
// Everything up to saturation is one affine map per pixel, sharpen is an unsharp mask.

export const FILTER_DEFAULTS = {
  brightness: 0,
  contrast: 1,
  saturation: 1.25,
  gamma: 1,
  hue: 0,
  warmth: 0,
  sharpen: 0,
};

export const FILTER_PRESETS = [
  { id: 'base', name: '기본', v: {} },
  { id: 'vivid', name: '선명하게', v: { contrast: 1.15, saturation: 1.6, sharpen: 0.6 } },
  { id: 'pop', name: '팝', v: { contrast: 1.25, saturation: 1.9, brightness: 0.03 } },
  { id: 'warm', name: '따뜻하게', v: { warmth: 0.45, saturation: 1.35 } },
  { id: 'cool', name: '시원하게', v: { warmth: -0.45, saturation: 1.3 } },
  { id: 'vintage', name: '빈티지', v: { contrast: 0.88, saturation: 0.8, warmth: 0.35, gamma: 1.12, brightness: 0.04 } },
  { id: 'mono', name: '흑백', v: { saturation: 0, contrast: 1.1 } },
];

const LR = 0.2126, LG = 0.7152, LB = 0.0722;

/** 3×3 color matrix (row-major) for warmth · hue · saturation. */
function colorMatrix(F) {
  const w = F.warmth || 0;
  const Wm = [1 + 0.16 * w, 0, 0, 0, 1 + 0.03 * w, 0, 0, 0, 1 - 0.16 * w];
  const a = ((F.hue || 0) * Math.PI) / 180;
  const c = Math.cos(a), s = Math.sin(a);
  // luminance-preserving hue rotation (same as CSS hue-rotate)
  const H = [
    0.213 + c * 0.787 - s * 0.213, 0.715 - c * 0.715 - s * 0.715, 0.072 - c * 0.072 + s * 0.928,
    0.213 - c * 0.213 + s * 0.143, 0.715 + c * 0.285 + s * 0.14, 0.072 - c * 0.072 - s * 0.283,
    0.213 - c * 0.213 - s * 0.787, 0.715 - c * 0.715 + s * 0.715, 0.072 + c * 0.928 + s * 0.072,
  ];
  const k = F.saturation ?? 1;
  const S = [
    LR + (1 - LR) * k, LG - LG * k, LB - LB * k,
    LR - LR * k, LG + (1 - LG) * k, LB - LB * k,
    LR - LR * k, LG - LG * k, LB + (1 - LB) * k,
  ];
  const mul = (A, B) => {
    const o = new Array(9);
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) o[i * 3 + j] = A[i * 3] * B[j] + A[i * 3 + 1] * B[3 + j] + A[i * 3 + 2] * B[6 + j];
    return o;
  };
  return mul(S, mul(H, Wm));
}

/**
 * Apply the filters to an RGBA image. Transparent pixels are composited onto white
 * (= no material in a lithophane's eye: full light).
 * @returns {Float32Array} sRGB values in [0, 1], 3 per pixel
 */
export function filterImage(rgba, w, h, F) {
  const N = w * h;
  const out = new Float32Array(N * 3);
  const M = colorMatrix(F);
  const con = F.contrast ?? 1, bri = F.brightness || 0;
  const gInv = 1 / Math.max(0.05, F.gamma ?? 1);
  const lut = new Float32Array(1025);
  for (let i = 0; i <= 1024; i++) lut[i] = Math.pow(i / 1024, gInv);
  const G = (v) => (v <= 0 ? 0 : v >= 1 ? 1 : lut[Math.round(v * 1024)]);
  for (let i = 0; i < N; i++) {
    const a = rgba[i * 4 + 3] / 255;
    let r = (rgba[i * 4] / 255) * a + (1 - a);
    let g = (rgba[i * 4 + 1] / 255) * a + (1 - a);
    let b = (rgba[i * 4 + 2] / 255) * a + (1 - a);
    r = (r - 0.5) * con + 0.5 + bri;
    g = (g - 0.5) * con + 0.5 + bri;
    b = (b - 0.5) * con + 0.5 + bri;
    out[i * 3] = G(M[0] * r + M[1] * g + M[2] * b);
    out[i * 3 + 1] = G(M[3] * r + M[4] * g + M[5] * b);
    out[i * 3 + 2] = G(M[6] * r + M[7] * g + M[8] * b);
  }
  const amt = F.sharpen || 0;
  if (amt > 0 && w > 2 && h > 2) {
    // unsharp mask with a 3×3 box
    const src = out.slice();
    for (let y = 0; y < h; y++) {
      const y0 = y > 0 ? y - 1 : 0, y1 = y < h - 1 ? y + 1 : h - 1;
      for (let x = 0; x < w; x++) {
        const x0 = x > 0 ? x - 1 : 0, x1 = x < w - 1 ? x + 1 : w - 1;
        for (let ch = 0; ch < 3; ch++) {
          let s = 0;
          for (let yy = y0; yy <= y1; yy++) for (let xx = x0; xx <= x1; xx++) s += src[(yy * w + xx) * 3 + ch];
          const n = (y1 - y0 + 1) * (x1 - x0 + 1);
          const v = src[(y * w + x) * 3 + ch];
          const o = v + amt * (v - s / n);
          out[(y * w + x) * 3 + ch] = o < 0 ? 0 : o > 1 ? 1 : o;
        }
      }
    }
  }
  return out;
}

/** Float sRGB (3 per pixel) → RGBA bytes; `alpha` optionally keeps the source alpha. */
export function toRGBA(f, alpha = null) {
  const N = f.length / 3;
  const o = new Uint8ClampedArray(N * 4);
  for (let i = 0; i < N; i++) {
    o[i * 4] = f[i * 3] * 255 + 0.5;
    o[i * 4 + 1] = f[i * 3 + 1] * 255 + 0.5;
    o[i * 4 + 2] = f[i * 3 + 2] * 255 + 0.5;
    o[i * 4 + 3] = alpha ? alpha[i * 4 + 3] : 255;
  }
  return o;
}
