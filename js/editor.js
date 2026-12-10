// Photo editor: rotate / flip, crop to a rectangle or a shape (polygons with rounded
// corners, heart, arch, an uploaded SVG, or the image's own transparency), and filters.
// The editor works on a small preview; renderEdited() produces the full-size result.

import { filterImage, toRGBA, FILTER_DEFAULTS, FILTER_PRESETS } from './core/filters.js';

// ------------------------------------------------------------------ shapes
const star = (() => {
  const pts = [];
  const sx = Math.sin((72 * Math.PI) / 180), cy = Math.cos((36 * Math.PI) / 180);
  for (let i = 0; i < 10; i++) {
    const a = ((-90 + i * 36) * Math.PI) / 180;
    const r = i % 2 ? 0.382 : 1;
    pts.push([(Math.cos(a) * r + sx) / (2 * sx), (Math.sin(a) * r + 1) / (1 + cy)]);
  }
  return pts;
})();

export const SHAPES = [
  { id: 'rect', name: '사각형', poly: [[0, 0], [1, 0], [1, 1], [0, 1]], ar: null },
  { id: 'triangle', name: '삼각형', poly: [[0.5, 0], [1, 1], [0, 1]], ar: 2 / Math.sqrt(3) },
  { id: 'hexagon', name: '육각형', poly: [[0.25, 0], [0.75, 0], [1, 0.5], [0.75, 1], [0.25, 1], [0, 0.5]], ar: 2 / Math.sqrt(3) },
  { id: 'star', name: '별', poly: star, ar: (2 * Math.sin((72 * Math.PI) / 180)) / (1 + Math.cos((36 * Math.PI) / 180)) },
  { id: 'heart', name: '하트', d: 'M50 100C22 78 0 58 0 30C0 12 13 0 28 0C38 0 46 6 50 16C54 6 62 0 72 0C87 0 100 12 100 30C100 58 78 78 50 100Z', ar: 1 },
  { id: 'arch', name: '아치', d: 'M0 100V50A50 50 0 0 1 100 50V100Z', ar: 3 / 4 },
  { id: 'svg', name: 'SVG 파일' },
  { id: 'alpha', name: '투명 배경' },
];
const SHAPE = Object.fromEntries(SHAPES.map((s) => [s.id, s]));

