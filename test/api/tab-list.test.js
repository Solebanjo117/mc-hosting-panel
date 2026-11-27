import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startMocks } from '../helpers/mocks.js';
import { startPanel, hasJava } from '../helpers/panel.js';

/**
 * Casos de uso:
 *  - "Quiero poner el nombre de mi servidor arriba de la lista de jugadores (tecla Tab)."
 *  - "Quiero que los administradores salgan con [Admin] antes del nombre."
 *  - "Quiero cambiarlo desde el panel y verlo sin reiniciar."
 */
const CONFIG = `# https://github.com/NEZNAMY/TAB/wiki/Feature-guide:-Header-&-Footer
header-footer:
  enabled: true
  designs:
    world-test:
      display-condition: "%world%=test"
      header:
        - "Solo en el mundo test"
      footer:
        - "pie de test"
    default:
      header:
        - "&3&lServer name"
        - "&7Online players: &f%online%"
      footer:
        - "%animation:time%"
        - ""

tablist-name-formatting:
  enabled: true
  disable-condition: '%world%=disabledworld'

scoreboard-teams:
  enabled: true
  # orden de los jugadores
  sorting-types:
    - "GROUPS:owner,admin,default"
    - "PLACEHOLDER_A_TO_Z:%player%"

playerlist-objective:
  enabled: true
  value: "%ping%"
  fancy-value: "&7Ping: %ping%"
  title: "TAB" # Only visible on Bedrock Edition

belowname-objective:
  enabled: false
  value: "%health%"
  fancy-value: "&c%health%"
  title: "&cHealth"

bossbar:
  enabled: false
  bars:
    ServerInfo:
      style: "PROGRESS" # for 1.9+
      color: "BLUE"
      progress: "100" # in %
      text: "&fWebsite: &bwww.domain.com"

scoreboard:
  enabled: false
  scoreboards:
    scoreboard-1.20.3+:
      title: "<#E0B11E>MyServer</#FF0000>"
      display-condition: "%player-version-id%>=765"
      lines:
        - "* &eOnline&7:||%online%"
    scoreboard:
      title: "<#E0B11E>MyServer</#FF0000>"
      lines:
        - "&7%date%"
        - "* &eOnline&7: &f%online%"

conditions:
  nick: # use it with %condition:nick%
    conditions:
      - "%player%=%essentials_nickname%"
    true: "%player%"
    false: "~%essentials_nickname%"

mysql:
  enabled: false
  password: password

config-version: 8
`;

const GROUPS = `#Owner:
#  tabprefix: "&0&l[&a&lOwner&0&l] &a"
Player:
  tabprefix: "&0&l[&7&lPlayer&0&l] &3"
  tagprefix: "&2&lPlayer &3"

 # default settings for all groups
_DEFAULT_:
  tabprefix: "%luckperms-prefix%"
  tagprefix: "%luckperms-prefix%"
  customtabname: "%player%"
  tabsuffix: "%luckperms-suffix%"
  tagsuffix: "%luckperms-suffix%"

per-world:
  world1:
    Owner:
      tabprefix: "&0&l[&a&lOwner&0&l] &a"
`;

