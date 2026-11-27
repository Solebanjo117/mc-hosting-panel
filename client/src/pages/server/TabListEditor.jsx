import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../api.js';
import { MC_COLORS } from '../../mcText.js';
import { fillPlaceholders, parseTab } from '../../tabText.js';
import { PlayerHead, useAction, useToast } from '../../ui.jsx';
import { Segments } from './McText.jsx';

/**
 * Lista de jugadores con el plugin TAB: encabezado y pie, prefijos por rango, marcador lateral y
 * barra superior, cada uno con su vista previa. El servidor dice qué valores hay en los archivos de
 * TAB (cada uno con su archivo y camino) y aquí solo se mandan los que cambian.
 */

const key = (r) => `${r.file}:${JSON.stringify(r.path)}`;
const asDraft = (r) => (Array.isArray(r.value) ? r.value.join('\n') : r.value);

/** Todas las referencias editables que vienen en el estado. */
function collect(value, out = []) {
  if (Array.isArray(value)) for (const v of value) collect(v, out);
  else if (value && typeof value === 'object') {
    if (typeof value.file === 'string' && Array.isArray(value.path)) out.push(value);
    else for (const v of Object.values(value)) collect(v, out);
  }
  return out;
}

const PLACEHOLDERS = [
  ['%player%', 'Nombre del jugador'],
  ['%online%', 'Jugadores conectados'],
  ['%ping%', 'Ping del jugador'],
  ['%world%', 'Mundo donde está'],
  ['%worldonline%', 'Jugadores en su mundo'],
  ['%group%', 'Rango del jugador'],
  ['%staffonline%', 'Staff conectado'],
  ['%date%', 'Fecha'],
  ['%time%', 'Hora'],
  ['%memory-used%', 'Memoria en uso (MB)'],
  ['%memory-max%', 'Memoria máxima (MB)'],
  ['%health%', 'Vida del jugador'],
];

const GROUP_FIELDS = [
  ['tabprefix', 'Antes del nombre, en la lista'],
  ['tabsuffix', 'Después del nombre, en la lista'],
  ['tagprefix', 'Antes del nombre, sobre la cabeza'],
  ['tagsuffix', 'Después del nombre, sobre la cabeza'],
  ['customtabname', 'Nombre que se muestra en la lista'],
];

const BAR_COLORS = { BLUE: '#00B7EC', GREEN: '#1DD700', PINK: '#EC00B8', PURPLE: '#7B00EC', RED: '#EC3500', WHITE: '#ECECEC', YELLOW: '#E9EC00' };
const BAR_COLOR_NAMES = { BLUE: 'Azul', GREEN: 'Verde', PINK: 'Rosa', PURPLE: 'Morado', RED: 'Rojo', WHITE: 'Blanco', YELLOW: 'Amarillo' };
const BAR_STYLES = { PROGRESS: 'Lisa', NOTCHED_6: '6 segmentos', NOTCHED_10: '10 segmentos', NOTCHED_12: '12 segmentos', NOTCHED_20: '20 segmentos' };

const pad = (n) => String(n).padStart(2, '0');

/** Valores de ejemplo para la vista previa. */
function sampleValues(server, player, group) {
  const d = new Date();
  return {
    player,
    online: 3,
    staffonline: 1,
    ping: 42,
    world: 'world',
    worldonline: 3,
    group,
    server: server.name,
    health: 20,
    date: `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()}`,
    time: `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`,
    'memory-used': 1024,
    'memory-max': 4096,
    'luckperms-prefix': '',
    'luckperms-suffix': '',
    'vault-prefix': '',
    'vault-suffix': '',
  };
}

function Line({ text, values, animations, base }) {
  return <Segments segs={parseTab(fillPlaceholders(text, values, animations), base)} />;
}

function Pitch() {
  return (
    <ul className="small muted" style={{ margin: 0, paddingLeft: '1.2rem' }}>
      <li>Un encabezado y un pie en la lista de jugadores (la que sale con la tecla Tab).</li>
      <li>Prefijos por rango, como [Admin], en la lista y sobre la cabeza de cada jugador.</li>
      <li>Un marcador a la derecha de la pantalla y una barra con texto arriba.</li>
    </ul>
  );
}

