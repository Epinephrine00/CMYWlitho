import { Viewer } from './viewer.js';
import { kelvinToRgb, BODY_NAMES } from './core/color.js';
import { ORDERS, thicknessPlan } from './core/pipeline.js';
import { Editor, defaultEditState, isIdentity, renderEdited } from './editor.js';

// ------------------------------------------------------------------ parameters
const FIL_DEFAULTS = {
  c: { color: '#00a3e0', scatter: 0.35, absorb: 5 },
  m: { color: '#e5007e', scatter: 0.35, absorb: 5 },
  y: { color: '#ffe500', scatter: 0.35, absorb: 5 },
  w: { color: '#f7f7f2', scatter: 2.0, absorb: 0 },
};

const SCHEMA = [
  {
    id: 'size', title: '모델 규격', tag: 'mm', open: true,
    fields: [
      { key: 'width', label: '가로 (테두리 포함)', unit: 'mm', min: 10, max: 400, step: 1, def: 100 },
      { key: 'height', label: '세로 (테두리 포함)', unit: 'mm', min: 10, max: 400, step: 1, def: 75 },
      { key: 'lockAspect', label: '이미지 비율 유지', type: 'toggle', def: true, hint: '끄면 가로×세로에 맞게 이미지를 잘라 채웁니다.' },
      { key: 'pixel', label: '픽셀 크기 (XY 해상도)', unit: 'mm', min: 0.1, max: 1.5, step: 0.01, def: 0.25 },
      // set in the border dialog, not in the sidebar
      { key: 'border', hidden: true, def: 3 },
    ],
  },
  {
    id: 'printer', title: '프린터', tag: 'nozzle · layer', open: true,
    fields: [
      { key: 'nozzle', label: '노즐 지름', unit: 'mm', min: 0.1, max: 1.2, step: 0.05, def: 0.4 },
      { key: 'layer', label: '레이어 높이', unit: 'mm', min: 0.04, max: 0.4, step: 0.01, def: 0.1 },
      { key: 'firstLayer', label: '첫 레이어 높이', unit: 'mm', min: 0.04, max: 0.6, step: 0.01, def: 0.2 },
      { key: 'smooth', label: '색층 스무딩', unit: '× 노즐', min: 0, max: 3, step: 0.1, def: 1, hint: '노즐 폭보다 작은 색 섬을 없앱니다.' },
      { key: 'dither', label: '레이어 디더링', type: 'toggle', def: false, hint: '오차 확산으로 레이어 계단 사이 계조를 표현.' },
    ],
  },
  {
    id: 'thick', title: '두께', tag: 'W · CMY', open: true,
    fields: [
      { key: 'total', label: '최대 두께 (= 테두리 두께)', unit: 'mm', min: 1, max: 10, step: 0.1, def: 4, hint: '테두리가 이 두께가 되고, 어떤 픽셀도 이보다 두꺼워지지 않습니다.' },
      { key: 'autoThick', label: '세부 두께 자동', type: 'toggle', def: true, hint: '켜면 아래 값을 최대 두께에 맞춰 알아서 나눕니다. 끄면 직접 지정합니다.' },
      { key: 'wBase', label: '빛 쪽 화이트 (평평한 바닥)', unit: 'mm', min: 0, max: 2, step: 0.05, def: 0.4, hint: '베드에 닿는 평평한 면. 빛을 고르게 퍼뜨립니다.' },
      { key: 'wMin', label: '보는 쪽 화이트 최소', unit: 'mm', min: 0.1, max: 3, step: 0.05, def: 0.4, hint: '색층을 덮는 최소 두께. 불을 끄면 흰색으로 보입니다.' },
      { key: 'wMax', label: '보는 쪽 화이트 최대', unit: 'mm', min: 0.5, max: 8, step: 0.05, def: 2.4 },
      { key: 'cMax', label: '색층 최대 두께 (각)', unit: 'mm', min: 0, max: 2, step: 0.05, def: 0.8 },
      { key: 'order', label: '색층 순서 (빛 쪽 → 보는 쪽)', type: 'select', options: ORDERS, def: 'CMY' },
    ],
  },
  {
    id: 'image', title: '이미지 보정', tag: 'tone',
    fields: [
      { key: 'brightness', label: '밝기', min: -0.5, max: 0.5, step: 0.01, def: 0 },
      { key: 'contrast', label: '대비', min: 0.4, max: 2, step: 0.01, def: 1 },
      { key: 'saturation', label: '채도', min: 0, max: 2.5, step: 0.01, def: 1.25 },
      { key: 'gamma', label: '감마', min: 0.4, max: 2.5, step: 0.01, def: 1 },
    ],
  },
  { id: 'fil', title: '필라멘트 보정', tag: 'optics', custom: 'filaments' },
  {
    id: 'sim', title: '시뮬레이션', tag: 'preview',
    fields: [{ key: 'diffuse', label: '화이트 확산 (블러)', unit: 'mm', min: 0, max: 1, step: 0.01, def: 0.15 }],
  },
];

