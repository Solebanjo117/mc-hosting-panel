import '../helpers/unit-env.js';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { applyChanges, describeConfig, parseConfig } from '../../server/lib/config/index.js';
import { toJs } from '../../server/lib/config/hocon.js';

/**
 * Caso de uso: "Quiero cambiar las opciones de un plugin con un formulario, sin que el panel me
 * borre los comentarios ni me desordene el archivo."
 */
const field = (format, text, path) => {
  let nodes = describeConfig(parseConfig(format, text)).tree;
  let found;
  for (const key of path) {
    found = nodes.find((n) => n.key === key);
    nodes = found?.children || [];
  }
  return found;
};
const change = (format, text, path, value) => applyChanges(format, text, [{ path, value }]).text;

const essentials = `# Configuración de ejemplo
# segunda línea

# El prefijo del chat.
prefix: '&a[Servidor]'   # se ve en cada mensaje
teleport-cooldown: 5
ops-name-color: none
debug: no
spawn:
  # Mundo de aparición
  world: world
  height: 64.5
  "nombre raro: sí": 1
motd-lines:
  - Hola
  - 'Lee las reglas: /reglas'
blocked: [tnt, 'lava, cubo']
empty-list: []
nothing:
kits:
  - name: inicio
    items:
      - stone
description: |
  varias
  líneas
worlds: {}
last: "fin"
`;

describe('Formulario de configuración: YAML', () => {
  it('describe grupos, tipos, comentarios y listas', () => {
    const { tree, fields, locked } = describeConfig(parseConfig('yaml', essentials));
    assert.deepEqual(
      tree.map((n) => `${n.key}:${n.kind}`),
      [
        'prefix:field',
        'teleport-cooldown:field',
        'ops-name-color:field',
        'debug:field',
        'spawn:group',
        'motd-lines:list',
        'blocked:list',
        'empty-list:list',
        'nothing:field',
        'kits:locked',
        'description:locked',
        'worlds:group',
        'last:field',
      ]
    );
    assert.equal(fields, 12);
    assert.equal(locked, 2);
    assert.deepEqual([tree[0].value, tree[0].type, tree[0].comment], ['&a[Servidor]', 'string', 'El prefijo del chat.']);
    assert.deepEqual([tree[1].value, tree[1].type], [5, 'int']);
    assert.deepEqual([tree[3].value, tree[3].type], [false, 'bool'], 'yes/no es verdadero/falso en YAML 1.1');
    assert.deepEqual(field('yaml', essentials, ['spawn', 'world']).comment, 'Mundo de aparición');
    assert.equal(field('yaml', essentials, ['spawn', 'height']).type, 'float');
    assert.equal(field('yaml', essentials, ['spawn', 'nombre raro: sí']).value, 1);
    assert.deepEqual(tree[5].value, ['Hola', 'Lee las reglas: /reglas']);
    assert.deepEqual(tree[6].value, ['tnt', 'lava, cubo']);
    assert.equal(tree[8].type, 'null');
  });

  it('cambia solo el valor y conserva comentarios, comillas y orden', () => {
    let out = change('yaml', essentials, ['teleport-cooldown'], 30);
    assert.equal(out, essentials.replace('teleport-cooldown: 5', 'teleport-cooldown: 30'));
    out = change('yaml', essentials, ['prefix'], "&b[Mi 'server']");
    assert.ok(out.includes(`prefix: '&b[Mi ''server'']'   # se ve en cada mensaje`), out);
    out = change('yaml', essentials, ['debug'], true);
    assert.ok(out.includes('\ndebug: true\n'));
    out = change('yaml', essentials, ['spawn', 'world'], 'mundo: nuevo');
    assert.ok(out.includes(`  world: 'mundo: nuevo'\n`), 'un texto con ": " se pone entre comillas');
    out = change('yaml', essentials, ['last'], 'dice "hola"');
    assert.ok(out.includes('last: "dice \\"hola\\""'));
    out = change('yaml', essentials, ['nothing'], 'algo');
    assert.ok(out.includes('\nnothing: algo\n'));
  });

  it('un texto que parece número o sí/no se guarda como texto', () => {
    for (const v of ['true', '123', 'no', 'null', '~', '', ' con espacios ', '- guion', '#gato', '*x', '[a]']) {
      const out = change('yaml', essentials, ['ops-name-color'], v);
      assert.equal(field('yaml', out, ['ops-name-color']).value, v, `"${v}"`);
      assert.equal(field('yaml', out, ['ops-name-color']).type, 'string', `"${v}"`);
    }
  });

  it('edita listas en bloque y en línea', () => {
    let out = change('yaml', essentials, ['motd-lines'], ['Uno', 'Dos: tres', 'Cuatro']);
    assert.ok(out.includes(`motd-lines:\n  - Uno\n  - 'Dos: tres'\n  - Cuatro\nblocked:`), out);
    out = change('yaml', essentials, ['motd-lines'], []);
    assert.ok(out.includes('motd-lines: []\nblocked:'), out);
    assert.deepEqual(field('yaml', out, ['motd-lines']).value, []);
    out = change('yaml', essentials, ['blocked'], ['tnt', 'a, b', 'bedrock']);
    assert.ok(out.includes(`blocked: [tnt, 'a, b', bedrock]`), out);
    out = change('yaml', essentials, ['empty-list'], ['x']);
    assert.ok(out.includes('empty-list: [x]'));
  });

  it('varios cambios a la vez y con saltos de línea de Windows', () => {
    const crlf = essentials.replace(/\n/g, '\r\n');
    const { text, changed } = applyChanges('yaml', crlf, [
      { path: ['teleport-cooldown'], value: 9 },
      { path: ['spawn', 'height'], value: 70 },
      { path: ['motd-lines'], value: ['A', 'B'] },
      { path: ['debug'], value: false }, // igual que estaba: no cuenta
    ]);
    assert.equal(changed, 3);
    assert.ok(text.includes('teleport-cooldown: 9\r\n') && text.includes('  height: 70\r\n') && text.includes('motd-lines:\r\n  - A\r\n  - B\r\nblocked'));
    assert.ok(!/[^\r]\n/.test(text), 'no mezcla saltos de línea');
  });

  it('una lista con todos sus elementos entre comillas las conserva', () => {
    const text = 'header:\n  - "&aHola"\n  - ""\nfooter:\n  - \'uno\'\n';
    assert.equal(change('yaml', text, ['header'], ['&bAdiós', 'dos']), 'header:\n  - "&bAdiós"\n  - "dos"\nfooter:\n  - \'uno\'\n');
    assert.equal(change('yaml', text, ['footer'], ["it's"]), 'header:\n  - "&aHola"\n  - ""\nfooter:\n  - \'it\'\'s\'\n');
  });

  it('listas al mismo nivel que la clave (estilo de Bukkit)', () => {
    const text = 'a:\n- uno\n- dos\nb: 1\n';
    assert.deepEqual(field('yaml', text, ['a']).value, ['uno', 'dos']);
    assert.equal(field('yaml', text, ['b']).value, 1);
    assert.equal(change('yaml', text, ['a'], ['x']), 'a:\n- x\nb: 1\n');
  });

  it('rechaza lo que no se puede editar y los tipos equivocados', () => {
    assert.throws(() => change('yaml', essentials, ['kits'], ['x']), /no se puede editar/);
    assert.throws(() => change('yaml', essentials, ['teleport-cooldown'], 'cinco'), /debe ser un número/);
    assert.throws(() => change('yaml', essentials, ['debug'], 'true'), /sí o no/);
    assert.throws(() => change('yaml', essentials, ['no-existe'], 1), /ya no está/);
    assert.throws(() => change('yaml', essentials, ['prefix'], 'dos\nlíneas'), /saltos de línea/);
  });

  it('avisa cuando el archivo usa algo que no sabe leer', () => {
    assert.throws(() => parseConfig('yaml', 'a: "sigue\n  aquí"\n'), /otra línea/);
    assert.throws(() => parseConfig('yaml', 'a: 1\n---\nb: 2\n'), /varios documentos/);
    assert.throws(() => parseConfig('yaml', '- a\n- b\n'), /lista/);
    assert.throws(() => parseConfig('yaml', 'a:\n\tb: 1\n'), /tabuladores/);
  });
});

