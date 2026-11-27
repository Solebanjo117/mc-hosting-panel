import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startMocks } from '../helpers/mocks.js';
import { startPanel, Client, hasJava } from '../helpers/panel.js';
import { rawZip } from '../helpers/zip.js';

/**
 * Casos de uso:
 *  - "Instalé un plugin y quiero cambiar sus opciones sin abrir un archivo de texto."
 *  - "No quiero que el panel me borre los comentarios del config.yml."
 */
describe('Configuración de plugins y mods como formulario', { skip: !hasJava() && 'Se necesita Java' }, () => {
  let mocks;
  let panel;
  let c;
  let paper;
  let fabric;
  const C = (s) => `/api/servers/${s.id}/content/config`;
  const dirOf = (s) => panel.serverDir(s.id);
  const write = (s, rel, text) => {
    fs.mkdirSync(path.dirname(path.join(dirOf(s), rel)), { recursive: true });
    fs.writeFileSync(path.join(dirOf(s), rel), text);
  };
  const read = (s, rel) => fs.readFileSync(path.join(dirOf(s), rel), 'utf8');
  const yml = '# Almacenamiento\nstorage-method: h2\n\ndata:\n  # Contraseña de la base de datos\n  password: secreta\n  pool-size: 10\nsync-minutes: -1\nservers:\n  - lobby\n  - survival\n';

  before(async () => {
    mocks = await startMocks();
    mocks.state.files['luckperms-1.0.0.jar'] = rawZip({ 'plugin.yml': "name: LuckPerms\nversion: '1.0'\nmain: me.lucko.Main\n" });
    mocks.state.files['lithium-1.0.0.jar'] = rawZip({ 'fabric.mod.json': JSON.stringify({ id: 'lithium', version: '1.0' }) });
    panel = await startPanel({ mocks });
    c = panel.client;
    paper = await panel.createServer({ name: 'Plugins', type: 'paper', mcVersion: '1.21.4' });
    fabric = await panel.createServer({ name: 'Mods', type: 'fabric', mcVersion: '1.21.4' });
    await c.ok('POST', `/api/servers/${paper.id}/content/install`, { projectId: 'luckperms' });
    await c.ok('POST', `/api/servers/${paper.id}/content/install`, { projectId: 'worldedit' });
    await c.ok('POST', `/api/servers/${fabric.id}/content/install`, { projectId: 'lithium' });
  });
  after(async () => {
    await panel?.close();
    await mocks?.close();
  });

  it('antes del primer arranque avisa que el plugin aún no crea su carpeta', async () => {
    const r = await c.ok('GET', `${C(paper)}?filename=luckperms-1.0.0.jar`);
    assert.deepEqual([r.title, r.kind, r.files.length, r.neverStarted], ['LuckPerms', 'plugin', 0, true]);
    assert.equal((await c.get(`${C(paper)}?filename=no-existe.jar`)).status, 404);
  });

  it('encuentra los archivos por el nombre que el plugin declara en plugin.yml', async () => {
    write(paper, 'plugins/LuckPerms/config.yml', yml);
    write(paper, 'plugins/LuckPerms/lang/es.yml', 'hola: Hola\n');
    write(paper, 'plugins/LuckPerms/libs/algo.jar', 'x');
    write(paper, 'plugins/LuckPerms/config.yml.panel-bak', 'viejo');
    write(paper, 'plugins/Otro/config.yml', 'a: 1\n');
    const r = await c.ok('GET', `${C(paper)}?filename=luckperms-1.0.0.jar`);
    assert.equal(r.folder, 'plugins/LuckPerms');
    assert.deepEqual(
      r.files.map((f) => f.path),
      ['plugins/LuckPerms/config.yml', 'plugins/LuckPerms/lang/es.yml']
    );
    assert.equal(r.reloadCommand, 'lp reloadconfig');
    // Sin plugin.yml legible (worldedit es un archivo cualquiera): se busca por el nombre.
    write(paper, 'plugins/WorldEdit/config.yml', 'limits:\n  max-blocks: 100\n');
    const we = await c.ok('GET', `${C(paper)}?filename=worldedit-1.0.0.jar`);
    assert.deepEqual(
      we.files.map((f) => f.path),
      ['plugins/WorldEdit/config.yml']
    );
    const all = await c.ok('GET', `${C(paper)}?filename=worldedit-1.0.0.jar&all=1`);
    assert.ok(all.files.some((f) => f.path === 'plugins/Otro/config.yml'));
  });

  it('muestra el archivo como campos y guarda solo lo que cambió', async () => {
    const form = await c.ok('GET', `${C(paper)}/file?path=${encodeURIComponent('plugins/LuckPerms/config.yml')}`);
    assert.equal(form.format, 'yaml');
    assert.equal(form.fields, 5);
    const [storage, data, , servers] = form.tree;
    assert.deepEqual([storage.value, storage.comment], ['h2', 'Almacenamiento']);
    assert.deepEqual([data.children[0].secret, data.children[0].comment], [true, 'Contraseña de la base de datos']);
    assert.deepEqual(servers.value, ['lobby', 'survival']);

    const saved = await c.ok('PUT', `${C(paper)}/file`, {
      path: form.path,
      hash: form.hash,
      changes: [
        { path: ['storage-method'], value: 'mysql' },
        { path: ['data', 'pool-size'], value: 25 },
        { path: ['servers'], value: ['lobby'] },
      ],
    });
    assert.deepEqual([saved.changed, saved.running, saved.hasBackup], [3, false, true]);
    assert.equal(read(paper, 'plugins/LuckPerms/config.yml'), yml.replace('h2', 'mysql').replace('pool-size: 10', 'pool-size: 25').replace('  - lobby\n  - survival\n', '  - lobby\n'));
    assert.equal(read(paper, 'plugins/LuckPerms/config.yml.panel-bak'), yml, 'deja una copia de la versión anterior');

    // El formulario abierto antes ya no sirve: el archivo cambió.
    const stale = await c.put(`${C(paper)}/file`, { path: form.path, hash: form.hash, changes: [{ path: ['sync-minutes'], value: 5 }] });
    assert.equal(stale.status, 409);
    assert.match(stale.body.error, /cambió desde que lo abriste/);
    assert.match((await c.put(`${C(paper)}/file`, { path: form.path, hash: saved.hash, changes: [{ path: ['sync-minutes'], value: 'cinco' }] })).body.error, /debe ser un número/);

    const undone = await c.ok('POST', `${C(paper)}/undo`, { path: form.path });
    assert.equal(read(paper, 'plugins/LuckPerms/config.yml'), yml);
    assert.equal(undone.tree[0].value, 'h2');
  });

  it('no deja salir de las carpetas de configuración', async () => {
    write(paper, 'plugins/LuckPerms/raro.yml', 'a: "sigue\n  aquí"\n');
    for (const p of ['server.properties', '../db.json', 'plugins/../server.properties', 'plugins/LuckPerms/libs/algo.jar', 'plugins//x.yml', 'world/level.dat']) {
      assert.equal((await c.get(`${C(paper)}/file?path=${encodeURIComponent(p)}`)).status, 400, p);
    }
    assert.equal((await c.get(`${C(paper)}/file?path=${encodeURIComponent('plugins/LuckPerms/nada.yml')}`)).status, 404);
    const odd = await c.get(`${C(paper)}/file?path=${encodeURIComponent('plugins/LuckPerms/raro.yml')}`);
    assert.equal(odd.status, 422);
    assert.match(odd.body.error, /pestaña Archivos/);
    if (process.platform !== 'win32') {
      fs.symlinkSync(path.join(dirOf(paper), 'server.properties'), path.join(dirOf(paper), 'plugins/LuckPerms/enlace.properties'));
      assert.equal((await c.get(`${C(paper)}/file?path=${encodeURIComponent('plugins/LuckPerms/enlace.properties')}`)).status, 400, 'no sigue enlaces');
      const outside = fs.mkdtempSync(path.join(path.dirname(dirOf(paper)), 'fuera-'));
      fs.writeFileSync(path.join(outside, 'secreto.yml'), 'clave: 1\n');
      fs.symlinkSync(outside, path.join(dirOf(paper), 'plugins/LuckPerms/enlazada'));
      assert.equal((await c.get(`${C(paper)}/file?path=${encodeURIComponent('plugins/LuckPerms/enlazada/secreto.yml')}`)).status, 400, 'ni carpetas enlazadas hacia fuera');
    }
  });

  it('en mods busca en config/ por el id del mod', async () => {
    write(fabric, 'config/lithium.properties', '# Lithium\nmixin.ai.pathing=true\n');
    write(fabric, 'config/lithium/extra.toml', '[general]\n\t#Range: 1 ~ 64\n\tthreads = 4\n');
    write(fabric, 'config/otro-mod.toml', 'a = 1\n');
    const r = await c.ok('GET', `${C(fabric)}?filename=lithium-1.0.0.jar`);
    assert.deepEqual(r.files.map((f) => f.path).sort(), ['config/lithium.properties', 'config/lithium/extra.toml']);
    assert.equal(r.reloadCommand, null);
    const form = await c.ok('GET', `${C(fabric)}/file?path=config/lithium/extra.toml`);
    assert.deepEqual([form.tree[0].children[0].min, form.tree[0].children[0].max], [1, 64]);
    await c.ok('PUT', `${C(fabric)}/file`, {
      path: 'config/lithium.properties',
      hash: (await c.ok('GET', `${C(fabric)}/file?path=config/lithium.properties`)).hash,
      changes: [{ path: ['mixin.ai.pathing'], value: false }],
    });
    assert.equal(read(fabric, 'config/lithium.properties'), '# Lithium\nmixin.ai.pathing=false\n');
  });

  it('solo el dueño ve y cambia la configuración (puede tener contraseñas)', async () => {
    await c.ok('POST', '/api/auth/users', { username: 'mod', password: 'clave-segura-123', role: 'moderator', servers: '*' });
    const mod = new Client(c.base);
    assert.equal((await mod.post('/api/auth/login', { username: 'mod', password: 'clave-segura-123' })).status, 200);
    assert.equal((await mod.get(`${C(paper)}?filename=luckperms-1.0.0.jar`)).status, 403);
    assert.equal((await mod.get(`${C(paper)}/file?path=plugins/LuckPerms/config.yml`)).status, 403);
    assert.equal((await mod.put(`${C(paper)}/file`, { path: 'plugins/LuckPerms/config.yml', hash: 'x', changes: [] })).status, 403);
    assert.equal((await mod.get(`/api/servers/${paper.id}/motd`)).status, 200, 'el mensaje de la lista sí lo puede ver');
    assert.equal((await mod.put(`/api/servers/${paper.id}/motd`, {})).status, 403);
  });
});
