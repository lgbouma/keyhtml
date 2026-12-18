/* keyhtml desktop — an Electron shell around the same editor and Python server as the browser version.

   The app starts `python -m keyhtml` (its own bundled Python when packaged) on 127.0.0.1 with the whole
   disk as root and a random token that only this app's requests carry, then shows the editor in windows
   of its own: one deck per window, native panels for opening and saving, the File menu in the menu bar,
   and Play in windows the app places on the displays. Editor-side counterpart: keyhtml/static/js/desktop.js. */
const { app, BrowserWindow, Menu, dialog, ipcMain, shell, screen, session, net } = require('electron');
const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const remote = require('./remote');

const isMac = process.platform === 'darwin';
const HIDDEN = !!process.env.KEYHTML_DESKTOP_HIDDEN; // tests: no window is shown
/* The Mac App Store build (scripts/build-mas.sh, on Electron's "mas" build) runs in the App Sandbox: see
   "folders the sandbox lets the app use" below. KEYHTML_DESKTOP_MAS makes any build behave like it (tests). */
const MAS = !!process.mas || !!process.env.KEYHTML_DESKTOP_MAS;
const HOME = MAS ? os.userInfo().homedir : os.homedir(); // in the sandbox os.homedir() is the app's container
const PORT = parseInt(process.env.KEYHTML_DESKTOP_PORT, 10) || 47615; // kept from run to run: the editor's settings are stored per origin
const REPO = path.join(__dirname, '..');
const MANUAL_URL = 'https://github.com/lgbouma/keyhtml/blob/main/docs/manual.md';

if (process.env.KEYHTML_DESKTOP_USERDATA) app.setPath('userData', process.env.KEYHTML_DESKTOP_USERDATA);
app.setName('keyhtml');

const token = crypto.randomBytes(24).toString('hex');
let origin = '';
let backend = null;
let quitting = false;
let pendingFiles = []; // decks asked for before the app was ready
const editors = new Map(); // webContents id -> { win, file, dirty, autosave, closing, remote }
const sshRoot = () => path.join(app.getPath('userData'), 'ssh'); // mirrors of the decks opened through ssh (remote.js)
const shows = new Map(); // webContents id of a playing window -> { role: 'slides' | 'notes', play, editorId }
let nextShow = null; // what the next 'keyhtml-play' window is: { editorId, dual, audience, presenter }

// ---------------------------------------------------------------- settings kept by the app
const configFile = () => path.join(app.getPath('userData'), 'desktop.json');
let config = { recents: [], bounds: null };
function loadConfig() {
  try { config = Object.assign(config, JSON.parse(fs.readFileSync(configFile(), 'utf8'))); } catch (e) { /* first run */ }
}
function saveConfig() {
  try { fs.mkdirSync(path.dirname(configFile()), { recursive: true }); fs.writeFileSync(configFile(), JSON.stringify(config, null, 1)); } catch (e) { /* not fatal */ }
}
function addRecent(file) {
  config.recents = [file].concat(config.recents.filter((f) => f !== file)).slice(0, 12);
  saveConfig();
  app.addRecentDocument(file);
}
function recents() {
  config.recents = config.recents.filter((f) => fs.existsSync(f));
  return config.recents;
}

