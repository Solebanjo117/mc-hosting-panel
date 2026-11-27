// @ts-check
import { ConfigSyntaxError, complex, eolOf, splitLines } from './model.js';

/**
 * Lector de YAML para los config.yml de plugins. No es un YAML completo: entiende lo que esos
 * archivos usan casi siempre (grupos por sangría, valores sueltos, listas de valores) y marca como
 * "complex" lo demás (listas de grupos, textos de varias líneas, alias). Si encuentra una estructura
 * que no sabe leer, lanza ConfigSyntaxError y el panel ofrece abrir el archivo como texto.
 *
 * Los plugins de Bukkit leen YAML 1.1: yes/no/on/off también son verdadero/falso.
 */

const BOOL = /^(true|false|yes|no|on|off)$/i;
const TRUE = /^(true|yes|on)$/i;
const NULL = /^(null|~)$/i;
const INT = /^[-+]?(0|[1-9]\d*)$/;
const FLOAT = /^[-+]?(\d+\.\d*|\.\d+|\d+(\.\d*)?[eE][-+]?\d+)$/;

function plainType(raw) {
  if (BOOL.test(raw)) return { type: 'bool', value: TRUE.test(raw) };
  if (NULL.test(raw)) return { type: 'null', value: null };
  if (INT.test(raw) && Number.isSafeInteger(Number(raw))) return { type: 'int', value: Number(raw) };
  if (FLOAT.test(raw) && Number.isFinite(Number(raw))) return { type: 'float', value: Number(raw) };
  return { type: 'string', value: raw };
}

const ESCAPES = { 0: '\0', a: '\x07', b: '\b', t: '\t', n: '\n', v: '\v', f: '\f', r: '\r', e: '\x1b', ' ': ' ', '"': '"', '/': '/', '\\': '\\', N: '\x85', _: '\xa0' };

function unquoteDouble(body) {
  let out = '';
  for (let i = 0; i < body.length; i++) {
    if (body[i] !== '\\') {
      out += body[i];
      continue;
    }
    const c = body[++i];
    const hex = { x: 2, u: 4, U: 8 }[c];
    if (hex) {
      const code = parseInt(body.slice(i + 1, i + 1 + hex), 16);
      if (Number.isNaN(code)) throw new ConfigSyntaxError('Escape \\ no válido en un texto entre comillas');
      out += String.fromCodePoint(code);
      i += hex;
    } else if (c in ESCAPES) out += ESCAPES[c];
    else throw new ConfigSyntaxError('Escape \\ no válido en un texto entre comillas');
  }
  return out;
}

/** Índice de la comilla que cierra el texto que empieza en `from`, o -1. */
function closingQuote(s, from) {
  const q = s[from];
  for (let i = from + 1; i < s.length; i++) {
    if (q === '"' && s[i] === '\\') i++;
    else if (s[i] === q) {
      if (q === "'" && s[i + 1] === "'") i++;
      else return i;
    }
  }
  return -1;
}

