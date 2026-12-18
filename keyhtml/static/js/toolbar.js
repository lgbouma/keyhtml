/* keyhtml editor — toolbar wiring and insert actions. */
KH.toolbar = (function () {
  var TB = {};
  var M = KH.model, C = KH.canvas, h = KH.h;

  function on(sel, fn) { var el = KH.$(sel); if (el) { el.addEventListener('mousedown', function (e) { e.preventDefault(); }); el.addEventListener('click', fn); } }

  TB.init = function () {
    KH.$$('.tb-icon[data-icon]').forEach(function (i) { i.innerHTML = KH.icon(i.getAttribute('data-icon')); });
    on('#tb-file', function (e) { KH.ui.dropdown(e.currentTarget, TB.fileMenu()); });
    on('#tb-undo', function () { M.history.undo(); });
    on('#tb-redo', function () { M.history.redo(); });
    on('#tb-addslide', function (e) { KH.ui.layoutPicker(e.currentTarget); });
    on('#tb-text', TB.insertText);
    on('#tb-shape', function (e) { KH.ui.shapePicker(e.currentTarget); });
    on('#tb-media', function (e) { KH.ui.dropdown(e.currentTarget, TB.mediaMenu()); });
    on('#tb-math', function () { if (KH.text.editing) KH.text.exit(); KH.ui.editEquation(); });
    on('#tb-code', function () { if (KH.text.editing) KH.text.exit(); KH.ui.editCode(); });
    on('#tb-table', TB.insertTable);
    on('#tb-html', function () { if (KH.text.editing) KH.text.exit(); KH.ui.editHtml(); });
    on('#tb-play', function () { KH.io.play(); });
    on('#tb-rehearse', function () { KH.io.rehearse(); });
    on('#tb-save', function () { KH.io.save(); });
    var zoom = KH.$('#tb-zoom');
    zoom.addEventListener('change', function () { if (zoom.value === 'fit') C.fit(); else C.setZoom(parseFloat(zoom.value), false); zoom.blur(); });
    KH.on('zoom', function (z) {
      if (C.fitMode) { zoom.value = 'fit'; return; }
      var opt = Array.prototype.slice.call(zoom.options).filter(function (o) { return Math.abs(parseFloat(o.value) - z) < 1e-6; })[0];
      if (opt) zoom.value = opt.value;
      else {
        var custom = zoom.querySelector('option[data-custom]');
        if (!custom) { custom = h('option', { 'data-custom': '1' }); zoom.appendChild(custom); }
        custom.value = String(z); custom.textContent = Math.round(z * 100) + '%'; zoom.value = String(z);
      }
    });
    KH.on('change', updateUndo); KH.on('load', updateUndo);
    document.addEventListener('keydown', function (e) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'o' && !KH.ui.modalOpen()) { e.preventDefault(); KH.ui.openDialog(); }
      if ((e.metaKey || e.ctrlKey) && e.key === '/' && !KH.ui.modalOpen()) { e.preventDefault(); KH.ui.shortcuts(); }
    });
  };
  function updateUndo() {
    KH.$('#tb-undo').disabled = !M.history.canUndo();
    KH.$('#tb-redo').disabled = !M.history.canRedo();
  }
  /* The File and Media menus. The ids are for hosts that cannot do everything a browser on the server's
     machine can: the phone app (js/mobile.js) drops and replaces items by id. */
  TB.fileMenu = function () {
    return [
      { id: 'open', label: 'New / Open…', shortcut: '⌘O', action: function () { KH.ui.openDialog(); } },
      { id: 'save', label: 'Save', shortcut: '⌘S', action: function () { KH.io.save(); } },
      { id: 'saveAs', label: 'Save a Copy As…', action: function () { KH.io.saveAs(); } },
      { sep: true },
      { id: 'playStart', label: 'Play from Start', action: function () { KH.io.play(true); } },
      { id: 'play', label: 'Play from Current Slide', shortcut: '⌥⌘P', action: function () { KH.io.play(); } },
      { id: 'playTab', label: 'Play in a Browser Tab', action: function () { KH.io.playInTab(); } },
      { id: 'rehearseStart', label: 'Rehearse from Start', action: function () { KH.io.rehearse(true); } },
      { id: 'rehearse', label: 'Rehearse from Current Slide', action: function () { KH.io.rehearse(); } },
      { id: 'pdf', label: 'Print / Save as PDF…', action: function () { KH.io.print(); } },
      { id: 'standalone', label: 'Export Standalone HTML…', action: function () { KH.io.exportStandalone(); } },
      { sep: true },
      { id: 'importPath', label: 'Insert File from Path…', action: TB.importPath },
      { id: 'reveal', label: 'Reveal in Finder', action: function () { KH.io.reveal(); } },
      { sep: true },
      { id: 'settings', label: 'Settings…', action: function () { KH.ui.settings(); } },
      { id: 'shortcuts', label: 'Keyboard Shortcuts…', shortcut: '⌘/', action: function () { KH.ui.shortcuts(); } },
    ];
  };
  TB.mediaMenu = function () {
    return [
      { id: 'image', label: 'Image or PDF…', action: function () { KH.io.pickFiles('image/*,.pdf,.svg', true); } },
      { id: 'movie', label: 'Movie or Audio…', action: function () { KH.io.pickFiles('video/*,audio/*', true); } },
      { id: 'importPath', label: 'From File Path…', action: TB.importPath },
      { sep: true },
      { id: 'tip', label: 'Tip: drag files onto the slide or paste a screenshot', disabled: true },
    ];
  };
  TB.importPath = function () {
    KH.ui.prompt('Insert from path', 'Absolute path of an image, PDF or movie. The file is copied into the deck’s assets folder.', '').then(function (p) {
      if (p && p.trim()) KH.io.importPath(p.trim());
    });
  };
  TB.insertText = function () {
    if (KH.text.editing) KH.text.exit();
    var el = M.create.text({ html: '', x: M.W / 2 - 400, y: M.H / 2 - 40, w: 800, fontSize: 40 });
    C.insert(el, { edit: true });
  };
  TB.insertShape = function (type) {
    if (KH.text.editing) KH.text.exit();
    var el;
    if (type === 'line' || type === 'arrow' || type === 'darrow') {
      el = M.create.line({ arrow: type === 'arrow' ? 'end' : type === 'darrow' ? 'both' : 'none' });
      C.centerAt(el, 600, 40);
    } else if (type === 'curve' || type === 'carrow') {
      el = M.create.path({ arrow: type === 'carrow' ? 'end' : 'none' });
      C.centerAt(el, 500, 250);
    } else if (type === 'fade') { // a full-width bar along the top; turn it with the Fill angle
      el = M.create.shape({ type: 'rect', x: 0, y: 0, w: M.W, h: Math.round(M.H * 0.35), gradient: M.FADE });
    } else {
      var wide = /^(rect|rounded|rarrow|larrow|chevron)$/.test(type);
      el = M.create.shape({ type: type === 'rounded' ? 'rect' : type, radius: type === 'rounded' ? 28 : 0, w: wide ? 520 : 400, h: wide ? 300 : 400 });
      C.centerAt(el, wide ? 520 : 400, wide ? 300 : 400);
    }
    C.insert(el);
  };
  TB.insertTable = function () {
    if (KH.text.editing) KH.text.exit();
    var rows = 3, cols = 3, html = '<table>';
    for (var r = 0; r < rows; r++) {
      html += '<tr>';
      for (var c = 0; c < cols; c++) html += r === 0 ? '<th>Header</th>' : '<td>Cell</td>';
      html += '</tr>';
    }
    html += '</table>';
    var el = M.create.text({ html: html, x: 260, y: 320, w: 1400, fontSize: 36 });
    C.insert(el);
  };
  return TB;
})();
