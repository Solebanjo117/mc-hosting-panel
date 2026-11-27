// @ts-check
import { numberType, splitLines } from './model.js';
import { escapeProperty, unescapeProperty } from '../../services/properties.js';

/** Lector de archivos .properties (clave=valor), como server.properties y varios mods de Fabric. */

/** @param {string} text */
export function parseProps(text) {
  const lines = splitLines(text);
  const root = { kind: 'map', entries: [] };
  let comment = [];
  for (let n = 0; n < lines.length; n++) {
    const line = lines[n];
    const t = line.text.trim();
    if (!t) {
      comment = [];
      continue;
    }
    if (t[0] === '#' || t[0] === '!') {
      comment.push(t.replace(/^[#!]\s?/, ''));
      continue;
    }
    const m = line.text.match(/^(\s*)((?:\\.|[^=:\s\\])+)(\s*[=:]\s*|\s+|$)(.*)$/);
    const note = comment.join('\n').trim();
    comment = [];
    if (!m) continue;
    const key = unescapeProperty(m[2]);
    const raw = m[4];
    // Una barra al final une la línea con la siguiente: no se edita desde el formulario.
    if (/(^|[^\\])(\\\\)*\\$/.test(raw)) {
      while (n + 1 < lines.length && /(^|[^\\])(\\\\)*\\$/.test(lines[n].text)) n++;
      root.entries.push({ key, node: { kind: 'complex', note: 'valor en varias líneas' }, comment: note });
      continue;
    }
    const value = unescapeProperty(raw);
    const start = line.start + m[1].length + m[2].length + m[3].length;
    const span = [start, start + raw.length];
    const num = numberType(raw);
    const node =
      raw === 'true' || raw === 'false'
        ? { kind: 'scalar', type: 'bool', value: raw === 'true', span, style: 'plain' }
        : num
          ? { kind: 'scalar', type: num, value: Number(raw), span, style: 'plain' }
          : { kind: 'scalar', type: 'string', value, span, style: 'plain' };
    root.entries.push({ key, node, comment: note });
  }
  return root;
}

export const encodeProps = (_node, value) => (typeof value === 'string' ? escapeProperty(value).replace(/^ /, '\\ ') : String(value));
