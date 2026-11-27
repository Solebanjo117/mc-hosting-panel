import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { serverDir } from '../config.js';
import { getServer } from '../db.js';
import { HttpError, safeJoin } from '../lib/util.js';
import { openZip } from '../lib/zip.js';
import { ConfigSyntaxError, FORMATS, applyChanges, describeConfig, parseConfig } from '../lib/config/index.js';
import * as market from './marketplace.js';
import { readProperties } from './properties.js';
import { instance, isRunning } from './processManager.js';

/**
 * Configuración de cualquier plugin o mod como formulario.
 * El panel encuentra los archivos de configuración de lo que está instalado (la carpeta del plugin
 * en plugins/, o lo que el mod deja en config/), los lee y arma campos según el tipo de cada valor.
 * Al guardar cambia solo esos valores en el texto: los comentarios y el orden no se tocan.
 */

const MAX_BYTES = 512 * 1024;
const MAX_FILES = 200;
const MAX_DEPTH = 4;

/** Comando de consola que recarga la configuración sin reiniciar, para los plugins más usados. */
const RELOAD_COMMANDS = {
  minimotd: 'minimotd reload',
  essentials: 'essentials reload',
  worldguard: 'wg reload',
  luckperms: 'lp reloadconfig',
  geyserspigot: 'geyser reload',
  viaversion: 'viaversion reload',
  bluemap: 'bluemap reload',
  chunky: 'chunky reload',
  coreprotect: 'co reload',
  placeholderapi: 'papi reload',
  multiversecore: 'mv reload',
  discordsrv: 'discordsrv reload',
};

const norm = (s) =>
  String(s || '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');

function requireServer(id) {
  const s = getServer(id);
  if (!s) throw new HttpError(404, 'Servidor no encontrado');
  return s;
}

// --- Qué es cada .jar ------------------------------------------------------------------

const identityCache = new Map(); // ruta -> { stamp, value }

