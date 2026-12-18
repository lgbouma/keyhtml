/* Smoke test of the desktop app: starts the real app (windows hidden) on a scratch copy of the example
   deck and drives it with Playwright.  Run:  npm test   (in desktop/, after npm install).
   KEYHTML_PYTHON names the Python that has keyhtml's dependencies (default: python3);
   KEYHTML_DESKTOP_APP the executable of a packaged app to test instead of the sources.

   The Mac App Store build (scripts/build-mas.sh) is tested the same way, in its sandbox: give it a bundle
   id of its own (--bundle-id, so that the test has a container of its own) and name its executable in
   KEYHTML_DESKTOP_APP. The app is then started through LaunchServices, and the scratch folders are
   granted to it as the Finder would, with `open -a`: no panel has to be clicked. What that build does
   differently (the folder question, the menu) is also tested from the sources with KEYHTML_DESKTOP_MAS=1,
   where a folder without permissions stands in for one the sandbox withholds. */
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { execFileSync } = require('child_process');
const { _electron: electron } = require('playwright-core');

const DESKTOP = path.join(__dirname, '..');
const EXAMPLES = path.join(DESKTOP, '..', 'examples');
const PORT = 47700 + Math.floor(Math.random() * 200);
const APP = process.env.KEYHTML_DESKTOP_APP || '';
const BUNDLE = APP.replace(/\/Contents\/MacOS\/[^/]+$/, '');
const quiet = { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] };
const SANDBOXED = !!APP && process.platform === 'darwin' && execFileSync('codesign', ['-d', '--entitlements', '-', '--xml', BUNDLE], quiet).includes('com.apple.security.app-sandbox');
const MAS = SANDBOXED || !!process.env.KEYHTML_DESKTOP_MAS;
const BOOKMARK = Buffer.from('not a bookmark').toString('base64'); // what a panel of the test "returns" with a folder
let tmp, deck, app, page, pid = 0;
// the sandboxed app keeps its settings in its container; the test only names the folder, the app makes it
const userdata = () => (SANDBOXED
  ? path.join(os.homedir(), 'Library', 'Containers', execFileSync('plutil', ['-extract', 'CFBundleIdentifier', 'raw', '-o', '-', path.join(BUNDLE, 'Contents', 'Info.plist')], quiet).trim(), 'Data', 'tmp', path.basename(tmp), 'userdata')
  : path.join(tmp, 'userdata'));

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
async function launch(args) {
  app = await electron.launch({
    // a packaged app: …/keyhtml.app/Contents/MacOS/keyhtml (the sandboxed one through LaunchServices)
    executablePath: SANDBOXED ? path.join(__dirname, 'launch-services.sh') : (APP || undefined),
    args: (APP ? [] : [DESKTOP]).concat(args),
    env: Object.assign({}, process.env, { KEYHTML_DESKTOP_HIDDEN: '1', KEYHTML_DESKTOP_PORT: String(PORT), KEYHTML_DESKTOP_USERDATA: userdata(),
      KEYHTML_DESKTOP_RSH: path.join(tmp, 'rsh.sh'), KEYHTML_DESKTOP_SSH_POLL: '700', KEYHTML_DESKTOP_BUNDLE: BUNDLE }),
  });
  pid = await app.evaluate(() => process.pid);
  return app;
}
/* The test's hands inside the app: fn(fs, ...args) runs in the main process (the sandboxed app sees
   other files than the test does). */
const inApp = (fn, ...args) => app.evaluate((_e, a) => new Function('return (' + a.fn + ')')()(process.mainModule.require('fs'), ...a.args), { fn: String(fn), args });
const canUse = (dir) => inApp((fs, d) => { try { fs.accessSync(d, fs.constants.R_OK | fs.constants.W_OK); return true; } catch (e) { return false; } }, dir);
/* Give the app a folder, as the user does in the Grant Access panel: the sandboxed app gets it from
   LaunchServices; from the sources the folder gets its permissions back (see withhold). */
