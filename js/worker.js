// Heavy lifting off the main thread: color solve, quantization, meshing, export.

import { processImage } from './core/pipeline.js';
import { meshBody } from './core/mesher.js';
import { BODY_NAMES } from './core/color.js';
import { toSTL } from './export/stl.js';
import { to3MF } from './export/threemf.js';
import { toSTEP } from './export/step.js';
import { makeZip } from './export/zip.js';

let last = null; // { res, meshes, params }

const post = (msg, transfer) => self.postMessage(msg, transfer || []);

self.onmessage = async (e) => {
  const msg = e.data;
  try {
    if (msg.type === 'process') await handleProcess(msg);
    else if (msg.type === 'export') await handleExport(msg);
  } catch (err) {
    console.error(err);
    post({ type: 'error', id: msg.id, message: String(err && err.message ? err.message : err) });
  }
};

async function handleProcess({ id, params, rgba, nx, ny, shape }) {
  const progress = (p, label) => post({ type: 'progress', id, p, label });
  const res = processImage(params, new Uint8ClampedArray(rgba), nx, ny, progress, shape ? { s: shape.s, bits: new Uint8Array(shape.bits) } : null);
  const meshes = [];
  for (let b = 0; b < 4; b++) {
    progress(0.55 + b * 0.1, `${BODY_NAMES[b]} 메쉬 생성 중`);
    meshes.push(meshBody(res.bodies[b], res.NX, res.NY, res.pitch, res.zLv, {}, res.cut, res.bodiesOut[b]));
  }
  last = { res, meshes, params };
  progress(0.97, '미리보기 준비');

  const out = meshes.map((m) => ({ positions: m.positions.slice(), uvs: m.uvs, indices: m.indices.slice() }));
  const transfer = [];
  out.forEach((m) => transfer.push(m.positions.buffer, m.uvs.buffer, m.indices.buffer));
  const trans = res.trans;
  const orig = res.orig;
  transfer.push(trans.buffer, orig.buffer);
  post(
    {
      type: 'result',
      id,
      NX: res.NX,
      NY: res.NY,
      nx: res.nx,
      ny: res.ny,
      bp: res.bp,
      pitch: res.pitch,
      zLv: Array.from(res.zLv),
      trans,
      orig,
      stats: { ...res.stats, triangles: meshes.map((m) => m.indices.length / 3) },
      meshes: out,
    },
    transfer
  );
  // uvs are only needed by the preview
  meshes.forEach((m) => delete m.uvs);
}

const SLUG = ['1_cyan', '2_magenta', '3_yellow', '4_white'];

async function handleExport({ id, format, colors, baseName }) {
  if (!last) throw new Error('먼저 이미지를 처리하세요.');
  const progress = (p, label) => post({ type: 'progress', id, p, label });
  const parts = [];
  for (let b = 0; b < 4; b++) {
    if (last.meshes[b].indices.length === 0) continue;
    parts.push({ b, name: BODY_NAMES[b], color: colors[b], mesh: last.meshes[b] });
  }
  let chunks, name, mime;
  if (format === 'stl') {
    progress(0.2, 'STL 작성 중');
    const files = parts.map((p) => ({ name: `${baseName}_${SLUG[p.b]}.stl`, data: toSTL(p.mesh, p.name) }));
    const s = last.res.stats;
    files.push({ name: 'README.txt', data: new TextEncoder().encode(readme(last, parts, s)) });
    progress(0.6, 'ZIP 압축 중');
    chunks = await makeZip(files);
    name = `${baseName}_stl.zip`;
    mime = 'application/zip';
  } else if (format === '3mf') {
    progress(0.2, '3MF 작성 중');
    chunks = await to3MF(parts, baseName);
    name = `${baseName}.3mf`;
    mime = 'model/3mf';
  } else if (format === 'step') {
    progress(0.1, 'STEP용 면 구성 중');
    const r = last.res;
    const sparts = parts.map((p) => {
      const m = meshBody(r.bodies[p.b], r.NX, r.NY, r.pitch, r.zLv, { polys: true, uvs: false, nudge: false }, r.cut, r.bodiesOut[p.b]);
      return { ...p, mesh: m };
    });
    progress(0.4, 'STEP 작성 중');
    chunks = toSTEP(sparts, baseName);
    name = `${baseName}.step`;
    mime = 'model/step';
  } else {
    throw new Error('unknown format ' + format);
  }
  post({ type: 'file', id, name, mime, chunks }, [...new Set(chunks.map((c) => c.buffer))]);
}

function readme(last, parts, s) {
  const P = last.params;
  const lines = [
    'CMYWlitho — CMYW color lithophane',
    '',
    'All STL files share one coordinate system: import them together (as parts of one',
    'object) and they line up. Assign one filament per file:',
    '',
    ...parts.map((p) => `  ${SLUG[p.b]}.stl  →  ${p.name} filament (${p.color})`),
    '',
    `Size        : ${s.widthMM.toFixed(2)} x ${s.heightMM.toFixed(2)} x ${s.thicknessMM.toFixed(2)} mm`,
    `Layer height: ${P.layer} mm (first layer ${P.firstLayer} mm), ${s.layers} layers`,
    `Nozzle      : ${P.nozzle} mm, pixel ${P.pixel} mm`,
    '',
    'Print the flat face (z = 0) down on the bed: it is the light side. The relief on top',
    'is the viewing side; the color layers are wrapped in white on both sides.',
    'Use 100% infill and enough walls so the slicer fills every column solid.',
  ];
  return lines.join('\n');
}