// ---------------------------------------------------------------- the Python server
function pythonCommand() {
  if (app.isPackaged) {
    const py = path.join(process.resourcesPath, 'python', 'bin', 'python3');
    return { cmd: py, args: ['-I'], env: {}, cwd: os.homedir() };
  }
  return { cmd: process.env.KEYHTML_PYTHON || 'python3', args: [], env: { PYTHONPATH: REPO }, cwd: REPO };
}
function startBackend() {
  return new Promise((resolve, reject) => {
    const py = pythonCommand();
    const args = py.args.concat(['-u', '-m', 'keyhtml', '--root', '/', '--port', String(PORT), '--no-browser', '--exit-with-parent']);
    const env = Object.assign({}, process.env, py.env, { KEYHTML_TOKEN: token, PYTHONDONTWRITEBYTECODE: '1' });
    let out = '', err = '', done = false;
    backend = spawn(py.cmd, args, { cwd: py.cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
    backend.stdout.on('data', (b) => {
      out += b;
      const m = /editor:\s+(http:\/\/[^\s/]+)\/edit/.exec(out);
      if (m && !done) { done = true; resolve(m[1]); }
    });
    backend.stderr.on('data', (b) => { err = (err + b).slice(-4000); if (!app.isPackaged) process.stderr.write(b); });
    backend.on('error', (e) => { if (!done) { done = true; reject(new Error('could not start ' + py.cmd + ': ' + e.message)); } });
    const child = backend;
    backend.on('exit', (code) => {
      if (backend === child) backend = null;
      if (!done) { done = true; return reject(new Error('the keyhtml server stopped (' + code + ')\n' + err)); }
      if (!quitting && !child.replaced) { dialog.showErrorBox('keyhtml', 'The keyhtml server stopped unexpectedly.\n\n' + err); app.exit(1); }
    });
  });
}
function api(route, body) {
  return net.fetch(origin + route, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'X-Keyhtml-Token': token, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  }).then((r) => r.json().then((j) => {
    if (!r.ok || j.error) { const e = new Error(j.error || 'HTTP ' + r.status); e.status = r.status; throw e; }
    return j;
  }));
}
const rel = (file) => file.replace(/^\/+/, ''); // the server's root is /
const ours = (url) => !!origin && (url === origin || url.startsWith(origin + '/'));
const isDeck = (file) => /\.html?$/i.test(file);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- folders the sandbox lets the app use (Mac App Store build)
/* In the App Sandbox the app reads and writes only what the user chose in a panel, and the server with
   it: a child process lives in the app's sandbox, and what the app is granted while the server runs
   reaches the server too. A panel grants the chosen file, but a deck is more than its file: talk_assets/
   beside it, and talk.html.bak and .tmp at each save. So before a deck is opened or written, the app makes
   sure of the deck's folder: it asks the server to list it, and if that fails asks the user for the folder
   (or one above it: once for all the decks in it). The grant comes with a security-scoped bookmark, kept
   in desktop.json, which gives the access back at the next launch. */
const real = (p) => { try { return fs.realpathSync(p); } catch (e) { return path.resolve(p); } };
const within = (dir, root) => dir === root || dir.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
const canUse = (dir) => { try { fs.accessSync(dir, fs.constants.R_OK | fs.constants.W_OK); return true; } catch (e) { return false; } };
function serverCanUse(dir) { // a folder that does not exist (404) is not the sandbox's doing
  return api('/api/list?dir=' + encodeURIComponent(rel(dir))).then(() => true, (e) => e.status === 404);
}
/* At launch, before the server starts: take up the access of the folders granted earlier. A bookmark that
   no longer works (the folder was moved or deleted) is dropped: the folder is asked for again when needed. */
function restoreFolders() {
  const all = Array.isArray(config.folders) ? config.folders : [];
  config.folders = all.filter((f) => {
    if (!f || typeof f.path !== 'string' || typeof f.bookmark !== 'string') return false;
    try { app.startAccessingSecurityScopedResource(f.bookmark); } catch (e) { return false; }
    return canUse(f.path);
  });
  if (config.folders.length !== all.length) saveConfig();
}
function rememberFolder(folder, bookmark) {
  if (!bookmark) return; // no bookmark came with it: the access lasts until the app quits
  const at = real(folder);
  config.folders = config.folders.filter((f) => !within(real(f.path), at)).concat([{ path: folder, bookmark }]);
  saveConfig();
}
/* Resolves to true once the server can work in the folder of `file`, asking the user if need be; to false
   if the user declines. One question at a time: a second deck of the same folder then needs none. */
let asking = Promise.resolve();
function folderAccess(file, ed) {
  if (!MAS) return Promise.resolve(true);
  const p = asking.then(() => askFolder(path.resolve(file), ed));
  asking = p.catch(() => {});
  return p.catch((e) => { dialog.showErrorBox('keyhtml', e.message); return false; });
}
async function askFolder(file, ed) {
  const dir = path.dirname(file);
  if (await serverCanUse(dir)) return true;
  if (!canUse(dir)) {
    const q = await box(ed, { type: 'info', message: 'keyhtml needs access to the folder of ' + path.basename(file),
      detail: 'A presentation keeps its pictures and movies in a folder beside it, and macOS lets keyhtml use only the folders you choose.\n\n' +
        'Grant access to the folder “' + path.basename(dir) + '”, or to a folder above it, such as the one with all your presentations or your home folder: keyhtml then does not ask again for the presentations in it.',
      buttons: ['Continue', 'Cancel'], defaultId: 0, cancelId: 1 });
    if (q.response !== 0) return false;
    for (;;) {
      const o = { title: 'Grant Access', message: 'Grant keyhtml access to this folder, or to a folder above it', buttonLabel: 'Grant Access',
        defaultPath: dir, properties: ['openDirectory'], securityScopedBookmarks: true };
      const r = await (parentFor(ed) ? dialog.showOpenDialog(ed.win, o) : dialog.showOpenDialog(o));
      if (r.canceled || !r.filePaths.length) return false;
      rememberFolder(r.filePaths[0], (r.bookmarks || [])[0]);
      if (within(real(dir), real(r.filePaths[0]))) break;
      const again = await box(ed, { type: 'warning', message: path.basename(file) + ' is not in the folder “' + path.basename(r.filePaths[0]) + '”',
        detail: 'Choose the folder ' + dir + ', or a folder above it.', buttons: ['Choose Again', 'Cancel'], defaultId: 0, cancelId: 1 });
      if (again.response !== 0) return false;
    }
    if (await serverCanUse(dir)) return true;
  }
  // The app has the access and the server does not: a server started now gets it.
  if (canUse(dir)) { await restartBackend(); if (await serverCanUse(dir)) return true; }
  throw new Error('macOS did not give keyhtml access to the folder ' + dir + '.');
}
/* Stop the server and start it again at the same address, without the open windows noticing: their
   requests wait until the new server answers. Before the old one goes, the requests under way get a
   moment to finish (a save, an upload; not the files a deck is showing, which the page loads again). */
let held = null; // while the server restarts: the requests waiting for it
const underway = new Set();
function watchRequests() {
  const wr = session.defaultSession.webRequest, filter = { urls: [origin + '/*'] };
  const counts = (d) => d.method !== 'GET' || d.url.startsWith(origin + '/api/');
  wr.onBeforeRequest(filter, (d, cb) => {
    const go = () => { if (counts(d)) underway.add(d.id); cb({}); };
    if (held) held.push(go); else go();
  });
  wr.onCompleted(filter, (d) => underway.delete(d.id));
  wr.onErrorOccurred(filter, (d) => underway.delete(d.id));
}
async function restartBackend() {
  if (held || !backend) return;
  held = [];
  try {
    for (const t0 = Date.now(); underway.size && Date.now() - t0 < 5000;) await sleep(40);
    for (let tries = 0; ; tries++) {
      const old = backend;
      if (old) { old.replaced = true; await new Promise((resolve) => { old.once('exit', resolve); old.kill(); }); }
      if ((await startBackend()) === origin) break;
      if (tries > 4) throw new Error('port ' + PORT + ' is taken'); // it went to someone else meanwhile
      await sleep(300);
    }
  } catch (e) { // as when the server stops by itself: without it no window can work
    dialog.showErrorBox('keyhtml', 'The keyhtml server could not be started again.\n\n' + e.message);
    app.exit(1);
  } finally {
    const waiting = held; held = null;
    waiting.forEach((go) => go());
  }
}
if (HIDDEN) global.khTest = { restartBackend, serverPid: () => (backend ? backend.pid : 0) };

// ---------------------------------------------------------------- editor windows
function editorOf(win) {
  if (!win || win.isDestroyed()) return null;
  return editors.get(win.webContents.id) || null;
}
let lastEditor = null; // the editor window that last had the focus
function focusedEditor() {
  const win = BrowserWindow.getFocusedWindow();
  if (win) return editorOf(win);
  return lastEditor && !lastEditor.win.isDestroyed() ? lastEditor : null; // menu used while no window of ours is key
}
function send(name, arg, ed) {
  ed = ed || focusedEditor();
  if (ed && !ed.win.isDestroyed()) ed.win.webContents.send('kh:command', name, arg);
}
function editorUrl(file) {
  return origin + '/edit' + (file ? '?file=' + encodeURIComponent(rel(file)) : '');
}
function createEditor(file) {
  const from = BrowserWindow.getFocusedWindow();
  const opts = {
    width: 1440, height: 900, minWidth: 940, minHeight: 600, show: false, title: file ? path.basename(file) : 'keyhtml',
    titleBarStyle: isMac ? 'hiddenInset' : 'default', trafficLightPosition: { x: 18, y: 21 },
    backgroundColor: '#1c1c1e',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, spellcheck: true },
  };
  if (editorOf(from) && !from.isFullScreen()) { // a further window: the same size, a step down and to the right
    const b = from.getBounds();
    Object.assign(opts, { x: b.x + 26, y: b.y + 26, width: b.width, height: b.height });
  } else if (config.bounds) {
    const d = screen.getDisplayMatching(config.bounds).workArea, b = config.bounds;
    if (b.x >= d.x && b.y >= d.y && b.x + b.width <= d.x + d.width && b.y + b.height <= d.y + d.height) Object.assign(opts, b);
  }
  const win = new BrowserWindow(opts);
  const ed = { win, file: file || '', dirty: false, autosave: true, closing: false, remote: null };
  const id = win.webContents.id;
  editors.set(id, ed);
  lastEditor = ed;
  win.on('focus', () => { lastEditor = ed; });
  if (file) { win.setRepresentedFilename(file); addRecent(file); }
  win.once('ready-to-show', () => { if (!HIDDEN) win.show(); });
  win.on('enter-full-screen', () => send('fullscreen', true, ed));
  win.on('leave-full-screen', () => send('fullscreen', false, ed));
  win.webContents.on('did-finish-load', () => { if (win.isFullScreen()) send('fullscreen', true, ed); });
  win.on('close', (e) => {
    if (!win.isFullScreen() && !win.isMinimized()) { config.bounds = win.getBounds(); saveConfig(); }
    if (ed.closing || !ed.dirty) return flushRemote(ed, e);
    e.preventDefault(); // unsaved changes: save first (autosave), or ask
    const wasQuitting = quitting; quitting = false;
    const go = () => { if (wasQuitting) quitting = true; send('saveAndClose', null, ed); };
    if (ed.autosave) return go();
    dialog.showMessageBox(win, {
      type: 'warning', message: 'Do you want to save the changes made to ' + path.basename(ed.file) + '?',
      detail: 'Your changes will be lost if you don’t save them.', buttons: ['Save', 'Cancel', 'Don’t Save'], defaultId: 0, cancelId: 1,
    }).then((r) => {
      if (r.response === 0) return go();
      if (r.response === 2) { ed.closing = true; win.close(); if (wasQuitting) app.quit(); }
    });
  });
  win.on('closed', () => {
    editors.delete(id);
    if (ed.remote) ed.remote.stop();
    if (lastEditor === ed) lastEditor = Array.from(editors.values()).pop() || null;
    for (const [sid, sh] of shows) if (sh.editorId === id) { const w = windowOf(sid); if (w) w.destroy(); }
  });
  win.loadURL(editorUrl(file));
  return ed;
}
function windowOf(contentsId) {
  return BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.webContents.id === contentsId) || null;
}
/* Open a deck: in the window that already shows it, else in the given window if that one is still
   empty (the welcome window), else in a new window. */
