// STEP AP214, faceted B-rep (one FACETED_BREP per filament body, colored with STYLED_ITEMs).
// Faces are the planar polygons from the mesher (pixel quads and zipper walls), each on
// one of a small set of shared axis-aligned planes, plus vertical planes of any direction
// for the walls along a shaped outline.

import { TextChunks, num as num0 } from './text.js';
import { hexToRgb } from '../core/color.js';
import { mergePlanar } from './planar.js';

/**
 * @param {{name: string, color: string, mesh: {positions: Float32Array, polys: {start: Uint32Array, idx: Uint32Array}}}[]} parts
 */
// STEP reals must contain a decimal point
const num = (v) => { const s = num0(v); return s.includes('.') ? s : s + '.'; };

export function toSTEP(parts, title = 'CMYWlitho', { merge = true } = {}) {
  const tc = new TextChunks();
  let id = 0;
  const E = (s) => { id++; tc.add(`#${id}=${s};\n`); return id; };
  const stamp = new Date().toISOString().slice(0, 19);
  const safe = title.replace(/'/g, '');

  tc.add('ISO-10303-21;\nHEADER;\n');
  tc.add(`FILE_DESCRIPTION(('${safe} color lithophane'),'2;1');\n`);
  tc.add(`FILE_NAME('${safe}.step','${stamp}',(''),(''),'CMYWlitho','CMYWlitho','');\n`);
  tc.add("FILE_SCHEMA(('AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }'));\nENDSEC;\nDATA;\n");

  const appCtx = E("APPLICATION_CONTEXT('core data for automotive mechanical design processes')");
  E(`APPLICATION_PROTOCOL_DEFINITION('international standard','automotive_design',2000,#${appCtx})`);
  const prodCtx = E(`PRODUCT_CONTEXT('',#${appCtx},'mechanical')`);
  const prod = E(`PRODUCT('${safe}','${safe}','',(#${prodCtx}))`);
  E(`PRODUCT_RELATED_PRODUCT_CATEGORY('part',$,(#${prod}))`);
  const pdf = E(`PRODUCT_DEFINITION_FORMATION('','',#${prod})`);
  const pdCtx = E(`PRODUCT_DEFINITION_CONTEXT('part definition',#${appCtx},'design')`);
  const pd = E(`PRODUCT_DEFINITION('design','',#${pdf},#${pdCtx})`);
  const pds = E(`PRODUCT_DEFINITION_SHAPE('','',#${pd})`);

  const uLen = E('(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.))');
  const uAng = E('(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.))');
  const uSol = E('(NAMED_UNIT(*)SI_UNIT($,.STERADIAN.)SOLID_ANGLE_UNIT())');
  const unc = E(`UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-05),#${uLen},'distance_accuracy_value','confusion accuracy')`);
  const ctx = E(
    `(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((#${unc}))` +
      `GLOBAL_UNIT_ASSIGNED_CONTEXT((#${uLen},#${uAng},#${uSol}))REPRESENTATION_CONTEXT('Context #1','3D Context with UNIT and UNCERTAINTY'))`
  );

  const origin = E("CARTESIAN_POINT('',(0.,0.,0.))");
  const dirCache = new Map();
  const dir = (x, y, z) => {
    const k = `${x},${y},${z}`;
    if (!dirCache.has(k)) dirCache.set(k, E(`DIRECTION('',(${x}.,${y}.,${z}.))`));
    return dirCache.get(k);
  };
  const place0 = E(`AXIS2_PLACEMENT_3D('',#${origin},#${dir(0, 0, 1)},#${dir(1, 0, 0)})`);

  // planes keyed by axis, side and offset; the plane normal is the outward face normal so
  // every face is written with same_sense = .T. (the most widely supported form)
  const planeCache = new Map();
  const refFor = [dir(0, 1, 0), dir(0, 0, 1), dir(1, 0, 0)];
  const axisDir = [
    [dir(-1, 0, 0), dir(1, 0, 0)],
    [dir(0, -1, 0), dir(0, 1, 0)],
    [dir(0, 0, -1), dir(0, 0, 1)],
  ];
  function plane(axis, positive, off) {
    const k = `${axis}${positive ? '+' : '-'}${Math.round(off * 1e4)}`;
    let p = planeCache.get(k);
    if (p) return p;
    const c = [0, 0, 0];
    c[axis] = off;
    const pt = E(`CARTESIAN_POINT('',(${num(c[0])},${num(c[1])},${num(c[2])}))`);
    const ax = E(`AXIS2_PLACEMENT_3D('',#${pt},#${axisDir[axis][positive ? 1 : 0]},#${refFor[axis]})`);
    p = E(`PLANE('',#${ax})`);
    planeCache.set(k, p);
    return p;
  }

  // plane of any direction (unit normal n, n·x = d), outward normal as axis
  function generalPlane(F) {
    let p = planeCache.get(F.key);
    if (p) return p;
    const [x, y, z] = F.n;
    // reference direction: world z projected onto the plane (x for near-horizontal planes)
    let r = Math.abs(z) < 0.9 ? [-z * x, -z * y, 1 - z * z] : [1 - x * x, -x * y, -x * z];
    const rl = Math.hypot(r[0], r[1], r[2]);
    r = r.map((c) => c / rl);
    const pt = E(`CARTESIAN_POINT('',(${num(x * F.d)},${num(y * F.d)},${num(z * F.d)}))`);
    const a = E(`DIRECTION('',(${num(x)},${num(y)},${num(z)}))`);
    const b = E(`DIRECTION('',(${num(r[0])},${num(r[1])},${num(r[2])}))`);
    const ax = E(`AXIS2_PLACEMENT_3D('',#${pt},#${a},#${b})`);
    p = E(`PLANE('',#${ax})`);
    planeCache.set(F.key, p);
    return p;
  }

  const breps = [];
  for (const part of parts) {
    const { positions: v, polys } = part.mesh;
    const pid = new Int32Array(v.length / 3); // lazily written points (interior ones vanish when faces merge)
    const pt = (i) => pid[i] || (pid[i] = E(`CARTESIAN_POINT('',(${num(v[i * 3])},${num(v[i * 3 + 1])},${num(v[i * 3 + 2])}))`));
    const loopOf = (L) => E(`POLY_LOOP('',(${L.map((i) => '#' + pt(i)).join(',')}))`);
    const faces = [];
    for (const F of merge ? mergePlanar(v, polys) : rawFaces(v, polys)) {
      const bounds = [E(`FACE_OUTER_BOUND('',#${loopOf(F.outer)},.T.)`)];
      for (const H of F.holes) bounds.push(E(`FACE_BOUND('',#${loopOf(H)},.T.)`));
      faces.push(E(`FACE_SURFACE('',(${bounds.map((x) => '#' + x).join(',')}),#${F.general ? generalPlane(F) : plane(F.axis, F.sign, F.off)},.T.)`));
    }
    const shell = E(`CLOSED_SHELL('',(${faces.map((f) => '#' + f).join(',')}))`);
    const brep = E(`FACETED_BREP('${part.name}',#${shell})`);
    breps.push({ brep, color: part.color });
  }

  const sr = E(`FACETED_BREP_SHAPE_REPRESENTATION('${safe}',(#${place0}${breps.map((b) => ',#' + b.brep).join('')}),#${ctx})`);
  E(`SHAPE_DEFINITION_REPRESENTATION(#${pds},#${sr})`);

  const styled = breps.map(({ brep, color }) => {
    const [r, g, b] = hexToRgb(color);
    const col = E(`COLOUR_RGB('',${num(r)},${num(g)},${num(b)})`);
    const fac = E(`FILL_AREA_STYLE_COLOUR('',#${col})`);
    const fas = E(`FILL_AREA_STYLE('',(#${fac}))`);
    const ssfa = E(`SURFACE_STYLE_FILL_AREA(#${fas})`);
    const sss = E(`SURFACE_SIDE_STYLE('',(#${ssfa}))`);
    const ssu = E(`SURFACE_STYLE_USAGE(.BOTH.,#${sss})`);
    const psa = E(`PRESENTATION_STYLE_ASSIGNMENT((#${ssu}))`);
    return E(`STYLED_ITEM('color',(#${psa}),#${brep})`);
  });
  E(`MECHANICAL_DESIGN_GEOMETRIC_PRESENTATION_REPRESENTATION('',(${styled.map((s) => '#' + s).join(',')}),#${ctx})`);

  tc.add('ENDSEC;\nEND-ISO-10303-21;\n');
  return tc.done();
}

// one face per mesher polygon (no merging)
function rawFaces(v, polys) {
  const { start, idx } = polys;
  const out = [];
  for (let f = 0; f < start.length; f++) {
    const s = start[f], e = f + 1 < start.length ? start[f + 1] : idx.length;
    let nx = 0, ny = 0, nz = 0;
    for (let q = s; q < e; q++) {
      const a = idx[q] * 3, b = idx[q + 1 < e ? q + 1 : s] * 3;
      nx += (v[a + 1] - v[b + 1]) * (v[a + 2] + v[b + 2]);
      ny += (v[a + 2] - v[b + 2]) * (v[a] + v[b]);
      nz += (v[a] - v[b]) * (v[a + 1] + v[b + 1]);
    }
    const ab = [Math.abs(nx), Math.abs(ny), Math.abs(nz)];
    const axis = ab[0] >= ab[1] && ab[0] >= ab[2] ? 0 : ab[1] >= ab[2] ? 1 : 2;
    const len = Math.hypot(nx, ny, nz) || 1;
    const n = [nx / len, ny / len, nz / len];
    const general = Math.max(...n.map(Math.abs)) < 0.999999;
    const p = idx[s] * 3;
    const d = n[0] * v[p] + n[1] * v[p + 1] + n[2] * v[p + 2];
    out.push({ axis, sign: [nx, ny, nz][axis] >= 0, off: v[idx[s] * 3 + axis], general, n, d, key: `r${f}`, outer: Array.from(idx.subarray(s, e)), holes: [] });
  }
  return out;
}
