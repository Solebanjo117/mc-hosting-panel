import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { serverDir } from '../config.js';
import { getServer, updateServer } from '../db.js';
import { HttpError } from '../lib/util.js';
import { ConfigSyntaxError, applyChanges, describeConfig, editableList, find, parseConfig } from '../lib/config/index.js';
import * as market from './marketplace.js';
import { instance, isRunning } from './processManager.js';

/**
 * Lista de jugadores con el plugin TAB (https://github.com/NEZNAMY/TAB): encabezado y pie de la
 * lista (tecla Tab), prefijos por rango en la lista y sobre la cabeza, marcador lateral y barra superior.
 *
 * A diferencia de MiniMOTD, el panel no escribe los archivos de TAB desde cero: cambian con cada
 * versión del plugin, así que TAB los crea en su primer arranque y aquí solo se cambian los valores
 * que el editor muestra (con el mismo motor del formulario de configuración: comentarios y orden
 * intactos). Lo demás de TAB se sigue editando con "Configurar" o desde Archivos.
 * Los cambios se aplican sin reiniciar con "tab reload".
 */

const PROJECT = 'tab-was-taken';
/** Carpeta de datos del plugin según el tipo de servidor. */
const DATA_DIRS = { paper: 'plugins/TAB', fabric: 'config/tab', forge: 'config/tab', neoforge: 'config/tab' };
const FILES = { config: 'config.yml', groups: 'groups.yml' };

const GROUP_NAME = /^[A-Za-z0-9_.-]{1,40}$/;
const GROUP_PROPS = ['tabprefix', 'customtabname', 'tabsuffix', 'tagprefix', 'tagsuffix'];
const RESERVED = new Set(['per-world', 'per-server']);
const MAX_GROUPS = 60;

function requireServer(id) {
  const s = getServer(id);
  if (!s) throw new HttpError(404, 'Servidor no encontrado');
  return s;
}

const dataDir = (server) => (DATA_DIRS[server.type] ? path.join(serverDir(server.id), DATA_DIRS[server.type]) : null);
const fileOf = (server, key) => path.join(dataDir(server), FILES[key]);
const hashOf = (text) => crypto.createHash('sha1').update(text).digest('hex');

function installedItem(id) {
  return market.listInstalled(id).items.find((i) => i.enabled && (i.projectId === PROJECT || /^tab([-_ ]|\.jar$)/i.test(i.filename)));
}

/** Instalado con el servidor encendido: el plugin carga al reiniciar. */
function needsRestart(id) {
  const server = getServer(id);
  const startedAt = isRunning(id) ? Date.parse(instance(id).startedAt || 0) : null;
  return Boolean(startedAt && server?.tabInstalledAt && Date.parse(server.tabInstalledAt) > startedAt);
}

const loaded = (id) => isRunning(id) && instance(id).status === 'running' && !needsRestart(id);

// --- Lectura de los archivos ---------------------------------------------------------------

function readYaml(server, key) {
  const file = fileOf(server, key);
  if (!fs.existsSync(file)) return null;
  const text = fs.readFileSync(file, 'utf8');
  return { text, hash: hashOf(text), root: parseConfig('yaml', text) };
}

/**
 * Referencia a un valor editable: dónde está y qué vale. El navegador devuelve estas mismas
 * referencias con el valor nuevo, y el servidor solo acepta las que él mismo ofreció.
 */
function ref(file, root, at, want) {
  const node = find(root, at);
  if (!node) return null;
  if (want === 'list') return node.kind === 'list' && editableList(node) ? { file, path: at, value: node.nodes.map((x) => String(x.value)) } : null;
  if (node.kind !== 'scalar') return null;
  if (want === 'bool') return node.type === 'bool' ? { file, path: at, value: node.value } : null;
  if (node.type === 'null') return { file, path: at, value: '' };
  // Un número suelto donde va texto (progress: 100) no se ofrece: se edita con "Configurar".
  return node.type === 'string' ? { file, path: at, value: node.value } : null;
}