function openDeck(file, into, synced) {
  file = path.resolve(file);
  if (!isDeck(file)) { dialog.showErrorBox('keyhtml', path.basename(file) + ' is not an .html file.'); return null; }
  const r = synced ? null : remote.specOf(sshRoot(), file); // the mirror of a remote deck (a recent one): fetch it first
  if (r) { openRemote(remote.label(r), into); return null; }
  for (const ed of editors.values()) {
    if (ed.file === file) { if (ed.win.isMinimized()) ed.win.restore(); if (!HIDDEN) ed.win.focus(); return ed; }
  }
  if (!into || into.file) into = Array.from(editors.values()).find((ed) => !ed.file) || null;
  if (!into) return createEditor(file);
  into.file = file; into.dirty = false;
  into.win.setRepresentedFilename(file); into.win.setTitle(titleOf(into));
  addRecent(file);
  into.win.loadURL(editorUrl(file));
  if (!HIDDEN) into.win.focus();
  return into;
}
function titleOf(ed) {
  if (!ed.file) return 'keyhtml';
  return path.basename(ed.file) + (ed.remote ? ' — ' + ed.remote.r.target : '');
}

// ---------------------------------------------------------------- decks on another machine (remote.js)
const box = (ed, o) => (parentFor(ed) ? dialog.showMessageBox(ed.win, o) : dialog.showMessageBox(o));
async function openRemote(spec, into) {
  if (MAS) { dialog.showErrorBox('Open through SSH', 'The App Store version of keyhtml cannot run ssh: macOS keeps it away from your ssh keys.'); return null; }
  let r;
  try { r = remote.parse(spec); } catch (e) { dialog.showErrorBox('Open through SSH', e.message); return null; }
  const local = remote.localPath(sshRoot(), r);
  for (const ed of editors.values()) if (ed.file === local) return openDeck(local, into, true);
  const s = new remote.Session(r, local);
  const busy = parentFor(into);
  if (busy) { busy.setProgressBar(2); send('notice', { text: 'Opening ' + s.label + '…', ms: 4000 }, into); }
  try {
    try { await s.sync(); } catch (e) {
      if (e.code !== 'missing') throw e;
      const q = await box(into, { type: 'question', message: path.basename(local) + ' does not exist on ' + r.target + '. Create it?',
        detail: s.label, buttons: ['Create', 'Cancel'], defaultId: 0, cancelId: 1 });
      if (q.response !== 0) return null;
      s.allowCreate = true;
      fs.rmSync(local, { force: true }); // a leftover mirror of a deck that is gone
    }
  } catch (e) {
    dialog.showErrorBox('Open through SSH', e.message);
    return null;
  } finally {
    if (busy && !busy.isDestroyed()) busy.setProgressBar(-1);
  }
  const ed = openDeck(local, into, true);
  if (!ed) return null;
  if (ed.remote) { ed.remote.stop(); }
  ed.remote = s;
  ed.win.setTitle(titleOf(ed));
  s.start((kind, detail) => {
    if (ed.win.isDestroyed()) return;
    if (kind === 'error') send('notice', { text: 'Not saved on ' + r.target + ' (kept on this Mac, will retry): ' + detail.split('\n').pop(), kind: 'error', ms: 9000 }, ed);
    else if (kind === 'ok') send('notice', { text: 'Saved on ' + r.target + ' again', kind: 'ok', ms: 4000 }, ed);
    else if (kind === 'conflict') {
      box(ed, { type: 'warning', message: 'The deck changed on ' + r.target + ' and on this Mac at the same time.',
        detail: 'The version from ' + r.target + ' is now open. The version of this Mac was kept as\n' + detail });
    }
  });
  return ed;
}
/* A window on a remote deck is closing (its deck is saved in the mirror): send what is not there yet. */
function flushRemote(ed, e) {
  const s = ed.remote;
  if (!s || s.flushed) return;
  e.preventDefault();
  const wasQuitting = quitting; quitting = false;
  ed.win.setProgressBar(2);
  const close = () => { s.flushed = true; if (!ed.win.isDestroyed()) ed.win.close(); if (wasQuitting) app.quit(); };
  s.sync().then(close, (err) => {
    if (ed.win.isDestroyed()) return;
    ed.win.setProgressBar(-1);
    dialog.showMessageBox(ed.win, { type: 'warning', message: 'The deck could not be saved on ' + s.r.target + '.',
      detail: err.message + '\n\nYour changes are kept on this Mac and are sent the next time you open the deck through SSH.',
      buttons: ['Close Anyway', 'Cancel'], defaultId: 0, cancelId: 1 }).then((q) => { if (q.response === 0) close(); });
  });
}
function cmdOpenSsh() {
  const ed = focusedEditor();
  if (ed) send('openSsh', null, ed); else if (origin) createEditor(''); // the welcome window has the button
}

