/* keyhtml editor — the right-hand inspector (Format / Animate / Document). */
KH.inspector = (function () {
  var I = { tab: 'format' };
  var M = KH.model, C = KH.canvas, T = KH.text, h = KH.h;
  var body;
  var FONTS = [
    ['"Helvetica Neue",Helvetica,Arial,sans-serif', 'Helvetica Neue'], ['Helvetica,Arial,sans-serif', 'Helvetica'], ['Arial,sans-serif', 'Arial'],
    ['"Avenir Next",Avenir,sans-serif', 'Avenir Next'], ['"Gill Sans","Gill Sans MT",sans-serif', 'Gill Sans'], ['Futura,sans-serif', 'Futura'],
    ['Optima,sans-serif', 'Optima'], ['Verdana,sans-serif', 'Verdana'], ['Georgia,serif', 'Georgia'], ['"Times New Roman",Times,serif', 'Times New Roman'],
    ['Palatino,"Palatino Linotype",serif', 'Palatino'], ['Baskerville,serif', 'Baskerville'], ['"Hoefler Text",serif', 'Hoefler Text'],
    ['Menlo,Monaco,Consolas,monospace', 'Menlo'], ['"Courier New",Courier,monospace', 'Courier New'], ['system-ui,sans-serif', 'System'],
  ];
  var TRANS = [['none', 'None'], ['fade', 'Fade'], ['push', 'Push'], ['zoom', 'Zoom'], ['magic', 'Magic Move']];
  var THEMES = {
    light: { '--kh-bg': '#ffffff', '--kh-color': '#1d1d1f', '--kh-accent': '#0a84ff', '--kh-muted': '#6e6e73' },
    dark: { '--kh-bg': '#000000', '--kh-color': '#ffffff', '--kh-accent': '#fae232', '--kh-muted': '#a9a9a9' },
    slate: { '--kh-bg': '#1c2331', '--kh-color': '#f2f4f8', '--kh-accent': '#ffb703', '--kh-muted': '#9aa4b5' },
    warm: { '--kh-bg': '#fbf7f0', '--kh-color': '#2b2118', '--kh-accent': '#c1440e', '--kh-muted': '#8a7b6e' },
  };

  I.init = function () {
    body = KH.$('#inspector-body');
    KH.on('select', I.refresh); KH.on('change', I.refresh); KH.on('edit-start', I.refresh); KH.on('edit-end', I.refresh);
    KH.on('slide', I.refresh); KH.on('load', I.refresh);
    KH.on('geom', KH.debounce(I.syncGeom, 60));
    KH.on('selectionchange', KH.debounce(function () {
      // Don't rebuild the panel out from under a control the user just focused (e.g. the Size box).
      if (body.contains(document.activeElement) || I.pickerOpen) return;
      if (T.editing && I.tab === 'format') I.refresh();
    }, 150));
    KH.$$('.tb-tab').forEach(function (b) { b.addEventListener('click', function () { I.setTab(b.getAttribute('data-tab')); }); });
  };
  I.setTab = function (tab) {
    I.tab = tab;
    KH.$$('.tb-tab').forEach(function (b) { b.classList.toggle('active', b.getAttribute('data-tab') === tab); });
    I.refresh();
  };

  // ---------------------------------------------------------------- controls
  function sec(title) {
    var s = h('div', { class: 'insp-section' });
    if (title) s.appendChild(h('h4', {}, title));
    for (var i = 1; i < arguments.length; i++) if (arguments[i]) s.appendChild(arguments[i]);
    return s;
  }
  function row(label) {
    var r = h('div', { class: 'insp-row' }, h('label', {}, label));
    var c = h('div', { class: 'ctl' });
    for (var i = 1; i < arguments.length; i++) if (arguments[i]) c.appendChild(typeof arguments[i] === 'string' ? h('span', { class: 'unit' }, arguments[i]) : arguments[i]);
    r.appendChild(c);
    return r;
  }
  function stack(label, ctl) {
    return h('div', { class: 'insp-row', style: { flexDirection: 'column', alignItems: 'stretch' } }, h('label', { style: { width: 'auto', marginBottom: '3px' } }, label), ctl);
  }
  function fmt(v) { return (Math.round(v * 100) / 100).toString(); }
  function num(get, set, o) {
    o = o || {};
    var inp = h('input', { type: 'number', step: o.step || 1, class: o.wide ? 'wide' : '' });
    if (o.min != null) inp.min = o.min; if (o.max != null) inp.max = o.max;
    inp.value = fmt(get());
    if (o.geom) inp.setAttribute('data-geom', o.geom);
    inp.addEventListener('change', function () {
      var v = parseFloat(inp.value);
      if (isNaN(v)) { inp.value = fmt(get()); return; }
      if (o.min != null) v = Math.max(o.min, v); if (o.max != null) v = Math.min(o.max, v);
      set(v);
    });
    inp.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); inp.blur(); } });
    return inp;
  }
  function stepper(get, set, o) {
    o = o || {}; var step = o.step || 1;
    var inp = num(get, set, o);
    var minus = h('button', {}, '−'), plus = h('button', {}, '+');
    minus.addEventListener('mousedown', function (e) { e.preventDefault(); });
    plus.addEventListener('mousedown', function (e) { e.preventDefault(); });
    minus.addEventListener('click', function () { var v = get() - step; if (o.min != null) v = Math.max(o.min, v); set(v); });
    plus.addEventListener('click', function () { var v = get() + step; if (o.max != null) v = Math.min(o.max, v); set(v); });
    return h('div', { class: 'stepper' }, minus, inp, plus);
  }
  /* The swatch grid: the dark-deck palette first (white text on black, the greys used for credits and
     dimmed text, yellow for emphasis), then the accents used in figures and labels. */
  var PALETTE = [
    ['#ffffff', 'White'], ['#d6d6d6', 'Light grey'], ['#a9a9a9', 'Grey · credits, secondary text'], ['#5e5e5e', 'Dark grey · dimmed text'], ['#000000', 'Black'],
    ['#fae232', 'Yellow · emphasis'], ['#fabf1c', 'Amber'], ['#ff9f1c', 'Orange'], ['#ff644e', 'Coral'], ['#e63946', 'Red'],
    ['#87cefa', 'Sky blue'], ['#4cc9f0', 'Cyan'], ['#16e7cf', 'Teal'], ['#74fd50', 'Green'], ['#ffdab9', 'Peach'],
    ['#fb07e3', 'Magenta'], ['#7209b7', 'Violet'], ['#4361ee', 'Blue'], ['#333333', 'Dark grey · reference lines'], ['#1a1a1a', 'Near black'],
  ];
  function colorCtl(get, set, o) {
    o = o || {};
    var cur = get();
    var none = KH.isTransparent(cur);
    // The swatch opens a grid of preset colors; its "Custom…" cell opens the native picker, which is
    // the (invisible) color input underneath and keeps all its event handling below.
    var inp = h('input', { type: 'color', value: KH.toHex(cur) || '#000000', class: 'native', tabindex: '-1', title: 'Custom color' });
    var sw = h('button', { class: 'swatch', title: 'Color' });
    var showCur = function (v) { sw.style.background = v || ''; sw.classList.toggle('is-none', !v); };
    showCur(none ? null : KH.toHex(cur) || cur);
    var w = h('div', { class: 'color-ctl' + (none ? ' is-none' : '') }, sw, inp);
    // Text color on a selection (o.text, while editing): the selected range is remembered when the
    // picker opens and painted directly (T.styleRange) on every pick. That needs neither focus nor
    // the selection, so the native panel stays open, the text shows the color live, and the color
    // still lands on that text when the box is no longer being edited by the time the panel closes
    // (a click on the slide dismisses it, and macOS keeps the panel bound to this control even after
    // the inspector has been rebuilt). It never falls back to coloring the whole box.
    // A collapsed caret gets the typing color when the picker closes, as before.
    var saved = null, spans = null, dirty = false, pending = false, prop = o.prop || 'color';
    var textSel = function () { return o.text && T.editing && T.lastRange && !T.lastRange.collapsed ? T.lastRange : null; };
    var capture = function () {
      var r = textSel(); if (!r) return;
      if (saved && spans && T.sameRange(r, saved.range)) return; // still the text painted so far
      saved = { el: T.editing, range: r.cloneRange() }; spans = null;
    };
    var paint = function (v) {
      if (!saved.el.isConnected || (!spans && !saved.range.startContainer.isConnected)) { saved = null; return; }
      if (!spans) {
        spans = T.styleRange(saved.range, prop, v);
        if (!spans.length) { saved = null; return; }
        var r = document.createRange(); r.setStartBefore(spans[0]); r.setEndAfter(spans[spans.length - 1]);
        saved.range = r; if (T.editing === saved.el) T.setRange(r);
      } else spans.forEach(function (s) { s.style[prop] = v; });
      dirty = true;
      C.renderSelection(); KH.emit('geom');
    };
    var commit = function () {
      if (saved) { if (dirty) { dirty = false; M.history.push(); } return; }
      if (pending) { pending = false; if (T.editing) set(inp.value, false); return; }
      set(inp.value, false);
    };
    var open = function () { I.pickerOpen = true; capture(); };
    var shut = function () { I.pickerOpen = false; };
    inp.addEventListener('mousedown', open); inp.addEventListener('focus', open);
    inp.addEventListener('blur', function () { shut(); if (saved || pending) commit(); });
    inp.addEventListener('input', function () {
      w.classList.remove('is-none');
      capture();
      if (saved) paint(inp.value);
      else if (T.editing) pending = true;
      else set(inp.value, true);
    });
    inp.addEventListener('change', function () { shut(); w.classList.remove('is-none'); showCur(inp.value); if (saved || pending || !T.editing) commit(); });
    inp.addEventListener('input', function () { showCur(inp.value); });
    // A preset swatch applies at once: to the remembered text selection, the typing color, or the boxes.
    var choose = function (hex) {
      inp.value = hex; w.classList.remove('is-none'); showCur(hex);
      capture();
      if (saved) { paint(hex); commit(); }
      else set(hex, false);
    };
    var pop = null;
    sw.addEventListener('mousedown', function (e) { e.preventDefault(); });
    sw.addEventListener('click', function () {
      if (pop && pop.isConnected) { KH.ui.closePopovers(); return; }
      var grid = h('div', { class: 'swatch-grid' });
      var curHex = KH.toHex(w.classList.contains('is-none') ? '' : inp.value) || '';
      PALETTE.forEach(function (c) {
        var b = h('button', { class: 'sw' + (c[0] === curHex ? ' active' : ''), title: c[1] + '  ' + c[0], style: { background: c[0] } });
        b.addEventListener('mousedown', function (e) { e.preventDefault(); });
        b.addEventListener('click', function () { KH.ui.closePopovers(); choose(c[0]); });
        grid.appendChild(b);
      });
      var custom = h('button', { class: 'ibtn custom' }, 'Custom…');
      custom.addEventListener('mousedown', function (e) { e.preventDefault(); });
      custom.addEventListener('click', function () {
        KH.ui.closePopovers();
        open();
        try { inp.showPicker(); } catch (e) { inp.click(); }
      });
      pop = KH.ui.popover(sw, h('div', { class: 'swatch-pop' }, grid, custom), { onClose: function () { I.pickerOpen = false; pop = null; } });
      I.pickerOpen = true;
    });
    if (o.none) {
      var nb = h('button', { class: 'none', title: 'None / transparent' }, '∅');
      nb.addEventListener('click', function () { w.classList.add('is-none'); set(null, false); });
      w.appendChild(nb);
    }
    return w;
  }
  function sel(options, get, set) {
    var s = h('select');
    options.forEach(function (o) { s.appendChild(h('option', { value: o[0] }, o[1])); });
    var v = get();
    if (!options.some(function (o) { return o[0] === v; })) { s.appendChild(h('option', { value: v }, 'Other: ' + String(v).slice(0, 24))); }
    s.value = v;
    s.addEventListener('change', function () { set(s.value); });
    return s;
  }
  function check(label, get, set) {
    var c = h('input', { type: 'checkbox' }); c.checked = !!get();
    c.addEventListener('change', function () { set(c.checked); });
    return h('label', { class: 'chk' }, c, label);
  }
  function seg(options, get, set, small) {
    var s = h('div', { class: 'seg' + (small ? ' small' : '') });
    var cur = get();
    options.forEach(function (o) {
      var b = h('button', { title: o.title || '' });
      b.innerHTML = o.icon ? KH.icon(o.icon) : o.label;
      if (cur === o.v || (Array.isArray(cur) && cur.indexOf(o.v) >= 0)) b.classList.add('active');
      b.addEventListener('mousedown', function (e) { e.preventDefault(); });
      b.addEventListener('click', function () { set(o.v, b); });
      s.appendChild(b);
    });
    return s;
  }
  function btn(label, fn, cls) {
    var b = h('button', { class: 'ibtn ' + (cls || '') }, label);
    b.addEventListener('mousedown', function (e) { e.preventDefault(); });
    b.addEventListener('click', fn);
    return b;
  }
  function iconBtn(icon, title, fn) {
    var b = h('button', { class: 'ibtn', title: title, style: { padding: '0 6px' } });
    b.innerHTML = '<svg viewBox="0 0 24 24" style="width:15px;height:15px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round">' + KH.icon(icon).replace(/^<svg[^>]*>|<\/svg>$/g, '') + '</svg>';
    b.addEventListener('mousedown', function (e) { e.preventDefault(); });
    b.addEventListener('click', fn);
    return b;
  }
  function ta(get, set, cls, placeholder) {
    var t = h('textarea', { class: cls || '', spellcheck: 'false', placeholder: placeholder || '' });
    t.value = get() || '';
    t.addEventListener('change', function () { set(t.value); });
    t.addEventListener('keydown', function (e) { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); set(t.value); t.blur(); } });
    return t;
  }
  function hint(text) { return h('div', { class: 'insp-hint' }, text); }
  function applySel(fn, live) { C.apply(fn, { nocommit: !!live }); }
  function basename(p) { return (p || '').replace(/^.*\//, '').replace(/\?.*$/, ''); }

  // ---------------------------------------------------------------- refresh
  I.refresh = function () {
    if (!body || !M.deck) return;
    body.innerHTML = '';
    if (I.tab === 'document') renderDocument();
    else if (I.tab === 'animate') renderAnimate();
    else renderFormat();
    renderLayers();
  };

  // ---------------------------------------------------------------- layers
  /* The slide's objects, front on top: click to select (shift adds), drag a row to restack. */
  var layerDrag = null;
  function layerName(e) {
    var m = e.querySelector('img,video,audio'), t = e.textContent.replace(/\s+/g, ' ').trim();
    if (t) return t.slice(0, 40);
    if (m) return basename(m.getAttribute('src'));
    if (M.type(e) === 'group') return M.elements(e).length + ' objects';
    if (e.getAttribute('data-tex')) return e.getAttribute('data-tex').slice(0, 40);
    if (M.type(e) === 'path') return (e.getAttribute('data-arrow') || 'none') !== 'none' ? 'arrow' : 'freeform';
    if (M.type(e) === 'shape') return (e.getAttribute('data-fill') || /gradient/.test(e.style.background) ? 'gradient ' : '') + KH.shapes.shapeType(e);
    return '';
  }
  function topLevel(e) { var p; while ((p = M.parentGroup(e))) e = p; return e; }
  function renderLayers() {
    var box = KH.$('#layers'); if (!box) return;
    var keep = box.scrollTop;
    box.innerHTML = '';
    var slide = M.slide();
    if (I.tab !== 'format' || !slide) return;
    var els = M.elements(slide), sel = C.sel.map(topLevel);
    if (!els.length) return;
    box.appendChild(h('h4', {}, 'Layers', h('span', {}, 'front on top · drag to restack')));
    els.slice().reverse().forEach(function (e) {
      var b = e.getAttribute('data-build'), tag = (b ? 'build ' + b : '') + (M.isLocked(e) ? ' locked' : '');
      var r = h('div', { class: 'layer-row' + (sel.indexOf(e) >= 0 ? ' active' : ''), draggable: 'true' },
        h('span', { class: 'layer-kind' }, M.type(e)), h('span', { class: 'layer-name' }, layerName(e)), tag ? h('span', { class: 'layer-tag' }, tag.trim()) : null);
      r.addEventListener('click', function (ev) {
        if (T.editing) T.exit();
        if (ev.shiftKey || ev.metaKey) { var cur = C.sel.map(topLevel), k = cur.indexOf(e); if (k >= 0) cur.splice(k, 1); else cur.push(e); C.select(cur); }
        else C.select([e]);
      });
      r.addEventListener('dragstart', function (ev) {
        layerDrag = sel.indexOf(e) >= 0 ? els.filter(function (x) { return sel.indexOf(x) >= 0; }) : [e];
        try { ev.dataTransfer.setData('text/plain', 'layer'); ev.dataTransfer.effectAllowed = 'move'; } catch (err) {}
      });
      var side = function (ev) { var q = r.getBoundingClientRect(); return ev.clientY < q.top + q.height / 2 ? 'above' : 'below'; };
      r.addEventListener('dragover', function (ev) {
        if (!layerDrag) return;
        ev.preventDefault();
        r.classList.toggle('drop-above', side(ev) === 'above'); r.classList.toggle('drop-below', side(ev) === 'below');
      });
      r.addEventListener('dragleave', function () { r.classList.remove('drop-above', 'drop-below'); });
      r.addEventListener('drop', function (ev) {
        ev.preventDefault();
        var moving = layerDrag, where = side(ev); layerDrag = null;
        if (!moving || moving.indexOf(e) >= 0) { I.refresh(); return; }
        // above in the list = in front = later in the slide
        var ref = where === 'above' ? e.nextSibling : e;
        while (ref && moving.indexOf(ref) >= 0) ref = ref.nextSibling;
        moving.forEach(function (x) { slide.insertBefore(x, ref); });
        C.select(moving); M.history.push();
      });
      r.addEventListener('dragend', function () { layerDrag = null; });
      box.appendChild(r);
    });
    box.scrollTop = keep;
  }

  // ---------------------------------------------------------------- image masks
  /* Mask an image with a shape lying over it (Keynote's "Mask with Selection"): the shape's outline
     becomes the image's clip-path, in percent of the image box so it follows a resize, and the shape
     is removed. */
  function maskPair(els) {
    if (els.length !== 2) return null;
    var img = els.filter(function (e) { return M.type(e) === 'image'; })[0], shp = els.filter(function (e) { return M.type(e) === 'shape'; })[0];
    return img && shp && img.parentNode === shp.parentNode ? { img: img, shape: shp } : null;
  }
  function maskWith(img, shp) {
    var gi = M.geom(img), gs = M.geom(shp);
    if (Math.abs(gi.r) > 0.01 || Math.abs(gs.r) > 0.01) { KH.toast('Masking works on unrotated objects: set both rotations to 0 first (the image can be rotated again afterwards).', 'error'); return; }
    var px = function (x) { return KH.round((gs.x + x * gs.w - gi.x) / gi.w * 100, 2) + '%'; }, py = function (y) { return KH.round((gs.y + y * gs.h - gi.y) / gi.h * 100, 2) + '%'; };
    var kind = KH.shapes.shapeType(shp), clip;
    if (kind === 'ellipse') clip = 'ellipse(' + KH.round(gs.w / 2 / gi.w * 100, 2) + '% ' + KH.round(gs.h / 2 / gi.h * 100, 2) + '% at ' + px(0.5) + ' ' + py(0.5) + ')';
    else {
      var cp = getComputedStyle(shp).clipPath, m = /^polygon\((.*)\)$/.exec(cp || '');
      var pts = m ? m[1].split(',').map(function (s) { var q = s.trim().split(/\s+/); return [parseFloat(q[0]) / 100, parseFloat(q[1]) / 100]; })
                  : [[0, 0], [1, 0], [1, 1], [0, 1]];
      var rad = KH.px(shp.style.borderRadius);
      if (!m && rad > 0) clip = 'inset(' + py(0) + ' ' + KH.round((gi.x + gi.w - gs.x - gs.w) / gi.w * 100, 2) + '% ' + KH.round((gi.y + gi.h - gs.y - gs.h) / gi.h * 100, 2) + '% ' + px(0) + ' round ' + KH.round(rad, 1) + 'px)';
      else clip = 'polygon(' + pts.map(function (q) { return px(q[0]) + ' ' + py(q[1]); }).join(', ') + ')';
    }
    img.style.clipPath = clip;
    M.remove([shp]);
    C.select([img]); M.history.push();
  }
  /* Remove an image's background (Keynote's Instant Alpha, automatic): starting from the image's edges,
     everything within `tol` percent of the edge color becomes transparent. The result is saved as a new
     PNG next to the deck's other assets. */
  function removeBackground(el, tol) {
    var img = el.querySelector('img'); if (!img) return;
    var src = new Image();
    src.onload = function () {
      var k = Math.min(1, 3000 / Math.max(src.naturalWidth, src.naturalHeight, 1));
      var w = Math.max(1, Math.round((src.naturalWidth || 800) * k)), hh = Math.max(1, Math.round((src.naturalHeight || 600) * k));
      var c = document.createElement('canvas'); c.width = w; c.height = hh;
      var ctx = c.getContext('2d'); ctx.drawImage(src, 0, 0, w, hh);
      var id; try { id = ctx.getImageData(0, 0, w, hh); } catch (e) { KH.toast('Cannot read this image', 'error'); return; }
      var d = id.data, n = w * hh, seen = new Uint8Array(n), stack = new Int32Array(n), top = 0, i, count = {}, best = null, bestN = 0;
      var edge = [];
      for (i = 0; i < w; i++) { edge.push(i); edge.push((hh - 1) * w + i); }
      for (i = 0; i < hh; i++) { edge.push(i * w); edge.push(i * w + w - 1); }
      edge.forEach(function (p) { var key = (d[p * 4] >> 3) + ',' + (d[p * 4 + 1] >> 3) + ',' + (d[p * 4 + 2] >> 3); count[key] = (count[key] || 0) + 1; if (count[key] > bestN) { bestN = count[key]; best = key; } });
      var ref = best.split(',').map(function (v) { return parseInt(v, 10) * 8 + 4; }), lim = Math.pow(tol / 100 * 441.7, 2);
      var near = function (p) { var a = d[p * 4] - ref[0], b = d[p * 4 + 1] - ref[1], cc = d[p * 4 + 2] - ref[2]; return d[p * 4 + 3] === 0 || a * a + b * b + cc * cc <= lim; };
      edge.forEach(function (p) { if (!seen[p] && near(p)) { seen[p] = 1; stack[top++] = p; } });
      var cleared = 0;
      while (top) {
        var p = stack[--top], x = p % w; d[p * 4 + 3] = 0; cleared++;
        if (x > 0 && !seen[p - 1] && near(p - 1)) { seen[p - 1] = 1; stack[top++] = p - 1; }
        if (x < w - 1 && !seen[p + 1] && near(p + 1)) { seen[p + 1] = 1; stack[top++] = p + 1; }
        if (p >= w && !seen[p - w] && near(p - w)) { seen[p - w] = 1; stack[top++] = p - w; }
        if (p < n - w && !seen[p + w] && near(p + w)) { seen[p + w] = 1; stack[top++] = p + w; }
      }
      if (!cleared) { KH.toast('Nothing to remove at this tolerance', 'error'); return; }
      ctx.putImageData(id, 0, 0);
      c.toBlob(function (blob) {
        var name = basename(img.getAttribute('src')).replace(/\.[a-z0-9]+$/i, '').replace(/-nobg$/, '') + '-nobg.png';
        KH.io.upload(new File([blob], name, { type: 'image/png' })).then(function (res) {
          img.setAttribute('src', res.url);
          ['data-pdf', 'data-page', 'data-pages'].forEach(function (a) { img.removeAttribute(a); });
          M.history.push();
          KH.toast('Background removed (' + Math.round(cleared / n * 100) + '% of the image). Undo brings the original back.');
        }).catch(function (e) { KH.toast(e.message, 'error'); });
      }, 'image/png');
    };
    src.onerror = function () { KH.toast('Cannot load this image', 'error'); };
    src.src = img.src;
  }
  I.syncGeom = function () {
    var el = C.single(); if (!el) return;
    var g = M.geom(el);
    KH.$$('[data-geom]', body).forEach(function (inp) {
      if (document.activeElement === inp) return;
      var k = inp.getAttribute('data-geom');
      inp.value = fmt(g[k]);
    });
  };

  function renderFormat() {
    var els = C.sel;
    if (!els.length) { body.appendChild(slideSection()); return; }
    var types = els.map(M.type), el = els[0], type = types[0];
    var same = types.every(function (t) { return t === type; });
    var pair = maskPair(els);
    if (pair) {
      var ms = sec('Mask');
      ms.appendChild(row('', btn('Mask image with shape', function () { maskWith(pair.img, pair.shape); })));
      ms.appendChild(hint('The image is cut to the outline of the shape lying over it, and the shape is removed. Format ▸ Image ▸ Remove mask undoes it.'));
      body.appendChild(ms);
    }
    if (same) {
      if (type === 'text') { body.appendChild(textSection(el)); body.appendChild(boxSection(el, false)); }
      else if (type === 'shape') { body.appendChild(boxSection(el, true)); body.appendChild(textSection(el)); }
      else if (type === 'line') body.appendChild(lineSection(el));
      else if (type === 'path') body.appendChild(pathSection(el));
      else if (type === 'image') body.appendChild(imageSection(el));
      else if (type === 'video') body.appendChild(videoSection(el));
      else if (type === 'math') body.appendChild(mathSection(el));
      else if (type === 'code') body.appendChild(codeSection(el));
      else if (type === 'html') {
        // While editing an HTML block in place, offer selection-level text formatting too.
        if (T.editing === el && els.length === 1) body.appendChild(textSection(el));
        body.appendChild(htmlSection(el));
      }
      else if (type === 'group') body.appendChild(groupSection(el));
    }
    body.appendChild(arrangeSection(els));
  }
  function groupSection(el) {
    var s = sec('Group');
    var n = M.elements(el).length;
    s.appendChild(row('', h('span', { class: 'insp-hint', style: { margin: 0, flex: '1' } }, n + ' objects'), btn('Ungroup', C.ungroup)));
    s.appendChild(hint('Resizing a group scales everything inside it (text sizes too when the aspect is kept). Double-click an object inside the group to select and edit it; Esc steps back out.'));
    return s;
  }

  // ---------------------------------------------------------------- sections
  function slideSection() {
    var slide = M.slide();
    var s = sec('Slide');
    s.appendChild(row('Background',
      colorCtl(function () { return slide.style.backgroundColor || slide.style.background; }, function (v, live) { slide.style.background = v || ''; if (!live) M.history.push(); }, { none: true }),
      btn('Theme default', function () { slide.style.background = ''; slide.style.backgroundImage = ''; M.history.push(); })));
    s.appendChild(row('Image', btn('Choose…', function () {
      KH.io.pickFiles('image/*,.pdf', false, function (files) {
        if (!files.length) return;
        KH.io.upload(files[0]).then(function (res) {
          slide.style.backgroundImage = 'url("' + res.url + '")'; slide.style.backgroundSize = 'cover'; slide.style.backgroundPosition = 'center';
          M.history.push();
        }).catch(function (e) { KH.toast(e.message, 'error'); });
      });
    }), btn('Clear', function () { slide.style.backgroundImage = ''; slide.style.backgroundSize = ''; slide.style.backgroundPosition = ''; M.history.push(); })));
    slideTransRows(s, slide, 'Transition');
    s.appendChild(row('', check('Skip this slide when presenting', function () { return slide.hasAttribute('data-skip'); }, function () { KH.nav.toggleSkip([M.cur]); })));
    s.appendChild(hint('Nothing selected. Click an object to format it; double-click text to edit. Drop images, PDFs or movies anywhere on the slide, or paste a screenshot.'));
    return s;
  }

  /* The transition into a slide, and for Magic Move how long it takes. */
  function slideTransRows(s, slide, label) {
    s.appendChild(row(label, sel([['', 'Deck default']].concat(TRANS),
      function () { return slide.getAttribute('data-transition') || ''; }, function (v) { if (v) slide.setAttribute('data-transition', v); else slide.removeAttribute('data-transition'); M.history.push(); })));
    if ((slide.getAttribute('data-transition') || M.setting('transition')) === 'magic') {
      s.appendChild(row('Duration', num(function () { return parseFloat(slide.getAttribute('data-transition-duration') || M.setting('transition-duration')) || 1.5; },
        function (v) { slide.setAttribute('data-transition-duration', String(v)); M.history.push(); }, { min: 0.1, max: 10, step: 0.25 }), 's'));
    }
  }

  function arrangeSection(els) {
    var el = els[0], single = els.length === 1, type = M.type(el);
    var s = sec('Arrange');
    if (single) {
      var g = M.geom(el), aspect = M.isAspectLocked(el);
      s.appendChild(row('Position',
        num(function () { return M.geom(el).x; }, function (v) { applySel(function (e) { M.setGeom(e, { x: v }); }); }, { geom: 'x' }), 'X',
        num(function () { return M.geom(el).y; }, function (v) { applySel(function (e) { M.setGeom(e, { y: v }); }); }, { geom: 'y' }), 'Y'));
      s.appendChild(row('Size',
        num(function () { return M.geom(el).w; }, function (v) {
          applySel(function (e) { var gg = M.geom(e); M.resizeTo(e, v, M.isAspectLocked(e) ? v * gg.h / gg.w : gg.h); afterResize(e); });
        }, { geom: 'w', min: 1 }), 'W',
        num(function () { return M.geom(el).h; }, function (v) {
          applySel(function (e) { var gg = M.geom(e); M.resizeTo(e, M.isAspectLocked(e) ? v * gg.w / gg.h : gg.w, v); afterResize(e); });
        }, { geom: 'h', min: 1 }), 'H'));
      s.appendChild(row('Rotate',
        num(function () { return M.geom(el).r; }, function (v) { applySel(function (e) { M.setGeom(e, { r: v }); }); }, { geom: 'r', step: 1, min: -180, max: 180 }), '°',
        type !== 'line' ? check('Keep ratio', function () { return aspect; }, function (v) { applySel(function (e) { e.setAttribute('data-lock-aspect', v ? '1' : '0'); }); }) : null));
        if (type === 'text' && !M.isAutoHeight(el)) s.appendChild(row('', btn('Auto height', function () { applySel(function (e) { M.setGeom(e, { h: 'auto' }); }); })));
    }
    var grid = h('div', { class: 'align-grid' });
    [['arrLeft', 'Align left', 'left'], ['arrCenterH', 'Center horizontally', 'centerh'], ['arrRight', 'Align right', 'right'],
     ['arrTop', 'Align top', 'top'], ['arrCenterV', 'Center vertically', 'centerv'], ['arrBottom', 'Align bottom', 'bottom']].forEach(function (a) {
      var b = h('button', { title: a[1] + (els.length > 1 ? ' (relative to selection)' : ' (on slide)') }); b.innerHTML = KH.icon(a[0]);
      b.addEventListener('click', function () { C.align(a[2]); });
      grid.appendChild(b);
    });
    s.appendChild(row('Align', grid));
    if (els.length >= 3) s.appendChild(row('Distribute', btn('Horizontally', function () { C.distribute('h'); }), btn('Vertically', function () { C.distribute('v'); })));
    if (C.canGroup() || C.hasGroup()) s.appendChild(row('Group', C.canGroup() ? btn('Group  ⌘G', C.group) : null, C.hasGroup() ? btn('Ungroup  ⇧⌘G', C.ungroup) : null));
    s.appendChild(row('Order',
      iconBtn('front', 'Bring to front', function () { C.reorder('front'); }), btn('▲', function () { C.reorder('forward'); }, ''),
      btn('▼', function () { C.reorder('backward'); }), iconBtn('back', 'Send to back', function () { C.reorder('back'); })));
    s.appendChild(row('Opacity', num(function () { return Math.round((el.style.opacity === '' ? 1 : parseFloat(el.style.opacity)) * 100); },
      function (v) { applySel(function (e) { e.style.opacity = v >= 100 ? '' : String(v / 100); }); }, { min: 0, max: 100 }), '%',
      check('Lock', function () { return M.isLocked(el); }, function () { C.toggleLock(); })));
    s.appendChild(row('', btn('Delete', C.deleteSelection, 'danger'), btn('Duplicate', C.duplicateSelection)));
    return s;
  }
  function afterResize(e) {
    var t = M.type(e);
    if (t === 'line') KH.shapes.renderLine(e);
    if (t === 'path') KH.shapes.renderPath(e);
    if (t === 'math') KH.math.syncSizeFromBox(e);
    if (t === 'code') KH.code.syncSizeFromBox(e);
  }

  function matchFont(ff) {
    var first = (ff || '').split(',')[0].replace(/["']/g, '').trim().toLowerCase();
    var m = FONTS.filter(function (f) { return f[0].split(',')[0].replace(/["']/g, '').trim().toLowerCase() === first; })[0];
    return m ? m[0] : (ff || '');
  }
  function textSection(el) {
    var st = T.state(el);
    var s = sec('Text');
    var inHtml = M.type(el) === 'html'; // box-level rows would restyle the whole imported slide
    var fontOpts = FONTS.slice();
    if (!el.style.fontFamily && !T.editing) fontOpts.unshift(['', 'Theme font']);
    s.appendChild(row('Font', sel(fontOpts, function () { return el.style.fontFamily ? matchFont(el.style.fontFamily) : (T.editing ? matchFont(st.fontFamily) : ''); },
      function (v) { if (!v) applySel(function (e) { e.style.fontFamily = ''; }); else T.exec('fontName', v); })));
    s.appendChild(row('Size', stepper(function () { return st.fontSize; }, function (v) { T.setFontSize(v); }, { min: 4, max: 500, step: 2 }), 'px',
      colorCtl(function () { return st.color; }, function (v, live) { T.exec('foreColor', v || '', live); }, { text: true }),
      (function () { var b = btn('Default', T.resetColor); b.title = 'Reset to the deck text color (⌥⌘0)'; return b; })()));
    if (T.editing === el) s.appendChild(row('Highlight', colorCtl(function () { return st.hilite || null; }, function (v, live) { T.exec('hiliteColor', v || 'transparent', live); }, { text: true, prop: 'backgroundColor', none: true }),
      h('span', { class: 'unit' }, 'behind the selected text')));
    s.appendChild(row('Style',
      seg([{ v: 'bold', icon: 'bold', title: 'Bold ⌘B' }, { v: 'italic', icon: 'italic', title: 'Italic ⌘I' }, { v: 'underline', icon: 'underline', title: 'Underline ⌘U' }, { v: 'strikeThrough', icon: 'strike', title: 'Strikethrough' }],
        function () { return [st.bold && 'bold', st.italic && 'italic', st.underline && 'underline', st.strike && 'strikeThrough']; }, function (v) { T.exec(v); }),
      seg([{ v: 'superscript', icon: 'sup', title: 'Superscript' }, { v: 'subscript', icon: 'sub', title: 'Subscript' }],
        function () { return [st.sup && 'superscript', st.sub && 'subscript']; }, function (v) { if (T.editing) T.exec(v); }),
      inHtml ? null : seg([{ v: 'link', icon: 'link', title: 'Link ⌘K' }], function () { return st.link && 'link'; }, function () { T.link(); })));
    s.appendChild(row('Align',
      seg([{ v: 'justifyLeft', icon: 'alignLeft', title: 'Left' }, { v: 'justifyCenter', icon: 'alignCenter', title: 'Center' }, { v: 'justifyRight', icon: 'alignRight', title: 'Right' }, { v: 'justifyFull', icon: 'alignJustify', title: 'Justify' }],
        function () { return 'justify' + st.align.charAt(0).toUpperCase() + st.align.slice(1).replace('justify', 'Full'); }, function (v) { T.exec(v); }),
      inHtml ? null : seg([{ v: 'top', icon: 'valignTop', title: 'Top' }, { v: 'middle', icon: 'valignMiddle', title: 'Middle' }, { v: 'bottom', icon: 'valignBottom', title: 'Bottom' }],
        function () { return T.valign(el); }, function (v) { applySel(function (e) { T.valign(e, v); }); })));
    s.appendChild(row('Lists',
      seg([{ v: 'insertUnorderedList', icon: 'ul', title: 'Bulleted list' }, { v: 'insertOrderedList', icon: 'ol', title: 'Numbered list' }],
        function () { return [st.ul && 'insertUnorderedList', st.ol && 'insertOrderedList']; }, function (v) { T.exec(v); }),
      btn('⇤', function () { if (T.editing) T.exec('outdent'); }, ''), btn('⇥', function () { if (T.editing) T.exec('indent'); }, '')));
    if (!inHtml) s.appendChild(row('Spacing',
      num(function () { return parseFloat(el.style.lineHeight) || 1.3; }, function (v) { applySel(function (e) { e.style.lineHeight = String(v); }); }, { step: 0.05, min: 0.5, max: 4 }), 'line',
      num(function () { var b = T.body(el); return b ? KH.px(b.style.padding || getComputedStyle(b).paddingLeft) : 8; }, function (v) { applySel(function (e) { var b = T.body(e); if (b) b.style.padding = v + 'px'; }); }, { min: 0, max: 400 }), 'inset'));
    if (T.table(el)) s.appendChild(row('Table',
      btn('+row', function () { T.tableAddRow(el); M.history.push(); }), btn('−row', function () { T.tableDelRow(el); M.history.push(); }),
      btn('+col', function () { T.tableAddCol(el); M.history.push(); }), btn('−col', function () { T.tableDelCol(el); M.history.push(); })));
    s.appendChild(hint(T.editing === el ? 'Editing: formatting applies to the selection. $…$ renders as LaTeX when you finish (Esc or ⌘⏎).' : 'Formatting applies to the whole box. Double-click (or press ⏎) to edit the text.'));
    return s;
  }
  function boxSection(el, isShape) {
    var s = sec(isShape ? 'Shape' : 'Box');
    if (isShape) {
      var types = KH.shapes.types.filter(function (t) { return !/^(line|arrow|darrow)$/.test(t.id); }).map(function (t) { return [t.id === 'rounded' ? 'rect' : t.id, t.name]; });
      types = types.filter(function (t, i, a) { return a.findIndex(function (x) { return x[0] === t[0]; }) === i; });
      s.appendChild(row('Shape', sel(types, function () { return KH.shapes.shapeType(el); }, function (v) { applySel(function (e) { KH.shapes.setShapeType(e, v); }); })));
    }
    var fs = M.fillState(el);
    var fill = function (mut, live) { applySel(function (e) { var st = M.fillState(e); mut(st); M.setFill(e, st); }, live); };
    var pct = function (key) { var n = num(function () { return fs[key]; }, function (v) { fill(function (st) { st[key] = v; }); }, { min: 0, max: 100 }); n.title = 'Opacity'; return n; };
    s.appendChild(row('Fill', sel([['solid', 'Solid color'], ['linear', 'Gradient'], ['radial', 'Radial gradient']], function () { return fs.type; }, function (v) {
      fill(function (st) {
        if (st.type === 'solid') { st.c1 = st.c1 || '#000000'; st.c2 = st.c1; st.a2 = 0; st.angle = 180; } // a new gradient starts as a fade to clear
        st.type = v;
      });
    })));
    if (fs.type === 'solid') {
      s.appendChild(row('Color', colorCtl(function () { return fs.c1; }, function (v, live) { fill(function (st) { st.c1 = v; }, live); }, { none: true }), pct('a1'), '%'));
    } else {
      s.appendChild(row('From', colorCtl(function () { return fs.c1; }, function (v, live) { fill(function (st) { st.c1 = v || '#000000'; }, live); }), pct('a1'), '%'));
      s.appendChild(row('To', colorCtl(function () { return fs.c2; }, function (v, live) { fill(function (st) { st.c2 = v || '#000000'; }, live); }), pct('a2'), '%',
        btn('Swap', function () { fill(function (st) { var c = st.c1, a = st.a1; st.c1 = st.c2; st.a1 = st.a2; st.c2 = c; st.a2 = a; }); })));
      if (fs.type === 'linear') s.appendChild(row('Direction',
        seg([{ v: 180, label: '↓', title: 'Top to bottom' }, { v: 0, label: '↑', title: 'Bottom to top' }, { v: 90, label: '→', title: 'Left to right' }, { v: 270, label: '←', title: 'Right to left' }],
          function () { return fs.angle; }, function (v) { fill(function (st) { st.angle = v; }); }, true),
        num(function () { return fs.angle; }, function (v) { fill(function (st) { st.angle = ((v % 360) + 360) % 360; }); }, { step: 15 }), '°'));
      s.appendChild(hint(fs.type === 'linear'
        ? 'The percentages are opacities. Black at 84% running to 0% is the fade to lay over an image: put the image behind it (Order) and the text in front.'
        : 'From is the center, To the edge; the percentages are opacities.'));
    }
    s.appendChild(row('Border',
      num(function () { return KH.px(el.style.borderWidth); }, function (v) {
        applySel(function (e) { var col = e.style.borderColor || '#1d1d1f'; e.style.border = v > 0 ? v + 'px solid ' + col : ''; });
      }, { min: 0, max: 100 }), 'px',
      colorCtl(function () { return el.style.borderColor || '#1d1d1f'; }, function (v, live) {
        applySel(function (e) { var w = KH.px(e.style.borderWidth) || 4; e.style.border = w + 'px solid ' + (v || '#1d1d1f'); }, live);
      })));
    s.appendChild(row('Corners', num(function () { return KH.px(el.style.borderRadius); }, function (v) { applySel(function (e) { e.style.borderRadius = v > 0 ? v + 'px' : ''; }); }, { min: 0, max: 500 }), 'px'));
    shadowRows(s, el);
    return s;
  }
  function lineSection(el) {
    var s = sec('Line');
    function upd(fn, live) { applySel(function (e) { fn(e); KH.shapes.renderLine(e); }, live); }
    s.appendChild(row('Stroke', colorCtl(function () { return el.getAttribute('data-stroke'); }, function (v, live) { upd(function (e) { e.setAttribute('data-stroke', v || '#000'); }, live); }),
      num(function () { return parseFloat(el.getAttribute('data-stroke-width')) || 6; }, function (v) { upd(function (e) { e.setAttribute('data-stroke-width', String(v)); }); }, { min: 1, max: 100 }), 'px'));
    endRows(s, el, upd);
    s.appendChild(hint('Drag the end handles to change the length; use the rotation handle or the Rotate field for the angle.'));
    return s;
  }
  /* which ends carry a mark, the mark's style, and the dash: shared by lines and freeform shapes */
  function endRows(s, el, upd) {
    s.appendChild(row('Arrows', sel([['none', 'None'], ['end', 'End'], ['start', 'Start'], ['both', 'Both']], function () { return el.getAttribute('data-arrow') || 'none'; }, function (v) { upd(function (e) { e.setAttribute('data-arrow', v); }); })));
    s.appendChild(row('Ends', sel(KH.shapes.CAPS, function () { return el.getAttribute('data-cap') || ''; }, function (v) {
      upd(function (e) { if (v) e.setAttribute('data-cap', v); else e.removeAttribute('data-cap'); e.removeAttribute('data-cap-start'); e.removeAttribute('data-cap-end'); });
    })));
    s.appendChild(row('Dash', sel([['', 'Solid'], ['dashed', 'Dashed'], ['dotted', 'Dotted']], function () { return el.getAttribute('data-dash') || ''; }, function (v) { upd(function (e) { if (v) e.setAttribute('data-dash', v); else e.removeAttribute('data-dash'); }); })));
  }
  function pathSection(el) {
    var s = sec('Freeform');
    function upd(fn, live) { applySel(function (e) { if (M.type(e) !== 'path') return; fn(e); KH.shapes.renderPath(e); }, live); }
    var attr = function (name) { return function () { var v = el.getAttribute(name); return v && v !== 'none' ? v : null; }; };
    var put = function (name) { return function (v, live) { upd(function (e) { if (v) e.setAttribute(name, v); else e.removeAttribute(name); }, live); }; };
    s.appendChild(row('Fill', colorCtl(attr('data-path-fill'), put('data-path-fill'), { none: true })));
    s.appendChild(row('Stroke', colorCtl(attr('data-stroke'), put('data-stroke'), { none: true }),
      num(function () { return parseFloat(el.getAttribute('data-stroke-width')) || 0; }, function (v) { upd(function (e) { e.setAttribute('data-stroke-width', String(v)); }); }, { min: 0, max: 100 }), 'px'));
    endRows(s, el, upd);
    s.appendChild(hint('A freeform outline. Resizing stretches the outline; the stroke and the arrowheads keep their size.'));
    return s;
  }
  /* Shadow: on/off, color, blur and offset below the object (a white shadow with no offset is a glow). */
  function shadowOf(e) {
    var s = e.style.boxShadow || ''; if (!s || s === 'none') return null;
    var c = (s.match(/rgba?\([^)]*\)|#[0-9a-f]{3,8}/i) || ['#000000'])[0], n = (s.replace(/rgba?\([^)]*\)|#[0-9a-f]{3,8}/i, '').match(/-?[\d.]+(?=px)|\b0\b/g) || []).map(parseFloat);
    return { color: c, x: n[0] || 0, y: n[1] || 0, blur: n[2] || 0 };
  }
  function shadowRows(s, el) {
    var put = function (fn, live) { applySel(function (e) { var d = shadowOf(e) || { color: M.slideIsDark() ? '#ffffff' : '#000000', x: 0, y: M.slideIsDark() ? 0 : 1, blur: M.slideIsDark() ? 9 : 15 }; /* a white glow on a dark slide, a soft black shadow on a light one */ fn(d); e.style.boxShadow = d.x + 'px ' + d.y + 'px ' + d.blur + 'px ' + d.color; }, live); };
    var on = shadowOf(el);
    s.appendChild(row('Shadow', check('On', function () { return !!shadowOf(el); }, function (v) { if (v) put(function () {}); else applySel(function (e) { e.style.boxShadow = ''; }); I.refresh(); }),
      on ? colorCtl(function () { return on.color; }, function (v, live) { put(function (d) { d.color = v || '#000000'; }, live); }) : null));
    if (on) s.appendChild(row('', num(function () { return shadowOf(el).blur; }, function (v) { put(function (d) { d.blur = v; }); }, { min: 0, max: 300 }), 'px blur',
      num(function () { return shadowOf(el).y; }, function (v) { put(function (d) { d.y = v; }); }, { min: -300, max: 300 }), 'px down'));
  }
  function imageSection(el) {
    var img = el.querySelector('img');
    var s = sec('Image');
    var name = h('span', { class: 'insp-hint', style: { flex: '1', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', margin: 0 }, title: img ? img.getAttribute('src') : '' }, img ? basename(img.getAttribute('src')) : '');
    s.appendChild(row('File', name, btn('Replace…', function () { KH.io.replaceMedia(el); })));
    if (img && img.getAttribute('data-pdf')) {
      var pages = parseInt(img.getAttribute('data-pages'), 10) || 1;
      s.appendChild(row('PDF page', stepper(function () { return parseInt(img.getAttribute('data-page'), 10) || 1; }, function (v) { KH.io.pdfPage(el, v); }, { min: 1, max: pages }), 'of ' + pages));
      s.appendChild(hint('Converted from ' + basename(img.getAttribute('data-pdf')) + ' to SVG: it stays vector-sharp at any projector resolution.'));
    }
    if (el.style.clipPath) s.appendChild(row('Mask', h('span', { class: 'insp-hint', style: { flex: '1', margin: 0 } }, 'masked by a shape'), btn('Remove mask', function () { applySel(function (e) { e.style.clipPath = ''; }); })));
    else s.appendChild(hint('To mask with a shape: put a shape over the image, select both, then Mask image with shape.'));
    var tolv = 8;
    var tolInp = num(function () { return tolv; }, function (v) { tolv = v; }, { min: 1, max: 60 });
    tolInp.title = 'Tolerance: how different from the edge color a pixel may be and still count as background';
    s.appendChild(row('Backdrop', btn('Remove', function () { removeBackground(el, parseFloat(tolInp.value) || tolv); }), tolInp, '% tolerance'));
    var cropped = M.isCropped(el), cropping = C.crop && C.crop.el === el;
    s.appendChild(row('Crop', btn(cropping ? 'Done' : cropped ? 'Edit crop…' : 'Crop…', function () { if (cropping) C.exitCrop(); else C.enterCrop(el); }),
      cropped ? btn('Reset', function () { C.resetCrop(el); }) : null, h('span', { class: 'unit' }, '⌘K')));
    if (!cropped) s.appendChild(row('Fit', sel([['fill', 'Stretch to box'], ['contain', 'Fit inside'], ['cover', 'Fill & crop']],
      function () { return el.classList.contains('kh-fit-contain') ? 'contain' : el.classList.contains('kh-fit-cover') ? 'cover' : 'fill'; },
      function (v) { applySel(function (e) { e.classList.remove('kh-fit-contain', 'kh-fit-cover'); if (v !== 'fill') e.classList.add('kh-fit-' + v); }); }),
      btn('Natural size', function () { KH.io.naturalSize(el); })));
    else s.appendChild(hint('Cropped: the box shows a window onto the image. Resizing the box scales the crop with it; double-click the image to adjust it.'));
    s.appendChild(row('Border', num(function () { return KH.px(el.style.borderWidth); }, function (v) { applySel(function (e) { var col = e.style.borderColor || '#1d1d1f'; e.style.border = v > 0 ? v + 'px solid ' + col : ''; }); }, { min: 0, max: 100 }), 'px',
      colorCtl(function () { return el.style.borderColor || '#1d1d1f'; }, function (v, live) { applySel(function (e) { var w = KH.px(e.style.borderWidth) || 4; e.style.border = w + 'px solid ' + (v || '#1d1d1f'); }, live); })));
    s.appendChild(row('Corners', num(function () { return KH.px(el.style.borderRadius); }, function (v) { applySel(function (e) { e.style.borderRadius = v > 0 ? v + 'px' : ''; e.style.overflow = v > 0 ? 'hidden' : ''; }); }, { min: 0, max: 500 }), 'px'));
    shadowRows(s, el);
    s.appendChild(row('Fill', colorCtl(function () { return el.style.backgroundColor || el.style.background; }, function (v, live) { applySel(function (e) { e.style.background = v || ''; }, live); }, { none: true }), hint('behind transparent images')));
    return s;
  }
  function videoSection(el) {
    var v = el.querySelector('video,audio');
    var s = sec(v && v.tagName === 'AUDIO' ? 'Audio' : 'Movie');
    var name = h('span', { class: 'insp-hint', style: { flex: '1', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', margin: 0 } }, v ? basename(v.getAttribute('src')) : '');
    s.appendChild(row('File', name, btn('Replace…', function () { KH.io.replaceMedia(el); })));
    function attr(name, on) { applySel(function (e) { var m = e.querySelector('video,audio'); if (!m) return; if (on) m.setAttribute(name, name === 'data-autoplay' ? '1' : ''); else m.removeAttribute(name); }); }
    s.appendChild(row('Playback', check('Autoplay', function () { return v && v.hasAttribute('data-autoplay'); }, function (on) { attr('data-autoplay', on); }),
      check('Loop', function () { return v && v.hasAttribute('loop'); }, function (on) { attr('loop', on); })));
    s.appendChild(row('', check('Muted', function () { return v && v.hasAttribute('muted'); }, function (on) { attr('muted', on); }),
      check('Controls', function () { return v && v.hasAttribute('controls'); }, function (on) { attr('controls', on); })));
    // Trim: where playing begins and where it stops (or loops back). Dragging shows the frame live.
    if (v && isFinite(v.duration) && v.duration > 0) {
      var D = v.duration, t0 = parseFloat(v.getAttribute('data-start')) || 0, t1 = parseFloat(v.getAttribute('data-end')) || D;
      var trim = function (label, cur, name, off) {
        var r = h('input', { type: 'range', min: '0', max: String(D), step: '0.01', style: { flex: '1', minWidth: '0' } }), l = h('span', { class: 'unit' }, fmt(cur) + ' s');
        r.value = String(cur);
        r.addEventListener('input', function () { v.pause(); try { v.currentTime = Math.max(parseFloat(r.value), 0.001); } catch (e) {} l.textContent = fmt(parseFloat(r.value)) + ' s'; });
        r.addEventListener('change', function () {
          var t = KH.round(parseFloat(r.value), 2);
          applySel(function (e) {
            var m = e.querySelector('video,audio'); if (!m) return;
            if (Math.abs(t - off) < 0.02) m.removeAttribute(name); else m.setAttribute(name, String(t));
            var a = parseFloat(m.getAttribute('data-start')) || 0, b = parseFloat(m.getAttribute('data-end'));
            if (b > 0 && b <= a + 0.05) { if (name === 'data-start') m.removeAttribute('data-end'); else m.removeAttribute('data-start'); } // keep start before end
          });
          I.refresh();
        });
        s.appendChild(row(label, r, l));
      };
      trim('Start', t0, 'data-start', 0);
      trim('End', Math.min(t1, D), 'data-end', D);
      s.appendChild(row('', hint('plays ' + fmt(Math.max(Math.min(t1, D) - t0, 0)) + ' s of ' + fmt(D) + ' s'), btn('Preview ▶', function () { KH.ui.toggleVideoPreview(el); })));
    } else {
      if (v) v.addEventListener('loadedmetadata', function () { I.refresh(); }, { once: true });
      s.appendChild(row('Start at', num(function () { return parseFloat(v && v.getAttribute('data-start')) || 0; }, function (x) { applySel(function (e) { var m = e.querySelector('video,audio'); if (m) { if (x > 0) m.setAttribute('data-start', String(x)); else m.removeAttribute('data-start'); } }); }, { min: 0, step: 0.5 }), 's',
        btn('Preview ▶', function () { KH.ui.toggleVideoPreview(el); })));
    }
    // Poster frame: what the movie shows before it plays (as in Keynote). Dragging shows the frame live.
    if (v && v.tagName === 'VIDEO') {
      var dur = v.duration > 0 && isFinite(v.duration) ? v.duration : 0;
      var cur = parseFloat(v.getAttribute('data-poster')); if (!(cur >= 0)) cur = parseFloat(v.getAttribute('data-start')) || 0;
      var pr = h('input', { type: 'range', min: '0', max: String(dur || 1), step: '0.01', style: { flex: '1', minWidth: '0' } });
      var pl = h('span', { class: 'unit' }, fmt(cur) + ' s');
      pr.value = String(cur); pr.disabled = !dur;
      if (!dur) v.addEventListener('loadedmetadata', function () { I.refresh(); }, { once: true });
      pr.addEventListener('input', function () { v.pause(); try { v.currentTime = Math.max(parseFloat(pr.value), 0.001); } catch (e) {} pl.textContent = fmt(parseFloat(pr.value)) + ' s'; });
      pr.addEventListener('change', function () { var t = parseFloat(pr.value); applySel(function (e) { var m = e.querySelector('video'); if (m) m.setAttribute('data-poster', String(KH.round(t, 2))); }); });
      s.appendChild(row('Poster', pr, pl, v.hasAttribute('data-poster') ? btn('Reset', function () { applySel(function (e) { var m = e.querySelector('video'); if (m) { m.removeAttribute('data-poster'); try { m.currentTime = parseFloat(m.getAttribute('data-start')) || 0.001; } catch (err) {} } }); }) : null));
    }
    s.appendChild(row('Play at', num(function () { return parseInt(v && v.getAttribute('data-play-step'), 10) || 0; }, function (x) { applySel(function (e) { var m = e.querySelector('video,audio'); if (m) { if (x > 0) { m.setAttribute('data-play-step', String(x)); m.setAttribute('data-autoplay', '1'); } else m.removeAttribute('data-play-step'); } }); }, { min: 0, max: 99 }), 'click (0 = when it appears)'));
    s.appendChild(hint('Poster is the frame shown until the movie plays. Start and End trim it: playing begins at Start and stops at End (or loops back to Start). Autoplay starts the movie when the slide (or its build step) appears. Without controls, clicking the movie during the talk toggles play/pause. MP4 (H.264) plays everywhere.'));
    return s;
  }
  function mathSection(el) {
    var s = sec('Equation');
    s.appendChild(stack('LaTeX (⌘⏎ to apply)', ta(function () { return el.getAttribute('data-tex'); }, function (v) {
      applySel(function (e) { e.setAttribute('data-tex', v); KH.math.renderElement(e, false); });
    }, 'tex')));
    if (el.getAttribute('data-error')) s.appendChild(h('div', { class: 'insp-error' }, el.getAttribute('data-error')));
    s.appendChild(row('Size', stepper(function () { return Math.round(parseFloat(el.getAttribute('data-fs')) || 60); }, function (v) { T.setFontSize(v); }, { min: 8, max: 400, step: 4 }), 'px',
      colorCtl(function () { return el.style.color || getComputedStyle(el).color; }, function (v, live) { applySel(function (e) { e.style.color = v || ''; }, live); })));
    s.appendChild(row('', btn('Open equation editor…', function () { KH.ui.editEquation(el); })));
    return s;
  }
  function codeSection(el) {
    var K = KH.code, s = sec('Code');
    s.appendChild(row('Language', sel(K.LANGS, function () { return K.lang(el); }, function (v) {
      applySel(function (e) { if (M.type(e) === 'code') { e.setAttribute('data-lang', v); K.render(e); } });
    })));
    s.appendChild(row('Theme', seg([{ v: 'dark', label: 'Dark' }, { v: 'light', label: 'Light' }], function () { return K.theme(el); }, function (v) {
      applySel(function (e) { if (M.type(e) === 'code') K.theme(e, v); });
    })));
    s.appendChild(row('Size', stepper(function () { return Math.round(K.fontSize(el)); }, function (v) { T.setFontSize(v); }, { min: 6, max: 200, step: 2 }), 'px'));
    s.appendChild(row('', btn('Edit code…', function () { KH.ui.editCode(el); })));
    s.appendChild(hint('The box is as large as the code: change the size here, or drag a corner to scale it. Double-click (or press ⏎) to edit the code.'));
    return s;
  }
  function htmlSection(el) {
    var s = sec('HTML block');
    s.appendChild(row('', btn('Edit HTML source…', function () { KH.ui.editHtml(el); }), btn('Edit in place', function () { T.enter(el); })));
    s.appendChild(row('Clip', check('Clip overflow', function () { return el.style.overflow !== 'visible'; }, function (v) { applySel(function (e) { e.style.overflow = v ? '' : 'visible'; }); })));
    s.appendChild(row('Fill', colorCtl(function () { return el.style.backgroundColor || el.style.background; }, function (v, live) { applySel(function (e) { e.style.background = v || ''; }, live); }, { none: true })));
    var PV = KH.preview, state = PV.state(el), live = PV.isLive(el);
    var status = !PV.enabled && PV.wants(el) ? 'off (Document ▸ Advanced)' : live ? 'on' : state === 'auto' ? (PV.hasScripts() ? 'off: no canvas, data-demo or script inside' : 'off: the deck has no custom JS') : 'off';
    s.appendChild(row('Preview', sel([['auto', 'Auto'], ['on', 'Always'], ['off', 'Never']], function () { return state; }, function (v) { applySel(function (e) { PV.setState(e, v); }); }), status));
    s.appendChild(hint(live
      ? 'Live preview: the deck is rendered by the player, custom JS included, in an isolated frame over this block — what you see is what Play shows. The picture itself cannot be edited: change the HTML source, the deck\'s custom JS or CSS. Double-click still edits the block\'s text in place (the preview pauses).'
      : 'Arbitrary HTML/CSS. Imported slides from hand-written decks live in blocks like this; double-click to edit the text directly. Blocks whose content is drawn by the deck\'s JavaScript can show a live preview.'));
    return s;
  }

  // ---------------------------------------------------------------- animate
  /* Per-bullet builds (same rules as player.js buildItems/buildUnits). */
  function buildItemCount(e) {
    var body = T.body(e); if (!body || M.type(e) === 'html') return 0;
    var lis = KH.$$('li', body).filter(function (li) { return !li.parentElement.closest('li'); });
    if (lis.length) return lis.length;
    return Array.prototype.filter.call(body.children, function (c) { return !/^(BR|STYLE|SCRIPT)$/.test(c.tagName); }).length;
  }
  function byItems(e) { return e.getAttribute('data-build-items') === '1' && buildItemCount(e) > 0; }
  function buildFrom(e) { return Math.max(1, parseInt(e.getAttribute('data-build-from'), 10) || 1); }
  function lastStep(e) {
    var b = parseInt(e.getAttribute('data-build'), 10) || 0;
    if (!b || !byItems(e)) return b;
    return b + Math.max(0, buildItemCount(e) - buildFrom(e));
  }
  function stepLabel(e) {
    var b = parseInt(e.getAttribute('data-build'), 10) || 0, l = lastStep(e);
    return l > b ? b + '–' + l : String(b);
  }

  /* Appear is the default effect: a built object with no data-build-effect just appears. */
  function setBuild(e, n) { e.setAttribute('data-build', String(n)); }
  function clearBuild(e) { e.removeAttribute('data-build'); e.removeAttribute('data-build-effect'); e.removeAttribute('data-build-out'); }

  function objLabel(e) {
    var m = e.querySelector('img,video,audio');
    return M.type(e) + ': ' + (e.textContent.trim().slice(0, 28) || (m ? basename(m.getAttribute('src')) : ''));
  }
  /* Magic Move links: which object on the previous / next slide the selected one is the same as. */
  function magicSection(el) {
    var s = sec('Magic Move'), slides = M.slides(), i = M.cur, off = el.getAttribute('data-link') === 'none';
    function pick(other, earlier) {
      var objs = M.elements(other);
      var opts = [['', 'Automatic']].concat(objs.map(function (o, k) { return [String(k), (k + 1) + ' · ' + objLabel(o)]; }));
      return sel(opts, function () { var p = M.linkPartner(el, other); return p ? String(objs.indexOf(p)) : ''; }, function (v) {
        var p = M.linkPartner(el, other);
        if (v !== '') { if (earlier) M.linkPair(objs[+v], el); else M.linkPair(el, objs[+v]); }
        else if (p) M.relink(earlier ? el : p, M.newLinkId()); // break this link, keep the ones further on
        M.history.push();
      });
    }
    if (!off && i > 0) s.appendChild(row('Previous', pick(slides[i - 1], true)));
    if (!off && i < slides.length - 1) s.appendChild(row('Next', pick(slides[i + 1], false)));
    s.appendChild(row('', check('Exclude this object', function () { return off; }, function (v) {
      applySel(function (e) { if (v) e.setAttribute('data-link', 'none'); else e.removeAttribute('data-link'); });
    })));
    s.appendChild(hint(off ? 'This object cross-fades instead of moving.'
      : 'Pick the object on the previous or next slide that this one is the same as. Duplicating a slide, or copying an object to another slide, links the copies already. On Automatic, objects showing the same image or text are still paired. Links play where a slide\'s transition is Magic Move (below).'));
    return s;
  }

  function renderAnimate() {
    var els = C.sel;
    var slide = M.slide();
    if (els.length) {
      var el = els[0];
      var s = sec('Build In');
      s.appendChild(row('Order', stepper(function () { return parseInt(el.getAttribute('data-build'), 10) || 0; }, function (v) {
        applySel(function (e) { if (v > 0) setBuild(e, v); else clearBuild(e); });
      }, { min: 0, max: 99 }), '(0 = no build)'));
      s.appendChild(row('Effect', sel([['appear', 'Appear'], ['fade', 'Fade in'], ['rise', 'Rise'], ['pop', 'Pop'], ['slide-left', 'Slide from right']],
        function () { return el.getAttribute('data-build-effect') || 'appear'; }, function (v) { applySel(function (e) { if (v === 'appear') e.removeAttribute('data-build-effect'); else e.setAttribute('data-build-effect', v); }); })));
      s.appendChild(row('Build out', stepper(function () { return parseInt(el.getAttribute('data-build-out'), 10) || 0; }, function (v) {
        applySel(function (e) { if (v > 0) e.setAttribute('data-build-out', String(v)); else e.removeAttribute('data-build-out'); });
      }, { min: 0, max: 99 }), '(0 = stays)'));
      var secs = function (attr) {
        return num(function () { return parseFloat(el.getAttribute(attr)) || 0; }, function (v) {
          applySel(function (e) { if (v > 0) e.setAttribute(attr, String(v)); else e.removeAttribute(attr); });
        }, { min: 0, max: 600, step: 0.25 });
      };
      s.appendChild(row('Timed', secs('data-at'), 's in', secs('data-until'), 's out'));
      // an automatic move, turn or resize: data-motion="dx|dy|scale|duration|delay|rotate", started with the
      // object or on click data-motion-step
      var MO0 = '0|0|1|1|0|0';
      var moMore = function (e) { return (e.getAttribute('data-motion') || '').split(';').slice(1).filter(function (t) { return t.trim(); }); }; // further moves, kept as they are
      var moOf = function (e) { var m = (e.getAttribute('data-motion') || MO0).split(';')[0].split('|').map(parseFloat); while (m.length < 6) m.push(0); return m; };
      var mo = moOf(el);
      var setMo = function (i, v) {
        applySel(function (e) {
          var m = moOf(e), more = moMore(e); m[i] = v;
          if (!more.length && !m[0] && !m[1] && (!m[2] || m[2] === 1) && !m[5]) { e.removeAttribute('data-motion'); e.removeAttribute('data-motion-step'); }
          else e.setAttribute('data-motion', [m.join('|')].concat(more).join(';'));
        });
      };
      var moNum = function (i, o) { return num(function () { return i === 2 ? Math.round((mo[2] || 1) * 100) : (mo[i] || 0); }, function (v) { setMo(i, i === 2 ? v / 100 : v); }, o || {}); };
      s.appendChild(row('Move', moNum(0), 'X', moNum(1), 'Y'));
      s.appendChild(row('Resize', moNum(2, { min: 1, max: 5000 }), '%', moNum(5, { step: 15 }), '° turn'));
      s.appendChild(row('Over', moNum(3, { min: 0, step: 0.25 }), 's, after', moNum(4, { min: 0, step: 0.25 }), 's'));
      if (el.hasAttribute('data-motion')) s.appendChild(row('At click', num(function () { return parseInt(el.getAttribute('data-motion-step'), 10) || 0; }, function (v) {
        applySel(function (e) { if (v > 0) e.setAttribute('data-motion-step', String(v)); else e.removeAttribute('data-motion-step'); });
      }, { min: 0, max: 99 }), '(0 = when the object appears)'));
      var nItems = els.length === 1 ? buildItemCount(el) : 0;
      if (nItems > 1) {
        s.appendChild(row('', check('Build by bullet (one per click)', function () { return el.getAttribute('data-build-items') === '1'; }, function (v) {
          applySel(function (e) {
            if (v) {
              e.setAttribute('data-build-items', '1');
              if (!(parseInt(e.getAttribute('data-build'), 10) > 0)) {
                var n = 1; M.elements(slide).forEach(function (o) { if (o !== e) n = Math.max(n, lastStep(o) + 1); });
                setBuild(e, n);
              }
            } else { e.removeAttribute('data-build-items'); e.removeAttribute('data-build-from'); }
          });
        })));
        if (el.getAttribute('data-build-items') === '1') {
          s.appendChild(row('Start at', stepper(function () { return buildFrom(el); }, function (v) {
            applySel(function (e) { if (v > 1) e.setAttribute('data-build-from', String(v)); else e.removeAttribute('data-build-from'); });
          }, { min: 1, max: nItems }), 'of ' + nItems));
          var b = parseInt(el.getAttribute('data-build'), 10) || 0, k = buildFrom(el);
          s.appendChild(hint((k > 1 ? 'Bullets 1–' + (k - 1) + ' show from the start. ' : '') +
            'Bullet ' + k + (nItems > k ? '–' + nItems : '') + ' appear' + (nItems > k ? '' : 's') + ' on click' + (nItems > k ? 's ' + b + '–' + lastStep(el) : ' ' + b) +
            '. Lines count as bullets in a box without a list. Use the Fade in effect for a fade.'));
        }
      }
      s.appendChild(row('', btn('Build selected in sequence', function () {
        var start = 0;
        M.elements(slide).forEach(function (e) { if (C.sel.indexOf(e) < 0) start = Math.max(start, lastStep(e)); });
        var ordered = M.elements(slide).filter(function (e) { return C.sel.indexOf(e) >= 0; });
        ordered.forEach(function (e) { setBuild(e, start + 1); start = lastStep(e); });
        C.renderSelection(); M.history.push();
      }), btn('Same step', function () {
        var n = 1; M.elements(slide).forEach(function (e) { if (C.sel.indexOf(e) < 0) n = Math.max(n, lastStep(e) + 1); });
        applySel(function (e) { setBuild(e, n); });
      })));
      s.appendChild(hint('Move / Resize: the object glides by X, Y pixels, grows or shrinks and turns, by itself, while the slide is shown.' +
        (moMore(el).length ? ' This object has ' + moMore(el).length + ' further move' + (moMore(el).length > 1 ? 's' : '') + ' after this one (in the file: data-motion).' : '')));
      s.appendChild(hint('Timed: seconds after the object\'s click (or after the slide appears, with order 0) at which it fades in and disappears again, for example to step through pictures while a movie plays. 0 = not timed.'));
      s.appendChild(hint('Objects with build order N appear on the Nth click. The orange badge on the canvas shows the order. Several objects may share a step.'));
      body.appendChild(s);
      if (els.length === 1 && !M.isNested(el)) body.appendChild(magicSection(el));
    }
    var list = sec('Builds on this slide');
    var built = M.elements(slide).filter(function (e) { return (parseInt(e.getAttribute('data-build'), 10) || 0) > 0 || (parseInt(e.getAttribute('data-build-out'), 10) || 0) > 0; })
      .sort(function (a, b) { return parseInt(a.getAttribute('data-build'), 10) - parseInt(b.getAttribute('data-build'), 10); });
    if (!built.length) list.appendChild(hint('No builds. Select objects and set a build order.'));
    built.forEach(function (e) {
      var label = objLabel(e);
      var r = h('div', { class: 'insp-row' }, h('span', { style: { minWidth: '22px', marginRight: '4px', fontWeight: '600', color: '#ff9500' } }, stepLabel(e) + (e.getAttribute('data-build-out') ? '→' + e.getAttribute('data-build-out') : '')),
        h('span', { style: { flex: '1', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', cursor: 'pointer' }, onclick: function () { C.select([e]); } }, label),
        btn('×', function () { clearBuild(e); M.history.push(); }));
      list.appendChild(r);
    });
    if (built.length) list.appendChild(row('', btn('Clear all builds', function () { built.forEach(clearBuild); M.history.push(); })));
    body.appendChild(list);
    var tr = sec('Transition');
    slideTransRows(tr, slide, 'This slide');
    tr.appendChild(hint('The transition plays on the way into this slide. Magic Move carries linked objects over from the previous slide: they move, resize and rotate into place while everything else cross-fades.'));
    body.appendChild(tr);
  }

  // ---------------------------------------------------------------- document
  function themeMatch() {
    for (var k in THEMES) {
      var ok = true;
      for (var key in THEMES[k]) if ((KH.toHex(M.theme(key)) || '') !== THEMES[k][key]) ok = false;
      if (ok) return k;
    }
    return 'custom';
  }
  function docChange() { KH.emit('theme'); M.history.push(); }
  function renderDocument() {
    var s = sec('Presentation');
    var title = h('input', { type: 'text', value: M.title });
    title.addEventListener('change', function () { M.title = title.value; KH.io.markDirty(); });
    s.appendChild(row('Title', title));
    s.appendChild(row('Slide size', sel([['1920x1080', '1920 × 1080 (16:9)'], ['1920x1200', '1920 × 1200 (16:10)'], ['1600x1200', '1600 × 1200 (4:3)'], ['3840x2160', '3840 × 2160 (4K)']],
      function () { return M.W + 'x' + M.H; }, function (v) { var p = v.split('x'); M.setSize(parseInt(p[0], 10), parseInt(p[1], 10)); C.fit(); KH.nav.refresh(); docChange(); })));
    s.appendChild(row('Transition', sel(TRANS, function () { return M.setting('transition') || 'none'; }, function (v) { M.setting('transition', v === 'none' ? null : v); docChange(); I.refresh(); })));
    if (M.setting('transition') === 'magic') s.appendChild(row('Duration', num(function () { return parseFloat(M.setting('transition-duration')) || 1.5; },
      function (v) { M.setting('transition-duration', v); docChange(); }, { min: 0.1, max: 10, step: 0.25 }), 's'));
    s.appendChild(row('', check('Show slide numbers', function () { return M.setting('slide-numbers') === '1'; }, function (v) { M.setting('slide-numbers', v ? '1' : null); docChange(); })));
    body.appendChild(s);

    var th = sec('Theme');
    th.appendChild(row('Preset', sel([['dark', 'Dark'], ['light', 'Light'], ['slate', 'Slate'], ['warm', 'Warm'], ['custom', 'Custom']], themeMatch, function (v) {
      if (!THEMES[v]) return;
      for (var key in THEMES[v]) M.theme(key, THEMES[v][key]);
      docChange(); I.refresh();
    })));
    [['--kh-bg', 'Background'], ['--kh-color', 'Text'], ['--kh-accent', 'Accent'], ['--kh-muted', 'Muted']].forEach(function (k) {
      th.appendChild(row(k[1], colorCtl(function () { return M.theme(k[0]); }, function (v, live) { M.theme(k[0], v || '#000000'); if (!live) docChange(); })));
    });
    th.appendChild(row('Font', sel(FONTS, function () { return matchFont(M.theme('--kh-font')); }, function (v) { M.theme('--kh-font', v); docChange(); })));
    th.appendChild(row('Headings', sel(FONTS, function () { return matchFont(M.theme('--kh-heading-font') || M.theme('--kh-font')); }, function (v) { M.theme('--kh-heading-font', v); docChange(); })));
    th.appendChild(hint('Theme colors apply to slides and text that have no explicit color. Imported decks keep their own CSS (below), which overrides the theme.'));
    body.appendChild(th);

    var tex = sec('LaTeX');
    tex.appendChild(stack('Macros / preamble (applies to every equation)', ta(function () { return M.macros; }, function (v) { M.macros = v; KH.math.rerenderAll(); M.history.push(); }, 'tex', '\\newcommand{\\Msun}{M_\\odot}')));
    body.appendChild(tex);

    var adv = sec('Advanced');
    adv.appendChild(stack('Custom CSS (scoped to the deck)', ta(function () { return M.customCss; }, function (v) { M.customCss = v; KH.io.applyCustomCss(); KH.nav.refresh(); M.history.push(); }, '', '.kh-slide h1 { letter-spacing: -0.02em }')));
    adv.appendChild(stack('Custom JavaScript (runs when presenting)', ta(function () { return M.customJs; }, function (v) { M.customJs = v; M.history.push(); }, '', "document.addEventListener('kh:slide', e => { /* e.detail.index, e.detail.slide */ });")));
    adv.appendChild(stack('External scripts (one path per line, relative to the deck)', ta(function () { return (M.scripts || []).join('\n'); }, function (v) { M.scripts = v.split(/\n/).map(function (x) { return x.trim(); }).filter(Boolean); M.history.push(); }, '', 'data/my_data.js')));
    adv.appendChild(hint('Hooks while presenting: kh:ready, kh:slide (detail: index, step, slide), kh:next / kh:prev (cancelable), and window.khPlayer. In the editor, custom JS runs only inside the isolated live preview laid over HTML blocks that hold a canvas, a data-demo or a script.'));
    body.appendChild(adv);

    var act = sec('Actions');
    I.docActions().forEach(function (a) { act.appendChild(btn(a.label, a.action, 'block')); });
    act.appendChild(hint(I.docInfo()));
    body.appendChild(act);
  }
  /* The buttons and the note at the foot of the Document tab. The phone app (js/mobile.js), which cannot
     do all of this, drops and replaces actions by id. */
  I.docActions = function () {
    var a = [
      { id: 'playStart', label: '▶ Play from start', action: function () { KH.io.play(true); } },
      { id: 'pdf', label: 'Print / save as PDF…', action: KH.io.print },
      { id: 'standalone', label: 'Export standalone HTML…', action: KH.io.exportStandalone },
      { id: 'saveAs', label: 'Save a copy as…', action: KH.io.saveAs },
    ];
    if (KH.info && KH.info.platform === 'darwin') a.push({ id: 'reveal', label: 'Reveal in Finder', action: KH.io.reveal });
    return a;
  };
  I.docInfo = function () {
    return 'File: ' + (M.file || '—') + (KH.info ? '\nRoot: ' + KH.info.root + '\nPDF converter: ' + (KH.info.pdf_backend || 'none') : '');
  };
  return I;
})();