const keysOf = (root, at) => {
  const node = find(root, at);
  return node?.kind === 'map' ? node.entries.map((e) => e.key) : [];
};

/** Lo que el editor puede cambiar, sacado de lo que hay en config.yml y groups.yml. */
function sections(config, groups, animations) {
  const c = config.root;
  const r = (at, want = 'text') => ref('config', c, at, want);
  const condition = (at) => {
    const n = find(c, at);
    return n?.kind === 'scalar' && n.value ? String(n.value) : null;
  };

  // Encabezado y pie: en TAB 5.3+ van en "designs"; antes, directo en header-footer.
  const designs = keysOf(c, ['header-footer', 'designs']);
  const design = designs.includes('default') ? 'default' : designs.find((d) => !condition(['header-footer', 'designs', d, 'display-condition'])) || designs[0] || null;
  const hf = design ? ['header-footer', 'designs', design] : ['header-footer'];
  const headerFooter =
    r([...hf, 'header'], 'list') || r([...hf, 'footer'], 'list')
      ? { enabled: r(['header-footer', 'enabled'], 'bool'), header: r([...hf, 'header'], 'list'), footer: r([...hf, 'footer'], 'list'), design }
      : null;

  // El número junto a cada nombre: "playerlist-objective" (antes "yellow-number-in-tablist").
  const pingKey = find(c, ['playerlist-objective']) ? 'playerlist-objective' : 'yellow-number-in-tablist';
  const ping = r([pingKey, 'enabled'], 'bool') ? { enabled: r([pingKey, 'enabled'], 'bool'), value: r([pingKey, 'value']), fancy: r([pingKey, 'fancy-value']) } : null;
  const below = r(['belowname-objective', 'enabled'], 'bool')
    ? {
        enabled: r(['belowname-objective', 'enabled'], 'bool'),
        value: r(['belowname-objective', 'value']),
        fancy: r(['belowname-objective', 'fancy-value']),
        title: r(['belowname-objective', 'title']) || r(['belowname-objective', 'text']),
      }
    : null;

  const boards = keysOf(c, ['scoreboard', 'scoreboards']).map((name) => {
    const at = ['scoreboard', 'scoreboards', name];
    return { name, condition: condition([...at, 'display-condition']), title: r([...at, 'title']), lines: r([...at, 'lines'], 'list') };
  });
  const bars = keysOf(c, ['bossbar', 'bars']).map((name) => {
    const at = ['bossbar', 'bars', name];
    return { name, condition: condition([...at, 'display-condition']), text: r([...at, 'text']), color: r([...at, 'color']), style: r([...at, 'style']), progress: r([...at, 'progress']) };
  });

  const groupList = groups
    ? groups.root.entries
        .filter((e) => e.node.kind === 'map' && !RESERVED.has(e.key))
        .map((e) => ({ name: e.key, props: Object.fromEntries(GROUP_PROPS.map((p) => [p, ref('groups', groups.root, [e.key, p], 'text')]).filter(([, v]) => v)) }))
    : [];

  return {
    headerFooter,
    names: r(['tablist-name-formatting', 'enabled'], 'bool') ? { enabled: r(['tablist-name-formatting', 'enabled'], 'bool') } : null,
    nametags: r(['scoreboard-teams', 'enabled'], 'bool') ? { enabled: r(['scoreboard-teams', 'enabled'], 'bool'), sorting: r(['scoreboard-teams', 'sorting-types'], 'list') } : null,
    ping,
    below,
    scoreboard: r(['scoreboard', 'enabled'], 'bool') ? { enabled: r(['scoreboard', 'enabled'], 'bool'), boards: boards.filter((b) => b.title || b.lines) } : null,
    bossbar: r(['bossbar', 'enabled'], 'bool') ? { enabled: r(['bossbar', 'enabled'], 'bool'), bars: bars.filter((b) => b.text) } : null,
    groups: groupList,
    canEditGroups: Boolean(groups),
    animations,
  };
}