/* Open decks, each as openDeck does. In the Mac App Store build one after the other, each once the
   server can use its folder (folderAccess): a deck whose folder the user does not grant is left out. */
async function openDecks(files, into) {
  if (!MAS) { files.forEach((f) => openDeck(f, into)); return; }
  for (const f of files) if (await folderAccess(f, into)) openDeck(f, into);
}
function openFiles(files) {
  files = files.filter((f) => isDeck(f));
  if (!app.isReady() || !origin) { pendingFiles = pendingFiles.concat(files); return; }
  openDecks(files);
}
function parentFor(ed) { return ed && !ed.win.isDestroyed() ? ed.win : undefined; }
function startDir(ed) {
  if (ed && ed.file) return path.dirname(ed.file);
  const last = recents()[0];
  return last ? path.dirname(last) : (MAS ? path.join(HOME, 'Documents') : app.getPath('documents'));
}

// ---------------------------------------------------------------- file commands
const HTML = [{ name: 'Presentations', extensions: ['html', 'htm'] }];
async function cmdOpen(ed) {
  ed = ed || focusedEditor();
  const args = [{ title: 'Open', defaultPath: startDir(ed), filters: HTML, properties: ['openFile', 'multiSelections'] }];
  if (parentFor(ed)) args.unshift(parentFor(ed));
  const r = await dialog.showOpenDialog(...args);
  if (!r.canceled) await openDecks(r.filePaths, ed);
}
async function cmdNew(ed) {
  ed = ed || focusedEditor();
  const args = [{ title: 'New Presentation', buttonLabel: 'Create', defaultPath: path.join(startDir(ed), 'Untitled.html'), filters: HTML,
    message: 'Choose where to keep the new presentation' }];
  if (parentFor(ed)) args.unshift(parentFor(ed));
  const r = await dialog.showSaveDialog(...args);
  if (r.canceled || !r.filePath) return;
  let file = r.filePath;
  if (!isDeck(file)) file += '.html';
  for (const other of editors.values()) {
    if (other.file === file) { dialog.showErrorBox('keyhtml', path.basename(file) + ' is open in another window.'); return; }
  }
  if (!(await folderAccess(file, ed))) return;
  if (fs.existsSync(file)) await shell.trashItem(file); // "Replace" in the panel: start from an empty deck
  openDeck(file, ed);
}
async function saveAsPanel(ed, current) {
  const r = await dialog.showSaveDialog(ed.win, { title: 'Save a Copy As', defaultPath: current || path.join(startDir(ed), 'Untitled.html'), filters: HTML });
  if (r.canceled || !r.filePath) return '';
  const file = isDeck(r.filePath) ? r.filePath : r.filePath + '.html';
  for (const other of editors.values()) {
    if (other !== ed && other.file === file) { dialog.showErrorBox('keyhtml', path.basename(file) + ' is open in another window.'); return ''; }
  }
  if (!(await folderAccess(file, ed))) return '';
  return file;
}
async function cmdImportPptx(ed) {
  ed = ed || focusedEditor();
  const parent = parentFor(ed);
  const box = (o) => (parent ? dialog.showMessageBox(parent, o) : dialog.showMessageBox(o));
  const pick = (o) => (parent ? dialog.showOpenDialog(parent, o) : dialog.showOpenDialog(o));
  const a = await pick({ title: 'Import PowerPoint', message: 'Choose a PowerPoint file (from Keynote: File ▸ Export To ▸ PowerPoint)',
    defaultPath: startDir(ed), filters: [{ name: 'PowerPoint', extensions: ['pptx'] }], properties: ['openFile'] });
  if (a.canceled) return;
  const pptx = a.filePaths[0];
  if (!(await folderAccess(pptx, ed))) return; // the deck is written beside the .pptx
  let pdf = null, pdfCopy = null;
  const q = await box({ type: 'question', message: 'Is there a PDF export of the same deck?',
    detail: 'From Keynote, also export the deck as a PDF (one page per slide). The import uses it to recover highlighted text and the exact position of labels.',
    buttons: ['Choose PDF…', 'Import Without', 'Cancel'], defaultId: 0, cancelId: 2 });
  if (q.response === 2) return;
  if (q.response === 0) {
    const b = await pick({ title: 'PDF export of ' + path.basename(pptx), defaultPath: path.dirname(pptx), filters: [{ name: 'PDF', extensions: ['pdf'] }], properties: ['openFile'] });
    if (b.canceled) return;
    pdf = b.filePaths[0];
    if (MAS && path.dirname(pdf) !== path.dirname(pptx)) { // a file from some other folder: the server reads a copy the sandbox surely lets it read
      pdfCopy = fs.mkdtempSync(path.join(app.getPath('temp'), 'keyhtml-pdf-'));
      fs.copyFileSync(pdf, path.join(pdfCopy, path.basename(pdf)));
      pdf = path.join(pdfCopy, path.basename(pdf));
    }
  }
  const run = (force) => api('/api/pptximport', { pptx: rel(pptx), pdf: pdf ? rel(pdf) : null, force });
  if (parent) parent.setProgressBar(2);
  let res;
  try {
    try { res = await run(false); } catch (e) {
      if (e.status !== 409) throw e;
      const out = pptx.replace(/\.pptx$/i, '') + '.html';
      const o = await box({ type: 'warning', message: path.basename(out) + ' already exists. Replace it?', buttons: ['Replace', 'Cancel'], defaultId: 1, cancelId: 1 });
      if (o.response !== 0) return;
      res = await run(true);
    }
  } catch (e) {
    dialog.showErrorBox('Import failed', e.message);
    return;
  } finally {
    if (parent && !parent.isDestroyed()) parent.setProgressBar(-1);
    if (pdfCopy) fs.rmSync(pdfCopy, { recursive: true, force: true });
  }
  const notes = res.warnings.slice(0, 8);
  if (!res.ffmpeg) notes.push('ffmpeg was not found: movies were copied unchanged.');
  if (notes.length) await box({ type: 'info', message: 'Imported ' + res.slides + ' slides', detail: notes.join('\n') });
  openDeck(res.path, ed);
}
/* PDF of the deck: the player's print layout (?print), one page per build of each slide, at the slide's
   size. The player says when its pages are ready (khPlayer.printReady: movies on their frame). */
