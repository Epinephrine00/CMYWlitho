// Color helpers and the optical model of the filaments.
//
// Every filament is described by its sRGB color plus two numbers:
//   scatter  – attenuation (1/mm) applied equally to R, G and B (scattering / opacity)
//   absorb   – extra attenuation (1/mm) in the channels the filament does not pass
// The per-channel absorption coefficient is
//   alpha_ch = scatter + absorb * (1 - color_ch)^2
// and light through a stack of thicknesses d_f follows Beer–Lambert:
//   T_ch = exp(-sum_f alpha_f,ch * d_f)

export const BODY_KEYS = ['c', 'm', 'y', 'w'];
export const BODY_NAMES = ['Cyan', 'Magenta', 'Yellow', 'White'];

export function srgbToLinear(c) {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

export function linearToSrgb(c) {
  if (c <= 0) return 0;
  if (c >= 1) return 1;
  return c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
}

export function hexToRgb(hex) {
  let h = String(hex).trim().replace('#', '');
  if (h.length === 3) h = h.split('').map((x) => x + x).join('');
  const n = parseInt(h.slice(0, 6), 16) || 0;
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

export function rgbToHex(rgb) {
  return '#' + rgb.map((v) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, '0')).join('');
}

/** Absorption coefficients [R, G, B] in 1/mm for one filament. */
export function filamentAlpha(f) {
  const c = hexToRgb(f.color);
  return c.map((v) => Math.max(0, f.scatter) + Math.max(0, f.absorb) * (1 - v) * (1 - v));
}

/** Approximate blackbody color (sRGB, max channel = 1) for a color temperature in Kelvin. */
export function kelvinToRgb(kelvin) {
  const t = Math.min(40000, Math.max(1000, kelvin)) / 100;
  let r, g, b;
  if (t <= 66) {
    r = 255;
    g = 99.4708025861 * Math.log(t) - 161.1195681661;
    b = t <= 19 ? 0 : 138.5177312231 * Math.log(t - 10) - 305.0447927307;
  } else {
    r = 329.698727446 * Math.pow(t - 60, -0.1332047592);
    g = 288.1221695283 * Math.pow(t - 60, -0.0755148492);
    b = 255;
  }
  const rgb = [r, g, b].map((v) => Math.min(255, Math.max(0, v)) / 255);
  const m = Math.max(...rgb);
  return rgb.map((v) => v / m);
}
