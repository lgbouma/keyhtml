/* keyhtml editor — fingers and phones. Three things that do not depend on one another:

   1. Touch input, on any device with a touch screen. The slide canvas and the slide list listen to the
      mouse only, and a finger produces no mouse events there (iOS sends none for a drag, and after a tap
      only for elements it takes to be clickable). A shim turns touches into the mouse events the existing
      handlers know: one finger is the mouse, a double tap a double click, a long press the context menu,
      two fingers zoom and pan the slide. Text that is being edited, and form fields, stay with the browser.
   2. The compact layout (class kh-compact on <html>) for phone-sized windows: an icon toolbar, a narrow
      slide list, and the inspector and the notes in one panel below the slide (upright) or beside it
      (on its side). The elements are the regular ones, moved; leaving the layout moves them back.
   3. The iPhone / iPad app (mobile/), which shows this editor in a web view and injects window.khMobile,
      as the desktop app injects window.khDesktop (js/desktop.js): files are chosen and decks are played by
      the app, so Open, Play, Share and Save a Copy go through it.

   Classes on <html>: kh-touch (there is a touch screen), kh-coarse (the finger is the main pointer: phones
   and tablets), kh-compact, kh-landscape, kh-panel-open, kh-notes-tab, kh-tight (a tablet too narrow for
   the regular toolbar's labels), kh-zoomed, kh-typing, kh-vv and kh-kbd (the app follows the visual
   viewport; the on-screen keyboard is up), kh-app (inside the app). */