async function exportPdf(ed, o) {
  const r = await dialog.showSaveDialog(ed.win, { title: 'Export to PDF', defaultPath: o.file.replace(/\.html?$/i, '') + '.pdf', filters: [{ name: 'PDF', extensions: ['pdf'] }] });
  if (r.canceled || !r.filePath) return null;
  if (!ours(o.url.startsWith('/') ? origin + o.url : o.url)) throw new Error('not a deck of this app');
  const win = new BrowserWindow({ show: false, width: 1280, height: 720, webPreferences: { sandbox: true, contextIsolation: true } });
  try {
    await win.loadURL(origin + o.url);
    await win.webContents.executeJavaScript(
      'Promise.all([document.fonts.ready].concat(Array.from(document.images).map(function (i) { return i.complete ? null : new Promise(function (r) { i.onload = i.onerror = r; }); })))' +
      '.then(function () { return window.khPlayer && khPlayer.printReady ? khPlayer.printReady() : null; })' +
      '.then(function () { return new Promise(function (r) { setTimeout(r, 300); }); })');
    const data = await win.webContents.printToPDF({
      printBackground: true, margins: { top: 0, bottom: 0, left: 0, right: 0 },
      pageSize: { width: o.width / 96, height: o.height / 96 }, // inches; a slide pixel is a CSS pixel
    });
    fs.writeFileSync(r.filePath, data);
    return { path: r.filePath, size: data.length };
  } finally {
    win.destroy();
  }
}