const DEFAULTS = {};
SCHEMA.forEach((g) => (g.fields || []).forEach((f) => (DEFAULTS[f.key] = f.def)));
DEFAULTS.fil = structuredClone(FIL_DEFAULTS);
const FIELD = {};
SCHEMA.forEach((g) => (g.fields || []).forEach((f) => (FIELD[f.key] = f)));

const STORE_KEY = 'cmywlitho.params.v1';
let P = loadParams();

function loadParams() {
  try {
    const s = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
    if (s && typeof s === 'object') {
      const out = { ...structuredClone(DEFAULTS), ...s };
      out.fil = { ...structuredClone(FIL_DEFAULTS), ...(s.fil || {}) };
      for (const k of ['frameT', 'hue', 'warmth', 'sharpen']) delete out[k];
      return out;
    }
  } catch {}
  return structuredClone(DEFAULTS);
}
const saveParams = () => { try { localStorage.setItem(STORE_KEY, JSON.stringify(P)); } catch {} };

// ------------------------------------------------------------------ dom helpers
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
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
const fmt = (v, d = 2) => Number(v).toFixed(d);
const decimals = (step) => (String(step).split('.')[1] || '').length;

let toastTimer;
function toast(msg, error = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.toggle('is-error', error);
  t.classList.add('is-on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('is-on'), error ? 5000 : 2600);
}

// ------------------------------------------------------------------ params UI
const controls = {};

function buildParams() {
  const host = $('#param-groups');
  host.innerHTML = '';
  const mobile = matchMedia('(max-width: 820px)').matches;
  SCHEMA.filter((g) => !g.hidden).forEach((g, gi) => {
    const body = h('div', { class: 'group__body' });
    const det = h('details', { class: 'group', open: mobile ? gi === 0 : g.open },
      h('summary', {}, g.title, h('span', { class: 'group__tag' }, g.tag)), body);
    if (g.custom === 'filaments') buildFilaments(body);
    else g.fields.filter((f) => !f.hidden).forEach((f) => body.append(buildField(f)));
    host.append(det);
  });
  syncAspect();
  syncThick();
}

function buildField(f) {
  const id = 'p-' + f.key;
  if (f.type === 'toggle') {
    const input = h('input', { type: 'checkbox', id });
    input.checked = !!P[f.key];
    input.addEventListener('change', () => set(f.key, input.checked));
    controls[f.key] = { input };
    return h('div', { class: 'field' },
      h('label', { class: 'toggle', for: id }, h('span', { class: 'field__label' }, f.label), input, h('span', { class: 'toggle__ui' })),
      f.hint ? h('span', { class: 'field__hint' }, f.hint) : null);
  }
  if (f.type === 'select') {
    const sel = h('select', { class: 'select', id }, f.options.map((o) => h('option', { value: o }, o.split('').join(' → '))));
    sel.value = P[f.key];
    sel.addEventListener('change', () => set(f.key, sel.value));
    controls[f.key] = { input: sel };
    return h('div', { class: 'field' }, h('div', { class: 'field__row' }, h('label', { class: 'field__label', for: id }, f.label), sel));
  }
  const d = decimals(f.step);
  const range = h('input', { type: 'range', min: f.min, max: f.max, step: f.step, 'aria-label': f.label });
  const num = h('input', { type: 'number', id, min: f.min, max: f.max, step: f.step, inputmode: 'decimal' });
  range.value = num.value = fmt(P[f.key], d);
  range.addEventListener('input', () => { num.value = fmt(range.value, d); set(f.key, +range.value); });
  num.addEventListener('change', () => {
    let v = parseFloat(num.value);
    if (!Number.isFinite(v)) v = P[f.key];
    v = Math.min(f.max * 4, Math.max(f.min, v)); // allow typing beyond the slider range
    num.value = fmt(v, d);
    range.value = v;
    set(f.key, v);
  });
  controls[f.key] = { input: num, range, d };
  return h('div', { class: 'field' },
    h('div', { class: 'field__row' },
      h('label', { class: 'field__label', for: id }, f.label),
      h('span', { class: 'num' }, num, f.unit ? h('em', {}, f.unit) : null)),
    range,
    f.hint ? h('span', { class: 'field__hint' }, f.hint) : null);
}

function buildFilaments(body) {
  body.append(h('p', { class: 'field__hint' }, '빛 감쇠 α = 산란 + 흡수 × (1 − 색)². 산란은 모든 채널을, 흡수는 필라멘트가 막는 채널만 어둡게 합니다.'));
  ['c', 'm', 'y', 'w'].forEach((k, i) => {
    const f = P.fil[k];
    const color = h('input', { type: 'color', value: f.color, 'aria-label': `${BODY_NAMES[i]} 색` });
    const code = h('code', {}, f.color);
    color.addEventListener('input', () => { code.textContent = color.value; setFil(k, 'color', color.value); });
    const mk = (prop, label, max) => {
      const id = `fil-${k}-${prop}`;
      const input = h('input', { type: 'number', id, min: 0, max, step: 0.05, value: fmt(f[prop], 2) });
      input.addEventListener('change', () => {
        let v = parseFloat(input.value);
        if (!Number.isFinite(v) || v < 0) v = 0;
        input.value = fmt(v, 2);
        setFil(k, prop, v);
      });
      return h('div', { class: 'field' }, h('label', { class: 'field__label', for: id }, label), h('span', { class: 'num' }, input, h('em', {}, '/mm')));
    };
    body.append(h('div', { class: 'fil' },
      h('label', { class: 'fil__swatch', style: `background:${f.color}` }, color),
      h('div', { class: 'fil__name' }, BODY_NAMES[i], code),
      h('div', { class: 'fil__nums' }, mk('scatter', '산란 감쇠', 20), mk('absorb', '흡수 강도', 40))));
    color.addEventListener('input', () => (color.parentElement.style.background = color.value));
  });
}

const THICK_KEYS = ['wBase', 'wMin', 'wMax', 'cMax'];
function syncThick(changed) {
  const plan = thicknessPlan(P);
  if (changed === 'autoThick' && !P.autoThick) {
    // switching to manual starts from what auto was using
    const prev = thicknessPlan({ ...P, autoThick: true });
    THICK_KEYS.forEach((k) => (P[k] = prev[k]));
  }
  THICK_KEYS.forEach((k) => {
    const c = controls[k];
    if (!c) return;
    const v = P.autoThick ? plan[k] : P[k];
    c.input.disabled = c.range.disabled = !!P.autoThick;
    c.input.value = fmt(v, c.d);
    c.range.value = v;
  });
}

function set(key, value) {
  P[key] = value;
  if (key === 'width' || key === 'height' || key === 'lockAspect') syncAspect(key);
  if (key === 'total' || key === 'autoThick' || key === 'layer' || key === 'firstLayer') syncThick(key);
  saveParams();
  schedule();
}
function setFil(k, prop, v) {
  P.fil[k][prop] = v;
  saveParams();
  if (prop === 'color') viewer.setColors(filColors());
  schedule();
}
const filColors = () => ['c', 'm', 'y', 'w'].map((k) => P.fil[k].color);

function syncAspect(changed) {
  const hc = controls.height;
  if (!hc) return;
  hc.input.disabled = hc.range.disabled = !!P.lockAspect;
  if (P.lockAspect && img) {
    const b2 = 2 * P.border;
    const ar = img.height / img.width;
    if (changed === 'height') {
      P.width = Math.max(10, (P.height - b2) / ar + b2);
      controls.width.input.value = fmt(P.width, 0);
      controls.width.range.value = P.width;
    } else {
      P.height = (P.width - b2) * ar + b2;
      hc.input.value = fmt(P.height, 0);
      hc.range.value = P.height;
    }
  }
}

// ------------------------------------------------------------------ image source
let img = null; // edited image the pipeline uses: ImageBitmap | HTMLCanvasElement
let srcImg = null; // as loaded
let maskPaint = null; // fills the vector outline into a rect of img's frame, or null
let editState = defaultEditState();
let imgName = 'cmywlitho';

function sampleImage() {
  const W = 1200, H = 900;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const g = c.getContext('2d');
  // sunset sky
  const sky = g.createLinearGradient(0, 0, 0, H * 0.7);
  sky.addColorStop(0, '#0b1d5c');
  sky.addColorStop(0.35, '#5a2a8c');
  sky.addColorStop(0.62, '#e2457a');
  sky.addColorStop(0.85, '#ff9a3c');
  sky.addColorStop(1, '#ffd86b');
  g.fillStyle = sky;
  g.fillRect(0, 0, W, H);
  // sun
  const sun = g.createRadialGradient(W * 0.62, H * 0.56, 10, W * 0.62, H * 0.56, 170);
  sun.addColorStop(0, '#fffbe0');
  sun.addColorStop(0.35, '#ffe14d');
  sun.addColorStop(1, 'rgba(255,170,60,0)');
  g.fillStyle = sun;
  g.beginPath(); g.arc(W * 0.62, H * 0.56, 170, 0, Math.PI * 2); g.fill();
  // stars
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  g.fillStyle = '#ffffff';
  for (let i = 0; i < 90; i++) { g.globalAlpha = 0.4 + rnd() * 0.6; g.fillRect(rnd() * W, rnd() * H * 0.3, 2.5, 2.5); }
  g.globalAlpha = 1;
  // mountain ridges
  const ridge = (y0, amp, color, f) => {
    g.fillStyle = color;
    g.beginPath(); g.moveTo(0, H);
    for (let x = 0; x <= W; x += 6) {
      const y = y0 - amp * (0.5 + 0.5 * Math.sin(x * f + y0)) - amp * 0.35 * Math.sin(x * f * 3.1 + 1.7);
      g.lineTo(x, y);
    }
    g.lineTo(W, H); g.closePath(); g.fill();
  };
  ridge(H * 0.66, 120, '#2b6f9e', 0.006);
  ridge(H * 0.74, 90, '#1d8a7a', 0.009);
  ridge(H * 0.84, 70, '#13503f', 0.013);
  // lake with reflection band
  const lake = g.createLinearGradient(0, H * 0.86, 0, H);
  lake.addColorStop(0, '#ff7a59');
  lake.addColorStop(1, '#2a1650');
  g.fillStyle = lake;
  g.fillRect(0, H * 0.88, W, H * 0.12);
  // color swatches strip
  ['#00ffff', '#ff00ff', '#ffff00', '#ff0000', '#00ff00', '#0000ff', '#ffffff', '#000000'].forEach((col, i) => {
    g.fillStyle = col;
    g.fillRect(40 + i * 62, 40, 52, 52);
  });
  return c;
}

async function setImage(source, name) {
  srcImg = source;
  editState = defaultEditState();
  imgName = (name || 'cmywlitho').replace(/\.[^.]+$/, '').replace(/[^\w\-가-힣]+/g, '_').slice(0, 40) || 'cmywlitho';
  $('#drop-title').textContent = name || '샘플 이미지 사용 중';
  applyEdit();
}

/** Turn the source + edit state into the image (and shape mask) the pipeline uses. */
function applyEdit() {
  if (isIdentity(editState)) {
    img = srcImg;
    maskPaint = null;
  } else {
    const r = renderEdited(srcImg, editState);
    img = r.canvas;
    maskPaint = r.paint;
  }
  const tc = document.createElement('canvas');
  tc.width = 320; tc.height = Math.max(1, Math.round((320 * img.height) / img.width));
  const tg = tc.getContext('2d');
  tg.fillStyle = '#121419';
  tg.fillRect(0, 0, tc.width, tc.height);
  if (maskPaint) {
    const t2 = document.createElement('canvas');
    t2.width = tc.width; t2.height = tc.height;
    const g2 = t2.getContext('2d');
    g2.drawImage(img, 0, 0, tc.width, tc.height);
    g2.globalCompositeOperation = 'destination-in';
    maskPaint(g2, 0, 0, tc.width, tc.height);
    tg.drawImage(t2, 0, 0);
  } else tg.drawImage(img, 0, 0, tc.width, tc.height);
  $('#thumb').src = tc.toDataURL('image/jpeg', 0.8);
  $('#edit-badge').hidden = !maskPaint;
  syncAspect();
  schedule(0);
}

const editor = new Editor();
async function openEditor() {
  if (!srcImg) return;
  const r = await editor.open(srcImg, editState, { border: P.border, total: P.total, width: P.width });
  if (!r) return;
  editState = r.state;
  P.border = r.border;
  P.total = r.total;
  const tc = controls.total;
  if (tc) { tc.input.value = fmt(P.total, tc.d); tc.range.value = P.total; }
  syncThick('total');
  saveParams();
  applyEdit();
}

async function loadFile(file) {
  if (!file || !file.type.startsWith('image/')) { toast('이미지 파일만 사용할 수 있습니다.', true); return; }
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
    setImage(bmp, file.name);
  } catch (e) {
    toast('이미지를 읽지 못했습니다: ' + e.message, true);
  }
}

