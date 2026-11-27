import fs from 'node:fs';
import path from 'node:path';
import { serverDir } from '../config.js';
import { getServer, updateServer } from '../db.js';
import { iconFromBase64 } from '../lib/png.js';
import { HttpError } from '../lib/util.js';
import { parseHocon, toJs } from '../lib/config/hocon.js';
import * as market from './marketplace.js';
import { readProperties } from './properties.js';
import { instance, isRunning } from './processManager.js';

/**
 * MOTD avanzado con MiniMOTD (https://github.com/jpenilla/MiniMOTD): varios mensajes que rotan,
 * degradados y colores hex (MiniMessage), un ícono por mensaje y control del contador de jugadores.
 *
 * El panel instala el plugin y escribe su main.conf (HOCON). MiniMOTD lo vuelve a guardar con sus
 * comentarios al cargarlo, así que aquí se lee con un lector de HOCON y se escribe entero.
 * Los cambios se aplican sin reiniciar con "minimotd reload".
 */

const PROJECT = 'minimotd';
/** Carpeta de datos del plugin según el tipo de servidor (no hay MiniMOTD para Forge ni Vanilla). */
const DATA_DIRS = { paper: 'plugins/MiniMOTD', fabric: 'config/MiniMOTD', neoforge: 'config/MiniMOTD' };

export const MAX_MOTDS = 20;
const MAX_LINE = 400;
const ICON_NAME = /^[A-Za-z0-9_-]{1,40}$/;

const COLOR_NAMES = {
  0: 'black',
  1: 'dark_blue',
  2: 'dark_green',
  3: 'dark_aqua',
  4: 'dark_red',
  5: 'dark_purple',
  6: 'gold',
  7: 'gray',
  8: 'dark_gray',
  9: 'blue',
  a: 'green',
  b: 'aqua',
  c: 'red',
  d: 'light_purple',
  e: 'yellow',
  f: 'white',
};
const DECORATIONS = { l: 'bold', o: 'italic', n: 'underlined', m: 'strikethrough', k: 'obfuscated' };

/** "§aHola §lmundo" → "<green>Hola <bold>mundo" (MiniMessage no acepta códigos §). */
export function legacyToMini(text) {
  let out = '';
  let decorated = false;
  const s = String(text ?? '');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    const code = ch === '§' ? s[i + 1]?.toLowerCase() : null;
    if (code && COLOR_NAMES[code]) {
      // En el formato viejo un color nuevo quita negrita, cursiva, etc.
      out += `${decorated ? '<reset>' : ''}<${COLOR_NAMES[code]}>`;
      decorated = false;
      i++;
    } else if (code && DECORATIONS[code]) {
      out += `<${DECORATIONS[code]}>`;
      decorated = true;
      i++;
    } else if (code === 'r') {
      out += '<reset>';
      decorated = false;
      i++;
    } else if (ch === '§') {
      /* un § suelto no se puede escribir en MiniMessage */
    } else if (ch === '<' || ch === '\\') out += `\\${ch}`;
    else out += ch;
  }
  return out;
}

function requireServer(id) {
  const s = getServer(id);
  if (!s) throw new HttpError(404, 'Servidor no encontrado');
  return s;
}

const dataDir = (server) => (DATA_DIRS[server.type] ? path.join(serverDir(server.id), DATA_DIRS[server.type]) : null);
const configFile = (server) => path.join(dataDir(server), 'main.conf');
const iconsDir = (server) => path.join(dataDir(server), 'icons');

function installedItem(id) {
  return market.listInstalled(id).items.find((i) => i.enabled && (i.projectId === PROJECT || /^minimotd/i.test(i.filename)));
}

/** Instalado con el servidor encendido: el plugin carga al reiniciar. */
function needsRestart(id) {
  const server = getServer(id);
  const startedAt = isRunning(id) ? Date.parse(instance(id).startedAt || 0) : null;
  return Boolean(startedAt && server?.motdInstalledAt && Date.parse(server.motdInstalledAt) > startedAt);
}

const loaded = (id) => isRunning(id) && instance(id).status === 'running' && !needsRestart(id);

// --- Configuración -----------------------------------------------------------------

/** Lo que el servidor mostraría sin el plugin, ya en MiniMessage. */
function fromProperties(id) {
  const props = readProperties(id);
  const [a = '', b = ''] = String(props.motd ?? 'A Minecraft Server').split('\n');
  return {
    motdEnabled: true,
    iconEnabled: false,
    motds: [{ line1: legacyToMini(a), line2: legacyToMini(b), icon: 'random' }],
    players: { maxEnabled: false, max: Number(props['max-players']) || 20, justXMore: false, x: 3, fakeEnabled: false, fake: '25%', hideCount: false, disableHover: false, allowExceeding: false },
    servers: [],
  };
}

