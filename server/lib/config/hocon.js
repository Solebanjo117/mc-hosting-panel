// @ts-check
import { ConfigSyntaxError, complex, numberType } from './model.js';

/**
 * Lector de HOCON (los .conf de Configurate: MiniMOTD, Sponge…) que también lee JSON, con o sin
 * comentarios. Guarda en qué posición del texto está cada valor para poder cambiar solo ese valor
 * y dejar intacto todo lo demás (comentarios, orden, espacios).
 *
 * No resuelve lo que hace especial a HOCON (sustituciones ${…}, include, +=, concatenaciones): esos
 * valores salen como "complex" y el formulario los muestra sin dejar editarlos.
 */

const DELIMS = new Set([',', '}', ']', '\n']);

/** @param {string} text */
export function parseHocon(text) {
  let i = 0;
  const n = text.length;
  const fail = (msg) => {
    throw new ConfigSyntaxError(`${msg} (línea ${text.slice(0, i).split('\n').length})`);
  };
  const commentAt = (p) => text[p] === '#' || (text[p] === '/' && text[p + 1] === '/');

  /** Salta espacios, comas y comentarios. Devuelve los comentarios pegados a lo que sigue. */
  function trivia() {
    let comments = [];
    let newlines = 0;
    while (i < n) {
      const c = text[i];
      if (c === '\n') {
        newlines++;
        if (newlines >= 2) comments = []; // una línea en blanco separa el comentario de la clave
        i++;
      } else if (c === ' ' || c === '\t' || c === '\r' || c === ',' || c === '\uFEFF') {
        i++;
      } else if (commentAt(i)) {
        const end = text.indexOf('\n', i);
        const stop = end === -1 ? n : end;
        comments.push(
          text
            .slice(i, stop)
            .replace(/^(#|\/\/)\s?/, '')
            .trimEnd()
        );
        i = stop;
        newlines = 0;
      } else if (c === '/' && text[i + 1] === '*') {
        const end = text.indexOf('*/', i + 2);
        if (end === -1) fail('Comentario sin cerrar');
        i = end + 2;
        comments = [];
      } else break;
    }
    return comments.join('\n').trim();
  }

  const inlineSpace = () => {
    while (i < n && (text[i] === ' ' || text[i] === '\t' || text[i] === '\r')) i++;
  };

  function quoted() {
    const start = i;
    i++;
    while (i < n && text[i] !== '"') {
      if (text[i] === '\n') fail('Texto entre comillas sin cerrar');
      i += text[i] === '\\' ? 2 : 1;
    }
    if (i >= n) fail('Texto entre comillas sin cerrar');
    i++;
    try {
      return { value: JSON.parse(text.slice(start, i)), span: [start, i] };
    } catch {
      return fail('Texto entre comillas con un escape que no se entiende');
    }
  }

  function key() {
    if (text[i] === '"') return String(quoted().value);
    const start = i;
    while (i < n && !/[\s:={}[\],#"]/.test(text[i]) && !(text[i] === '+' && text[i + 1] === '=')) i++;
    if (i === start) fail('Se esperaba el nombre de una opción');
    return text.slice(start, i);
  }

  /** Lo que queda del valor hasta el final de línea, coma o cierre. */
  function restOfValue(start) {
    while (i < n && !DELIMS.has(text[i]) && !commentAt(i)) {
      // Una sustitución ${a.b} lleva su propia llave de cierre.
      const close = text[i] === '$' && text[i + 1] === '{' ? text.indexOf('}', i) : -1;
      i = close === -1 ? i + 1 : close + 1;
    }
    let end = i;
    while (end > start && /\s/.test(text[end - 1])) end--;
    i = end;
    return text.slice(start, end);
  }

  /** Después de un valor cerrado (comillas, llaves) no debe venir nada más en la línea. */
  function closed(node, start) {
    const save = i;
    inlineSpace();
    if (i >= n || DELIMS.has(text[i]) || commentAt(i)) {
      i = save;
      return node;
    }
    restOfValue(start); // "a" b, {…} {…}: concatenación de HOCON
    return complex('valor combinado');
  }

  function value() {
    const start = i;
    const c = text[i];
    if (c === '{') {
      i++;
      return closed({ kind: 'map', entries: members(true) }, start);
    }
    if (c === '[') {
      i++;
      const nodes = [];
      for (;;) {
        trivia();
        if (i >= n) fail('Lista sin cerrar');
        if (text[i] === ']') break;
        nodes.push(value());
      }
      i++;
      return closed({ kind: 'list', nodes, span: [start, i], style: text.slice(start, i).includes('\n') ? 'multi' : 'flow' }, start);
    }
    if (text.startsWith('"""', i)) {
      let end = text.indexOf('"""', i + 3);
      if (end === -1) fail('Texto de varias líneas sin cerrar');
      while (text[end + 3] === '"') end++;
      i = end + 3;
      return closed(complex('texto de varias líneas'), start);
    }
    if (c === '"') {
      const q = quoted();
      return closed({ kind: 'scalar', type: 'string', value: q.value, span: q.span, style: 'quoted' }, start);
    }
    const raw = restOfValue(start);
    if (!raw) fail('Falta el valor');
    if (raw.includes('${') || raw.includes('"') || raw.startsWith("'") || /^include\b/.test(raw)) return complex('valor calculado');
    const span = [start, i];
    if (raw === 'true' || raw === 'false') return { kind: 'scalar', type: 'bool', value: raw === 'true', span, style: 'plain' };
    if (raw === 'null') return { kind: 'scalar', type: 'null', value: null, span, style: 'plain' };
    const num = numberType(raw);
    if (num) return { kind: 'scalar', type: num, value: Number(raw), span, style: 'plain' };
    return { kind: 'scalar', type: 'string', value: raw, span, style: 'plain' };
  }

  function members(braced) {
    const entries = [];
    for (;;) {
      const comment = trivia();
      if (i >= n) {
        if (braced) fail('Falta cerrar una llave }');
        break;
      }
      if (text[i] === '}') {
        if (!braced) fail('Hay una llave } de más');
        i++;
        break;
      }
      const k = key();
      inlineSpace();
      let special = false;
      if (text[i] === '+' && text[i + 1] === '=') {
        i += 2;
        special = true;
      } else if (text[i] === ':' || text[i] === '=') i++;
      else if (text[i] !== '{') fail(`Después de "${k}" se esperaba = o :`);
      while (i < n && /\s/.test(text[i])) i++;
      if (i >= n) fail(`Falta el valor de "${k}"`);
      const node = value();
      entries.push({ key: k, node: special ? complex('valor que se suma a otro') : node, comment });
    }
    return entries;
  }

  trivia();
  if (text[i] === '[') fail('El archivo es una lista, no un grupo de opciones');
  let root;
  if (text[i] === '{') {
    i++;
    root = { kind: 'map', entries: members(true) };
    trivia();
    if (i < n) fail('Hay texto después del cierre');
  } else {
    i = 0; // los comentarios de arriba pueden ser de la primera opción
    root = { kind: 'map', entries: members(false) };
  }
  return root;
}

/** Árbol → valor de JavaScript (lo que no se entiende queda como undefined). */
export function toJs(node) {
  if (!node) return undefined;
  if (node.kind === 'map') {
    const out = {};
    for (const e of node.entries) out[e.key] = toJs(e.node);
    return out;
  }
  if (node.kind === 'list') return node.nodes.map(toJs);
  if (node.kind === 'scalar') return node.value;
  return undefined;
}

const scalar = (v) => (typeof v === 'string' ? JSON.stringify(v) : String(v));

/** Texto nuevo para el valor de `node`. */
export function encodeHocon(node, value, text) {
  if (node.kind !== 'list') return scalar(value);
  if (!value.length) return '[]';
  if (node.style !== 'multi' || !node.nodes.length) return `[${value.map(scalar).join(', ')}]`;
  // Lista de varias líneas: un elemento por línea con la misma sangría que tenía.
  const first = node.nodes[0].span[0];
  const lineStart = text.lastIndexOf('\n', first - 1) + 1;
  const indent = /^\s*$/.test(text.slice(lineStart, first)) ? text.slice(lineStart, first) : '    ';
  const close = text.lastIndexOf('\n', node.span[1] - 1) + 1;
  const closeIndent = text.slice(close, node.span[1] - 1).match(/^\s*/)[0];
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  return `[${eol}${value.map((v) => `${indent}${scalar(v)}`).join(`,${eol}`)}${eol}${closeIndent}]`;
}