function setupDrop() {
  const drop = $('#drop');
  const input = $('#file-input');
  drop.addEventListener('click', () => input.click());
  drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } });
  input.addEventListener('change', () => { loadFile(input.files[0]); input.value = ''; });
  ['dragenter', 'dragover'].forEach((t) => document.addEventListener(t, (e) => { e.preventDefault(); drop.classList.add('is-over'); }));
  ['dragleave', 'drop'].forEach((t) => document.addEventListener(t, (e) => { e.preventDefault(); if (t === 'drop' || e.target === document.documentElement) drop.classList.remove('is-over'); }));
  document.addEventListener('drop', (e) => {
    const f = e.dataTransfer && e.dataTransfer.files[0];
    if (f) { loadFile(f); $('#studio').scrollIntoView({ behavior: 'smooth' }); }
  });
  document.addEventListener('paste', (e) => {
    const item = Array.from(e.clipboardData?.items || []).find((i) => i.type.startsWith('image/'));
    if (item) loadFile(item.getAsFile());
  });
}

// ------------------------------------------------------------------ worker
const MAX_PIXELS = 1_200_000;
const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
let jobId = 0;
let exportSeq = 0;
let latest = null; // last result
const pending = new Map();

worker.onmessage = (e) => {
  const m = e.data;
  if (m.type === 'progress') {
    if (m.id === jobId || pending.has(m.id)) showBusy(m.p, m.label);
  } else if (m.type === 'result') {
    if (m.id !== jobId) return; // stale
    hideBusy();
    onResult(m);
  } else if (m.type === 'file') {
    hideBusy();
    const p = pending.get(m.id);
    pending.delete(m.id);
    const blob = new Blob(m.chunks, { type: m.mime });
    const a = h('a', { href: URL.createObjectURL(blob), download: m.name });
    document.body.append(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
    toast(`${m.name} · ${(blob.size / 1048576).toFixed(1)} MB`);
    if (p) p.btn.disabled = false;
  } else if (m.type === 'error') {
    hideBusy();
    const p = pending.get(m.id);
    if (p) { p.btn.disabled = false; pending.delete(m.id); }
    toast('오류: ' + m.message, true);
  }
};
worker.onerror = (e) => { hideBusy(); toast('워커 오류: ' + (e.message || e), true); };

let timer = null;
function schedule(delay = 350) {
  clearTimeout(timer);
  timer = setTimeout(run, delay);
}

// A shaped (vector) outline sits half a cell inside the image grid on every side, so the
// grid gets one extra cell per axis and the outline box spans exactly iw × ih.
function gridFor(shaped = !!maskPaint) {
  const b2 = 2 * P.border;
  const iw = Math.max(1, P.width - b2);
  const ih = Math.max(1, (P.lockAspect && img ? (P.width - b2) * (img.height / img.width) : P.height - b2));
  const ex = shaped ? 1 : 0;
  let pixel = P.pixel;
  let nx = Math.max(2, Math.round(iw / pixel)) + ex;
  let ny = Math.max(2, Math.round(ih / pixel)) + ex;
  let clamped = false;
  if (nx * ny > MAX_PIXELS) {
    const s = Math.sqrt((nx * ny) / MAX_PIXELS);
    pixel = pixel * s;
    nx = Math.max(2, Math.round(iw / pixel)) + ex;
    ny = Math.max(2, Math.round(ih / pixel)) + ex;
    clamped = true;
  }
  // keep the real width exact: pixel derived from the rounded grid
  pixel = iw / (nx - ex);
  return { nx, ny, pixel, iw, ih, clamped, shaped };
}

function run() {
  if (!img) return;
  const grid = gridFor();
  const c = document.createElement('canvas');
  c.width = grid.nx; c.height = grid.ny;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.imageSmoothingEnabled = true;
  g.imageSmoothingQuality = 'high';
  // cover-fit (crop) when the aspect is not locked
  const ex = grid.shaped ? 1 : 0;
  const ar = (grid.nx - ex) / (grid.ny - ex), iar = img.width / img.height;
  let sx = 0, sy = 0, sw = img.width, sh = img.height;
  if (iar > ar) { sw = img.height * ar; sx = (img.width - sw) / 2; }
  else if (iar < ar) { sh = img.width / ar; sy = (img.height - sh) / 2; }
  if (grid.shaped) {
    // image box ↔ [0.5, n − 0.5]; the half cells outside get the stretched image underneath
    g.drawImage(img, sx, sy, sw, sh, 0, 0, grid.nx, grid.ny);
    g.drawImage(img, sx, sy, sw, sh, 0.5, 0.5, grid.nx - 1, grid.ny - 1);
  } else g.drawImage(img, sx, sy, sw, sh, 0, 0, grid.nx, grid.ny);
  const data = g.getImageData(0, 0, grid.nx, grid.ny).data;
  let bpx = Math.round(P.border / grid.pixel);
  if (grid.shaped && bpx > 0 && bpx < 3) bpx = 3;
  let shape = null;
  if (grid.shaped) {
    // the outline, rasterised finely; the worker turns it into a distance field
    const NXt = grid.nx + 2 * bpx, NYt = grid.ny + 2 * bpx;
    const s = Math.max(2, Math.min(8, Math.floor(Math.sqrt(4e6 / (NXt * NYt)))));
    const mc = document.createElement('canvas');
    mc.width = grid.nx * s; mc.height = grid.ny * s;
    const mg = mc.getContext('2d', { willReadFrequently: true });
    const k = (grid.nx - 1) / sw; // grid cells per image px
    maskPaint(mg, ((0 - sx) * k + 0.5) * s, ((0 - sy) * k + 0.5) * s, img.width * k * s, img.height * k * s);
    const md = mg.getImageData(0, 0, mc.width, mc.height).data;
    const bits = new Uint8Array(mc.width * mc.height);
    let on = 0;
    for (let i = 0; i < bits.length; i++) if (md[i * 4 + 3] >= 128) { bits[i] = 1; on++; }
    if (!on) { toast('모양 안에 남는 영역이 없습니다. 테두리 설정을 확인하세요.', true); return; }
    shape = { s, bits: bits.buffer };
  }
  jobId++;
  const params = { ...structuredClone(P), pixel: grid.pixel, border: bpx * grid.pixel };
  showBusy(0.02, '이미지 준비');
  const transfer = [data.buffer];
  if (shape) transfer.push(shape.bits);
  worker.postMessage({ type: 'process', id: jobId, params, rgba: data.buffer, shape, nx: grid.nx, ny: grid.ny }, transfer);
  updateWarnings(grid);
}

// ------------------------------------------------------------------ busy
let busyShownAt = 0;
function showBusy(p, label) {
  const b = $('#busy');
  if (b.hidden) { b.hidden = false; busyShownAt = performance.now(); }
  $('#busy-fill').style.width = Math.round(p * 100) + '%';
  $('#busy-label').textContent = label || '처리 중';
}
function hideBusy() {
  const wait = Math.max(0, 250 - (performance.now() - busyShownAt));
  setTimeout(() => ($('#busy').hidden = true), wait);
}

// ------------------------------------------------------------------ results
const viewer = new Viewer($('#viewer'));
viewer.setColors(filColors());

function onResult(r) {
  latest = r;
  viewer.setModel(r);
  updateCut(null);
  drawCompare(r);
  renderStats(r);
  $$('[data-export]').forEach((b) => (b.disabled = false));
  $$('#body-chips .chip').forEach((c, i) => (c.disabled = r.meshes[i].indices.length === 0));
}

function drawCompare(r) {
  const a = $('#cmp-a'), b = $('#cmp-b');
  [a, b].forEach((c) => { c.width = r.NX; c.height = r.NY; });
  a.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(r.orig), r.NX, r.NY), 0, 0);
  drawLit();
}

