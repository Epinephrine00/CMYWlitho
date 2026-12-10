// Tone adjustment shared by the pipeline (worker): contrast/brightness → saturation →
// clamp → gamma. Transparent pixels are composited onto white (full light).

const LR = 0.2126, LG = 0.7152, LB = 0.0722;

/**
 * @returns {Float32Array} sRGB values in [0, 1], 3 per pixel
 */
export function filterImage(rgba, w, h, F) {
  const N = w * h;
  const out = new Float32Array(N * 3);
  const con = F.contrast ?? 1, bri = F.brightness || 0, sat = F.saturation ?? 1;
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
    const Y = LR * r + LG * g + LB * b;
    out[i * 3] = G(Y + (r - Y) * sat);
    out[i * 3 + 1] = G(Y + (g - Y) * sat);
    out[i * 3 + 2] = G(Y + (b - Y) * sat);
  }
  return out;
}
