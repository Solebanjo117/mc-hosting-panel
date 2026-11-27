import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { startMocks } from '../helpers/mocks.js';
import { startPanel, hasJava, ROOT, ADMIN } from '../helpers/panel.js';

/**
 * Pruebas en el navegador (opcionales). Necesitan:
 *  - el panel compilado (npm run build)
 *  - Playwright: npm i --no-save playwright axe-core && npx playwright install chromium
 *    (o PLAYWRIGHT_MODULE=/ruta/a/node_modules/playwright si ya lo tienes en otro lado)
 */
async function loadPlaywright() {
  const candidates = [process.env.PLAYWRIGHT_MODULE, 'playwright'].filter(Boolean);
  for (const c of candidates) {
    try {
      const req = createRequire(path.join(ROOT, 'package.json'));
      return req(c);
    } catch {
      /* siguiente */
    }
  }
  return null;
}

const pw = await loadPlaywright();

/** axe-core (revisión de accesibilidad): npm i --no-save axe-core */
let AXE = null;
try {
  AXE = createRequire(path.join(ROOT, 'package.json')).resolve('axe-core/axe.min.js');
} catch {
  /* sin axe-core: se salta esa prueba */
}

/** Problemas de accesibilidad (WCAG 2.1 A y AA) de la página abierta. */
async function axeViolations(page) {
  await page.addScriptTag({ path: AXE });
  return page.evaluate(async () => {
    const r = await window.axe.run(document, {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] },
      resultTypes: ['violations'],
    });
    return r.violations.map((v) => ({
      id: v.id,
      impact: v.impact,
      help: v.help,
      nodes: v.nodes.slice(0, 4).map((n) => `${n.target.join(' ')} → ${n.failureSummary.split('\n').slice(1, 2).join('')}`),
    }));
  });
}
const built = fs.existsSync(path.join(ROOT, 'dist', 'index.html'));
const skip = !hasJava() ? 'Se necesita Java' : !built ? 'Compila el panel primero (npm run build)' : !pw ? 'Instala Playwright para las pruebas en el navegador' : false;