function drawLit() {
  if (!latest) return;
  const r = latest;
  const b = $('#cmp-b');
  const [lr, lg, lb] = lightRGB();
  const k = +$('#intensity').value;
  const src = r.trans;
  const out = new Uint8ClampedArray(src.length);
  // lut: srgb byte → linear
  const lut = new Float32Array(256);
  for (let i = 0; i < 256; i++) { const c = i / 255; lut[i] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); }
  const L = [lr, lg, lb].map((v) => Math.pow(v, 2.2) * k);
  const enc = (v) => { v = v / (1 + v * 0.25) * 1.25; if (v >= 1) return 255; return (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055) * 255; };
  for (let i = 0; i < src.length; i += 4) {
    out[i] = enc(lut[src[i]] * L[0]);
    out[i + 1] = enc(lut[src[i + 1]] * L[1]);
    out[i + 2] = enc(lut[src[i + 2]] * L[2]);
    out[i + 3] = src[i + 3];
  }
  b.getContext('2d').putImageData(new ImageData(out, r.NX, r.NY), 0, 0);
}

const lightRGB = () => kelvinToRgb(+$('#kelvin').value);

function renderStats(r) {
  const s = r.stats;
  const g = (mm3) => (mm3 / 1000) * 1.24; // PLA g/cm³
  const rows = [
    ['외형', `${fmt(s.widthMM, 1)} × ${fmt(s.heightMM, 1)} × ${fmt(s.thicknessMM, 2)} mm`],
    ['격자', `${r.NX} × ${r.NY} px · ${fmt(r.pitch, 3)} mm`],
    ['레이어', `${s.layers} 층`],
    ['삼각형', s.triangles.reduce((a, b) => a + b, 0).toLocaleString()],
    ['총 무게 (PLA)', `${fmt(s.volumeMM3.reduce((a, b) => a + g(b), 0), 1)} g`],
  ];
  $('#stats').replaceChildren(...rows.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)]));
  const total = s.volumeMM3.reduce((a, b) => a + b, 0) || 1;
  const vars = ['--cyan', '--magenta', '--yellow', '--white'];
  $('#stack').replaceChildren(
    ...[0, 1, 2, 3].map((i) =>
      h('div', { class: 'stack__row', style: `--sw: var(${vars[i]}); --w: ${Math.max(0.5, (s.volumeMM3[i] / total) * 100)}%` },
        h('span', { class: 'stack__sw' }),
        h('span', { class: 'stack__bar' }, h('i')),
        h('span', {}, `${BODY_NAMES[i][0]} ${fmt(g(s.volumeMM3[i]), 1)}g · ~${s.topLayer[i]}L`)))
  );
}