export default function TabListEditor({ server, running }) {
  const [status, setStatus] = useState(null);
  const [draft, setDraft] = useState({});
  const [original, setOriginal] = useState({});
  const [added, setAdded] = useState([]); // rangos nuevos: { name, props }
  const [removed, setRemoved] = useState([]);
  const [tab, setTab] = useState('header');
  const [board, setBoard] = useState(null);
  const [bar, setBar] = useState(null);
  const [newGroup, setNewGroup] = useState({ name: '', prefix: '' });
  const [hex, setHex] = useState('#ff8800');
  const [grad, setGrad] = useState(['#55ffff', '#ff55ff']);
  const active = useRef(null); // { k, el }: el último campo de texto en el que se escribió
  const caret = useRef(null);
  const [run, busy] = useAction();
  const toast = useToast();

  const show = useCallback((st) => {
    setStatus(st);
    const values = Object.fromEntries(collect(st.sections || {}).map((r) => [key(r), asDraft(r)]));
    setDraft(values);
    setOriginal(values);
    setAdded([]);
    setRemoved([]);
  }, []);
  const load = useCallback(() => api(`/servers/${server.id}/tablist`).then(show), [server.id, show]);
  // Al encender o apagar el servidor cambia si TAB ya cargó; no se recarga si hay algo sin guardar.
  const dirtyRef = useRef(false);
  useEffect(() => {
    if (!dirtyRef.current) load().catch(() => {});
  }, [load, running]);

  useLayoutEffect(() => {
    if (!caret.current) return;
    const { el, pos } = caret.current;
    caret.current = null;
    el.focus();
    el.setSelectionRange(pos, pos);
  });

  const s = status?.sections;
  const refs = useMemo(() => Object.fromEntries(collect(s || {}).map((r) => [key(r), r])), [s]);
  const changed = Object.keys(draft).filter((k) => draft[k] !== original[k]);
  const dirty = changed.length > 0 || added.length > 0 || removed.length > 0;
  dirtyRef.current = dirty;

  if (!status) return null;
  const title = (
    <h2 className="grow" style={{ margin: 0 }}>
      Lista de jugadores (tecla Tab)
    </h2>
  );
  if (!status.supported) {
    return (
      <section className="panel stack">
        {title}
        <p className="note">{status.reason}</p>
      </section>
    );
  }
  if (!status.installed) {
    return (
      <section className="panel stack">
        {title}
        <p style={{ margin: 0 }}>
          Con el plugin gratuito <strong>TAB</strong> puedes personalizar lo que ven los jugadores al entrar:
        </p>
        <Pitch />
        <div className="row">
          <button className="btn-go" disabled={busy} onClick={() => run(() => api(`/servers/${server.id}/tablist/install`, { method: 'POST' }).then(show), 'TAB instalado')}>
            {busy ? 'Instalando…' : 'Instalar TAB'}
          </button>
          <span className="faint small">Se instala desde Modrinth. Lo puedes quitar cuando quieras en Plugins.</span>
        </div>
      </section>
    );
  }
  if (!status.ready) {
    return (
      <section className="panel stack">
        {title}
        <p className="note" style={{ margin: 0 }}>
          {status.configError ||
            (status.running
              ? 'TAB crea sus archivos cuando el servidor enciende con él instalado. Reinicia el servidor y vuelve aquí.'
              : 'TAB crea sus archivos la primera vez que el servidor enciende con él instalado. Enciende el servidor y vuelve aquí.')}
        </p>
        <div>
          <button disabled={busy} onClick={() => run(load)}>
            Volver a revisar
          </button>
        </div>
      </section>
    );
  }

  const val = (r) => (r ? (draft[key(r)] ?? '') : '');
  const set = (r, v) => setDraft((d) => ({ ...d, [key(r)]: v }));
  const lines = (r) => (r ? String(val(r)).split('\n') : []);

  /** Pone un código en el campo donde está el cursor; con texto seleccionado lo envuelve. */
  const insert = (open, close = '') => {
    const a = active.current;
    if (!a?.el?.isConnected) return toast('Haz clic primero en el texto donde lo quieres poner', 'error');
    const { el, k } = a;
    const text = el.value;
    const start = el.selectionStart ?? text.length;
    const end = el.selectionEnd ?? text.length;
    const wrap = close && start !== end;
    const next = wrap ? `${text.slice(0, start)}${open}${text.slice(start, end)}${close}${text.slice(end)}` : `${text.slice(0, start)}${open}${text.slice(end)}`;
    caret.current = { el, pos: wrap ? end + open.length + close.length : start + open.length };
    if (a.onChange) a.onChange(next);
    else setDraft((d) => ({ ...d, [k]: next }));
    return undefined;
  };
  const focusProps = (k, onChange) => ({ onFocus: (e) => (active.current = { k, el: e.target, onChange }) });

  const text = (r, label, hint) =>
    r && (
      <label className="field" style={{ margin: 0 }}>
        <span>
          {label}
          {hint && <span className="faint"> · {hint}</span>}
        </span>
        <input className="mono" value={val(r)} maxLength={500} spellCheck={false} onChange={(e) => set(r, e.target.value)} {...focusProps(key(r))} />
      </label>
    );
  const area = (r, label, hint) =>
    r && (
      <label className="field" style={{ margin: 0 }}>
        <span>
          {label}
          <span className="faint"> · {hint || 'una línea de texto por renglón'}</span>
        </span>
        <textarea className="mono" rows={Math.min(14, Math.max(3, lines(r).length + 1))} value={val(r)} spellCheck={false} onChange={(e) => set(r, e.target.value)} {...focusProps(key(r))} />
      </label>
    );
  const check = (r, label, hint) =>
    r && (
      <label className="check">
        <input type="checkbox" checked={Boolean(val(r))} onChange={(e) => set(r, e.target.checked)} />
        <span>
          {label}
          {hint && (
            <span className="faint" style={{ display: 'block' }}>
              {hint}
            </span>
          )}
        </span>
      </label>
    );
  const choice = (r, label, options) =>
    r &&
    (options[val(r)] ? (
      <label className="field" style={{ margin: 0 }}>
        <span>{label}</span>
        <select value={val(r)} onChange={(e) => set(r, e.target.value)}>
          {Object.entries(options).map(([v, l]) => (
            <option key={v} value={v}>
              {l}
            </option>
          ))}
        </select>
      </label>
    ) : (
      text(r, label, 'usa una animación o un dato del servidor')
    ));

  const save = () =>
    run(async () => {
      const changes = changed.map((k) => ({ file: refs[k].file, path: refs[k].path, value: Array.isArray(refs[k].value) ? String(draft[k]).split('\n') : draft[k] }));
      const st = await api(`/servers/${server.id}/tablist`, { method: 'PUT', body: { hashes: status.hashes, changes, addGroups: added, removeGroups: removed } });
      show(st);
      return st;
    }).then((st) => {
      if (!st) return;
      if (st.applied === 'failed') toast('Se guardó, pero TAB no pudo cargar el archivo. Revisa la consola del servidor.', 'error');
      else toast({ reloaded: 'Guardado y aplicado en el servidor', restart: 'Guardado. Se verá después de reiniciar el servidor.' }[st.applied] || 'Guardado');
    });

  // --- Vistas previas -------------------------------------------------------------------
  const anim = s.animations || {};
  const groups = s.groups.filter((g) => !removed.includes(g.name));
  const defaults = groups.find((g) => g.name === '_DEFAULT_');
  const prop = (g, p) => (g?.props?.[p] ? val(g.props[p]) : g?.draft?.[p]) ?? (defaults?.props?.[p] ? val(defaults.props[p]) : '');
  const allGroups = [...groups, ...added.map((g) => ({ name: g.name, draft: g.props, isNew: true }))];
  const samplePlayers = [
    ...allGroups
      .filter((g) => g.name !== '_DEFAULT_')
      .slice(0, 3)
      .map((g, i) => ({ name: ['Alex', 'Notch', 'Herobrine'][i], group: g })),
    { name: 'Steve', group: defaults || { name: 'default' } },
  ];
  const namesOn = !s.names || Boolean(val(s.names.enabled));
  const me = sampleValues(server, 'Steve', 'default');

  const tabs = [
    ['header', 'Encabezado y pie', s.headerFooter],
    ['names', 'Nombres y rangos', s.names || s.nametags || s.groups.length || s.ping],
    ['board', 'Marcador', s.scoreboard],
    ['bar', 'Barra superior', s.bossbar],
  ].filter(([, , has]) => has);
  const current = tabs.some(([k]) => k === tab) ? tab : tabs[0]?.[0];
  const boardNow = s.scoreboard?.boards.find((b) => b.name === board) || s.scoreboard?.boards.find((b) => !b.condition) || s.scoreboard?.boards[0];
  const barNow = s.bossbar?.bars.find((b) => b.name === bar) || s.bossbar?.bars[0];
  const sortRef = s.nametags?.sorting;
  const sortAt = sortRef ? lines(sortRef).findIndex((l) => l.startsWith('GROUPS:')) : -1;

  return (
    <section className="panel stack">
      <div className="row">
        {title}
        {tabs.length > 1 && (
          <div className="segmented" role="tablist" aria-label="Parte de la lista de jugadores">
            {tabs.map(([k, label]) => (
              <button key={k} type="button" role="tab" aria-selected={current === k} className={current === k ? 'on' : ''} onClick={() => setTab(k)}>
                {label}
              </button>
            ))}
          </div>
        )}
      </div>
      {status.needsRestart && <p className="note">TAB se instaló con el servidor encendido. Reinícialo para que empiece a funcionar.</p>}
      {!tabs.length && <p className="note">Esta versión de TAB guarda su configuración de otra forma. Puedes cambiarla con el botón Configurar, en Plugins.</p>}

      {tabs.length > 0 && (
        <div className="stack" style={{ gap: '0.5rem' }}>
          <div className="mc-toolbar" role="toolbar" aria-label="Colores y formato">
            {Object.entries(MC_COLORS).map(([code, c]) => (
              <button
                key={code}
                type="button"
                className="mc-swatch"
                style={{ background: c.hex }}
                title={`${c.name} (&${code})`}
                aria-label={c.name}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => insert(`&${code}`)}
              />
            ))}
            <span className="mc-sep" />
            {[
              ['N', 'Negrita', 'l', { fontWeight: 700 }],
              ['C', 'Cursiva', 'o', { fontStyle: 'italic' }],
              ['S', 'Subrayado', 'n', { textDecoration: 'underline' }],
              ['T', 'Tachado (sobre espacios dibuja una línea)', 'm', { textDecoration: 'line-through' }],
              ['Normal', 'Quitar color y formato', 'r', undefined],
            ].map(([label, hint, code, style]) => (
              <button
                key={code}
                type="button"
                className="btn-sm btn-ghost mc-fmt"
                title={`${hint} (&${code})`}
                style={style}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => insert(`&${code}`)}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="mc-toolbar">
            <input type="color" className="mc-color" value={hex} onChange={(e) => setHex(e.target.value)} aria-label="Color a elegir" />
            <button type="button" className="btn-sm" onMouseDown={(e) => e.preventDefault()} onClick={() => insert(`&${hex.toUpperCase()}`)}>
              Usar este color
            </button>
            <span className="mc-sep" />
            <input type="color" className="mc-color" value={grad[0]} onChange={(e) => setGrad([e.target.value, grad[1]])} aria-label="Primer color del degradado" />
            <span className="mc-gradient" style={{ background: `linear-gradient(90deg, ${grad[0]}, ${grad[1]})` }} aria-hidden="true" />
            <input type="color" className="mc-color" value={grad[1]} onChange={(e) => setGrad([grad[0], e.target.value])} aria-label="Segundo color del degradado" />
            <button
              type="button"
              className="btn-sm"
              title="Selecciona el texto y pulsa aquí"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => insert(`<${grad[0].toUpperCase()}>`, `</${grad[1].toUpperCase()}>`)}
            >
              Degradado
            </button>
            <span className="mc-sep" />
            <select
              aria-label="Insertar un dato del servidor"
              value=""
              onChange={(e) => {
                if (e.target.value) insert(e.target.value);
              }}
            >
              <option value="">+ Dato del servidor…</option>
              {PLACEHOLDERS.map(([code, label]) => (
                <option key={code} value={code}>
                  {label} ({code})
                </option>
              ))}
            </select>
          </div>
          <p className="faint small" style={{ margin: 0 }}>
            Haz clic en un texto y elige un color o un dato para ponerlo donde está el cursor. Para el degradado, selecciona antes el texto.
          </p>
        </div>
      )}

      {current === 'header' && s.headerFooter && (
        <div className="stack">
          {check(s.headerFooter.enabled, 'Mostrar encabezado y pie en la lista de jugadores')}
          <div className="tab-preview" aria-label="Vista previa de la lista de jugadores">
            {lines(s.headerFooter.header).map((l, i) => (
              <div className="tab-hf" key={`h${i}`}>
                <Line text={l} values={me} animations={anim} />
              </div>
            ))}
            <div className="tab-rows">
              {samplePlayers.map((p) => (
                <div className="tab-row" key={p.name}>
                  <PlayerHead name={p.name} size={16} />
                  <span className="grow">
                    <Line
                      text={namesOn ? `${prop(p.group, 'tabprefix')}${prop(p.group, 'customtabname') || '%player%'}${prop(p.group, 'tabsuffix')}` : p.name}
                      values={sampleValues(server, p.name, p.group.name)}
                      animations={anim}
                    />
                  </span>
                  {s.ping && val(s.ping.enabled) && (
                    <span className="tab-ping">
                      <Line text={(s.ping.fancy && val(s.ping.fancy)) || val(s.ping.value)} values={sampleValues(server, p.name, p.group.name)} animations={anim} base={{ color: '#FFFF55' }} />
                    </span>
                  )}
                </div>
              ))}
            </div>
            {lines(s.headerFooter.footer).map((l, i) => (
              <div className="tab-hf" key={`f${i}`}>
                <Line text={l} values={me} animations={anim} />
              </div>
            ))}
          </div>
          {area(s.headerFooter.header, 'Encabezado')}
          {area(s.headerFooter.footer, 'Pie')}
          <p className="faint small" style={{ margin: 0 }}>
            Un renglón vacío deja un espacio. Los datos como %online% se muestran aquí con valores de ejemplo; en el juego llevan los reales.
            {s.headerFooter.design && s.headerFooter.design !== 'default' ? ` Editas el diseño “${s.headerFooter.design}”.` : ''}
          </p>
        </div>
      )}

      {current === 'names' && (
        <div className="stack">
          {s.names && check(s.names.enabled, 'Prefijos y sufijos en la lista de jugadores')}
          {s.nametags && check(s.nametags.enabled, 'Prefijos sobre la cabeza y orden de la lista por rango')}
          {s.ping && (
            <div className="grid-2">
              {check(s.ping.enabled, 'Número junto a cada nombre', 'Normalmente el ping.')}
              {val(s.ping.enabled) ? text(s.ping.fancy || s.ping.value, 'Qué número mostrar') : null}
            </div>
          )}
          {s.below && (
            <div className="grid-2">
              {check(s.below.enabled, 'Texto debajo del nombre, sobre la cabeza', 'Por ejemplo la vida de cada jugador.')}
              {val(s.below.enabled) ? text(s.below.fancy || s.below.value, 'Qué mostrar') : null}
            </div>
          )}

          {sortAt !== -1 && (
            <label className="field" style={{ margin: 0 }}>
              <span>
                Orden de los rangos en la lista
                <span className="faint"> · de arriba a abajo, separados por comas</span>
              </span>
              <input
                className="mono"
                value={lines(sortRef)[sortAt].slice(7)}
                spellCheck={false}
                onChange={(e) =>
                  set(
                    sortRef,
                    lines(sortRef)
                      .map((l, i) => (i === sortAt ? `GROUPS:${e.target.value.replace(/\s*,\s*/g, ',').replace(/\n/g, '')}` : l))
                      .join('\n')
                  )
                }
              />
            </label>
          )}

          {allGroups.map((g) => (
            <fieldset className="motd-card stack" key={g.name}>
              <legend>{g.name === '_DEFAULT_' ? 'Todos los jugadores (por defecto)' : `Rango ${g.name}`}</legend>
              <div className="tab-preview tab-preview-row">
                <div className="tab-row">
                  <PlayerHead name="Steve" size={16} />
                  <span className="grow">
                    <Line text={`${prop(g, 'tabprefix')}${prop(g, 'customtabname') || '%player%'}${prop(g, 'tabsuffix')}`} values={sampleValues(server, 'Steve', g.name)} animations={anim} />
                  </span>
                </div>
              </div>
              {g.isNew ? (
                <div className="grid-2">
                  {GROUP_FIELDS.slice(0, 4).map(([p, label]) => (
                    <label className="field" style={{ margin: 0 }} key={p}>
                      <span>{label}</span>
                      <input
                        className="mono"
                        value={g.draft[p] || ''}
                        maxLength={300}
                        spellCheck={false}
                        onChange={(e) => setAdded((list) => list.map((x) => (x.name === g.name ? { ...x, props: { ...x.props, [p]: e.target.value } } : x)))}
                        {...focusProps(`new:${g.name}:${p}`, (v) => setAdded((list) => list.map((x) => (x.name === g.name ? { ...x, props: { ...x.props, [p]: v } } : x))))}
                      />
                    </label>
                  ))}
                </div>
              ) : (
                <div className="grid-2">{GROUP_FIELDS.map(([p, label]) => g.props[p] && <div key={p}>{text(g.props[p], label)}</div>)}</div>
              )}
              {g.name !== '_DEFAULT_' && (
                <div>
                  <button type="button" className="btn-sm btn-stop" onClick={() => (g.isNew ? setAdded((list) => list.filter((x) => x.name !== g.name)) : setRemoved((list) => [...list, g.name]))}>
                    Quitar este rango
                  </button>
                </div>
              )}
            </fieldset>
          ))}
          {removed.length > 0 && (
            <p className="small muted" style={{ margin: 0 }}>
              Al guardar se quita{removed.length > 1 ? 'n' : ''}: {removed.join(', ')}.{' '}
              <button type="button" className="link-btn" onClick={() => setRemoved([])}>
                No quitar
              </button>
            </p>
          )}

          {s.canEditGroups ? (
            <div className="row" style={{ alignItems: 'flex-end' }}>
              <label className="field" style={{ margin: 0, width: 170 }}>
                <span>Rango nuevo</span>
                <input
                  value={newGroup.name}
                  maxLength={40}
                  placeholder="admin"
                  spellCheck={false}
                  onChange={(e) => setNewGroup({ ...newGroup, name: e.target.value.replace(/[^A-Za-z0-9_.-]/g, '') })}
                />
              </label>
              <label className="field grow" style={{ margin: 0, minWidth: 180 }}>
                <span>Prefijo</span>
                <input
                  className="mono"
                  value={newGroup.prefix}
                  maxLength={300}
                  placeholder="&c[Admin] "
                  spellCheck={false}
                  onChange={(e) => setNewGroup({ ...newGroup, prefix: e.target.value })}
                  {...focusProps('new-prefix', (v) => setNewGroup((g) => ({ ...g, prefix: v })))}
                />
              </label>
              <button
                type="button"
                disabled={!newGroup.name || !newGroup.prefix || allGroups.some((g) => g.name.toLowerCase() === newGroup.name.toLowerCase())}
                onClick={() => {
                  setAdded([...added, { name: newGroup.name, props: { tabprefix: newGroup.prefix, tagprefix: newGroup.prefix } }]);
                  setNewGroup({ name: '', prefix: '' });
                }}
              >
                Agregar rango
              </button>
            </div>
          ) : (
            <p className="faint small" style={{ margin: 0 }}>
              Los rangos se guardan en groups.yml, que aún no existe o no se pudo leer.
            </p>
          )}
          <p className="faint small" style={{ margin: 0 }}>
            El rango de cada jugador lo decide tu plugin de permisos (por ejemplo LuckPerms): el nombre de aquí debe ser el mismo que el del grupo allá.
          </p>
        </div>
      )}

      {current === 'board' && s.scoreboard && (
        <div className="stack">
          {check(s.scoreboard.enabled, 'Mostrar el marcador a la derecha de la pantalla')}
          {s.scoreboard.boards.length > 1 && (
            <label className="field" style={{ margin: 0, maxWidth: 420 }}>
              <span>Marcador a editar</span>
              <select value={boardNow.name} onChange={(e) => setBoard(e.target.value)}>
                {s.scoreboard.boards.map((b) => (
                  <option key={b.name} value={b.name}>
                    {b.name}
                    {b.condition ? ' (solo si se cumple su condición)' : ''}
                  </option>
                ))}
              </select>
            </label>
          )}
          {boardNow ? (
            <>
              {boardNow.condition && (
                <p className="faint small" style={{ margin: 0 }}>
                  Este marcador solo se muestra cuando se cumple <span className="mono">{boardNow.condition}</span>. Los demás jugadores ven el siguiente de la lista.
                </p>
              )}
              <div className="row" style={{ alignItems: 'flex-start', gap: '1.25rem' }}>
                <div className="stack grow" style={{ minWidth: 260 }}>
                  {text(boardNow.title, 'Título')}
                  {area(boardNow.lines, 'Líneas', 'una por renglón; con || lo de la derecha queda pegado al borde')}
                </div>
                <div className="tab-preview tab-board" aria-label="Vista previa del marcador">
                  <div className="tab-hf">
                    <Line text={val(boardNow.title)} values={me} animations={anim} />
                  </div>
                  {lines(boardNow.lines).map((l, i) => {
                    const [left, right] = l.split('||');
                    return (
                      <div className="tab-row" key={i}>
                        <span className="grow">
                          <Line text={left} values={me} animations={anim} />
                        </span>
                        {right !== undefined && (
                          <span>
                            <Line text={right} values={me} animations={anim} />
                          </span>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            </>
          ) : (
            <p className="note">No hay marcadores definidos en config.yml.</p>
          )}
        </div>
      )}

      {current === 'bar' && s.bossbar && (
        <div className="stack">
          {check(s.bossbar.enabled, 'Mostrar una barra con texto arriba de la pantalla')}
          {s.bossbar.bars.length > 1 && (
            <label className="field" style={{ margin: 0, maxWidth: 420 }}>
              <span>Barra a editar</span>
              <select value={barNow.name} onChange={(e) => setBar(e.target.value)}>
                {s.bossbar.bars.map((b) => (
                  <option key={b.name} value={b.name}>
                    {b.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          {barNow ? (
            <>
              <div className="tab-preview tab-bar" aria-label="Vista previa de la barra">
                <div className="tab-hf">
                  <Line text={val(barNow.text)} values={me} animations={anim} />
                </div>
                <div className="tab-bar-track">
                  <div
                    style={{ width: `${Math.min(100, Math.max(0, Number(val(barNow.progress)) || (barNow.progress ? 0 : 100)))}%`, background: BAR_COLORS[val(barNow.color)] || BAR_COLORS.PURPLE }}
                  />
                </div>
              </div>
              {text(barNow.text, 'Texto')}
              <div className="grid-2">
                {choice(barNow.color, 'Color', BAR_COLOR_NAMES)}
                {choice(barNow.style, 'Estilo', BAR_STYLES)}
                {text(barNow.progress, 'Cuánto se llena', 'de 0 a 100')}
              </div>
            </>
          ) : (
            <p className="note">No hay barras definidas en config.yml.</p>
          )}
        </div>
      )}

      <div className="row">
        <button className="btn-go" disabled={busy || !dirty} onClick={save}>
          Guardar
        </button>
        {dirty && (
          <button type="button" className="btn-ghost" disabled={busy} onClick={() => show(status)}>
            Descartar cambios
          </button>
        )}
        <span className="grow" />
        <span className="faint small">
          {status.loaded ? 'Se aplica al guardar, sin reiniciar.' : status.running ? 'Se verá al reiniciar el servidor.' : 'Se verá al encender el servidor.'} El resto de TAB se cambia con Configurar,
          en <Link to={`/servidor/${server.id}/contenido`}>Plugins</Link>.
        </span>
      </div>
    </section>
  );
}
