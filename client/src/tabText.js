/**
 * Texto con el formato del plugin TAB → segmentos con estilo, para las vistas previas:
 * códigos & (y §), colores hex (&#RRGGBB, #RRGGBB, {#RRGGBB}) y degradados <#RRGGBB>texto</#RRGGBB>.
 */
import { MC_COLORS, MC_FORMATS } from './mcText.js';
import { gradientAt } from './miniMessage.js';

const HEX = '([0-9a-fA-F]{6})';
const GRADIENT_OPEN = new RegExp(`^<#${HEX}>`);
const GRADIENT_CLOSE = new RegExp(`</#${HEX}>`);
const HEX_COLOR = new RegExp(`^(?:&?#${HEX}|\\{#${HEX}\\})`);

/**
 * Cambia %jugador%, %online%… por valores de ejemplo y %animation:x% por su primer cuadro.
 * Lo que no se conoce se deja como está, para que se note que es un dato del servidor.
 */
export function fillPlaceholders(text, values = {}, animations = {}) {
  return String(text ?? '').replace(/%([^%\s]+)%/g, (all, name) => {
    if (name.startsWith('animation:')) return animations[name.slice(10)] !== undefined ? fillPlaceholders(animations[name.slice(10)], values, {}) : all;
    return values[name] !== undefined ? String(values[name]) : all;
  });
}

function walk(text, st, base, out) {
  let buf = '';
  const flush = () => {
    if (buf) out.push({ text: buf, ...st });
    buf = '';
  };
  for (let i = 0; i < text.length; i++) {
    const rest = text.slice(i);
    const open = rest.match(GRADIENT_OPEN);
    if (open) {
      const close = rest.slice(open[0].length).match(GRADIENT_CLOSE);
      if (close) {
        flush();
        const inner = [];
        st = walk(rest.slice(open[0].length, open[0].length + close.index), st, base, inner);
        const total = inner.reduce((n, s) => n + [...s.text].length, 0);
        let at = 0;
        for (const seg of inner) for (const letter of seg.text) out.push({ ...seg, text: letter, color: gradientAt([`#${open[1]}`, `#${close[1]}`], at++, total) });
        i += open[0].length + close.index + close[0].length - 1;
        continue;
      }
    }
    const hex = rest.match(HEX_COLOR);
    if (hex) {
      flush();
      st = { ...base, color: `#${(hex[1] || hex[2]).toUpperCase()}` };
      i += hex[0].length - 1;
      continue;
    }
    const code = (text[i] === '&' || text[i] === '§') && i + 1 < text.length ? text[i + 1].toLowerCase() : null;
    if (code && MC_COLORS[code]) {
      flush();
      st = { ...base, color: MC_COLORS[code].hex }; // un color nuevo quita negrita, cursiva…
      i++;
    } else if (code && MC_FORMATS[code]) {
      flush();
      st = code === 'r' ? { ...base } : { ...st, [MC_FORMATS[code].style]: true };
      i++;
    } else buf += text[i];
  }
  flush();
  return st;
}

/** "&a&lHola <#FF0000>mundo</#0000FF>" → [{ text, color, bold, italic, underline, strike, obf }] */
export function parseTab(text, base = { color: '#FFFFFF' }) {
  const out = [];
  walk(String(text ?? ''), { ...base }, base, out);
  return out;
}