const str = (v, max = MAX_LINE) => (typeof v === 'string' || typeof v === 'number' ? String(v).slice(0, max) : '');
const int = (v, def) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Math.trunc(Number(v)) : def);

/** main.conf leído → el modelo que usa el panel. */
function normalize(js) {
  const p = (js && js['player-count-settings']) || {};
  const fake = p['fake-players'] || {};
  const more = p['just-x-more-settings'] || {};
  return {
    motdEnabled: js['motd-enabled'] !== false,
    iconEnabled: js['icon-enabled'] !== false,
    motds: (Array.isArray(js.motds) ? js.motds : [])
      .filter((m) => m && typeof m === 'object')
      .slice(0, MAX_MOTDS)
      .map((m) => ({ line1: str(m.line1), line2: str(m.line2), icon: str(m.icon, 60) || 'random' })),
    players: {
      maxEnabled: p['max-players-enabled'] !== false,
      max: int(p['max-players'], 69),
      justXMore: more['just-x-more-enabled'] === true,
      x: int(more['x-value'], 3),
      fakeEnabled: fake['fake-players-enabled'] === true,
      fake: str(fake['fake-players'], 40) || '25%',
      hideCount: p['hide-player-count'] === true,
      disableHover: p['disable-player-list-hover'] === true,
      allowExceeding: p['allow-exceeding-maximum'] === true,
    },
    servers: (Array.isArray(p.servers) ? p.servers : []).map((s) => str(s, 80)).filter(Boolean),
  };
}

function readConfig(server) {
  const file = configFile(server);
  if (!fs.existsSync(file)) return { config: fromProperties(server.id), exists: false, error: null };
  try {
    const config = normalize(toJs(parseHocon(fs.readFileSync(file, 'utf8'))) || {});
    if (!config.motds.length) config.motds = fromProperties(server.id).motds;
    return { config, exists: true, error: null };
  } catch (err) {
    return { config: fromProperties(server.id), exists: true, error: `No se pudo leer main.conf (${err.message}). Al guardar se reemplaza.` };
  }
}

const q = (s) => JSON.stringify(String(s));

/** El modelo → main.conf, con las mismas claves que escribe MiniMOTD. */
export function serialize(config) {
  const p = config.players;
  const motds = config.motds.map((m) => `    {\n        icon=${q(m.icon)}\n        line1=${q(m.line1)}\n        line2=${q(m.line2)}\n    }`).join(',\n');
  return `# MiniMOTD Main Configuration
# Lo escribe MC Hosting Panel: edítalo desde Ajustes → Cómo se ve en la lista de servidores.

icon-enabled=${config.iconEnabled}
motd-enabled=${config.motdEnabled}
motds=[
${motds}
]
player-count-settings {
    allow-exceeding-maximum=${p.allowExceeding}
    disable-player-list-hover=${p.disableHover}
    fake-players {
        fake-players=${q(p.fake)}
        fake-players-enabled=${p.fakeEnabled}
    }
    hide-player-count=${p.hideCount}
    just-x-more-settings {
        just-x-more-enabled=${p.justXMore}
        x-value=${p.x}
    }
    max-players=${p.max}
    max-players-enabled=${p.maxEnabled}
    servers=[${config.servers.map(q).join(', ')}]
}
`;
}

/**
 * Los modos del contador falso, igual que los interpreta MiniMOTD:
 * "3" suma, "=42" fija, "7+" mínimo, "3:6" suma al azar en ese rango, "25%" infla.
 */
export function validFake(value) {
  const s = String(value).trim();
  const range = s.match(/^(\d{1,6}):(\d{1,6})$/);
  if (range) return Number(range[2]) > Number(range[1]); // con fin <= inicio el plugin falla en cada ping
  return /^(\d{1,6}|=\d{1,6}|\d{1,6}\+|\d{1,4}(\.\d{1,2})?%)$/.test(s);
}

function listIcons(server) {
  const dir = iconsDir(server);
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith('.png'))
    .map((e) => ({ name: e.name.split('.')[0], at: Math.round(fs.statSync(path.join(dir, e.name)).mtimeMs) }))
    .filter((i) => ICON_NAME.test(i.name))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Revisa lo que manda el navegador; lo que no es válido se rechaza con 400. */