async function grant(dir) {
  if (SANDBOXED) execFileSync('open', ['-g', '-a', BUNDLE, dir]); else fs.chmodSync(dir, 0o755);
  await until(() => canUse(dir), 'access to ' + dir);
}
const withhold = (dir) => { if (!SANDBOXED) fs.chmodSync(dir, 0); }; // the sandbox withholds every folder by itself
const openFile = (file) => app.evaluate(({ app }, f) => { app.emit('open-file', { preventDefault() {} }, f); }, file);
const config = () => inApp((fs, f) => JSON.parse(fs.readFileSync(f, 'utf8')), path.join(userdata(), 'desktop.json'));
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
  // "Open through SSH" without a second machine: a remote shell that runs the command right here
  fs.writeFileSync(path.join(tmp, 'rsh.sh'), '#!/bin/sh\nwhile [ "${1#-}" != "$1" ]; do case "$1" in -l|-p|-o) shift;; esac; shift; done\nshift\nexec sh -c "$*"\n', { mode: 0o755 });
  if (SANDBOXED) { // the deck's folder is granted first: the test of the question itself comes later
    await launch([]);
    page = await app.firstWindow();
    await grant(tmp);
    await openFile(deck);
  } else {
    await launch([deck]);
    page = await app.firstWindow();
  }
  await page.waitForSelector('#canvas .kh-deck .kh-slide');
  await sleep(500);
});
after(async () => {
  if (app) await app.close().catch(() => {});
  if (SANDBOXED && pid) { try { process.kill(pid); } catch (e) { /* it has quit, as it should */ } }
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

/* The Mac App Store build. Its sandbox gives the app (and the server) the files and folders chosen in a
   panel: a deck in a folder not granted yet opens after the question and the Grant Access panel. */
test('Mac App Store build: a deck opens once its folder is granted', { skip: !MAS }, async () => {
  const far = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'keyhtml-elsewhere-')));
  const other = path.join(far, 'other.html');
  fs.copyFileSync(path.join(EXAMPLES, 'demo.html'), other);
  withhold(far);
  try {
    assert.strictEqual(await canUse(far), false);
    // the panels of the test: a question is answered with its first button, a folder panel waits for the test
    await app.evaluate(({ dialog }) => {
      global.asked = { boxes: [], panels: [], answer: null };
      dialog.showMessageBox = async (...a) => { global.asked.boxes.push(a[a.length - 1]); return { response: 0 }; };
      dialog.showOpenDialog = (...a) => new Promise((resolve) => { global.asked.panels.push(a[a.length - 1]); global.asked.answer = resolve; });
    });
    const asked = () => app.evaluate(() => ({ boxes: global.asked.boxes, panels: global.asked.panels, waiting: !!global.asked.answer }));
    const answer = (r) => app.evaluate((_e, r) => { const f = global.asked.answer; global.asked.answer = null; f(r); }, r);
    const panel = async (n) => (await until(async () => { const a = await asked(); return a.panels.length === n && a.waiting ? a : null; }, 'the folder panel')).panels[n - 1];
    const windows = app.windows().length;
    const server = await app.evaluate(() => global.khTest.serverPid());

    // declined: nothing opens, nothing is remembered
    await openFile(other);
    const first = await panel(1);
    assert.strictEqual(first.defaultPath, far);
    assert.strictEqual(first.buttonLabel, 'Grant Access');
    assert.deepStrictEqual(first.properties, ['openDirectory']);
    assert.strictEqual(first.securityScopedBookmarks, true);
    assert.match((await asked()).boxes[0].message, /needs access to the folder of other\.html/);
    await answer({ canceled: true, filePaths: [] });
    await sleep(500);
    assert.strictEqual(app.windows().length, windows);
    assert.deepStrictEqual((await config()).folders || [], []);

    // a folder that does not hold the deck: asked again; then the deck's own folder
    await openFile(other);
    await panel(2);
    await answer({ canceled: false, filePaths: [tmp], bookmarks: [''] });
    await panel(3);
    assert.match((await asked()).boxes[2].message, /other\.html is not in the folder/);
    await grant(far);
    const [win] = await Promise.all([app.waitForEvent('window'), answer({ canceled: false, filePaths: [far], bookmarks: [BOOKMARK] })]);
    await win.waitForSelector('#canvas .kh-deck .kh-slide');
    assert.strictEqual(await win.evaluate('KH.model.file'), other.slice(1));
    assert.deepStrictEqual((await config()).folders, [{ path: far, bookmark: BOOKMARK }]);
    assert.strictEqual(await app.evaluate(() => global.khTest.serverPid()), server); // the running server has the grant too: no restart
    // the server works there: a save writes the deck, its .bak and its .tmp
    await win.evaluate("KH.toolbar.insertShape('star')");
    await sleep(200);
    await win.evaluate('KH.canvas.clearSelection(); KH.io.save()');
    await until(() => fs.readFileSync(other, 'utf8').includes('kh-shape-star'), 'the save');
    assert.ok(fs.existsSync(other + '.bak'));
    // a second deck of that folder needs no question
    const [win2] = await Promise.all([app.waitForEvent('window'), openFile(path.join(far, 'another.html'))]);
    await win2.waitForSelector('#canvas .kh-deck .kh-slide');
    assert.strictEqual((await asked()).panels.length, 3);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((w) => /^(an)?other\.html$/.test(w.getTitle())).forEach((w) => w.close()));
    await until(() => editorWindows().length === 1, 'the windows to close');
  } finally {
    if (!SANDBOXED) fs.chmodSync(far, 0o755);
    fs.rmSync(far, { recursive: true, force: true });
  }
});

