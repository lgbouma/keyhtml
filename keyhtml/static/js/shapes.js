/* keyhtml editor — shape helpers. Rect/ellipse/polygon shapes are pure CSS; lines are SVG
   regenerated from data-* attributes whenever the box or its properties change. */
KH.shapes = (function () {
  var S = {};
  S.types = [
    { id: 'rect', name: 'Rectangle', svg: '<rect x="3" y="5" width="22" height="18" rx="1"/>' },
    { id: 'rounded', name: 'Rounded rectangle', svg: '<rect x="3" y="5" width="22" height="18" rx="5"/>' },
    { id: 'ellipse', name: 'Ellipse', svg: '<ellipse cx="14" cy="14" rx="11" ry="9"/>' },
    { id: 'triangle', name: 'Triangle', svg: '<path d="M14 4l11 20H3z"/>' },
    { id: 'diamond', name: 'Diamond', svg: '<path d="M14 3l11 11-11 11L3 14z"/>' },
    { id: 'pentagon', name: 'Pentagon', svg: '<path d="M14 3l11 8-4 13H7L3 11z"/>' },
    { id: 'hexagon', name: 'Hexagon', svg: '<path d="M8 4h12l6 10-6 10H8L2 14z"/>' },
    { id: 'star', name: 'Star', svg: '<path d="M14 3l3 7.5 8 .6-6 5.2 1.9 7.7L14 19.8 7.1 24l1.9-7.7-6-5.2 8-.6z"/>' },
    { id: 'rarrow', name: 'Arrow right', svg: '<path d="M3 10h12V5l10 9-10 9v-5H3z"/>' },
    { id: 'larrow', name: 'Arrow left', svg: '<path d="M25 10H13V5L3 14l10 9v-5h12z"/>' },
    { id: 'chevron', name: 'Chevron', svg: '<path d="M3 5h16l6 9-6 9H3l6-9z"/>' },
    { id: 'fade', name: 'Fade: black running out to clear, to lay over an image', svg: '<defs><linearGradient id="kh-fade-icon" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#000" stop-opacity=".9"/><stop offset="1" stop-color="#000" stop-opacity="0"/></linearGradient></defs><rect x="3" y="5" width="22" height="18" rx="1" fill="url(#kh-fade-icon)" stroke-dasharray="2 2"/>' },
    { id: 'line', name: 'Line', svg: '<path d="M4 22L24 6"/>' },
    { id: 'arrow', name: 'Arrow line', svg: '<path d="M4 22L23 7M14 6h9v9"/>' },
    { id: 'darrow', name: 'Double arrow', svg: '<path d="M4 22L24 6M5 13V22h9M23 15V6h-9"/>' },
    { id: 'curve', name: 'Curve', svg: '<path d="M4 22C7 5 19 5 24 13"/>' },
    { id: 'carrow', name: 'Curved arrow', svg: '<path d="M4 22C7 5 19 5 24 13M17 10l7 3-2 7"/>' },
  ];
  // ------------------------------------------------------------------ line ends
  /* End styles: '' a filled arrowhead, 'open' a two-stroke arrow, 'bar' a cap (scale bars, error bars),
     'dot' a disc. data-arrow says which ends carry one (none | start | end | both); data-cap sets the
     style of both ends, data-cap-start / data-cap-end that of one. */
  S.CAPS = [['', 'Arrowheads'], ['open', 'Open arrows'], ['bar', 'Bars (scale bar, error bar)'], ['dot', 'Dots']];
  S.capOf = function (el, end) { return el.getAttribute('data-cap-' + end) || el.getAttribute('data-cap') || ''; };
  function f2(v) { return Math.round(v * 100) / 100; }
  /* The mark at (x, y) for a line arriving along the unit vector (ux, uy): {svg, trim}, trim being how
     much earlier the line itself must stop so that it does not show through the mark. */
  function endMark(kind, x, y, ux, uy, sw, stroke) {
    var head = Math.max(sw * 3.2, 12), px = -uy, py = ux;
    if (kind === 'bar') {
      var bh = Math.max(sw * 2.5, 7), cx = x - ux * sw / 2, cy = y - uy * sw / 2;
      return { trim: 0, svg: '<line x1="' + f2(cx + px * bh) + '" y1="' + f2(cy + py * bh) + '" x2="' + f2(cx - px * bh) + '" y2="' + f2(cy - py * bh) + '" stroke="' + stroke + '" stroke-width="' + sw + '"/>' };
    }
    if (kind === 'dot') {
      var r = Math.max(sw * 1.7, 5);
      return { trim: r, svg: '<circle cx="' + f2(x - ux * r) + '" cy="' + f2(y - uy * r) + '" r="' + f2(r) + '" fill="' + stroke + '"/>' };
    }
    var bx = x - ux * head, by = y - uy * head, hw = head * 0.5;
    if (kind === 'open') {
      return { trim: 0, svg: '<path d="M' + f2(bx + px * hw) + ',' + f2(by + py * hw) + ' L' + f2(x) + ',' + f2(y) + ' L' + f2(bx - px * hw) + ',' + f2(by - py * hw) + '" fill="none" stroke="' + stroke + '" stroke-width="' + sw + '" stroke-linecap="round" stroke-linejoin="round"/>' };
    }
    return { trim: head * 0.85, svg: '<path d="M' + f2(x) + ',' + f2(y) + ' L' + f2(bx + px * hw) + ',' + f2(by + py * hw) + ' L' + f2(bx - px * hw) + ',' + f2(by - py * hw) + ' Z" fill="' + stroke + '" stroke="none"/>' };
  }
  function dashAttr(dash, sw) {
    if (dash === 'dashed') return ' stroke-dasharray="' + (sw * 3) + ' ' + (sw * 2) + '"';
    if (dash === 'dotted') return ' stroke-dasharray="0.1 ' + (sw * 2) + '" stroke-linecap="round"';
    return '';
  }
  S.renderLine = function (el) {
    var w = KH.px(el.style.width) || 600, h = KH.px(el.style.height) || 40;
    var stroke = KH.escapeHtml(el.getAttribute('data-stroke') || '#1d1d1f');
    var sw = parseFloat(el.getAttribute('data-stroke-width')) || 4;
    var arrow = el.getAttribute('data-arrow') || 'none';
    var y = h / 2, x1 = 0, x2 = w, heads = '', m;
    if (arrow === 'end' || arrow === 'both') { m = endMark(S.capOf(el, 'end'), w, y, 1, 0, sw, stroke); x2 = w - m.trim; heads += m.svg; }
    if (arrow === 'start' || arrow === 'both') { m = endMark(S.capOf(el, 'start'), 0, y, -1, 0, sw, stroke); x1 = m.trim; heads += m.svg; }
    el.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + w + ' ' + h + '" preserveAspectRatio="none">' +
      '<line x1="' + f2(x1) + '" y1="' + y + '" x2="' + f2(x2) + '" y2="' + y + '" stroke="' + stroke + '" stroke-width="' + sw + '"' + dashAttr(el.getAttribute('data-dash') || '', sw) + '/>' + heads + '</svg>';
  };

  // ------------------------------------------------------------------ freeform shapes
  /* A freeform shape (.kh-shape-path) keeps its outline in data-d (M L C Q Z, absolute coordinates) in
     the units of data-vb="w h". The SVG is redrawn in slide pixels whenever the box or a property
     changes, so the stroke and the arrowheads keep their size when the shape is stretched.
     data-path-fill, data-stroke, data-stroke-width, data-dash, data-arrow and data-cap style it;
     data-flip="h|v|hv" mirrors the outline. */
  function parsePath(d) {
    var tok = (d || '').match(/[MLCQZ]|-?\d*\.?\d+(?:e[-+]?\d+)?/gi) || [], segs = [], cur = null;
    tok.forEach(function (t) {
      if (/[MLCQZ]/i.test(t)) { cur = { c: t.toUpperCase(), n: [] }; segs.push(cur); }
      else if (cur) cur.n.push(parseFloat(t));
    });
    return segs;
  }
  S.renderPath = function (el) {
    var w = KH.px(el.style.width) || 100, h = KH.px(el.style.height) || 100;
    var vb = (el.getAttribute('data-vb') || '100 100').trim().split(/[\s,]+/).map(parseFloat);
    var flip = el.getAttribute('data-flip') || '', sx = w / (vb[0] || 1), sy = h / (vb[1] || 1);
    var stroke = el.getAttribute('data-stroke') || '', sw = parseFloat(el.getAttribute('data-stroke-width')) || 0;
    var fill = el.getAttribute('data-path-fill') || 'none', arrow = el.getAttribute('data-arrow') || 'none';
    if (!stroke || stroke === 'none') sw = 0;
    stroke = KH.escapeHtml(stroke); fill = KH.escapeHtml(fill);
    var X = function (v) { return (flip.indexOf('h') >= 0 ? vb[0] - v : v) * sx; }, Y = function (v) { return (flip.indexOf('v') >= 0 ? vb[1] - v : v) * sy; };
    var pts = [], cmds = [];
    parsePath(el.getAttribute('data-d')).forEach(function (sg) {
      if (sg.c === 'Z') { cmds.push({ c: 'Z', i: pts.length, n: 0 }); return; }
      var per = sg.c === 'C' ? 6 : sg.c === 'Q' ? 4 : 2;
      for (var k = 0; k + per <= sg.n.length; k += per) {
        cmds.push({ c: (sg.c === 'M' && k > 0) ? 'L' : sg.c, i: pts.length, n: per / 2 });
        for (var j = 0; j < per; j += 2) pts.push([X(sg.n[k + j]), Y(sg.n[k + j + 1])]);
      }
    });
    var heads = '', closed = cmds.some(function (c) { return c.c === 'Z'; });
    if (sw > 0 && !closed && pts.length >= 2 && arrow !== 'none') {
      var aim = function (tip, from, step) { // unit vector arriving at `tip` from the nearest distinct point
        for (var k = from; k >= 0 && k < pts.length; k += step) {
          var dx = pts[tip][0] - pts[k][0], dy = pts[tip][1] - pts[k][1], L = Math.sqrt(dx * dx + dy * dy);
          if (L > 0.01) return [dx / L, dy / L];
        }
        return [1, 0];
      };
      var mark = function (tip, u, end) {
        var m = endMark(S.capOf(el, end), pts[tip][0], pts[tip][1], u[0], u[1], sw, stroke);
        heads += m.svg; pts[tip] = [pts[tip][0] - u[0] * m.trim, pts[tip][1] - u[1] * m.trim];
      };
      var last = pts.length - 1;
      if (arrow === 'end' || arrow === 'both') mark(last, aim(last, last - 1, -1), 'end');
      if (arrow === 'start' || arrow === 'both') mark(0, aim(0, 1, 1), 'start');
    }
    var d = cmds.map(function (c) {
      if (c.c === 'Z') return 'Z';
      var out = c.c;
      for (var j = 0; j < c.n; j++) out += (j ? ' ' : '') + f2(pts[c.i + j][0]) + ',' + f2(pts[c.i + j][1]);
      return out;
    }).join('');
    el.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + f2(w) + ' ' + f2(h) + '" preserveAspectRatio="none"><path d="' + d + '" fill="' + fill + '" fill-rule="evenodd"' +
      (sw > 0 ? ' stroke="' + stroke + '" stroke-width="' + sw + '" stroke-linejoin="round"' + dashAttr(el.getAttribute('data-dash') || '', sw) : '') + '/>' + heads + '</svg>';
  };
  S.isLine = function (el) { return el.classList.contains('kh-shape-line'); };
  S.shapeType = function (el) {
    var m = /kh-shape-([a-z]+)/.exec(el.className);
    return m ? m[1] : 'rect';
  };
  S.setShapeType = function (el, type) {
    el.className = el.className.replace(/kh-shape-[a-z]+/g, '').replace(/\s+/g, ' ').trim() + ' kh-shape-' + type;
    if (type === 'rounded') { el.classList.remove('kh-shape-rounded'); el.classList.add('kh-shape-rect'); if (!el.style.borderRadius) el.style.borderRadius = '28px'; }
  };
  return S;
})();
