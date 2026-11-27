/**
 * MiniMessage (el formato de texto de Adventure que usa MiniMOTD) → segmentos con estilo, para la
 * vista previa del MOTD avanzado. Cubre lo que sirve en la lista de servidores: colores con nombre
 * y hex, degradados, arcoíris, negrita/cursiva/subrayado/tachado/mágico, <reset> y los marcadores
 * <online_players> y <max_players>. Las etiquetas que no conoce se muestran tal cual, igual que
 * hace MiniMessage.
 */

export const MINI_COLORS = {
  black: { hex: '#000000', name: 'Negro' },
  dark_blue: { hex: '#0000AA', name: 'Azul oscuro' },
  dark_green: { hex: '#00AA00', name: 'Verde oscuro' },
  dark_aqua: { hex: '#00AAAA', name: 'Aguamarina oscuro' },
  dark_red: { hex: '#AA0000', name: 'Rojo oscuro' },
  dark_purple: { hex: '#AA00AA', name: 'Morado' },
  gold: { hex: '#FFAA00', name: 'Dorado' },
  gray: { hex: '#AAAAAA', name: 'Gris' },
  dark_gray: { hex: '#555555', name: 'Gris oscuro' },
  blue: { hex: '#5555FF', name: 'Azul' },
  green: { hex: '#55FF55', name: 'Verde' },
  aqua: { hex: '#55FFFF', name: 'Aguamarina' },
  red: { hex: '#FF5555', name: 'Rojo' },
  light_purple: { hex: '#FF55FF', name: 'Rosa' },
  yellow: { hex: '#FFFF55', name: 'Amarillo' },
  white: { hex: '#FFFFFF', name: 'Blanco' },
};

const COLOR_ALIASES = { grey: 'gray', dark_grey: 'dark_gray' };
const DECORATIONS = {
  bold: 'bold',
  b: 'bold',
  italic: 'italic',
  i: 'italic',
  em: 'italic',
  underlined: 'underline',
  u: 'underline',
  strikethrough: 'strike',
  st: 'strike',
  obfuscated: 'obf',
  obf: 'obf',
};
// Etiquetas reales de MiniMessage que no cambian cómo se ve el texto en la lista de servidores.
const NO_OP = new Set(['hover', 'click', 'insert', 'insertion', 'font', 'shadow']);

/** "red", "#ff0000" o "dark_grey" → "#RRGGBB", o null. */
export function miniColor(value) {
  const v = String(value || '').toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(v)) return v.toUpperCase();
  return MINI_COLORS[COLOR_ALIASES[v] || v]?.hex || null;
}

const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const hexOf = (c) =>
  `#${c
    .map((x) =>
      Math.round(Math.min(255, Math.max(0, x)))
        .toString(16)
        .padStart(2, '0')
    )
    .join('')}`.toUpperCase();

function hsv(h) {
  const f = (n) => {
    const k = (n + h * 6) % 6;
    return 255 * (1 - Math.max(0, Math.min(k, 4 - k, 1)));
  };
  return [f(5), f(3), f(1)];
}

/** Color de la letra `i` de `n` en un degradado entre varios colores. */
export function gradientAt(colors, i, n) {
  if (colors.length === 1 || n <= 1) return colors[0];
  const t = (i / (n - 1)) * (colors.length - 1);
  const k = Math.min(Math.floor(t), colors.length - 2);
  const a = rgb(colors[k]);
  const b = rgb(colors[k + 1]);
  return hexOf(a.map((x, j) => x + (b[j] - x) * (t - k)));
}

/** Interpreta lo de adentro de <…>. Devuelve null si no es una etiqueta conocida. */
function readTag(body) {
  const [rawName, ...args] = body.split(':');
  const negated = rawName.startsWith('!');
  const name = (negated ? rawName.slice(1) : rawName).toLowerCase();
  if (!negated && miniColor(name)) return { name: COLOR_ALIASES[name] || name, set: { color: miniColor(name) } };
  if (!negated && (name === 'color' || name === 'colour' || name === 'c') && miniColor(args[0])) return { name: 'color', set: { color: miniColor(args[0]) } };
  if (DECORATIONS[name]) return { name: DECORATIONS[name], set: { [DECORATIONS[name]]: !negated && args[0] !== 'false' } };
  if (negated) return null;
  if (name === 'gradient' || name === 'transition') {
    const colors = args.map(miniColor).filter(Boolean);
    return { name, colors: colors.length ? colors : ['#FFFFFF', '#000000'], single: name === 'transition' };
  }
  if (name === 'rainbow') {
    const reverse = (args[0] || '').startsWith('!');
    return { name, rainbow: true, reverse, phase: Number((args[0] || '').replace('!', '')) || 0 };
  }
  if (name === 'reset') return { name, reset: true };
  if (name === 'newline' || name === 'br') return { name, text: ' ' };
  if (NO_OP.has(name)) return { name, set: {} };
  return null;
}