// ---------------------------------------------------------------- play
/* Which display shows the slides, and which the presenter view: the built-in display (or the one the
   editor is on) is the presenter's, the largest other one the audience's. */
function pickDisplays(ed) {
  const all = screen.getAllDisplays();
  const here = screen.getDisplayMatching(ed.win.getBounds());
  if (all.length < 2) return { dual: false, audience: here, presenter: here };
  const presenter = all.find((d) => d.internal) || here;
  const audience = all.filter((d) => d.id !== presenter.id).sort((a, b) => b.size.width * b.size.height - a.size.width * a.size.height)[0];
  return { dual: true, audience, presenter };
}
function beginShow(ed) {
  for (const [sid, sh] of shows) if (sh.editorId === ed.win.webContents.id && sh.play) { const w = windowOf(sid); if (w) w.destroy(); }
  nextShow = Object.assign({ editorId: ed.win.webContents.id }, pickDisplays(ed));
  return { dual: nextShow.dual };
}
function fillDisplay(win, display) {
  win.setBounds(display.bounds);
  if (HIDDEN) return;
  if (isMac) win.setSimpleFullScreen(true); else win.setFullScreen(true);
  win.show(); win.focus();
}
const showWindowOptions = { show: false, backgroundColor: '#000000', titleBarStyle: 'default', autoHideMenuBar: true,
  webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true } };
