/* keyhtml editor — the desktop app (desktop/, an Electron shell around this same editor and server).
   Does nothing in a browser: everything here hangs off window.khDesktop, which the app's preload script
   provides. In the app the server's root is the whole disk, so M.file is an absolute path without its
   leading slash; files are chosen with native panels, each deck has its own window, the File menu lives
   in the menu bar, and Play uses windows the app places on the displays. */
KH.desktop = (function () {
  var B = window.khDesktop;
  if (!B) return null;
  var D = { home: B.home || '' }, M = KH.model, h = KH.h;
  var IO, U, C;
  document.documentElement.classList.add('kh-desktop', 'kh-' + B.platform);

  D.invoke = function (name, arg) { return B.invoke(name, arg); };
  D.abs = function (file) { return file ? '/' + file.replace(/^\/+/, '') : ''; };
  D.rel = function (path) { return String(path || '').replace(/^\/+/, ''); };
  D.pretty = function (file) { // /Users/me/talks/a.html -> ~/talks/a.html; the mirror of a remote deck -> user@host:/talks/a.html
    var p = D.abs(file);
    if (B.sshRoot && p.indexOf(B.sshRoot + '/') === 0) {
      var m = /^([^\/]+)\/(~\/)?(.*)$/.exec(p.slice(B.sshRoot.length + 1));
      if (m) return m[1] + ':' + (m[2] || '/') + m[3];
    }
    return D.home && p.indexOf(D.home + '/') === 0 ? '~' + p.slice(D.home.length) : p;
  };
  function base(file) { return (file || '').replace(/^.*\//, ''); }
  function editable() {
    var a = document.activeElement;
    return !!(KH.text.editing || (a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.isContentEditable)));
  }

  // ------------------------------------------------------------ window state
  var sent = '';
  function report() {
    var st = { file: M.file ? D.abs(M.file) : '', dirty: !!IO.dirty, autosave: !!IO.autosave };
    var key = JSON.stringify(st);
    if (key === sent) return;
    sent = key; B.send('state', st);
    var t = KH.$('#tb-title'); if (t) { t.textContent = base(M.file); t.title = D.pretty(M.file); }
  }

  // ------------------------------------------------------------ welcome (a window with no deck yet)
  function welcome() {
    var list = h('div', { class: 'file-list' });
    var body = h('div', {},
      h('div', { style: { display: 'flex', gap: '8px', marginBottom: '14px' } },
        h('button', { class: 'mbtn primary', onclick: function () { D.invoke('new'); } }, 'New Presentation…'),
        h('button', { class: 'mbtn', onclick: function () { D.invoke('open'); } }, 'Open…'),
        B.mas ? null : h('button', { class: 'mbtn', onclick: function () { commands.openSsh(); } }, 'Open through SSH…'),
        h('button', { class: 'mbtn', onclick: function () { D.invoke('importPptx'); } }, 'Import PowerPoint…')),
      h('div', { style: { fontWeight: '600', marginBottom: '4px' } }, 'Recent'), list,
      h('div', { class: 'hint' }, 'A presentation is a plain .html file with its pictures and movies in a folder beside it. Other .html slide decks are imported: each <section> becomes a slide.'));
    D.invoke('recents').then(function (items) {
      list.innerHTML = '';
      (items || []).forEach(function (p) {
        var row = h('div', { class: 'file-row' }, base(p), h('span', { class: 'meta' }, D.pretty(p).replace(/\/[^/]*$/, '')));
        row.addEventListener('click', function () { D.invoke('openPath', p); });
        list.appendChild(row);
      });
      if (!items || !items.length) list.appendChild(h('div', { class: 'file-row', style: { color: '#999' } }, 'No recent presentations'));
    });
    U.modal({ title: 'keyhtml', body: body, width: '560px', buttons: [] });
  }

  // ------------------------------------------------------------ menu bar commands
  var commands = {
    save: function () { if (KH.text.editing) KH.text.exit(); if (C.crop) C.exitCrop(); IO.save(); },
    saveAs: function () { IO.saveAs(); },
    exportPdf: function () { IO.print(); },
    exportStandalone: function () { IO.exportStandalone(); },
    importPath: function () { KH.toolbar.importPath(); },
    reveal: function () { IO.reveal(); },
    browser: function () { IO.playInTab(); },
    undo: function (redo) {
      if (editable()) { document.execCommand(redo ? 'redo' : 'undo'); return; }
      if (C.crop) C.exitCrop(true);
      if (redo) M.history.redo(); else M.history.undo();
    },
    redo: function () { commands.undo(true); },
    selectAll: function () { if (editable()) document.execCommand('selectAll'); else C.selectAll(); },
    del: function () { if (editable()) document.execCommand('delete'); else if (C.sel.length) C.deleteSelection(); },
    duplicate: function () { if (C.sel.length) C.duplicateSelection(); else KH.nav.duplicate([M.cur]); },
    text: function () { KH.toolbar.insertText(); },
    shape: function (id) { KH.toolbar.insertShape(id); },
    image: function () { IO.pickFiles('image/*,.pdf,.svg', true); },
    movie: function () { IO.pickFiles('video/*,audio/*', true); },
    equation: function () { if (KH.text.editing) KH.text.exit(); U.editEquation(); },
    code: function () { if (KH.text.editing) KH.text.exit(); U.editCode(); },
    table: function () { KH.toolbar.insertTable(); },
    html: function () { if (KH.text.editing) KH.text.exit(); U.editHtml(); },
    newSlide: function () { KH.nav.addSlide(); },
    duplicateSlide: function () { KH.nav.duplicate([M.cur]); },
    deleteSlide: function () { KH.nav.remove([M.cur]); },
    skipSlide: function () { KH.nav.toggleSkip([M.cur]); },
    prevSlide: function () { KH.nav.goto(M.cur - 1); },
    nextSlide: function () { KH.nav.goto(M.cur + 1); },
    order: function (how) { C.reorder(how); },
    group: function () { C.group(); },
    ungroup: function () { C.ungroup(); },
    lock: function () { if (C.sel.length) C.toggleLock(); },
    align: function (how) { if (C.sel.length) C.align(how); },
    distribute: function (axis) { C.distribute(axis); },
    centerOnSlide: function () { C.centerOnSlide('h'); C.centerOnSlide('v'); },
    zoom: function (dir) { if (dir) C.zoomStep(dir); else C.fit(); },
    tab: function (name) { KH.inspector.setTab(name); },
    play: function (fromStart) { IO.play(!!fromStart); },
    rehearse: function (fromStart) { IO.rehearse(!!fromStart); },
    // a deck on another machine: the app mirrors it here and keeps the two in step (desktop/remote.js)
    openSsh: function () {
      if (B.mas) return;
      var last = ''; try { last = localStorage.getItem('kh-ssh-last') || ''; } catch (e) {}
      U.prompt('Open through SSH', 'The deck on the other machine, as user@host:/path/to/deck.html. Uses your ssh keys and ~/.ssh/config; the deck is edited there, with a working copy on this Mac.', last).then(function (v) {
        v = (v || '').trim(); if (!v) return;
        try { localStorage.setItem('kh-ssh-last', v); } catch (e) {}
        D.invoke('openSsh', v);
      });
    },
    notice: function (o) { KH.toast(o.text, o.kind, o.ms); },
    settings: function () { U.settings(); },
    shortcuts: function () { U.shortcuts(); },
    fullscreen: function (on) { document.documentElement.classList.toggle('kh-fullscreen', !!on); },
    // the window is closing with unsaved changes: save, then let it go
    saveAndClose: function () {
      if (KH.text.editing) KH.text.exit();
      Promise.resolve(IO.save({ quiet: true })).then(function wait() {
        if (IO.saving) return new Promise(function (r) { setTimeout(r, 50); }).then(wait);
        if (!IO.dirty) D.invoke('closeNow');
      });
    },
  };
  var needsDeck = /^(?!settings|shortcuts|fullscreen|openSsh|notice)/;
  B.onCommand(function (name, arg) {
    var fn = commands[name];
    if (!fn) return;
    if (name === 'fullscreen') return fn(arg);
    if (IO.showing && IO.showing()) return;
    if (name === 'notice') return fn(arg);
    if (U.modalOpen() && name !== 'saveAndClose' && !(name === 'openSsh' && !M.file)) return; // a dialog is up: as with the keyboard, it has the floor
    if (!M.file && needsDeck.test(name)) return;
    try { fn(arg); } catch (e) { console.error('menu command ' + name, e); }
  });

  // ------------------------------------------------------------ the Mac App Store build
  /* There the app and its server run in the App Sandbox, which gives them the files and folders the user
     chose in a panel and nothing else (desktop/main.js asks for the deck's folder). What cannot work is
     not offered: a file named by its path, and Open through SSH (above). The Finder is asked by the app:
     the server's own way (`open -R`) is not for the sandbox. */
  function masInit() {
    IO.reveal = function () { return D.invoke('reveal').catch(function (e) { KH.toast(e.message, 'error'); }); };
    var menu = U.menu;
    U.menu = function (items) { return menu(items.filter(function (it) { return it.id !== 'importPath' && it.action !== KH.toolbar.importPath; })); };
    commands.importPath = function () {};
  }

  // ------------------------------------------------------------ the editor's file and play actions
  D.init = function () {
    IO = KH.io; U = KH.ui; C = KH.canvas;
    var left = KH.$('.tb-left');
    left.insertBefore(h('span', { id: 'tb-title' }), left.firstChild);

    IO.pathLabel = function (file) { return D.pretty(file); };
    var status = IO.status;
    IO.status = function (text) { status(text); report(); };
    KH.on('load', report);

    U.openDialog = function (opts) {
      if (opts && opts.cancelable === false) welcome(); else D.invoke('open');
    };
    IO.saveAs = function () {
      return D.invoke('saveAsPanel', M.file ? D.abs(M.file) : '').then(function (path) {
        if (!path) return;
        IO.setFile(D.rel(path)); M.mtime = 0; M.exists = false;
        return IO.save({ force: true }); // the panel has already asked about replacing an existing file
      });
    };
    /* Play: the slides in a window of their own that the app makes fullscreen. With a second display
       the player is asked (?rehearse) to open its presenter window too; the app puts the slides on the
       external display and the presenter view on the built-in one. Escape comes back to the editor. */
    IO.play = function (fromStart) {
      var n = fromStart ? 1 : M.cur + 1;
      return IO.save({ quiet: true }).then(function () { return D.invoke('beginShow'); }).then(function (r) {
        window.open(IO.deckUrl() + (r && r.dual ? '?rehearse=' + Date.now() : '') + '#' + n, 'keyhtml-play');
      });
    };
    IO.playInTab = function () {
      return IO.save({ quiet: true }).then(function () { return D.invoke('openInBrowser', D.abs(M.file)); });
    };
    if (B.mas) masInit();
    IO.print = function () {
      return IO.save({ quiet: true }).then(function () {
        IO.status('Exporting PDF…');
        return D.invoke('exportPdf', { url: IO.deckUrl() + '?print', width: M.W, height: M.H, file: D.abs(M.file) });
      }).then(function (res) {
        IO.status();
        if (res && res.path) KH.toast('Exported ' + D.pretty(res.path) + ' (' + KH.fmtBytes(res.size) + ')', 'ok', 5000);
      }).catch(function (e) { IO.status(); KH.toast('PDF export failed: ' + e.message, 'error'); });
    };
  };
  return D;
})();
