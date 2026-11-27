import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api } from '../../api.js';
import { MINI_COLORS, parseMini, plainMini, wrapMini } from '../../miniMessage.js';
import { useAction, useToast } from '../../ui.jsx';
import { ServerIcon } from '../Home.jsx';
import IconCropper, { readImage } from './IconCropper.jsx';
import { Segments } from './McText.jsx';

const MAX_VISIBLE = 45; // aprox. lo que cabe en una línea de la lista de servidores

/** Modos del contador falso tal como los escribe MiniMOTD: "3", "=42", "7+", "3:6", "25%". */
const FAKE_MODES = {
  add: { label: 'Sumar siempre', hint: 'jugadores de más' },
  random: { label: 'Sumar al azar', hint: 'entre estos dos números' },
  minimum: { label: 'Nunca menos de', hint: 'jugadores' },
  constant: { label: 'Número fijo', hint: 'jugadores, haya los que haya' },
  percent: { label: 'Inflar', hint: '% más (redondea hacia arriba)' },
};

function parseFake(value) {
  const s = String(value || '').trim();
  let m;
  if ((m = s.match(/^(\d+):(\d+)$/))) return { mode: 'random', a: m[1], b: m[2] };
  if ((m = s.match(/^=(\d+)$/))) return { mode: 'constant', a: m[1], b: '' };
  if ((m = s.match(/^(\d+)\+$/))) return { mode: 'minimum', a: m[1], b: '' };
  if ((m = s.match(/^([\d.]+)%$/))) return { mode: 'percent', a: m[1], b: '' };
  return { mode: 'add', a: /^\d+$/.test(s) ? s : '3', b: '' };
}

const fakeString = ({ mode, a, b }) => ({ add: `${a}`, random: `${a}:${b}`, minimum: `${a}+`, constant: `=${a}`, percent: `${a}%` })[mode];

/** Lo que mostraría el contador con `online` jugadores reales (lo mismo que calcula el plugin). */
function shownCount(players, online, realMax) {
  let on = online;
  if (players.fakeEnabled) {
    const f = parseFake(players.fake);
    const a = Number(f.a) || 0;
    if (f.mode === 'add' || f.mode === 'random') on = online + a;
    else if (f.mode === 'minimum') on = Math.max(a, online);
    else if (f.mode === 'constant') on = a;
    else on = Math.ceil(online * (1 + a / 100));
  }
  const max = players.maxEnabled ? (players.justXMore ? on + (Number(players.x) || 0) : Number(players.max) || 0) : realMax;
  return players.hideCount ? '???' : `${players.allowExceeding ? on : Math.min(on, max)}/${max}`;
}