KH.mobile = (function () {
  var MB = { touch: false, coarse: false, compact: false, landscape: false, panelOpen: true, tab: 'format', app: window.khMobile || null };
  var M = KH.model, h = KH.h, root = document.documentElement;
  var C, IO, U, T, B = MB.app;
  var SLOP = 8;          // px a finger may wander and still be a tap or a press
  var LONG_PRESS = 500;  // ms
  var DOUBLE_TAP = 350;  // ms between two taps of a double tap
  var REACH = 24;        // px around a selection handle within which a finger takes it
  var LIMIT = 700;       // below this, a window gets the compact layout
  var TIGHT = 1180;      // below this, a tablet's regular toolbar has no room for its labels

  KH.icons.panel = '<svg viewBox="0 0 24 24"><path d="M4 7h8M18 7h2M4 12h2M12 12h8M4 17h8M18 17h2"/><circle cx="15" cy="7" r="2.2"/><circle cx="9" cy="12" r="2.2"/><circle cx="15" cy="17" r="2.2"/></svg>';
  KH.icons.chevron = '<svg viewBox="0 0 24 24"><path d="M6 9l6 6 6-6"/></svg>';
  KH.icons.back = '<svg viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7"/></svg>'; // the "‹" of a back button

  function elementOf(n) { return n && n.nodeType === 3 ? n.parentNode : n; } // iOS WebKit may name a text node as the target of a touch
  function touchById(list, id) { for (var i = 0; i < list.length; i++) if (list[i].identifier === id) return list[i]; return null; }
  function isCoarse() { try { return window.matchMedia('(pointer: coarse)').matches; } catch (e) { return MB.touch; } }
  function typing() { // the keyboard focus is in something one types into
    var a = document.activeElement;
    if (!a || a === document.body) return false;
    if (a.tagName === 'TEXTAREA' || a.isContentEditable) return true;
    return a.tagName === 'INPUT' && !/^(checkbox|radio|range|color|file|button|submit)$/.test(a.type);
  }
  function stored(key, value) {
    try { if (value === undefined) return localStorage.getItem(key); localStorage.setItem(key, value); } catch (e) {}
    return null;
  }
  function press(el, fn) { // as the toolbar's buttons: a press must not take the focus (and the selection) out of the text
    el.addEventListener('mousedown', function (e) { e.preventDefault(); });
    el.addEventListener('click', fn);
    return el;
  }
  function refit() {
    if (!C) return;
    KH.nav.scaleThumbs();
    if (C.fitMode) C.fit();
  }

  // ================================================================== 1. touch input
  /* One mouse event, as the mouse would have sent it. Not delivered (false) when the target has left the
     page meanwhile: a click must never land on whatever lies under a menu that has just closed. */
  function mouse(target, type, x, y, o) {
    o = o || {};
    if (!target || !target.isConnected) return false;
    target.dispatchEvent(new MouseEvent(type, {
      bubbles: true, cancelable: true, view: window, detail: o.detail == null ? 1 : o.detail,
      clientX: x, clientY: y, screenX: x, screenY: y, button: o.button || 0, buttons: o.buttons || 0 }));
    return true;
  }
  /* A finger on the slide or on the slide list ends typing elsewhere, which sends the on-screen keyboard
     away. (Text being edited on the slide is the canvas's own business: it ends it on mousedown.) */
  function settle() {
    var a = document.activeElement;
    if (!a || a === document.body || !a.blur) return;
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) || (a.isContentEditable && !(T.editing && T.editing.contains(a)))) a.blur();
  }
  /* The browser keeps sending a touch's events to the element it began on, even after that element has
     been removed from the page, and from there they reach nobody else. The selection handles are rebuilt
     on every move, the thumbnails on every change: so the move and end listeners sit on the very element
     each touch began on. An event that also passes another such element on its way up is handled once. */
  function follower(onMove, onEnd, onCancel) {
    var els = [];
    var once = function (fn) { return function (e) { if (e.khSeen) return; e.khSeen = true; fn(e); }; };
    var mv = once(onMove), en = once(onEnd), ca = once(onCancel);
    return {
      add: function (t) {
        if (els.indexOf(t) >= 0) return;
        els.push(t);
        t.addEventListener('touchmove', mv, { passive: false }); t.addEventListener('touchend', en, { passive: false });
        t.addEventListener('touchcancel', ca, { passive: false });
      },
      clear: function () {
        els.forEach(function (t) { t.removeEventListener('touchmove', mv, { passive: false }); t.removeEventListener('touchend', en, { passive: false }); t.removeEventListener('touchcancel', ca, { passive: false }); });
        els = [];
      },
      mine: function (e) { return Array.prototype.filter.call(e.touches, function (p) { return els.indexOf(p.target) >= 0; }); },
    };
  }

  /* The slide canvas. A touch is not passed on as a mouse press at once: it waits until the finger has
     either moved (a drag: the press is then sent from where the finger came down), lifted (a tap), stayed
     (a long press: the context menu) or been joined by a second finger (a pinch, which so finds nothing
     selected, dragged or deselected by its first finger). */
  function initCanvasTouch() {
    var wrap = KH.$('#canvas-wrap'), canvas = KH.$('#canvas');
    var g = null, lastTap = null, lastEnd = 0;
    var fw = follower(move, end, cancel);

    // text being edited (caret, selection handles, the loupe), form fields and the crop bar are the browser's
    function leaveAlone(t) {
      if (!t || !t.closest) return false;
      if (t.closest('#crop-bar, input, textarea, select, video[controls], audio[controls]')) return true;
      return !!(T.editing && T.editing.contains(t));
    }
    /* What lies under a selection handle. On a phone the handles of a line of text cover a good part of
       it, and a tap means the text: a tap on a handle does nothing anyway. */
    function beneath(t, x, y) {
      if (!t.closest || !t.closest('.kh-handle')) return t;
      var all = document.elementsFromPoint(x, y);
      for (var i = 0; i < all.length; i++) if (!all[i].closest('.kh-handle')) return all[i];
      return t;
    }
    /* Which selection handle a finger that starts a drag at x, y means, if any. Around the object a handle
       is taken from REACH pixels away. Inside the object its middle has to stay free for moving it: there
       a handle reaches a third of the way in, and on an object too small for that only a few pixels, even
       where it is drawn larger. */
    function grab(t, x, y) {
      var best = null, bd = Infinity;
      KH.$$('#overlay .kh-handle').forEach(function (hd) {
        var r = hd.getBoundingClientRect(), d = Math.hypot(x - (r.left + r.width / 2), y - (r.top + r.height / 2));
        if (d >= bd) return;
        var lim = REACH, box = hd.parentNode, br = box.getBoundingClientRect(), z = C.zoom;
        var w = box.offsetWidth * z, hh = box.offsetHeight * z, th = -KH.getRotation(box) * Math.PI / 180;
        var dx = x - (br.left + br.width / 2), dy = y - (br.top + br.height / 2);
        var lx = dx * Math.cos(th) - dy * Math.sin(th), ly = dx * Math.sin(th) + dy * Math.cos(th); // in the box's own frame
        if (Math.abs(lx) <= w / 2 && Math.abs(ly) <= hh / 2 && !hd.classList.contains('rot')) {
          var k = hd.getAttribute('data-h') || '';
          var dim = k === 'n' || k === 's' ? hh : k === 'e' || k === 'w' ? w : Math.min(w, hh);
          lim = dim < 44 ? 6 : Math.min(REACH, dim / 3);
        }
        if (d <= lim) { bd = d; best = hd; }
      });
      return best || beneath(t, x, y);
    }

    function start(e) {
      var t = elementOf(e.target);
      if (g && e.touches.length === e.changedTouches.length) { clearTimeout(g.timer); g = null; fw.clear(); } // an end that never came
      fw.add(e.target);
      if (g && g.mode === 'native') return;
      if (!g) {
        if (leaveAlone(t)) { g = { mode: 'native' }; return; }
        var p = e.changedTouches[0];
        g = { mode: 'wait', id: p.identifier, x0: p.clientX, y0: p.clientY, x: p.clientX, y: p.clientY, target: t };
        g.timer = setTimeout(held, LONG_PRESS);
      }
      if (e.cancelable) e.preventDefault(); // no scrolling, no mouse events from the browser: they are sent from here
      if ((g.mode === 'wait' || g.mode === 'drag') && fw.mine(e).length >= 2) pinchStart(e);
    }
    function move(e) {
      if (!g || g.mode === 'native') return;
      if (e.cancelable) e.preventDefault();
      if (g.mode === 'pinch') { pinchMove(e); return; }
      var p = touchById(e.touches, g.id);
      if (!p || (g.mode !== 'wait' && g.mode !== 'drag')) return;
      g.x = p.clientX; g.y = p.clientY;
      if (g.mode === 'wait') {
        if (Math.hypot(g.x - g.x0, g.y - g.y0) < SLOP) return;
        clearTimeout(g.timer);
        g.mode = 'drag';
        settle();
        mouse(grab(g.target, g.x0, g.y0), 'mousedown', g.x0, g.y0, { buttons: 1 });
      }
      mouse(wrap, 'mousemove', g.x, g.y, { buttons: 1 });
    }
    function end(e) {
      var left = fw.mine(e).length;
      if (g && g.mode !== 'native') {
        if (e.cancelable) e.preventDefault();
        lastEnd = Date.now();
        if (g.mode === 'pinch') { if (left < 2) pinchEnd(); }
        else if ((g.mode === 'wait' || g.mode === 'drag') && !touchById(e.touches, g.id)) {
          clearTimeout(g.timer);
          if (g.mode === 'drag') mouse(wrap, 'mouseup', g.x, g.y);
          else tap();
          g.mode = 'over';
        }
      }
      if (!left) { g = null; fw.clear(); }
    }
    function cancel(e) {
      if (g && g.mode !== 'native') {
        clearTimeout(g.timer);
        if (g.mode === 'drag') abort(); else if (g.mode === 'pinch') pinchEnd();
        g.mode = 'over';
      }
      if (!fw.mine(e).length) { g = null; fw.clear(); }
    }
    /* A tap is a click. The mouse events go to what the finger is on, not to a handle that is merely
       near: a tap just beside the selected object selects what is there. */
    function tap() {
      var x = g.x0, y = g.y0, t = beneath(g.target, g.x0, g.y0), now = Date.now();
      var dbl = !!lastTap && now - lastTap.t < DOUBLE_TAP && Math.hypot(x - lastTap.x, y - lastTap.y) < 30;
      var n = dbl ? 2 : 1;
      lastTap = dbl ? null : { t: now, x: x, y: y };
      settle();
      mouse(t, 'mousedown', x, y, { buttons: 1, detail: n });
      mouse(t.isConnected ? t : wrap, 'mouseup', x, y, { detail: n });
      mouse(t, 'click', x, y, { detail: n });
      if (!dbl) return;
      // In step with the touch, not later: iOS shows the keyboard only for a focus() made inside the
      // handler of the touch itself, and that is what entering a text box does.
      if (canvas.contains(t)) mouse(t, 'dblclick', x, y, { detail: 2 });
      else C.fit(); // beside the slide: back to the whole slide
    }
    function held() {
      if (!g || g.mode !== 'wait') return;
      g.mode = 'over'; lastTap = null;
      settle();
      mouse(beneath(g.target, g.x0, g.y0), 'contextmenu', g.x0, g.y0, { button: 2, buttons: 2 });
    }
    /* A drag that must not count after all (a second finger came down, or the system took the touch away):
       the mouse is lifted, so nothing stays half dragged, and if that committed a change it is taken back
       and forgotten, as if the drag had never started. */
    function abort() {
      var hist = M.history, before = hist.stack[hist.index];
      mouse(wrap, 'mouseup', g.x, g.y);
      var after = hist.stack[hist.index];
      if (!before || !after || after === before || after.html === before.html || !hist.canUndo()) return;
      hist.undo();
      hist.stack.length = hist.index + 1;
      KH.emit('change', { nochange: true }); // the Redo button
    }
    // Two fingers: moving together they pan (the scroll position), spreading or closing they zoom about
    // the point between them. A little play before the zoom starts keeps a plain pan from zooming.
    function pinchStart(e) {
      var ts = fw.mine(e), a = ts[0], b = ts[1];
      clearTimeout(g.timer);
      if (g.mode === 'drag') abort();
      g.mode = 'pinch'; g.a = a.identifier; g.b = b.identifier; g.zooming = false;
      g.d = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) || 1;
      g.cx = (a.clientX + b.clientX) / 2; g.cy = (a.clientY + b.clientY) / 2;
    }
    function pinchMove(e) {
      var a = touchById(e.touches, g.a), b = touchById(e.touches, g.b);
      if (!a || !b) return;
      var d = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) || 1;
      var cx = (a.clientX + b.clientX) / 2, cy = (a.clientY + b.clientY) / 2;
      wrap.scrollLeft -= cx - g.cx; wrap.scrollTop -= cy - g.cy;
      g.cx = cx; g.cy = cy;
      if (!g.zooming && Math.abs(d / g.d - 1) < 0.04) return;
      g.zooming = true;
      C.zoomAt(C.zoom * d / g.d, cx, cy);
      g.d = d;
    }
    function pinchEnd() {
      if (g.zooming && C.zoom <= C.fitZoom() * 1.02) C.fit(); // pinched back to the whole slide: it fits again when the window changes
      g.mode = 'over';
    }

    wrap.addEventListener('touchstart', start, { passive: false });
    // A long press also makes some browsers send a context menu event of their own.
    wrap.addEventListener('contextmenu', function (e) {
      if (!e.isTrusted || (g ? g.mode === 'native' : Date.now() - lastEnd > 700)) return;
      e.preventDefault(); e.stopImmediatePropagation();
    }, true);
  }

  /* The slide list. It scrolls under the finger as any list does, so its touches are not taken over when
     they begin: a tap selects (the click is sent from here, at the end of the touch), and a finger that
     stays put for a moment picks the slide up: moved from there it reorders, as a mouse drag does; lifted
     without having moved it opens the context menu. */
  function initNavTouch() {
    var list = KH.$('#nav-list');
    var g = null, lastScroll = 0, lastEnd = 0;
    var fw = follower(move, end, cancel);
    list.addEventListener('scroll', function () { lastScroll = Date.now(); }, { passive: true });

    function halt(s) { clearTimeout(s.timer); cancelAnimationFrame(s.raf); if (s.item) s.item.classList.remove('mb-lift'); }
    function drop(s, keep) { // let the carried slide go: where it is, or (keep false) back where it came from
      if (!keep) mouse(list, 'mousemove', s.x0, s.y0 - (list.scrollTop - s.top), { buttons: 1 });
      mouse(list, 'mouseup', s.x, s.y);
    }
    function lift() {
      if (!g || g.moved || g.lifted || list.scrollTop !== g.top) return;
      g.lifted = true;
      settle();
      g.item = g.target.closest ? g.target.closest('.nav-item') : null;
      mouse(g.target, 'mousedown', g.x0, g.y0, { buttons: 1 }); // selects the slide and arms the list's own drag
      if (g.item) g.item.classList.add('mb-lift');
    }
    function edge() { // carrying a slide to the top or bottom edge scrolls the list
      if (!g || !g.lifted) return;
      var r = list.getBoundingClientRect(), v = g.y < r.top + 30 ? -1 : g.y > r.bottom - 30 ? 1 : 0;
      if (!v) { g.raf = 0; return; }
      list.scrollTop += v * 7;
      mouse(list, 'mousemove', g.x, g.y, { buttons: 1 });
      g.raf = requestAnimationFrame(edge);
    }
    function start(e) {
      if (g && e.touches.length === e.changedTouches.length) { halt(g); g = null; fw.clear(); } // an end that never came
      fw.add(e.target);
      if (g) { // a second finger: nothing more comes of this touch
        if (g.lifted) drop(g, false);
        halt(g); g = { over: true };
        return;
      }
      var p = e.changedTouches[0];
      g = { id: p.identifier, x0: p.clientX, y0: p.clientY, x: p.clientX, y: p.clientY, target: elementOf(e.target),
            top: list.scrollTop, coasting: Date.now() - lastScroll < 150 };
      g.timer = setTimeout(lift, LONG_PRESS);
    }
    function move(e) {
      if (!g || g.over) return;
      var p = touchById(e.touches, g.id); if (!p) return;
      g.x = p.clientX; g.y = p.clientY;
      var far = Math.hypot(g.x - g.x0, g.y - g.y0);
      if (!g.lifted) { if (far > SLOP) { g.moved = true; clearTimeout(g.timer); } return; } // scrolling: the browser's
      if (e.cancelable) e.preventDefault(); // the list stays put under the slide being carried
      if (far >= 5) g.carried = true;
      mouse(list, 'mousemove', g.x, g.y, { buttons: 1 });
      if (!g.raf) g.raf = requestAnimationFrame(edge);
    }
    function end(e) {
      var s = g, left = fw.mine(e).length;
      if (!s || s.over) { if (!left) { g = null; fw.clear(); } return; }
      if (touchById(e.touches, s.id)) return;
      halt(s); g = null; fw.clear(); lastEnd = Date.now();
      if (s.lifted) {
        if (e.cancelable) e.preventDefault();
        drop(s, !!s.carried);
        if (!s.carried) mouse(s.target.isConnected ? s.target : list, 'contextmenu', s.x0, s.y0, { button: 2, buttons: 2 });
        return;
      }
      if (s.moved || list.scrollTop !== s.top) return;   // it was a scroll
      if (e.cancelable) e.preventDefault();               // the browser would follow up with a click of its own
      if (s.coasting) return;                             // the touch that stops a list still rolling selects nothing
      settle();
      mouse(s.target, 'mousedown', s.x0, s.y0, { buttons: 1 });
      mouse(list, 'mouseup', s.x0, s.y0);
      mouse(s.target, 'click', s.x0, s.y0);
    }
    function cancel(e) {
      if (g && !g.over) { if (g.lifted) drop(g, false); halt(g); g = { over: true }; }
      if (!fw.mine(e).length) { g = null; fw.clear(); }
    }
    list.addEventListener('touchstart', start, { passive: true });
    list.addEventListener('contextmenu', function (e) {
      if (!e.isTrusted || (!g && Date.now() - lastEnd > 700)) return;
      e.preventDefault(); e.stopImmediatePropagation();
    }, true);
  }

  /* Menus and pickers. Their items act on mouseup or on click; whether a tap gets either depends on what
     iOS takes to be clickable. A tap inside a popover is therefore turned into the full press, release and
     click here, and the browser is told not to add its own. A touch that moves scrolls the popover. */
  function initPopoverTouch() {
    var layer = KH.$('#popover-layer'), s = null;
    layer.addEventListener('touchstart', function (e) {
      var p = e.changedTouches[0];
      s = e.touches.length === 1 ? { x: p.clientX, y: p.clientY, target: elementOf(e.target) } : null;
    }, { passive: true });
    layer.addEventListener('touchmove', function (e) {
      var p = e.touches[0];
      if (s && p && Math.hypot(p.clientX - s.x, p.clientY - s.y) > SLOP) s = null;
    }, { passive: true });
    layer.addEventListener('touchcancel', function () { s = null; }, { passive: true });
    layer.addEventListener('touchend', function (e) {
      var t = s; s = null;
      if (!t || !t.target.isConnected || (t.target.closest && t.target.closest('input, textarea, select'))) return;
      if (e.cancelable) e.preventDefault();
      mouse(t.target, 'mousedown', t.x, t.y, { buttons: 1 });
      mouse(t.target, 'mouseup', t.x, t.y);
      mouse(t.target, 'click', t.x, t.y);
    }, { passive: false });
  }

  /* A menu is placed by U.popover inside the window. On a phone the window's edges lie under the status
     bar, the home indicator, the rounded corners and (the layout viewport's lower part) the keyboard:
     the menu is moved once more, into what is really free. */
  var probe = null;
  function freeArea() {
    if (!probe) { probe = h('div', { style: { position: 'fixed', left: '0', top: '0', width: '0', height: '0', visibility: 'hidden', pointerEvents: 'none',
      padding: 'var(--sat) var(--sar) var(--sab) var(--sal)' } }); document.body.appendChild(probe); }
    var cs = getComputedStyle(probe), px = function (v) { return parseFloat(v) || 0; };
    var vv = root.classList.contains('kh-vv') ? window.visualViewport : null;
    var top = vv ? vv.offsetTop : 0, hgt = vv ? vv.height : window.innerHeight;
    return { left: px(cs.paddingLeft) + 8, right: window.innerWidth - px(cs.paddingRight) - 8,
             top: top + px(cs.paddingTop) + 8, bottom: top + hgt - px(cs.paddingBottom) - 8 };
  }
  function initPopoverPlace() {
    var popover = U.popover;
    U.popover = function (anchor, content, opts) {
      var pop = popover(anchor, content, opts);
      if (MB.coarse || MB.compact) requestAnimationFrame(function () { // after U.popover's own correction
        if (!pop.isConnected) return;
        var r = pop.getBoundingClientRect(), a = freeArea();
        var x = Math.max(a.left, Math.min(r.left, a.right - r.width)), y = Math.max(a.top, Math.min(r.top, a.bottom - r.height));
        if (Math.abs(x - r.left) > 0.5) pop.style.left = x + 'px';
        if (Math.abs(y - r.top) > 0.5) pop.style.top = y + 'px';
      });
      return pop;
    };
  }

  function initTouch() {
    initCanvasTouch(); initNavTouch(); initPopoverTouch();
    // The page itself never zooms: iOS WebKit's own pinch events, and two fingers anywhere outside the slide.
    ['gesturestart', 'gesturechange', 'gestureend'].forEach(function (type) {
      document.addEventListener(type, function (e) { e.preventDefault(); }, { passive: false });
    });
    document.addEventListener('touchmove', function (e) { if (e.touches.length > 1 && e.cancelable) e.preventDefault(); }, { passive: false });
    // A message lies on whatever is under it until it fades, and on a small screen that may be a button: a tap puts it away.
    KH.$('#toast-layer').addEventListener('click', function (e) {
      var t = MB.coarse && e.target.closest ? e.target.closest('.toast') : null;
      if (t) t.remove();
    });
  }

  /* On a phone the on-screen keyboard covers the lower half of the page without resizing it: only the
     visual viewport shrinks (and the page may be shifted under it). The app follows the visual viewport, so
     its lower edge is the keyboard's upper edge, and what is being typed into is scrolled into view. The
     slide keeps its zoom while the keyboard is up: fitted into the strip above the keyboard of a phone on
     its side, the text being typed would be too small to read. */
  function initViewport() {
    var vv = window.visualViewport, wasKbd = false, lastH = 0;
    if (!vv) return;
    var caret = function () {
      var s = window.getSelection(); if (!s || !s.rangeCount) return null;
      var rs = s.getRangeAt(0).getClientRects(), r = rs.length ? rs[rs.length - 1] : null;
      return r && (r.width || r.height) ? r : null;
    };
    var reveal = function () {
      if (!root.classList.contains('kh-kbd')) return;
      var ed = T.editing, a = document.activeElement;
      if (!ed) { if (a && a.scrollIntoView && typing()) a.scrollIntoView({ block: 'nearest' }); return; }
      var wrap = KH.$('#canvas-wrap'), wr = wrap.getBoundingClientRect(), r = caret() || ed.getBoundingClientRect(), pad = 14;
      if (r.bottom > wr.bottom - pad) wrap.scrollTop += r.bottom - (wr.bottom - pad);
      else if (r.top < wr.top + pad) wrap.scrollTop -= wr.top + pad - r.top;
      if (r.left < wr.left + pad) wrap.scrollLeft -= wr.left + pad - r.left;
      else if (r.right > wr.right - pad) wrap.scrollLeft += r.right - (wr.right - pad);
    };
    var later = KH.debounce(reveal, 60);
    var apply = function () {
      if (Math.abs(vv.scale - 1) > 0.01) { root.classList.remove('kh-vv', 'kh-kbd'); return; } // the page itself is zoomed: not ours to follow
      var hgt = Math.round(vv.height), kbd = typing() && hgt < root.clientHeight - 100;
      root.style.setProperty('--mb-vh', hgt + 'px');
      root.style.setProperty('--mb-top', Math.max(0, Math.round(vv.offsetTop)) + 'px');
      root.classList.add('kh-vv');
      root.classList.toggle('kh-kbd', kbd);
      if (kbd) later();
      else if (wasKbd || hgt !== lastH) refit();
      wasKbd = kbd; lastH = hgt;
    };
    vv.addEventListener('resize', apply); vv.addEventListener('scroll', apply);
    KH.on('edit-start', later); KH.on('textinput', later); KH.on('selectionchange', later);
    document.addEventListener('focusin', later);
    apply();
  }

  // ================================================================== 2. the compact layout
  var panel, panelHead, panelBody, tools, panelBtn, notesTab, back = null;
  var parked = [], tightParked = [], tight = false, forced = null, seen = null, autoFolded = false;

  /* Move an element elsewhere, leaving a mark where it was; unpark() puts everything back. */
  function park(el, parent, before, list) {
    if (!el || !parent) return;
    var mark = document.createComment('parked');
    el.parentNode.insertBefore(mark, el);
    (list || parked).push({ el: el, mark: mark });
    parent.insertBefore(el, before || null);
  }
  function unpark(list) {
    list = list || parked;
    while (list.length) { var p = list.pop(); if (p.mark.parentNode) p.mark.parentNode.insertBefore(p.el, p.mark); p.mark.remove(); }
  }
  /* A tablet narrower than the regular toolbar: icons without labels (editor.css), and Play joins Save
     at the right, where it stays in sight when the tools in the middle have to scroll. */
  function tighten(on) {
    if (on === tight) return;
    tight = on;
    root.classList.toggle('kh-tight', on);
    var right = KH.$('.tb-right');
    if (on) park(KH.$('#tb-play'), right, right.firstChild, tightParked); else unpark(tightParked);
  }
  function build() {
    var fold = press(h('button', { id: 'mb-panel-fold', title: 'Show or hide this panel' }), function () { MB.setPanel(!MB.panelOpen); });
    fold.innerHTML = KH.icon('chevron');
    panelHead = h('div', { id: 'mb-panel-head' }, fold);
    panelBody = h('div', { id: 'mb-panel-body' });
    panel = h('div', { id: 'mb-panel' }, panelHead, panelBody);
    KH.$('#main').appendChild(panel);
    tools = h('div', { id: 'mb-tools' });
    tools.addEventListener('scroll', more, { passive: true });
    KH.$('.tb-center').addEventListener('scroll', more, { passive: true }); // it scrolls in a narrow tablet's toolbar
    panelBtn = press(h('button', { class: 'tb-btn', id: 'mb-panel-btn', title: 'Show or hide the inspector and the notes' },
      h('span', { class: 'tb-icon', html: KH.icon('panel') }), h('span', { class: 'tb-label' }, 'Inspector')), function () { MB.setPanel(!MB.panelOpen); });
    KH.$('.tb-right').appendChild(panelBtn);
    notesTab = h('button', { class: 'tb-tab', 'data-tab': 'notes' }, 'Notes');
    notesTab.addEventListener('click', function () { tabTapped('notes'); });
    KH.$$('.tb-tab').forEach(function (b) { b.addEventListener('click', function () { tabTapped(b.getAttribute('data-tab')); }); });
    var stage = KH.$('#stage');
    stage.appendChild(press(h('button', { id: 'mb-fit', class: 'mb-pill', title: 'Show the whole slide' }, 'Fit'), function () { C.fit(); }));
    stage.appendChild(press(h('button', { id: 'mb-done', class: 'mb-pill', title: 'Finish editing the text' }, 'Done'), function () { if (T.editing) T.exit(); }));
    KH.on('zoom', function () { root.classList.toggle('kh-zoomed', !C.fitMode); });
    KH.on('edit-start', function () {
      root.classList.add('kh-typing');
      // the keyboard is about to take the lower half of an upright phone: the slide gets the panel's room
      if (MB.compact && !MB.landscape && MB.coarse && MB.panelOpen) { autoFolded = true; panelState(false); }
    });
    KH.on('edit-end', function () {
      root.classList.remove('kh-typing');
      if (autoFolded) { autoFolded = false; if (MB.compact && !MB.landscape) panelState(true); }
    });
  }
  function more() { // the toolbar's tools scroll sideways when they do not fit: fade the side that hides some
    if (!tools) return;
    [tools, KH.$('.tb-center')].forEach(function (el) {
      el.classList.toggle('more-l', el.scrollLeft > 2);
      el.classList.toggle('more-r', el.scrollLeft + el.clientWidth < el.scrollWidth - 2);
    });
  }
  function tabTapped(name) {
    if (!MB.compact) { MB.tab = name; return; }
    // the tab that is showing, tapped again, folds the panel away (upright; on its side the toolbar button does)
    if (name === MB.tab && MB.panelOpen && !MB.landscape) { MB.showTab(name); MB.setPanel(false); return; }
    MB.showTab(name);
    if (!MB.panelOpen) MB.setPanel(true);
  }
  function panelState(open) {
    MB.panelOpen = !!open;
    root.classList.toggle('kh-panel-open', MB.panelOpen);
    panelBtn.classList.toggle('active', MB.panelOpen);
    refit();
  }
  function enter() {
    var tb = KH.$('#toolbar'), right = KH.$('.tb-right'), insp = KH.inspector;
    MB.compact = true;
    root.classList.add('kh-compact');
    if (back) park(back, tb, tb.firstChild);
    tb.insertBefore(tools, right);
    park(KH.$('.tb-left'), tools); park(KH.$('.tb-center'), tools);
    park(KH.$('#tb-play'), right, right.firstChild);
    park(KH.$('#tb-status'), KH.$('#tb-save'));
    park(KH.$('.tb-tabs'), panelHead, panelHead.firstChild);
    KH.$('.tb-tabs').appendChild(notesTab);
    park(KH.$('#inspector'), panelBody); park(KH.$('#notes-pane'), panelBody);
    MB.tab = insp.tab;
    C.fitMargin = 14;
  }
  function leave() {
    MB.compact = false; autoFolded = false;
    root.classList.remove('kh-compact', 'kh-landscape', 'kh-panel-open', 'kh-notes-tab');
    notesTab.remove();
    unpark();
    tools.remove();
    C.fitMargin = 40;
    KH.inspector.setTab(KH.inspector.tab); // the tab that shows is marked again (the Notes tab is gone)
    if (KH.restoreLayout) KH.restoreLayout(); // the remembered column widths and notes height (main.js)
  }
  /* Which layout this window gets. Compact when it is narrower than LIMIT, and on a device whose main
     pointer is the finger also when it is lower: a phone on its side, but not a wide and low window on a
     desktop, where the regular layout works. While something is being typed and only the height changes,
     nothing is decided: that is the on-screen keyboard in a browser that resizes the page for it. */
  MB.layout = function () {
    if (!panel) return;
    var w = window.innerWidth, hh = window.innerHeight;
    var keyboard = !!seen && seen.w === w && seen.h !== hh && typing();
    seen = { w: w, h: hh };
    if (keyboard) return;
    var want = forced != null ? forced : (w < LIMIT || (hh < LIMIT && MB.coarse));
    var land = want && w > hh, turned = land !== MB.landscape;
    if (want) tighten(false); // before the compact layout moves the same button
    if (want !== MB.compact) {
      if (want) enter(); else leave();
      turned = want;
      if (!want) { MB.landscape = false; refit(); }
    }
    if (MB.compact && turned) {
      MB.landscape = land;
      root.classList.toggle('kh-landscape', land);
      autoFolded = false;
      // on its side the slide gets all the room until the panel is asked for; upright the panel is as it was left
      panelState(land ? false : stored('keyhtml.mobile.panel') !== '0');
    }
    if (MB.compact) refit(); else tighten(MB.coarse && w < TIGHT);
    more();
  };
  /* Force the compact layout on or off, or (null) let the window decide again. */
  MB.setCompact = function (on) { forced = on == null ? null : !!on; seen = null; MB.layout(); };
  /* Show or hide the panel that holds the inspector and the notes. */
  MB.setPanel = function (open) {
    if (!MB.compact) return;
    autoFolded = false;
    if (!MB.landscape) stored('keyhtml.mobile.panel', open ? '1' : '0');
    panelState(open);
  };
  MB.togglePanel = function () { MB.setPanel(!MB.panelOpen); };
  /* What the panel shows: 'format', 'animate', 'document' (the inspector's tabs) or 'notes'. */
  MB.showTab = function (name) {
    var notes = name === 'notes';
    MB.tab = name;
    if (!MB.compact) { if (!notes) KH.inspector.setTab(name); return; }
    var was = root.classList.contains('kh-notes-tab');
    root.classList.toggle('kh-notes-tab', notes);
    if (notes) KH.$$('.tb-tab').forEach(function (b) { b.classList.toggle('active', b === notesTab); });
    else if (was || KH.inspector.tab !== name) KH.inspector.setTab(name);
  };

  // ================================================================== 3. the app
  function message(e) { return e && e.message ? e.message : String(e); }
  function invoke(name, arg) { try { return Promise.resolve(B.invoke(name, arg)); } catch (e) { return Promise.reject(e); } }
  function idle() { // resolves when no save and no merge is under way
    return IO.saving || KH.sync.busy ? new Promise(function (r) { setTimeout(r, 50); }).then(idle) : Promise.resolve();
  }
  function saveNow() { return Promise.resolve(IO.save({ quiet: true })).then(idle); }
  /* Write whatever is unsaved and wait until it is in the file. Resolves true when nothing is left unsaved.
     Typed notes and nudges are committed only after a short pause: that pause is not waited for (the app
     may be on its way to the background), nor is the autosave timer. */
  function flush() {
    if (!M.file || !M.deck) return Promise.resolve(true);
    if (T.editing) T.exit();
    if (C.crop) C.exitCrop();
    var top = M.history.stack[M.history.index], plain = function (s) { return s.replace(/\s*\bkh-current\b/g, ''); };
    if (top && plain(M.deck.innerHTML) !== plain(top.html)) M.history.push();
    var again = IO.saving; // a save already under way may have been built before the last change
    return idle().then(function () {
      if (IO.dirty || again || !M.exists) return saveNow();
    }).then(function () { return !IO.dirty && M.exists; });
  }
  var closing = null;
  /* Leave the editor for the app's list of decks: save first, and ask before dropping changes that could
     not be saved. Resolves true when the app has been asked to close the editor. */
  MB.close = function (arg) {
    if (!B) return Promise.resolve(false);
    if (closing) return closing;
    closing = flush().then(function (ok) {
      return ok || U.confirm('Unsaved changes', 'The last changes to this presentation could not be saved. Close it anyway?', 'Close');
    }).then(function (go) {
      closing = null;
      return go ? invoke('close', arg).then(function () { return true; }) : false;
    }).catch(function (e) { closing = null; KH.toast('Could not close: ' + message(e), 'error'); return false; });
    return closing;
  };

  function initApp() {
    var F = B.features || {}, openError = '', sent = '', playing = false;
    var pretty = function (file) { try { return (B.pretty && B.pretty(file)) || file || ''; } catch (e) { return file || ''; } };
    root.classList.add('kh-app');

    // ---- the way back
    back = press(h('button', { class: 'tb-btn', id: 'mb-back', title: 'Save and go back to the list of presentations' },
      h('span', { class: 'mb-chev', html: KH.icon('back') }), h('span', { class: 'mb-back-label' }, 'Decks')), function () { MB.close(); });
    var left = KH.$('.tb-left');
    left.insertBefore(back, left.firstChild);

    // ---- what the app is told
    function report() {
      var st = { file: M.file || '', dirty: !!IO.dirty, autosave: !!IO.autosave }, key = JSON.stringify(st);
      if (key === sent) return;
      sent = key;
      try { B.send('state', st); } catch (e) {}
    }
    var status = IO.status;
    IO.status = function (text) { status(text); report(); };
    KH.on('load', report);

    // ---- what the app tells
    B.onCommand(function (name, arg) {
      try {
        if (name === 'save') flush();                // the app is going to the background
        else if (name === 'saveAndClose') MB.close();
        else if (name === 'notice' && arg) KH.toast(arg.text, arg.kind, arg.ms);
      } catch (e) { console.error('app command ' + name, e); }
    });

    // ---- files: the app's list of decks stands in for the server's file browser
    IO.pathLabel = pretty;
    var openFile = IO.openFile;
    IO.openFile = function (file) { return openFile(file).catch(function (e) { openError = message(e); throw e; }); };
    U.openDialog = function (opts) {
      if (opts && opts.cancelable === false) { invoke('close', openError ? { error: openError } : undefined).catch(function () {}); return; } // no deck to show
      MB.close();
    };
    IO.saveAs = function () { // a name only: the copy goes beside the deck, where its pictures and movies are
      var name = (M.file || 'talk.html').replace(/^.*\//, '');
      return U.prompt('Save a copy as', 'File name. The copy is saved in the same folder as this presentation.', name.replace(/(\.html?)?$/i, ' copy$1')).then(function (v) {
        v = (v || '').trim().replace(/^.*[\/\\]/, '');
        if (!v) return;
        if (!/\.html?$/i.test(v)) v += '.html';
        IO.setFile((M.dir ? M.dir + '/' : '') + v); M.mtime = 0; M.exists = false;
        return IO.save();
      });
    };
    // A web view's own URL scheme may not hand a Blob body to the app: uploads go as plain bytes.
    var api = IO.api;
    IO.api = function (path, body, raw) {
      if (!raw || !window.Blob || !(body instanceof Blob)) return api(path, body, raw);
      var read = body.arrayBuffer ? body.arrayBuffer() : new Promise(function (resolve, reject) {
        var fr = new FileReader();
        fr.onload = function () { resolve(fr.result); }; fr.onerror = function () { reject(fr.error || new Error('could not read the file')); };
        fr.readAsArrayBuffer(body);
      });
      return read.then(function (buf) { return api(path, buf, true); });
    };

    // ---- play, share, export: the app's screens
    IO.play = function (fromStart) {
      if (playing || !M.file) return Promise.resolve();
      playing = true;
      var n = fromStart ? 1 : M.cur + 1;
      // what is played is the file: not played when it could not be written (the save has said why)
      return flush().then(function (ok) { return ok ? invoke('play', { url: IO.deckUrl(), slide: n }) : null; }).then(function (r) {
        playing = false;
        if (r && typeof r.slide === 'number') IO.gotoSlide(r.slide); // back at the slide the show ended on
      }).catch(function (e) { playing = false; KH.toast('Could not play the presentation: ' + message(e), 'error'); });
    };
    IO.playInTab = IO.play; IO.rehearse = IO.play;
    IO.reveal = function () {
      return flush().then(function (ok) { return ok ? invoke('share', { file: M.file }) : null; })
        .catch(function (e) { KH.toast('Could not share: ' + message(e), 'error'); });
    };
    IO.print = function () {
      return flush().then(function (ok) {
        if (!ok) return null;
        IO.status('Exporting PDF…');
        return invoke('exportPdf', { url: IO.deckUrl() + '?print', width: M.W, height: M.H, file: M.file });
      }).then(function (res) {
        IO.status();
        if (res && res.path) KH.toast('Exported ' + pretty(res.path) + (res.size ? ' (' + KH.fmtBytes(res.size) + ')' : ''), 'ok', 5000);
      }).catch(function (e) { IO.status(); KH.toast('PDF export failed: ' + message(e), 'error'); });
    };

    // ---- the menus and the Document tab offer what the app can do
    function adapt(items) {
      var out = [];
      items.forEach(function (it) {
        var id = it.id;
        if (id === 'playTab' || id === 'rehearse' || id === 'rehearseStart' || id === 'importPath' || id === 'tip') return;
        if (id === 'pdf') { if (!F.pdf) return; it.label = 'Export to PDF…'; }
        if (id === 'standalone' && !F.standalone) return;
        if (id === 'reveal') { if (!F.share) return; it.label = 'Share…'; }
        if (id === 'open') { it.label = 'Back to Decks'; delete it.shortcut; }
        out.push(it);
      });
      // no separator first, last, or after another one
      return out.filter(function (it, i) { return !it.sep || (i > 0 && i < out.length - 1 && !out[i - 1].sep); });
    }
    var TB = KH.toolbar, I = KH.inspector, fileMenu = TB.fileMenu, mediaMenu = TB.mediaMenu, docActions = I.docActions;
    TB.fileMenu = function () { return adapt(fileMenu()); };
    TB.mediaMenu = function () { return adapt(mediaMenu()); };
    I.docActions = function () {
      var a = adapt(docActions());
      if (F.share && !a.some(function (x) { return x.id === 'reveal'; })) a.push({ id: 'reveal', label: 'Share…', action: IO.reveal });
      return a;
    };
    I.docInfo = function () { return 'File: ' + (M.file ? pretty(M.file) : '—'); };
  }

  // ================================================================== start
  MB.init = function () {
    C = KH.canvas; IO = KH.io; U = KH.ui; T = KH.text;
    MB.touch = ('ontouchstart' in window) || (navigator.maxTouchPoints || 0) > 0;
    MB.coarse = MB.touch && isCoarse();
    try { var q = new URLSearchParams(location.search).get('compact'); if (q === '1' || q === '0') forced = q === '1'; } catch (e) {}
    if (B) initApp();
    build();
    // the Save button's dot in the compact toolbar: nothing when saved, a color when there is something to save or under way
    var status = IO.status;
    IO.status = function (text) {
      status(text);
      var el = KH.$('#tb-status');
      if (el) el.setAttribute('data-state', text || IO.saving ? 'busy' : IO.dirty ? 'dirty' : 'saved');
    };
    initPopoverPlace();
    if (MB.touch) { root.classList.add('kh-touch'); initTouch(); }
    if (MB.coarse) { root.classList.add('kh-coarse'); initViewport(); }
    window.addEventListener('resize', MB.layout);
    window.addEventListener('orientationchange', function () { setTimeout(MB.layout, 0); });
    MB.layout();
  };
  return MB;
})();