test('Mac App Store build: what the sandbox does not allow is not offered', { skip: !MAS }, async () => {
  assert.strictEqual(await page.evaluate('khDesktop.mas'), true);
  const file = await app.evaluate(({ Menu }) => Menu.getApplicationMenu().items.find((i) => i.label === 'File').submenu.items.map((i) => i.label));
  assert.ok(file.includes('Open…') && file.includes('Reveal in Finder'));
  assert.ok(!file.includes('Open through SSH…') && !file.includes('Insert File from Path…'));
  assert.strictEqual(await page.evaluate("KH.ui.menu([{ label: 'a', action: KH.toolbar.importPath }, { label: 'b', action: function () {} }]).querySelectorAll('.menu-item').length"), 1);
  // Reveal in Finder is the app's doing, not the server's
  await app.evaluate(({ shell }) => { global.revealed = ''; shell.showItemInFolder = (f) => { global.revealed = f; }; });
  await menuClick(['File', 'Reveal in Finder']);
  const shown = await page.evaluate('KH.desktop.abs(KH.model.file)');
  await until(async () => (await app.evaluate(() => global.revealed)) === shown, 'the Finder to be asked');
});

test('Mac App Store build: the server restarts under an open window without a failed request', { skip: !MAS }, async () => {
  const before = await app.evaluate(() => global.khTest.serverPid());
  const stats = page.evaluate("Promise.all(Array.from({ length: 30 }, function (_, i) { return new Promise(function (r) { setTimeout(r, i * 40); }).then(function () { return fetch('/api/stat?file=' + encodeURIComponent(KH.model.file)); }).then(function (r) { return r.status; }, function () { return 0; }); }))");
  await sleep(150);
  await page.evaluate("KH.toolbar.insertShape('diamond')"); // an edit whose save meets the restart
  await sleep(100);
  const saved = page.evaluate('KH.canvas.clearSelection(), KH.io.save()');
  await app.evaluate(() => global.khTest.restartBackend());
  assert.deepStrictEqual((await stats).filter((s) => s !== 200), []);
  await saved;
  await until(() => fs.readFileSync(deck, 'utf8').includes('kh-shape-diamond'), 'the save');
  const now = await app.evaluate(() => global.khTest.serverPid());
  assert.ok(now && now !== before);
  assert.strictEqual(await page.evaluate("document.querySelectorAll('#toast-layer .toast.error').length"), 0);
  assert.strictEqual(await page.evaluate("fetch('/api/info').then(r => r.status)"), 200);
});