const onlyComment = (s) => /^\s*(#.*)?$/.test(s);

/**
 * Valor que va después de "clave:" o "- " en la misma línea.
 * `s` es el resto de la línea y `base` su posición en el archivo.
 */
function inlineValue(s, base) {
  let a = 0;
  while (s[a] === ' ') a++;
  if (a >= s.length || s[a] === '#') return { kind: 'empty', comment: s[a] === '#' };
  // Ancla (&nombre): no cambia el valor, se salta.
  const anchor = s.slice(a).match(/^&\S+(\s+|$)/);
  if (anchor) {
    a += anchor[0].length;
    if (a >= s.length || s[a] === '#') return { kind: 'empty', comment: true };
  }
  const c = s[a];
  if (c === '"' || c === "'") {
    const end = closingQuote(s, a);
    if (end === -1) throw new ConfigSyntaxError('Hay un texto entre comillas que sigue en otra línea');
    if (!onlyComment(s.slice(end + 1))) throw new ConfigSyntaxError('Hay texto después de unas comillas');
    const body = s.slice(a + 1, end);
    const value = c === '"' ? unquoteDouble(body) : body.replace(/''/g, "'");
    return { kind: 'scalar', type: 'string', value, span: [base + a, base + end + 1], style: c === '"' ? 'double' : 'single', comment: s.slice(end + 1).trim() !== '' };
  }
  if (c === '[' || c === '{') {
    let depth = 0;
    let end = -1;
    for (let i = a; i < s.length; i++) {
      if (s[i] === '"' || s[i] === "'") {
        const q = closingQuote(s, i);
        if (q === -1) break;
        i = q;
      } else if (s[i] === '[' || s[i] === '{') depth++;
      else if (s[i] === ']' || s[i] === '}') {
        depth--;
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }
    if (end === -1) throw new ConfigSyntaxError('Hay una lista [ ] o un grupo { } que sigue en otra línea');
    if (!onlyComment(s.slice(end + 1))) throw new ConfigSyntaxError('Hay texto después de un cierre ] o }');
    return { kind: 'flow', open: c, inner: s.slice(a + 1, end), span: [base + a, base + end + 1] };
  }
  const hash = s.slice(a).search(/\s#/);
  const raw = (hash === -1 ? s.slice(a) : s.slice(a, a + hash)).trimEnd();
  const span = [base + a, base + a + raw.length];
  if (/^[|>]([+-]?\d?|\d?[+-]?)$/.test(raw)) return { kind: 'block' };
  if (c === '*' || c === '!' || c === '%' || c === '@' || c === '`') return { kind: 'special', span };
  return { kind: 'scalar', ...plainType(raw), span, style: 'plain', comment: hash !== -1 };
}

/** Elementos de una lista en línea [a, b]; null si alguno no es un valor suelto. */
function flowItems(inner) {
  const items = [];
  let start = 0;
  const push = (end) => {
    const raw = inner.slice(start, end).trim();
    start = end + 1;
    if (!raw) return true;
    if (raw[0] === '"' || raw[0] === "'") {
      if (closingQuote(raw, 0) !== raw.length - 1) return false;
      items.push({ kind: 'scalar', type: 'string', value: raw[0] === '"' ? unquoteDouble(raw.slice(1, -1)) : raw.slice(1, -1).replace(/''/g, "'") });
      return true;
    }
    if (/^[[{&*!|>]/.test(raw) || /:(\s|$)/.test(raw)) return false;
    items.push({ kind: 'scalar', ...plainType(raw) });
    return true;
  };
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (ch === '"' || ch === "'") {
      const q = closingQuote(inner, i);
      if (q === -1) return null;
      i = q;
    } else if (ch === '[' || ch === '{') return null;
    else if (ch === ',' && !push(i)) return null;
  }
  return push(inner.length) ? items : null;
}

/** @param {string} text */
export function parseYaml(text) {
  const lines = splitLines(text.replace(/^\uFEFF/, ' '));
  const root = { kind: 'map', entries: [] };
  const stack = [{ indent: -1, map: root }];
  let comment = [];
  let started = false;

  const blank = (l) => l.text.trim() === '';
  const isComment = (l) => l.text.trimStart().startsWith('#');
  const indentOf = (l, n) => {
    const m = l.text.match(/^[ \t]*/)[0];
    if (m.includes('\t')) throw new ConfigSyntaxError(`La línea ${n + 1} usa tabuladores para la sangría`);
    return m.length;
  };
  const nextReal = (from) => {
    for (let k = from; k < lines.length; k++) if (!blank(lines[k]) && !isComment(lines[k])) return k;
    return -1;
  };
  const isItem = (c) => c === '-' || c.startsWith('- ');

  /** Consume desde `from` todo lo que esté más adentro que `indent`; devuelve la última línea. */
  const skipDeeper = (from, indent) => {
    let last = from - 1;
    for (let k = from; k < lines.length; k++) {
      if (blank(lines[k]) || isComment(lines[k])) continue;
      if (indentOf(lines[k], k) <= indent) break;
      last = k;
    }
    return last;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (blank(line)) {
      comment = [];
      continue;
    }
    if (isComment(line)) {
      comment.push(line.text.trim().replace(/^#\s?/, ''));
      continue;
    }
    if (/^---(\s|$)/.test(line.text)) {
      if (started || !onlyComment(line.text.slice(3))) throw new ConfigSyntaxError('El archivo tiene varios documentos (---)');
      continue;
    }
    if (/^\.\.\.\s*$/.test(line.text)) continue;
    started = true;
    const indent = indentOf(line, i);
    const content = line.text.slice(indent);
    if (isItem(content)) throw new ConfigSyntaxError(`La línea ${i + 1} es un elemento de lista fuera de lugar`);
    if (content.startsWith('? ')) throw new ConfigSyntaxError('El archivo usa claves compuestas (?)');

    // Clave.
    let key;
    let after; // posición, dentro de content, justo después de los dos puntos
    if (content[0] === '"' || content[0] === "'") {
      const end = closingQuote(content, 0);
      const m = end === -1 ? null : content.slice(end + 1).match(/^\s*:(\s|$)/);
      if (!m) throw new ConfigSyntaxError(`No se entiende la línea ${i + 1}`);
      key = content[0] === '"' ? unquoteDouble(content.slice(1, end)) : content.slice(1, end).replace(/''/g, "'");
      after = end + 1 + m[0].trimEnd().length;
    } else {
      const m = content.match(/:(\s|$)/);
      if (!m || m.index === 0) throw new ConfigSyntaxError(`No se entiende la línea ${i + 1} (¿un texto de varias líneas?)`);
      key = content.slice(0, m.index).trimEnd();
      after = m.index + 1;
    }

    while (stack.at(-1).indent >= indent) stack.pop();
    const parent = stack.at(-1).map;
    const entry = { key, node: null, comment: comment.join('\n').trim() };
    comment = [];
    parent.entries.push(entry);

    const base = line.start + indent + after;
    const v = inlineValue(content.slice(after), base);

    if (v.kind === 'scalar') {
      entry.node = { kind: 'scalar', type: v.type, value: v.value, span: v.span, style: v.style };
    } else if (v.kind === 'special') {
      entry.node = complex(key === '<<' ? 'copia de otro grupo' : 'referencia a otro valor');
    } else if (v.kind === 'block') {
      i = skipDeeper(i + 1, indent);
      entry.node = complex('texto de varias líneas');
    } else if (v.kind === 'flow') {
      if (v.open === '{') entry.node = v.inner.trim() ? complex('grupo en una línea') : { kind: 'map', entries: [] };
      else {
        const items = flowItems(v.inner);
        entry.node = items ? { kind: 'list', nodes: items, span: v.span, style: 'flow' } : complex('lista con grupos dentro');
      }
    } else {
      // Sin valor en la línea: lo que sigue decide si es grupo, lista o vacío.
      const j = nextReal(i + 1);
      const jIndent = j === -1 ? -1 : indentOf(lines[j], j);
      const jContent = j === -1 ? '' : lines[j].text.slice(jIndent);
      if (j !== -1 && isItem(jContent) && jIndent >= indent) {
        // Lista en bloque. Es editable solo si cada elemento es un valor suelto en su línea.
        let simple = j === i + 1 && !v.comment;
        const items = [];
        let last = j;
        for (let k = j; k < lines.length; k++) {
          if (blank(lines[k]) || isComment(lines[k])) {
            const m = nextReal(k);
            if (m === -1) break;
            const mi = indentOf(lines[m], m);
            if (mi < jIndent || (mi === jIndent && !isItem(lines[m].text.slice(mi)))) break;
            simple = false;
            k = m - 1;
            continue;
          }
          const ki = indentOf(lines[k], k);
          const kc = lines[k].text.slice(ki);
          if (ki < jIndent || (ki === jIndent && !isItem(kc))) break;
          last = k;
          if (ki > jIndent) {
            simple = false;
            continue;
          }
          if (!simple) continue;
          let item = null;
          try {
            item = inlineValue(kc.slice(1), 0);
          } catch {
            /* elemento que no se entiende: la lista no se edita */
          }
          if (!item || item.kind !== 'scalar' || item.comment || (item.style === 'plain' && (/:(\s|$)/.test(String(kc.slice(1))) || /^- /.test(kc.slice(1).trim())))) simple = false;
          else items.push({ kind: 'scalar', type: item.type, value: item.value, style: item.style });
        }
        const end = lines[last].start + lines[last].text.length;
        entry.node = simple ? { kind: 'list', nodes: items, span: [line.start + indent + after, end], style: 'block', indent: jIndent } : complex('lista con grupos dentro');
        i = last;
      } else if (j !== -1 && jIndent > indent) {
        entry.node = { kind: 'map', entries: [] };
        stack.push({ indent, map: entry.node });
      } else {
        entry.node = { kind: 'scalar', type: 'null', value: null, span: [base, base], style: 'empty' };
      }
    }
  }
  return root;
}

const SAFE_START = /^[^\s\-?:,[\]{}#&*!|>'"%@`]/;

function safePlain(s, flow) {
  if (!s || s !== s.trim() || !SAFE_START.test(s)) return false;
  if (/[\n\r\t]/.test(s) || /:(\s|$)/.test(s) || /\s#/.test(s)) return false;
  if (flow && /[,[\]{}]/.test(s)) return false;
  return plainType(s).type === 'string';
}

function encodeString(s, style, flow = false) {
  const needsDouble = /[\x00-\x1f\x7f\x85\u2028\u2029]/.test(s);
  if (style === 'double' || needsDouble) return JSON.stringify(s);
  if (style === 'single') return `'${s.replace(/'/g, "''")}'`;
  return safePlain(s, flow) ? s : `'${s.replace(/'/g, "''")}'`;
}

const encodeScalar = (value, style, flow) => (typeof value === 'string' ? encodeString(value, style, flow) : String(value));

/** Texto nuevo para el valor de `node`. */
export function encodeYaml(node, value, text) {
  if (node.kind === 'list') {
    if (node.style === 'flow') return `[${value.map((v) => encodeScalar(v, 'plain', true)).join(', ')}]`;
    if (!value.length) return ' []';
    const eol = eolOf(text);
    const pad = ' '.repeat(node.indent);
    // Si la lista ya usaba comillas, los elementos nuevos llevan las mismas.
    const first = node.nodes[0]?.style;
    const style = first && first !== 'plain' && node.nodes.every((x) => x.style === first) ? first : 'plain';
    return eol + value.map((v) => `${pad}- ${encodeScalar(v, style)}`).join(eol);
  }
  const out = encodeScalar(value, node.style === 'empty' ? 'plain' : node.style);
  return node.style === 'empty' ? ` ${out}` : out;
}