function validate(server, input, current) {
  const bad = (msg) => new HttpError(400, msg);
  if (!input || typeof input !== 'object') throw bad('Faltan los datos del mensaje');
  if (!Array.isArray(input.motds) || !input.motds.length) throw bad('Agrega al menos un mensaje');
  if (input.motds.length > MAX_MOTDS) throw bad(`Máximo ${MAX_MOTDS} mensajes`);
  const icons = new Set(listIcons(server).map((i) => i.name));
  const motds = input.motds.map((m, n) => {
    const lines = [m?.line1, m?.line2].map((l) => (typeof l === 'string' ? l : ''));
    for (const l of lines) {
      if (l.length > MAX_LINE) throw bad(`El mensaje ${n + 1} tiene una línea demasiado larga`);
      if (/[\n\r]/.test(l)) throw bad(`El mensaje ${n + 1} tiene un salto de línea`);
      if (l.includes('§')) throw bad(`El mensaje ${n + 1} usa códigos §. En el modo avanzado los colores se escriben como <green> o <#55ff55>.`);
    }
    const icon = typeof m?.icon === 'string' && m.icon ? m.icon : 'random';
    if (icon !== 'random' && !icons.has(icon)) throw bad(`El ícono "${icon.slice(0, 40)}" del mensaje ${n + 1} ya no existe`);
    return { line1: lines[0], line2: lines[1], icon };
  });
  const p = input.players && typeof input.players === 'object' ? input.players : {};
  const c = current.players;
  const num = (v, def, min, max, what) => {
    if (v === undefined) return def;
    const n = Number(v);
    if (!Number.isInteger(n) || n < min || n > max) throw bad(`${what} debe ser un número entre ${min} y ${max}`);
    return n;
  };
  const flag = (v, def) => (v === undefined ? def : Boolean(v));
  const fake = p.fake === undefined ? c.fake : String(p.fake).trim();
  if (!validFake(fake)) throw bad('El contador falso no es válido (ejemplos: 3, =42, 7+, 3:6, 25%)');
  return {
    motdEnabled: flag(input.motdEnabled, current.motdEnabled),
    iconEnabled: flag(input.iconEnabled, current.iconEnabled),
    motds,
    players: {
      maxEnabled: flag(p.maxEnabled, c.maxEnabled),
      max: num(p.max, c.max, 0, 1_000_000, 'El máximo de jugadores'),
      justXMore: flag(p.justXMore, c.justXMore),
      x: num(p.x, c.x, 0, 100_000, 'Los lugares extra'),
      fakeEnabled: flag(p.fakeEnabled, c.fakeEnabled),
      fake,
      hideCount: flag(p.hideCount, c.hideCount),
      disableHover: flag(p.disableHover, c.disableHover),
      allowExceeding: flag(p.allowExceeding, c.allowExceeding),
    },
    servers: current.servers,
  };
}

// --- Estado, instalación y guardado ------------------------------------------------------

/** ¿El plugin está puesto y su MOTD reemplaza al de server.properties? */
export function isActive(id) {
  const server = getServer(id);
  if (!server || !dataDir(server) || !installedItem(id)) return false;
  const { config, exists } = readConfig(server);
  return exists && config.motdEnabled;
}

const inMaintenance = (server) => Boolean(server.maintenance?.active && server.maintenance.prev?.miniMotd != null);

export function status(id) {
  const server = requireServer(id);
  const supported = Boolean(dataDir(server));
  if (!supported) {
    return {
      supported,
      reason:
        server.type === 'vanilla'
          ? 'Vanilla no admite plugins ni mods. Con un servidor Paper (se juega igual) puedes usar varios mensajes, degradados e íconos.'
          : 'MiniMOTD no tiene versión para Forge. Está disponible en Paper, Fabric y NeoForge.',
      installed: false,
    };
  }
  const item = installedItem(id);
  const { config, exists, error } = readConfig(server);
  const props = readProperties(id);
  return {
    supported,
    reason: null,
    installed: Boolean(item),
    version: item?.versionName || null,
    needsRestart: needsRestart(id),
    running: isRunning(id),
    loaded: Boolean(item) && loaded(id),
    active: Boolean(item) && exists && config.motdEnabled,
    maintenance: inMaintenance(server),
    configError: error,
    config,
    icons: listIcons(server),
    realMaxPlayers: Number(props['max-players']) || 20,
    maxMotds: MAX_MOTDS,
  };
}

export async function install(id) {
  const server = requireServer(id);
  if (!dataDir(server)) throw new HttpError(400, status(id).reason);
  if (server.installState !== 'ready') throw new HttpError(409, 'Espera a que termine la instalación del servidor');
  if (!installedItem(id)) {
    const results = await market.install(id, { source: 'modrinth', projectId: PROJECT });
    const main = results.find((r) => r.projectId === PROJECT || /minimotd/i.test(r.file || ''));
    if (!main || main.error) throw new HttpError(502, main?.error || 'No se pudo instalar MiniMOTD');
    updateServer(id, { motdInstalledAt: new Date().toISOString() });
  }
  // El primer mensaje es el que el servidor ya tenía, para que nada cambie hasta que lo edites.
  if (!fs.existsSync(configFile(server))) write(server, fromProperties(id));
  return status(id);
}