describe('Panel en el navegador', { skip }, () => {
  let mocks;
  let panel;
  let browser;
  let page;
  const errors = [];
  before(async () => {
    mocks = await startMocks();
    panel = await startPanel({ mocks, setup: false });
    const executablePath = process.env.CHROMIUM_PATH || undefined;
    browser = await pw.chromium.launch({ executablePath });
    page = await browser.newPage({ viewport: { width: 1280, height: 860 }, locale: 'es-MX' });
    page.on('pageerror', (err) => errors.push(`Error de la página: ${err.message}`));
    page.on('response', (res) => {
      if (res.url().includes('/api/') && res.status() >= 500) errors.push(`${res.status()} en ${res.url()}`);
    });
  });
  after(async () => {
    await browser?.close();
    await panel?.close();
    await mocks?.close();
  });

  it('la primera vez pide crear la cuenta y entra', async () => {
    await page.goto(panel.base);
    await page.getByRole('heading', { name: 'Bienvenido' }).waitFor();
    await page.getByLabel('Usuario').fill(ADMIN.username);
    await page.getByLabel(/^Contraseña/).fill(ADMIN.password);
    await page.getByLabel('Repite la contraseña').fill('otra-cosa-123');
    await page.getByRole('button', { name: 'Crear cuenta y entrar' }).click();
    await page.getByText('Las contraseñas no coinciden').waitFor();
    await page.getByLabel('Repite la contraseña').fill(ADMIN.password);
    await page.getByRole('button', { name: 'Crear cuenta y entrar' }).click();
    await page
      .getByRole('link', { name: /Crear servidor|Nuevo servidor/ })
      .first()
      .waitFor();
  });

  it('crea un servidor desde el formulario y lo deja instalado', async () => {
    await page.goto(`${panel.base}/nuevo`);
    await page.getByRole('radio', { name: /Paper/ }).click();
    await page.getByLabel('Nombre').fill('Desde el navegador');
    await page.getByRole('checkbox').check();
    await page.getByRole('button', { name: 'Crear e instalar' }).click();
    await page.waitForURL(/\/servidor\/[^/]+$/);
    await page.getByRole('button', { name: 'Encender' }).waitFor({ timeout: 60000 });
  });

  it('enciende, escribe un comando y ve la respuesta en la consola en vivo', async () => {
    await page.getByRole('button', { name: 'Encender' }).click();
    await page.getByRole('button', { name: 'Apagar' }).waitFor({ timeout: 30000 });
    const input = page.getByLabel('Comando');
    await page
      .locator('.terminal')
      .getByText(/Done \(/)
      .waitFor({ timeout: 30000 });
    await input.fill('say hola desde el navegador');
    await input.press('Enter');
    await page.locator('.terminal').getByText('[Server] hola desde el navegador').waitFor();
  });

  it('todas las secciones abren sin errores', async () => {
    const base = page.url().replace(/\/$/, '');
    for (const sub of [
      'jugadores',
      'chat',
      'actividad',
      'contenido',
      'datapacks',
      'mundos',
      'mapa',
      'respaldos',
      'archivos',
      'conexion',
      'bedrock',
      'seguridad',
      'rendimiento',
      'logs',
      'ajustes',
      'tareas',
    ]) {
      await page.goto(`${base}/${sub}`);
      await page.waitForLoadState('networkidle');
      assert.equal(await page.locator('.error-box').count(), 0, `error visible en ${sub}`);
    }
    for (const p of ['/', '/rendimiento', '/ajustes', '/apariencia', '/guia', '/guia/linux', '/nuevo/modpack']) {
      await page.goto(`${panel.base}${p}`);
      await page.waitForLoadState('networkidle');
    }
    assert.deepEqual(errors, []);
  });

  it('actualiza Paper con un clic desde Ajustes', async () => {
    mocks.state.paperBuild = 125;
    const list = await page.evaluate(() => fetch('/api/servers').then((r) => r.json()));
    await page.goto(`${panel.base}/servidor/${list[0].id}/ajustes`);
    const card = page.locator('section', { has: page.getByRole('heading', { name: 'Actualizaciones' }) });
    await card.getByText('build #125').waitFor();
    await card.getByRole('button', { name: 'Actualizar', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Actualizar' }).click();
    await card
      .getByText(/Listo: Paper build #125/)
      .first()
      .waitFor({ timeout: 60000 });
    await card.getByRole('button', { name: 'Deshacer' }).waitFor();
    assert.deepEqual(errors, []);
  });

  it('pregenera el mundo desde Mundos con Chunky', async () => {
    const list = await page.evaluate(() => fetch('/api/servers').then((r) => r.json()));
    const id = list[0].id;
    await page.goto(`${panel.base}/servidor/${id}/mundos`);
    const card = page.locator('section', { has: page.getByRole('heading', { name: 'Pregenerar el mundo' }) });
    await card.getByRole('button', { name: 'Instalar Chunky' }).click();
    await card.getByText(/reinícialo para usarlo/).waitFor();
    await page.evaluate((sid) => fetch(`/api/servers/${sid}/restart`, { method: 'POST' }), id);
    // Espera a que vuelva a encender con Chunky cargado.
    for (let i = 0; i < 60; i++) {
      const st = await page.evaluate((sid) => fetch(`/api/servers/${sid}/pregen`).then((r) => r.json()), id);
      if (st.running && !st.needsRestart) break;
      await page.waitForTimeout(500);
    }
    await page.reload();
    await card.getByRole('button', { name: '1,000' }).click();
    await card.getByText(/Unos 15,625 chunks/).waitFor();
    await card.getByRole('button', { name: 'Pregenerar' }).click();
    await card.getByText(/Pregenerando · Mundo normal/).waitFor();
    await card.getByText(/Terminada · Mundo normal/).waitFor({ timeout: 30000 });
    assert.deepEqual(errors, []);
  });

  it('activa el mensaje avanzado, escribe un degradado y agrega un segundo mensaje', async () => {
    const list = await page.evaluate(() => fetch('/api/servers').then((r) => r.json()));
    const id = list[0].id;
    await page.goto(`${panel.base}/servidor/${id}/ajustes`);
    const card = page.locator('section', { has: page.getByRole('heading', { name: 'Cómo se ve en la lista de servidores' }) });
    await card.getByRole('tab', { name: 'Avanzado' }).click();
    await card.getByRole('button', { name: 'Activar el mensaje avanzado' }).click();
    await card.getByText('Mensaje 1').waitFor();
    await card.getByText(/Reinícialo para que empiece a funcionar/).waitFor();
    const first = card.locator('fieldset').nth(0);
    await first.getByLabel(/^Línea 1/).fill('<gradient:#ff0000:#0000ff>Hola</gradient>');
    // La vista previa pinta cada letra del degradado.
    assert.equal(await first.locator('.mc-list-text > div').nth(1).locator('span').count(), 4);
    await first.getByLabel(/^Línea 2/).click();
    await first.getByRole('button', { name: 'Dorado' }).click();
    assert.equal(await first.getByLabel(/^Línea 2/).inputValue(), '<gold>');
    await card.getByRole('button', { name: 'Agregar otro mensaje' }).click();
    await card
      .locator('fieldset')
      .nth(1)
      .getByLabel(/^Línea 1/)
      .fill('<rainbow>Segundo');
    await card.getByRole('button', { name: 'Guardar mensajes' }).click();
    await page.getByText(/Mensaje guardado\. Se verá después de reiniciar/).waitFor();
    const st = await page.evaluate((sid) => fetch(`/api/servers/${sid}/motd`).then((r) => r.json()), id);
    assert.deepEqual(
      st.config.motds.map((m) => m.line1),
      ['<gradient:#ff0000:#0000ff>Hola</gradient>', '<rainbow>Segundo']
    );
    // Al volver a entrar, el editor abre en Avanzado porque es el que está activo.
    await page.reload();
    await card.getByRole('tab', { name: 'Avanzado', selected: true }).waitFor();
    assert.deepEqual(errors, []);
  });

  it('cambia una opción de un plugin con el formulario y conserva los comentarios', async () => {
    const list = await page.evaluate(() => fetch('/api/servers').then((r) => r.json()));
    const id = list[0].id;
    const file = path.join(panel.serverDir(id), 'plugins', 'Chunky', 'config.yml');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '# Idioma de los mensajes\nlanguage: en\n\ntask:\n  # Seguir al reiniciar\n  continue-on-restart: false\n  update-interval: 1\n');
    await page.goto(`${panel.base}/servidor/${id}/contenido`);
    await page.getByRole('tab', { name: 'Instalados' }).click();
    await page
      .getByRole('row', { name: /Chunky/ })
      .getByRole('button', { name: 'Configurar' })
      .click();
    const dialog = page.getByRole('dialog', { name: 'Configurar Chunky' });
    await dialog.getByText('Idioma de los mensajes').waitFor();
    await dialog.getByLabel(/^language/).fill('es');
    await dialog.getByLabel(/continue-on-restart/).check();
    await dialog.getByLabel(/update-interval/).fill('5');
    await dialog.getByRole('button', { name: 'Guardar 3 cambios' }).click();
    await page.getByText('3 cambios guardados').waitFor();
    assert.equal(fs.readFileSync(file, 'utf8'), '# Idioma de los mensajes\nlanguage: es\n\ntask:\n  # Seguir al reiniciar\n  continue-on-restart: true\n  update-interval: 5\n');
    await dialog.getByRole('button', { name: /Mandar chunky reload/ }).click();
    await page.getByText('Comando enviado: chunky reload').waitFor();
    await dialog.getByRole('button', { name: 'Deshacer el último guardado' }).click();
    await page.getByText('Se restauró la versión anterior').waitFor();
    assert.match(fs.readFileSync(file, 'utf8'), /language: en/);
    await dialog.getByRole('button', { name: 'Cerrar' }).click();
    assert.deepEqual(errors, []);
  });

  it('instala TAB y cambia el encabezado de la lista de jugadores y un rango', async () => {
    const list = await page.evaluate(() => fetch('/api/servers').then((r) => r.json()));
    const id = list[0].id;
    await page.goto(`${panel.base}/servidor/${id}/ajustes`);
    const card = page.locator('section', { has: page.getByRole('heading', { name: 'Lista de jugadores (tecla Tab)' }) });
    await card.getByRole('button', { name: 'Instalar TAB' }).click();
    await card.getByText(/TAB crea sus archivos cuando el servidor enciende/).waitFor();
    // Lo que TAB dejaría en su primer arranque.
    const dir = path.join(panel.serverDir(id), 'plugins', 'TAB');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'config.yml'),
      '# Encabezado\nheader-footer:\n  enabled: true\n  designs:\n    default:\n      header:\n        - "&3Server name"\n      footer:\n        - "&7Jugadores: %online%"\ntablist-name-formatting:\n  enabled: true\nscoreboard:\n  enabled: false\n  scoreboards:\n    scoreboard:\n      title: "&6Mi servidor"\n      lines:\n        - "&7%date%"\n'
    );
    fs.writeFileSync(path.join(dir, 'groups.yml'), '_DEFAULT_:\n  tabprefix: "&7"\n  customtabname: "%player%"\n');
    await card.getByRole('button', { name: 'Volver a revisar' }).click();
    const header = card.getByLabel(/^Encabezado/);
    await header.fill('&a&lMundo de Ana\n<#FF0000>Hola</#0000FF>');
    const preview = card.getByLabel('Vista previa de la lista de jugadores');
    await preview.getByText('Mundo de Ana').waitFor();
    await preview.getByText('Jugadores: 3').waitFor();
    // El botón de color escribe el código donde está el cursor.
    await header.press('Control+End');
    await card.getByRole('button', { name: 'Dorado' }).click();
    assert.ok((await header.inputValue()).endsWith('</#0000FF>&6'));
    await card.getByRole('tab', { name: 'Nombres y rangos' }).click();
    await card.getByLabel('Rango nuevo').fill('admin');
    await card.getByLabel('Prefijo', { exact: true }).fill('&c[Admin] ');
    await card.getByRole('button', { name: 'Agregar rango' }).click();
    await card.getByText('Rango admin').waitFor();
    await card.getByRole('button', { name: 'Guardar', exact: true }).click();
    await page.getByText(/^Guardado/).waitFor();
    assert.match(fs.readFileSync(path.join(dir, 'config.yml'), 'utf8'), /^# Encabezado\n[\s\S]*header:\n {8}- "&a&lMundo de Ana"\n {8}- "<#FF0000>Hola<\/#0000FF>&6"\n {6}footer:/);
    assert.ok(fs.readFileSync(path.join(dir, 'groups.yml'), 'utf8').endsWith('admin:\n  tabprefix: "&c[Admin] "\n  tagprefix: "&c[Admin] "\n'));
    assert.deepEqual(errors, []);
  });

  it('pasa la revisión de accesibilidad (axe, WCAG 2.1 AA) en todas las pantallas', { skip: !AXE && 'Instala axe-core (npm i --no-save axe-core)' }, async () => {
    // axe se inyecta como script: en esta pestaña se ignora la política de seguridad (CSP) del panel.
    const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: 1280, height: 860 }, locale: 'es-MX' });
    await ctx.addCookies(await page.context().cookies());
    const tab = await ctx.newPage();
    await tab.goto(panel.base);
    const list = await tab.evaluate(() => fetch('/api/servers').then((r) => r.json()));
    const sv = `/servidor/${list[0].id}`;
    const pages = ['/', '/rendimiento', '/nuevo', '/nuevo/modpack', '/ajustes', '/apariencia', '/guia', '/guia/linux'];
    for (const sub of [
      '',
      '/jugadores',
      '/chat',
      '/actividad',
      '/contenido',
      '/datapacks',
      '/mundos',
      '/mapa',
      '/respaldos',
      '/archivos',
      '/conexion',
      '/bedrock',
      '/seguridad',
      '/rendimiento',
      '/logs',
      '/ajustes',
      '/tareas',
    ])
      pages.push(`${sv}${sub}`);
    const found = [];
    for (const p of pages) {
      await tab.goto(`${panel.base}${p}`);
      await tab.waitForLoadState('networkidle');
      for (const v of await axeViolations(tab)) found.push(`${p}: [${v.impact}] ${v.id} (${v.help})\n    ${v.nodes.join('\n    ')}`);
    }
    await ctx.close();
    // La pantalla de inicio de sesión (sin sesión).
    const anon = await browser.newContext({ bypassCSP: true, viewport: { width: 1280, height: 860 }, locale: 'es-MX' });
    const login = await anon.newPage();
    await login.goto(panel.base);
    await login.getByRole('button', { name: /Entrar/ }).waitFor();
    for (const v of await axeViolations(login)) found.push(`login: [${v.impact}] ${v.id} (${v.help})\n    ${v.nodes.join('\n    ')}`);
    await anon.close();
    assert.deepEqual(found, [], `Problemas de accesibilidad:\n${found.join('\n')}`);
  });

  it('en el celular las pestañas caben y la página no se desborda a lo ancho', async () => {
    await page.setViewportSize({ width: 390, height: 800 });
    const list = await panel.client.request('GET', '/api/servers', { headers: { cookie: (await page.context().cookies()).map((c) => `${c.name}=${c.value}`).join('; ') } });
    await page.goto(`${panel.base}/servidor/${list.body[0].id}/tareas`);
    await page.waitForLoadState('networkidle');
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(overflow <= 1, `la página se desborda ${overflow}px`);
    const active = page.locator('.tabs .tab.active');
    const box = await active.boundingBox();
    assert.ok(box && box.x >= 0 && box.x + box.width <= 390, 'la pestaña activa se ve completa');
  });
});
