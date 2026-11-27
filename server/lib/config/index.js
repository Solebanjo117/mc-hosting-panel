// @ts-check
import { HttpError } from '../util.js';
import { ConfigSyntaxError } from './model.js';
import { encodeHocon, parseHocon } from './hocon.js';
import { encodeYaml, parseYaml } from './yaml.js';
import { encodeToml, parseToml } from './toml.js';
import { encodeProps, parseProps } from './props.js';

export { ConfigSyntaxError };

/**
 * Configuración de plugins y mods como formulario: lee el archivo, lo describe como un árbol de
 * campos y aplica cambios tocando solo el texto de cada valor (los comentarios y el orden se quedan).
 */

/** Extensión → formato. */
export const FORMATS = { '.yml': 'yaml', '.yaml': 'yaml', '.toml': 'toml', '.json': 'json', '.json5': 'json', '.conf': 'hocon', '.properties': 'properties' };

const READERS = {
  yaml: [parseYaml, encodeYaml],
  toml: [parseToml, encodeToml],
  json: [parseHocon, encodeHocon],
  hocon: [parseHocon, encodeHocon],
  properties: [parseProps, encodeProps],
};

export const MAX_FIELDS = 4000;

/** @param {string} format @param {string} text */
export function parseConfig(format, text) {
  const reader = READERS[format];
  if (!reader) throw new ConfigSyntaxError('Formato no admitido');
  return reader[0](text);
}

const SECRET = /pass(word|wd)?$|secret|token|api[-_]?key|private[-_]?key|webhook/i;

/** Pistas que los mods dejan en el comentario (Forge: "Range: 0 ~ 100", "Allowed Values: A, B"). */
function hints(comment, node) {
  const out = {};
  if (!comment) return out;
  if (node.type === 'int' || node.type === 'float') {
    const range = comment.match(/Range:\s*(-?[\d.]+(?:[eE][-+]?\d+)?)\s*~\s*(-?[\d.]+(?:[eE][-+]?\d+)?)/);
    const least = comment.match(/Range:\s*>\s*(-?[\d.]+)/);
    if (range && Number.isFinite(Number(range[1])) && Number.isFinite(Number(range[2]))) Object.assign(out, { min: Number(range[1]), max: Number(range[2]) });
    else if (least && Number.isFinite(Number(least[1]))) out.min = Number(least[1]);
  }
  if (node.type === 'string') {
    const allowed = comment.match(/Allowed Values:\s*(.+)/i);
    const options = allowed?.[1]
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (options?.length > 1 && options.length <= 60 && options.includes(node.value)) out.options = options;
  }
  return out;
}

export const editableList = (node) => node.nodes.every((x) => x.kind === 'scalar' && x.type !== 'null');
const itemType = (node) => {
  const types = new Set(node.nodes.map((x) => x.type));
  if (types.size === 1 && types.has('bool')) return 'bool';
  if (types.size && [...types].every((t) => t === 'int' || t === 'float')) return 'number';
  return 'string';
};

/** Árbol que recibe la interfaz (sin posiciones de texto). */
export function describeConfig(root) {
  let fields = 0;
  let locked = 0;
  const walk = (node, key, path, comment) => {
    if (++fields + locked > MAX_FIELDS) throw new ConfigSyntaxError('El archivo tiene demasiadas opciones para mostrarlo como formulario');
    const base = { key, path, comment: comment || '' };
    if (node.kind === 'map') {
      fields--;
      return { kind: 'group', ...base, children: node.entries.map((e) => walk(e.node, e.key, [...path, e.key], e.comment)) };
    }
    if (node.kind === 'scalar') return { kind: 'field', ...base, type: node.type, value: node.value, secret: node.type === 'string' && SECRET.test(key), ...hints(comment, node) };
    if (node.kind === 'list' && editableList(node)) return { kind: 'list', ...base, itemType: itemType(node), value: node.nodes.map((x) => (itemType(node) === 'string' ? String(x.value) : x.value)) };
    fields--;
    locked++;
    return { kind: 'locked', ...base, note: node.kind === 'list' ? 'lista con grupos dentro' : node.note };
  };
  const tree = root.entries.map((e) => walk(e.node, e.key, [e.key], e.comment));
  return { tree, fields, locked };
}

/** Nodo en ese camino de claves, o null. */
export function find(root, path) {
  let node = root;
  for (const key of path) {
    if (node?.kind !== 'map') return null;
    node = node.entries.find((e) => e.key === key)?.node;
  }
  return node || null;
}

const label = (path) => path.join(' › ');

