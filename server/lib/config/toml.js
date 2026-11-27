// @ts-check
import { ConfigSyntaxError, complex, eolOf, splitLines } from './model.js';

/**
 * Lector de TOML para la configuración de mods (Forge, NeoForge y varios de Fabric).
 * Entiende tablas [a.b], valores sueltos y listas de valores; lo demás (tablas en línea, listas de
 * tablas [[x]], fechas, textos de varias líneas) queda como "complex".
 */

const INT = /^[+-]?\d(_?\d)*$/;
const FLOAT = /^[+-]?\d(_?\d)*(\.\d(_?\d)*)?([eE][+-]?\d+)?$/;

function unquoteBasic(raw) {
  try {
    return JSON.parse(raw.replace(/\\U([0-9a-fA-F]{8})/g, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/\\e/g, '\\u001b'));
  } catch {
    throw new ConfigSyntaxError('Texto entre comillas con un escape que no se entiende');
  }
}

function closing(s, from) {
  const q = s[from];
  for (let i = from + 1; i < s.length; i++) {
    if (q === '"' && s[i] === '\\') i++;
    else if (s[i] === q) return i;
  }
  return -1;
}

/** "a.b.'c d'" → ['a', 'b', 'c d'] */
function dotted(s, n) {
  const parts = [];
  let i = 0;
  const bad = () => new ConfigSyntaxError(`No se entiende el nombre de la línea ${n + 1}`);
  while (i <= s.length) {
    while (s[i] === ' ' || s[i] === '\t') i++;
    if (s[i] === '"' || s[i] === "'") {
      const end = closing(s, i);
      if (end === -1) throw bad();
      parts.push(s[i] === '"' ? unquoteBasic(s.slice(i, end + 1)) : s.slice(i + 1, end));
      i = end + 1;
    } else {
      const m = s.slice(i).match(/^[A-Za-z0-9_-]+/);
      if (!m) throw bad();
      parts.push(m[0]);
      i += m[0].length;
    }
    while (s[i] === ' ' || s[i] === '\t') i++;
    if (i >= s.length) break;
    if (s[i] !== '.') throw bad();
    i++;
  }
  return parts;
}

function scalarOf(raw) {
  if (raw === 'true' || raw === 'false') return { kind: 'scalar', type: 'bool', value: raw === 'true', style: 'plain' };
  if (raw[0] === '"' && raw.length > 1 && closing(raw, 0) === raw.length - 1) return { kind: 'scalar', type: 'string', value: unquoteBasic(raw), style: 'basic' };
  if (raw[0] === "'" && raw.length > 1 && closing(raw, 0) === raw.length - 1) return { kind: 'scalar', type: 'string', value: raw.slice(1, -1), style: 'literal' };
  const num = raw.replace(/_/g, '');
  if (INT.test(raw) && Number.isSafeInteger(Number(num))) return { kind: 'scalar', type: 'int', value: Number(num), style: 'plain' };
  if (FLOAT.test(raw) && Number.isFinite(Number(num))) return { kind: 'scalar', type: 'float', value: Number(num), style: 'plain' };
  return null;
}

/** Elementos de "[a, b]" si todos son valores sueltos y no hay comentarios dentro; si no, null. */
function arrayItems(body) {
  const items = [];
  let start = 0;
  const push = (end) => {
    const raw = body.slice(start, end).trim();
    start = end + 1;
    if (!raw) return true;
    const s = scalarOf(raw);
    if (s) items.push(s);
    return Boolean(s);
  };
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === '"' || c === "'") {
      const end = closing(body, i);
      if (end === -1) return null;
      i = end;
    } else if (c === '[' || c === '{' || c === '#') return null;
    else if (c === ',' && !push(i)) return null;
  }
  return push(body.length) ? items : null;
}

