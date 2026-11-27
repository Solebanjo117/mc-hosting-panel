// @ts-check

/**
 * Lo que comparten los lectores de configuración (YAML, TOML, HOCON/JSON, .properties).
 *
 * Cada lector convierte el texto en un árbol de nodos:
 *   { kind: 'map', entries: [{ key, node, comment }] }
 *   { kind: 'scalar', type: 'bool'|'int'|'float'|'string'|'null', value, span: [inicio, fin], style }
 *   { kind: 'list', nodes: [...], span, style }      (editable si todos sus elementos son escalares)
 *   { kind: 'complex', note }                         (existe, pero el formulario no lo toca)
 * `span` es el tramo del texto original que ocupa el valor: para guardar un cambio se reemplaza
 * solo ese tramo, así no se pierden comentarios ni el orden del archivo.
 */

/** El archivo usa algo que el lector no entiende: se ofrece abrirlo como texto. */
export class ConfigSyntaxError extends Error {}

export const complex = (note) => ({ kind: 'complex', note });

const INT = /^-?(0|[1-9]\d*)$/;
const FLOAT = /^-?(0|[1-9]\d*)(\.\d+)?([eE][-+]?\d+)?$/;

/** 'int', 'float' o null si el texto no es un número. */
export function numberType(raw) {
  if (INT.test(raw)) return Number.isSafeInteger(Number(raw)) ? 'int' : null;
  return FLOAT.test(raw) && Number.isFinite(Number(raw)) ? 'float' : null;
}

/** Posición donde empieza cada línea y su contenido sin el salto. */
export function splitLines(text) {
  const out = [];
  let pos = 0;
  for (const raw of text.split('\n')) {
    out.push({ start: pos, text: raw.endsWith('\r') ? raw.slice(0, -1) : raw });
    pos += raw.length + 1;
  }
  return out;
}

export const eolOf = (text) => (text.includes('\r\n') ? '\r\n' : '\n');