/** Comprueba el valor nuevo contra el tipo del campo y lo deja listo para escribir. */
function coerce(format, node, value, path) {
  const bad = (what) => new HttpError(400, `"${label(path)}" ${what}`);
  if (node.kind === 'list') {
    if (!editableList(node)) throw bad('no se puede editar desde el formulario');
    if (!Array.isArray(value) || value.length > 500) throw bad('debe ser una lista');
    const type = itemType(node);
    return value.map((v) => {
      if (type === 'bool' && typeof v === 'boolean') return v;
      if (type === 'number' && typeof v === 'number' && Number.isFinite(v)) return v;
      if (type === 'string' && typeof v === 'string' && v.length <= 4000 && !v.includes('\n')) return v;
      throw bad(type === 'number' ? 'solo acepta números' : type === 'bool' ? 'solo acepta sí o no' : 'solo acepta textos de una línea');
    });
  }
  if (node.kind !== 'scalar') throw bad('no se puede editar desde el formulario');
  if (node.type === 'bool') {
    if (typeof value !== 'boolean') throw bad('debe ser sí o no');
    return value;
  }
  if (node.type === 'int' || node.type === 'float') {
    if (typeof value !== 'number' || !Number.isFinite(value)) throw bad('debe ser un número');
    if (node.type === 'int' && !Number.isInteger(value) && format !== 'yaml') throw bad('debe ser un número entero');
    return value;
  }
  if (typeof value !== 'string' || value.length > 20_000) throw bad('debe ser un texto');
  if (value.includes('\n') && format !== 'json' && format !== 'hocon') throw bad('no admite saltos de línea desde el formulario');
  return value;
}

const same = (a, b) =>
  Array.isArray(a) && Array.isArray(b)
    ? a.length === b.length && a.every((x, i) => same(x, b[i]))
    : a === b || (typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) <= Math.abs(a) * 1e-12);

/** Valores por camino, para comparar el archivo antes y después. */
function snapshot(root) {
  const out = new Map();
  const walk = (node, path) => {
    const id = JSON.stringify(path);
    if (node.kind === 'map') {
      out.set(id, { kind: 'map' });
      for (const e of node.entries) if (!out.has(JSON.stringify([...path, e.key]))) walk(e.node, [...path, e.key]);
    } else if (node.kind === 'scalar') out.set(id, { kind: 'value', value: node.value });
    else if (node.kind === 'list' && editableList(node)) out.set(id, { kind: 'value', value: node.nodes.map((x) => x.value) });
    else out.set(id, { kind: 'locked' });
  };
  walk(root, []);
  return out;
}

/**
 * Aplica cambios [{ path, value }] al texto. Después vuelve a leer el resultado y comprueba que solo
 * cambió lo pedido; si no, no guarda nada (es preferible negarse que dañar un archivo).
 * @param {string} format @param {string} text @param {Array<{ path: string[], value: any }>} changes
 */
export function applyChanges(format, text, changes) {
  if (!Array.isArray(changes) || changes.length > 2000) throw new HttpError(400, 'Faltan los cambios');
  const root = parseConfig(format, text);
  const encode = READERS[format][1];
  const wanted = new Map();
  const edits = [];
  for (const c of changes) {
    const path = Array.isArray(c?.path) ? c.path.map(String) : [];
    const node = find(root, path);
    if (!path.length || !node) throw new HttpError(409, `"${label(path)}" ya no está en el archivo; vuelve a abrirlo`);
    const value = coerce(format, node, c.value, path);
    const current = node.kind === 'list' ? node.nodes.map((x) => x.value) : node.value;
    if (same(current, value) && typeof current === typeof value) continue;
    if (node.type === 'null' && value === '') continue;
    wanted.set(JSON.stringify(path), value);
    edits.push({ span: node.span, text: encode(node, value, text) });
  }
  if (!edits.length) return { text, changed: 0 };
  edits.sort((a, b) => b.span[0] - a.span[0]);
  let out = text;
  let limit = Infinity;
  for (const e of edits) {
    if (e.span[1] > limit) throw new HttpError(400, 'Dos cambios tocan la misma opción');
    out = out.slice(0, e.span[0]) + e.text + out.slice(e.span[1]);
    limit = e.span[0];
  }

  const unsafe = () => new HttpError(422, 'El panel no pudo guardar ese cambio con seguridad. Edita el archivo desde la pestaña Archivos.');
  let after;
  try {
    after = snapshot(parseConfig(format, out));
  } catch {
    throw unsafe();
  }
  const before = snapshot(root);
  if (after.size !== before.size) throw unsafe();
  for (const [id, was] of before) {
    const now = after.get(id);
    if (!now || now.kind !== was.kind) throw unsafe();
    if (was.kind !== 'value') continue;
    const expected = wanted.has(id) ? wanted.get(id) : was.value;
    // En .properties todo es texto: "123" escrito en un campo de texto se vuelve a leer como número.
    if (!same(now.value, expected) && !(format === 'properties' && String(now.value) === String(expected))) throw unsafe();
  }
  return { text: out, changed: edits.length };
}
