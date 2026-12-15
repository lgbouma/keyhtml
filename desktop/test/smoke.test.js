/* Smoke test of the desktop app: starts the real app (windows hidden) on a scratch copy of the example
   deck and drives it with Playwright.  Run:  npm test   (in desktop/, after npm install).
   KEYHTML_PYTHON names the Python that has keyhtml's dependencies (default: python3);
   KEYHTML_DESKTOP_APP the executable of a packaged app to test instead of the sources. */
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { _electron: electron } = require('playwright-core');

const DESKTOP = path.join(__dirname, '..');
const EXAMPLES = path.join(DESKTOP, '..', 'examples');
const PORT = 47700 + Math.floor(Math.random() * 200);
let tmp, deck, app, page;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, what, ms = 8000) {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error('timed out waiting for ' + what);
    await sleep(100);
  }
}
function launch(args) {
  return electron.launch({
    executablePath: process.env.KEYHTML_DESKTOP_APP || undefined, // a packaged app: …/keyhtml.app/Contents/MacOS/keyhtml
    args: (process.env.KEYHTML_DESKTOP_APP ? [] : [DESKTOP]).concat(args),
    env: Object.assign({}, process.env, { KEYHTML_DESKTOP_HIDDEN: '1', KEYHTML_DESKTOP_PORT: String(PORT), KEYHTML_DESKTOP_USERDATA: path.join(tmp, 'userdata') }),
  });
}
const editorWindows = () => app.windows().filter((w) => new URL(w.url()).pathname === '/edit');
const menuClick = (labels) => app.evaluate(({ Menu }, labels) => {
  let items = Menu.getApplicationMenu().items, item = null;
  for (const l of labels) { item = items.find((i) => i.label === l); if (!item) throw new Error('no menu item ' + l); items = item.submenu ? item.submenu.items : []; }
  item.click();
}, labels);
const slideCount = () => page.evaluate('KH.model.slides().length');

before(async () => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'keyhtml-desktop-')));
  deck = path.join(tmp, 'demo.html');
  fs.copyFileSync(path.join(EXAMPLES, 'demo.html'), deck);
  fs.cpSync(path.join(EXAMPLES, 'demo_assets'), path.join(tmp, 'demo_assets'), { recursive: true });
  app = await launch([deck]);
  page = await app.firstWindow();
  await page.waitForSelector('#canvas .kh-deck .kh-slide');
  await sleep(500);
});
after(async () => {
  if (app) await app.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('the editor opens the deck as a desktop window', async () => {
  assert.ok(await page.evaluate('!!KH.desktop && !!window.khDesktop'));
  assert.ok((await slideCount()) > 1);
  assert.strictEqual(await page.evaluate("KH.model.file"), deck.slice(1));
  assert.strictEqual(await page.evaluate("getComputedStyle(document.querySelector('#tb-file')).display"), 'none');
  assert.strictEqual(await page.evaluate("document.querySelector('#tb-title').textContent"), 'demo.html');
  assert.strictEqual(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getTitle()), 'demo.html');
  assert.strictEqual(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getRepresentedFilename()), deck);
});

test('the server answers this app only', async () => {
  const status = await new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: PORT, path: '/api/info' }, (r) => { r.resume(); resolve(r.statusCode); }).on('error', reject);
  });
  assert.strictEqual(status, 403);
  assert.strictEqual(await page.evaluate("fetch('/api/info').then(r => r.status)"), 200);
});

test('menu commands reach the editor, and the window shows unsaved changes', async () => {
  const n = await slideCount();
  await menuClick(['Slide', 'New Slide']);
  await until(async () => (await slideCount()) === n + 1, 'the new slide');
  await until(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isDocumentEdited()), 'the edited mark');
  await menuClick(['Edit', 'Undo']);
  await until(async () => (await slideCount()) === n, 'undo');
  await page.evaluate('KH.io.save()');
  await until(() => app.evaluate(({ BrowserWindow }) => !BrowserWindow.getAllWindows()[0].isDocumentEdited()), 'the saved state');
  assert.ok(fs.readFileSync(deck, 'utf8').includes('class="kh-deck'));
});

