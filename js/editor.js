// Border settings: rotate / flip, crop box, outline shape (polygons with rounded corners,
// heart, arch, an uploaded SVG, or the image's own transparency), border width and
// thickness. The outline stays a vector: renderEdited() returns a painter that draws it at
// any resolution, and the pipeline cuts the model along it.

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

function fillMask(ctx, s, x, y, w, h, alphaFrom) {
  ctx.fillStyle = '#000';
  if (s.shape === 'svg' && s.svg) ctx.drawImage(s.svg.img, x, y, w, h);
  else if (s.shape === 'alpha' && alphaFrom) ctx.drawImage(alphaFrom, x, y, w, h);
  else ctx.fill(shapePath(s.shape, x, y, w, h, s.round));
}

/** Whether the outline is anything but the plain crop rectangle. */
export const isShaped = (s) => s.shape !== 'rect' || s.round > 0;

/**
 * Full-resolution edited (rotated, flipped, cropped) image, and a painter that fills the
 * outline into any rectangle (null for a plain rectangle).
 */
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
  const st = { ...s };
  const paint = isShaped(s) ? (ctx, x, y, w, h) => fillMask(ctx, st, x, y, w, h, canvas) : null;
  return { canvas, paint };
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

// ------------------------------------------------------------------ dialog UI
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

function shapeIcon(id) {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d');
  const s = SHAPE[id];
  g.fillStyle = '#f4f1e8';
  const ar = s.ar || 1;
  const w = ar >= 1 ? 44 : 44 * ar, hh = ar >= 1 ? 44 / ar : 44;
  g.fill(shapePath(id, 32 - w / 2, 32 - hh / 2, w, hh, 0));
  return c;
}

/** Number field with a slider; `get`/`set` read and write the value. */
function numField(id, label, unit, min, max, step, hint, get, set) {
  const d = (String(step).split('.')[1] || '').length;
  const range = h('input', { type: 'range', min, max, step, 'aria-label': label });
  const num = h('input', { type: 'number', id, min, max, step, inputmode: 'decimal' });
  const put = (v, user) => {
    if (!Number.isFinite(v)) v = get();
    v = Math.max(min, Math.min(max * 4, v));
    range.value = v;
    num.value = v.toFixed(d);
    if (user) set(v);
  };
  range.addEventListener('input', () => put(+range.value, true));
  num.addEventListener('change', () => put(parseFloat(num.value), true));
  const el = h('div', { class: 'field' },
    h('div', { class: 'field__row' }, h('label', { class: 'field__label', for: id }, label), h('span', { class: 'num' }, num, unit ? h('em', {}, unit) : null)),
    range,
    hint ? h('span', { class: 'field__hint' }, hint) : null);
  return { el, sync: () => put(get(), false) };
}

export class Editor {
  constructor() {
    this.dlg = null;
    this.resolve = null;
  }

  build() {
    this.canvas = h('canvas', { class: 'editor__canvas', tabindex: '0', 'aria-label': '자르기 영역. 드래그로 이동·크기 조절, 화살표 키로 이동' });
    this.stage = h('div', { class: 'editor__stage' }, this.canvas);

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

    this.roundF = numField('ed-round', '둥근 모서리', '%', 0, 100, 1,
      '100%면 꼭짓점이 최대로 둥글어집니다. 사각형을 1:1로 두고 100%로 하면 원이 됩니다.',
      () => Math.round((this.s.round || 0) * 100), (v) => { this.s.round = Math.min(100, v) / 100; this.draw(); });
    this.borderF = numField('ed-border', '테두리 폭', 'mm', 0, 20, 0.5,
      '모양을 따라 이 폭만큼 둘러집니다. 0이면 테두리 없이 모양 그대로 출력합니다.',
      () => this.o.border, (v) => { this.o.border = v; this.draw(); });
    this.totalF = numField('ed-total', '테두리 두께 (= 최대 두께)', 'mm', 1, 10, 0.1,
      '테두리가 이 두께가 되고, 어떤 픽셀도 이보다 두꺼워지지 않습니다.',
      () => this.o.total, (v) => { this.o.total = v; });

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
      h('button', { type: 'button', class: 'btn btn--small', onclick: () => this.resetCrop() }, icon('i-reset'), '초기화'));
    this.panel = h('div', { class: 'editor__panel' },
      h('h4', {}, '모양'), shapeGrid, this.svgInput, this.svgNote, this.roundF.el,
      h('h4', {}, '테두리'), this.borderF.el, this.totalF.el,
      h('h4', {}, '자르기 비율'), aspects,
      h('h4', {}, '회전 · 반전'), tools,
      h('p', { class: 'field__hint' }, '외곽선은 벡터 그대로 잘립니다. 모양 밖은 출력되지 않고, 테두리가 모양을 따라 둘러집니다.'));