function updateWarnings(grid) {
  const w = [];
  if (grid.clamped) w.push(`해상도가 너무 높아 픽셀 크기를 ${fmt(grid.pixel, 3)} mm로 키웠습니다 (최대 ${(MAX_PIXELS / 1e6).toFixed(1)}M 픽셀).`);
  if (P.pixel < P.nozzle / 2) w.push(`픽셀(${P.pixel} mm)이 노즐 지름의 절반보다 작습니다. 프린터가 표현하지 못하는 디테일이 생깁니다.`);
  if (P.layer > P.nozzle * 0.8) w.push(`레이어 높이(${P.layer})가 노즐 지름의 80%를 넘습니다.`);
  if (P.firstLayer > P.nozzle * 0.8) w.push(`첫 레이어(${P.firstLayer})가 노즐 지름의 80%를 넘습니다.`);
  if (grid.shaped && P.border > 0 && P.border < 3 * grid.pixel) w.push(`모양 테두리는 최소 픽셀 3개 폭이라 ${fmt(3 * grid.pixel, 2)} mm로 출력됩니다.`);
  const tp = thicknessPlan(P);
  if (tp.budget < 3 * P.layer) w.push(`최대 두께(${fmt(tp.total, 1)} mm)가 바닥 + 최소 화이트에 비해 너무 얇아 명암과 색을 표현할 여유가 거의 없습니다.`);
  else if (!P.autoThick && tp.wMax <= tp.wMin) w.push('보는 쪽 화이트 최대 두께가 최소 두께보다 커야 명암이 생깁니다.');
  if (tp.cMax > 0 && tp.cMax < P.layer) w.push('색층 최대 두께가 레이어 높이보다 얇아 색이 거의 표현되지 않습니다.');
  $('#warns').replaceChildren(...w.map((t) => h('li', {}, svgIcon('i-alert'), h('span', {}, t))));
}
const svgIcon = (id) => {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('class', 'ico');
  const u = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  u.setAttribute('href', '#' + id);
  s.append(u);
  return s;
};

