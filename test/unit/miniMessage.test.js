import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { gradientAt, miniColor, parseMini, plainMini, wrapMini } from '../../client/src/miniMessage.js';
import { legacyToMini } from '../../server/services/advancedMotd.js';

/** Caso de uso: la vista previa del MOTD avanzado se ve como en el juego. */
const brief = (text, opts) => parseMini(text, opts).map((s) => [s.text, s.color, ...['bold', 'italic', 'underline', 'strike', 'obf'].filter((k) => s[k])]);

describe('MiniMessage (vista previa del MOTD avanzado)', () => {
  it('colores con nombre, hex y <color:…>', () => {
    assert.deepEqual(brief('Hola <green>mundo <#ff8800>naranja <color:dark_grey>gris'), [
      ['Hola ', '#AAAAAA'],
      ['mundo ', '#55FF55'],
      ['naranja ', '#FF8800'],
      ['gris', '#555555'],
    ]);
    assert.equal(miniColor('GOLD'), '#FFAA00');
    assert.equal(miniColor('#12345'), null);
  });

  it('formato, cierres y <reset>', () => {
    assert.deepEqual(brief('<b>a</b>b <red><i><u>c</u>d</red>e <st>f<reset>g <obf>h</obfuscated>i'), [
      ['a', '#AAAAAA', 'bold'],
      ['b ', '#AAAAAA'],
      ['c', '#FF5555', 'italic', 'underline'],
      ['d', '#FF5555', 'italic'],
      ['e ', '#AAAAAA'],
      ['f', '#AAAAAA', 'strike'],
      ['g ', '#AAAAAA'],
      ['h', '#AAAAAA', 'obf'],
      ['i', '#AAAAAA'],
    ]);
    assert.deepEqual(brief('<bold>a<!bold>b'), [
      ['a', '#AAAAAA', 'bold'],
      ['b', '#AAAAAA'],
    ]);
  });

  it('degradado letra por letra; un color fijo adentro gana', () => {
    assert.deepEqual(brief('<gradient:#000000:#ffffff>abc</gradient>d'), [
      ['a', '#000000'],
      ['b', '#808080'],
      ['c', '#FFFFFF'],
      ['d', '#AAAAAA'],
    ]);
    assert.deepEqual(
      brief('<gradient:red:blue>a<white>b</white>c').map((s) => s[1]),
      ['#FF5555', '#FFFFFF', '#5555FF']
    );
    assert.equal(gradientAt(['#FF0000', '#00FF00', '#0000FF'], 2, 5), '#00FF00');
    const rainbow = brief('<rainbow>abcdef');
    assert.equal(rainbow.length, 6);
    assert.equal(rainbow[0][1], '#FF0000');
    assert.equal(new Set(rainbow.map((s) => s[1])).size, 6);
  });

  it('marcadores de jugadores, escapes y etiquetas desconocidas', () => {
    assert.equal(plainMini('<online_players>/<max_players> jugando', { online: 3, max: 50 }), '3/50 jugando');
    assert.equal(plainMini('a \\<b> c <no_existe> 1 < 2 </b> <hover:show_text:"hola <b>">x'), 'a <b> c <no_existe> 1 < 2 </b> x');
  });

  it('envuelve la selección o deja la etiqueta abierta', () => {
    assert.deepEqual(wrapMini('Hola mundo', 5, 10, '<red>', '</red>'), { text: 'Hola <red>mundo</red>', caret: 21 });
    assert.deepEqual(wrapMini('Hola', 4, 4, '<b>', '</b>'), { text: 'Hola<b>', caret: 7 });
  });

  it('el mensaje con códigos § se convierte y se ve igual', () => {
    const mini = legacyToMini('§aHola §lmundo §cfin §kx§r y <ya>');
    assert.equal(mini, '<green>Hola <bold>mundo <reset><red>fin <obfuscated>x<reset> y \\<ya>');
    assert.deepEqual(brief(mini), [
      ['Hola ', '#55FF55'],
      ['mundo ', '#55FF55', 'bold'],
      ['fin ', '#FF5555'],
      ['x', '#FF5555', 'obf'],
      [' y <ya>', '#AAAAAA'],
    ]);
  });
});

describe('Texto de TAB (vista previa de la lista de jugadores)', () => {
  it('códigos &, hex y degradados', async () => {
    const { parseTab, fillPlaceholders } = await import('../../client/src/tabText.js');
    const short = (t) => parseTab(t).map((s) => [s.text, s.color, ...['bold', 'strike'].filter((k) => s[k])]);
    assert.deepEqual(short('&a&lHola &cmundo &#FF8800x #00ff00y {#0000FF}z&r!'), [
      ['Hola ', '#55FF55', 'bold'],
      ['mundo ', '#FF5555'],
      ['x ', '#FF8800'],
      ['y ', '#00FF00'],
      ['z', '#0000FF'],
      ['!', '#FFFFFF'],
    ]);
    assert.deepEqual(short('<#000000>&mabc</#FFFFFF>d'), [
      ['a', '#000000', 'strike'],
      ['b', '#808080', 'strike'],
      ['c', '#FFFFFF', 'strike'],
      ['d', '#FFFFFF', 'strike'],
    ]);
    assert.deepEqual(short('1 < 2 <#12345> #gato'), [['1 < 2 <#12345> #gato', '#FFFFFF']]);
    assert.equal(
      fillPlaceholders('%player% (%online%) %animation:hora% %animation:no% %otro%', { player: 'Ana', online: 3, time: '18:30' }, { hora: '&7%time%' }),
      'Ana (3) &718:30 %animation:no% %otro%'
    );
  });
});