/** Posición del > que cierra la etiqueta que empieza en `from` (los > entre comillas no cuentan). */
function tagEnd(text, from) {
  let quote = null;
  for (let i = from + 1; i < text.length; i++) {
    const c = text[i];
    if (quote) quote = c === quote ? null : quote;
    else if (c === '"' || c === "'") quote = c;
    else if (c === '>') return i;
    else if (c === '<') return -1;
  }
  return -1;
}

/** Nombre con el que se cierra una etiqueta: </b> cierra <bold>, </c> cierra <color:…>. */
function closeName(body) {
  const name = body.split(':')[0].toLowerCase();
  if (name === 'colour' || name === 'c') return 'color';
  return DECORATIONS[name] || COLOR_ALIASES[name] || name;
}

/**
 * "<gradient:red:blue>Hola</gradient> <b>mundo" → [{ text, color, bold, italic, underline, strike, obf }]
 * `values` reemplaza <online_players> y <max_players>.
 */
export function parseMini(input, { online = 0, max = 20, color = '#AAAAAA' } = {}) {
  const text = String(input ?? '');
  const placeholders = { online_players: String(online), max_players: String(max) };
  const root = { children: [] };
  let stack = [root];
  let buf = '';
  const flush = () => {
    if (buf) stack.at(-1).children.push(buf);
    buf = '';
  };

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\\' && (text[i + 1] === '<' || text[i + 1] === '\\')) {
      buf += text[++i];
      continue;
    }
    const end = ch === '<' ? tagEnd(text, i) : -1;
    const body = end === -1 ? '' : text.slice(i + 1, end);
    if (!body || /[<\s]/.test(body.replace(/'[^']*'|"[^"]*"/g, ''))) {
      buf += ch;
      continue;
    }
    if (placeholders[body.toLowerCase()] !== undefined) {
      buf += placeholders[body.toLowerCase()];
      i = end;
      continue;
    }
    if (body[0] === '/') {
      const name = closeName(body.slice(1));
      const at = stack.findLastIndex((n) => n.tag?.name === name);
      if (at > 0) {
        flush();
        stack = stack.slice(0, at);
        i = end;
      } else buf += ch;
      continue;
    }
    const tag = readTag(body);
    if (!tag) {
      buf += ch;
      continue;
    }
    i = end;
    if (tag.text) {
      buf += tag.text;
      continue;
    }
    flush();
    if (tag.reset) {
      stack = [root];
      continue;
    }
    const node = { tag, children: [] };
    stack.at(-1).children.push(node);
    stack.push(node);
  }
  flush();

  const count = (node) => node.children.reduce((n, c) => n + (typeof c === 'string' ? [...c].length : count(c)), 0);
  const out = [];
  const push = (seg) => {
    const last = out.at(-1);
    const same = last && ['color', 'bold', 'italic', 'underline', 'strike', 'obf'].every((k) => (last[k] || false) === (seg[k] || false));
    if (same) last.text += seg.text;
    else out.push(seg);
  };
  /** `painters` son los degradados abiertos; el último pinta salvo que haya un color fijo más adentro. */
  const walk = (node, style, painters, painter) => {
    for (const child of node.children) {
      if (typeof child === 'string') {
        if (!painter) {
          for (const p of painters) p.i += [...child].length;
          push({ text: child, ...style });
          continue;
        }
        for (const letter of child) {
          push({ text: letter, ...style, color: painter.at(painter.i) });
          for (const p of painters) p.i++;
        }
        continue;
      }
      const t = child.tag;
      if (t.set) {
        walk(child, { ...style, ...t.set }, painters, t.set.color ? null : painter);
        continue;
      }
      const n = count(child);
      const mine = {
        i: 0,
        at: t.rainbow ? (i) => hexOf(hsv(((((t.reverse ? n - 1 - i : i) / Math.max(n, 1) + t.phase / 10) % 1) + 1) % 1)) : t.single ? () => t.colors[0] : (i) => gradientAt(t.colors, i, n),
      };
      walk(child, style, [...painters, mine], mine);
    }
  };
  walk(root, { color }, [], null);
  return out;
}

/** Texto visible, sin etiquetas. */
export const plainMini = (input, values) =>
  parseMini(input, values)
    .map((s) => s.text)
    .join('');

/** Envuelve un tramo del texto con una etiqueta; sin selección, la deja abierta en el cursor. */
export function wrapMini(text, start, end, open, close) {
  if (start === end) return { text: `${text.slice(0, start)}${open}${text.slice(end)}`, caret: start + open.length };
  return { text: `${text.slice(0, start)}${open}${text.slice(start, end)}${close}${text.slice(end)}`, caret: end + open.length + close.length };
}