const forge = `
#General settings
[general]
	#How far mobs spawn
	#Range: 8 ~ 128
	spawnRange = 24
	#Range: 0.0 ~ 1.0
	chance = 0.5
	#Allowed Values: EASY, NORMAL, HARD
	mode = "NORMAL"
	enabled = true
	blacklist = ["minecraft:zombie", "minecraft:creeper"]
	bigList = [
		1,
		2
	]
	path = 'C:\\mods'

	[general.inner]
		name = "x" # comentario

[[entries]]
	id = 1
[[entries]]
	id = 2

[other]
	when = 2024-01-01T00:00:00Z
`;

describe('Formulario de configuración: TOML', () => {
  it('lee tablas, rangos y valores permitidos', () => {
    const f = (...p) => field('toml', forge, p);
    assert.equal(f('general').comment, 'General settings');
    assert.deepEqual([f('general', 'spawnRange').value, f('general', 'spawnRange').min, f('general', 'spawnRange').max], [24, 8, 128]);
    assert.deepEqual(f('general', 'mode').options, ['EASY', 'NORMAL', 'HARD']);
    assert.deepEqual(f('general', 'blacklist').value, ['minecraft:zombie', 'minecraft:creeper']);
    assert.deepEqual([f('general', 'bigList').value, f('general', 'bigList').itemType], [[1, 2], 'number']);
    assert.equal(f('general', 'path').value, 'C:\\mods');
    assert.equal(f('general', 'inner', 'name').value, 'x');
    assert.equal(f('entries').kind, 'locked');
    assert.equal(f('other', 'when').kind, 'locked');
  });

  it('guarda sin tocar el resto y respeta el tipo decimal', () => {
    let out = change('toml', forge, ['general', 'spawnRange'], 64);
    assert.equal(out, forge.replace('spawnRange = 24', 'spawnRange = 64'));
    out = change('toml', forge, ['general', 'chance'], 1);
    assert.ok(out.includes('chance = 1.0'), 'Forge restablece un decimal escrito como entero');
    assert.throws(() => change('toml', forge, ['general', 'spawnRange'], 1.5), /entero/);
    out = change('toml', forge, ['general', 'inner', 'name'], 'con "comillas"');
    assert.ok(out.includes('name = "con \\"comillas\\"" # comentario'));
    out = change('toml', forge, ['general', 'blacklist'], ['minecraft:bat']);
    assert.ok(out.includes('blacklist = ["minecraft:bat"]'));
    out = change('toml', forge, ['general', 'bigList'], [3, 4, 5]);
    assert.ok(out.includes('bigList = [\n\t\t3,\n\t\t4,\n\t\t5\n\t]'), out);
    out = change('toml', forge, ['general', 'path'], 'D:\\otra');
    assert.ok(out.includes("path = 'D:\\otra'"));
  });
});