/** Shape outline in pixel space; `round` (0–1) rounds polygon corners, 1 = as round as fits. */
export function shapePath(id, x, y, w, h, round = 0) {
  const s = SHAPE[id];
  const p = new Path2D();
  if (s && s.poly) {
    const pts = s.poly.map(([u, v]) => [x + u * w, y + v * h]);
    const n = pts.length;
    if (round <= 0) {
      pts.forEach(([px, py], i) => (i ? p.lineTo(px, py) : p.moveTo(px, py)));
    } else {
      const a = pts[n - 1], b = pts[0];
      p.moveTo((a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
      for (let i = 0; i < n; i++) {
        const c = pts[i], pr = pts[(i + n - 1) % n], nx = pts[(i + 1) % n];
        const ux = pr[0] - c[0], uy = pr[1] - c[1], vx = nx[0] - c[0], vy = nx[1] - c[1];
        const l1 = Math.hypot(ux, uy), l2 = Math.hypot(vx, vy);
        const th = Math.acos(Math.max(-1, Math.min(1, (ux * vx + uy * vy) / (l1 * l2 || 1))));
        // the tangent points may use at most half of each adjacent edge
        const rmax = (Math.min(l1, l2) / 2) * Math.tan(th / 2);
        p.arcTo(c[0], c[1], nx[0], nx[1], Math.max(0, rmax * round));
      }
    }
    p.closePath();
  } else if (s && s.d) {
    p.addPath(new Path2D(s.d), new DOMMatrix().translate(x, y).scale(w / 100, h / 100));
  } else {
    p.rect(x, y, w, h);
  }
  return p;
}

const roundable = (id) => !!(SHAPE[id] && SHAPE[id].poly);

// ------------------------------------------------------------------ state
export function defaultEditState() {
  return { rot: 0, flipX: false, flipY: false, crop: { x: 0, y: 0, w: 1, h: 1 }, aspect: 'free', shape: 'rect', round: 0, svg: null };
}

export function isIdentity(s) {
  return !s.rot && !s.flipX && !s.flipY && s.shape === 'rect' && !(s.round > 0) &&
    s.crop.x <= 1e-6 && s.crop.y <= 1e-6 && s.crop.w >= 1 - 1e-6 && s.crop.h >= 1 - 1e-6;
}

const rotDims = (src, rot) => (rot % 2 ? [src.height, src.width] : [src.width, src.height]);

/** Draw `src` rotated (quarter turns) and flipped (in screen space) into a RW × RH frame. */
function drawTransformed(ctx, src, s) {
  const [RW, RH] = rotDims(src, s.rot);
  ctx.translate(RW / 2, RH / 2);
  ctx.scale(s.flipX ? -1 : 1, s.flipY ? -1 : 1);
  ctx.rotate((s.rot * Math.PI) / 2);
  ctx.drawImage(src, -src.width / 2, -src.height / 2);
}

function fillMask(ctx, s, w, h, alphaFrom) {
  ctx.fillStyle = '#000';
  if (s.shape === 'svg' && s.svg) ctx.drawImage(s.svg.img, 0, 0, w, h);
  else if (s.shape === 'alpha' && alphaFrom) ctx.drawImage(alphaFrom, 0, 0, w, h);
  else ctx.fill(shapePath(s.shape, 0, 0, w, h, s.round));
}

/** Full-resolution edited image and its shape mask (null for a plain rectangle). */
export function renderEdited(src, s, maxSide = 2400) {
  const [RW, RH] = rotDims(src, s.rot);
  const cx = s.crop.x * RW, cy = s.crop.y * RH, cw = s.crop.w * RW, ch = s.crop.h * RH;
  const k = Math.min(1, maxSide / Math.max(cw, ch));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(cw * k));
  canvas.height = Math.max(1, Math.round(ch * k));
  const g = canvas.getContext('2d');
  g.imageSmoothingQuality = 'high';
  g.setTransform(k, 0, 0, k, -cx * k, -cy * k);
  drawTransformed(g, src, s);
  let mask = null;
  if (s.shape !== 'rect' || s.round > 0) {
    mask = document.createElement('canvas');
    mask.width = canvas.width;
    mask.height = canvas.height;
    fillMask(mask.getContext('2d'), s, mask.width, mask.height, canvas);
  }
  return { canvas, mask };
}

/** Read an SVG file into an image usable as a mask (stretched to the crop box). */
export async function loadSvgMask(file) {
  const text = await file.text();
  const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
  const root = doc.documentElement;
  if (!root || root.nodeName.toLowerCase() !== 'svg' || doc.querySelector('parsererror')) throw new Error('SVG를 해석하지 못했습니다');
  let vb = (root.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number);
  if (vb.length !== 4 || vb.some((v) => !Number.isFinite(v)) || vb[2] <= 0 || vb[3] <= 0) {
    const w = parseFloat(root.getAttribute('width')), h = parseFloat(root.getAttribute('height'));
    if (!(w > 0 && h > 0)) throw new Error('viewBox 또는 width/height가 없는 SVG입니다');
    vb = [0, 0, w, h];
    root.setAttribute('viewBox', vb.join(' '));
  }
  root.setAttribute('width', String(vb[2]));
  root.setAttribute('height', String(vb[3]));
  root.setAttribute('preserveAspectRatio', 'none');
  const blob = new Blob([new XMLSerializer().serializeToString(root)], { type: 'image/svg+xml' });
  const url = URL.createObjectURL(blob);
  const img = new Image();
  img.decoding = 'async';
  img.src = url;
  try {
    await img.decode();
  } catch {
    URL.revokeObjectURL(url);
    throw new Error('SVG를 그리지 못했습니다');
  }
  return { img, ar: vb[2] / vb[3], name: file.name };
}

// ------------------------------------------------------------------ editor UI
const FILTER_FIELDS = [
  { key: 'brightness', label: '밝기', min: -0.5, max: 0.5, step: 0.01 },
  { key: 'contrast', label: '대비', min: 0.4, max: 2, step: 0.01 },
  { key: 'saturation', label: '채도', min: 0, max: 2.5, step: 0.01 },
  { key: 'gamma', label: '감마', min: 0.4, max: 2.5, step: 0.01 },
  { key: 'hue', label: '색조', min: -180, max: 180, step: 1, unit: '°' },
  { key: 'warmth', label: '색온도', min: -1, max: 1, step: 0.01 },
  { key: 'sharpen', label: '선명도', min: 0, max: 2, step: 0.05 },
];

const ASPECTS = [
  { id: 'free', name: '자유' },
  { id: 'shape', name: '도형' },
  { id: 'orig', name: '원본' },
  { id: '1:1', v: 1 },
  { id: '4:3', v: 4 / 3 },
  { id: '3:4', v: 3 / 4 },
  { id: '3:2', v: 3 / 2 },
  { id: '2:3', v: 2 / 3 },
  { id: '16:9', v: 16 / 9 },
];

const PREVIEW_MAX = 1000;
const HANDLE = 16; // hit radius, css px

const h = (tag, attrs = {}, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null && v !== false) el.setAttribute(k, v === true ? '' : v);
  }
  kids.flat().forEach((c) => c != null && el.append(c.nodeType ? c : document.createTextNode(c)));
  return el;
};
const icon = (id) => {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('class', 'ico');
  const u = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  u.setAttribute('href', '#' + id);
  s.append(u);
  return s;
};
const decimals = (step) => (String(step).split('.')[1] || '').length;

