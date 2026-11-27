import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, qs } from '../../api.js';
import { Modal, useAction, useToast } from '../../ui.jsx';

/**
 * Configuración de un plugin o mod como formulario. El servidor lee sus archivos (YAML, TOML, JSON,
 * .conf, .properties) y dice qué campos hay; aquí se dibujan según su tipo y se mandan solo los cambios.
 */

const FORMAT_LABEL = { yaml: 'YAML', toml: 'TOML', json: 'JSON', hocon: 'HOCON', properties: 'Properties' };
const id = (path) => JSON.stringify(path);

/** Valor del campo como lo guarda el formulario (los números y las listas se editan como texto). */
const toDraft = (node) => (node.kind === 'list' ? node.value.join('\n') : node.type === 'int' || node.type === 'float' ? String(node.value) : node.type === 'null' ? '' : node.value);

/** Lo escrito → el valor que espera el servidor, o un error en español. */
function fromDraft(node, draft) {
  if (node.kind === 'list') {
    const items = String(draft)
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);
    if (node.itemType === 'bool') {
      if (items.some((x) => x !== 'true' && x !== 'false')) throw new Error(`"${node.key}" solo acepta true o false (uno por línea)`);
      return items.map((x) => x === 'true');
    }
    if (node.itemType !== 'number') return items;
    const nums = items.map(Number);
    if (nums.some((n) => !Number.isFinite(n))) throw new Error(`"${node.key}" solo acepta números (uno por línea)`);
    return nums;
  }
  if (node.type === 'int' || node.type === 'float') {
    const n = Number(draft);
    if (String(draft).trim() === '' || !Number.isFinite(n)) throw new Error(`"${node.key}" debe ser un número`);
    return n;
  }
  return draft;
}

const matches = (node, q) => node.key.toLowerCase().includes(q) || (node.comment || '').toLowerCase().includes(q);

/** Deja solo lo que coincide con la búsqueda (un grupo se queda si coincide él o algo de adentro). */
function filterTree(nodes, q) {
  if (!q) return nodes;
  return nodes.flatMap((n) => {
    if (n.kind !== 'group') return matches(n, q) ? [n] : [];
    if (matches(n, q)) return [n];
    const children = filterTree(n.children, q);
    return children.length ? [{ ...n, children }] : [];
  });
}

function Comment({ text }) {
  if (!text) return null;
  return <span className="cfg-comment">{text}</span>;
}

function Field({ node, draft, changed, onChange }) {
  const mark = changed ? ' cfg-changed' : '';
  if (node.kind === 'locked') {
    return (
      <div className="cfg-field cfg-locked">
        <span className="mono">{node.key}</span>
        <span className="faint small">Es {node.note}: se edita en el archivo.</span>
        <Comment text={node.comment} />
      </div>
    );
  }
  if (node.type === 'bool') {
    return (
      <label className={`check cfg-field${mark}`}>
        <input type="checkbox" checked={Boolean(draft)} onChange={(e) => onChange(e.target.checked)} />
        <span>
          <span className="mono">{node.key}</span>
          <Comment text={node.comment} />
        </span>
      </label>
    );
  }
  let input;
  if (node.kind === 'list') {
    input = <textarea className="mono" rows={Math.min(8, Math.max(2, String(draft).split('\n').length + 1))} value={draft} onChange={(e) => onChange(e.target.value)} spellCheck={false} />;
  } else if (node.type === 'int' || node.type === 'float') {
    input = <input type="number" className="mono" value={draft} min={node.min} max={node.max} step={node.type === 'int' ? 1 : 'any'} onChange={(e) => onChange(e.target.value)} />;
  } else if (node.options) {
    input = (
      <select value={draft} onChange={(e) => onChange(e.target.value)}>
        {node.options.map((o) => (
          <option key={o} value={o}>
            {o}
          </option>
        ))}
      </select>
    );
  } else {
    input = (
      <input
        type={node.secret ? 'password' : 'text'}
        className="mono"
        value={draft}
        placeholder={node.type === 'null' ? '(vacío)' : undefined}
        autoComplete={node.secret ? 'new-password' : 'off'}
        onChange={(e) => onChange(e.target.value)}
        spellCheck={false}
      />
    );
  }
  return (
    <label className={`field cfg-field${mark}`}>
      <span>
        <span className="mono">{node.key}</span>
        {node.kind === 'list' && <span className="faint"> · un valor por línea</span>}
        {node.min !== undefined && <span className="faint"> · {node.max !== undefined ? `de ${node.min} a ${node.max}` : `mínimo ${node.min}`}</span>}
      </span>
      {input}
      <Comment text={node.comment} />
    </label>
  );
}