test('without a deck the app shows the welcome window with recent decks', async () => {
  await app.close();
  await launch([]);
  page = await app.firstWindow();
  await page.waitForSelector('.modal .file-row');
  if (MAS) { // no ssh in the sandbox; and the bookmark of the earlier test, which is none, is dropped at launch
    assert.ok(!(await page.evaluate("Array.from(document.querySelectorAll('.modal button')).map(b => b.textContent)")).includes('Open through SSH…'));
    assert.deepStrictEqual((await config()).folders, []);
  }
  if (SANDBOXED) await grant(tmp); // a new process: what LaunchServices granted the last one is gone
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

test('Open through SSH edits a deck on another machine through a mirror', { skip: MAS }, async () => {
  const far = path.join(tmp, 'far'), farDeck = path.join(far, 'talk.html');
  fs.mkdirSync(far);
  fs.copyFileSync(path.join(EXAMPLES, 'demo.html'), farDeck);
  fs.cpSync(path.join(EXAMPLES, 'demo_assets'), path.join(far, 'talk_assets'), { recursive: true });
  const mirror = path.join(tmp, 'userdata', 'ssh', 'me@far', farDeck);
  const [win] = await Promise.all([app.waitForEvent('window'), page.evaluate((spec) => { window.khDesktop.invoke('openSsh', spec); }, 'me@far:' + farDeck)]);
  await win.waitForSelector('#canvas .kh-deck .kh-slide');
  assert.ok(fs.existsSync(mirror));
  assert.deepStrictEqual(fs.readdirSync(path.join(path.dirname(mirror), 'talk_assets')).sort(), fs.readdirSync(path.join(far, 'talk_assets')).sort());
  assert.strictEqual(await win.evaluate('KH.desktop.pretty(KH.model.file)'), 'me@far:' + farDeck);
  await until(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some((w) => w.getTitle() === 'talk.html — me@far')), 'the title');
  // a save here reaches the other machine
  await win.evaluate("KH.toolbar.insertShape('star')");
  await sleep(200);
  await win.evaluate("KH.canvas.clearSelection(); KH.io.save()");
  await until(() => fs.readFileSync(farDeck, 'utf8').includes('kh-shape-star'), 'the save over there');
  // an edit made over there reaches the editor, which merges it with what it has
  const n = await win.evaluate('KH.model.slides().length');
  await sleep(1100);
  const html = fs.readFileSync(farDeck, 'utf8'), at = html.lastIndexOf('<section');
  assert.ok(at > 0);
  fs.writeFileSync(farDeck, html.slice(0, at) + '<section class="kh-slide" data-kh-id="s-from-afar"></section>\n' + html.slice(at));
  await until(() => fs.readFileSync(mirror, 'utf8').includes('s-from-afar'), 'the fetch');
  await until(async () => (await win.evaluate('KH.model.slides().length')) === n + 1, 'the merge');
  assert.ok(!fs.readdirSync(path.dirname(mirror)).some((f) => f.includes('conflict')));
  // closing the window sends what is still to send
  await win.evaluate("KH.toolbar.insertShape('diamond')");
  await sleep(200);
  await win.evaluate("KH.canvas.clearSelection()");
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.getTitle().startsWith('talk.html')).close());
  await until(() => editorWindows().length === 1, 'the window to close');
  const end = fs.readFileSync(farDeck, 'utf8');
  assert.ok(end.includes('kh-shape-diamond') && end.includes('s-from-afar'));
  // the mirror is among the recent decks, and opens through ssh again
  assert.ok((await page.evaluate("khDesktop.invoke('recents')")).includes(mirror));
});