const iconName = (fileName, taken) => {
  const base =
    String(fileName || '')
      .replace(/\.[^.]+$/, '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 30) || 'icono';
  let name = base;
  for (let n = 2; taken.includes(name) || name === 'random'; n++) name = `${base}-${n}`;
  return name;
};

/** Qué recibe quien activa el modo avanzado, en una lista corta. */
function Pitch() {
  return (
    <ul className="small muted" style={{ margin: 0, paddingLeft: '1.2rem' }}>
      <li>Varios mensajes: cada vez que alguien actualiza su lista ve uno distinto.</li>
      <li>Degradados y cualquier color (no solo los 16 del juego).</li>
      <li>Un ícono distinto para cada mensaje.</li>
      <li>Control del contador de jugadores: el máximo que se muestra, ocultarlo, y más.</li>
    </ul>
  );
}

export default function AdvancedMotd({ server, status, onStatus }) {
  const [cfg, setCfg] = useState(null);
  const [saved, setSaved] = useState('');
  const [focus, setFocus] = useState({ m: 0, l: 0 });
  const [hex, setHex] = useState('#ff8800');
  const [grad, setGrad] = useState(['#55ffff', '#ff55ff']);
  const [cropping, setCropping] = useState(null); // { image, name }
  const inputs = useRef({});
  const fileRef = useRef(null);
  const caret = useRef(null);
  const [run, busy] = useAction();
  const toast = useToast();

  // Lo que hay guardado en el servidor; se vuelve a cargar si otra acción lo cambia (subir un ícono no pisa lo escrito).
  const loaded = useRef(false);
  useEffect(() => {
    loaded.current = false;
  }, [server.id]);
  useEffect(() => {
    if (!status?.config || loaded.current) return;
    loaded.current = true;
    setCfg(status.config);
    setSaved(JSON.stringify(status.config));
  }, [status]);

  useLayoutEffect(() => {
    if (!caret.current) return;
    const { key, pos } = caret.current;
    caret.current = null;
    const el = inputs.current[key];
    el?.focus();
    el?.setSelectionRange(pos, pos);
  });

  if (!status) return null;
  if (!status.supported) return <p className="note">{status.reason}</p>;

  if (!status.installed) {
    return (
      <div className="stack">
        <p style={{ margin: 0 }}>
          El mensaje simple es una sola frase con los colores del juego. El modo avanzado instala el plugin gratuito <strong>MiniMOTD</strong> y te da:
        </p>
        <Pitch />
        <div className="row">
          <button
            className="btn-go"
            disabled={busy}
            onClick={() =>
              run(async () => {
                const st = await api(`/servers/${server.id}/motd/install`, { method: 'POST' });
                loaded.current = false;
                onStatus(st);
                return st;
              }).then((st) => st && toast(st.needsRestart ? 'MiniMOTD instalado. Reinicia el servidor para que empiece a funcionar.' : 'MiniMOTD instalado con tu mensaje actual'))
            }
          >
            {busy ? 'Instalando…' : 'Activar el mensaje avanzado'}
          </button>
          <span className="faint small">Tu mensaje actual se copia como primer mensaje. Se puede apagar cuando quieras.</span>
        </div>
      </div>
    );
  }
  if (!cfg) return null;

  const icons = status.icons || [];
  const dirty = JSON.stringify(cfg) !== saved;
  const count = shownCount(cfg.players, 0, status.realMaxPlayers);
  const values = { online: count.split('/')[0] === '???' ? 0 : Number(count.split('/')[0]), max: Number(count.split('/')[1]) || status.realMaxPlayers };

  const setMotd = (m, patch) => setCfg((c) => ({ ...c, motds: c.motds.map((x, i) => (i === m ? { ...x, ...patch } : x)) }));
  const setPlayers = (patch) => setCfg((c) => ({ ...c, players: { ...c.players, ...patch } }));
  const lineKey = (l) => (l === 0 ? 'line1' : 'line2');

  /** Pone una etiqueta en la línea enfocada del mensaje `m`: envuelve la selección o la deja abierta. */
  const insert = (m, open, close = '') => {
    const l = focus.m === m ? focus.l : 0;
    const key = `${m}-${l}`;
    const el = inputs.current[key];
    const text = cfg.motds[m][lineKey(l)];
    const start = el?.selectionStart ?? text.length;
    const end = el?.selectionEnd ?? text.length;
    const r = close ? wrapMini(text, start, end, open, close) : { text: `${text.slice(0, start)}${open}${text.slice(end)}`, caret: start + open.length };
    caret.current = { key, pos: r.caret };
    setMotd(m, { [lineKey(l)]: r.text });
  };

  const save = () =>
    run(async () => {
      const st = await api(`/servers/${server.id}/motd`, { method: 'PUT', body: cfg });
      onStatus(st);
      setCfg(st.config);
      setSaved(JSON.stringify(st.config));
      return st;
    }).then((st) => {
      if (!st) return;
      if (st.applied === 'failed') toast('Se guardó, pero MiniMOTD no pudo cargar el mensaje. Revisa la consola del servidor.', 'error');
      else toast({ reloaded: 'Mensaje guardado y aplicado en el servidor', restart: 'Mensaje guardado. Se verá después de reiniciar el servidor.' }[st.applied] || 'Mensaje guardado');
    });

  const iconSrc = (name) => `/api/servers/${server.id}/motd/icons/${name}?v=${icons.find((i) => i.name === name)?.at || 0}`;
  const fake = parseFake(cfg.players.fake);
  const setFake = (patch) => {
    const next = { ...fake, ...patch };
    if (next.mode === 'random' && !next.b) next.b = String((Number(next.a) || 0) + 3);
    setPlayers({ fake: fakeString(next) });
  };
  const maxMode = !cfg.players.maxEnabled ? 'real' : cfg.players.justXMore ? 'more' : 'fixed';

  return (
    <div className="stack">
      {status.maintenance && <p className="note">El servidor está en mantenimiento: ahora se muestra el aviso. Al terminar vuelven estos mensajes, y hasta entonces no se pueden cambiar.</p>}
      {status.needsRestart && <p className="note">MiniMOTD se instaló con el servidor encendido. Reinícialo para que empiece a funcionar; mientras tanto se ve el mensaje simple.</p>}
      {status.configError && <p className="note">{status.configError}</p>}

      <label className="check">
        <input type="checkbox" checked={cfg.motdEnabled} onChange={(e) => setCfg({ ...cfg, motdEnabled: e.target.checked })} />
        <span>
          Usar estos mensajes
          <span className="faint" style={{ display: 'block' }}>
            {cfg.motds.length > 1 ? 'Cada vez que alguien actualiza su lista de servidores ve uno al azar.' : 'Agrega más de uno para que vayan rotando.'} Si lo apagas, vuelve el mensaje simple.
          </span>
        </span>
      </label>

      {cfg.motds.map((motd, m) => {
        const usesIcon = cfg.iconEnabled && icons.length > 0;
        const shownIcon = usesIcon ? (motd.icon === 'random' ? icons[0].name : motd.icon) : null;
        return (
          <fieldset className="motd-card stack" key={m} disabled={status.maintenance}>
            <legend>Mensaje {m + 1}</legend>
            <div className="mc-list" aria-label={`Vista previa del mensaje ${m + 1}`}>
              {shownIcon ? <img src={iconSrc(shownIcon)} width={64} height={64} alt="" className="server-icon" /> : <ServerIcon server={server} size={64} />}
              <div className="mc-list-text">
                <div className="mc-list-top">
                  <span className="mc-name">{server.name}</span>
                  <span className="mc-players">
                    {count}
                    <span className="mc-ping" aria-hidden="true">
                      <i />
                      <i />
                      <i />
                      <i />
                      <i />
                    </span>
                  </span>
                </div>
                <div>
                  <Segments segs={parseMini(motd.line1, values)} />
                </div>
                <div>
                  <Segments segs={parseMini(motd.line2, values)} />
                </div>
              </div>
            </div>

            <div className="mc-toolbar" role="toolbar" aria-label={`Colores y formato del mensaje ${m + 1}`}>
              {Object.entries(MINI_COLORS).map(([name, c]) => (
                <button
                  key={name}
                  type="button"
                  className="mc-swatch"
                  style={{ background: c.hex }}
                  title={c.name}
                  aria-label={c.name}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => insert(m, `<${name}>`, `</${name}>`)}
                />
              ))}
              <span className="mc-sep" />
              {[
                ['N', 'Negrita', 'bold', { fontWeight: 700 }],
                ['C', 'Cursiva', 'italic', { fontStyle: 'italic' }],
                ['S', 'Subrayado', 'underlined', { textDecoration: 'underline' }],
                ['T', 'Tachado', 'strikethrough', { textDecoration: 'line-through' }],
                ['Mágico', 'Mágico: cada letra se vuelve un símbolo al azar (el texto deja de leerse)', 'obfuscated', undefined],
              ].map(([label, title, tag, style]) => (
                <button
                  key={tag}
                  type="button"
                  className="btn-sm btn-ghost mc-fmt"
                  title={title}
                  style={style}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => insert(m, `<${tag}>`, `</${tag}>`)}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="mc-toolbar">
              <input type="color" className="mc-color" value={hex} onChange={(e) => setHex(e.target.value)} aria-label="Color a elegir" />
              <button type="button" className="btn-sm" onMouseDown={(e) => e.preventDefault()} onClick={() => insert(m, `<${hex}>`, `</${hex}>`)}>
                Usar este color
              </button>
              <span className="mc-sep" />
              <input type="color" className="mc-color" value={grad[0]} onChange={(e) => setGrad([e.target.value, grad[1]])} aria-label="Primer color del degradado" />
              <span className="mc-gradient" style={{ background: `linear-gradient(90deg, ${grad[0]}, ${grad[1]})` }} aria-hidden="true" />
              <input type="color" className="mc-color" value={grad[1]} onChange={(e) => setGrad([grad[0], e.target.value])} aria-label="Segundo color del degradado" />
              <button type="button" className="btn-sm" onMouseDown={(e) => e.preventDefault()} onClick={() => insert(m, `<gradient:${grad[0]}:${grad[1]}>`, '</gradient>')}>
                Degradado
              </button>
              <button type="button" className="btn-sm" onMouseDown={(e) => e.preventDefault()} onClick={() => insert(m, '<rainbow>', '</rainbow>')}>
                Arcoíris
              </button>
              <span className="mc-sep" />
              <button
                type="button"
                className="btn-sm btn-ghost"
                title="Se reemplaza por los jugadores conectados y el máximo"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => insert(m, '<online_players>/<max_players>')}
              >
                + Jugadores
              </button>
            </div>

            {[0, 1].map((l) => {
              const text = motd[lineKey(l)];
              const visible = plainMini(text, values).length;
              return (
                <label className="field" key={l}>
                  <span>
                    Línea {l + 1}
                    {visible > MAX_VISIBLE && <span className="faint"> · puede no caber completa ({visible} letras)</span>}
                    {text.includes('§') && <span style={{ color: 'var(--gold)' }}> · aquí no sirven los códigos §: usa los botones de color</span>}
                  </span>
                  <input
                    ref={(el) => {
                      inputs.current[`${m}-${l}`] = el;
                    }}
                    className="mono"
                    value={text}
                    onFocus={() => setFocus({ m, l })}
                    onChange={(e) => setMotd(m, { [lineKey(l)]: e.target.value.replace(/[\r\n]/g, '') })}
                    maxLength={400}
                    spellCheck={false}
                  />
                </label>
              );
            })}

            <div className="row">
              {usesIcon && (
                <label className="field" style={{ margin: 0, minWidth: 180 }}>
                  <span>Ícono de este mensaje</span>
                  <select value={motd.icon} onChange={(e) => setMotd(m, { icon: e.target.value })}>
                    <option value="random">Uno al azar</option>
                    {icons.map((i) => (
                      <option key={i.name} value={i.name}>
                        {i.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <span className="grow" />
              <button
                type="button"
                className="btn-sm btn-ghost"
                disabled={cfg.motds.length >= status.maxMotds}
                onClick={() => setCfg({ ...cfg, motds: [...cfg.motds.slice(0, m + 1), { ...motd }, ...cfg.motds.slice(m + 1)] })}
              >
                Duplicar
              </button>
              <button type="button" className="btn-sm btn-stop" disabled={cfg.motds.length <= 1} onClick={() => setCfg({ ...cfg, motds: cfg.motds.filter((_, i) => i !== m) })}>
                Quitar
              </button>
            </div>
          </fieldset>
        );
      })}

      <div>
        <button
          type="button"
          disabled={cfg.motds.length >= status.maxMotds || status.maintenance}
          onClick={() => {
            setCfg({ ...cfg, motds: [...cfg.motds, { line1: '', line2: '', icon: 'random' }] });
            setFocus({ m: cfg.motds.length, l: 0 });
          }}
        >
          Agregar otro mensaje
        </button>
      </div>

      <details className="motd-more">
        <summary>Íconos por mensaje</summary>
        <div className="stack">
          <label className="check">
            <input type="checkbox" checked={cfg.iconEnabled} onChange={(e) => setCfg({ ...cfg, iconEnabled: e.target.checked })} />
            <span>
              Usar estos íconos en vez del ícono del servidor
              <span className="faint" style={{ display: 'block' }}>
                Cada mensaje puede llevar el suyo o tomar uno al azar. Si lo apagas, se ve el ícono de la pestaña Simple.
              </span>
            </span>
          </label>
          <div className="row">
            {icons.map((i) => (
              <span className="motd-icon" key={i.name}>
                <img src={iconSrc(i.name)} width={48} height={48} alt="" />
                <span className="small">{i.name}</span>
                <button
                  type="button"
                  className="btn-sm btn-ghost"
                  disabled={busy}
                  aria-label={`Quitar el ícono ${i.name}`}
                  onClick={() =>
                    run(async () => {
                      const st = await api(`/servers/${server.id}/motd/icons/${i.name}`, { method: 'DELETE' });
                      onStatus(st);
                      setCfg((c) => ({ ...c, motds: c.motds.map((x) => (x.icon === i.name ? { ...x, icon: 'random' } : x)) }));
                    }, 'Ícono quitado')
                  }
                >
                  ✕
                </button>
              </span>
            ))}
            <input
              ref={fileRef}
              type="file"
              accept="image/*"
              hidden
              onChange={async (e) => {
                const f = e.target.files[0];
                e.target.value = '';
                if (!f) return;
                try {
                  setCropping({
                    image: await readImage(f),
                    name: iconName(
                      f.name,
                      icons.map((i) => i.name)
                    ),
                  });
                } catch (err) {
                  toast(err.message, 'error');
                }
              }}
            />
            <button type="button" disabled={busy || icons.length >= 30} onClick={() => fileRef.current.click()}>
              Subir un ícono
            </button>
          </div>
        </div>
      </details>

      <details className="motd-more">
        <summary>Contador de jugadores</summary>
        <div className="stack">
          <div className="grid-2">
            <label className="field">
              <span>Máximo que se muestra</span>
              <select value={maxMode} onChange={(e) => setPlayers({ maxEnabled: e.target.value !== 'real', justXMore: e.target.value === 'more' })}>
                <option value="real">El real ({status.realMaxPlayers})</option>
                <option value="fixed">Otro número</option>
                <option value="more">Siempre unos lugares libres</option>
              </select>
            </label>
            {maxMode === 'fixed' && (
              <label className="field">
                <span>Número que se muestra</span>
                <input type="number" min={0} max={1000000} value={cfg.players.max} onChange={(e) => setPlayers({ max: e.target.value === '' ? '' : Number(e.target.value) })} />
              </label>
            )}
            {maxMode === 'more' && (
              <label className="field">
                <span>Lugares libres que se ven siempre</span>
                <input type="number" min={0} max={100000} value={cfg.players.x} onChange={(e) => setPlayers({ x: e.target.value === '' ? '' : Number(e.target.value) })} />
              </label>
            )}
          </div>
          <p className="faint small" style={{ margin: 0 }}>
            Solo cambia el número de la lista. Cuántos pueden entrar de verdad se decide en “Máximo de jugadores”, más abajo.
          </p>

          <label className="check">
            <input type="checkbox" checked={cfg.players.fakeEnabled} onChange={(e) => setPlayers({ fakeEnabled: e.target.checked })} />
            <span>
              Mostrar más jugadores conectados de los que hay
              <span className="faint" style={{ display: 'block' }}>
                La lista enseña un número que no es real. Quien entre verá cuántos hay de verdad.
              </span>
            </span>
          </label>
          {cfg.players.fakeEnabled && (
            <div className="row" style={{ alignItems: 'flex-end' }}>
              <label className="field" style={{ margin: 0 }}>
                <span>Cómo</span>
                <select value={fake.mode} onChange={(e) => setFake({ mode: e.target.value })}>
                  {Object.entries(FAKE_MODES).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field" style={{ margin: 0, width: 110 }}>
                <span>{fake.mode === 'random' ? 'Desde' : 'Cuánto'}</span>
                <input type="number" min={0} value={fake.a} onChange={(e) => setFake({ a: e.target.value.replace(/[^\d.]/g, '') })} />
              </label>
              {fake.mode === 'random' && (
                <label className="field" style={{ margin: 0, width: 110 }}>
                  <span>Hasta</span>
                  <input type="number" min={0} value={fake.b} onChange={(e) => setFake({ b: e.target.value.replace(/\D/g, '') })} />
                </label>
              )}
              <span className="faint small" style={{ paddingBottom: '0.5rem' }}>
                {FAKE_MODES[fake.mode].hint}
              </span>
            </div>
          )}

          <label className="check">
            <input type="checkbox" checked={cfg.players.hideCount} onChange={(e) => setPlayers({ hideCount: e.target.checked })} />
            <span>Ocultar el contador (se ve “???”)</span>
          </label>
          <label className="check">
            <input type="checkbox" checked={cfg.players.disableHover} onChange={(e) => setPlayers({ disableHover: e.target.checked })} />
            <span>No mostrar los nombres de quienes juegan al pasar el cursor</span>
          </label>
          <label className="check">
            <input type="checkbox" checked={cfg.players.allowExceeding} onChange={(e) => setPlayers({ allowExceeding: e.target.checked })} />
            <span>Permitir que los conectados superen al máximo mostrado</span>
          </label>
        </div>
      </details>

      <div className="row">
        <button className="btn-go" disabled={busy || !dirty || status.maintenance} onClick={save}>
          Guardar mensajes
        </button>
        {dirty && (
          <button
            type="button"
            className="btn-ghost"
            disabled={busy}
            onClick={() => {
              setCfg(JSON.parse(saved));
            }}
          >
            Descartar cambios
          </button>
        )}
        <span className="grow" />
        <span className="faint small">
          {status.loaded ? 'Se aplica al guardar, sin reiniciar.' : status.running ? 'Se verá al reiniciar el servidor.' : 'Se verá al encender el servidor.'}
          {status.version ? ` MiniMOTD ${status.version}.` : ''}
        </span>
      </div>

      {cropping && (
        <IconCropper
          image={cropping.image}
          onCancel={() => setCropping(null)}
          onDone={(png) => {
            const { name } = cropping;
            setCropping(null);
            run(async () => {
              onStatus(await api(`/servers/${server.id}/motd/icons/${name}`, { method: 'PUT', body: { png } }));
            }, `Ícono “${name}” subido`);
          }}
        />
      )}
    </div>
  );
}