/** @param {string} text */
export function parseToml(text) {
  const lines = splitLines(text.replace(/^\uFEFF/, ' '));
  const root = { kind: 'map', entries: [] };
  let current = root;
  let comment = [];

  /** Baja (o crea) las tablas del camino a partir de `from`. */
  const descend = (from, path, n, note) => {
    let map = from;
    for (const key of path) {
      let e = map.entries.find((x) => x.key === key);
      if (!e) {
        e = { key, node: { kind: 'map', entries: [] }, comment: '' };
        map.entries.push(e);
      }
      if (e.node.kind !== 'map') throw new ConfigSyntaxError(`La línea ${n + 1} repite "${key}" con otro tipo de valor`);
      if (note && key === path.at(-1) && !e.comment) e.comment = note;
      map = e.node;
    }
    return map;
  };

  for (let n = 0; n < lines.length; n++) {
    const line = lines[n];
    const t = line.text.trim();
    if (!t) {
      comment = [];
      continue;
    }
    if (t[0] === '#') {
      comment.push(t.replace(/^#\s?/, ''));
      continue;
    }
    const note = comment.join('\n').trim();
    comment = [];

    if (t.startsWith('[[')) {
      // Lista de tablas: se marca y se salta hasta la siguiente cabecera.
      const m = t.match(/^\[\[(.+?)\]\]\s*(#.*)?$/);
      if (!m) throw new ConfigSyntaxError(`No se entiende la cabecera de la línea ${n + 1}`);
      const path = dotted(m[1], n);
      const parent = descend(root, path.slice(0, -1), n);
      const prev = parent.entries.find((x) => x.key === path.at(-1));
      if (!prev) parent.entries.push({ key: path.at(-1), node: complex('lista de grupos'), comment: note });
      else if (prev.node.kind !== 'complex') throw new ConfigSyntaxError(`La línea ${n + 1} repite "${path.at(-1)}" con otro tipo de valor`);
      while (n + 1 < lines.length && !lines[n + 1].text.trim().startsWith('[')) n++;
      continue;
    }
    if (t[0] === '[') {
      const m = t.match(/^\[(.+?)\]\s*(#.*)?$/);
      if (!m) throw new ConfigSyntaxError(`No se entiende la cabecera de la línea ${n + 1}`);
      current = descend(root, dotted(m[1], n), n, note);
      continue;
    }

    // clave = valor
    let eq = -1;
    for (let i = 0; i < line.text.length; i++) {
      const c = line.text[i];
      if (c === '"' || c === "'") {
        const end = closing(line.text, i);
        if (end === -1) break;
        i = end;
      } else if (c === '=') {
        eq = i;
        break;
      }
    }
    if (eq === -1) throw new ConfigSyntaxError(`No se entiende la línea ${n + 1}`);
    const path = dotted(line.text.slice(0, eq).trim(), n);
    const map = descend(current, path.slice(0, -1), n);
    const entry = { key: path.at(-1), node: null, comment: note };
    map.entries.push(entry);

    let a = eq + 1;
    while (line.text[a] === ' ' || line.text[a] === '\t') a++;
    const rest = line.text.slice(a);
    const at = line.start + a;
    const tailOk = (s) => /^\s*(#.*)?$/.test(s);

    if (rest.startsWith('"""') || rest.startsWith("'''")) {
      const q = rest.slice(0, 3);
      let k = n;
      let from = a + 3;
      while (k < lines.length && lines[k].text.indexOf(q, from) === -1) {
        k++;
        from = 0;
      }
      if (k >= lines.length) throw new ConfigSyntaxError(`El texto que empieza en la línea ${n + 1} no se cierra`);
      n = k;
      entry.node = complex('texto de varias líneas');
    } else if (rest[0] === '"' || rest[0] === "'") {
      const end = closing(rest, 0);
      if (end === -1 || !tailOk(rest.slice(end + 1))) throw new ConfigSyntaxError(`No se entiende el texto de la línea ${n + 1}`);
      entry.node = { ...scalarOf(rest.slice(0, end + 1)), span: [at, at + end + 1] };
    } else if (rest[0] === '[') {
      // La lista puede seguir en varias líneas: se busca su cierre.
      let depth = 0;
      let endPos = -1;
      scan: for (let k = n, col = a; k < lines.length; k++, col = 0) {
        const s = lines[k].text;
        for (let i = col; i < s.length; i++) {
          const c = s[i];
          if (c === '"' || c === "'") {
            const end = closing(s, i);
            if (end === -1) throw new ConfigSyntaxError(`No se entiende el texto de la línea ${k + 1}`);
            i = end;
          } else if (c === '#') break;
          else if (c === '[') depth++;
          else if (c === ']') {
            depth--;
            if (depth === 0) {
              if (!tailOk(s.slice(i + 1))) throw new ConfigSyntaxError(`Hay texto después de la lista de la línea ${k + 1}`);
              endPos = lines[k].start + i + 1;
              n = k;
              break scan;
            }
          }
        }
      }
      if (endPos === -1) throw new ConfigSyntaxError(`La lista que empieza en la línea ${n + 1} no se cierra`);
      const body = text.slice(at + 1, endPos - 1);
      const items = arrayItems(body);
      entry.node = items ? { kind: 'list', nodes: items, span: [at, endPos], style: body.includes('\n') ? 'multi' : 'flow' } : complex('lista con grupos o comentarios dentro');
    } else if (rest[0] === '{') {
      entry.node = complex('grupo en una línea');
    } else {
      const hash = rest.indexOf('#');
      const raw = (hash === -1 ? rest : rest.slice(0, hash)).trimEnd();
      if (!raw) throw new ConfigSyntaxError(`Falta el valor en la línea ${n + 1}`);
      const s = scalarOf(raw);
      entry.node = s ? { ...s, span: [at, at + raw.length] } : complex('fecha o número especial');
    }
  }
  return root;
}

function scalar(v, style, type) {
  if (typeof v === 'string') {
    return style === 'literal' && !/['\x00-\x1f\x7f]/.test(v) ? `'${v}'` : JSON.stringify(v);
  }
  // Forge revisa el tipo: un decimal escrito como entero lo toma por inválido y lo restablece.
  if (typeof v === 'number' && type === 'float' && Number.isInteger(v)) return `${v}.0`;
  return String(v);
}

/** Texto nuevo para el valor de `node`. */
export function encodeToml(node, value, text) {
  if (node.kind !== 'list') return scalar(value, node.style, node.type);
  const type = node.nodes.length && node.nodes.every((x) => x.type === 'float') ? 'float' : null;
  const items = value.map((v) => scalar(v, node.nodes[0]?.style, type));
  if (node.style !== 'multi' || !items.length) return `[${items.join(', ')}]`;
  const eol = eolOf(text);
  const lineStart = text.lastIndexOf('\n', node.span[0]) + 1;
  const base = text.slice(lineStart, node.span[0]).match(/^\s*/)[0];
  const pad = base + (base.includes('\t') ? '\t' : '    ');
  return `[${eol}${items.map((x) => `${pad}${x}`).join(`,${eol}`)}${eol}${base}]`;
}