// ------------------------------------------------------------------ viewer controls
function setupViewerControls() {
  const card = $('.viewer-card');
  $$('.seg [data-mode]').forEach((b) =>
    b.addEventListener('click', () => {
      $$('.seg [data-mode]').forEach((x) => x.setAttribute('aria-selected', String(x === b)));
      viewer.setMode(b.dataset.mode);
      card.classList.toggle('is-lit', b.dataset.mode === 'lit');
    })
  );
  $$('#body-chips .chip').forEach((c) =>
    c.addEventListener('click', () => {
      const on = c.getAttribute('aria-pressed') !== 'true';
      c.setAttribute('aria-pressed', String(on));
      viewer.setVisible(+c.dataset.body, on);
    })
  );
  $('#cam-reset').addEventListener('click', () => viewer.resetCamera());
  $('#explode').addEventListener('input', (e) => { viewer.setExplode(+e.target.value); $('#o-explode').textContent = fmt(e.target.value, 2); });
  $('#cut').addEventListener('input', updateCut);
  const light = () => {
    const k = +$('#kelvin').value, i = +$('#intensity').value;
    $('#o-kelvin').textContent = k + 'K';
    $('#o-intensity').textContent = fmt(i, 2);
    viewer.setLight(lightRGB(), i);
    drawLitThrottled();
  };
  $('#kelvin').addEventListener('input', light);
  $('#intensity').addEventListener('input', light);
  light();

  const cmp = $('#compare');
  $('#cmp-range').addEventListener('input', (e) => cmp.style.setProperty('--split', e.target.value + '%'));
}