test('Play opens the slides in a window of their own; Escape comes back', async () => {
  await page.evaluate('KH.nav.goto(1)');
  const [show] = await Promise.all([app.waitForEvent('window'), page.evaluate('KH.io.play()')]);
  await show.waitForSelector('.kh-slide.kh-current');
  assert.match(show.url(), /\/files\/.*demo\.html(\?rehearse=\d+)?#2$/);
  assert.strictEqual(await show.evaluate('typeof window.khDesktop'), 'undefined'); // a deck gets no bridge to the app
  await show.keyboard.press('ArrowRight');
  await show.keyboard.press('ArrowRight');
  const at = await show.evaluate("Array.prototype.indexOf.call(document.querySelectorAll('.kh-slide'), khPlayer.current().slide)");
  await sleep(400); // let the slide transition finish
  await show.keyboard.press('Escape').catch(() => {}); // the window closes under the key press
  await until(() => editorWindows().length === app.windows().length, 'the show to close');
  await until(async () => (await page.evaluate('KH.model.cur')) === at, 'the editor to follow');
});

test('Export to PDF writes one page per build of each slide', async () => {
  const out = path.join(tmp, 'demo.pdf');
  await app.evaluate(({ dialog }, out) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: out }); }, out);
  await page.evaluate('KH.io.print()');
  await until(() => fs.existsSync(out), 'the PDF', 30000);
  const pdf = fs.readFileSync(out);
  assert.strictEqual(pdf.subarray(0, 5).toString(), '%PDF-');
  const pages = (pdf.toString('latin1').match(/\/Type\s*\/Page\b/g) || []).length;
  // the example deck only has objects that appear on a click: a slide's pages are its clicks, plus one
  const slides = await page.evaluate("Array.from(document.querySelectorAll('#canvas .kh-slide'), s => Math.max(0, ...Array.from(s.querySelectorAll('[data-build]'), e => +e.getAttribute('data-build'))))");
  assert.ok(slides.some((clicks) => clicks > 1), 'the example deck has a slide with builds');
  assert.strictEqual(pages, slides.reduce((n, clicks) => n + clicks + 1, 0));
});

test('Save a Copy As writes the chosen file and renames the window', async () => {
  const copy = path.join(tmp, 'copy.html');
  await app.evaluate(({ dialog }, copy) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: copy }); }, copy);
  await menuClick(['File', 'Save a Copy As…']);
  await until(() => fs.existsSync(copy), 'the copy');
  await until(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some((w) => w.getTitle() === 'copy.html')), 'the new title');
});

test('a second deck opens in a second window; closing a window saves it', async () => {
  const second = path.join(tmp, 'second.html');
  const [win] = await Promise.all([app.waitForEvent('window'), app.evaluate(({ app }, f) => { app.emit('open-file', { preventDefault() {} }, f); }, second)]);
  await win.waitForSelector('#canvas .kh-deck .kh-slide');
  assert.strictEqual(editorWindows().length, 2);
  await win.evaluate("KH.toolbar.insertShape('star')");
  await sleep(200);
  await win.evaluate("KH.canvas.clearSelection()");
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.getTitle() === 'second.html').close());
  await until(() => editorWindows().length === 1, 'the window to close');
  assert.ok(fs.readFileSync(second, 'utf8').includes('kh-shape-star'));
});

test('without a deck the app shows the welcome window with recent decks', async () => {
  await app.close();
  app = await launch([]);
  page = await app.firstWindow();
  await page.waitForSelector('.modal .file-row');
  const rows = await until(async () => {
    const r = await page.evaluate("Array.from(document.querySelectorAll('.modal .file-row')).map(r => r.firstChild.textContent)");
    return r.includes('second.html') ? r : null;
  }, 'the recent decks');
  assert.ok(rows.includes('copy.html'));
  // choosing one loads it into this same window
  await page.evaluate("Array.from(document.querySelectorAll('.modal .file-row')).find(r => r.firstChild.textContent === 'second.html').click()");
  await page.waitForSelector('#canvas .kh-deck .kh-slide');
  assert.strictEqual(app.windows().length, 1);
  assert.strictEqual(await page.evaluate("KH.model.file.replace(/^.*\\//, '')"), 'second.html');
});