function Tree({ nodes, drafts, original, onChange, depth = 0, open }) {
  return nodes.map((node) =>
    node.kind === 'group' ? (
      <details className="cfg-group" key={id(node.path)} open={open || depth === 0 || undefined}>
        <summary>
          <span className="mono">{node.key}</span>
          <span className="faint small"> · {node.children.length}</span>
        </summary>
        <div className="stack cfg-body">
          <Comment text={node.comment} />
          {node.children.length ? (
            <Tree nodes={node.children} drafts={drafts} original={original} onChange={onChange} depth={depth + 1} open={open} />
          ) : (
            <span className="faint small">Sin opciones.</span>
          )}
        </div>
      </details>
    ) : (
      <Field key={id(node.path)} node={node} draft={drafts[id(node.path)]} changed={drafts[id(node.path)] !== original[id(node.path)]} onChange={(v) => onChange(node, v)} />
    )
  );
}

function flatten(nodes, out = {}) {
  for (const n of nodes) {
    if (n.kind === 'group') flatten(n.children, out);
    else if (n.kind !== 'locked') out[id(n.path)] = n;
  }
  return out;
}

export default function ConfigForm({ server, item, onClose }) {
  const [list, setList] = useState(null);
  const [path, setPath] = useState('');
  const [form, setForm] = useState(null);
  const [formError, setFormError] = useState('');
  const [drafts, setDrafts] = useState({});
  const [original, setOriginal] = useState({});
  const [query, setQuery] = useState('');
  const [applied, setApplied] = useState(null); // tras guardar: { running }
  const [run, busy] = useAction();
  const toast = useToast();
  const base = `/servers/${server.id}/content/config`;

  const loadList = useCallback(
    (all = false) =>
      api(`${base}?${qs({ filename: item.filename, all: all ? 1 : '' })}`).then((r) => {
        setList(r);
        setPath((p) => (r.files.some((f) => f.path === p) ? p : r.files[0]?.path || ''));
      }),
    [base, item.filename]
  );
  useEffect(() => {
    loadList().catch((err) => setFormError(err.message));
  }, [loadList]);

  const show = (f) => {
    const flat = flatten(f.tree);
    const values = Object.fromEntries(Object.entries(flat).map(([k, n]) => [k, toDraft(n)]));
    setForm(f);
    setDrafts(values);
    setOriginal(values);
  };

  useEffect(() => {
    if (!path) return;
    setForm(null);
    setFormError('');
    setApplied(null);
    let live = true;
    api(`${base}/file?${qs({ path })}`)
      .then((f) => live && show(f))
      .catch((err) => live && setFormError(err.message));
    return () => {
      live = false;
    };
  }, [base, path]);

  const fields = useMemo(() => (form ? flatten(form.tree) : {}), [form]);
  const dirty = Object.keys(drafts).filter((k) => drafts[k] !== original[k]);
  const visible = useMemo(() => (form ? filterTree(form.tree, query.trim().toLowerCase()) : []), [form, query]);

  const save = () =>
    run(async () => {
      const changes = dirty.map((k) => ({ path: fields[k].path, value: fromDraft(fields[k], drafts[k]) }));
      const r = await api(`${base}/file`, { method: 'PUT', body: { path, hash: form.hash, changes } });
      show(r);
      setApplied({ running: r.running });
      return r;
    }).then((r) => r && toast(r.changed ? `${r.changed === 1 ? 'Un cambio guardado' : `${r.changed} cambios guardados`}` : 'No había nada que cambiar'));

  const close = () => {
    if (dirty.length && !window.confirm('Hay cambios sin guardar. ¿Cerrar de todos modos?')) return;
    onClose();
  };

  return (
    <Modal title={`Configurar ${item.title}`} onClose={close} wide>
      {!list && !formError && <p className="muted">Buscando sus archivos de configuración…</p>}
      {list && !list.files.length && (
        <div className="stack">
          <p className="note" style={{ margin: 0 }}>
            {list.all
              ? 'No hay archivos de configuración en este servidor todavía.'
              : `No se encontraron archivos de configuración de ${item.title}. La mayoría de los ${list.kind === 'plugin' ? 'plugins' : 'mods'} los crean la primera vez que el servidor enciende con ellos instalados${item.enabled ? '' : ' (y este está desactivado)'}; algunos no tienen nada que configurar.`}
          </p>
          {!list.all && (
            <div>
              <button onClick={() => run(() => loadList(true))} disabled={busy}>
                Buscar en todas las carpetas de configuración
              </button>
            </div>
          )}
        </div>
      )}
      {list && list.files.length > 0 && (
        <div className="stack">
          <div className="row" style={{ alignItems: 'flex-end' }}>
            <label className="field grow" style={{ margin: 0, minWidth: 220 }}>
              <span>Archivo</span>
              <select
                value={path}
                onChange={(e) => {
                  if (dirty.length && !window.confirm('Hay cambios sin guardar en este archivo. ¿Cambiar de archivo de todos modos?')) return;
                  setPath(e.target.value);
                }}
              >
                {list.files.map((f) => (
                  <option key={f.path} value={f.path}>
                    {list.folder && f.path.startsWith(`${list.folder}/`) ? f.path.slice(list.folder.length + 1) : f.path} ({FORMAT_LABEL[f.format]})
                  </option>
                ))}
              </select>
            </label>
            <label className="field grow" style={{ margin: 0, minWidth: 180 }}>
              <span>Buscar una opción</span>
              <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="nombre o descripción" />
            </label>
          </div>
          {!list.all && (
            <p className="faint small" style={{ margin: 0 }}>
              {list.folder ? (
                <>
                  Carpeta <span className="mono">{list.folder}</span>.{' '}
                </>
              ) : null}
              ¿Falta alguno?{' '}
              <button type="button" className="link-btn" onClick={() => run(() => loadList(true))}>
                Ver todos los archivos de configuración del servidor
              </button>
            </p>
          )}

          {formError && (
            <p className="note" style={{ margin: 0 }}>
              {formError}{' '}
              <Link to={`/servidor/${server.id}/archivos`} onClick={onClose}>
                Ir a Archivos
              </Link>
            </p>
          )}
          {!form && !formError && <p className="muted">Leyendo…</p>}
          {form && (
            <>
              {form.locked > 0 && (
                <p className="faint small" style={{ margin: 0 }}>
                  {form.locked === 1 ? 'Una opción tiene' : `${form.locked} opciones tienen`} una forma que el formulario no edita (listas de grupos, textos de varias líneas). Siguen en el archivo sin
                  cambios.
                </p>
              )}
              <div className="cfg-form stack">
                {visible.length ? (
                  <Tree nodes={visible} drafts={drafts} original={original} onChange={(node, v) => setDrafts((d) => ({ ...d, [id(node.path)]: v }))} open={Boolean(query.trim())} />
                ) : (
                  <p className="muted">Ninguna opción coincide con la búsqueda.</p>
                )}
              </div>
            </>
          )}

          {applied && (
            <p className="note" style={{ margin: 0 }}>
              {!applied.running ? (
                'Guardado. Se aplicará cuando enciendas el servidor.'
              ) : list.reloadCommand ? (
                <>
                  Guardado. Para aplicarlo sin reiniciar:{' '}
                  <button
                    type="button"
                    className="btn-sm"
                    disabled={busy}
                    onClick={() =>
                      run(() => api(`/servers/${server.id}/command`, { method: 'POST', body: { command: list.reloadCommand } }), `Comando enviado: ${list.reloadCommand}`).then(() => setApplied(null))
                    }
                  >
                    Mandar <span className="mono">{list.reloadCommand}</span>
                  </button>
                </>
              ) : (
                `Guardado. El servidor está encendido: reinícialo para aplicar los cambios (algunos ${list.kind === 'plugin' ? 'plugins' : 'mods'} tienen su propio comando para recargar).`
              )}
            </p>
          )}

          <div className="row">
            <button className="btn-go" disabled={busy || !dirty.length} onClick={save}>
              {dirty.length ? `Guardar ${dirty.length === 1 ? 'un cambio' : `${dirty.length} cambios`}` : 'Guardar'}
            </button>
            {dirty.length > 0 && (
              <button className="btn-ghost" disabled={busy} onClick={() => setDrafts(original)}>
                Descartar
              </button>
            )}
            <span className="grow" />
            {form?.hasBackup && !dirty.length && (
              <button
                className="btn-ghost btn-sm"
                disabled={busy}
                title="Vuelve a la versión que había antes del último guardado desde este formulario"
                onClick={() =>
                  run(async () => {
                    const r = await api(`${base}/undo`, { method: 'POST', body: { path } });
                    show(r);
                    setApplied({ running: r.running });
                  }, 'Se restauró la versión anterior')
                }
              >
                Deshacer el último guardado
              </button>
            )}
          </div>
          <p className="faint small" style={{ margin: 0 }}>
            Solo cambian los valores que edites: los comentarios y el orden del archivo se conservan.
          </p>
        </div>
      )}
      {!list && formError && <p className="note">{formError}</p>}
    </Modal>
  );
}