function shapeIcon(id) {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d');
  const s = SHAPE[id];
  g.fillStyle = '#f4f1e8';
  if (s.poly || s.d) {
    const ar = s.ar || 1;
    const w = ar >= 1 ? 44 : 44 * ar, hh = ar >= 1 ? 44 / ar : 44;
    g.fill(shapePath(id, 32 - w / 2, 32 - hh / 2, w, hh, 0));
  }
  return c;
}

export class Editor {
  constructor() {
    this.dlg = null;
    this.resolve = null;
  }

  build() {
    const tabs = h('div', { class: 'seg', role: 'tablist', 'aria-label': '편집 메뉴' },
      h('button', { type: 'button', role: 'tab', 'aria-selected': 'true', 'data-tab': 'crop' }, icon('i-crop'), '자르기 · 모양'),
      h('button', { type: 'button', role: 'tab', 'aria-selected': 'false', 'data-tab': 'filter' }, icon('i-sliders'), '필터'));
    this.canvas = h('canvas', { class: 'editor__canvas', tabindex: '0', 'aria-label': '자르기 영역. 드래그로 이동·크기 조절, 화살표 키로 이동' });
    this.stage = h('div', { class: 'editor__stage' }, this.canvas);

    // crop panel
    this.shapeBtns = {};
    const shapeGrid = h('div', { class: 'shape-grid' }, SHAPES.map((s) => {
      let face;
      if (s.id === 'svg') face = icon('i-upload');
      else if (s.id === 'alpha') face = h('span', { class: 'shape-grid__checker' });
      else face = shapeIcon(s.id);
      const b = h('button', { type: 'button', class: 'shape-btn', 'aria-pressed': 'false', onclick: () => this.pickShape(s.id) }, face, h('span', {}, s.name));
      this.shapeBtns[s.id] = b;
      return b;
    }));
    this.svgInput = h('input', { type: 'file', accept: '.svg,image/svg+xml', hidden: true });
    this.svgInput.addEventListener('change', () => this.onSvg(this.svgInput.files[0]));
    this.svgNote = h('span', { class: 'field__hint' });

    this.roundRange = h('input', { type: 'range', min: 0, max: 100, step: 1, 'aria-label': '둥근 모서리' });
    this.roundNum = h('input', { type: 'number', min: 0, max: 100, step: 1, id: 'ed-round', inputmode: 'numeric' });
    const setRound = (v) => {
      v = Math.max(0, Math.min(100, Number.isFinite(v) ? v : 0));
      this.s.round = v / 100;
      this.roundRange.value = this.roundNum.value = String(Math.round(v));
      this.draw();
    };
    this.roundRange.addEventListener('input', () => setRound(+this.roundRange.value));
    this.roundNum.addEventListener('change', () => setRound(parseFloat(this.roundNum.value)));
    this.roundField = h('div', { class: 'field' },
      h('div', { class: 'field__row' }, h('label', { class: 'field__label', for: 'ed-round' }, '둥근 모서리'),
        h('span', { class: 'num' }, this.roundNum, h('em', {}, '%'))),
      this.roundRange,
      h('span', { class: 'field__hint' }, '100%면 꼭짓점이 최대로 둥글어집니다. 사각형을 1:1로 두고 100%로 하면 원이 됩니다.'));

    this.aspectBtns = {};
    const aspects = h('div', { class: 'chips chips--wrap' }, ASPECTS.map((a) => {
      const b = h('button', { type: 'button', class: 'chip chip--plain', 'aria-pressed': 'false', onclick: () => this.setAspect(a.id) }, a.name || a.id);
      this.aspectBtns[a.id] = b;
      return b;
    }));
    const tools = h('div', { class: 'editor__tools' },
      h('button', { type: 'button', class: 'btn btn--small', 'aria-label': '왼쪽으로 회전', title: '왼쪽으로 회전', onclick: () => this.rotate(-1) }, icon('i-rot-l')),
      h('button', { type: 'button', class: 'btn btn--small', 'aria-label': '오른쪽으로 회전', title: '오른쪽으로 회전', onclick: () => this.rotate(1) }, icon('i-rot-r')),
      h('button', { type: 'button', class: 'btn btn--small', 'aria-label': '좌우 반전', title: '좌우 반전', onclick: () => this.flip('x') }, icon('i-flip-h')),
      h('button', { type: 'button', class: 'btn btn--small', 'aria-label': '상하 반전', title: '상하 반전', onclick: () => this.flip('y') }, icon('i-flip-v')),
      h('button', { type: 'button', class: 'btn btn--small', onclick: () => this.resetCrop() }, icon('i-reset'), '자르기 초기화'));
    this.cropPanel = h('div', { class: 'editor__panel', 'data-panel': 'crop' },
      h('h4', {}, '모양'), shapeGrid, this.svgInput, this.svgNote, this.roundField,
      h('h4', {}, '비율'), aspects,
      h('h4', {}, '회전 · 반전'), tools,
      h('p', { class: 'field__hint' }, '모양 밖은 출력되지 않고, 테두리는 모양을 따라 둘러집니다.'));

    // filter panel
    this.presetBtns = [];
    const presets = h('div', { class: 'preset-grid' }, FILTER_PRESETS.map((p) => {
      const c = h('canvas', { width: 96, height: 72 });
      const b = h('button', { type: 'button', class: 'preset-btn', 'aria-pressed': 'false', onclick: () => this.applyPreset(p) }, c, h('span', {}, p.name));
      this.presetBtns.push({ p, b, c });
      return b;
    }));
    this.fctl = {};
    const sliders = FILTER_FIELDS.map((f) => {
      const d = decimals(f.step);
      const id = 'ed-' + f.key;
      const range = h('input', { type: 'range', min: f.min, max: f.max, step: f.step, 'aria-label': f.label });
      const num = h('input', { type: 'number', id, min: f.min, max: f.max, step: f.step, inputmode: 'decimal' });
      const set = (v) => {
        if (!Number.isFinite(v)) v = this.f[f.key];
        v = Math.max(f.min, Math.min(f.max, v));
        this.f[f.key] = v;
        range.value = v;
        num.value = v.toFixed(d);
        this.markPreset();
        this.refilter();
      };
      range.addEventListener('input', () => set(+range.value));
      num.addEventListener('change', () => set(parseFloat(num.value)));
      range.addEventListener('dblclick', () => set(FILTER_DEFAULTS[f.key]));
      this.fctl[f.key] = { range, num, d };
      return h('div', { class: 'field' },
        h('div', { class: 'field__row' }, h('label', { class: 'field__label', for: id }, f.label), h('span', { class: 'num' }, num, f.unit ? h('em', {}, f.unit) : null)),
        range);
    });
    this.filterPanel = h('div', { class: 'editor__panel', 'data-panel': 'filter', hidden: true },
      h('h4', {}, '프리셋'), presets,
      h('h4', {}, '조절'), ...sliders,
      h('p', { class: 'field__hint' }, '슬라이더를 더블클릭하면 기본값으로 돌아갑니다.'),
      h('button', { type: 'button', class: 'btn btn--small', onclick: () => this.applyPreset(FILTER_PRESETS[0]) }, icon('i-reset'), '필터 초기화'));

    this.info = h('span', { class: 'editor__info' });
    this.dlg = h('dialog', { class: 'editor', 'aria-label': '사진 편집' },
      h('div', { class: 'editor__head' },
        h('strong', {}, '사진 편집'), tabs,
        h('button', { type: 'button', class: 'btn btn--ghost btn--small editor__x', 'aria-label': '닫기', onclick: () => this.close(false) }, '✕')),
      h('div', { class: 'editor__body' }, this.stage, h('div', { class: 'editor__side' }, this.cropPanel, this.filterPanel)),
      h('div', { class: 'editor__foot' }, this.info,
        h('button', { type: 'button', class: 'btn btn--small', onclick: () => this.close(false) }, '취소'),
        h('button', { type: 'button', class: 'btn btn--primary btn--small', onclick: () => this.close(true) }, '적용')));
    document.body.append(this.dlg);

    tabs.addEventListener('click', (e) => {
      const b = e.target.closest('[data-tab]');
      if (!b) return;
      tabs.querySelectorAll('[data-tab]').forEach((x) => x.setAttribute('aria-selected', String(x === b)));
      this.cropPanel.hidden = b.dataset.tab !== 'crop';
      this.filterPanel.hidden = b.dataset.tab !== 'filter';
      this.draw();
    });
    this.dlg.addEventListener('cancel', (e) => { e.preventDefault(); this.close(false); });
    new ResizeObserver(() => this.resize()).observe(this.stage);
    this.setupPointer();
  }