/** Nombre con el que el plugin o mod crea sus archivos (plugin.yml, fabric.mod.json, mods.toml). */
function jarIdentity(file) {
  let stat;
  try {
    stat = fs.statSync(file);
  } catch {
    return null;
  }
  const stamp = `${stat.size}:${stat.mtimeMs}`;
  const hit = identityCache.get(file);
  if (hit?.stamp === stamp) return hit.value;
  let value = null;
  try {
    const zip = openZip(file);
    const text = (name) => zip.read(name)?.toString('utf8') || '';
    const yml = text('plugin.yml') || text('paper-plugin.yml');
    const pluginName = yml.match(/^name:\s*['"]?([^'"\r\n#]+?)['"]?\s*(#.*)?$/m)?.[1]?.trim();
    let modId = null;
    try {
      modId = JSON.parse(text('fabric.mod.json') || '{}').id || null;
    } catch {
      /* fabric.mod.json con algo raro: se prueba con mods.toml */
    }
    modId ||= (text('META-INF/neoforge.mods.toml') || text('META-INF/mods.toml')).match(/^\s*modId\s*=\s*"([^"]+)"/m)?.[1] || null;
    value = pluginName || modId ? { pluginName: pluginName || null, modId } : null;
  } catch {
    /* no es un .jar legible: se buscará por el nombre del archivo */
  }
  if (identityCache.size > 500) identityCache.clear();
  identityCache.set(file, { stamp, value });
  return value;
}

// --- Qué archivos tiene -----------------------------------------------------------------

const formatOf = (name) => FORMATS[path.extname(name).toLowerCase()] || null;

/** Archivos de configuración dentro de `dir` (ruta relativa al servidor), sin seguir enlaces. */
function collect(root, rel, out, depth = 0) {
  let entries;
  try {
    entries = fs.readdirSync(path.join(root, rel), { withFileTypes: true });
  } catch {
    return;
  }
  // Primero los archivos: config.yml importa más que lo que haya en subcarpetas de datos.
  for (const e of entries.sort((a, b) => Number(a.isDirectory()) - Number(b.isDirectory()) || a.name.localeCompare(b.name))) {
    if (out.length >= MAX_FILES) return;
    const child = `${rel}/${e.name}`;
    if (e.isDirectory()) {
      if (depth < MAX_DEPTH) collect(root, child, out, depth + 1);
    } else if (e.isFile() && formatOf(e.name)) {
      const size = fs.statSync(path.join(root, child)).size;
      if (size <= MAX_BYTES) out.push({ path: child, format: formatOf(e.name), size });
    }
  }
}

/** Carpetas donde puede haber configuración según el tipo de servidor. */
function roots(server) {
  if (server.type === 'paper') return ['plugins'];
  const level = readProperties(server.id)['level-name'] || 'world';
  return ['config', `${level}/serverconfig`, 'defaultconfigs'];
}

const MAIN_NAMES = /^(config|settings|main|options)\.[a-z0-9]+$/i;

export function listFiles(id, filename, { all = false } = {}) {
  const server = requireServer(id);
  if (server.type === 'vanilla') throw new HttpError(400, 'Vanilla no tiene plugins ni mods que configurar');
  const base = serverDir(id);
  const item = market.listInstalled(id).items.find((i) => i.filename === filename);
  if (!item) throw new HttpError(404, 'Ese plugin o mod ya no está instalado');
  const folder = server.type === 'paper' ? 'plugins' : 'mods';
  const jar = [filename, `${filename}.disabled`].map((f) => safeJoin(path.join(base, folder), f)).find((f) => fs.existsSync(f));
  const identity = jar ? jarIdentity(jar) : null;
  const names = [identity?.pluginName, identity?.modId, item.title, filename.replace(/[-_ ]?v?\d[\w.+-]*\.jar$/i, '').replace(/\.jar$/i, '')].map(norm).filter((n) => n.length >= 3);

  const files = [];
  let folderName = null;
  if (all) {
    for (const r of roots(server)) collect(base, r, files);
  } else if (server.type === 'paper') {
    // La carpeta de datos de un plugin se llama como su "name" de plugin.yml.
    const dirs = fs.existsSync(path.join(base, 'plugins')) ? fs.readdirSync(path.join(base, 'plugins'), { withFileTypes: true }).filter((e) => e.isDirectory()) : [];
    const match = dirs.find((d) => identity?.pluginName && d.name === identity.pluginName) || dirs.find((d) => names.includes(norm(d.name)));
    if (match) {
      folderName = `plugins/${match.name}`;
      collect(base, folderName, files);
    }
  } else {
    // Los mods dejan config/<modid>.toml, config/<modid>-common.toml o una carpeta con su nombre.
    for (const r of roots(server)) {
      const dir = path.join(base, r);
      if (!fs.existsSync(dir)) continue;
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const stem = norm(e.isDirectory() ? e.name : e.name.replace(/\.[^.]+$/, ''));
        if (!names.some((n) => stem === n || (stem.startsWith(n) && n.length >= 4))) continue;
        if (e.isDirectory()) collect(base, `${r}/${e.name}`, files);
        else if (e.isFile() && formatOf(e.name) && fs.statSync(path.join(dir, e.name)).size <= MAX_BYTES)
          files.push({ path: `${r}/${e.name}`, format: formatOf(e.name), size: fs.statSync(path.join(dir, e.name)).size });
      }
    }
  }
  const depth = (f) => f.path.split('/').length;
  files.sort((a, b) => depth(a) - depth(b) || Number(MAIN_NAMES.test(path.basename(b.path))) - Number(MAIN_NAMES.test(path.basename(a.path))) || a.path.localeCompare(b.path));
  const reload = RELOAD_COMMANDS[norm(identity?.pluginName)] || RELOAD_COMMANDS[names[0]] || null;
  return {
    title: item.title,
    kind: server.type === 'paper' ? 'plugin' : 'mod',
    folder: folderName,
    files: files.slice(0, MAX_FILES),
    truncated: files.length >= MAX_FILES,
    all,
    // Aún no existe la carpeta: el plugin la crea la primera vez que el servidor enciende con él.
    neverStarted: !files.length && !all,
    reloadCommand: server.type === 'paper' ? reload : null,
    running: isRunning(id) && instance(id).status === 'running',
  };
}