/** Primer cuadro de cada animación, para que la vista previa no enseñe "%animation:x%". */
function firstFrames(server) {
  const out = {};
  try {
    const file = path.join(dataDir(server), 'animations.yml');
    if (!fs.existsSync(file)) return out;
    const root = parseConfig('yaml', fs.readFileSync(file, 'utf8'));
    for (const e of root.entries.slice(0, 100)) {
      const texts = find(root, [e.key, 'texts']);
      if (texts?.kind === 'list' && texts.nodes[0]?.kind === 'scalar') out[e.key] = String(texts.nodes[0].value).slice(0, 200);
    }
  } catch {
    /* animaciones con algo raro: la vista previa las deja como texto */
  }
  return out;
}

function load(server) {
  const config = readYaml(server, 'config');
  if (!config) return null;
  let groups = null;
  try {
    groups = readYaml(server, 'groups');
  } catch (err) {
    if (!(err instanceof ConfigSyntaxError)) throw err; // groups.yml con algo que no se lee: los rangos se editan en el archivo
  }
  return { config, groups, sections: sections(config, groups, firstFrames(server)), hashes: { config: config.hash, groups: groups?.hash || null } };
}

// --- Estado e instalación ----------------------------------------------------------------

export function status(id) {
  const server = requireServer(id);
  if (!dataDir(server)) {
    return { supported: false, reason: 'Vanilla no admite plugins ni mods. Con un servidor Paper (se juega igual) puedes personalizar la lista de jugadores.', installed: false };
  }
  const item = installedItem(id);
  const base = {
    supported: true,
    reason: null,
    installed: Boolean(item),
    filename: item?.filename || null,
    version: item?.versionName || null,
    needsRestart: needsRestart(id),
    running: isRunning(id),
    loaded: Boolean(item) && loaded(id),
    folder: DATA_DIRS[server.type],
  };
  if (!item) return { ...base, ready: false };
  try {
    const data = load(server);
    // TAB crea config.yml la primera vez que el servidor enciende con él.
    if (!data) return { ...base, ready: false, configError: null };
    return { ...base, ready: true, configError: null, hashes: data.hashes, sections: data.sections };
  } catch (err) {
    if (!(err instanceof ConfigSyntaxError)) throw err;
    return { ...base, ready: false, configError: `El panel no pudo leer config.yml de TAB (${err.message}). Puedes editarlo desde la pestaña Archivos.` };
  }
}

export async function install(id) {
  const server = requireServer(id);
  if (!dataDir(server)) throw new HttpError(400, status(id).reason);
  if (server.installState !== 'ready') throw new HttpError(409, 'Espera a que termine la instalación del servidor');
  if (!installedItem(id)) {
    const results = await market.install(id, { source: 'modrinth', projectId: PROJECT });
    const main = results.find((r) => r.projectId === PROJECT || /^tab/i.test(r.file || ''));
    if (!main || main.error) throw new HttpError(502, main?.error || 'No se pudo instalar TAB');
    updateServer(id, { tabInstalledAt: new Date().toISOString() });
  }
  return status(id);
}

/**
 * Pide al plugin que vuelva a leer sus archivos.
 * 'reloaded' (aplicado), 'failed' (TAB rechazó un archivo), 'restart' (aún no carga) u 'offline'.
 */
async function reload(id) {
  if (!isRunning(id)) return 'offline';
  if (!loaded(id)) return 'restart';
  const inst = instance(id);
  const answer = /\[TAB\].*(Successfully reloaded|Failed to reload)|Unknown or incomplete command|Unknown command/i;
  let last = '';
  const grab = (line) => answer.test(line) && (last = line);
  inst.lineListeners.add(grab);
  const wait = inst.waitForLine(answer, 10_000);
  inst.send('tab reload');
  const ok = await wait;
  inst.lineListeners.delete(grab);
  if (!ok || /Unknown/i.test(last)) return 'restart';
  return /Failed/i.test(last) ? 'failed' : 'reloaded';
}

// --- Rangos: agregar y quitar bloques de groups.yml ----------------------------------------------

