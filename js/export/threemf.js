// 3MF (core spec): one mesh object per filament + one parent object that groups them
// as components, so slicers import a single multi-part object with all parts aligned.

import { TextChunks, num } from './text.js';
import { makeZip } from './zip.js';

const esc = (s) => String(s).replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]);

/**
 * @param {{name: string, color: string, mesh: {positions: Float32Array, indices: Uint32Array}}[]} parts
 */
export async function to3MF(parts, title = 'CMYWlitho') {
  const tc = new TextChunks();
  tc.add('<?xml version="1.0" encoding="UTF-8"?>\n');
  tc.add('<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">\n');
  tc.add(`<metadata name="Title">${esc(title)}</metadata>\n`);
  tc.add('<metadata name="Application">CMYWlitho</metadata>\n');
  tc.add('<resources>\n<basematerials id="1">\n');
  parts.forEach((p) => tc.add(`<base name="${esc(p.name)}" displaycolor="${p.color.toUpperCase()}FF"/>\n`));
  tc.add('</basematerials>\n');

  const ids = [];
  parts.forEach((p, n) => {
    const id = n + 2;
    ids.push(id);
    const { positions: v, indices: ix } = p.mesh;
    tc.add(`<object id="${id}" type="model" name="${esc(p.name)}" pid="1" pindex="${n}">\n<mesh>\n<vertices>\n`);
    for (let i = 0; i < v.length; i += 3) tc.add(`<vertex x="${num(v[i])}" y="${num(v[i + 1])}" z="${num(v[i + 2])}"/>\n`);
    tc.add('</vertices>\n<triangles>\n');
    for (let i = 0; i < ix.length; i += 3) tc.add(`<triangle v1="${ix[i]}" v2="${ix[i + 1]}" v3="${ix[i + 2]}"/>\n`);
    tc.add('</triangles>\n</mesh>\n</object>\n');
  });
  const parentId = parts.length + 2;
  tc.add(`<object id="${parentId}" type="model" name="${esc(title)}">\n<components>\n`);
  ids.forEach((id) => tc.add(`<component objectid="${id}"/>\n`));
  tc.add('</components>\n</object>\n</resources>\n');
  tc.add(`<build>\n<item objectid="${parentId}"/>\n</build>\n</model>\n`);

  const enc = new TextEncoder();
  const contentTypes = enc.encode(
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>' +
      '</Types>\n'
  );
  const rels = enc.encode(
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>' +
      '</Relationships>\n'
  );
  return makeZip([
    { name: '[Content_Types].xml', data: contentTypes },
    { name: '_rels/.rels', data: rels },
    { name: '3D/3dmodel.model', data: tc.done() },
  ]);
}