// --- Leer y guardar un archivo ---------------------------------------------------------------

/** Ruta absoluta de un archivo de configuración permitido (dentro de plugins/ o config/). */
function resolve(server, rel) {
  const clean = String(rel || '').replace(/\\/g, '/');
  const allowed = roots(server);
  if (!allowed.some((r) => clean.startsWith(`${r}/`)) || clean.split('/').some((p) => p === '..' || p === '')) throw new HttpError(400, 'Ese archivo no es de configuración');
  const format = formatOf(clean);
  if (!format) throw new HttpError(400, 'Ese tipo de archivo no se puede mostrar como formulario');
  const file = safeJoin(serverDir(server.id), clean);
  let stat;
  try {
    stat = fs.lstatSync(file);
  } catch {
    throw new HttpError(404, 'El archivo ya no existe');
  }
  if (!stat.isFile()) throw new HttpError(400, 'Ese archivo no es de configuración');
  // Una carpeta enlazada hacia fuera del servidor tampoco vale.
  const real = fs.realpathSync(file);
  const home = fs.realpathSync(serverDir(server.id));
  if (!real.startsWith(home + path.sep)) throw new HttpError(400, 'Ese archivo no es de configuración');
  if (stat.size > MAX_BYTES) throw new HttpError(413, 'El archivo es demasiado grande para mostrarlo como formulario');
  return { file, format, rel: clean };
}

function readText(file) {
  const buf = fs.readFileSync(file);
  const text = buf.toString('utf8');
  // Si al volver a escribirlo cambiarían bytes (otra codificación), es mejor no tocarlo.
  if (!Buffer.from(text, 'utf8').equals(buf)) throw new HttpError(422, 'El archivo no está en UTF-8; edítalo desde la pestaña Archivos');
  return text;
}

const hashOf = (text) => crypto.createHash('sha1').update(text).digest('hex');

function describe(format, text) {
  try {
    return describeConfig(parseConfig(format, text));
  } catch (err) {
    if (err instanceof ConfigSyntaxError) throw new HttpError(422, `No se puede mostrar como formulario: ${err.message}. Ábrelo desde la pestaña Archivos.`);
    throw err;
  }
}

export function readForm(id, rel) {
  const server = requireServer(id);
  const { file, format, rel: clean } = resolve(server, rel);
  const text = readText(file);
  return { path: clean, format, hash: hashOf(text), ...describe(format, text), hasBackup: fs.existsSync(`${file}.panel-bak`) };
}

/**
 * Guarda cambios [{ path, value }]. `hash` es el del archivo cuando se abrió el formulario: si el
 * plugin (u otra persona) lo cambió mientras tanto, no se pisa.
 */
export function saveForm(id, rel, { hash, changes } = {}) {
  const server = requireServer(id);
  const { file, format, rel: clean } = resolve(server, rel);
  const text = readText(file);
  if (hash !== hashOf(text)) throw new HttpError(409, 'El archivo cambió desde que lo abriste. Vuelve a abrirlo para no perder esos cambios.');
  let result;
  try {
    result = applyChanges(format, text, changes);
  } catch (err) {
    if (err instanceof ConfigSyntaxError) throw new HttpError(422, `No se puede guardar desde el formulario: ${err.message}`);
    throw err;
  }
  if (result.changed) {
    fs.writeFileSync(`${file}.panel-bak`, text); // la versión anterior, por si hay que volver
    fs.writeFileSync(file, result.text);
  }
  return { ...readForm(id, clean), changed: result.changed, running: isRunning(id) && instance(id).status === 'running' };
}

/** Deshace el último guardado del formulario (intercambia el archivo con su copia). */
export function undoForm(id, rel) {
  const server = requireServer(id);
  const { file, rel: clean } = resolve(server, rel);
  const bak = `${file}.panel-bak`;
  if (!fs.existsSync(bak)) throw new HttpError(404, 'No hay una versión anterior guardada');
  const current = fs.readFileSync(file);
  fs.writeFileSync(file, fs.readFileSync(bak));
  fs.writeFileSync(bak, current);
  return { ...readForm(id, clean), running: isRunning(id) && instance(id).status === 'running' };
}