const hocon = `# MiniMOTD Main Configuration

# Enable server list icon related features
icon-enabled=true
motds=[
    {
        # Set the icon
        icon=random
        line1="<rainbow>Hola \\"mundo\\""
        line2="dos"
    }
]
player-count-settings {
    fake-players {
        fake-players="25%"
        fake-players-enabled=false
    }
    max-players=69
    servers=[]
}
url = \${base}/x
`;

describe('Formulario de configuración: HOCON y JSON', () => {
  it('lee HOCON de Configurate', () => {
    const js = toJs(parseConfig('hocon', hocon));
    assert.equal(js['icon-enabled'], true);
    assert.deepEqual(js.motds, [{ icon: 'random', line1: '<rainbow>Hola "mundo"', line2: 'dos' }]);
    assert.equal(js['player-count-settings']['fake-players']['fake-players'], '25%');
    assert.equal(js['player-count-settings']['max-players'], 69);
    assert.equal(field('hocon', hocon, ['icon-enabled']).comment, 'Enable server list icon related features');
    assert.equal(field('hocon', hocon, ['motds']).kind, 'locked');
    assert.equal(field('hocon', hocon, ['url']).kind, 'locked');
  });

  it('cambia valores de HOCON', () => {
    let out = change('hocon', hocon, ['player-count-settings', 'max-players'], 20);
    assert.equal(out, hocon.replace('max-players=69', 'max-players=20'));
    out = change('hocon', hocon, ['player-count-settings', 'servers'], ['lobby', 'survival']);
    assert.ok(out.includes('servers=["lobby", "survival"]'));
    out = change('hocon', hocon, ['player-count-settings', 'fake-players', 'fake-players'], '=42');
    assert.ok(out.includes('fake-players="=42"'));
  });

  it('JSON con comentarios y listas de varias líneas', () => {
    const json = '{\n  // modo\n  "mode": "fast",\n  "limit": 10,\n  "ratio": 0.25,\n  "nested": { "on": false, "list": [\n    "a",\n    "b"\n  ] },\n  "objs": [{ "a": 1 }],\n  "nada": null\n}\n';
    assert.equal(field('json', json, ['mode']).comment, 'modo');
    assert.equal(field('json', json, ['objs']).kind, 'locked');
    let out = change('json', json, ['nested', 'on'], true);
    assert.equal(out, json.replace('"on": false', '"on": true'));
    out = change('json', json, ['nested', 'list'], ['x', 'y', 'z']);
    assert.deepEqual(JSON.parse(out.replace('// modo', '')).nested.list, ['x', 'y', 'z']);
    assert.ok(out.includes('[\n    "x",\n    "y",\n    "z"\n  ]'), out);
    out = change('json', json, ['mode'], 'línea\ncon "comillas"');
    assert.equal(JSON.parse(out.replace('// modo', '')).mode, 'línea\ncon "comillas"');
    assert.throws(() => parseConfig('json', '[1, 2]'), /lista/);
    assert.throws(() => parseConfig('json', '{ "a": 1'), /llave/);
  });
});

describe('Formulario de configuración: .properties', () => {
  const props = '# Opciones de Lithium\nmixin.ai.pathing=true\nmixin.world.block_entity_ticking = false\nname=Mi servidor\nlevel\\ name=mundo\nlimit=10\n';
  it('lee y cambia valores', () => {
    assert.equal(field('properties', props, ['mixin.ai.pathing']).value, true);
    assert.equal(field('properties', props, ['mixin.ai.pathing']).comment, 'Opciones de Lithium');
    assert.equal(field('properties', props, ['level name']).value, 'mundo');
    let out = change('properties', props, ['mixin.world.block_entity_ticking'], true);
    assert.equal(out, props.replace('ticking = false', 'ticking = true'));
    out = change('properties', props, ['name'], 'Año: 2026');
    assert.ok(out.includes('name=A\\u00f1o\\: 2026\n'), out);
    assert.equal(field('properties', out, ['name']).value, 'Año: 2026');
    out = change('properties', props, ['name'], '123');
    assert.ok(out.includes('name=123\n'));
  });
});