const quote = (s) => JSON.stringify(String(s));
const escapeRx = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Quita el bloque de primer nivel `name` (su línea y todo lo que tiene adentro). */
function removeBlock(text, name) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => new RegExp(`^(["']?)${escapeRx(name)}\\1\\s*:\\s*(#.*)?$`).test(l));
  if (start === -1) return text;
  let end = start + 1;
  while (end < lines.length && (lines[end].trim() === '' || /^\s/.test(lines[end]))) end++;
  // Las líneas en blanco y los comentarios de antes del siguiente bloque son de ese bloque: se quedan.
  while (end > start + 1 && /^\s*(#.*)?$/.test(lines[end - 1])) end--;
  lines.splice(start, end - start);
  return lines.join(eol);
}

function addBlock(text, name, props) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const body = Object.entries(props)
    .map(([k, v]) => `  ${k}: ${quote(v)}`)
    .join(eol);
  const key = /^[A-Za-z_][A-Za-z0-9_-]*$/.test(name) && !/^(true|false|yes|no|on|off|null)$/i.test(name) ? name : quote(name);
  return `${text.replace(/\s*$/, '')}${text.trim() ? eol + eol : ''}${key}:${eol}${body}${eol}`;
}

/** Los grupos de groups.yml como { nombre: árbol }, para comprobar que solo cambió lo pedido. */
function groupSnapshot(text) {
  return Object.fromEntries(describeConfig(parseConfig('yaml', text)).tree.map((n) => [n.key, JSON.stringify(n)]));
}

function editGroups(text, { add = [], remove = [] }) {
  const before = groupSnapshot(text);
  const lower = new Set(Object.keys(before).map((k) => k.toLowerCase()));
  let out = text;
  for (const name of remove) {
    if (typeof name !== 'string' || !(name in before) || RESERVED.has(name)) throw new HttpError(400, `El rango "${String(name).slice(0, 40)}" ya no está en groups.yml`);
    if (name === '_DEFAULT_') throw new HttpError(400, 'El grupo _DEFAULT_ es el de todos los jugadores y no se puede quitar');
    out = removeBlock(out, name);
    lower.delete(name.toLowerCase());
  }
  const added = {};
  for (const g of add) {
    const name = String(g?.name || '').trim();
    if (!GROUP_NAME.test(name) || RESERVED.has(name.toLowerCase())) throw new HttpError(400, 'El nombre del rango solo puede llevar letras, números, guiones, puntos y guiones bajos');
    if (lower.has(name.toLowerCase())) throw new HttpError(409, `Ya hay un rango llamado "${name}"`);
    const props = {};
    for (const p of GROUP_PROPS) {
      const v = g?.props?.[p];
      if (v === undefined || v === null || v === '') continue;
      if (typeof v !== 'string' || v.length > 300 || /[\r\n]/.test(v)) throw new HttpError(400, `El valor de ${p} del rango "${name}" no es válido`);
      props[p] = v;
    }
    if (!Object.keys(props).length) throw new HttpError(400, `Escribe al menos un prefijo para el rango "${name}"`);
    out = addBlock(out, name, props);
    lower.add(name.toLowerCase());
    added[name] = props;
  }
  if (lower.size > MAX_GROUPS + 2) throw new HttpError(400, `Máximo ${MAX_GROUPS} rangos`);

  // Comprobación: lo que no se pidió tocar quedó igual, y lo nuevo se lee como se escribió.
  const unsafe = new HttpError(422, 'El panel no pudo cambiar los rangos con seguridad. Edita groups.yml desde la pestaña Archivos.');
  let after;
  try {
    after = groupSnapshot(out);
  } catch {
    throw unsafe;
  }
  const expected = Object.keys(before).filter((k) => !remove.includes(k));
  if (Object.keys(after).length !== expected.length + Object.keys(added).length) throw unsafe;
  for (const k of expected) if (after[k] !== before[k]) throw unsafe;
  const root = parseConfig('yaml', out);
  for (const [name, props] of Object.entries(added)) {
    for (const [p, v] of Object.entries(props)) if (find(root, [name, p])?.value !== v) throw unsafe;
  }
  return out;
}