describe('Lista de jugadores (TAB)', { skip: !hasJava() && 'Se necesita Java' }, () => {
  let mocks;
  let panel;
  let c;
  let paper;
  const T = (s) => `/api/servers/${s.id}/tablist`;
  const file = (s, name, dir = 'plugins/TAB') => path.join(panel.serverDir(s.id), dir, name);
  const read = (s, name) => fs.readFileSync(file(s, name), 'utf8');
  const write = (s, name, text, dir) => {
    fs.mkdirSync(path.dirname(file(s, name, dir)), { recursive: true });
    fs.writeFileSync(file(s, name, dir), text);
  };
  const withValue = (r, value) => ({ file: r.file, path: r.path, value });

  before(async () => {
    mocks = await startMocks();
    panel = await startPanel({ mocks });
    c = panel.client;
    paper = await panel.createServer({ name: 'Con lista', type: 'paper', mcVersion: '1.21.4' });
  });
  after(async () => {
    await panel?.close();
    await mocks?.close();
  });

  it('no está en Vanilla', async () => {
    const v = await panel.createServer({ name: 'Vanilla', type: 'vanilla', mcVersion: '1.21.4' });
    const st = await c.ok('GET', T(v));
    assert.equal(st.supported, false);
    assert.equal((await c.post(`${T(v)}/install`)).status, 400);
  });

  it('instala TAB y avisa que el plugin crea sus archivos al encender', async () => {
    let st = await c.ok('GET', T(paper));
    assert.deepEqual([st.supported, st.installed, st.ready], [true, false, false]);
    assert.equal((await c.put(T(paper), {})).status, 409);
    st = await c.ok('POST', `${T(paper)}/install`);
    assert.deepEqual([st.installed, st.ready, st.needsRestart, st.folder], [true, false, false, 'plugins/TAB']);
    assert.ok(fs.existsSync(path.join(panel.serverDir(paper.id), 'plugins', 'tab-was-taken-1.0.0.jar')));
    assert.match((await c.put(T(paper), {})).body.error, /todavía no crea su configuración/);
  });

  it('lee lo que el editor puede cambiar', async () => {
    write(paper, 'config.yml', CONFIG);
    write(paper, 'groups.yml', GROUPS);
    write(paper, 'animations.yml', "time:\n  change-interval: 1000\n  texts:\n    - '&7Hora: %time%'\n    - '&8Hora: %time%'\n");
    const { ready, sections: s } = await c.ok('GET', T(paper));
    assert.equal(ready, true);
    assert.equal(s.headerFooter.design, 'default');
    assert.deepEqual(s.headerFooter.header.value, ['&3&lServer name', '&7Online players: &f%online%']);
    assert.deepEqual(s.headerFooter.footer.value, ['%animation:time%', '']);
    assert.deepEqual([s.names.enabled.value, s.nametags.enabled.value, s.ping.enabled.value, s.below.enabled.value], [true, true, true, false]);
    assert.deepEqual(s.nametags.sorting.value, ['GROUPS:owner,admin,default', 'PLACEHOLDER_A_TO_Z:%player%']);
    assert.deepEqual([s.ping.value.value, s.ping.fancy.value, s.below.title.value], ['%ping%', '&7Ping: %ping%', '&cHealth']);
    assert.deepEqual(
      s.scoreboard.boards.map((b) => [b.name, b.condition, b.lines.value.length]),
      [
        ['scoreboard-1.20.3+', '%player-version-id%>=765', 1],
        ['scoreboard', null, 2],
      ]
    );
    assert.deepEqual(
      [s.bossbar.bars[0].name, s.bossbar.bars[0].text.value, s.bossbar.bars[0].color.value, s.bossbar.bars[0].progress.value],
      ['ServerInfo', '&fWebsite: &bwww.domain.com', 'BLUE', '100']
    );
    assert.deepEqual(
      s.groups.map((g) => [g.name, Object.keys(g.props).length]),
      [
        ['Player', 2],
        ['_DEFAULT_', 5],
      ]
    );
    assert.deepEqual(s.animations, { time: '&7Hora: %time%' });
  });

  it('guarda encabezado, interruptores y rangos sin tocar el resto de los archivos', async () => {
    const st = await c.ok('GET', T(paper));
    const s = st.sections;
    const saved = await c.ok('PUT', T(paper), {
      hashes: st.hashes,
      changes: [
        withValue(s.headerFooter.header, ['&a&lMundo de Ana', '', '<#55FFFF>Bienvenido %player%</#FF55FF>']),
        withValue(s.scoreboard.enabled, true),
        withValue(s.scoreboard.boards[1].title, '&6Mi "servidor"'),
        withValue(s.bossbar.bars[0].text, '&ePágina: ana.example'),
        withValue(s.groups[1].props.tabprefix, '&7'),
      ],
      addGroups: [{ name: 'admin', props: { tabprefix: '&c[Admin] ', tagprefix: '&c[Admin] ' } }],
    });
    assert.equal(saved.applied, 'offline');
    const expected = CONFIG.replace(
      '        - "&3&lServer name"\n        - "&7Online players: &f%online%"\n',
      '        - "&a&lMundo de Ana"\n        - ""\n        - "<#55FFFF>Bienvenido %player%</#FF55FF>"\n'
    )
      .replace('scoreboard:\n  enabled: false', 'scoreboard:\n  enabled: true')
      .replace('    scoreboard:\n      title: "<#E0B11E>MyServer</#FF0000>"', '    scoreboard:\n      title: "&6Mi \\"servidor\\""')
      .replace('text: "&fWebsite: &bwww.domain.com"', 'text: "&ePágina: ana.example"');
    assert.equal(read(paper, 'config.yml'), expected, 'solo cambian esas líneas; comentarios y orden intactos');
    assert.equal(read(paper, 'config.yml.panel-bak'), CONFIG);
    assert.equal(
      read(paper, 'groups.yml'),
      `${GROUPS.replace('_DEFAULT_:\n  tabprefix: "%luckperms-prefix%"', '_DEFAULT_:\n  tabprefix: "&7"').trimEnd()}\n\nadmin:\n  tabprefix: "&c[Admin] "\n  tagprefix: "&c[Admin] "\n`
    );
    assert.deepEqual(
      saved.sections.groups.map((g) => g.name),
      ['Player', '_DEFAULT_', 'admin']
    );
    assert.notEqual(saved.hashes.config, st.hashes.config);

    // El editor abierto antes ya no sirve.
    assert.equal((await c.put(T(paper), { hashes: st.hashes, changes: [withValue(s.scoreboard.enabled, false)] })).status, 409);
  });

  it('quita un rango y valida lo que llega', async () => {
    let st = await c.ok('GET', T(paper));
    const put = (body) => c.put(T(paper), { hashes: st.hashes, ...body });
    assert.match((await put({ addGroups: [{ name: 'ADMIN', props: { tabprefix: 'x' } }] })).body.error, /Ya hay un rango/);
    assert.match((await put({ addGroups: [{ name: 'con espacio', props: { tabprefix: 'x' } }] })).body.error, /nombre del rango/);
    assert.match((await put({ addGroups: [{ name: 'per-world', props: { tabprefix: 'x' } }] })).body.error, /nombre del rango/);
    assert.match((await put({ addGroups: [{ name: 'vip', props: {} }] })).body.error, /al menos un prefijo/);
    assert.match((await put({ removeGroups: ['_DEFAULT_'] })).body.error, /no se puede quitar/);
    assert.match((await put({ removeGroups: ['per-world'] })).body.error, /ya no está/);
    assert.match((await put({ changes: [{ file: 'config', path: ['mysql', 'password'], value: 'x' }] })).body.error, /no se puede cambiar desde este editor/);
    assert.match((await put({ changes: [{ file: 'config', path: ['mysql', 'enabled'], value: true }] })).body.error, /no se puede cambiar desde este editor/);
    assert.match((await put({ changes: [withValue(st.sections.headerFooter.header, 'una sola')] })).body.error, /Cada línea/);
    assert.match((await put({ changes: [withValue(st.sections.scoreboard.enabled, 'sí')] })).body.error, /sí o no/);
    const untouched = read(paper, 'groups.yml');

    st = await c.ok('PUT', T(paper), { hashes: st.hashes, removeGroups: ['Player'], addGroups: [{ name: 'vip', props: { tabprefix: '&e[VIP] ', tabsuffix: ' &7★' } }] });
    const groups = read(paper, 'groups.yml');
    assert.ok(!groups.includes('\nPlayer:') && !groups.includes('&7&lPlayer'), groups);
    assert.ok(groups.startsWith('#Owner:\n#  tabprefix: "&0&l[&a&lOwner&0&l] &a"\n'), 'los comentarios de arriba se quedan');
    assert.ok(groups.includes('per-world:\n  world1:\n    Owner:'), 'lo que no es un rango se queda');
    assert.ok(groups.endsWith('vip:\n  tabprefix: "&e[VIP] "\n  tabsuffix: " &7★"\n'));
    assert.equal(read(paper, 'groups.yml.panel-bak'), untouched);
    assert.deepEqual(
      st.sections.groups.map((g) => g.name),
      ['_DEFAULT_', 'admin', 'vip']
    );
  });

  it('con el servidor encendido se aplica con "tab reload"', async () => {
    await panel.start(paper.id);
    let st = await c.ok('GET', T(paper));
    assert.equal(st.loaded, true);
    st = await c.ok('PUT', T(paper), { hashes: st.hashes, changes: [withValue(st.sections.headerFooter.footer, ['&7Gracias por jugar'])] });
    assert.equal(st.applied, 'reloaded');
    assert.ok((await panel.consoleText(paper.id)).includes('> tab reload'));
    const same = await c.ok('PUT', T(paper), { hashes: st.hashes, changes: [withValue(st.sections.headerFooter.footer, ['&7Gracias por jugar'])] });
    assert.equal(same.applied, 'unchanged', 'sin cambios no recarga');
    st = await c.ok('PUT', T(paper), { hashes: st.hashes, changes: [withValue(st.sections.headerFooter.footer, ['ROMPER'])] });
    assert.equal(st.applied, 'failed', 'avisa si TAB rechaza el archivo');
    await panel.stop(paper.id);
  });

  it('versiones anteriores de TAB (sin "designs") y servidores con mods', async () => {
    const fabric = await panel.createServer({ name: 'Mods', type: 'fabric', mcVersion: '1.21.4' });
    await panel.start(fabric.id);
    let st = await c.ok('POST', `${T(fabric)}/install`);
    assert.deepEqual([st.installed, st.needsRestart, st.folder], [true, true, 'config/tab']);
    write(fabric, 'config.yml', 'header-footer:\n  enabled: true\n  header:\n    - "&3Viejo"\n  footer:\n    - "pie"\nyellow-number-in-tablist:\n  enabled: true\n  value: "%ping%"\n', 'config/tab');
    st = await c.ok('GET', T(fabric));
    assert.deepEqual([st.ready, st.sections.headerFooter.design, st.sections.ping.value.value, st.sections.canEditGroups], [true, null, '%ping%', false]);
    assert.deepEqual([st.sections.scoreboard, st.sections.bossbar, st.sections.groups], [null, null, []]);
    st = await c.ok('PUT', T(fabric), { hashes: st.hashes, changes: [withValue(st.sections.headerFooter.header, ['&bNuevo'])] });
    assert.equal(st.applied, 'restart', 'el mod aún no carga: se verá al reiniciar');
    assert.match(fs.readFileSync(file(fabric, 'config.yml', 'config/tab'), 'utf8'), /header:\n {4}- "&bNuevo"\n/);
    assert.match((await c.put(T(fabric), { hashes: st.hashes, addGroups: [{ name: 'vip', props: { tabprefix: 'x' } }] })).body.error, /groups\.yml/);
    await panel.stop(fabric.id);

    write(paper, 'config.yml', 'header-footer:\n  header: "sigue\n    aquí"\n');
    const broken = await c.ok('GET', T(paper));
    assert.equal(broken.ready, false);
    assert.match(broken.configError, /no pudo leer config\.yml/);
  });
});
