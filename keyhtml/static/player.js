/* keyhtml player runtime. Embedded in every saved deck; no external dependencies.
   Keys: → ↓ space PgDn: next · ← ↑ PgUp: prev · Home/End · f: fullscreen · o/Esc: overview
         b: black · n: presenter window (notes) · ?: help · digits+Enter: go to slide
   URL: deck.html#7 opens slide 7 · ?presenter presenter view · ?print one page per build of each slide
        ?rehearse slides in this window, presenter view in a second one beside it (the editor's Rehearse)
   The editor's live preview sets window.__khPreview = {slide, step} before this script runs: one slide,
   all builds shown, no input handling (mode 'preview'). */
(function () {
  'use strict';
  if (window.__khPlayer) return;
  var deck = document.querySelector('.kh-deck');
  if (!deck) return;
  window.__khPlayer = true;

  var W = parseInt(deck.getAttribute('data-width'), 10) || 1920;
  var H = parseInt(deck.getAttribute('data-height'), 10) || 1080;
  var params = new URLSearchParams(location.search);
  var preview = window.__khPreview || null;
  var mode = params.has('print') ? 'print' : params.has('presenter') ? 'presenter' : preview ? 'preview' : 'play';
  var rehearse = mode === 'play' && params.has('rehearse'), loadId = Date.now();
  var allSlides = Array.prototype.slice.call(deck.querySelectorAll('.kh-slide'));
  var slides = (mode === 'print' || mode === 'preview') ? allSlides : allSlides.filter(function (s) { return !s.hasAttribute('data-skip'); });
  if (!slides.length) slides = allSlides;
  var cur = 0, step = 0;
  var presenterWin = null, overviewEl = null, blackEl = null, helpEl = null, numEl = null;
  var digitBuffer = '', digitTimer = null, cursorTimer = null;

  function $(sel, root) { return (root || document).querySelector(sel); }
  function el(tag, cls, html) { var e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; }

  // ---- builds -------------------------------------------------------------
  /* data-build="n": the object appears on the n-th click. data-build-out="m": it disappears on the
     m-th click (with no data-build it is there from the start). */
  function buildEls(slide) {
    return Array.prototype.slice.call(slide.querySelectorAll('.kh-el[data-build],.kh-el[data-build-out]')).filter(function (e) {
      return (parseInt(e.getAttribute('data-build'), 10) || 0) > 0 || (parseInt(e.getAttribute('data-build-out'), 10) || 0) > 0;
    });
  }
  function unitHidden(u, s) { return u.step > s || (u.out > 0 && s >= u.out); }
  /* Per-bullet builds: a box with data-build-items="1" reveals one item per step, the first built
     item at step data-build. data-build-from="k" keeps items 1..k-1 always visible. Items are the
     top-level <li>s of the box, or its block children (lines) when it has no list. */
  function buildItems(e) {
    var body = e.querySelector(':scope > .kh-body'); if (!body) return [];
    var lis = Array.prototype.filter.call(body.querySelectorAll('li'), function (li) { return !li.parentElement.closest('li'); });
    if (lis.length) return lis;
    return Array.prototype.filter.call(body.children, function (c) { return !/^(BR|STYLE|SCRIPT)$/.test(c.tagName); });
  }
  function buildUnits(slide) {
    var out = [];
    buildEls(slide).forEach(function (e) {
      var b = parseInt(e.getAttribute('data-build'), 10) || 0;
      var items = e.getAttribute('data-build-items') === '1' ? buildItems(e) : [];
      if (!items.length) { out.push({ node: e, step: b, out: parseInt(e.getAttribute('data-build-out'), 10) || 0 }); return; }
      var from = Math.max(1, parseInt(e.getAttribute('data-build-from'), 10) || 1);
      items.forEach(function (it, i) { if (i >= from - 1) out.push({ node: it, step: b + i - (from - 1) }); });
    });
    return out;
  }
  function maxStep(slide) {
    var m = 0;
    buildUnits(slide).forEach(function (u) { m = Math.max(m, u.step, u.out || 0); });
    // a movie with data-play-step="n" starts on the n-th click
    Array.prototype.forEach.call(slide.querySelectorAll('video[data-play-step],audio[data-play-step]'), function (v) { m = Math.max(m, playStep(v)); });
    Array.prototype.forEach.call(slide.querySelectorAll('.kh-el[data-motion]'), function (e) { motionSegs(e).forEach(function (g) { m = Math.max(m, g.step); }); });
    return m;
  }
  function applyBuilds(slide, s, animate) {
    buildUnits(slide).forEach(function (u) {
      var e = u.node;
      var hidden = unitHidden(u, s);
      var was = e.classList.contains('kh-hidden');
      e.classList.toggle('kh-hidden', hidden);
      e.classList.remove('kh-build-in');
      if (animate && was && !hidden) { void e.offsetWidth; e.classList.add('kh-build-in'); }
    });
  }

  // ---- media ----------------------------------------------------------------
  function playStep(v) { return parseInt(v.getAttribute('data-play-step'), 10) || 0; }
  /* Where a movie rests and starts. Never exactly 0: without a seek a browser may show a frame from
     before the movie's start (files with an edit list), and that would be its "first frame". */
  function startTime(v) { return parseFloat(v.getAttribute('data-start')) || 0.001; }
  /* data-end (seconds) trims the movie: it stops there, or goes back to its start when it loops. */
  function endTime(v) { var e = parseFloat(v.getAttribute('data-end')); return e > 0 ? e : 0; }
  function trimmed(v) { return endTime(v) > 0 || (v.hasAttribute('loop') && v.hasAttribute('data-start')); }
  function vplay(v) { // play; from the start when the movie stands at its end
    var e = endTime(v);
    if (e && v.currentTime >= e - 0.05) { try { v.currentTime = startTime(v); } catch (err) {} }
    var p = v.play(); if (p && p.catch) p.catch(function () {});
  }
  function watchTrim(v) {
    if (v.__khTrim) return; v.__khTrim = true;
    var tick = function () {
      if (v.paused || v.ended) return;
      var e = endTime(v), loop = v.hasAttribute('loop');
      if (!e && loop && v.duration) e = v.duration - 0.06; // loop back to data-start, not to 0
      if (e && v.currentTime >= e && !v.__khHeld) {
        if (loop) { try { v.currentTime = startTime(v); } catch (err) {} }
        else { v.pause(); try { v.currentTime = e; } catch (err) {} return; }
      }
      requestAnimationFrame(tick);
    };
    v.addEventListener('play', function () { if (trimmed(v)) requestAnimationFrame(tick); });
  }
  /* At rest a movie shows its poster frame (data-poster, seconds) if it has one, else its start. */
  function rest(v) {
    var p = parseFloat(v.getAttribute('data-poster'));
    try { v.currentTime = p >= 0 ? Math.max(p, 0.001) : startTime(v); } catch (e) {}
  }
  function mediaIn(slide) {
    if (mode !== 'play') return;
    Array.prototype.forEach.call(slide.querySelectorAll('video,audio'), function (v) {
      var box = v.closest('.kh-el');
      if (box && box.classList.contains('kh-hidden')) { v.pause(); return; }
      if (v.hasAttribute('data-autoplay') && !v.__khPlayed && step >= playStep(v)) {
        v.__khPlayed = true;
        try { v.currentTime = startTime(v); } catch (e) {}
        var p = v.play();
        // a browser refuses to start a movie with sound before the first key or click: play it muted then
        if (p && p.catch) p.catch(function () { v.muted = true; var q = v.play(); if (q && q.catch) q.catch(function () {}); });
      }
    });
  }
  function mediaOut(slide) {
    Array.prototype.forEach.call(slide.querySelectorAll('video,audio'), function (v) {
      v.pause(); v.__khPlayed = false;
      rest(v);
    });
  }
  function restWhenLoaded(v) {
    var first = function () { if (v.paused && !v.__khPlayed) rest(v); v.__khRested = true; };
    if (v.readyState >= 1) first(); else v.addEventListener('loadedmetadata', first);
  }
  Array.prototype.forEach.call(deck.querySelectorAll('video'), restWhenLoaded);
  Array.prototype.forEach.call(deck.querySelectorAll('video,audio'), watchTrim);
  if (mode === 'play') {
    Array.prototype.forEach.call(deck.querySelectorAll('video'), function (v) {
      v.addEventListener('click', function (ev) {
        if (v.hasAttribute('controls')) return;
        ev.stopPropagation();
        if (v.paused) vplay(v); else v.pause();
      });
    });
  } else {
    Array.prototype.forEach.call(deck.querySelectorAll('video,audio'), function (v) { v.muted = true; v.removeAttribute('autoplay'); });
  }

  // ---- movie controls on hover: play / pause and a scrubber, laid over the movie under the pointer
  var vbar = null, vcur = null;
  function vfmt(t) { t = Math.max(0, Math.floor((t || 0) + 0.05)); return Math.floor(t / 60) + ':' + ('0' + (t % 60)).slice(-2); }
  function vbarHide() { vcur = null; if (vbar) vbar.classList.remove('kh-on'); }
  function setupVideoBar() {
    vbar = el('div', '', '<button type="button"></button><input type="range" min="0" max="1000" step="1" value="0"><span></span>');
    vbar.id = 'kh-vbar'; document.body.appendChild(vbar);
    var btn = vbar.children[0], rng = vbar.children[1], lab = vbar.children[2], drag = false, resume = false;
    // while the slider is held the movie stands still on the chosen frame; it plays on when released
    function hold() { drag = true; resume = !!vcur && !vcur.paused; if (resume) vcur.pause(); }
    function release() {
      if (!drag) return;
      drag = false; rng.blur();
      if (resume && vcur) vplay(vcur);
      resume = false; sync();
    }
    // the scrubber spans the trimmed part of the movie (data-start .. data-end)
    function span() {
      var lo = parseFloat(vcur.getAttribute('data-start')) || 0, hi = endTime(vcur) || vcur.duration || 0;
      if (!(hi > lo)) { lo = 0; hi = vcur.duration || 0; }
      return [lo, hi];
    }
    function sync() {
      if (!vcur) return;
      var sp = span(), len = sp[1] - sp[0], t = Math.min(Math.max(vcur.currentTime - sp[0], 0), len || 0);
      btn.textContent = (vcur.paused && !resume) ? '\u25B6' : '\u275A\u275A';
      if (!drag) rng.value = len ? Math.round(t / len * 1000) : 0;
      lab.textContent = vfmt(t) + ' / ' + vfmt(len);
    }
    btn.addEventListener('click', function () {
      if (!vcur) return;
      if (vcur.paused) vplay(vcur); else vcur.pause();
      btn.blur(); sync();
    });
    rng.addEventListener('input', function () { if (vcur && vcur.duration) { var sp = span(); vcur.currentTime = Math.max(sp[0] + rng.value / 1000 * (sp[1] - sp[0]), 0.001); } sync(); });
    rng.addEventListener('pointerdown', hold);
    rng.addEventListener('change', release);
    document.addEventListener('pointerup', release);
    setInterval(sync, 200);
    // Shown only once the pointer really moves: a browser also sends "mousemove" when a page opens, or
    // changes, under a pointer that is at rest. Hidden again after 2.5 s without movement.
    var mx = null, my = null, idle = 0;
    document.addEventListener('mousemove', function (e) {
      var still = mx === null || (Math.abs(e.screenX - mx) < 2 && Math.abs(e.screenY - my) < 2);
      if (mx === null || !still) { mx = e.screenX; my = e.screenY; }
      if (still) return;
      clearTimeout(idle);
      idle = setTimeout(function hide() { if (drag || vbar.matches(':hover')) idle = setTimeout(hide, 1000); else vbarHide(); }, 2500);
      if (drag || vbar.contains(e.target)) return;
      var hit = null, rect = null;
      if (!overviewOpen()) Array.prototype.forEach.call(slides[cur].querySelectorAll('video'), function (v) {
        var box = v.closest('.kh-el') || v;
        if (box.classList.contains('kh-hidden') || box.classList.contains('kh-wait') || box.classList.contains('kh-gone')) return;
        var r = box.getBoundingClientRect();
        if (e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom) { hit = v; rect = r; }
      });
      if (!hit) { vbarHide(); return; }
      vcur = hit;
      var l = Math.max(rect.left, 0), rr = Math.min(rect.right, window.innerWidth), wd = Math.max(160, (rr - l) * 0.8); // 80% of the movie, centered
      vbar.style.left = ((l + rr - wd) / 2) + 'px'; vbar.style.width = wd + 'px';
      vbar.style.top = (Math.min(rect.bottom, window.innerHeight) - 48) + 'px';
      vbar.classList.add('kh-on'); sync();
    });
  }

  // ---- timed builds and motion -------------------------------------------------
  /* Once an object's build step is reached (the slide's arrival for objects without a build):
     data-at="s" keeps it hidden for another s seconds, data-until="s" hides it again s seconds in,
     data-motion="dx|dy|scale|duration|delay" (px, px, factor, s, s) moves and scales it. Going
     backwards, and outside play mode, objects are shown in their end state. */
  var tl = { timers: [] };
  function tlEls(slide) { return Array.prototype.slice.call(slide.querySelectorAll('.kh-el[data-at],.kh-el[data-until],.kh-el[data-motion]')); }
  function tlReset(e) {
    e.classList.remove('kh-wait', 'kh-gone', 'kh-timed-in');
    motionCancel(e);
  }
  function tlClear(slide) { tl.timers.forEach(clearTimeout); tl.timers = []; if (slide) tlEls(slide).forEach(tlReset); }
  function tlStart(e, play) {
    var at = parseFloat(e.getAttribute('data-at')) || 0, until = parseFloat(e.getAttribute('data-until')) || 0;
    e.classList.remove('kh-wait', 'kh-gone', 'kh-timed-in');
    if (!play) e.classList.toggle('kh-gone', until > 0);
    else {
      if (at > 0) {
        e.classList.add('kh-wait');
        tl.timers.push(setTimeout(function () { e.classList.remove('kh-wait'); e.classList.add('kh-timed-in'); }, at * 1000));
      }
      if (until > 0) tl.timers.push(setTimeout(function () { e.classList.add('kh-gone'); }, until * 1000));
    }
  }
  /* data-motion="dx|dy|scale|duration|delay|rotate|step": the object glides, resizes and turns by itself.
     Several moves are separated by ";": each starts from where the one before ended, on click `step` (with
     the object when 0 or left out; data-motion-step gives the first move's click). */
  function motionSegs(e) {
    var b = parseInt(e.getAttribute('data-build'), 10) || 0, first = parseInt(e.getAttribute('data-motion-step'), 10) || 0, at = b;
    return (e.getAttribute('data-motion') || '').split(';').filter(function (t) { return t.trim(); }).map(function (t, i) {
      var m = t.split('|').map(parseFloat);
      at = Math.max(at, m[6] > 0 ? m[6] : (i === 0 ? first : 0)); // never before the object, nor before the move it follows
      return { dx: m[0] || 0, dy: m[1] || 0, sc: m[2] > 0 ? m[2] : 1, dur: m[3] > 0 ? m[3] : 1, delay: m[4] || 0, rot: m[5] || 0, step: at };
    });
  }
  function motionState(e, segs, n) { // the transform after the first n moves
    var x = 0, y = 0, r = 0, k = 1;
    for (var i = 0; i < n; i++) { x += segs[i].dx; y += segs[i].dy; r += segs[i].rot; k *= segs[i].sc; }
    return 'translate(' + x + 'px,' + y + 'px) ' + (e.style.transform || '') + ' rotate(' + r + 'deg) scale(' + k + ')';
  }
  function motionCancel(e) {
    (e.__khMotions || []).forEach(function (a) { try { a.cancel(); } catch (err) {} });
    e.__khMotions = null;
  }
  function motionRun(e, from, to, ms, delay) {
    (e.__khMotions = e.__khMotions || []).push(e.animate([{ transform: from }, { transform: to }], { duration: ms, delay: delay, fill: 'forwards', easing: 'ease-in-out' }));
  }
  function motion(e, same, prevStep, s, play) {
    if (!e.animate) return;
    var segs = motionSegs(e), count = function (n) { return segs.filter(function (g) { return g.step <= n; }).length; };
    var now = count(s), before = same ? count(prevStep) : 0;
    if (!same || s < prevStep || !play) { // arriving, stepping back, or not presenting: straight to the state of this step
      motionCancel(e);
      if (!(play && !same)) { if (now) motionRun(e, motionState(e, segs, now), motionState(e, segs, now), 0, 0); return; }
      before = 0;
    }
    for (var k = before; k < now; k++) motionRun(e, motionState(e, segs, k), motionState(e, segs, k + 1), segs[k].dur * 1000, segs[k].delay * 1000);
  }
  function timeline(slide, same, prevStep, s, dir) {
    if (mode === 'print') return;
    if (!same) tlClear(slide);
    var play = mode === 'play' && dir >= 0;
    tlEls(slide).forEach(function (e) {
      var b = parseInt(e.getAttribute('data-build'), 10) || 0;
      if (b > s) { tlReset(e); return; }
      if (!same || prevStep < b) tlStart(e, play);
      if (e.hasAttribute('data-motion')) motion(e, same, prevStep, s, play);
    });
  }

  // ---- print ------------------------------------------------------------------
  /* ?print lays the deck out for a printer or a PDF: one page per stage of each slide's builds, in the
     order a talk shows them. A slide with two reveals makes three pages: the slide as it arrives, then
     one page per click. Within a click, each timed change (data-at, data-until) and each move that has
     ended (data-motion) is a stage of its own. A stage that looks like the one before it, such as a
     click that only starts a movie, gets no page. The slide is its own first page; the others are
     copies of it. */
  var copies = []; // [copy, slide] of every page that is a copy
  function msOf(sec) { return Math.round(sec * 1000); } // whole milliseconds: 0.1 + 0.2 s is the same moment as 0.3 s
  function moveEnd(g) { return msOf(Math.max(0, g.delay) + g.dur); }
  function stageTimes(slide, s) { // the moments (ms after click s) at which the slide changes by itself
    var ts = [0];
    tlEls(slide).forEach(function (e) {
      if ((parseInt(e.getAttribute('data-build'), 10) || 0) === s) {
        ['data-at', 'data-until'].forEach(function (a) { var x = parseFloat(e.getAttribute(a)) || 0; if (x > 0) ts.push(msOf(x)); });
      }
      if (e.hasAttribute('data-motion')) motionSegs(e).forEach(function (g) { if (g.step === s) ts.push(moveEnd(g)); });
    });
    return ts.sort(function (a, b) { return a - b; }).filter(function (x, i) { return !i || x !== ts[i - 1]; });
  }
  /* What `page` (a slide or a copy of one) shows t ms after click s, as a string that differs
     whenever the picture does; with `apply` the page is also put in that state. */
  function stage(page, s, t, apply) {
    var sig = [], off = [];
    buildUnits(page).forEach(function (u) {
      var hidden = unitHidden(u, s);
      if (hidden) off.push(u.node);
      sig.push(hidden ? 'h' : 's');
      if (apply) { u.node.classList.remove('kh-build-in'); u.node.classList.toggle('kh-hidden', hidden); }
    });
    tlEls(page).forEach(function (e) {
      var b = parseInt(e.getAttribute('data-build'), 10) || 0;
      var at = parseFloat(e.getAttribute('data-at')) || 0, until = parseFloat(e.getAttribute('data-until')) || 0;
      // its timers start on the click that brings the object; a later click finds them run out
      var wait = b === s && msOf(at) > t, gone = until > 0 && (b < s || (b === s && msOf(until) <= t));
      var segs = e.hasAttribute('data-motion') ? motionSegs(e) : [];
      var moved = segs.filter(function (g) { return g.step < s || (g.step === s && moveEnd(g) <= t); }).length;
      sig.push(wait || gone || off.indexOf(e) >= 0 ? 'h' : 's' + moved);
      if (!apply) return;
      e.classList.remove('kh-timed-in'); e.classList.toggle('kh-wait', wait); e.classList.toggle('kh-gone', gone);
      if (moved) e.style.transform = motionState(e, segs, moved);
    });
    return sig.join(' ');
  }
  function layoutPrint() {
    // the page is the slide: the deck's own size, not the 1920 × 1080 of the style sheet
    var css = el('style');
    css.textContent = '@page{size:' + W + 'px ' + H + 'px;margin:0}body.kh-print .kh-deck{width:' + W + 'px}' +
      'body.kh-print .kh-slide{width:' + W + 'px;height:' + H + 'px}';
    document.head.appendChild(css);
    document.body.classList.add('kh-print');
    slides.forEach(function (slide) { slide.classList.add('kh-current'); });
    assertWraps();
    slides.forEach(function (slide) {
      var stages = [], last = null, after = slide.nextSibling;
      for (var s = 0, n = maxStep(slide); s <= n; s++) {
        stageTimes(slide, s).forEach(function (t) {
          var sig = stage(slide, s, t, false);
          if (sig !== last) stages.push([s, t]);
          last = sig;
        });
      }
      var shown = Array.prototype.map.call(slide.querySelectorAll('video'), function (v) {
        return v.parentNode.classList.contains('kh-video') ? { v: v, all: [v], since: 0, state: 0 } : null;
      });
      stages.slice(1).forEach(function (st) {
        var page = slide.cloneNode(true);
        stage(page, st[0], st[1], true);
        Array.prototype.forEach.call(page.querySelectorAll('video,audio'), function (v) { v.muted = true; });
        Array.prototype.forEach.call(page.querySelectorAll('video'), function (v, i) { restWhenLoaded(v); if (shown[i]) shown[i].all.push(v); });
        slide.parentNode.insertBefore(page, after);
        copies.push([page, slide]);
      });
      stage(slide, 0, 0, true);
      shown.forEach(function (m) { if (m) movies.push(m); });
    });
    window.addEventListener('beforeprint', copyCanvases);
    var t0 = Date.now(), timer = setInterval(function () { if (!stills() || Date.now() - t0 > 20000) clearInterval(timer); }, 50);
  }
  /* A movie placed with the editor prints as a still of its rest frame: one picture, shared by all the
     pages of its slide, so that a PDF holds the frame once and not once per page. The movie stays on its
     slide, hidden. A movie whose frame cannot be read (it comes from another site, or the deck was
     opened as a file://) prints itself on every page instead. */
  var movies = []; // { v: a slide's movie, all: it and its copies, since: when it was first seen at rest, state: 0 waiting, 1 being drawn, 2 done }
  function viable(v) { return !v.error && !!(v.getAttribute('src') || v.querySelector('source')); }
  function atRest(v) { return !!v.__khRested && !v.seeking && v.readyState >= 2; }
  function still(m) {
    var c = el('canvas');
    m.state = 1;
    try {
      c.width = m.v.videoWidth; c.height = m.v.videoHeight;
      c.getContext('2d').drawImage(m.v, 0, 0);
      c.toBlob(function (blob) {
        m.state = 2;
        if (!blob) return;
        var url = URL.createObjectURL(blob);
        m.all.forEach(function (v) {
          if (!v.parentNode) return;
          var img = el('img', 'kh-still');
          img.alt = ''; img.src = url;
          v.parentNode.insertBefore(img, v);
          if (v === m.v) { v.style.display = 'none'; return; }
          v.removeAttribute('src'); v.innerHTML = ''; v.load(); v.remove(); // a copy: let go of the file
        });
      }, 'image/png');
    } catch (e) { m.state = 2; }
  }
  function stills() { // makes the stills that can be made; true while one is yet to come
    var more = false;
    movies.forEach(function (m) {
      if (m.state === 2 || !viable(m.v)) return;
      more = true;
      if (m.state) return;
      if (!atRest(m.v)) { m.since = 0; return; }
      if (!m.v.videoWidth) { m.state = 2; return; } // sound only
      if (!m.since) m.since = Date.now();
      else if (Date.now() - m.since >= 60) still(m); // the frame it came to rest on, not one on the way there
    });
    return more;
  }
  /* A copy of a slide does not get what a script has drawn on the slide's canvases: draw it over. */
  function copyCanvases() {
    copies.forEach(function (c) {
      var from = c[1].querySelectorAll('canvas');
      Array.prototype.forEach.call(c[0].querySelectorAll('canvas'), function (to, i) {
        try {
          if (to.width !== from[i].width) to.width = from[i].width;
          if (to.height !== from[i].height) to.height = from[i].height;
          var g = to.getContext('2d');
          g.save(); g.setTransform(1, 0, 0, 1, 0, 0); g.globalCompositeOperation = 'copy'; g.drawImage(from[i], 0, 0); g.restore();
        } catch (e) {}
      });
    });
  }
  /* For printing with nobody watching (the desktop app's Export to PDF): resolves when the pages are
     ready, that is fonts and pictures loaded and every movie a still, or on its rest frame. Whatever
     has not got there after `ms` (10 s) is printed as it is. */
  function printReady(ms) {
    var t0 = Date.now();
    function busy() {
      return stills() || Array.prototype.some.call(document.images, function (i) { return !i.complete; }) ||
        Array.prototype.some.call(deck.querySelectorAll('video'), function (v) { return v.style.display !== 'none' && viable(v) && !atRest(v); });
    }
    function wait() {
      if (busy() && Date.now() - t0 < (ms || 10000)) return new Promise(function (r) { setTimeout(r, 50); }).then(wait);
      copyCanvases();
    }
    return Promise.resolve(document.fonts && document.fonts.ready).then(wait);
  }

  // ---- imported section decks: keep their wrapper's show/hide classes in sync ----
  var wraps = Array.prototype.slice.call(deck.querySelectorAll('[data-kh-wrap]'));
  var asserting = false;
  function assertWraps() {
    if (!wraps.length || asserting) return;
    asserting = true;
    wraps.forEach(function (w) {
      var s = w.closest('.kh-slide');
      var on = !!(s && (s.classList.contains('kh-current') || mode === 'print'));
      w.classList.toggle('on', on); w.classList.toggle('active', on);
    });
    asserting = false;
  }
  if (wraps.length && window.MutationObserver) {
    new MutationObserver(function () { assertWraps(); }).observe(deck, { attributes: true, attributeFilter: ['class'], subtree: true });
  }

  // ---- Magic Move -------------------------------------------------------------
  /* Transition "magic": objects present on both slides move, resize, rotate and fade from their old
     state to the new one; everything else cross-fades. Objects are paired by a shared data-link id
     (set in the editor; kept by duplicating a slide or copy-pasting an object); objects left over
     are paired by content (same image, movie, equation or text). data-link="none" keeps an object
     out. Only top-level objects take part (a group moves as one). */
  var mm = null;
  function transOf(slide) { return slide.getAttribute('data-transition') || deck.getAttribute('data-transition') || 'none'; }
  function magicDur(slide) {
    var d = parseFloat(slide.getAttribute('data-transition-duration') || deck.getAttribute('data-transition-duration'));
    return (d > 0 ? d : 1.5) * 1000;
  }
  function magicEls(slide) {
    return Array.prototype.filter.call(slide.children, function (e) { return e.classList.contains('kh-el') && !e.classList.contains('kh-hidden'); });
  }
  function magicSig(e) {
    var m = e.querySelector('img,video,audio');
    return e.className.replace(/\bkh-(el|hidden|build-in)\b/g, '').replace(/\s+/g, ' ').trim() + '|' +
      (m ? m.getAttribute('src') : e.getAttribute('data-tex') || (e.textContent || '').replace(/\s+/g, ' ').trim());
  }
  function magicPairs(a, b) {
    var A = magicEls(a), B = magicEls(b), usedA = [], usedB = [], pairs = [];
    function link(e) { return e.getAttribute('data-link') || ''; }
    function pair(test) {
      B.forEach(function (y, j) {
        if (usedB[j] || link(y) === 'none') return;
        for (var i = 0; i < A.length; i++) {
          if (!usedA[i] && link(A[i]) !== 'none' && test(A[i], y)) { usedA[i] = usedB[j] = true; pairs.push([A[i], y]); return; }
        }
      });
    }
    pair(function (x, y) { return link(y) && link(x) === link(y); });
    var sigA = A.map(magicSig);
    pair(function (x, y) { return sigA[A.indexOf(x)] === magicSig(y); });
    return { pairs: pairs, restA: A.filter(function (e, i) { return !usedA[i]; }), restB: B.filter(function (e, j) { return !usedB[j]; }) };
  }
  function magicGeom(e) {
    var m = /rotate\((-?[\d.]+)deg\)/.exec(e.style.transform || '');
    return { x: e.offsetLeft, y: e.offsetTop, w: e.offsetWidth || 1, h: e.offsetHeight || 1, r: m ? parseFloat(m[1]) : 0, o: getComputedStyle(e).opacity };
  }
  function startMagic(from, to, dur) {
    var m = magicPairs(from, to), opt = { duration: dur, easing: 'cubic-bezier(.45,0,.25,1)', fill: 'both' };
    var cs = getComputedStyle(to), bg = el('div', 'kh-mm-bg');
    ['backgroundColor', 'backgroundImage', 'backgroundSize', 'backgroundPosition', 'backgroundRepeat'].forEach(function (k) { bg.style[k] = cs[k]; });
    mm = { to: to, bg: bg, anims: [], hidden: [] };
    // measure everything before changing anything
    var geo = m.pairs.map(function (p) { return [magicGeom(p[0]), magicGeom(p[1])]; });
    var inO = m.restB.map(function (e) { return getComputedStyle(e).opacity; }), outO = m.restA.map(function (e) { return getComputedStyle(e).opacity; });
    to.insertBefore(bg, to.firstChild);
    to.classList.add('kh-mm');
    mm.anims.push(bg.animate([{ opacity: 0 }, { opacity: 1 }], opt));
    m.pairs.forEach(function (p, i) {
      var f = geo[i][0], t = geo[i][1];
      var dx = f.x + f.w / 2 - (t.x + t.w / 2), dy = f.y + f.h / 2 - (t.y + t.h / 2);
      p[0].style.visibility = 'hidden'; mm.hidden.push(p[0]);
      mm.anims.push(p[1].animate([
        { transform: 'translate(' + dx + 'px,' + dy + 'px) rotate(' + f.r + 'deg) scale(' + f.w / t.w + ',' + f.h / t.h + ')', opacity: f.o },
        { transform: 'translate(0px,0px) rotate(' + t.r + 'deg) scale(1,1)', opacity: t.o }], opt));
    });
    m.restB.forEach(function (e, i) { mm.anims.push(e.animate([{ opacity: 0 }, { opacity: inO[i] }], opt)); });
    m.restA.forEach(function (e, i) { mm.anims.push(e.animate([{ opacity: outO[i] }, { opacity: 0 }], opt)); });
  }
  function endMagic() {
    if (!mm) return;
    mm.anims.forEach(function (a) { try { a.cancel(); } catch (e) {} });
    mm.hidden.forEach(function (e) { e.style.visibility = ''; });
    mm.bg.remove(); mm.to.classList.remove('kh-mm');
    mm = null;
  }

  // ---- navigation -----------------------------------------------------------
  var transTimer = null;
  function show(n, s, dir, silent) {
    n = Math.max(0, Math.min(slides.length - 1, n | 0));
    var slide = slides[n], prevSlide = slides[cur];
    var same = (n === cur && slide.classList.contains('kh-current'));
    if (s == null) s = 0;
    s = Math.max(0, Math.min(maxStep(slide), s | 0));
    var magic = 0;
    if (!same) {
      endMagic();
      var trans = transOf(slide);
      if (dir < 0 && prevSlide) { // going back: a Magic Move plays in reverse, into the slide it came from
        if (n === cur - 1 && transOf(prevSlide) === 'magic') trans = 'magic';
        else if (trans === 'magic') trans = 'none';
      }
      if (dir === 0 || mode !== 'play') trans = 'none';
      if (trans === 'magic' && (!prevSlide || prevSlide === slide || !slide.animate)) trans = 'none';
      if (trans === 'magic') magic = magicDur(dir < 0 ? prevSlide : slide);
      allSlides.forEach(function (x) { x.classList.remove('kh-leaving', 'kh-enter'); });
      deck.setAttribute('data-kh-trans', trans);
      deck.classList.toggle('kh-back', dir < 0);
      if (prevSlide && prevSlide !== slide) {
        mediaOut(prevSlide); tlClear(prevSlide); vbarHide();
        prevSlide.classList.remove('kh-current');
        if (trans !== 'none') prevSlide.classList.add('kh-leaving');
      }
      slide.classList.add('kh-current');
      assertWraps();
      if (trans !== 'none') slide.classList.add('kh-enter');
      clearTimeout(transTimer);
      transTimer = setTimeout(function () { endMagic(); allSlides.forEach(function (x) { x.classList.remove('kh-leaving', 'kh-enter'); }); }, magic ? magic + 60 : 700);
    }
    var animate = same && s > step;
    var prevIndex = cur, prevStep = step;
    cur = n; step = s;
    applyBuilds(slide, s, animate);
    if (magic) startMagic(prevSlide, slide, magic);
    timeline(slide, same, prevStep, s, dir);
    mediaIn(slide);
    updateHash(); updateNum();
    if (!silent) notifyPresenter();
    if (mode === 'presenter') updatePresenter();
    hook('kh:slide', { index: cur, step: step, slide: slide, keep: same, from: prevIndex, fromStep: prevStep, mode: mode });
  }
  /* Hooks for custom deck scripts: 'kh:next'/'kh:prev' are cancelable (preventDefault()
     to handle the keypress yourself, e.g. a JS-driven build); 'kh:slide' fires after a change. */
  function hook(name, detail, cancelable) {
    var ev = new CustomEvent(name, { detail: detail, cancelable: !!cancelable });
    document.dispatchEvent(ev);
    return !ev.defaultPrevented;
  }
  function next() {
    var slide = slides[cur];
    if (!hook('kh:next', { index: cur, step: step, slide: slide }, true)) return;
    if (step < maxStep(slide)) show(cur, step + 1, 1);
    else if (cur < slides.length - 1) show(cur + 1, 0, 1);
  }
  function prev() {
    if (!hook('kh:prev', { index: cur, step: step, slide: slides[cur] }, true)) return;
    if (step > 0) show(cur, step - 1, -1);
    else if (cur > 0) show(cur - 1, maxStep(slides[cur - 1]), -1);
  }
  function updateHash() {
    if (mode === 'preview') return;
    var h = '#' + (cur + 1);
    if (location.hash !== h) { try { history.replaceState(null, '', h); } catch (e) { location.hash = h; } }
  }
  function slideFromHash() {
    var m = /^#(\d+)/.exec(location.hash || '');
    return m ? Math.max(0, Math.min(slides.length - 1, parseInt(m[1], 10) - 1)) : 0;
  }
  function updateNum() {
    if (!numEl) return;
    numEl.textContent = (cur + 1) + ' / ' + slides.length;
  }

  // ---- layout ---------------------------------------------------------------
  function fitInto(container, node, pad) {
    var cw = container.clientWidth - (pad || 0) * 2, ch = container.clientHeight - (pad || 0) * 2;
    var s = Math.min(cw / W, ch / H);
    node.style.transform = 'scale(' + s + ')';
    node.style.left = Math.round((container.clientWidth - W * s) / 2) + 'px';
    node.style.top = Math.round((container.clientHeight - H * s) / 2) + 'px';
    node.style.width = W + 'px'; node.style.height = H + 'px';
  }
  function layout() {
    if (mode === 'play') {
      var s = Math.min(window.innerWidth / W, window.innerHeight / H);
      deck.style.transform = 'scale(' + s + ')';
      deck.style.left = Math.round((window.innerWidth - W * s) / 2) + 'px';
      deck.style.top = Math.round((window.innerHeight - H * s) / 2) + 'px';
    } else if (mode === 'presenter') {
      layoutPresenter();
    } else if (mode === 'preview') {
      deck.style.transform = 'none'; deck.style.left = '0'; deck.style.top = '0';
    }
  }

  // ---- fullscreen / black / help -------------------------------------------
  function toggleFullscreen() {
    var top = null;
    if (window.top !== window) try { top = window.top.document; } catch (e) {}
    if (top && top.fullscreenElement) { top.exitFullscreen(); return; } // playing inside the editor: f ends the show
    var d = document.documentElement;
    if (!document.fullscreenElement && !document.webkitFullscreenElement) {
      if (d.requestFullscreen) d.requestFullscreen(); else if (d.webkitRequestFullscreen) d.webkitRequestFullscreen();
    } else {
      if (document.exitFullscreen) document.exitFullscreen(); else if (document.webkitExitFullscreen) document.webkitExitFullscreen();
    }
  }
  function toggleBlack() {
    if (!blackEl) { blackEl = el('div'); blackEl.id = 'kh-black'; document.body.appendChild(blackEl); }
    blackEl.classList.toggle('kh-on');
  }
  /* Escape in a deck the editor opened (Play, Rehearse) goes back to the editor, at the slide that was
     showing; anywhere else there is no editor to go to, and Escape opens the overview. */
  function backToEditor() {
    var ed = null;
    try { if (mode === 'play' && window.opener && !window.opener.closed && /^(keyhtml-play|khslides)$/.test(window.name) && window.opener.KH && window.opener.KH.io) ed = window.opener; } catch (e) {}
    if (!ed) return false;
    try { ed.postMessage({ kh: 'exit', slide: allSlides.indexOf(slides[cur]), path: location.pathname }, location.origin); } catch (e) { return false; }
    if (presenterWin && !presenterWin.closed) { try { presenterWin.close(); } catch (e) {} }
    window.close();
    return true;
  }
  function toggleHelp() {
    if (!helpEl) {
      helpEl = el('div', '', '<h3>keyhtml — keyboard</h3>' +
        '<div><kbd>→</kbd><kbd>space</kbd> next build / slide &nbsp; <kbd>←</kbd> previous</div>' +
        '<div><kbd>Home</kbd><kbd>End</kbd> first / last slide &nbsp; <kbd>1</kbd>…<kbd>⏎</kbd> go to slide</div>' +
        '<div><kbd>f</kbd> fullscreen &nbsp; <kbd>o</kbd> slide overview &nbsp; <kbd>esc</kbd> back to the editor, or overview</div>' +
        '<div><kbd>b</kbd> black screen &nbsp; <kbd>n</kbd> presenter window with notes</div>' +
        '<div><kbd>?</kbd> this help &nbsp; · &nbsp; add <code>?print</code> to the URL to print / save as PDF</div>');
      helpEl.id = 'kh-help'; document.body.appendChild(helpEl);
    }
    helpEl.classList.toggle('kh-on');
  }

  // ---- overview -------------------------------------------------------------
  function slideClone(i, hideBuildsAbove) {
    var d = el('div', 'kh-deck kh-ov-deck');
    d.setAttribute('style', deck.getAttribute('style') || '');
    d.style.width = W + 'px'; d.style.height = H + 'px';
    var c = slides[i].cloneNode(true);
    c.classList.add('kh-current'); c.classList.remove('kh-leaving', 'kh-enter');
    Array.prototype.forEach.call(c.querySelectorAll('.kh-wait,.kh-gone'), function (x) { x.classList.remove('kh-wait', 'kh-gone'); });
    Array.prototype.forEach.call(c.querySelectorAll('video,audio'), function (v) { v.removeAttribute('autoplay'); v.muted = true; v.removeAttribute('data-autoplay'); });
    Array.prototype.forEach.call(c.querySelectorAll('[id]'), function (x) { x.removeAttribute('id'); });
    Array.prototype.forEach.call(c.querySelectorAll('[data-kh-wrap]'), function (w) { w.classList.add('on'); w.classList.add('active'); });
    if (hideBuildsAbove != null) {
      buildUnits(c).forEach(function (u) { u.node.classList.toggle('kh-hidden', unitHidden(u, hideBuildsAbove)); });
    } else {
      Array.prototype.forEach.call(c.querySelectorAll('.kh-hidden'), function (e) { e.classList.remove('kh-hidden'); });
      Array.prototype.forEach.call(c.querySelectorAll('.kh-el[data-until]'), function (e) { e.classList.add('kh-gone'); });
    }
    d.appendChild(c);
    return d;
  }
  function toggleOverview(force) {
    var on = force != null ? force : !(overviewEl && overviewEl.classList.contains('kh-on'));
    if (!on) { if (overviewEl) overviewEl.classList.remove('kh-on'); return; }
    if (!overviewEl) { overviewEl = el('div'); overviewEl.id = 'kh-overview'; document.body.appendChild(overviewEl); }
    overviewEl.innerHTML = '';
    var grid = el('div', 'kh-ov-grid');
    slides.forEach(function (s, i) {
      var item = el('div', 'kh-ov-item' + (i === cur ? ' kh-ov-cur' : ''));
      var frame = el('div', 'kh-ov-frame');
      var d = slideClone(i, null);
      frame.appendChild(d);
      item.appendChild(frame);
      item.appendChild(el('div', 'kh-ov-label', (i + 1) + (s.querySelector('.kh-text') ? ' · ' + (s.querySelector('.kh-text').textContent || '').trim().slice(0, 40) : '')));
      item.addEventListener('click', function () { toggleOverview(false); show(i, 0, 0); });
      grid.appendChild(item);
    });
    overviewEl.appendChild(grid);
    overviewEl.classList.add('kh-on');
    // scale clones once laid out
    requestAnimationFrame(function () {
      Array.prototype.forEach.call(overviewEl.querySelectorAll('.kh-ov-frame'), function (frame) {
        var d = frame.firstChild; var s = frame.clientWidth / W;
        d.style.transform = 'scale(' + s + ')';
      });
    });
  }
  function overviewOpen() { return overviewEl && overviewEl.classList.contains('kh-on'); }

  // ---- presenter ------------------------------------------------------------
  function openPresenter() {
    var url = location.pathname + '?presenter' + '#' + (cur + 1), feat = 'width=1280,height=800';
    if (rehearse) {
      // Beside this window, on the same screen. The load id makes the presenter window reload whenever
      // this one does (a changed deck, Rehearse pressed again), and only then.
      var sc = window.screen, right = (sc.availLeft || 0) + sc.availWidth, left = window.screenX + window.outerWidth;
      var wd = Math.max(480, right - left); left = Math.min(left, right - wd); // no room beside: overlap from the right edge
      url = location.pathname + '?presenter&rehearse=' + loadId + '#' + (cur + 1);
      feat = 'popup,left=' + left + ',top=' + (sc.availTop || 0) + ',width=' + wd + ',height=' + sc.availHeight;
    }
    // its own window name: never a presenter window left over from Play, whose opener is another window
    var w = window.open(url, rehearse ? 'khnotes' : 'khpresenter', feat);
    if (w) presenterWin = w;
    return w;
  }
  /* Rehearse (?rehearse): the slides in this window and the presenter view in a second, ordinary window,
     e.g. to share only the slides in a video call. A window that no key or click asked for is a pop-up
     to the browser; when it is blocked, the first key or click in this window opens it instead. */
  function startRehearsal() {
    if (openPresenter()) return;
    var tip = el('div', '', 'Press any key or click to open the presenter notes window' +
      '<small>The browser blocked it as a pop-up. Allow pop-ups for this page to skip this step.</small>');
    tip.id = 'kh-rehearse-tip'; document.body.appendChild(tip);
    var once = function (e) {
      if (e.type === 'keydown' && (e.metaKey || e.ctrlKey || e.altKey || /^(Escape|Shift|Meta|Control|Alt|CapsLock)$/.test(e.key))) return;
      e.preventDefault(); e.stopImmediatePropagation(); // this key or click opens the window, it does not advance the slides
      if (!openPresenter()) return;
      document.removeEventListener('keydown', once, true); document.removeEventListener('click', once, true);
      tip.remove();
    };
    document.addEventListener('keydown', once, true); document.addEventListener('click', once, true);
  }
  function notifyPresenter() {
    if (mode !== 'play' || !presenterWin) return;
    try { presenterWin.postMessage({ kh: 'state', cur: cur, step: step }, '*'); } catch (e) { presenterWin = null; }
  }
  var pres = null;
  function setupPresenter() {
    document.body.classList.add('kh-presenter');
    var root = el('div'); root.id = 'kh-pres';
    root.innerHTML =
      '<div class="kh-pres-top">' +
        '<div class="kh-pres-notes"></div>' +
        '<div class="kh-pres-row">' +
          '<div class="kh-pres-panel"><div class="kh-pres-label">Current</div><div class="kh-pres-cur"></div></div>' +
          '<div class="kh-pres-panel"><div class="kh-pres-label kh-pres-nextlabel">Next</div><div class="kh-pres-nextwrap"></div></div>' +
        '</div>' +
      '</div>' +
      '<div class="kh-pres-bar">' +
        '<span class="kh-pres-time" data-role="elapsed">00:00</span>' +
        '<button data-role="reset">reset timer</button>' +
        '<span data-role="clock"></span>' +
        '<span class="kh-pres-spacer"></span>' +
        '<span data-role="counter"></span>' +
        '<button data-role="prev">◀ prev</button><button data-role="next">next ▶</button>' +
      '</div>';
    document.body.appendChild(root);
    var curBox = $('.kh-pres-cur', root);
    deck.classList.add('kh-pres-deck');
    curBox.appendChild(deck);
    var nextDeck = el('div', 'kh-deck kh-pres-deck kh-ov-deck');
    nextDeck.setAttribute('style', deck.getAttribute('style') || '');
    $('.kh-pres-nextwrap', root).appendChild(nextDeck);
    pres = { root: root, curBox: curBox, nextDeck: nextDeck, notes: $('.kh-pres-notes', root),
             elapsed: $('[data-role=elapsed]', root), clock: $('[data-role=clock]', root), counter: $('[data-role=counter]', root),
             t0: Date.now() };
    $('[data-role=reset]', root).addEventListener('click', function () { pres.t0 = Date.now(); });
    $('[data-role=prev]', root).addEventListener('click', function () { sendNav('prev'); });
    $('[data-role=next]', root).addEventListener('click', function () { sendNav('next'); });
    setInterval(function () {
      var s = Math.floor((Date.now() - pres.t0) / 1000);
      var mm = Math.floor(s / 60), ss = s % 60, hh = Math.floor(mm / 60); mm = mm % 60;
      pres.elapsed.textContent = (hh ? hh + ':' : '') + (mm < 10 ? '0' : '') + mm + ':' + (ss < 10 ? '0' : '') + ss;
      var d = new Date();
      pres.clock.textContent = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    }, 500);
    document.title = 'Presenter notes' + (document.title ? ' · ' + document.title : ''); // tell the two windows apart in a window list
    if (window.opener) { try { window.opener.postMessage({ kh: 'hello' }, '*'); } catch (e) {} }
    if (params.has('rehearse') && window.opener) { // Rehearse: this window closes with the slides window that opened it
      var slidesWin = window.opener;
      setInterval(function () { if (slidesWin.closed) window.close(); }, 500);
    }
  }
  function layoutPresenter() {
    if (!pres) return;
    fitInto(pres.curBox, deck, 0);
    fitInto(pres.nextDeck.parentNode, pres.nextDeck, 0);
  }
  function updatePresenter() {
    if (!pres) return;
    pres.nextDeck.innerHTML = '';
    var slide = slides[cur];
    var ni, ns, label;
    if (step < maxStep(slide)) { ni = cur; ns = step + 1; label = 'Next build'; }
    else if (cur < slides.length - 1) { ni = cur + 1; ns = 0; label = 'Next slide'; }
    else { ni = -1; }
    if (ni >= 0) {
      var c = slideClone(ni, ns).firstChild;
      pres.nextDeck.appendChild(c);
    } else {
      pres.nextDeck.appendChild(el('div', 'kh-pres-end', ''));
    }
    pres.root.querySelector('.kh-pres-nextlabel').textContent = ni >= 0 ? label : 'End of presentation';
    var notes = slide.querySelector('.kh-notes');
    pres.notes.innerHTML = notes ? notes.innerHTML.trim() : ''; // notes may carry <b>, <i> and em-sized spans
    pres.counter.textContent = 'Slide ' + (cur + 1) + ' of ' + slides.length + (maxStep(slide) ? ' · build ' + step + '/' + maxStep(slide) : '');
    layoutPresenter();
  }
  function sendNav(action, n) {
    if (window.opener) { try { window.opener.postMessage({ kh: 'nav', action: action, n: n }, '*'); return; } catch (e) {} }
    if (action === 'next') next(); else if (action === 'prev') prev(); else if (action === 'goto') show(n, 0, 0);
  }
  window.addEventListener('message', function (ev) {
    var d = ev.data;
    if (!d || !d.kh) return;
    if (mode === 'play') {
      if (d.kh === 'hello') { presenterWin = ev.source; notifyPresenter(); }
      else if (d.kh === 'nav') {
        if (d.action === 'next') next(); else if (d.action === 'prev') prev(); else if (d.action === 'goto') show(d.n, 0, 0);
      }
    } else if (mode === 'presenter' && d.kh === 'state') {
      show(d.cur, d.step, 0, true);
    }
  });

  // ---- input ----------------------------------------------------------------
  function gotoTyped() {
    if (digitBuffer) { var n = parseInt(digitBuffer, 10); digitBuffer = ''; if (n >= 1) { if (mode === 'presenter') sendNav('goto', n - 1); else show(n - 1, 0, 0); } }
  }
  var paged = mode === 'preview' || mode === 'print'; // a fixed layout: no keys, no going to another slide
  if (!paged) document.addEventListener('keydown', function (e) {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    var t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
    var k = e.key;
    if (overviewOpen()) {
      if (k === 'Escape' || k === 'o' || k === 'O') { toggleOverview(false); e.preventDefault(); }
      return;
    }
    if (helpEl && helpEl.classList.contains('kh-on') && k !== '?') { toggleHelp(); }
    if (/^[0-9]$/.test(k)) { digitBuffer += k; clearTimeout(digitTimer); digitTimer = setTimeout(function () { digitBuffer = ''; }, 2500); return; }
    var nav = mode === 'presenter' ? sendNav : function (a, n) { if (a === 'next') next(); else if (a === 'prev') prev(); else show(n, 0, 0); };
    switch (k) {
      case 'Enter': if (digitBuffer) { gotoTyped(); } else nav('next'); break;
      case 'ArrowRight': case 'ArrowDown': case 'PageDown': nav('next'); break;
      case ' ': if (e.shiftKey) nav('prev'); else nav('next'); break;
      case 'ArrowLeft': case 'ArrowUp': case 'PageUp': case 'Backspace': nav('prev'); break;
      case 'Home': nav('goto', 0); break;
      case 'End': if (mode === 'presenter') sendNav('goto', slides.length - 1); else show(slides.length - 1, maxStep(slides[slides.length - 1]), 1); break;
      case 'f': case 'F': toggleFullscreen(); break;
      case 'o': case 'O': toggleOverview(); break;
      case 'Escape': if (document.fullscreenElement || document.webkitFullscreenElement) return; if (!backToEditor()) toggleOverview(); break;
      case 'b': case 'B': case '.': if (mode === 'play') toggleBlack(); break;
      case 'n': case 'N': if (mode === 'play') openPresenter(); break;
      case '?': case 'h': case 'H': toggleHelp(); break;
      default: return;
    }
    e.preventDefault();
    e.stopImmediatePropagation();
  });
  if (mode === 'play') {
    document.addEventListener('click', function (e) {
      if (e.target.closest('a,video,audio,button,input,select,textarea,#kh-overview,#kh-help,#kh-vbar,[contenteditable]')) return;
      if (blackEl && blackEl.classList.contains('kh-on')) { toggleBlack(); return; }
      next();
    });
    var tx = null, ty = null;
    document.addEventListener('touchstart', function (e) { var t = e.changedTouches[0]; tx = t.clientX; ty = t.clientY; }, { passive: true });
    document.addEventListener('touchend', function (e) {
      if (tx == null) return; var t = e.changedTouches[0]; var dx = t.clientX - tx, dy = t.clientY - ty; tx = null;
      if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) { if (dx < 0) next(); else prev(); }
    }, { passive: true });
    document.addEventListener('mousemove', function () {
      document.body.style.cursor = '';
      clearTimeout(cursorTimer);
      cursorTimer = setTimeout(function () { document.body.style.cursor = 'none'; }, 3000);
    });
  }
  if (!paged) window.addEventListener('hashchange', function () { var n = slideFromHash(); if (n !== cur) show(n, 0, 0); });
  window.addEventListener('resize', layout);

  // ---- init -----------------------------------------------------------------
  window.khPlayer = { next: next, prev: prev, show: show, slides: slides, overview: toggleOverview, presenter: openPresenter,
                      attachPresenter: function (w) { presenterWin = w; notifyPresenter(); },
                      current: function () { return { index: cur, step: step, slide: slides[cur] }; }, mode: mode,
                      printReady: printReady };
  function init() {
    if (mode === 'print') {
      layoutPrint();
    } else {
      if (mode === 'presenter') {
        setupPresenter();
        if (params.has('fs')) { // opened by the editor's Play on two displays: go fullscreen on the first key or click
          var fsOnce = function () {
            document.removeEventListener('keydown', fsOnce, true); document.removeEventListener('pointerdown', fsOnce, true);
            if (!document.fullscreenElement && document.documentElement.requestFullscreen) document.documentElement.requestFullscreen().catch(function () {});
          };
          document.addEventListener('keydown', fsOnce, true); document.addEventListener('pointerdown', fsOnce, true);
        }
      }
      if (deck.getAttribute('data-slide-numbers') === '1' && mode === 'play') {
        numEl = el('div'); numEl.id = 'kh-num'; deck.appendChild(numEl);
      }
      allSlides.forEach(function (s) { applyBuilds(s, 0, false); });
      hook('kh:ready', { mode: mode, slides: slides });
      if (mode === 'preview') show(preview.slide | 0, preview.step == null ? 9999 : preview.step, 0);
      else show(slideFromHash(), 0, 0);
      layout();
      setTimeout(layout, 50);
      if (mode === 'play') setupVideoBar();
      if (rehearse) startRehearsal();
    }
  }
  // Deferred so that custom scripts placed after the player can register kh:* listeners first.
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else setTimeout(init, 0);
})();