// --- Guardar -------------------------------------------------------------------------

/** Todas las referencias que el estado ofrece, por archivo y camino. */
function offered(value, out = new Map()) {
  if (Array.isArray(value)) for (const v of value) offered(v, out);
  else if (value && typeof value === 'object') {
    if (typeof value.file === 'string' && Array.isArray(value.path)) out.set(`${value.file}:${JSON.stringify(value.path)}`, value);
    else for (const v of Object.values(value)) offered(v, out);
  }
  return out;
}

/**
 * Guarda cambios del editor: { hashes, changes: [{ file, path, value }], addGroups, removeGroups }.
 * `hashes` son los de los archivos cuando se abrió el editor: si TAB u otra persona los cambió, no se pisan.
 */
export async function save(id, input = {}) {
  const server = requireServer(id);
  if (!dataDir(server)) throw new HttpError(400, status(id).reason);
  if (!installedItem(id)) throw new HttpError(409, 'Instala TAB primero');
  let data;
  try {
    data = load(server);
  } catch (err) {
    if (err instanceof ConfigSyntaxError) throw new HttpError(422, `El panel no pudo leer config.yml de TAB (${err.message})`);
    throw err;
  }
  if (!data) throw new HttpError(409, 'TAB todavía no crea su configuración: enciende el servidor una vez con el plugin instalado');
  const stale = new HttpError(409, 'Los archivos de TAB cambiaron desde que abriste el editor. Vuelve a abrirlo para no perder esos cambios.');
  if (input.hashes?.config !== data.hashes.config || (input.hashes?.groups ?? null) !== data.hashes.groups) throw stale;

  const allowed = offered(data.sections);
  const byFile = { config: [], groups: [] };
  for (const c of Array.isArray(input.changes) ? input.changes.slice(0, 500) : []) {
    const known = allowed.get(`${c?.file}:${JSON.stringify(c?.path)}`);
    if (!known) throw new HttpError(400, 'Ese valor no se puede cambiar desde este editor');
    if (Array.isArray(known.value)) {
      if (!Array.isArray(c.value) || c.value.length > 60 || c.value.some((l) => typeof l !== 'string' || l.length > 500))
        throw new HttpError(400, 'Cada línea debe ser un texto de hasta 500 letras (máximo 60 líneas)');
    } else if (typeof known.value === 'string' && (typeof c.value !== 'string' || c.value.length > 500)) throw new HttpError(400, 'El texto es demasiado largo');
    byFile[c.file].push({ path: known.path, value: c.value });
  }
  const add = Array.isArray(input.addGroups) ? input.addGroups.slice(0, MAX_GROUPS) : [];
  const remove = Array.isArray(input.removeGroups) ? input.removeGroups.slice(0, MAX_GROUPS) : [];
  if ((byFile.groups.length || add.length || remove.length) && !data.groups) throw new HttpError(409, 'No se puede editar groups.yml desde aquí; ábrelo desde la pestaña Archivos');

  const next = {};
  if (byFile.config.length) next.config = applyChanges('yaml', data.config.text, byFile.config).text;
  if (data.groups && (byFile.groups.length || add.length || remove.length)) {
    // Un rango que se quita en este mismo guardado no necesita sus cambios.
    const kept = byFile.groups.filter((c) => !remove.includes(c.path[0]));
    next.groups = editGroups(applyChanges('yaml', data.groups.text, kept).text, { add, remove });
  }
  let changed = 0;
  for (const key of Object.keys(next)) {
    const before = key === 'config' ? data.config.text : data.groups.text;
    if (next[key] === before) continue;
    fs.writeFileSync(`${fileOf(server, key)}.panel-bak`, before); // la versión anterior, por si hay que volver
    fs.writeFileSync(fileOf(server, key), next[key]);
    changed++;
  }
  return { ...status(id), applied: changed ? await reload(id) : 'unchanged' };
}