function handleWindowOpen(contents, details) {
  const url = details.url;
  if (!ours(url)) {
    if (/^(https?|mailto):/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  }
  return { action: 'allow', overrideBrowserWindowOptions: showWindowOptions };
}
function handleCreatedWindow(opener, win, details) {
  const openerShow = shows.get(opener.id);
  const id = win.webContents.id;
  let sh = null;
  if (details.frameName === 'keyhtml-play' && nextShow && nextShow.editorId === opener.id) {
    sh = { role: 'slides', play: nextShow, editorId: opener.id };
    nextShow = null;
    fillDisplay(win, sh.play.audience);
  } else if (/^(khnotes|khpresenter)$/.test(details.frameName) && openerShow && openerShow.play) {
    sh = { role: 'notes', play: openerShow.play, editorId: openerShow.editorId };
    fillDisplay(win, sh.play.presenter);
    const slides = windowOf(opener.id); // the keys go to the slides
    if (slides && !HIDDEN) slides.focus();
  } else {
    sh = { role: editors.has(opener.id) ? 'slides' : 'notes', play: null, editorId: editors.has(opener.id) ? opener.id : (openerShow ? openerShow.editorId : 0) };
    if (!HIDDEN) win.show();
  }
  shows.set(id, sh);
  win.on('closed', () => {
    shows.delete(id);
    if (sh.role !== 'slides') return;
    for (const [sid, other] of shows) if (other.role === 'notes' && other.editorId === sh.editorId && other.play === sh.play) { const w = windowOf(sid); if (w) w.destroy(); }
    const ed = editors.get(sh.editorId);
    if (ed && !ed.win.isDestroyed() && !HIDDEN && sh.play) ed.win.focus();
  });
}

// ---------------------------------------------------------------- keys
/* The editor handles its own shortcuts, exactly as in a browser, so key presses go to the page and the
   menu bar only shows them. The exceptions are the keys that need the menu: the clipboard, undo and
   select-all (which the menu routes to the text field or the slide), and the app's own (new, open,
   close, quit, …). */
function menuOwnsKey(input) {
  const k = (input.key || '').toLowerCase();
  const mod = isMac ? input.meta : input.control;
  if (!mod) return k === 'f11';
  if (input.alt) return k === 'h' || k === 'i' || k === 'dead' || input.code === 'KeyI' || input.code === 'KeyH';
  if (isMac && input.control) return k === 'f';
  if (input.shift) return k === 'z' || k === 's' || k === 'v';
  return 'cxvzaqwmhno,`'.indexOf(k) >= 0 && k.length === 1;
}

// ---------------------------------------------------------------- menu bar
function buildMenu() {
  const c = (label, name, arg, accelerator) => ({ label, accelerator, click: () => send(name, arg) });
  const sep = { type: 'separator' };
  const shapes = [['Rectangle', 'rect'], ['Rounded Rectangle', 'rounded'], ['Ellipse', 'ellipse'], ['Triangle', 'triangle'], ['Diamond', 'diamond'],
    ['Pentagon', 'pentagon'], ['Hexagon', 'hexagon'], ['Star', 'star'], ['Arrow Right', 'rarrow'], ['Arrow Left', 'larrow'], ['Chevron', 'chevron'], null,
    ['Line', 'line'], ['Arrow Line', 'arrow'], ['Double Arrow', 'darrow'], ['Curve', 'curve'], ['Curved Arrow', 'carrow'], null, ['Fade', 'fade']];
  const template = [
    ...(isMac ? [{ label: app.name, submenu: [
      { role: 'about' }, sep,
      c('Settings…', 'settings', null, 'Cmd+,'), sep,
      { role: 'services' }, sep, { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, sep, { role: 'quit' },
    ] }] : []),
    { label: 'File', submenu: [
      { label: 'New…', accelerator: 'CmdOrCtrl+N', click: () => cmdNew() },
      { label: 'Open…', accelerator: 'CmdOrCtrl+O', click: () => cmdOpen() },
      ...(MAS ? [] : [{ label: 'Open through SSH…', click: () => cmdOpenSsh() }]), // the sandbox has no ssh keys
      ...(isMac ? [{ label: 'Open Recent', role: 'recentDocuments', submenu: [{ label: 'Clear Menu', role: 'clearRecentDocuments' }] }] : []),
      sep,
      { label: 'Close', role: 'close' },
      c('Save', 'save', null, 'CmdOrCtrl+S'),
      c('Save a Copy As…', 'saveAs', null, 'Shift+CmdOrCtrl+S'),
      sep,
      { label: 'Import PowerPoint…', click: () => cmdImportPptx() },
      c('Export to PDF…', 'exportPdf'),
      c('Export Standalone HTML…', 'exportStandalone'),
      sep,
      ...(MAS ? [] : [c('Insert File from Path…', 'importPath')]), // the sandbox only gives files chosen in a panel
      c(isMac ? 'Reveal in Finder' : 'Show in Folder', 'reveal'),
      c('Open in Browser', 'browser'),
      ...(isMac ? [] : [sep, c('Settings…', 'settings'), { role: 'quit' }]),
    ] },
    { label: 'Edit', submenu: [
      c('Undo', 'undo', null, 'CmdOrCtrl+Z'),
      c('Redo', 'redo', null, 'Shift+CmdOrCtrl+Z'),
      sep,
      { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'pasteAndMatchStyle' },
      c('Delete', 'del'),
      c('Select All', 'selectAll', null, 'CmdOrCtrl+A'),
      sep,
      c('Duplicate', 'duplicate', null, 'CmdOrCtrl+D'),
    ] },
    { label: 'Insert', submenu: [
      c('Text Box', 'text'),
      { label: 'Shape', submenu: shapes.map((s) => (s ? c(s[0], 'shape', s[1]) : sep)) },
      sep,
      c('Image or PDF…', 'image'),
      c('Movie or Audio…', 'movie'),
      sep,
      c('Equation…', 'equation'), c('Code…', 'code'), c('Table', 'table'), c('HTML…', 'html'),
    ] },
    { label: 'Slide', submenu: [
      c('New Slide', 'newSlide', null, 'Shift+CmdOrCtrl+N'),
      c('Duplicate Slide', 'duplicateSlide'),
      c('Skip Slide', 'skipSlide'),
      c('Delete Slide', 'deleteSlide'),
      sep,
      c('Previous Slide', 'prevSlide'), c('Next Slide', 'nextSlide'),
    ] },
    { label: 'Arrange', submenu: [
      c('Bring Forward', 'order', 'forward', 'CmdOrCtrl+]'),
      c('Bring to Front', 'order', 'front', 'Shift+CmdOrCtrl+]'),
      c('Send Backward', 'order', 'backward', 'CmdOrCtrl+['),
      c('Send to Back', 'order', 'back', 'Shift+CmdOrCtrl+['),
      sep,
      { label: 'Align', submenu: [c('Left', 'align', 'left'), c('Center', 'align', 'centerh'), c('Right', 'align', 'right'), sep,
        c('Top', 'align', 'top'), c('Middle', 'align', 'centerv'), c('Bottom', 'align', 'bottom')] },
      { label: 'Distribute', submenu: [c('Horizontally', 'distribute', 'h'), c('Vertically', 'distribute', 'v')] },
      c('Center on Slide', 'centerOnSlide'),
      sep,
      c('Group', 'group', null, 'CmdOrCtrl+G'),
      c('Ungroup', 'ungroup', null, 'Shift+CmdOrCtrl+G'),
      c('Lock / Unlock', 'lock', null, 'CmdOrCtrl+L'),
    ] },
    { label: 'View', submenu: [
      c('Zoom In', 'zoom', 1, 'CmdOrCtrl+='),
      c('Zoom Out', 'zoom', -1, 'CmdOrCtrl+-'),
      c('Fit Slide', 'zoom', 0, 'CmdOrCtrl+0'),
      sep,
      c('Format', 'tab', 'format'), c('Animate', 'tab', 'animate'), c('Document', 'tab', 'document'),
      sep,
      { role: 'togglefullscreen' },
      ...(app.isPackaged ? [] : [sep, { role: 'reload' }]),
      { role: 'toggleDevTools', visible: !app.isPackaged },
    ] },
    { label: 'Play', submenu: [
      c('Play from Start', 'play', true),
      c('Play from Current Slide', 'play', false, 'Alt+CmdOrCtrl+P'),
      sep,
      c('Rehearse from Start', 'rehearse', true),
      c('Rehearse from Current Slide', 'rehearse', false),
    ] },
    { role: 'windowMenu' },
    { role: 'help', submenu: [
      c('Keyboard Shortcuts', 'shortcuts', null, 'CmdOrCtrl+/'),
      { label: 'keyhtml Manual', click: () => shell.openExternal(MANUAL_URL) },
    ] },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ---------------------------------------------------------------- messages from the editor
function senderEditor(e) {
  const ed = editors.get(e.sender.id);
  if (!ed || e.senderFrame !== e.sender.mainFrame || !ours(e.senderFrame.url)) return null;
  return ed;
}
ipcMain.on('kh:boot', (e) => { e.returnValue = senderEditor(e) ? { home: HOME, version: app.getVersion(), sshRoot: sshRoot(), mas: MAS } : null; });
ipcMain.on('kh:send', (e, name, arg) => {
  const ed = senderEditor(e);
  if (!ed || name !== 'state' || !arg) return;
  const file = arg.file ? path.resolve(String(arg.file)) : '';
  if (file && file !== ed.file) {
    if (ed.remote) { ed.remote.sync().catch(() => {}); ed.remote.stop(); ed.remote = null; } // saved as another file: no longer the remote deck
    ed.file = file; ed.win.setRepresentedFilename(file); addRecent(file);
  }
  ed.dirty = !!arg.dirty; ed.autosave = !!arg.autosave;
  ed.win.setTitle(titleOf(ed));
  ed.win.setDocumentEdited(ed.dirty);
});
ipcMain.handle('kh:invoke', async (e, name, arg) => {
  const ed = senderEditor(e);
  if (!ed) throw new Error('not the editor');
  switch (name) {
    case 'open': return cmdOpen(ed);
    case 'new': return cmdNew(ed);
    case 'importPptx': return cmdImportPptx(ed);
    case 'openPath': return void (await openDecks([String(arg)], ed));
    case 'openSsh': return void (await openRemote(String(arg), ed));
    case 'recents': return recents();
    case 'saveAsPanel': return saveAsPanel(ed, arg ? String(arg) : '');
    case 'beginShow': return beginShow(ed);
    case 'exportPdf': return exportPdf(ed, arg);
    case 'openInBrowser': return void shell.openExternal(require('url').pathToFileURL(ed.file).href);
    case 'reveal': return void shell.showItemInFolder(ed.file); // Mac App Store build: the server's `open -R` is not for the sandbox
    case 'closeNow': ed.closing = true; ed.win.close(); if (quitting) app.quit(); return null;
    default: throw new Error('unknown request ' + name);
  }
});

// ---------------------------------------------------------------- app
app.on('web-contents-created', (_e, contents) => {
  contents.setWindowOpenHandler((details) => handleWindowOpen(contents, details));
  contents.on('did-create-window', (win, details) => handleCreatedWindow(contents, win, details));
  contents.on('will-navigate', (e, url) => { if (!ours(url)) { e.preventDefault(); if (/^(https?|mailto):/i.test(url)) shell.openExternal(url); } });
  contents.on('will-prevent-unload', (e) => e.preventDefault()); // closing is decided in the window's close handler
  contents.on('before-input-event', (_ev, input) => { if (input.type === 'keyDown') contents.setIgnoreMenuShortcuts(!menuOwnsKey(input)); });
});
app.on('open-file', (e, file) => { e.preventDefault(); openFiles([file]); });
app.on('before-quit', () => { quitting = true; });
app.on('window-all-closed', () => { if (!isMac) app.quit(); });
app.on('activate', () => { if (origin && !editors.size) createEditor(''); });
app.on('will-quit', () => { quitting = true; if (backend) backend.kill(); });

const argvFiles = (argv) => argv.slice(app.isPackaged ? 1 : 2).filter((a) => !a.startsWith('-') && isDeck(a)).map((a) => path.resolve(a));
/* Electron's Mac App Store build keeps the lock's socket in a folder of a fixed name (tmp/S in the
   container). An app that was killed leaves it behind, and the next launch is then refused the lock
   once, while Electron clears the folder: so there, ask a second time. */
const singleInstance = () => app.requestSingleInstanceLock() || (!!process.mas && app.requestSingleInstanceLock());
if (!singleInstance()) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv, cwd) => {
    const files = argv.slice(1).filter((a) => !a.startsWith('-') && isDeck(a)).map((a) => path.resolve(cwd, a));
    if (files.length) openFiles(files);
    else { const ed = Array.from(editors.values())[0]; if (ed) ed.win.focus(); else if (origin) createEditor(''); }
  });
  app.whenReady().then(async () => {
    loadConfig();
    if (MAS) restoreFolders();
    app.setAboutPanelOptions({ applicationName: 'keyhtml', applicationVersion: app.getVersion(), copyright: 'A Keynote-style editor for HTML slide decks.', website: 'https://github.com/lgbouma/keyhtml' });
    buildMenu();
    try {
      origin = await startBackend();
    } catch (err) {
      if (HIDDEN) console.error('keyhtml could not start: ' + err.message); else dialog.showErrorBox('keyhtml could not start', err.message);
      return app.exit(1);
    }
    session.defaultSession.webRequest.onBeforeSendHeaders({ urls: [origin + '/*'] }, (d, cb) => {
      d.requestHeaders['X-Keyhtml-Token'] = token;
      cb({ requestHeaders: d.requestHeaders });
    });
    if (MAS) watchRequests();
    const files = pendingFiles.concat(argvFiles(process.argv));
    pendingFiles = [];
    if (MAS) { // each deck once its folder is granted; with none granted, the welcome window
      await openDecks(files);
      if (!editors.size) createEditor('');
    } else if (files.length) files.forEach((f) => openDeck(f)); else createEditor('');
  });
}