let litRaf = 0;
const drawLitThrottled = () => { if (!litRaf) litRaf = requestAnimationFrame(() => { litRaf = 0; drawLit(); }); };

function updateCut(e) {
  if (!latest) return;
  const L = latest.zLv.length - 1;
  const el = $('#cut');
  const wasTop = el.dataset.atTop !== 'false';
  el.max = L;
  // a new model keeps the cut at the top if it was there; otherwise clamp
  if (!e && wasTop) el.value = L;
  if (+el.value > L) el.value = L;
  const k = +el.value;
  el.dataset.atTop = String(k >= L);
  viewer.setCut(latest.zLv[k]);
  $('#o-cut').textContent = k >= L ? `전체 (${L}층)` : `${k}층 · ${fmt(latest.zLv[k], 2)}mm`;
}

// ------------------------------------------------------------------ export
function setupExports() {
  $$('[data-export]').forEach((btn) =>
    btn.addEventListener('click', () => {
      if (!latest) return;
      btn.disabled = true;
      const id = 1e6 + ++exportSeq;
      pending.set(id, { btn });
      showBusy(0.05, '내보내기 준비');
      worker.postMessage({ type: 'export', id, format: btn.dataset.export, colors: filColors(), baseName: imgName });
    })
  );
}

// ------------------------------------------------------------------ page fx
function setupPageFx() {
  const nav = $('#nav');
  const onScroll = () => nav.classList.toggle('is-scrolled', window.scrollY > 8);
  window.addEventListener('scroll', onScroll, { passive: true });
  onScroll();

  const io = new IntersectionObserver(
    (entries) => entries.forEach((e) => { if (e.isIntersecting) { e.target.classList.add('is-in'); io.unobserve(e.target); } }),
    { rootMargin: '0px 0px -10% 0px' }
  );
  $$('.reveal, .mask').forEach((el, i) => { el.style.transitionDelay = (el.classList.contains('reveal') ? (i % 5) * 60 : 0) + 'ms'; io.observe(el); });

  const canHover = matchMedia('(hover: hover)').matches;
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;

  // lightbox follows the cursor (rAF throttled)
  const lb = $('#lightbox');
  let raf = 0, mx = 50, my = 45;
  if (canHover && !reduce) {
    window.addEventListener('pointermove', (e) => {
      const r = lb.getBoundingClientRect();
      mx = Math.min(100, Math.max(0, ((e.clientX - r.left) / r.width) * 100));
      my = Math.min(100, Math.max(0, ((e.clientY - r.top) / r.height) * 100));
      if (!raf) raf = requestAnimationFrame(() => { raf = 0; lb.style.setProperty('--mx', mx + '%'); lb.style.setProperty('--my', my + '%'); });
    }, { passive: true });
  }

  // spotlight cards
  $$('.card-spot').forEach((card) => {
    let r2 = 0;
    card.addEventListener('pointermove', (e) => {
      if (r2) return;
      r2 = requestAnimationFrame(() => {
        r2 = 0;
        const r = card.getBoundingClientRect();
        card.style.setProperty('--mx', e.clientX - r.left + 'px');
        card.style.setProperty('--my', e.clientY - r.top + 'px');
      });
    });
  });

  // magnetic primary CTA
  if (canHover && !reduce) {
    $$('.magnet').forEach((el) => {
      el.addEventListener('pointermove', (e) => {
        const r = el.getBoundingClientRect();
        el.style.transform = `translate(${(e.clientX - r.left - r.width / 2) * 0.18}px, ${(e.clientY - r.top - r.height / 2) * 0.3}px)`;
      });
      el.addEventListener('pointerleave', () => (el.style.transform = ''));
    });
  }

  // eyebrow scramble
  if (!reduce) {
    $$('[data-scramble]').forEach((el) => {
      const final = el.dataset.scramble;
      const chars = 'CMYW·01#/';
      let f = 0;
      const tick = () => {
        f++;
        el.textContent = final.split('').map((ch, i) => (ch === ' ' || i < f / 1.6 ? ch : chars[(Math.random() * chars.length) | 0])).join('');
        if (f / 1.6 < final.length) requestAnimationFrame(tick);
        else el.textContent = final;
      };
      tick();
    });
  }

  // small easter egg: backlight mode lights the footer line
  $$('.seg [data-mode]').forEach((b) => b.addEventListener('click', () => $('#easter').classList.toggle('is-lit', b.dataset.mode === 'lit')));
}

// ------------------------------------------------------------------ boot
$('#reset-params').addEventListener('click', () => {
  P = structuredClone(DEFAULTS);
  saveParams();
  buildParams();
  viewer.setColors(filColors());
  schedule(0);
  toast('기본값으로 되돌렸습니다.');
});

buildParams();
setupDrop();
$('#edit-open').addEventListener('click', openEditor);
setupViewerControls();
setupExports();
setupPageFx();
setImage(sampleImage(), null);