function write(server, config) {
  fs.mkdirSync(dataDir(server), { recursive: true });
  fs.writeFileSync(configFile(server), serialize(config));
}

/**
 * Pide al plugin que vuelva a leer su configuración.
 * 'reloaded' (aplicado), 'failed' (el plugin rechazó el archivo), 'restart' (aún no carga) u 'offline'.
 */
async function reload(id) {
  if (!isRunning(id)) return 'offline';
  if (!loaded(id)) return 'restart';
  const inst = instance(id);
  const answer = /Done reloading configuration|Failed to reload MiniMOTD|Unknown or incomplete command|Unknown command/i;
  let last = '';
  const grab = (line) => answer.test(line) && (last = line);
  inst.lineListeners.add(grab);
  const wait = inst.waitForLine(answer, 8000);
  inst.send('minimotd reload');
  const ok = await wait;
  inst.lineListeners.delete(grab);
  if (!ok || /Unknown/i.test(last)) return 'restart';
  return /Failed/i.test(last) ? 'failed' : 'reloaded';
}

export async function save(id, input) {
  const server = requireServer(id);
  if (!dataDir(server)) throw new HttpError(400, status(id).reason);
  if (!installedItem(id)) throw new HttpError(409, 'Activa primero el MOTD avanzado');
  if (inMaintenance(server)) throw new HttpError(409, 'El servidor está en mantenimiento: termina el mantenimiento para cambiar el mensaje');
  write(server, validate(server, input, readConfig(server).config));
  return { ...status(id), applied: await reload(id) };
}

// --- Íconos ------------------------------------------------------------------------

export function iconPath(id, name) {
  const server = requireServer(id);
  if (!dataDir(server) || !ICON_NAME.test(String(name))) throw new HttpError(404, 'Ícono no encontrado');
  const file = path.join(iconsDir(server), `${name}.png`);
  if (!fs.existsSync(file)) throw new HttpError(404, 'Ícono no encontrado');
  return file;
}

export async function saveIcon(id, name, png) {
  const server = requireServer(id);
  if (!dataDir(server) || !installedItem(id)) throw new HttpError(409, 'Activa primero el MOTD avanzado');
  if (!ICON_NAME.test(String(name)) || name === 'random') throw new HttpError(400, 'El nombre del ícono solo puede llevar letras, números, guiones y guiones bajos');
  const buf = iconFromBase64(png);
  if (!fs.existsSync(path.join(iconsDir(server), `${name}.png`)) && listIcons(server).length >= 30) throw new HttpError(400, 'Máximo 30 íconos');
  fs.mkdirSync(iconsDir(server), { recursive: true });
  fs.writeFileSync(path.join(iconsDir(server), `${name}.png`), buf);
  return { ...status(id), applied: await reload(id) };
}

export async function deleteIcon(id, name) {
  const server = requireServer(id);
  const file = iconPath(id, name);
  const { config, exists } = readConfig(server);
  if (exists && config.motds.some((m) => m.icon === name)) {
    // Los mensajes que lo usaban vuelven a "al azar" para que el plugin no se quede sin ícono.
    write(server, { ...config, motds: config.motds.map((m) => (m.icon === name ? { ...m, icon: 'random' } : m)) });
  }
  fs.rmSync(file, { force: true });
  return { ...status(id), applied: await reload(id) };
}

// --- Mantenimiento y página pública ----------------------------------------------------------

/**
 * Modo mantenimiento: con MiniMOTD activo el aviso de server.properties no se vería, así que se
 * pone como único mensaje. Devuelve el main.conf anterior (para restaurarlo) o null si no aplica.
 */
export async function maintenanceOverride(id, message, until) {
  const server = getServer(id);
  if (!server || !isActive(id)) return null;
  const previous = fs.readFileSync(configFile(server), 'utf8');
  const { config } = readConfig(server);
  const esc = (s) => String(s).replace(/[\\<]/g, '\\$&');
  write(server, { ...config, motds: [{ line1: `<gold>🔧 ${esc(message)}`, line2: until ? `<gray>${esc(until)}` : '', icon: 'random' }] });
  await reload(id);
  return previous;
}

export async function maintenanceRestore(id, previous) {
  const server = getServer(id);
  if (!server || !dataDir(server) || typeof previous !== 'string') return;
  fs.mkdirSync(dataDir(server), { recursive: true });
  fs.writeFileSync(configFile(server), previous);
  await reload(id);
}

/** El mensaje que ve la gente en la lista (el primero, si rotan varios), o null si manda server.properties. */
export function publicMotd(id) {
  const server = getServer(id);
  if (!server || !isActive(id)) return null;
  const m = readConfig(server).config.motds[0];
  return m ? `${m.line1}\n${m.line2}` : null;
}