  /** @returns {Promise<{state, filters} | null>} */
  open(source, state, filters) {
    if (!this.dlg) this.build();
    this.src = source;
    this.s = { ...state, crop: { ...state.crop } };
    this.f = { ...FILTER_DEFAULTS, ...filters };
    this.rebuildBase();
    this.syncControls();
    this.dlg.showModal();
    this.resize();
    return new Promise((res) => (this.resolve = res));
  }

  close(ok) {
    if (!this.dlg.open) return;
    this.dlg.close();
    const r = this.resolve;
    this.resolve = null;
    if (r) r(ok ? { state: this.s, filters: { ...this.f } } : null);
  }

  // ---------------------------------------------------------------- preview images
  rebuildBase() {
    const [RW, RH] = rotDims(this.src, this.s.rot);
    this.RW = RW;
    this.RH = RH;
    const k = Math.min(1, PREVIEW_MAX / Math.max(RW, RH));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(RW * k));
    c.height = Math.max(1, Math.round(RH * k));
    const g = c.getContext('2d', { willReadFrequently: true });
    g.imageSmoothingQuality = 'high';
    g.scale(k, k);
    drawTransformed(g, this.src, this.s);
    this.base = c;
    this.baseData = g.getImageData(0, 0, c.width, c.height);
    let alpha = false;
    const d = this.baseData.data;
    for (let i = 3; i < d.length; i += 4 * 7) if (d[i] < 250) { alpha = true; break; }
    this.hasAlpha = alpha;
    this.filt = document.createElement('canvas');
    this.filt.width = c.width;
    this.filt.height = c.height;
    // small copy for preset thumbnails
    const t = document.createElement('canvas');
    const tk = Math.min(1, 160 / Math.max(c.width, c.height));
    t.width = Math.max(1, Math.round(c.width * tk));
    t.height = Math.max(1, Math.round(c.height * tk));
    t.getContext('2d').drawImage(c, 0, 0, t.width, t.height);
    this.tiny = t.getContext('2d').getImageData(0, 0, t.width, t.height);
    this.refilter(true);
    this.drawPresets();
  }

  refilter(now = false) {
    if (this.fRaf) cancelAnimationFrame(this.fRaf);
    const run = () => {
      this.fRaf = 0;
      const { width: w, height: hh } = this.baseData;
      const out = toRGBA(filterImage(this.baseData.data, w, hh, this.f), this.baseData.data);
      this.filt.getContext('2d').putImageData(new ImageData(out, w, hh), 0, 0);
      this.draw();
    };
    if (now) run();
    else this.fRaf = requestAnimationFrame(run);
  }

  drawPresets() {
    const { width: w, height: hh, data } = this.tiny;
    for (const { p, c } of this.presetBtns) {
      const out = toRGBA(filterImage(data, w, hh, { ...FILTER_DEFAULTS, ...p.v }), data);
      const tmp = document.createElement('canvas');
      tmp.width = w;
      tmp.height = hh;
      tmp.getContext('2d').putImageData(new ImageData(out, w, hh), 0, 0);
      const g = c.getContext('2d');
      g.clearRect(0, 0, c.width, c.height);
      const k = Math.max(c.width / w, c.height / hh);
      g.drawImage(tmp, (c.width - w * k) / 2, (c.height - hh * k) / 2, w * k, hh * k);
    }
  }

  // ---------------------------------------------------------------- controls
  syncControls() {
    for (const s of SHAPES) this.shapeBtns[s.id].setAttribute('aria-pressed', String(s.id === this.s.shape));
    this.shapeBtns.alpha.disabled = !this.hasAlpha && this.s.shape !== 'alpha';
    this.shapeBtns.alpha.title = this.hasAlpha ? '이미지의 투명한 부분을 잘라냅니다' : '투명 배경이 있는 이미지(PNG 등)에서 쓸 수 있습니다';
    this.svgNote.textContent = this.s.shape === 'svg' && this.s.svg ? `${this.s.svg.name} · 채워진(불투명한) 영역이 모양이 됩니다.` : '';
    this.roundField.hidden = !roundable(this.s.shape);
    this.roundRange.value = this.roundNum.value = String(Math.round((this.s.round || 0) * 100));
    for (const a of ASPECTS) this.aspectBtns[a.id].setAttribute('aria-pressed', String(a.id === this.s.aspect));
    this.aspectBtns.shape.disabled = !this.shapeRatio();
    for (const f of FILTER_FIELDS) {
      const c = this.fctl[f.key];
      c.range.value = this.f[f.key];
      c.num.value = Number(this.f[f.key]).toFixed(c.d);
    }
    this.markPreset();
  }

  markPreset() {
    for (const { p, b } of this.presetBtns) {
      const v = { ...FILTER_DEFAULTS, ...p.v };
      const on = FILTER_FIELDS.every((f) => Math.abs(v[f.key] - this.f[f.key]) < 1e-6);
      b.setAttribute('aria-pressed', String(on));
    }
  }

  applyPreset(p) {
    this.f = { ...FILTER_DEFAULTS, ...p.v };
    this.syncControls();
    this.refilter();
  }

  shapeRatio() {
    if (this.s.shape === 'svg') return this.s.svg ? this.s.svg.ar : null;
    return (SHAPE[this.s.shape] && SHAPE[this.s.shape].ar) || null;
  }

  ratio() {
    const a = this.s.aspect;
    if (a === 'free') return null;
    if (a === 'shape') return this.shapeRatio();
    if (a === 'orig') return this.RW / this.RH;
    const o = ASPECTS.find((x) => x.id === a);
    return o && o.v ? o.v : null;
  }

  pickShape(id) {
    if (id === 'svg') {
      this.svgInput.value = '';
      this.svgInput.click();
      return;
    }
    this.s.shape = id;
    if (SHAPE[id].ar) this.s.aspect = 'shape';
    else if (this.s.aspect === 'shape') this.s.aspect = 'free';
    this.fitAspect();
    this.syncControls();
    this.draw();
  }

  async onSvg(file) {
    if (!file) return;
    try {
      this.s.svg = await loadSvgMask(file);
      this.s.shape = 'svg';
      this.s.aspect = 'shape';
      this.fitAspect();
    } catch (e) {
      this.svgNote.textContent = '⚠ ' + e.message;
      return;
    }
    this.syncControls();
    this.draw();
  }

  setAspect(id) {
    this.s.aspect = id;
    this.fitAspect();
    this.syncControls();
    this.draw();
  }

  /** Make the crop box follow the aspect ratio: same area and center, kept inside the image. */
  fitAspect() {
    const r = this.ratio();
    if (!r) return;
    const { RW, RH } = this;
    const c = this.s.crop;
    const cx = (c.x + c.w / 2) * RW, cy = (c.y + c.h / 2) * RH;
    let w = Math.sqrt(c.w * RW * c.h * RH * r), hh = w / r;
    const k = Math.min(1, RW / w, RH / hh);
    w *= k; hh *= k;
    const x = Math.max(0, Math.min(RW - w, cx - w / 2)), y = Math.max(0, Math.min(RH - hh, cy - hh / 2));
    this.s.crop = { x: x / RW, y: y / RH, w: w / RW, h: hh / RH };
  }

  rotate(dir) {
    this.s.rot = (this.s.rot + dir + 4) % 4;
    this.s.crop = { x: 0, y: 0, w: 1, h: 1 };
    this.rebuildBase();
    this.fitAspect();
    this.syncControls();
    this.draw();
  }

  flip(axis) {
    const c = this.s.crop;
    if (axis === 'x') { this.s.flipX = !this.s.flipX; c.x = 1 - c.x - c.w; }
    else { this.s.flipY = !this.s.flipY; c.y = 1 - c.y - c.h; }
    this.rebuildBase();
    this.draw();
  }

  resetCrop() {
    const svg = this.s.svg;
    this.s = { ...defaultEditState(), svg };
    this.rebuildBase();
    this.syncControls();
    this.draw();
  }

  // ---------------------------------------------------------------- drawing
  resize() {
    if (!this.dlg || !this.dlg.open) return;
    const r = this.stage.getBoundingClientRect();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.cssW = Math.max(1, r.width);
    this.cssH = Math.max(1, r.height);
    this.canvas.width = Math.round(this.cssW * dpr);
    this.canvas.height = Math.round(this.cssH * dpr);
    this.canvas.style.width = this.cssW + 'px';
    this.canvas.style.height = this.cssH + 'px';
    this.dpr = dpr;
    this.draw();
  }

  view() {
    const pad = 22;
    const vs = Math.min((this.cssW - 2 * pad) / this.RW, (this.cssH - 2 * pad) / this.RH);
    const vw = this.RW * vs, vh = this.RH * vs;
    return { vs, vx: (this.cssW - vw) / 2, vy: (this.cssH - vh) / 2, vw, vh };
  }

  cropCss() {
    const { vs, vx, vy } = this.view();
    const c = this.s.crop;
    return { x: vx + c.x * this.RW * vs, y: vy + c.y * this.RH * vs, w: c.w * this.RW * vs, h: c.h * this.RH * vs };
  }

  draw() {
    if (!this.dlg || !this.dlg.open || !this.cssW) return;
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      this.paint();
    });
  }

  paint() {
    const g = this.canvas.getContext('2d');
    const { dpr } = this;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, this.cssW, this.cssH);
    const { vx, vy, vw, vh } = this.view();
    // checkerboard under the image (transparency)
    g.save();
    g.beginPath();
    g.rect(vx, vy, vw, vh);
    g.clip();
    g.fillStyle = '#2a2c33';
    g.fillRect(vx, vy, vw, vh);
    g.fillStyle = '#3a3d45';
    for (let y = 0; y < vh; y += 12) for (let x = ((y / 12) % 2) * 12; x < vw; x += 24) g.fillRect(vx + x, vy + y, 12, 12);
    g.restore();
    g.imageSmoothingQuality = 'high';
    g.drawImage(this.filt, vx, vy, vw, vh);

    const cr = this.cropCss();
    const cropMode = !this.cropPanel.hidden;
    // dim everything outside the shape
    const o = this.dim || (this.dim = document.createElement('canvas'));
    o.width = this.canvas.width;
    o.height = this.canvas.height;
    const og = o.getContext('2d');
    og.setTransform(dpr, 0, 0, dpr, 0, 0);
    og.fillStyle = cropMode ? 'rgba(10, 11, 14, 0.72)' : 'rgba(10, 11, 14, 0.88)';
    og.fillRect(0, 0, this.cssW, this.cssH);
    og.globalCompositeOperation = 'destination-out';
    og.translate(cr.x, cr.y);
    let alphaSrc = null;
    if (this.s.shape === 'alpha') {
      alphaSrc = document.createElement('canvas');
      const c = this.s.crop;
      const bw = this.base.width, bh = this.base.height;
      alphaSrc.width = Math.max(1, Math.round(c.w * bw));
      alphaSrc.height = Math.max(1, Math.round(c.h * bh));
      alphaSrc.getContext('2d').drawImage(this.base, -c.x * bw, -c.y * bh);
    }
    fillMask(og, this.s, cr.w, cr.h, alphaSrc);
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.drawImage(o, 0, 0);
    g.setTransform(dpr, 0, 0, dpr, 0, 0);

    if (cropMode) {
      // crop box, thirds, shape outline, handles
      g.strokeStyle = 'rgba(244, 241, 232, 0.35)';
      g.lineWidth = 1;
      g.beginPath();
      for (let i = 1; i < 3; i++) {
        g.moveTo(cr.x + (cr.w * i) / 3, cr.y);
        g.lineTo(cr.x + (cr.w * i) / 3, cr.y + cr.h);
        g.moveTo(cr.x, cr.y + (cr.h * i) / 3);
        g.lineTo(cr.x + cr.w, cr.y + (cr.h * i) / 3);
      }
      g.stroke();
      g.setLineDash([5, 4]);
      g.strokeStyle = 'rgba(244, 241, 232, 0.8)';
      g.strokeRect(cr.x + 0.5, cr.y + 0.5, cr.w - 1, cr.h - 1);
      g.setLineDash([]);
      if (this.s.shape !== 'svg' && this.s.shape !== 'alpha' && (this.s.shape !== 'rect' || this.s.round > 0)) {
        g.strokeStyle = '#fff3dc';
        g.lineWidth = 1.5;
        g.stroke(shapePath(this.s.shape, cr.x, cr.y, cr.w, cr.h, this.s.round));
      }
      g.fillStyle = '#fff3dc';
      for (const [hx, hy] of this.handlePoints(cr)) {
        g.beginPath();
        g.arc(hx, hy, 5.5, 0, Math.PI * 2);
        g.fill();
      }
    }
    const c = this.s.crop;
    const pw = Math.round(c.w * this.RW), ph = Math.round(c.h * this.RH);
    const shapeName = this.s.shape === 'svg' && this.s.svg ? this.s.svg.name : SHAPE[this.s.shape].name;
    this.info.textContent = `${pw} × ${ph} px · ${shapeName}${roundable(this.s.shape) && this.s.round > 0 ? ` · 모서리 ${Math.round(this.s.round * 100)}%` : ''}`;
  }

  handlePoints(cr) {
    const xs = [cr.x, cr.x + cr.w / 2, cr.x + cr.w], ys = [cr.y, cr.y + cr.h / 2, cr.y + cr.h];
    const pts = [];
    for (let j = 0; j < 3; j++) for (let i = 0; i < 3; i++) if (i !== 1 || j !== 1) pts.push([xs[i], ys[j], i - 1, j - 1]);
    return pts;
  }

  // ---------------------------------------------------------------- interaction
  setupPointer() {
    const cv = this.canvas;
    let drag = null;
    const local = (e) => {
      const r = cv.getBoundingClientRect();
      return [e.clientX - r.left, e.clientY - r.top];
    };
    const toImg = (px, py) => {
      const { vs, vx, vy } = this.view();
      return [(px - vx) / vs, (py - vy) / vs];
    };
    const hit = (px, py) => {
      const cr = this.cropCss();
      let best = null, bd = HANDLE;
      for (const [hx, hy, dx, dy] of this.handlePoints(cr)) {
        const d = Math.hypot(px - hx, py - hy);
        if (d < bd) { bd = d; best = { dx, dy }; }
      }
      if (best) return best;
      if (px > cr.x && px < cr.x + cr.w && py > cr.y && py < cr.y + cr.h) return { move: true };
      return null;
    };
    const cursorFor = (t) => {
      if (!t) return 'crosshair';
      if (t.move) return 'move';
      if (t.dx && t.dy) return t.dx === t.dy ? 'nwse-resize' : 'nesw-resize';
      return t.dx ? 'ew-resize' : 'ns-resize';
    };
    cv.addEventListener('pointerdown', (e) => {
      if (this.cropPanel.hidden) return;
      const [px, py] = local(e);
      const t = hit(px, py);
      const c = this.s.crop;
      const R = { x0: c.x * this.RW, y0: c.y * this.RH, x1: (c.x + c.w) * this.RW, y1: (c.y + c.h) * this.RH };
      const [ix, iy] = toImg(px, py);
      if (t) drag = { ...t, R, ix, iy };
      else {
        // start a new box from here
        const cx = Math.max(0, Math.min(this.RW, ix)), cy = Math.max(0, Math.min(this.RH, iy));
        drag = { dx: 1, dy: 1, fresh: true, R: { x0: cx, y0: cy, x1: cx, y1: cy }, ix, iy };
      }
      cv.setPointerCapture(e.pointerId);
      e.preventDefault();
    });
    cv.addEventListener('pointermove', (e) => {
      const [px, py] = local(e);
      if (!drag) {
        if (!this.cropPanel.hidden) cv.style.cursor = cursorFor(hit(px, py));
        return;
      }
      const [ix, iy] = toImg(px, py);
      this.dragTo(drag, ix, iy);
      this.draw();
    });
    const end = (e) => {
      if (!drag) return;
      drag = null;
      try { cv.releasePointerCapture(e.pointerId); } catch {}
    };
    cv.addEventListener('pointerup', end);
    cv.addEventListener('pointercancel', end);
    cv.addEventListener('keydown', (e) => {
      const step = e.shiftKey ? 0.1 : 0.01;
      const m = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
      if (!m) return;
      e.preventDefault();
      const c = this.s.crop;
      c.x = Math.max(0, Math.min(1 - c.w, c.x + m[0]));
      c.y = Math.max(0, Math.min(1 - c.h, c.y + m[1]));
      this.draw();
    });
  }

  dragTo(d, ix, iy) {
    const { RW, RH } = this;
    const R = d.R;
    const min = Math.max(4, 0.03 * Math.min(RW, RH));
    let x0 = R.x0, y0 = R.y0, x1 = R.x1, y1 = R.y1;
    if (d.move) {
      const w = x1 - x0, hh = y1 - y0;
      x0 = Math.max(0, Math.min(RW - w, x0 + ix - d.ix));
      y0 = Math.max(0, Math.min(RH - hh, y0 + iy - d.iy));
      x1 = x0 + w; y1 = y0 + hh;
    } else {
      const r = this.ratio();
      let dx = d.dx, dy = d.dy;
      if (d.fresh) {
        // a new box grows toward wherever the pointer goes
        dx = ix >= R.x0 ? 1 : -1;
        dy = iy >= R.y0 ? 1 : -1;
      }
      const px = Math.max(0, Math.min(RW, ix)), py = Math.max(0, Math.min(RH, iy));
      if (dx && dy) {
        const ax = dx > 0 ? (d.fresh ? R.x0 : x0) : (d.fresh ? R.x0 : x1);
        const ay = dy > 0 ? (d.fresh ? R.y0 : y0) : (d.fresh ? R.y0 : y1);
        let w = Math.max(min, (px - ax) * dx), hh = Math.max(min, (py - ay) * dy);
        const maxW = dx > 0 ? RW - ax : ax, maxH = dy > 0 ? RH - ay : ay;
        if (r) {
          if (w / hh > r) hh = w / r; else w = hh * r;
          if (w > maxW) { w = maxW; hh = w / r; }
          if (hh > maxH) { hh = maxH; w = hh * r; }
        } else {
          w = Math.min(w, maxW);
          hh = Math.min(hh, maxH);
        }
        x0 = dx > 0 ? ax : ax - w; x1 = x0 + w;
        y0 = dy > 0 ? ay : ay - hh; y1 = y0 + hh;
      } else if (dx) {
        const ax = dx > 0 ? x0 : x1;
        let w = Math.max(min, Math.min((px - ax) * dx, dx > 0 ? RW - ax : ax));
        if (r) {
          const cy = (y0 + y1) / 2;
          const maxH = 2 * Math.min(cy, RH - cy);
          let hh = w / r;
          if (hh > maxH) { hh = maxH; w = hh * r; }
          y0 = cy - hh / 2; y1 = cy + hh / 2;
        }
        x0 = dx > 0 ? ax : ax - w; x1 = x0 + w;
      } else {
        const ay = dy > 0 ? y0 : y1;
        let hh = Math.max(min, Math.min((py - ay) * dy, dy > 0 ? RH - ay : ay));
        if (r) {
          const cx = (x0 + x1) / 2;
          const maxW = 2 * Math.min(cx, RW - cx);
          let w = hh * r;
          if (w > maxW) { w = maxW; hh = w / r; }
          x0 = cx - w / 2; x1 = cx + w / 2;
        }
        y0 = dy > 0 ? ay : ay - hh; y1 = y0 + hh;
      }
    }
    x0 = Math.max(0, x0); y0 = Math.max(0, y0);
    x1 = Math.min(RW, x1); y1 = Math.min(RH, y1);
    this.s.crop = { x: x0 / RW, y: y0 / RH, w: (x1 - x0) / RW, h: (y1 - y0) / RH };
  }
}