    this.info = h('span', { class: 'editor__info' });
    this.dlg = h('dialog', { class: 'editor', 'aria-label': '테두리 설정' },
      h('div', { class: 'editor__head' },
        icon('i-frame'), h('strong', {}, '테두리 설정'),
        h('button', { type: 'button', class: 'btn btn--ghost btn--small editor__x', 'aria-label': '닫기', onclick: () => this.close(false) }, '✕')),
      h('div', { class: 'editor__body' }, this.stage, h('div', { class: 'editor__side' }, this.panel)),
      h('div', { class: 'editor__foot' }, this.info,
        h('button', { type: 'button', class: 'btn btn--small', onclick: () => this.close(false) }, '취소'),
        h('button', { type: 'button', class: 'btn btn--primary btn--small', onclick: () => this.close(true) }, '적용')));
    document.body.append(this.dlg);
    this.dlg.addEventListener('cancel', (e) => { e.preventDefault(); this.close(false); });
    new ResizeObserver(() => this.resize()).observe(this.stage);
    this.setupPointer();
  }

  /**
   * @param {object} opts  { border, total, width } (mm; width includes the border)
   * @returns {Promise<{state, border, total} | null>}
   */
  open(source, state, opts) {
    if (!this.dlg) this.build();
    this.src = source;
    this.s = { ...state, crop: { ...state.crop } };
    this.o = { border: opts.border, total: opts.total, width: opts.width };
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
    if (r) r(ok ? { state: this.s, border: this.o.border, total: this.o.total } : null);
  }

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
    const d = g.getImageData(0, 0, c.width, c.height).data;
    let alpha = false;
    for (let i = 3; i < d.length; i += 4 * 7) if (d[i] < 250) { alpha = true; break; }
    this.hasAlpha = alpha;
  }

  syncControls() {
    for (const s of SHAPES) this.shapeBtns[s.id].setAttribute('aria-pressed', String(s.id === this.s.shape));
    this.shapeBtns.alpha.disabled = !this.hasAlpha && this.s.shape !== 'alpha';
    this.shapeBtns.alpha.title = this.hasAlpha ? '이미지의 투명한 부분을 잘라냅니다' : '투명 배경이 있는 이미지(PNG 등)에서 쓸 수 있습니다';
    this.svgNote.textContent = this.s.shape === 'svg' && this.s.svg ? `${this.s.svg.name} · 채워진(불투명한) 영역이 모양이 됩니다.` : '';
    this.roundF.el.hidden = !roundable(this.s.shape);
    this.roundF.sync();
    this.borderF.sync();
    this.totalF.sync();
    for (const a of ASPECTS) this.aspectBtns[a.id].setAttribute('aria-pressed', String(a.id === this.s.aspect));
    this.aspectBtns.shape.disabled = !this.shapeRatio();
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

  /** css px of the border around the crop box, keeping room for it on the stage */
  borderCss(vs) {
    const inner = Math.max(1, this.o.width - 2 * this.o.border);
    return (this.o.border / inner) * this.s.crop.w * this.RW * vs;
  }

  view() {
    const pad = 22;
    const cw = this.s.crop.w * this.RW;
    const frac = this.o.border / Math.max(1, this.o.width - 2 * this.o.border); // border per crop width
    const bImg = frac * cw; // border in image px
    const vs = Math.min((this.cssW - 2 * pad) / (this.RW + 2 * bImg), (this.cssH - 2 * pad) / (this.RH + 2 * bImg));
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

  /** fill the outline grown by b (css px) into ctx at the crop box */
  fillGrown(ctx, cr, b, alphaSrc) {
    const s = this.s;
    if (b <= 0) { fillMask(ctx, s, cr.x, cr.y, cr.w, cr.h, alphaSrc); return; }
    if (s.shape === 'rect' && !(s.round > 0)) {
      ctx.fillRect(cr.x - b, cr.y - b, cr.w + 2 * b, cr.h + 2 * b);
      return;
    }
    if (SHAPE[s.shape] && (SHAPE[s.shape].poly || SHAPE[s.shape].d)) {
      const p = shapePath(s.shape, cr.x, cr.y, cr.w, cr.h, s.round);
      ctx.fill(p);
      ctx.lineWidth = 2 * b;
      ctx.lineJoin = 'round';
      ctx.strokeStyle = ctx.fillStyle;
      ctx.stroke(p);
      return;
    }
    // svg / alpha: union of shifted copies approximates the offset
    for (const r of [b, b * 0.5]) {
      for (let a = 0; a < 32; a++) {
        const dx = Math.cos((a / 32) * Math.PI * 2) * r, dy = Math.sin((a / 32) * Math.PI * 2) * r;
        fillMask(ctx, s, cr.x + dx, cr.y + dy, cr.w, cr.h, alphaSrc);
      }
    }
    fillMask(ctx, s, cr.x, cr.y, cr.w, cr.h, alphaSrc);
  }

  paint() {
    const g = this.canvas.getContext('2d');
    const { dpr } = this;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, this.cssW, this.cssH);
    const { vs, vx, vy, vw, vh } = this.view();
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
    g.drawImage(this.base, vx, vy, vw, vh);

    const cr = this.cropCss();
    const b = this.borderCss(vs);
    let alphaSrc = null;
    if (this.s.shape === 'alpha') {
      alphaSrc = document.createElement('canvas');
      const c = this.s.crop;
      const bw = this.base.width, bh = this.base.height;
      alphaSrc.width = Math.max(1, Math.round(c.w * bw));
      alphaSrc.height = Math.max(1, Math.round(c.h * bh));
      alphaSrc.getContext('2d').drawImage(this.base, -c.x * bw, -c.y * bh);
    }
    const layer = (fn) => {
      const o = document.createElement('canvas');
      o.width = this.canvas.width;
      o.height = this.canvas.height;
      const og = o.getContext('2d');
      og.setTransform(dpr, 0, 0, dpr, 0, 0);
      fn(og);
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.drawImage(o, 0, 0);
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    // dim everything outside the outline + border
    layer((og) => {
      og.fillStyle = 'rgba(10, 11, 14, 0.78)';
      og.fillRect(0, 0, this.cssW, this.cssH);
      og.globalCompositeOperation = 'destination-out';
      og.fillStyle = '#000';
      this.fillGrown(og, cr, b, alphaSrc);
    });
    // the border band, drawn as white filament
    if (b > 0) {
      layer((og) => {
        og.fillStyle = '#e9e4d8';
        this.fillGrown(og, cr, b, alphaSrc);
        og.globalCompositeOperation = 'destination-out';
        fillMask(og, this.s, cr.x, cr.y, cr.w, cr.h, alphaSrc);
      });
    }

    // crop box, thirds, outline, handles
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
    if (this.s.shape !== 'svg' && this.s.shape !== 'alpha' && isShaped(this.s)) {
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
    const shapeName = this.s.shape === 'svg' && this.s.svg ? this.s.svg.name : SHAPE[this.s.shape].name;
    const inner = Math.max(1, this.o.width - 2 * this.o.border);
    const hmm = inner * (this.s.crop.h * this.RH) / (this.s.crop.w * this.RW);
    this.info.textContent = `${shapeName}${roundable(this.s.shape) && this.s.round > 0 ? ` · 모서리 ${Math.round(this.s.round * 100)}%` : ''}` +
      ` · 모양 ${inner.toFixed(1)} × ${hmm.toFixed(1)} mm · 테두리 ${this.o.border} mm`;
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
      const [px, py] = local(e);
      const t = hit(px, py);
      const c = this.s.crop;
      const R = { x0: c.x * this.RW, y0: c.y * this.RH, x1: (c.x + c.w) * this.RW, y1: (c.y + c.h) * this.RH };
      const [ix, iy] = toImg(px, py);
      if (t) drag = { ...t, R, ix, iy };
      else {
        const cx = Math.max(0, Math.min(this.RW, ix)), cy = Math.max(0, Math.min(this.RH, iy));
        drag = { dx: 1, dy: 1, fresh: true, R: { x0: cx, y0: cy, x1: cx, y1: cy }, ix, iy };
      }
      cv.setPointerCapture(e.pointerId);
      e.preventDefault();
    });
    cv.addEventListener('pointermove', (e) => {
      const [px, py] = local(e);
      if (!drag) {
        cv.style.cursor = cursorFor(hit(px, py));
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
        dx = ix >= R.x0 ? 1 : -1;
        dy = iy >= R.y0 ? 1 : -1;
      }
      const px = Math.max(0, Math.min(RW, ix)), py = Math.max(0, Math.min(RH, iy));
      if (dx && dy) {
        const ax = d.fresh ? R.x0 : dx > 0 ? x0 : x1;
        const ay = d.fresh ? R.y0 : dy > 0 ? y0 : y1;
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
