import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startMocks } from '../helpers/mocks.js';
import { startPanel, hasJava } from '../helpers/panel.js';
import { makePng } from '../helpers/zip.js';
import { parseHocon, toJs } from '../../server/lib/config/hocon.js';

/**
 * Casos de uso:
 *  - "Quiero que mi servidor muestre varios mensajes que roten, con degradados y un ícono por mensaje."
 *  - "Quiero cambiarlos desde el panel y que se apliquen sin reiniciar."
 */
describe('MOTD avanzado (MiniMOTD)', { skip: !hasJava() && 'Se necesita Java' }, () => {
  let mocks;
  let panel;
  let c;
  let paper;
  const M = (s) => `/api/servers/${s.id}/motd`;
  const conf = (s, dir = 'plugins') => path.join(panel.serverDir(s.id), dir, 'MiniMOTD', 'main.conf');
  const readConf = (s, dir) => toJs(parseHocon(fs.readFileSync(conf(s, dir), 'utf8')));
  const icon = `data:image/png;base64,${makePng(64, 64).toString('base64')}`;

  before(async () => {
    mocks = await startMocks();
    panel = await startPanel({ mocks });
    c = panel.client;
    paper = await panel.createServer({ name: 'Con estilo', type: 'paper', mcVersion: '1.21.4' });
    await c.ok('PUT', `/api/servers/${paper.id}/properties`, { motd: '§aBienvenidos §la <todos>\n§7Supervivencia', 'max-players': '30' });
  });
  after(async () => {
    await panel?.close();
    await mocks?.close();
  });

  it('no está en Vanilla ni en Forge', async () => {
    const v = await panel.createServer({ name: 'Vanilla', type: 'vanilla', mcVersion: '1.21.4' });
    const st = await c.ok('GET', M(v));
    assert.equal(st.supported, false);
    assert.match(st.reason, /Paper/);
    assert.equal((await c.post(`${M(v)}/install`)).status, 400);
    assert.equal((await c.put(M(v), { motds: [{ line1: 'a', line2: '' }] })).status, 400);
  });

  it('al activarlo instala MiniMOTD y conserva el mensaje que ya tenía', async () => {
    let st = await c.ok('GET', M(paper));
    assert.deepEqual([st.supported, st.installed, st.active], [true, false, false]);
    assert.equal(st.config.motds[0].line1, '<green>Bienvenidos <bold>a \\<todos>', 'vista previa de la conversión');
    assert.equal((await c.put(M(paper), st.config)).status, 409, 'primero hay que activarlo');

    st = await c.ok('POST', `${M(paper)}/install`);
    assert.deepEqual([st.installed, st.active, st.needsRestart, st.realMaxPlayers], [true, true, false, 30]);
    assert.ok(fs.existsSync(path.join(panel.serverDir(paper.id), 'plugins', 'minimotd-1.0.0.jar')));
    const js = readConf(paper);
    assert.deepEqual(js.motds, [{ icon: 'random', line1: '<green>Bienvenidos <bold>a \\<todos>', line2: '<gray>Supervivencia' }]);
    assert.equal(js['motd-enabled'], true);
    assert.equal(js['icon-enabled'], false, 'el ícono del servidor sigue siendo el de siempre');
    assert.equal(js['player-count-settings']['max-players-enabled'], false, 'no cambia el máximo de jugadores por sorpresa');
    assert.equal(js['player-count-settings']['max-players'], 30);
  });

  it('guarda varios mensajes y el contador, y valida lo que llega', async () => {
    const config = {
      motds: [
        { line1: '<gradient:#ff5555:#ffaa00>Fin de semana</gradient> "doble XP"', line2: '<gray><online_players>/<max_players> jugando' },
        { line1: '<rainbow>Evento', line2: '' },
      ],
      players: { maxEnabled: true, max: 100, fakeEnabled: true, fake: '3:6', hideCount: false },
    };
    const st = await c.ok('PUT', M(paper), config);
    assert.equal(st.applied, 'offline');
    assert.equal(st.config.motds.length, 2);
    const js = readConf(paper);
    assert.equal(js.motds[0].line1, '<gradient:#ff5555:#ffaa00>Fin de semana</gradient> "doble XP"');
    assert.equal(js.motds[1].icon, 'random');
    assert.deepEqual(js['player-count-settings']['fake-players'], { 'fake-players': '3:6', 'fake-players-enabled': true });
    assert.equal(js['player-count-settings']['max-players'], 100);
    assert.equal(js['player-count-settings']['just-x-more-settings']['x-value'], 3, 'lo que no se manda se conserva');

    const bad = async (patch, rx) => assert.match((await c.put(M(paper), { ...config, ...patch })).body.error, rx);
    await bad({ motds: [] }, /al menos un mensaje/);
    await bad({ motds: [{ line1: '§aHola', line2: '' }] }, /códigos §/);
    await bad({ motds: [{ line1: 'x'.repeat(401), line2: '' }] }, /demasiado larga/);
    await bad({ motds: Array.from({ length: 21 }, () => ({ line1: 'a', line2: '' })) }, /Máximo 20/);
    await bad({ motds: [{ line1: 'a', line2: '', icon: 'no-existe' }] }, /ya no existe/);
    await bad({ players: { fake: '6:3' } }, /contador falso/);
    await bad({ players: { fake: 'muchos' } }, /contador falso/);
    await bad({ players: { max: -1 } }, /máximo de jugadores/);
    assert.equal(readConf(paper).motds.length, 2, 'un guardado inválido no cambia el archivo');
  });

  it('íconos: se suben, se asignan a un mensaje y se quitan', async () => {
    assert.match((await c.put(`${M(paper)}/icons/mal nombre`, { png: icon })).body.error, /nombre del ícono/);
    assert.match((await c.put(`${M(paper)}/icons/grande`, { png: makePng(128, 128).toString('base64') })).body.error, /64×64/);
    let st = await c.ok('PUT', `${M(paper)}/icons/evento`, { png: icon });
    assert.deepEqual(
      st.icons.map((i) => i.name),
      ['evento']
    );
    const img = await c.request('GET', `${M(paper)}/icons/evento`, { raw: true });
    assert.equal(img.headers.get('content-type'), 'image/png');
    assert.equal((await c.get(`${M(paper)}/icons/..%2Fmain`)).status, 404);

    st = await c.ok('PUT', M(paper), { iconEnabled: true, motds: [{ line1: '<rainbow>Evento', line2: '', icon: 'evento' }] });
    assert.equal(readConf(paper)['icon-enabled'], true);
    assert.equal(readConf(paper).motds[0].icon, 'evento');
    st = await c.ok('DELETE', `${M(paper)}/icons/evento`);
    assert.deepEqual(st.icons, []);
    assert.equal(readConf(paper).motds[0].icon, 'random', 'el mensaje que lo usaba vuelve a "al azar"');
    assert.ok(!fs.existsSync(path.join(panel.serverDir(paper.id), 'plugins', 'MiniMOTD', 'icons', 'evento.png')));
  });

  it('con el servidor encendido se aplica con "minimotd reload"', async () => {
    await panel.start(paper.id);
    let st = await c.ok('PUT', M(paper), { motds: [{ line1: '<green>En vivo', line2: '' }] });
    assert.equal(st.applied, 'reloaded');
    assert.ok((await panel.consoleText(paper.id)).includes('> minimotd reload'));
    st = await c.ok('PUT', M(paper), { motds: [{ line1: 'ROMPER', line2: '' }] });
    assert.equal(st.applied, 'failed', 'avisa si el plugin rechaza la configuración');
    await c.ok('PUT', M(paper), { motds: [{ line1: '<green>En vivo', line2: '<gray>dos' }] });
  });

  it('la página pública y el mantenimiento usan el mensaje avanzado', async () => {
    await c.ok('PUT', `/api/servers/${paper.id}/public`, { enabled: true });
    let page = await c.ok('GET', `/api/public/${paper.id}`);
    assert.deepEqual([page.motd, page.motdFormat], ['<green>En vivo\n<gray>dos', 'mini']);

    const before = fs.readFileSync(conf(paper), 'utf8');
    await c.ok('POST', `/api/servers/${paper.id}/maintenance`, { message: 'Volvemos <pronto>', until: 'hoy 20:00' });
    assert.deepEqual(readConf(paper).motds, [{ icon: 'random', line1: '<gold>🔧 Volvemos \\<pronto>', line2: '<gray>hoy 20:00' }]);
    let st = await c.ok('GET', M(paper));
    assert.equal(st.maintenance, true);
    assert.match((await c.put(M(paper), st.config)).body.error, /mantenimiento/);
    await c.ok('DELETE', `/api/servers/${paper.id}/maintenance`);
    assert.equal(fs.readFileSync(conf(paper), 'utf8'), before, 'al terminar vuelve el mensaje de antes');
    await panel.stop(paper.id);

    // Apagado desde el formulario: vuelve a mandar server.properties.
    st = await c.ok('PUT', M(paper), { ...st.config, motds: [{ line1: 'a', line2: '' }], motdEnabled: false });
    assert.equal(st.active, false);
    page = await c.ok('GET', `/api/public/${paper.id}`);
    assert.equal(page.motdFormat, 'legacy');
    assert.match(page.motd, /Bienvenidos/);
  });

  it('instalado con el servidor encendido pide reiniciar; en Fabric usa config/MiniMOTD', async () => {
    const fabric = await panel.createServer({ name: 'Mods', type: 'fabric', mcVersion: '1.21.4' });
    await panel.start(fabric.id);
    let st = await c.ok('POST', `${M(fabric)}/install`);
    assert.deepEqual([st.installed, st.needsRestart, st.loaded], [true, true, false]);
    assert.ok(fs.existsSync(path.join(panel.serverDir(fabric.id), 'mods', 'minimotd-1.0.0.jar')));
    assert.ok(fs.existsSync(conf(fabric, 'config')));
    st = await c.ok('PUT', M(fabric), { motds: [{ line1: 'Hola', line2: '' }] });
    assert.equal(st.applied, 'restart');
    assert.ok(!(await panel.consoleText(fabric.id)).includes('minimotd reload'), 'no manda el comando si el mod aún no carga');
    await panel.stop(fabric.id);
  });

  it('lee el main.conf como lo deja MiniMOTD (con sus comentarios)', async () => {
    fs.writeFileSync(
      conf(paper),
      `# MiniMOTD Main Configuration

# Enable server list icon related features
icon-enabled=true
# Enable MOTD-related features
motd-enabled=true
# The list of MOTDs to display
# 
#  - Supported placeholders: <online_players>, <max_players>
motds=[
    {
        # Set the icon to use with this MOTD
        #    ex: icon="myIconFile"
        icon=random
        line1="<rainbow>MiniMOTD Default"
        line2="MiniMessage <gradient:blue:red>Gradients"
    },
    {
        icon=random
        line1="<blue>Another <bold><red>MOTD"
        line2="<italic><underlined><gradient:red:green>much wow"
    }
]
player-count-settings {
    # Should the displayed online player count be allowed to exceed the displayed maximum player count?
    allow-exceeding-maximum=false
    disable-player-list-hover=false
    # Settings for the fake player count feature
    fake-players {
        fake-players="25%"
        fake-players-enabled=false
    }
    hide-player-count=false
    just-x-more-settings {
        just-x-more-enabled=false
        x-value=3
    }
    max-players=69
    max-players-enabled=true
    servers=[]
}
`
    );
    const st = await c.ok('GET', M(paper));
    assert.equal(st.configError, null);
    assert.equal(st.config.motds.length, 2);
    assert.equal(st.config.motds[1].line2, '<italic><underlined><gradient:red:green>much wow');
    assert.deepEqual([st.config.players.max, st.config.players.maxEnabled, st.config.players.fake, st.config.iconEnabled], [69, true, '25%', true]);

    fs.writeFileSync(conf(paper), 'motds=[ {');
    const broken = await c.ok('GET', M(paper));
    assert.match(broken.configError, /No se pudo leer/);
    assert.equal(broken.config.motds.length, 1, 'ofrece empezar del mensaje de server.properties');
  });
});
