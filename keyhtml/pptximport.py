"""Import a PowerPoint deck (.pptx), in particular one exported from Keynote, as a keyhtml deck.

    keyhtml import talk.pptx [--pdf talk.pdf]

writes talk.html and talk_assets/ next to the .pptx. The .html holds the slides only; opening it in the
editor draws the lines, freeform shapes and equations and saves it with the player embedded.

What is converted: text boxes with their runs, lists, sub- and superscripts and equations (to LaTeX),
shapes, lines and arrows, freeform outlines, gradient and image fills, pictures with their crops and masks,
tables, movies (transcoded to H.264 when the browser could not play them), animated GIFs, builds (also by
paragraph, timed, and build-outs), motion along a straight path, Magic Move ("Morph") transitions with
their object links, hidden slides and presenter notes.

The optional PDF is Keynote's own PDF export of the same deck, one page per shown slide. It recovers what
the PowerPoint export loses or garbles: highlighted text, the place of labels and of text blocks whose
metrics the export misstates, and the frame an animated GIF rests on.

Needs Pillow; PyMuPDF for --pdf; ffmpeg and ffprobe on the PATH for movies (without them movies are
copied as they are and large animated GIFs stay GIFs).
"""
import sys, os, re, math, zipfile, html, colorsys, subprocess, shutil, io, collections, tempfile, argparse
import xml.etree.ElementTree as ET


def convert(src, out_dir, name, pdf=None, autoplay=(), loop=()):
    """Convert `src` (.pptx) into out_dir/name.html and out_dir/name_assets/. `pdf`: Keynote's PDF export of
    the same deck. `autoplay` / `loop`: slide numbers (as in the .pptx, hidden slides included) whose
    click-started movie should start on arrival / whose movies should loop: the export records neither.
    Returns a report (dict)."""
    try:
        from PIL import Image
    except ImportError:
        raise SystemExit('importing a .pptx needs Pillow: pip install pillow')
    Image.MAX_IMAGE_PIXELS = None

    NS = {'a': 'http://schemas.openxmlformats.org/drawingml/2006/main',
          'p': 'http://schemas.openxmlformats.org/presentationml/2006/main',
          'r': 'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
          'm': 'http://schemas.openxmlformats.org/officeDocument/2006/math',
          'a14': 'http://schemas.microsoft.com/office/drawing/2010/main',
          'p14': 'http://schemas.microsoft.com/office/powerpoint/2010/main'}
    def q(tag): p, t = tag.split(':'); return '{%s}%s' % (NS[p], t)
    A, P, R_, M_ = (lambda t: q('a:' + t)), (lambda t: q('p:' + t)), (lambda t: q('r:' + t)), (lambda t: q('m:' + t))
    def tagname(e): return e.tag.split('}')[1]
    LH = 1.15  # CSS line-height of "100%" line spacing, for Arial; see lh_of
    def lh_of(font):
        f = (font or '').lstrip('"\'')
        if f.startswith('Helvetica'): return 1.2
        if f.startswith('Times'): return 1.15
        if f.startswith('Menlo') or f.startswith('Monaco') or f.startswith('Andale'): return 1.17
        return 1.15
    WARN = []
    def warn(*a): WARN.append(' '.join(str(x) for x in a))
    def r1(v): return ('%.1f' % v).rstrip('0').rstrip('.')
    def r2(v): return ('%.2f' % v).rstrip('0').rstrip('.')
    esc = html.escape

    SRC, OUT, NAME = src, out_dir, name
    LOOP = set(loop); AUTOPLAY = set(autoplay)
    HAVE_FF = bool(shutil.which('ffmpeg') and shutil.which('ffprobe'))
    ASSETS = NAME + '_assets'
    os.makedirs(os.path.join(OUT, ASSETS), exist_ok=True)
    Z = zipfile.ZipFile(SRC)
    ZNAMES = set(Z.namelist())
    def xml(path): return ET.fromstring(Z.read(path))
    def rels(path):
        d, f = os.path.split(path)
        rp = d + '/_rels/' + f + '.rels'
        out = {}
        if rp in ZNAMES:
            for r in ET.fromstring(Z.read(rp)):
                out[r.get('Id')] = (r.get('Type').rsplit('/', 1)[-1], os.path.normpath(os.path.join(d, r.get('Target'))) if r.get('TargetMode') != 'External' else r.get('Target'))
        return out

    pres = xml('ppt/presentation.xml')
    prl = rels('ppt/presentation.xml')
    sz = pres.find(P('sldSz'))
    SW = int(sz.get('cx')); SH = int(sz.get('cy'))
    W = 1920.0; EMU = SW / W; H = round(SH / EMU)      # EMU per slide pixel; the deck is 1920 px wide
    PT = 12700.0 / EMU                                    # slide pixels per point (font sizes, spacings)
    order = [prl[s.get(R_('id'))][1] for s in pres.find(P('sldIdLst'))]

    # ====================================================================== the PDF as a second witness
    def norm(t): return re.sub(r'\s+', '', t or '')
    class PdfPage:
        def __init__(self, page):
            self.page = page; self._im = None; self._lines = None; self.used = set()
            self.kx = W / page.rect.width; self.ky = H / page.rect.height
        def im(self):
            if self._im is None:
                import pymupdf
                pm = self.page.get_pixmap(matrix=pymupdf.Matrix(self.kx, self.ky), alpha=False)
                self._im = Image.frombytes('RGB', (pm.width, pm.height), pm.samples)
            return self._im
        def lines(self):
            if self._lines is None:
                self._lines = []
                for b in self.page.get_text('dict', flags=0)['blocks']:
                    for l in b.get('lines', []):
                        t = norm(''.join(sp['text'] for sp in l['spans']))
                        if t:
                            x0, y0, x1, y1 = l['bbox']
                            self._lines.append({'t': t, 'bbox': (x0 * self.kx, y0 * self.ky, x1 * self.kx, y1 * self.ky), 'dir': l['dir'], 'i': len(self._lines)})
            return self._lines
        def _cands(self, want):
            ls = [l for l in self.lines() if l['i'] not in self.used]
            return [l for l in ls if l['t'] == want] or [l for l in ls if len(want) >= 4 and (want in l['t'] or (len(l['t']) >= 6 and l['t'] in want))]
        def locate(self, lines, near=None):
            """bounding box (slide px) and rotation of the given text lines; near = (x, y) breaks ties"""
            hits = []; ref = near
            for want in lines:
                want = norm(want)
                if len(want) < 2: continue
                c = self._cands(want)
                if not c: continue
                if ref is not None: c.sort(key=lambda l: math.hypot((l['bbox'][0] + l['bbox'][2]) / 2 - ref[0], (l['bbox'][1] + l['bbox'][3]) / 2 - ref[1]))
                h = c[0]; hits.append(h)
                ref = ((h['bbox'][0] + h['bbox'][2]) / 2, (h['bbox'][1] + h['bbox'][3]) / 2)
            if not hits: return None
            for h in hits: self.used.add(h['i'])
            d = hits[0]['dir']
            return (min(h['bbox'][0] for h in hits), min(h['bbox'][1] for h in hits), max(h['bbox'][2] for h in hits), max(h['bbox'][3] for h in hits),
                    math.degrees(math.atan2(d[1], d[0])))
        def locate_exact(self, lines, near, maxdist):
            """bounding box of the text block, when every one of its lines is found on the page as a line of its own
            (nothing wrapped differently), near where it is expected"""
            hits = []; ref = near
            for want in lines:
                want = norm(want)
                if not want: continue
                c = [l for l in self.lines() if l['i'] not in self.used and l['t'] == want and abs(l['dir'][1]) < 0.02 and l not in hits]
                if not c: return None
                c.sort(key=lambda l: math.hypot((l['bbox'][0] + l['bbox'][2]) / 2 - ref[0], (l['bbox'][1] + l['bbox'][3]) / 2 - ref[1]))
                h = c[0]
                if not hits and math.hypot((h['bbox'][0] + h['bbox'][2]) / 2 - near[0], (h['bbox'][1] + h['bbox'][3]) / 2 - near[1]) > maxdist: return None
                hits.append(h)
                ref = ((h['bbox'][0] + h['bbox'][2]) / 2, h['bbox'][3] + (h['bbox'][3] - h['bbox'][1]) / 2)   # the next line lies below
            if not hits: return None
            for h in hits: self.used.add(h['i'])
            return (min(h['bbox'][0] for h in hits), min(h['bbox'][1] for h in hits), max(h['bbox'][2] for h in hits), max(h['bbox'][3] for h in hits))
        def claim(self, lines, box):
            """mark the PDF lines of an ordinary text box as taken, so labels with the same words go elsewhere"""
            x, y, w, h = box
            for want in lines:
                want = norm(want)
                if len(want) < 2: continue
                for l in self._cands(want):
                    cx, cy = (l['bbox'][0] + l['bbox'][2]) / 2, (l['bbox'][1] + l['bbox'][3]) / 2
                    if x - 30 <= cx <= x + w + 30 and y - 30 <= cy <= y + h + 30: self.used.add(l['i']); break
        def _mode(self, x0, y0, x1, y1):
            im = self.im()
            x0, y0, x1, y1 = max(0, int(x0)), max(0, int(y0)), min(im.width, int(math.ceil(x1))), min(im.height, int(math.ceil(y1)))
            if x1 - x0 < 2 or y1 - y0 < 2: return None
            b = im.crop((x0, y0, x1, y1)).tobytes()
            c = collections.Counter((b[i] >> 3, b[i + 1] >> 3, b[i + 2] >> 3) for i in range(0, len(b) - 2, 6))
            (k, cnt), = c.most_common(1)
            exact = collections.Counter((b[i], b[i + 1], b[i + 2]) for i in range(0, len(b) - 2, 6) if (b[i] >> 3, b[i + 1] >> 3, b[i + 2] >> 3) == k).most_common(1)[0][0]
            return exact, cnt / max(1, sum(c.values()))
        def highlight(self, text, clip=None):
            """the color painted behind `text`, when it differs from its surroundings on every side"""
            import pymupdf
            try:
                rc = pymupdf.Rect(clip[0] / self.kx, clip[1] / self.ky, clip[2] / self.kx, clip[3] / self.ky) if clip else None
                rects = self.page.search_for(text, clip=rc) if rc else self.page.search_for(text)
            except Exception: return None
            if not rects: return None
            r = rects[0]; x0, y0, x1, y1 = r.x0 * self.kx, r.y0 * self.ky, r.x1 * self.kx, r.y1 * self.ky; h = y1 - y0
            if x1 - x0 < 8 or h < 8: return None
            inside = self._mode(x0, y0 + h * 0.15, x1, y1 - h * 0.15)
            if not inside or inside[1] < 0.4: return None
            dist = lambda o: sum(abs(a - b) for a, b in zip(inside[0], o[0]))
            sides = [o for o in (self._mode(x0 - 40, y0 + h * 0.15, x0 - 14, y1 - h * 0.15), self._mode(x1 + 14, y0 + h * 0.15, x1 + 40, y1 - h * 0.15)) if o]
            caps = [o for o in (self._mode(x0, y0 - h * 0.5, x1, y0 - h * 0.22), self._mode(x0, y1 + h * 0.22, x1, y1 + h * 0.5)) if o]
            if not sides or not caps: return None
            if any(dist(o) < 90 for o in sides) or all(dist(o) < 90 for o in caps): return None
            return '#%02x%02x%02x' % inside[0]
        def crop(self, x, y, w, h):
            im = self.im()
            return im.crop((max(0, int(x)), max(0, int(y)), min(im.width, int(x + w)), min(im.height, int(y + h))))

    PDF = None
    if pdf:
        try: import pymupdf
        except ImportError: raise SystemExit('reading the PDF needs PyMuPDF: pip install pymupdf')
        PDF = pymupdf.open(pdf)
    PAGE = None   # PdfPage of the slide being converted

    # ====================================================================== theme, colors
    theme = xml('ppt/theme/theme1.xml')
    master = xml('ppt/slideMasters/slideMaster1.xml')
    SCHEME = {}
    for c in theme.find('.//' + A('clrScheme')):
        v = c[0]
        SCHEME[tagname(c)] = v.get('val') or v.get('lastClr')
    cm = master.find(P('clrMap'))
    CLRMAP = dict(cm.attrib) if cm is not None else {'tx1': 'dk1', 'bg1': 'lt1', 'tx2': 'dk2', 'bg2': 'lt2'}

    def color_of(parent):
        """parent holds a:srgbClr / a:schemeClr; returns (hex, alpha) or None"""
        if parent is None: return None
        c = parent.find(A('srgbClr'))
        if c is None:
            c = parent.find(A('schemeClr'))
            if c is None: return None
            hexv = SCHEME.get(CLRMAP.get(c.get('val'), c.get('val')), 'FFFFFF')
        else:
            hexv = c.get('val')
        r, g, b = [int(hexv[i:i + 2], 16) / 255 for i in (0, 2, 4)]
        alpha = 1.0
        h, l, s = colorsys.rgb_to_hls(r, g, b)
        for mod in c:
            t = tagname(mod); v = int(mod.get('val', '0'))
            if t == 'alpha': alpha = v / 100000
            elif t == 'hueOff': h = (h + v / 60000 / 360) % 1
            elif t == 'satOff': s = min(1, max(0, s + v / 100000))
            elif t == 'lumOff': l = min(1, max(0, l + v / 100000))
            elif t == 'lumMod': l = min(1, max(0, l * v / 100000))
            elif t == 'satMod': s = min(1, max(0, s * v / 100000))
        r, g, b = colorsys.hls_to_rgb(h, l, s)
        return ('#%02x%02x%02x' % (round(r * 255), round(g * 255), round(b * 255)), alpha)

    def css_color(ca):
        if ca is None: return None
        hexv, a = ca
        if a >= 0.999: return hexv
        n = int(hexv[1:], 16)
        return 'rgba(%d,%d,%d,%s)' % (n >> 16, (n >> 8) & 255, n & 255, ('%.3f' % a).rstrip('0').rstrip('.') or '0')

    def fill_of(spPr, flipH=False, flipV=False, rot=0, rl=None):
        """returns dict(css=..., [data, stops, image]) or None for no fill"""
        if spPr is None: return None
        sf = spPr.find(A('solidFill'))
        if sf is not None:
            c = css_color(color_of(sf))
            return {'css': c, 'stops': None} if c else None
        bf = spPr.find(A('blipFill'))
        if bf is not None and rl is not None:
            bl = bf.find(A('blip'))
            if bl is not None and bl.get(R_('embed')) in rl:
                target = rl[bl.get(R_('embed'))][1]
                return {'css': 'url("%s") center / 100%% 100%% no-repeat' % media_ref(target), 'stops': None, 'image': target}
        gf = spPr.find(A('gradFill'))
        if gf is not None:
            stops = []
            for gs in gf.findall(A('gsLst') + '/' + A('gs')):
                stops.append((int(gs.get('pos')) / 1000, color_of(gs)))
            stops.sort(key=lambda s: s[0])
            if not stops: return None
            if len(stops) == 1: return {'css': css_color(stops[0][1]), 'stops': None}
            lin = gf.find(A('lin')); path = gf.find(A('path'))
            sl = ','.join('%s %s%%' % (css_color(c), r1(p)) for p, c in stops)
            prst = spPr.find(A('prstGeom')).get('prst') if spPr.find(A('prstGeom')) is not None else None
            if lin is not None:
                ang = (int(lin.get('ang', '0')) / 60000 + 90) % 360
                if flipH: ang = (360 - ang) % 360
                if flipV: ang = (180 - ang) % 360
                out = {'css': 'linear-gradient(%sdeg,%s)' % (r1(ang), sl), 'stops': stops, 'ang': ang, 'kind': 'linear'}
            elif (path is not None and path.get('path') == 'circle') or (path is None and prst == 'ellipse'):
                return {'css': 'radial-gradient(%s)' % sl, 'stops': stops, 'ang': 0, 'kind': 'radial'}
            else:
                ang = (90 - rot) % 360  # no angle in the file: left to right on the slide, whatever the shape's rotation
                out = {'css': 'linear-gradient(%sdeg,%s)' % (r1(ang), sl), 'stops': stops, 'ang': ang, 'kind': 'linear'}
            if len(stops) == 2 and stops[0][0] == 0 and stops[1][0] == 100:  # editable in the inspector
                out['data'] = '%s|%s|%s|%d|%s|%d' % (out['kind'], r1(out['ang']), stops[0][1][0], round(stops[0][1][1] * 100), stops[1][1][0], round(stops[1][1][1] * 100))
                out['css'] = out['css'].replace(' 0%', '').replace(' 100%', '')
            return out
        return None

    def end_kind(e):
        """Keynote's line ends as the export writes them -> keyhtml end styles"""
        if e is None or e.get('type', 'none') == 'none': return None
        t = e.get('type')
        if t == 'triangle' and e.get('len') == 'sm': return 'bar'   # a cap: scale bars, error bars
        if t == 'arrow': return 'open'
        if t in ('diamond', 'oval'): return 'dot'
        return ''                                                    # triangle, stealth: a filled arrowhead
    def line_of(spPr=None, ln=None):
        """returns dict(w, color, dash, head, tail) or None; head / tail are end styles or None"""
        if ln is None:
            if spPr is None: return None
            ln = spPr.find(A('ln'))
        if ln is None or ln.find(A('noFill')) is not None: return None
        c = color_of(ln.find(A('solidFill')))
        if c is None: return None
        d = ln.find(A('prstDash')); cd = ln.find(A('custDash'))
        dash = ''
        if d is not None and d.get('val') != 'solid': dash = 'dotted' if 'ot' in d.get('val') else 'dashed'
        elif cd is not None and cd.find(A('ds')) is not None: dash = 'dotted' if int(cd.find(A('ds')).get('d', '0')) <= 250000 else 'dashed'
        return {'w': int(ln.get('w', '12700')) / EMU, 'color': css_color(c), 'dash': dash,
                'head': end_kind(ln.find(A('headEnd'))), 'tail': end_kind(ln.find(A('tailEnd')))}
    def end_attrs(ln):
        a = {}
        h, t = ln['head'], ln['tail']
        a['data-arrow'] = 'both' if h is not None and t is not None else 'end' if t is not None else 'start' if h is not None else 'none'
        kinds = [k for k in (h, t) if k is not None]
        if kinds:
            if len(set(kinds)) == 1:
                if kinds[0]: a['data-cap'] = kinds[0]
            else:
                if h: a['data-cap-start'] = h
                if t: a['data-cap-end'] = t
        if ln['dash']: a['data-dash'] = ln['dash']
        return a
    def shadow_css(spPr):
        sh = spPr.find(A('effectLst') + '/' + A('outerShdw')) if spPr is not None else None
        if sh is None: return None
        c = css_color(color_of(sh)) or 'rgba(0,0,0,.35)'
        dist = int(sh.get('dist', '0')) / EMU; blur = int(sh.get('blurRad', '0')) / EMU; d = math.radians(int(sh.get('dir', '0')) / 60000)
        return 'box-shadow:%spx %spx %spx %s' % (r1(dist * math.cos(d)), r1(dist * math.sin(d)), r1(blur), c)

    # ====================================================================== master / layouts
    TXSTYLES = master.find(P('txStyles'))
    PRESDEF = pres.find(P('defaultTextStyle'))
    def ph_of(sp):
        nv = sp.find(P('nvSpPr'))
        if nv is None: return None
        return nv.find(P('nvPr') + '/' + P('ph'))
    def find_ph(tree_root, ph):
        if tree_root is None or ph is None: return None
        t, idx = ph.get('type', 'body'), ph.get('idx')
        alias = {'ctrTitle': 'title', 'title': 'ctrTitle', 'subTitle': 'body', 'body': 'subTitle'}
        cands = []
        for sp in tree_root.iter(P('sp')):
            p2 = ph_of(sp)
            if p2 is None: continue
            t2 = p2.get('type', 'body')
            if t2 == t: cands.append((0 if p2.get('idx') == idx else 1, sp))
            elif alias.get(t) == t2: cands.append((2, sp))
        cands.sort(key=lambda c: c[0])
        return cands[0][1] if cands else None
    def bg_of(root):
        bg = root.find(P('cSld') + '/' + P('bg'))
        if bg is None: return None
        pr = bg.find(P('bgPr'))
        if pr is None: return None
        c = color_of(pr.find(A('solidFill')))
        if c is None: warn('non-solid background'); return None
        return c[0]
    LAYOUTS = {}
    def layout(path):
        if path not in LAYOUTS: LAYOUTS[path] = xml(path)
        return LAYOUTS[path]

    # ====================================================================== text
    FONTMAP = [('Arial', 'Arial,Helvetica,sans-serif'), ('Helvetica Neue', '"Helvetica Neue",Helvetica,Arial,sans-serif'), ('Helvetica', 'Helvetica,Arial,sans-serif'),
               ('Times', '"Times New Roman",Times,serif'), ('Cambria', 'Cambria,"Times New Roman",serif'), ('Monaco', 'Menlo,Monaco,Consolas,monospace'),
               ('Andale', '"Andale Mono",Menlo,Monaco,monospace'), ('Menlo', 'Menlo,Monaco,Consolas,monospace'), ('Courier', '"Courier New",Courier,monospace')]
    MINOR = theme.find('.//' + A('fontScheme') + '/' + A('minorFont') + '/' + A('latin'))
    def font_css(face):
        if not face: return FONTMAP[0][1]
        if face.startswith('+'): face = (MINOR.get('typeface') if MINOR is not None else '') or 'Helvetica Neue'
        for k, v in FONTMAP:
            if face.startswith(k): return v
        return '"%s",sans-serif' % face
    def lvl_el(lst, lvl):
        return lst.find(A('lvl%dpPr' % (lvl + 1))) if lst is not None else None

    class TextCtx:
        """property lookup chain for one shape's text: the paragraph, the shape's list style, for placeholders
        the layout's and the master's, and last the presentation's default text style (which is where Keynote
        puts the theme's default size, color, alignment and paragraph spacing)."""
        def __init__(self, sp, lay_sp=None, mas_sp=None, kind=None, tail=None):
            self.kind = kind
            self.lsts = []
            for s in (sp, lay_sp, mas_sp):
                if s is not None:
                    tb = s.find(P('txBody'))
                    if tb is not None and tb.find(A('lstStyle')) is not None: self.lsts.append(tb.find(A('lstStyle')))
            if kind in ('title', 'ctrTitle') and TXSTYLES is not None: self.lsts.append(TXSTYLES.find(P('titleStyle')))
            elif kind is not None and TXSTYLES is not None: self.lsts.append(TXSTYLES.find(P('bodyStyle')))
            self.tail = tail            # an extra, synthetic default (table cells)
            self.bodyprs = []
            for s in (sp, lay_sp, mas_sp):
                if s is not None and s.find(P('txBody')) is not None and s.find(P('txBody')).find(A('bodyPr')) is not None:
                    self.bodyprs.append(s.find(P('txBody')).find(A('bodyPr')))
        def body(self, attr, default=None):
            for b in self.bodyprs:
                if b.get(attr) is not None: return b.get(attr)
            return default
        def autofit(self):
            for b in self.bodyprs:
                for k in ('spAutoFit', 'normAutofit', 'noAutofit'):
                    if b.find(A(k)) is not None: return k
            return None
        def pchain(self, pPr, lvl):
            ch = [pPr] if pPr is not None else []
            for l in self.lsts:
                e = lvl_el(l, lvl)
                if e is not None: ch.append(e)
            if self.tail is not None: ch.append(self.tail)
            if self.kind is None:
                e = lvl_el(PRESDEF, lvl) if PRESDEF is not None else None
                if e is not None: ch.append(e)
            return ch

    def pattr(chain, name):
        for e in chain:
            if e.get(name) is not None: return e.get(name)
        return None
    def pchild(chain, tags):
        for e in chain:
            for t in tags:
                c = e.find(A(t))
                if c is not None: return c
        return None
    def rprop(rchain, attr=None, child=None):
        for e in rchain:
            if e is None: continue
            if attr and e.get(attr) is not None: return e.get(attr)
            if child:
                c = e.find(A(child))
                if c is not None: return c
        return None
    def run_style(rchain):
        sz = rprop(rchain, attr='sz')
        lat = rprop(rchain, child='latin')
        col = color_of(rprop(rchain, child='solidFill'))
        base = rprop(rchain, attr='baseline'); spc = rprop(rchain, attr='spc')
        return {'fs': int(sz) / 100 * PT if sz else 18.0 * PT, 'b': rprop(rchain, attr='b') == '1', 'i': rprop(rchain, attr='i') == '1',
                'u': (rprop(rchain, attr='u') or 'none') != 'none', 'color': css_color(col) if col else '#000000',
                'font': font_css(lat.get('typeface')) if lat is not None else FONTMAP[0][1], 'base': int(base) if base else 0,
                'ls': round(int(spc) / 100 * PT, 2) if spc else 0}
    ALIGN = {'l': 'left', 'ctr': 'center', 'r': 'right', 'just': 'justify'}

    # ---- OMML -> TeX (the constructs Keynote's equations use)
    UNI = {'∼': r'\sim ', '≈': r'\approx ', '×': r'\times ', '≤': r'\leq ', '≥': r'\geq ', '∝': r'\propto ', '→': r'\rightarrow ', '⇒': r'\Rightarrow ',
           '±': r'\pm ', '⊕': r'\oplus ', '⊙': r'\odot ', '∞': r'\infty ', 'μ': r'\mu ', 'δ': r'\delta ', 'Δ': r'\Delta ', 'π': r'\pi ', 'ρ': r'\rho ',
           'σ': r'\sigma ', 'τ': r'\tau ', 'α': r'\alpha ', 'β': r'\beta ', 'γ': r'\gamma ', 'λ': r'\lambda ', '⋆': r'\star ', '★': r'\star ', '−': '-', '≲': r'\lesssim ', '≳': r'\gtrsim ',
           'κ': r'\kappa ', 'φ': r'\phi ', 'ϕ': r'\phi ', 'θ': r'\theta ', 'ω': r'\omega ', 'Ω': r'\Omega ', 'ν': r'\nu ', 'ε': r'\epsilon ', 'η': r'\eta ', 'χ': r'\chi ', '⋅': r'\cdot ', '·': r'\cdot ',
           '≡': r'\equiv ', '≠': r'\neq ', '≪': r'\ll ', '≫': r'\gg ', '∂': r'\partial ', '∑': r'\sum ', '∫': r'\int ', '√': r'\surd ', '∘': r'\circ ', '°': r'^{\circ}', '′': "'", 'ℓ': r'\ell '}
    ACCENT = {'̇': r'\dot', '˙': r'\dot', '̈': r'\ddot', '¨': r'\ddot', '̂': r'\hat', '^': r'\hat', '̃': r'\tilde', '~': r'\tilde', '̄': r'\bar', '¯': r'\bar', '⃗': r'\vec', '→': r'\vec'}
    def tex_text(t):
        out = ''
        for ch in t:
            if ch in UNI: out += UNI[ch]
            elif ch in '#$%&_{}': out += '\\' + ch
            elif ch == ' ': out += r'\ '
            else: out += ch
        return re.sub(r'(\d),(\d)', r'\1{,}\2', out)
    def omml(e):
        t = tagname(e)
        kids = lambda: ''.join(omml(c) for c in e)
        sub = lambda n: omml(e.find(M_(n))) if e.find(M_(n)) is not None else ''
        if t == 'r':
            txt = ''.join(x.text or '' for x in e.findall(M_('t')))
            rp = e.find(M_('rPr'))
            sty = rp.find(M_('sty')) if rp is not None else None
            scr = rp.find(M_('scr')) if rp is not None else None
            s = tex_text(txt)
            if scr is not None and re.search(r'[A-Za-z]', txt):
                cmd = {'script': r'\mathcal', 'double-struck': r'\mathbb', 'fraktur': r'\mathfrak', 'sans-serif': r'\mathsf', 'monospace': r'\mathtt'}.get(scr.get(M_('val')))
                if cmd: return '%s{%s}' % (cmd, s)
            if sty is not None and sty.get(M_('val')) == 'p' and re.search(r'[A-Za-z]', txt): return r'\mathrm{%s}' % s
            if sty is not None and sty.get(M_('val')) == 'b' and re.search(r'[A-Za-z]', txt): return r'\mathbf{%s}' % s
            return s
        if t == 'f':
            ty = e.find(M_('fPr') + '/' + M_('type'))
            if ty is not None and ty.get(M_('val')) == 'lin': return '{%s}/{%s}' % (sub('num'), sub('den'))
            return r'\frac{%s}{%s}' % (sub('num'), sub('den'))
        if t == 'sSub': return '{%s}_{%s}' % (sub('e'), sub('sub'))
        if t == 'sSup': return '{%s}^{%s}' % (sub('e'), sub('sup'))
        if t == 'sSubSup': return '{%s}_{%s}^{%s}' % (sub('e'), sub('sub'), sub('sup'))
        if t == 'rad':
            deg = sub('deg')
            return (r'\sqrt[%s]{%s}' % (deg, sub('e'))) if deg.strip() else r'\sqrt{%s}' % sub('e')
        if t == 'd': return r'\left(%s\right)' % kids()
        if t in ('limUpp', 'acc'):   # something set over the base: an accent when it is one
            lim = e.find(M_('lim')); raw = ''
            if lim is not None: raw = ''.join(x.text or '' for x in lim.iter(M_('t'))).strip()
            if t == 'acc':
                ch = e.find(M_('accPr') + '/' + M_('chr'))
                raw = ch.get(M_('val')) if ch is not None else '̂'
            if raw in ACCENT: return '%s{%s}' % (ACCENT[raw], sub('e'))
            return r'\overset{%s}{%s}' % (sub('lim'), sub('e'))
        if t == 'limLow': return r'\underset{%s}{%s}' % (sub('lim'), sub('e'))
        if t == 'bar': return r'\overline{%s}' % sub('e')
        if t == 'nary':
            ch = e.find(M_('naryPr') + '/' + M_('chr'))
            op = UNI.get(ch.get(M_('val')), r'\sum ') if ch is not None else r'\int '
            return '%s_{%s}^{%s}{%s}' % (op, sub('sub'), sub('sup'), sub('e'))
        if t in ('oMathPara', 'oMath', 'e', 'num', 'den', 'sub', 'sup', 'lim', 'deg'): return kids()
        if t.endswith('Pr') or t == 'ctrlPr': return ''
        warn('omml: unhandled', t)
        return kids()

    SCRIPT = dict(zip('ABCDEFGHIJKLMNOPQRSTUVWXYZ', '\U0001d49c\u212c\U0001d49e\U0001d49f\u2130\u2131\U0001d4a2\u210b\u2110\U0001d4a5\U0001d4a6\u2112\u2133\U0001d4a9\U0001d4aa\U0001d4ab\U0001d4ac\u211b\U0001d4ae\U0001d4af\U0001d4b0\U0001d4b1\U0001d4b2\U0001d4b3\U0001d4b4\U0001d4b5'))
    COLOR_VOTES = collections.Counter(); FONT_VOTES = collections.Counter()

    def text_html(tb, ctx, build_ranges=None, rl=None, clip=None, hl=True):
        """returns dict(html, base style, estimated size, has_text, math tex) for a txBody element"""
        if tb is None: return None
        paras = []
        for p in tb.findall(A('p')):
            pPr = p.find(A('pPr'))
            lvl = int(pPr.get('lvl', '0')) if pPr is not None else 0
            ch = ctx.pchain(pPr, lvl)
            rdef = [e.find(A('defRPr')) for e in ch]
            algn = pattr(ch, 'algn') or 'l'
            ls = pchild(ch, ['lnSpc'])
            lsp = 1.0
            if ls is not None and ls.find(A('spcPct')) is not None: lsp = max(0.5, int(ls.find(A('spcPct')).get('val')) / 100000)
            sb = pchild(ch, ['spcBef'])
            after = int(sb.find(A('spcPts')).get('val')) / 100 * PT if sb is not None and sb.find(A('spcPts')) is not None else 0
            bu = pchild(ch, ['buNone', 'buChar', 'buBlip', 'buAutoNum'])
            btype = None; blip = None; numfmt = '%d.'; buchar = None
            if bu is not None and not bu.tag.endswith('buNone'):
                btype = 'num' if bu.tag.endswith('buAutoNum') else 'blip' if bu.tag.endswith('buBlip') else 'char'
                if btype == 'char' and bu.get('char') not in (None, '', '\u2022'): buchar = bu.get('char')
                if btype == 'num':
                    ty = bu.get('type', 'arabicPeriod')
                    numfmt = '%d)' if ty == 'arabicParenR' else '(%d)' if ty == 'arabicParenBoth' else '%d' if ty == 'arabicPlain' else '%d.'
                if btype == 'blip':
                    bl = bu.find(A('blip'))
                    if bl is not None and rl and bl.get(R_('embed')) in rl:
                        blip = rl[bl.get(R_('embed'))][1]; media_use(blip, 64)
                    else: btype = 'char'
            marL = int(pattr(ch, 'marL') or 0) / EMU
            runs = []; tex = []; plain = ''
            for c in p:
                t = tagname(c)
                if t == 'r':
                    st = run_style([c.find(A('rPr'))] + rdef)
                    txt = c.find(A('t')).text or ''
                    parts = re.split('[\n\x0b ]', txt)   # a line break typed inside a run
                    for k, part in enumerate(parts):
                        if k: runs.append({'st': None, 't': '<br>', 'raw': ''})
                        if part: runs.append({'st': st, 't': esc(part, quote=False), 'raw': part})
                    plain += txt
                elif t == 'br':
                    runs.append({'st': None, 't': '<br>', 'raw': '', 'bfs': run_style([c.find(A('rPr'))] + rdef)['fs']})
                elif t == 'm':  # a14:m
                    tx = omml(c[0]).strip()
                    first = None
                    for rp in c.iter(A('rPr')):
                        first = rp; break
                    st = run_style([first] + rdef)
                    mm = re.fullmatch(r'\\mathcal\{([A-Z])\}|([A-Za-z])', tx)
                    if mm and len(p) > 2:   # a lone letter inside running text: plain (script / italic) text, not an equation
                        ch = SCRIPT.get(mm.group(1), mm.group(1)) if mm.group(1) else mm.group(2)
                        ps = run_style(rdef); st = dict(ps); st['i'] = not mm.group(1)
                        if mm.group(1): st['font'] = '"STIX Two Math","Apple Symbols","Cambria Math",serif'
                        runs.append({'st': st, 't': ch, 'raw': ch}); plain += ch
                        continue
                    tex.append((tx, st)); runs.append({'st': st, 't': '$' + esc(tx, quote=False) + '$', 'raw': 'xxxx'}); plain += 'x'
            est = run_style([p.find(A('endParaRPr'))] + rdef)
            fw = collections.Counter()
            for r in runs:
                if r['st']: fw[r['st']['font']] += max(1, len(r['raw']))
            lh = lsp * lh_of(fw.most_common(1)[0][0] if fw else est['font'])
            paras.append({'runs': runs, 'algn': algn, 'lh': lh, 'lsp': lsp, 'after': after, 'btype': btype, 'blip': blip, 'marL': marL, 'est': est, 'plain': plain, 'tex': tex,
                          'defst': run_style(rdef), 'numfmt': numfmt, 'buchar': buchar})
        has_text = any(p['plain'].strip() for p in paras)
        if not has_text: return {'has_text': False}
        while paras and not paras[-1]['plain'].strip(): paras.pop()  # trailing empty paragraphs
        alltex = [t for p in paras for t in p['tex']]
        if alltex and len(paras) == 1 and len([r for r in paras[0]['runs'] if r['st']]) == 1:
            return {'has_text': True, 'math': alltex[0][0], 'base': alltex[0][1]}
        # highlighted text: the pptx carries no highlight; ask the PDF
        if hl and PAGE is not None:
            for p in paras:
                for r in p['runs']:
                    if r['st'] and len(r['raw'].strip()) >= 3:
                        c = PAGE.highlight(r['raw'].strip(), clip)
                        if c: r['hl'] = c
        truns = [r for p in paras for r in p['runs'] if r['st']]
        def major(key):
            w = {}
            for r in truns: w[r['st'][key]] = w.get(r['st'][key], 0) + max(1, len(r['raw']))
            return max(w.items(), key=lambda kv: kv[1])[0]
        first = next(p for p in paras if p['plain'].strip())
        base = {k: major(k) for k in ('fs', 'color', 'font', 'b', 'i')}
        base['ls'] = 0
        base['algn'] = first['algn']; base['lh'] = first['lh']
        nchars = sum(len(r['raw']) for r in truns)
        def diff_css(st, ref):
            css = []
            if abs(st['fs'] - ref['fs']) > 0.05: css.append('font-size:%spx' % r1(st['fs']))
            if st['color'] != ref['color']: css.append('color:%s' % st['color'])
            if st['font'] != ref['font']: css.append('font-family:%s' % st['font'].replace('"', "'"))
            if st['b'] != ref['b']: css.append('font-weight:%s' % ('700' if st['b'] else '400'))
            if st['i'] != ref['i']: css.append('font-style:%s' % ('italic' if st['i'] else 'normal'))
            if abs(st.get('ls', 0) - ref.get('ls', 0)) > 0.05: css.append('letter-spacing:%spx' % r2(st.get('ls', 0)))
            return css
        items = []; estw = 0; esth = 0; ncount = 0; rawlines = []; minline = 1e9; nlines_all = 0; dbot_last = 0
        for k, p in enumerate(paras):
            tr = [r for r in p['runs'] if r['st']]
            if p['btype'] == 'num': ncount += 1
            # marker written out (so each line keeps its own height) when the item mixes sizes or the numbering is not "1."
            manual = p['btype'] in ('char', 'num') and (len(set(round(r['st']['fs']) for r in tr)) > 1 or (p['btype'] == 'num' and p['numfmt'] != '%d.'))
            plines = ''.join(r['raw'] if r['st'] else '\n' for r in p['runs']).split('\n')
            rawlines += [x for x in plines if x.strip()]; nlines_all += len(plines)
            # paragraph-level style: the smallest size (so the line height follows the text actually on
            # each line) and whatever all its runs share
            pst = dict(base)
            if tr:
                pst['fs'] = tr[0]['st']['fs'] if (p['btype'] in ('char', 'num') and not manual) else min([r['st']['fs'] for r in tr] + [r['bfs'] for r in p['runs'] if not r['st'] and 'bfs' in r])
                for key in ('color', 'font', 'b', 'i'):
                    vals = set(r['st'][key] for r in tr)
                    if len(vals) == 1: pst[key] = vals.pop()
            else:
                pst['fs'] = p['est']['fs']
            css = diff_css(pst, base)
            if p['algn'] != base['algn']: css.append('text-align:%s' % ALIGN.get(p['algn'], 'left'))
            if abs(p['lh'] - base['lh']) > 0.005: css.append('line-height:%s' % r2(p['lh']))
            gap = p['after'] if (k < len(paras) - 1 and p['after'] > 0.5) else 0
            if gap: css.append('margin-bottom:%spx' % r1(gap))
            inner = ''; lw = 0; lmax = pst['fs']; linefs = []
            def endline():
                nonlocal estw, esth, lw, lmax, minline
                estw = max(estw, lw + (p['marL'] if p['btype'] else 0)); esth += lmax * p['lh']; minline = min(minline, lmax * p['lh']); linefs.append(lmax); lw = 0; lmax = pst['fs']
            for r in p['runs']:
                if not r['st']:
                    bf = r.get('bfs', pst['fs'])
                    if bf > lmax + 0.5: inner += '<span style="font-size:%spx"><br></span>' % r1(bf); lmax = bf
                    else: inner += '<br>'
                    endline(); continue
                st = r['st']; t = r['t']
                rc = diff_css(st, pst)
                if st['u']: rc.append('text-decoration:underline')
                if r.get('hl'): rc.append('background-color:%s' % r['hl'])
                scale = 1.0
                if st['base'] <= -3000 or st['base'] >= 20000:   # Keynote's sub- and superscripts: two thirds the size, shifted
                    sup = st['base'] > 0; scale = 0.667
                    shift = -0.33 * st['base'] / 31999 if sup else 0.11
                    t = '<%s style="font-size:.667em;vertical-align:baseline;position:relative;top:%sem">%s</%s>' % ('sup' if sup else 'sub', r2(shift), t, 'sup' if sup else 'sub')
                elif st['base']: rc.append('position:relative;top:%sem' % r2(-st['base'] / 100000))
                inner += '<span style="%s">%s</span>' % (';'.join(rc), t) if rc else t
                lw += len(r['raw']) * st['fs'] * scale * (0.6 if st['b'] else 0.54) + len(r['raw']) * st.get('ls', 0); lmax = max(lmax, st['fs'])
            trailing = bool(tr) and p['runs'][-1]['st'] is None
            mark = p['est']['fs'] if trailing else 0
            strut = '<span style="font-size:%spx">\u200b</span>' % r1(mark) if mark > lmax + 0.5 else ''
            if strut: lmax = mark
            endline()
            esth += gap
            if not tr: inner = '<br>'
            elif trailing: inner += strut or '<br>'   # a break that ends the paragraph leaves an empty line
            half = (p['lsp'] - 1) * (p['lh'] / p['lsp']) / 2
            mtop = -half * linefs[0]; mbot = gap + half * linefs[-1]; dbot_last = half * linefs[-1]
            css = [c for c in css if not c.startswith('margin-bottom:')]
            if abs(mtop) > 0.7: css.append('margin-top:%spx' % r1(mtop))
            if abs(mbot) > 0.7: css.append('margin-bottom:%spx' % r1(mbot))
            if manual:
                m = max(p['marL'], pst['fs'] * 0.9); d = p['defst']
                css.append('padding-left:%spx;text-indent:-%spx' % (r1(m), r1(m)))
                inner = '<span style="display:inline-block;width:%spx;text-indent:0;font-size:%spx;color:%s;font-weight:400">%s</span>%s' % (
                    r1(m), r1(d['fs']), d['color'], (p['numfmt'] % ncount) if p['btype'] == 'num' else '&bull;', inner)
            elif p['btype'] == 'blip':
                m = max(p['marL'], pst['fs'] * 0.9)
                css.append('padding-left:%spx;text-indent:-%spx' % (r1(m), r1(m)))
                inner = '<span style="display:inline-block;width:%spx;text-indent:0"><img src="%s" alt="" style="height:0.8em;vertical-align:-0.05em"></span>%s' % (r1(m), media_ref(p['blip']), inner)
            elif p['marL'] > 0.5 and not p['btype']: css.append('margin-left:%spx' % r1(p['marL']))
            lt = p['btype'] if (p['btype'] in ('char', 'num') and not manual) else None
            if lt:
                css = [c for c in css if not c.startswith(('margin-top:', 'margin-bottom:'))]
                css.append('margin:%spx 0 %spx' % (r1(mtop) if abs(mtop) > 0.7 else '0', r1(mbot) if abs(mbot) > 0.7 else '0'))
            sa = ' style="%s"' % ';'.join(css) if css else ''
            items.append((k, lt, ('<li%s>%s</li>' if lt else '<p%s>%s</p>') % (sa, inner), ncount, p['marL'], p['buchar']))
        def join(its):
            s = ''; cur = None
            for k, b, h, n, marL, bc in its:
                if b != cur:
                    if cur: s += '</ul>' if cur == 'char' else '</ol>'
                    st = (['padding-left:%spx' % r1(marL)] if marL > 4 else []) + (["list-style-type:'%s '" % bc.replace("'", '')] if (bc and b == 'char') else [])
                    pad = ' style="%s"' % ';'.join(st) if st else ''
                    if b: s += '<ul%s>' % pad if b == 'char' else ('<ol start="%d"%s>' % (n, pad) if n > 1 else '<ol%s>' % pad)
                    cur = b
                s += h
            return s + (('</ul>' if cur == 'char' else '</ol>') if cur else '')
        if build_ranges:  # [(step, st, end)] -> one block per build step, so "build by bullet" reveals them in turn
            starts = sorted(set(st for _, st, _ in build_ranges))
            groups = []; cur = []
            for it in items:
                if it[0] in starts and cur: groups.append(cur); cur = []
                cur.append(it)
            if cur: groups.append(cur)
            body = ''.join('<div>%s</div>' % join(g) for g in groups)
            lead = 1 if groups and groups[0][0][0] not in starts else 0
        else:
            body = join(items); lead = 0
        return {'has_text': True, 'html': body, 'base': base, 'estw': estw, 'esth': esth, 'minline': minline if minline < 1e9 else base['fs'] * LH,
                'lead': lead, 'has_math': bool(alltex), 'lines': rawlines, 'nchars': nchars, 'nparas': len(paras),
                'plain_layout': len(set(p['algn'] for p in paras)) == 1 and not any(p['btype'] or p['marL'] > 0.5 for p in paras),
                'all_visible': nlines_all == len(rawlines), 'dbot': dbot_last}

    def base_css(t, vote=True):
        """element-level text style; color and font are written as tokens and dropped later where they equal the deck's"""
        b = t['base']
        if vote: COLOR_VOTES[b['color']] += t.get('nchars', 1); FONT_VOTES[b['font']] += t.get('nchars', 1)
        css = ['font-size:%spx' % r1(b['fs']), '\0C:%s\0' % b['color'], '\0F:%s\0' % b['font']]
        if b['b']: css.append('font-weight:700')
        if b['i']: css.append('font-style:italic')
        css.append('text-align:%s' % ALIGN.get(b['algn'], 'left'))
        css.append('line-height:%s' % r2(b['lh']))
        return css

    # ====================================================================== geometry
    def xfrm_of(el, tag=None):
        """dict(x, y, w, h, rot, fh, fv[, child space]) in px/deg or None"""
        if el is None: return None
        x = el.find(tag or A('xfrm'))
        if x is None: return None
        off, ext = x.find(A('off')), x.find(A('ext'))
        if off is None or ext is None: return None
        g = {'x': int(off.get('x')) / EMU, 'y': int(off.get('y')) / EMU, 'w': int(ext.get('cx')) / EMU, 'h': int(ext.get('cy')) / EMU,
             'rot': int(x.get('rot', '0')) / 60000, 'fh': x.get('flipH') == '1', 'fv': x.get('flipV') == '1'}
        co, ce = x.find(A('chOff')), x.find(A('chExt'))
        if co is not None and ce is not None:
            g['cx'], g['cy'], g['cw'], g['ch'] = int(co.get('x')) / EMU, int(co.get('y')) / EMU, int(ce.get('cx')) / EMU, int(ce.get('cy')) / EMU
        return g
    def to_abs(g, groups):
        x, y, w, h, rot = g['x'], g['y'], g['w'], g['h'], g['rot']
        for G in reversed(groups):
            sx = G['w'] / G['cw'] if G.get('cw') else 1; sy = G['h'] / G['ch'] if G.get('ch') else 1
            x = G['x'] + (x - G.get('cx', 0)) * sx; y = G['y'] + (y - G.get('cy', 0)) * sy; w *= sx; h *= sy
            fh, fv = g.get('_fh', g['fh']), g.get('_fv', g['fv'])
            if G['fh']: x = 2 * G['x'] + G['w'] - x - w; fh = not fh; rot = -rot
            if G['fv']: y = 2 * G['y'] + G['h'] - y - h; fv = not fv; rot = -rot
            g = dict(g); g['_fh'], g['_fv'] = fh, fv
            if abs(G['rot']) > 0.01:
                th = math.radians(G['rot']); gx, gy = G['x'] + G['w'] / 2, G['y'] + G['h'] / 2
                cx, cy = x + w / 2 - gx, y + h / 2 - gy
                nx, ny = gx + cx * math.cos(th) - cy * math.sin(th), gy + cx * math.sin(th) + cy * math.cos(th)
                x, y = nx - w / 2, ny - h / 2; rot += G['rot']
        return {'x': x, 'y': y, 'w': w, 'h': h, 'rot': rot, 'fh': g.get('_fh', g['fh']), 'fv': g.get('_fv', g['fv'])}
    def norm_rot(r):
        r = ((r % 360) + 360) % 360
        return r - 360 if r > 180 else r
    def geom_css(g, auto_h=False):
        s = 'left:%spx;top:%spx;width:%spx;height:%s' % (r1(g['x']), r1(g['y']), r1(max(g['w'], 1)), 'auto' if auto_h else r1(max(g['h'], 1)) + 'px')
        r = norm_rot(g['rot'])
        if abs(r) > 0.01: s += ';transform:rotate(%sdeg)' % r2(r)
        return s

    # ====================================================================== media
    MEDIA = {}      # zip path -> {'need': max px width needed, 'out': filename, ...}
    def media_use(zpath, need_w):
        m = MEDIA.setdefault(zpath, {'need': 0})
        m['need'] = max(m['need'], need_w)
        return m
    def media_ref(zpath):
        return '\0MEDIA:%s\0' % zpath  # resolved after all slides are read
    GIFINFO = {}
    def gif_frames(zpath):
        if zpath not in GIFINFO:
            try: GIFINFO[zpath] = getattr(Image.open(io.BytesIO(Z.read(zpath))), 'n_frames', 1)
            except Exception: GIFINFO[zpath] = 1
        return GIFINFO[zpath]

    # ====================================================================== shapes
    def attrs(d): return ''.join(' %s="%s"' % (k, esc(str(v))) for k, v in d.items() if v is not None)

    class Leaf:
        def __init__(self, ids, name, kind, key):
            self.ids, self.name, self.kind, self.key = ids, name, kind, key
            self.attrs = {}; self.cls = ''; self.style = ''; self.inner = ''; self.video = None; self.box = None

    def cust_paths(spPr):
        """[(w, h, d, closed)] for a custGeom"""
        out = []
        cg = spPr.find(A('custGeom'))
        if cg is None: return out
        for path in cg.findall(A('pathLst') + '/' + A('path')):
            pw, ph = float(path.get('w', '0')), float(path.get('h', '0'))
            d = ''; closed = False
            for c in path:
                t = tagname(c)
                pts = ' '.join('%s,%s' % (pt.get('x'), pt.get('y')) for pt in c.findall(A('pt')))
                if t == 'moveTo': d += 'M' + pts
                elif t == 'lnTo': d += 'L' + pts
                elif t == 'cubicBezTo': d += 'C' + pts
                elif t == 'quadBezTo': d += 'Q' + pts
                elif t == 'close': d += 'Z'; closed = True
                else: warn('custGeom: unhandled', t)
            out.append((pw, ph, d, closed))
        return out

    def clip_polygon(spPr, sx=1.0, sy=1.0):
        """CSS clip-path for a picture's outline (custGeom). An outline may have several parts (and holes):
        they are stitched into one even-odd polygon by zero-width bridges. sx, sy shrink it about its center
        (for a stroke drawn along the outline, whose inner half hides the picture's rim)."""
        path = spPr.find(A('custGeom') + '/' + A('pathLst') + '/' + A('path'))
        if path is None: return None
        pw, ph = float(path.get('w', '0')), float(path.get('h', '0'))
        if pw <= 0 or ph <= 0: return None
        subs = []; pts = None; cur = None
        for c in path:
            t = tagname(c)
            P_ = [(float(pt.get('x')), float(pt.get('y'))) for pt in c.findall(A('pt'))]
            if t == 'moveTo' and P_:
                pts = [P_[0]]; subs.append(pts); cur = P_[0]
            elif t == 'lnTo' and P_ and pts is not None: pts.append(P_[0]); cur = P_[0]
            elif t == 'cubicBezTo' and len(P_) == 3 and cur and pts is not None:
                for k in range(1, 9):
                    u = k / 8; v = 1 - u
                    pts.append((v ** 3 * cur[0] + 3 * v * v * u * P_[0][0] + 3 * v * u * u * P_[1][0] + u ** 3 * P_[2][0],
                                v ** 3 * cur[1] + 3 * v * v * u * P_[0][1] + 3 * v * u * u * P_[1][1] + u ** 3 * P_[2][1]))
                cur = P_[2]
        subs = [s for s in subs if len(s) >= 3]
        if not subs: return None
        allp = [pt for sub in subs for pt in sub]
        xs = [x for x, _ in allp]; ys = [y for _, y in allp]
        if len(subs) == 1 and len(allp) <= 5 and min(xs) <= 1 and min(ys) <= 1 and max(xs) >= pw - 1 and max(ys) >= ph - 1 and all((x < 1 or x > pw - 1) and (y < 1 or y > ph - 1) for x, y in allp):
            return None  # just the rectangle
        tol = max(pw, ph) * 0.0012
        def thin(s):  # traced backgrounds have thousands of points: drop those that do not change the outline
            if len(s) < 40: return s
            keep = [False] * len(s); keep[0] = keep[-1] = True
            stack = [(0, len(s) - 1)]
            while stack:
                a, b = stack.pop()
                if b - a < 2: continue
                ax, ay = s[a]; bx, by = s[b]; dx, dy = bx - ax, by - ay; L = math.hypot(dx, dy)
                best = 0; bi = -1
                for i in range(a + 1, b):
                    px, py = s[i]
                    d = abs((px - ax) * dy - (py - ay) * dx) / L if L > 1e-9 else math.hypot(px - ax, py - ay)
                    if d > best: best = d; bi = i
                if best > tol: keep[bi] = True; stack.append((a, bi)); stack.append((bi, b))
            return [pt for pt, k in zip(s, keep) if k]
        subs = [thin(s) for s in subs]
        subs = [s for s in subs if len(s) >= 3]
        if not subs: return None
        out = []
        home = subs[0][0]
        for k, sub in enumerate(subs):
            out += sub + [sub[0]]
            if k > 0: out.append(home)
        def fx(x): return r1((50 + (x / pw * 100 - 50) * sx))
        def fy(y): return r1((50 + (y / ph * 100 - 50) * sy))
        return 'polygon(evenodd, %s)' % ','.join('%s%% %s%%' % (fx(x), fy(y)) for x, y in out)

    def gradient_svg(paths, g, fill, ln):
        """a custom outline with a gradient fill: plain inline SVG (freeform shapes take solid fills only)"""
        pw, ph = paths[0][0], paths[0][1]
        gid = 'g%d' % (abs(hash(fill['css'])) % 10 ** 8)
        if fill.get('kind') == 'linear':
            th = math.radians(fill.get('ang', 180))
            dx, dy = math.sin(th), -math.cos(th)
            grad = '<linearGradient id="%s" x1="%s" y1="%s" x2="%s" y2="%s">' % (gid, r2(0.5 - dx / 2), r2(0.5 - dy / 2), r2(0.5 + dx / 2), r2(0.5 + dy / 2))
            end = '</linearGradient>'
        else:
            grad = '<radialGradient id="%s" r="70.7%%">' % gid; end = '</radialGradient>'
        defs = '<defs>%s%s%s</defs>' % (grad, ''.join('<stop offset="%s%%" stop-color="%s" stop-opacity="%s"/>' % (r1(p), c[0], r2(c[1])) for p, c in fill['stops']), end)
        stroke = ' stroke="%s" stroke-width="%s" vector-effect="non-scaling-stroke"' % (ln['color'], r1(ln['w'])) if ln else ''
        tf = ''
        if g['fh'] or g['fv']: tf = ' transform="translate(%s,%s) scale(%s,%s)"' % (pw if g['fh'] else 0, ph if g['fv'] else 0, -1 if g['fh'] else 1, -1 if g['fv'] else 1)
        return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 %s %s" preserveAspectRatio="none" style="width:100%%;height:100%%;display:block;overflow:visible">%s<g%s>%s</g></svg>' % (
            r1(pw), r1(ph), defs, tf, ''.join('<path d="%s" fill="url(#%s)"%s/>' % (d, gid, stroke) for _, _, d, _ in paths))

    STAR5 = 'M' + 'L'.join('%s,%s' % (r1(50 + (50 if k % 2 == 0 else 19.1) * math.cos(math.radians(-90 + 36 * k)) / 0.951),
                                       r1(52.6 + (50 if k % 2 == 0 else 19.1) * math.sin(math.radians(-90 + 36 * k)) / 0.905 * 0.951)) for k in range(10)) + 'Z'

    # ====================================================================== tables
    TBLSTYLES = {}
    if 'ppt/tableStyles.xml' in ZNAMES:
        for ts in xml('ppt/tableStyles.xml').iter(A('tblStyle')):
            TBLSTYLES[ts.get('styleId')] = ts
    def tblpart(style, part):
        """(text dict, fill, borders dict) of one part of a table style"""
        e = style.find(A(part)) if style is not None else None
        if e is None: return None
        tx = e.find(A('tcTxStyle')); tcs = e.find(A('tcStyle'))
        out = {'color': None, 'b': None, 'fill': 'unset', 'bdr': {}}
        if tx is not None:
            c = color_of(tx)
            if c: out['color'] = css_color(c)
            if tx.get('b') in ('on', 'off'): out['b'] = tx.get('b') == 'on'
        if tcs is not None:
            fl = tcs.find(A('fill'))
            if fl is not None:
                if fl.find(A('noFill')) is not None: out['fill'] = None
                else:
                    c = color_of(fl.find(A('solidFill')))
                    if c: out['fill'] = css_color(c)
            bd = tcs.find(A('tcBdr'))
            if bd is not None:
                for side in bd:
                    ln = side.find(A('ln'))
                    if ln is not None: out['bdr'][tagname(side)] = line_of(ln=ln)   # None = explicitly no line
        return out
    def border_css(ln):
        if not ln: return 'none'
        return '%spx %s %s' % (r1(max(ln['w'], 1)), 'dotted' if ln['dash'] == 'dotted' else 'dashed' if ln['dash'] else 'solid', ln['color'])

    # ====================================================================== slide conversion
    BUILD_TX = {}
    def convert_slide(idx, spath):
        root = xml(spath)
        rl = rels(spath)
        lay_path = [t for ty, t in rl.values() if ty == 'slideLayout'][0]
        lay = layout(lay_path)
        leaves = []

        def insets(ctx):
            return [int(ctx.body(k, d)) / EMU for k, d in (('tIns', 45720), ('rIns', 91440), ('bIns', 45720), ('lIns', 91440))]

        def path_leaf(myids, name, g, d, vb, fill, ln, closed):
            lf = Leaf(myids, name, 'path', 'path:' + name + ':' + d[:60])
            lf.cls = 'kh-shape kh-shape-path'; lf.style = geom_css(g)
            lf.attrs = {'data-d': d, 'data-vb': vb}
            if fill: lf.attrs['data-path-fill'] = fill['css']
            if ln:
                lf.attrs['data-stroke'] = ln['color']; lf.attrs['data-stroke-width'] = r1(max(ln['w'], 0.5))
                lf.attrs.update(end_attrs(ln) if not closed else ({'data-dash': ln['dash']} if ln['dash'] else {}))
            if g['fh'] or g['fv']: lf.attrs['data-flip'] = ('h' if g['fh'] else '') + ('v' if g['fv'] else '')
            return lf

        def do_sp(sp, groups, ids, nvtag='nvSpPr'):
            nv = sp.find(P(nvtag)).find(P('cNvPr'))
            sid, name = nv.get('id'), nv.get('name', '')
            ph = ph_of(sp)
            if ph is not None and ph.get('type') in ('sldNum', 'dt', 'ftr'): return
            lay_sp = find_ph(lay, ph) if ph is not None else None
            mas_sp = find_ph(master, ph) if ph is not None else None
            spPr = sp.find(P('spPr'))
            g0 = xfrm_of(spPr) or xfrm_of(lay_sp.find(P('spPr')) if lay_sp is not None else None) or xfrm_of(mas_sp.find(P('spPr')) if mas_sp is not None else None)
            if g0 is None: warn('slide', idx, 'no geometry for', name); return
            g = to_abs(g0, groups)
            ctx = TextCtx(sp, lay_sp, mas_sp, ph.get('type', 'body') if ph is not None else None)
            prst = spPr.find(A('prstGeom')).get('prst') if spPr is not None and spPr.find(A('prstGeom')) is not None else None
            if nvtag == 'nvCxnSpPr': prst = 'line'
            cust = spPr is not None and spPr.find(A('custGeom')) is not None
            label = prst == 'line'    # text on a "line": a free-standing label (see below)
            ranges = BUILD_TX.get(sid)
            clip = None if label else (g['x'] - 40, g['y'] - 40, g['x'] + g['w'] + 40, g['y'] + g['h'] + 40)
            t = text_html(sp.find(P('txBody')), ctx, ranges, rl, clip) or {'has_text': False}
            fill = fill_of(spPr, g['fh'], g['fv'], g['rot'], rl); ln = line_of(spPr)
            if fill and fill.get('image'): media_use(fill['image'], g['w'])
            myids = ids + [sid]
            shadow = shadow_css(spPr)

            # ---- lines. A "line" that carries text is not a line at all: Keynote exports some labels that way,
            # with a dummy 100 pt box; fill and stroke are then the label's background and border.
            if prst == 'line' and not t['has_text']:
                if ln:
                    x0, x1 = (g['w'], 0) if g['fh'] else (0, g['w']); y0, y1 = (g['h'], 0) if g['fv'] else (0, g['h'])
                    L = math.hypot(x1 - x0, y1 - y0) or 1
                    ang = math.degrees(math.atan2(y1 - y0, x1 - x0)) + g['rot']
                    sw = max(ln['w'], 1); hh = max(sw * 3.2, 12) + 8
                    cx, cy = g['x'] + g['w'] / 2, g['y'] + g['h'] / 2
                    lf = Leaf(myids, name, 'line', 'line')
                    lf.cls = 'kh-shape kh-shape-line'
                    lf.style = geom_css({'x': cx - L / 2, 'y': cy - hh / 2, 'w': L, 'h': hh, 'rot': ang})
                    lf.attrs = {'data-stroke': ln['color'], 'data-stroke-width': r1(sw)}; lf.attrs.update(end_attrs(ln))
                    lf.box = (cx - L / 2, cy - hh / 2, L, hh)
                    leaves.append(lf)
                return

            # ---- equations
            if t.get('math'):
                lf = Leaf(myids, name, 'math', 'math:' + t['math'])
                lf.cls = 'kh-math'
                COLOR_VOTES[t['base']['color']] += 1
                lf.style = geom_css(g) + ';\0C:%s\0' % ('#ffffff' if t['base']['color'] == '#fefefe' else t['base']['color'])
                lf.attrs = {'data-tex': t['math'], 'data-fs': r1(t['base']['fs']), 'data-fit': '1'}
                leaves.append(lf); return

            # ---- custom outlines and stars: a freeform shape (plus a text box when the shape carries text)
            if cust or prst == 'star5':
                paths = cust_paths(spPr) if cust else [(100.0, 100.0, STAR5, True)]
                degenerate = cust and (g['w'] < 0.6 or g['h'] < 0.6 or not paths or paths[0][0] <= 0 or paths[0][1] <= 0)
                if degenerate:
                    if ln and (g['w'] >= 0.6 or g['h'] >= 0.6):    # a straight line drawn as an outline
                        L = max(g['w'], g['h']); sw = max(ln['w'], 1); hh = max(sw * 3.2, 12) + 8
                        cx, cy = g['x'] + g['w'] / 2, g['y'] + g['h'] / 2
                        lf = Leaf(myids, name, 'line', 'line')
                        lf.cls = 'kh-shape kh-shape-line'
                        lf.style = geom_css({'x': cx - L / 2, 'y': cy - hh / 2, 'w': L, 'h': hh, 'rot': g['rot'] + (90 if g['h'] > g['w'] else 0)})
                        lf.attrs = {'data-stroke': ln['color'], 'data-stroke-width': r1(sw)}; lf.attrs.update(end_attrs(ln))
                        leaves.append(lf)
                elif fill or ln:
                    if fill and fill.get('stops'):
                        lf = Leaf(myids, name, 'svg', 'svg:' + name)
                        lf.cls = 'kh-html'; lf.style = geom_css(g) + ';overflow:visible'; lf.inner = gradient_svg(paths, g, fill, ln)
                    else:
                        lf = path_leaf(myids, name, g, ''.join(p[2] for p in paths), '%s %s' % (r1(paths[0][0]), r1(paths[0][1])), fill, ln, all(p[3] for p in paths))
                    if shadow: lf.style += ';' + shadow.replace('box-shadow:', 'filter:drop-shadow(') + ')'
                    lf.box = (g['x'], g['y'], g['w'], g['h'])
                    leaves.append(lf)
                if not t['has_text']: return
                fill = None; ln = None; prst = 'rect'; shadow = None

            if not t['has_text'] and not fill and not ln: return

            css = []; shape_cls = None
            if prst == 'ellipse': shape_cls = 'ellipse'
            elif prst == 'triangle': shape_cls = 'triangle'
            elif prst == 'diamond': shape_cls = 'diamond'
            elif prst not in ('rect', 'roundRect', 'line', None): warn('slide', idx, 'shape', prst, 'drawn as a rectangle')
            if prst == 'roundRect':
                adj = 16667
                gd = spPr.find(A('prstGeom') + '/' + A('avLst') + '/' + A('gd'))
                if gd is not None: adj = int(gd.get('fmla').split()[-1])
                css.append('border-radius:%spx' % r1(min(g['w'], g['h']) * adj / 100000))
            gg = dict(g)
            if fill: css.append('background:' + fill['css'])
            if shadow: css.append(shadow if (fill or ln or not t['has_text']) else shadow.replace('box-shadow:', 'text-shadow:'))
            lf = Leaf(myids, name, 'text' if t['has_text'] else 'shape', ('text:' + name) if t['has_text'] else 'shape:' + name)
            if fill and fill.get('data'): lf.attrs['data-fill'] = fill['data']
            if t['has_text']:
                tcss = base_css(t); ins = insets(ctx)
                anchor = ctx.body('anchor', 't')
                wrap_none = ctx.body('wrap', 'square') == 'none'
                hh = t['esth'] + ins[0] + ins[2]; ww = t['estw'] + ins[1] + ins[3] + 6
                if label:
                    # where the label really sits: the PDF knows; failing that, the dummy box's first corner
                    al = t['base']['algn']
                    loc = PAGE.locate(t['lines'], near=(g['x'], g['y'])) if PAGE is not None else None
                    if loc and abs(loc[4]) < 1:
                        bw = (loc[2] - loc[0]) + ins[1] + ins[3] + 4; bh = max(hh, (loc[3] - loc[1]) + ins[0] + ins[2] - 6)
                        gg.update(x=(loc[0] + loc[2]) / 2 - bw / 2, y=(loc[1] + loc[3]) / 2 - bh / 2, w=bw, h=bh, rot=0)
                    elif loc:
                        gg.update(x=(loc[0] + loc[2]) / 2 - ww / 2, y=(loc[1] + loc[3]) / 2 - hh / 2, w=ww, h=hh, rot=loc[4])
                    else:
                        gg.update(x=g['x'] - (ww if al == 'r' else 0 if al == 'l' else ww / 2), y=g['y'] - hh / 2, w=ww, h=hh, rot=0)
                    anchor = 'ctr'; wrap_none = True
                else:
                    snapped = False
                    if PAGE is not None and abs(norm_rot(g['rot'])) < 0.5 and 0 < len(t['lines']) <= 10 and g['h'] >= 3 and t['all_visible']:
                        # Where Keynote really drew the block (the export drops things that move it: trailing empty
                        # lines, its own line metrics). Shift the box when the PDF disagrees by more than a few pixels.
                        ecy = g['y'] + g['h'] / 2 + (ins[0] - ins[2]) / 2 if anchor == 'ctr' else g['y'] + g['h'] - ins[2] - t['esth'] / 2 if anchor == 'b' else g['y'] + ins[0] + t['esth'] / 2
                        al = t['base']['algn']
                        ecx = g['x'] + g['w'] / 2
                        ecy -= t['dbot']
                        loc = PAGE.locate_exact(t['lines'], (ecx, ecy), max(160, 3 * t['minline']))
                        if loc:
                            snapped = True
                            dy = (loc[1] + loc[3]) / 2 - ecy
                            if abs(dy) > 6: gg['y'] += dy
                            if t['plain_layout']:
                                dx = (loc[0] - (g['x'] + ins[3])) if al == 'l' else (loc[2] - (g['x'] + g['w'] - ins[1])) if al == 'r' else ((loc[0] + loc[2]) / 2 - (g['x'] + g['w'] / 2 + (ins[3] - ins[1]) / 2))
                                if abs(dx) > 6: gg['x'] += dx
                    if PAGE is not None and not snapped: PAGE.claim(t['lines'], (g['x'], g['y'], g['w'], g['h']))
                    if gg['h'] < 3:  # a text box collapsed onto a line: give it the height of its text, placed by its anchor
                        gg['y'] = gg['y'] - (hh / 2 if anchor == 'ctr' else hh if anchor == 'b' else 0); gg['h'] = hh
                    # a box Keynote sized to its text, exactly as tall as the lines typed: nothing was wrapped there,
                    # so nothing may wrap here (fonts never measure quite the same)
                    elif not wrap_none and ctx.autofit() == 'spAutoFit' and (g['h'] - ins[0] - ins[2]) <= t['esth'] + 0.45 * t['minline']:
                        wrap_none = True
                if ln:  # the stroke straddles the outline; a CSS border lies inside the box
                    gg.update(x=gg['x'] - ln['w'] / 2, y=gg['y'] - ln['w'] / 2, w=gg['w'] + ln['w'], h=gg['h'] + ln['w'])
                    css.append('border:%spx %s %s' % (r1(ln['w']), 'dotted' if ln['dash'] == 'dotted' else 'dashed' if ln['dash'] else 'solid', ln['color']))
                if wrap_none: tcss.append('white-space:nowrap')
                if gg['w'] < 3: warn('slide', idx, 'zero-width text box', name)
                body = '<div class="kh-body" style="padding:%spx %spx %spx %spx">%s</div>' % (r1(ins[0]), r1(ins[1]), r1(ins[2]), r1(ins[3]), t['html'])
                if shape_cls:
                    lf.cls = 'kh-shape kh-shape-' + shape_cls
                    if anchor != 'ctr': tcss.append('justify-content:' + ('flex-start' if anchor == 't' else 'flex-end'))
                else:
                    lf.cls = 'kh-text' + (' kh-valign-middle' if anchor == 'ctr' else ' kh-valign-bottom' if anchor == 'b' else '')
                lf.style = ';'.join([geom_css(gg)] + tcss + css)
                lf.inner = body
                if t.get('has_math'): lf.attrs['data-inline-math'] = '1'
                if ranges:
                    lf.attrs['data-build-items'] = '1'
                    if t.get('lead'): lf.attrs['data-build-from'] = '2'
            else:
                if ln:
                    gg.update(x=g['x'] - ln['w'] / 2, y=g['y'] - ln['w'] / 2, w=g['w'] + ln['w'], h=g['h'] + ln['w'])
                    css.append('border:%spx %s %s' % (r1(ln['w']), 'dotted' if ln['dash'] == 'dotted' else 'dashed' if ln['dash'] else 'solid', ln['color']))
                lf.cls = 'kh-shape kh-shape-' + (shape_cls or 'rect')
                lf.style = ';'.join([geom_css(gg)] + css)
                lf.inner = '<div class="kh-body"></div>'
            lf.box = (gg['x'], gg['y'], gg['w'], gg['h'])
            leaves.append(lf)

        def do_pic(pic, groups, ids):
            nvp = pic.find(P('nvPicPr'))
            nv = nvp.find(P('cNvPr'))
            sid, name = nv.get('id'), nv.get('name', '')
            spPr = pic.find(P('spPr'))
            g0 = xfrm_of(spPr)
            if g0 is None: return
            g = to_abs(g0, groups)
            bf = pic.find(P('blipFill'))
            blip = bf.find(A('blip'))
            target = rl[blip.get(R_('embed'))][1]
            sr = bf.find(A('srcRect'))
            l, t, r, b = [(int(sr.get(k, '0')) / 100000 if sr is not None else 0) for k in 'ltrb']
            wf, hf = max(1 - l - r, 0.001), max(1 - t - b, 0.001)
            ln = line_of(spPr)
            css = []
            gg = dict(g)
            masked = spPr.find(A('custGeom')) is not None and clip_polygon(spPr) is not None
            if ln and not masked:
                gg.update(x=g['x'] - ln['w'] / 2, y=g['y'] - ln['w'] / 2, w=g['w'] + ln['w'], h=g['h'] + ln['w'])
                css.append('border:%spx solid %s' % (r1(ln['w']), ln['color']))
            prst = spPr.find(A('prstGeom')).get('prst') if spPr.find(A('prstGeom')) is not None else 'rect'
            if prst == 'ellipse': css.append('border-radius:50%;overflow:hidden')
            elif prst == 'roundRect': css.append('border-radius:%spx;overflow:hidden' % r1(min(g['w'], g['h']) * 0.16667))
            elif prst != 'rect': warn('slide', idx, 'picture mask', prst, 'ignored on', name)
            if spPr.find(A('custGeom')) is not None:
                # a stroke along the mask (typically in the background color, to trim the rim) cannot be drawn
                # with CSS on a clipped box: pull the mask in by the half of the stroke that covers the picture
                k = ln['w'] if ln else 0
                cp = clip_polygon(spPr, max(0.2, 1 - k / max(g['w'], 1)), max(0.2, 1 - k / max(g['h'], 1)))
                if cp: css.append('clip-path:' + cp)
            sh = shadow_css(spPr)
            if sh: css.append(sh)
            if spPr.find(A('effectLst') + '/' + A('reflection')) is not None:
                css.append('-webkit-box-reflect:below 0px linear-gradient(transparent 55%, rgba(0,0,0,.2))')
            am = blip.find(A('alphaModFix'))
            if am is not None: css.append('opacity:%s' % r2(int(am.get('amt')) / 100000))
            vf = nvp.find(P('nvPr') + '/' + A('videoFile'))
            ids2 = ids + [sid]
            crop_css = ''
            cropped = sr is not None and (l or t or r or b)
            if cropped: crop_css = 'left:%s%%;top:%s%%;width:%s%%;height:%s%%' % (r2(-l / wf * 100), r2(-t / hf * 100), r2(100 / wf), r2(100 / hf))
            gifv = HAVE_FF and vf is None and target.lower().endswith('.gif') and Z.getinfo(target).file_size > 4e6 and gif_frames(target) > 1
            if vf is not None or gifv:
                vt = rl[vf.get(R_('link'))][1] if vf is not None else target
                m = MEDIA.setdefault(vt, {'need': 0})
                m['video'] = True; m['gif'] = gifv; m['need'] = max(m['need'], g['w'] / wf)
                lf = Leaf(ids2, name, 'video', 'video:' + vt)
                lf.cls = 'kh-video'; lf.style = ';'.join([geom_css(gg)] + css)
                lf.video = {'src': vt, 'poster': None if gifv else target, 'gif': gifv, 'box': (g['x'], g['y'], g['w'], g['h']),
                            'crop': (';position:absolute;' + crop_css) if cropped else ''}
                if cropped: lf.style += ';overflow:hidden'
                lf.box = (gg['x'], gg['y'], gg['w'], gg['h'])
                leaves.append(lf); return
            media_use(target, g['w'] / wf)
            lf = Leaf(ids2, name, 'image', 'image:' + target)
            lf.cls = 'kh-image' + (' kh-cropped' if cropped else '')
            gcss = geom_css(gg)
            if g['fh'] or g['fv']:  # mirror the whole picture box
                sc = ' scale(%d,%d)' % (-1 if g['fh'] else 1, -1 if g['fv'] else 1)
                gcss = gcss + sc if 'transform:' in gcss else gcss + ';transform:rotate(0deg)' + sc
            lf.style = ';'.join([gcss] + css)
            lf.inner = '<img src="%s" alt="%s"%s>' % (media_ref(target), esc(name), ' style="%s"' % crop_css if crop_css else '')
            lf.box = (gg['x'], gg['y'], gg['w'], gg['h'])
            leaves.append(lf)

        def do_table(gf, groups, ids):
            nv = gf.find(P('nvGraphicFramePr')).find(P('cNvPr'))
            sid, name = nv.get('id'), nv.get('name', '')
            tbl = gf.find('.//' + A('tbl'))
            g0 = xfrm_of(gf, P('xfrm'))
            if tbl is None or g0 is None: warn('slide', idx, 'skipped graphic frame', name); return
            g = to_abs(g0, groups)
            tp = tbl.find(A('tblPr'))
            style = TBLSTYLES.get((tp.findtext(A('tableStyleId')) or '').strip()) if tp is not None else None
            flag = lambda k: tp is not None and tp.get(k) == '1'
            whole = tblpart(style, 'wholeTbl') or {'color': None, 'b': None, 'fill': None, 'bdr': {}}
            band2 = tblpart(style, 'band2H') if flag('bandRow') else None
            band1 = tblpart(style, 'band1H') if flag('bandRow') else None
            firstRow = tblpart(style, 'firstRow') if flag('firstRow') else None
            firstCol = tblpart(style, 'firstCol') if flag('firstCol') else None
            lastRow = tblpart(style, 'lastRow') if flag('lastRow') else None
            cols = [int(c.get('w')) / EMU for c in tbl.find(A('tblGrid'))]
            rows = tbl.findall(A('tr'))
            R, C = len(rows), len(cols)
            tw = sum(cols) or 1; th = sum(int(r.get('h', '0')) / EMU for r in rows) or 1
            if not groups: g = dict(g); g['w'] = tw; g['h'] = th
            kx, ky = g['w'] / tw, g['h'] / th
            out = ['<table style="border-collapse:collapse;table-layout:fixed;width:100%;height:100%"><colgroup>' + ''.join('<col style="width:%s%%">' % r2(c / tw * 100) for c in cols) + '</colgroup>']
            tcol = collections.Counter(); tfont = collections.Counter(); tfs = collections.Counter()
            for ri, tr in enumerate(rows):
                out.append('<tr style="height:%spx">' % r1(int(tr.get('h', '0')) / EMU * ky))
                ci = 0
                for tc in tr.findall(A('tc')):
                    if tc.get('hMerge') == '1' or tc.get('vMerge') == '1': ci += 1; continue
                    span = int(tc.get('gridSpan', '1')); rspan = int(tc.get('rowSpan', '1'))
                    parts = [whole]
                    if band1 and (ri - (1 if firstRow else 0)) % 2 == 0: parts.append(band1)
                    if band2 and (ri - (1 if firstRow else 0)) % 2 == 1: parts.append(band2)
                    if firstCol and ci == 0: parts.append(firstCol)
                    if lastRow and ri == R - 1: parts.append(lastRow)
                    if firstRow and ri == 0: parts.append(firstRow)
                    color = None; bold = None; fillc = None; bdr = {}
                    for pt in parts:
                        if pt['color']: color = pt['color']
                        if pt['b'] is not None: bold = pt['b']
                        if pt['fill'] != 'unset': fillc = pt['fill']
                        bdr.update(pt['bdr'])
                    edge = {'L': bdr.get('left') if ci == 0 else bdr.get('insideV'), 'R': bdr.get('right') if ci + span >= C else bdr.get('insideV'),
                            'T': bdr.get('top') if ri == 0 else bdr.get('insideH'), 'B': bdr.get('bottom') if ri + rspan >= R else bdr.get('insideH')}
                    tcPr = tc.find(A('tcPr'))
                    pad = [50800 / EMU] * 4; valign = 'middle'
                    if tcPr is not None:
                        for k in 'LRTB':
                            e = tcPr.find(A('ln' + k))
                            if e is not None: edge[k] = line_of(ln=e)   # an empty element means no line
                        c = color_of(tcPr.find(A('solidFill')))
                        if c: fillc = css_color(c)
                        elif tcPr.find(A('noFill')) is not None: fillc = None
                        pad = [int(tcPr.get(k, d)) / EMU for k, d in (('marT', 45720), ('marR', 91440), ('marB', 45720), ('marL', 91440))]
                        valign = {'ctr': 'middle', 'b': 'bottom', 't': 'top'}.get(tcPr.get('anchor', 't'), 'top')
                    tail = ET.fromstring('<a:lvl1pPr xmlns:a="%s" algn="ctr"><a:defRPr%s><a:solidFill><a:srgbClr val="%s"/></a:solidFill></a:defRPr></a:lvl1pPr>' % (
                        NS['a'], ' b="1"' if bold else '', (KH_HEX(color) if color else '000000')))
                    tbx = tc.find(A('txBody'))
                    if tbx is not None:
                        tt = [e for e in tbx.iter(A('t'))]
                        if tt and tt[-1].text: tt[-1].text = tt[-1].text.rstrip('\n\x0b\u2028 ')
                    t = text_html(tbx, TextCtx(ET.Element('x'), tail=tail), rl=rl, hl=False) or {'has_text': False}
                    if t.get('base', {}).get('algn') == 'ctr': pad = [pad[0], min(pad[1], 1), pad[2], min(pad[3], 1)]
                    if t.get('has_text') and not t.get('math') and rspan == 1:
                        room = max(0, (int(tr.get('h', '0')) / EMU * ky - t['esth'] - 2) / 2)
                        pad = [min(pad[0], room), pad[1], min(pad[2], room), pad[3]]
                    st = ['border-left:' + border_css(edge['L']), 'border-right:' + border_css(edge['R']), 'border-top:' + border_css(edge['T']), 'border-bottom:' + border_css(edge['B']),
                          'padding:%spx %spx %spx %spx' % tuple(r1(v) for v in pad), 'vertical-align:' + valign]
                    if fillc: st.append('background:' + fillc)
                    inner = ''
                    if t['has_text'] and not t.get('math'):
                        b = t['base']
                        st += ['font-size:%spx' % r1(b['fs']), 'color:%s' % b['color'], 'font-family:%s' % b['font'].replace('"', "'"), 'font-weight:%s' % ('700' if b['b'] else '400'),
                               'text-align:%s' % ALIGN.get(b['algn'], 'center'), 'line-height:%s' % r2(b['lh'])]
                        if b['i']: st.append('font-style:italic')
                        inner = t['html']
                        tcol[b['color']] += t['nchars']; tfont[b['font']] += t['nchars']; tfs[round(b['fs'])] += t['nchars']
                    out.append('<td%s%s style="%s">%s</td>' % (' colspan="%d"' % span if span > 1 else '', ' rowspan="%d"' % rspan if rspan > 1 else '', ';'.join(st), inner))
                    ci += span
                out.append('</tr>')
            out.append('</table>')
            lf = Leaf(ids + [sid], name, 'text', 'table:' + name)
            lf.cls = 'kh-text'
            fs = tfs.most_common(1)[0][0] if tfs else 24
            col = tcol.most_common(1)[0][0] if tcol else '#000000'; fnt = tfont.most_common(1)[0][0] if tfont else FONTMAP[0][1]
            COLOR_VOTES[col] += sum(tcol.values()); FONT_VOTES[fnt] += sum(tfont.values())
            lf.style = ';'.join([geom_css(g), 'font-size:%spx' % fs, '\0C:%s\0' % col, '\0F:%s\0' % fnt, 'line-height:%s' % r2(LH)])
            lf.inner = '<div class="kh-body" style="padding:0;height:100%%">%s</div>' % ''.join(out)
            lf.box = (g['x'], g['y'], g['w'], g['h'])
            leaves.append(lf)

        def walk(tree, groups, ids):
            for c in tree:
                t = tagname(c)
                if t == 'sp': do_sp(c, groups, ids)
                elif t == 'cxnSp': do_sp(c, groups, ids, 'nvCxnSpPr')
                elif t == 'pic': do_pic(c, groups, ids)
                elif t == 'graphicFrame': do_table(c, groups, ids)
                elif t == 'grpSp':
                    G = xfrm_of(c.find(P('grpSpPr')))
                    gid = c.find(P('nvGrpSpPr')).find(P('cNvPr')).get('id')
                    if G is None: continue
                    Gabs = to_abs(G, groups)   # the group's own box, mapped through its ancestors
                    G2 = dict(G); G2.update(x=Gabs['x'], y=Gabs['y'], w=Gabs['w'], h=Gabs['h'], rot=Gabs['rot'], fh=Gabs['fh'], fv=Gabs['fv'])
                    walk(c, [G2], ids + [gid])
                elif t in ('nvGrpSpPr', 'grpSpPr'): pass
                else: warn('slide', idx, 'skipped', t)

        # ---- builds
        builds = {}; outs = {}; plays = {}; ats = {}; untils = {}; motions = {}
        nonlocal BUILD_TX
        BUILD_TX = {}    # spid -> [(step, st, end)]
        timing = root.find(P('timing'))
        def delay_of(ctn):
            c = ctn.find(P('stCondLst') + '/' + P('cond')) if ctn is not None else None
            try: return int(c.get('delay', '0')) if c is not None else 0
            except ValueError: return 0
        if timing is not None:
            ms = None
            for ctn in timing.iter(P('cTn')):
                if ctn.get('nodeType') == 'mainSeq': ms = ctn; break
            step = 0
            for par in (ms.find(P('childTnLst')) if ms is not None else []):
                top = par.find(P('cTn'))
                conds = top.find(P('stCondLst'))
                auto = conds is not None and any(c.get('evt') == 'onBegin' for c in conds)
                effs = []; mediadur = 0
                for sub in (top.find(P('childTnLst')) if top.find(P('childTnLst')) is not None else []):
                    D = delay_of(sub.find(P('cTn')))
                    for eff in sub.iter(P('cTn')):
                        pc = eff.get('presetClass')
                        if not pc: continue
                        tg = None
                        for x in eff.iter(P('spTgt')): tg = x; break
                        if tg is None: continue
                        dur = 0
                        for x in eff.iter(P('cTn')):
                            if x is not eff and x.get('dur', '').isdigit(): dur = max(dur, int(x.get('dur')))
                        effs.append({'pc': pc, 'spid': tg.get('spid'), 'rg': tg.find(P('txEl') + '/' + P('pRg')), 't': max(0, D + delay_of(eff) - mediadur) / 1000, 'dur': dur / 1000, 'el': eff})
                        if pc == 'mediacall': mediadur += dur  # the export queues what follows after the movie's end; in Keynote it runs alongside
                if not effs: continue
                startmovie = effs[0]['pc'] == 'mediacall' and idx in AUTOPLAY
                if not auto and not startmovie: step += 1
                s = 0 if (auto or startmovie) else step
                for e in effs:
                    spid, pc, t = e['spid'], e['pc'], e['t']
                    if pc == 'entr':
                        if s > 0: builds.setdefault(spid, s)
                        if e['rg'] is not None and s > 0: BUILD_TX.setdefault(spid, []).append((s, int(e['rg'].get('st')), int(e['rg'].get('end'))))
                        elif t > 0.05: ats.setdefault(spid, t)
                    elif pc == 'exit':
                        if t > 0.05 or s == 0 or builds.get(spid, 0) == s:
                            if t > 0.05: untils[spid] = t
                        elif s > builds.get(spid, 0): outs[spid] = s
                    elif pc == 'mediacall': plays.setdefault(spid, s)
                    elif pc in ('path', 'emph'):
                        segs = motions.setdefault(spid, [])
                        m = segs[-1] if (segs and segs[-1]['s'] == s and abs(segs[-1]['t'] - t) < 0.05) else None
                        if m is None: m = {'dx': 0, 'dy': 0, 'sc': 1, 'rot': 0, 'dur': e['dur'] or 1, 't': t, 's': s}; segs.append(m)
                        am = e['el'].find('.//' + P('animMotion'))
                        if am is not None:
                            nums = re.findall(r'-?\d+\.?\d*(?:[eE]-?\d+)?', am.get('path', ''))
                            if len(nums) >= 4: m['dx'] = (float(nums[-2]) - float(nums[0])) * W; m['dy'] = (float(nums[-1]) - float(nums[1])) * H
                        sc = e['el'].find('.//' + P('animScale'))
                        if sc is not None:
                            by = sc.find(P('by')); to = sc.find(P('to'))
                            v = by if by is not None else to
                            if v is not None: m['sc'] = max(0.001, int(v.get('x', '100000')) / 100000)
                        ar = e['el'].find('.//' + P('animRot'))
                        if ar is not None and ar.get('by'): m['rot'] = int(ar.get('by')) / 60000

        walk(root.find(P('cSld') + '/' + P('spTree')), [], [])

        def pick(d, lf, default=None): return next((d[i] for i in reversed(lf.ids) if i in d), default)
        own = lambda d, lf: d.get(lf.ids[-1])
        for lf in leaves:
            b = pick(builds, lf, 0); o = pick(outs, lf, 0)
            if b > 0: lf.attrs['data-build'] = b
            if o > 0: lf.attrs['data-build-out'] = o
            if pick(ats, lf): lf.attrs['data-at'] = r2(pick(ats, lf))
            if pick(untils, lf): lf.attrs['data-until'] = r2(pick(untils, lf))
            segs = own(motions, lf)
            if segs is None:   # the group's moves, unless it turns: a group cannot be turned piece by piece
                segs = pick(motions, lf)
                if segs and any(abs(m['rot']) > 0.5 for m in segs): segs = None
            segs = [m for m in (segs or []) if abs(m['dx']) > 0.5 or abs(m['dy']) > 0.5 or abs(m['sc'] - 1) > 0.001 or abs(m['rot']) > 0.5]
            if segs:
                lf.attrs['data-motion'] = ';'.join('|'.join([r1(m['dx']), r1(m['dy']), ('%.4f' % m['sc']).rstrip('0').rstrip('.'), r2(m['dur']), r2(m['t']), r1(m['rot'])] +
                                                            ([str(m['s'])] if (k > 0 and m['s'] > (b or 0)) else [])) for k, m in enumerate(segs))
                if segs[0]['s'] > (b or 0): lf.attrs['data-motion-step'] = segs[0]['s']
            if lf.video:
                v = lf.video
                pl = pick(plays, lf)
                va = {'src': media_ref(v['src']), 'preload': 'metadata', 'playsinline': '', 'style': 'object-fit:fill' + v['crop']}
                if v['gif']:
                    va['data-autoplay'] = '1'; va['loop'] = ''; va['muted'] = ''
                    lf.inner = '<video%s\0POSTER:%s|%s|%s\0></video>' % (''.join(' %s="%s"' % (k, x) if x != '' else ' ' + k for k, x in va.items()), v['src'], idx, ','.join(r1(z) for z in v['box']))
                    continue
                if idx in LOOP: va['loop'] = ''
                if pl is not None:
                    va['data-autoplay'] = '1'
                    if pl > (b or 0): va['data-play-step'] = pl
                tm = root.find(P('timing'))
                silent = False
                for mn in (tm.iter(P('cMediaNode')) if tm is not None else []):
                    st = mn.find(P('tgtEl') + '/' + P('spTgt'))
                    if st is not None and st.get('spid') == lf.ids[-1] and mn.get('vol') == '0': silent = True
                lf.inner = '<video%s%s\0START:%s|%s\0></video>' % (''.join(' %s="%s"' % (k, x) if x != '' else ' ' + k for k, x in va.items()), ' muted' if silent else '\0MUTED:%s\0' % v['src'], v['src'], v['poster'])

        # ---- slide attributes
        sattr = {'class': 'kh-slide'}
        bg = bg_of(root) or bg_of(lay) or bg_of(master) or '#ffffff'
        if root.get('show') == '0': sattr['data-skip'] = '1'
        morph = False; tr = None
        for cand in root.iter(P('transition')):
            if any('morph' in c.tag for c in cand.iter()): tr = cand; break
        if tr is not None:
            morph = True
            sattr['data-transition'] = 'magic'
            dur = tr.get(q('p14:dur'))
            if dur: sattr['data-transition-duration'] = r2(int(dur) / 1000)
        # ---- notes
        notes = ''
        for ty, t in rl.values():
            if ty == 'notesSlide':
                nx = xml(t)
                for sp in nx.iter(P('sp')):
                    ph = ph_of(sp)
                    if ph is not None and ph.get('type') == 'body':
                        notes = '\n'.join(''.join(tt.text or '' for tt in p.iter(A('t'))) for p in sp.iter(A('p'))).strip()
        return {'attrs': sattr, 'leaves': leaves, 'notes': notes, 'morph': morph, 'bg': bg.lower()}

    def KH_HEX(c):
        m = re.match(r'#([0-9a-fA-F]{6})', c or '')
        if m: return m.group(1)
        m = re.match(r'rgba?\((\d+),(\d+),(\d+)', c or '')
        return '%02x%02x%02x' % tuple(int(v) for v in m.groups()) if m else '000000'

    slides = []
    shown = 0
    for i, pth in enumerate(order):
        hidden = xml(pth).get('show') == '0'
        PAGE = PdfPage(PDF[shown]) if (PDF is not None and not hidden and shown < len(PDF)) else None
        if not hidden: shown += 1
        s = convert_slide(i + 1, pth)
        s['page'] = PAGE
        slides.append(s)
        if PAGE is not None:
            PAGE._lines = None
            if not any(lf.video and lf.video['gif'] for lf in s['leaves']): PAGE._im = None   # the page image is needed again only for GIF posters

    # ---- Magic Move links: on a morph slide, pair objects with the previous slide's by picture, else by name
    nlink = 0
    for i, s in enumerate(slides):
        if not s['morph'] or i == 0: continue
        prev = slides[i - 1]['leaves']; used = set()
        for lf in s['leaves']:
            for k, pl in enumerate(prev):
                if k in used or pl.kind != lf.kind: continue
                if (pl.key == lf.key or (lf.kind in ('image', 'video') and pl.name == lf.name)) and (lf.kind != 'line'):
                    used.add(k)
                    lid = pl.attrs.get('data-link') or 'k%dx%s' % (i, pl.ids[-1])
                    pl.attrs['data-link'] = lid; lf.attrs['data-link'] = lid; nlink += 1
                    break
        for lf in s['leaves']:   # lines: the nearest unused line of similar length
            if lf.kind != 'line' or 'data-link' in lf.attrs: continue
            def geo(x):
                m = re.search(r'left:([-\d.]+)px;top:([-\d.]+)px;width:([-\d.]+)px', x.style); return [float(v) for v in m.groups()]
            best = None
            for k, pl in enumerate(prev):
                if k in used or pl.kind != 'line': continue
                a, b = geo(lf), geo(pl)
                d = math.hypot(a[0] - b[0], a[1] - b[1]) + abs(a[2] - b[2])
                if best is None or d < best[0]: best = (d, k, pl)
            if best and best[0] < 800:
                used.add(best[1]); pl = best[2]
                lid = pl.attrs.get('data-link') or 'k%dx%s' % (i, pl.ids[-1])
                pl.attrs['data-link'] = lid; lf.attrs['data-link'] = lid; nlink += 1

    # ====================================================================== media out
    MAXSIDE = 8192
    report = []
    USED = set()
    def uniq(name):
        st, ex = os.path.splitext(name); k = 1; n = name
        while n.lower() in USED: k += 1; n = '%s_%d%s' % (st, k, ex)
        USED.add(n.lower()); return n
    def ffprobe(path, *args):
        try: return subprocess.run(['ffprobe', '-v', 'error'] + list(args) + [path], capture_output=True, text=True, timeout=120).stdout.strip()
        except Exception: return ''
    for zp, m in MEDIA.items():
        base = os.path.basename(zp); stem, ext = os.path.splitext(base); ext = ext.lower()
        if m.get('gif'):
            # a large animated GIF: far lighter, and smoother, as a looping silent movie
            out = uniq(stem + '.mp4'); dst = os.path.join(OUT, ASSETS, out)
            with tempfile.NamedTemporaryFile(suffix='.gif', delete=False) as tf: tf.write(Z.read(zp)); src = tf.name
            wmax = int(min(max(m['need'] * 2, 320), 3840)) // 2 * 2
            vf = "scale='min(%d,trunc(iw/2)*2)':-2:flags=lanczos" % wmax
            pr = subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', src, '-movflags', '+faststart', '-pix_fmt', 'yuv420p', '-vf', vf, '-crf', '18', '-an', dst], capture_output=True, text=True)
            os.unlink(src)
            if pr.returncode != 0: warn('gif -> mp4 failed for', zp, pr.stderr[-200:])
            m['audio'] = False; m['out'] = out; report.append((zp, out, 'gif -> movie', Z.getinfo(zp).file_size, os.path.getsize(dst) if os.path.exists(dst) else 0)); continue
        if m.get('video'):
            out = uniq(base); dst = os.path.join(OUT, ASSETS, out)
            with Z.open(zp) as f, open(dst, 'wb') as o: shutil.copyfileobj(f, o, 1 << 22)
            m['audio'] = bool(ffprobe(dst, '-select_streams', 'a', '-show_entries', 'stream=codec_name', '-of', 'csv=p=0')) if HAVE_FF else True
            info = ffprobe(dst, '-select_streams', 'v:0', '-show_entries', 'stream=codec_name,pix_fmt', '-of', 'csv=p=0').split(',')
            codec = info[0] if info else ''; pix = info[1] if len(info) > 1 else ''
            note = 'video'
            if HAVE_FF and codec and (codec not in ('h264', 'vp8', 'vp9', 'av1') or pix not in ('yuv420p', 'yuvj420p')):
                # MPEG-4 Part 2, ProRes, Animation, 10-bit...: nothing a browser plays. H.264, or VP9 when there is transparency.
                alpha = 'a' in pix.replace('yuvj', 'yuv')[3:] or pix in ('argb', 'rgba', 'bgra', 'abgr', 'gbrap', 'ya8', 'pal8')
                out2 = uniq(stem + ('.webm' if alpha else '.mp4')); dst2 = os.path.join(OUT, ASSETS, out2)
                cmd = ['ffmpeg', '-v', 'error', '-y', '-i', dst] + (
                    ['-c:v', 'libvpx-vp9', '-pix_fmt', 'yuva420p', '-b:v', '0', '-crf', '28', '-row-mt', '1', '-c:a', 'libopus'] if alpha else
                    ['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2', '-crf', '18', '-preset', 'medium', '-movflags', '+faststart', '-c:a', 'aac']) + [dst2]
                pr = subprocess.run(cmd, capture_output=True, text=True)
                if pr.returncode == 0 and os.path.exists(dst2) and os.path.getsize(dst2) > 1000:
                    os.unlink(dst); USED.discard(out.lower()); out = out2; note = 'video (%s %s -> %s)' % (codec, pix, 'vp9+alpha' if alpha else 'h264')
                else: warn('could not transcode', zp, codec, pix, pr.stderr[-160:])
            m['out'] = out; report.append((zp, out, note, Z.getinfo(zp).file_size)); continue
        raw = Z.read(zp); size = len(raw)
        try:
            im = Image.open(io.BytesIO(raw)); im.load()
        except Exception as e:
            warn('cannot read image', zp, e)
            out = uniq(base); open(os.path.join(OUT, ASSETS, out), 'wb').write(raw); m['out'] = out; continue
        if ext == '.gif' and getattr(im, 'n_frames', 1) > 1:   # animated: as it is
            out = uniq(base); open(os.path.join(OUT, ASSETS, out), 'wb').write(raw); m['out'] = out
            report.append((zp, out, 'animated gif', size)); continue
        iw, ih = im.size
        need = max(m['need'] * 2, 64)
        scale = min(1.0, need / iw, MAXSIDE / max(iw, ih))
        resize = scale < 0.77
        has_alpha = im.mode in ('RGBA', 'LA', 'PA') or (im.mode == 'P' and 'transparency' in im.info)
        if has_alpha:
            rgba = im.convert('RGBA')
            if rgba.getchannel('A').getextrema()[0] == 255: has_alpha = False
        if not resize and ext in ('.png', '.jpg', '.jpeg', '.gif') and (size < 3e6 or (ext in ('.jpg', '.jpeg') and size < 12e6)):
            out = uniq(base); open(os.path.join(OUT, ASSETS, out), 'wb').write(raw)
        else:
            if resize: im = im.convert('RGBA' if has_alpha else 'RGB').resize((max(1, round(iw * scale)), max(1, round(ih * scale))), Image.LANCZOS)
            if has_alpha:
                out = uniq(stem + '.png'); im.convert('RGBA').save(os.path.join(OUT, ASSETS, out), optimize=True)
            elif ext == '.png' and size < 3e6 and not resize:
                out = uniq(base); open(os.path.join(OUT, ASSETS, out), 'wb').write(raw)
            else:
                rgb = im.convert('RGB')
                # flat graphics (plots) stay PNG; photographs become JPEG
                small = rgb.resize((min(256, rgb.width), min(256, rgb.height)))
                ncol = len(small.getcolors(maxcolors=70000) or [0] * 70000)
                if ncol < 6000 and rgb.width * rgb.height < 12e6:
                    out = uniq(stem + '.png'); rgb.save(os.path.join(OUT, ASSETS, out), optimize=True)
                else:
                    out = uniq(stem + '.jpg'); rgb.save(os.path.join(OUT, ASSETS, out), quality=90, optimize=True)
        m['out'] = out
        report.append((zp, out, '%dx%d -> %s' % (iw, ih, 'x'.join(str(v) for v in Image.open(os.path.join(OUT, ASSETS, out)).size)), size, os.path.getsize(os.path.join(OUT, ASSETS, out))))

    def frame_errors(path, ref, t0, span, n):
        """mean squared difference between `ref` and n frames of the movie spread over [t0, t0 + span]"""
        N = 96
        rb = ref.convert('L').resize((N, N)).tobytes()
        raw = subprocess.run(['ffmpeg', '-v', 'error', '-ss', '%.3f' % t0, '-i', path, '-t', '%.3f' % span, '-vf', 'fps=%.5f,scale=%d:%d,format=gray' % (n / max(span, 0.01), N, N), '-f', 'rawvideo', '-'],
                             capture_output=True, timeout=600).stdout
        errs = []
        for k in range(len(raw) // (N * N)):
            fr = raw[k * N * N:(k + 1) * N * N]
            errs.append(sum((a - b) * (a - b) for a, b in zip(fr, rb)) / (N * N))
        return errs
    STARTS = {}
    def start_of(video, poster):
        """Keynote shows a movie's poster frame until it plays. Found within the first 1.5 s but not as the very
        first frame (some files open on a stray frame): rest and start there. Found later in the movie: rest
        there (data-poster) and start from the beginning."""
        key = (video, poster)
        if key in STARTS: return STARTS[key]
        STARTS[key] = ''
        if not HAVE_FF: return ''
        try:
            path = os.path.join(OUT, ASSETS, MEDIA[video]['out'])
            ref = Image.open(io.BytesIO(Z.read(poster)))
            errs = frame_errors(path, ref, 0, 1.5, 45)
            if len(errs) > 2:
                best = min(range(len(errs)), key=lambda k: errs[k])
                if 0 < best < len(errs) - 3 and errs[0] > 10 and errs[best] < 0.1 * errs[0]:
                    t0 = round(best / 30 + 0.5 / 30, 3)
                    # a few stray frames before the real start: begin there. A later frame was picked as the poster.
                    STARTS[key] = ' data-start="%s"' % t0 if t0 < 0.5 else ' data-poster="%s"' % t0
                    return STARTS[key]
                dur = float(ffprobe(path, '-show_entries', 'format=duration', '-of', 'csv=p=0') or 0)
                if dur > 3 and errs[0] > 10:
                    n = 60; e2 = frame_errors(path, ref, 0, dur, n)
                    if len(e2) > 5:
                        b2 = min(range(len(e2)), key=lambda k: e2[k]); med = sorted(e2)[len(e2) // 2]
                        tb = b2 * dur / n
                        if tb > 1.5 and e2[b2] < 0.25 * errs[0] and e2[b2] < 0.4 * med:
                            STARTS[key] = ' data-poster="%s"' % r2(tb)
        except Exception as e:
            warn('poster frame search failed for', video, e)
        return STARTS[key]
    def gif_poster(video, sidx, box):
        """a movie made from a GIF rests on the frame the PDF shows"""
        if not HAVE_FF: return ''
        try:
            pg = slides[int(sidx) - 1]['page']
            if pg is None: return ''
            x, y, w, h = [float(v) for v in box.split(',')]
            ref = pg.crop(x, y, w, h)
            path = os.path.join(OUT, ASSETS, MEDIA[video]['out'])
            dur = float(ffprobe(path, '-show_entries', 'format=duration', '-of', 'csv=p=0') or 0)
            if dur <= 0.2: return ''
            n = 40; errs = frame_errors(path, ref, 0, dur, n)
            if len(errs) < 3: return ''
            b = min(range(len(errs)), key=lambda k: errs[k])
            return ' data-poster="%s"' % r2(min(dur - 0.05, b * dur / n)) if b > 0 else ''
        except Exception as e:
            warn('gif poster search failed', e); return ''

    # ====================================================================== deck-wide style
    DECK_BG = collections.Counter(s['bg'] for s in slides).most_common(1)[0][0]
    dark = sum(int(DECK_BG[i:i + 2], 16) for i in (1, 3, 5)) < 384
    DECK_COLOR = COLOR_VOTES.most_common(1)[0][0] if COLOR_VOTES else ('#ffffff' if dark else '#000000')
    if not DECK_COLOR.startswith('#') or (sum(int(DECK_COLOR[i:i + 2], 16) for i in (1, 3, 5)) < 384) == dark: DECK_COLOR = '#ffffff' if dark else '#000000'   # never text in the background's shade
    DECK_FONT = FONT_VOTES.most_common(1)[0][0] if FONT_VOTES else FONTMAP[0][1]
    for s in slides:
        if s['bg'] != DECK_BG: s['attrs']['style'] = 'background:%s' % s['bg']

    def resolve(s):
        s = re.sub('\0START:(.*?)\0', lambda mm: start_of(*mm.group(1).split('|')), s)
        s = re.sub('\0POSTER:(.*?)\0', lambda mm: gif_poster(*mm.group(1).split('|')), s)
        s = re.sub('\0MUTED:(.*?)\0', lambda mm: '' if MEDIA[mm.group(1)].get('audio', True) else ' muted', s)
        s = re.sub('\0C:(.*?)\0', lambda mm: '' if mm.group(1) == DECK_COLOR else 'color:' + mm.group(1), s)
        s = re.sub('\0F:(.*?)\0', lambda mm: '' if mm.group(1) == DECK_FONT else 'font-family:' + mm.group(1).replace('"', "'"), s)
        s = re.sub(';;+', ';', s)
        return re.sub('\0MEDIA:(.*?)\0', lambda mm: ASSETS + '/' + MEDIA[mm.group(1)]['out'], s)

    # ====================================================================== write
    deck_style = '--kh-bg:%s;--kh-color:%s;--kh-accent:%s;--kh-muted:%s;--kh-font:%s;--kh-heading-font:%s;--kh-marker:currentColor' % (
        DECK_BG, DECK_COLOR, '#fae232' if dark else '#0a84ff', '#a9a9a9' if dark else '#6e6e73', DECK_FONT, DECK_FONT)
    out = ['<!DOCTYPE html>', '<html lang="en"><head><meta charset="utf-8"><title>%s</title></head><body>' % esc(NAME),
           '<div class="kh-deck" data-width="%d" data-height="%d" style="%s">' % (W, H, esc(deck_style))]
    nel = 0
    for s in slides:
        out.append('  <section%s>' % attrs(s['attrs']))
        for lf in s['leaves']:
            a = {'class': 'kh-el ' + lf.cls, 'style': resolve(lf.style).strip(';')}; a.update(lf.attrs)
            out.append('    <div%s>%s</div>' % (attrs(a), resolve(lf.inner))); nel += 1
        out.append('    <aside class="kh-notes">%s</aside>' % esc(s['notes'], quote=False))
        out.append('  </section>')
    out.append('</div></body></html>')
    with open(os.path.join(OUT, NAME + '.html'), 'w', encoding='utf-8') as fh: fh.write('\n'.join(out))
    Z.close()
    kinds = collections.Counter(lf.kind for s in slides for lf in s['leaves'])
    return {'html': os.path.join(OUT, NAME + '.html'), 'assets': os.path.join(OUT, ASSETS), 'slides': len(slides), 'objects': nel, 'kinds': dict(kinds),
            'links': nlink, 'media': report, 'warnings': collections.Counter(WARN).most_common(), 'background': DECK_BG, 'color': DECK_COLOR, 'font': DECK_FONT,
            'ffmpeg': HAVE_FF, 'pdf': PDF is not None}


def main(argv=None):
    ap = argparse.ArgumentParser(prog='keyhtml import', description='Import a PowerPoint (.pptx) deck, e.g. a Keynote export, as a keyhtml deck.')
    ap.add_argument('pptx')
    ap.add_argument('--pdf', help="Keynote's PDF export of the same deck (recovers highlights and label positions)")
    ap.add_argument('-o', '--output', help='the .html to write (default: next to the .pptx, same name)')
    ap.add_argument('--autoplay', default='', help='slides whose click-started movie should start on arrival, e.g. 4,21')
    ap.add_argument('--loop', default='', help='slides whose movies should loop, e.g. 1')
    ap.add_argument('--force', action='store_true', help='overwrite an existing .html')
    args = ap.parse_args(argv)
    src = os.path.abspath(args.pptx)
    if not os.path.isfile(src): raise SystemExit('no such file: ' + src)
    out = os.path.abspath(args.output) if args.output else os.path.splitext(src)[0] + '.html'
    if not out.lower().endswith(('.html', '.htm')): out += '.html'
    if os.path.exists(out) and not args.force: raise SystemExit('%s exists (use --force to overwrite it)' % out)
    nums = lambda s: [int(x) for x in s.split(',') if x.strip()]
    r = convert(src, os.path.dirname(out), os.path.splitext(os.path.basename(out))[0], pdf=args.pdf, autoplay=nums(args.autoplay), loop=nums(args.loop))
    print('%d slides, %d objects (%s), %d Magic Move links' % (r['slides'], r['objects'], ', '.join('%d %s' % (n, k) for k, n in sorted(r['kinds'].items())), r['links']))
    for m in r['media']:
        if str(m[2]).startswith(('video (', 'gif')): print('  %s -> %s: %s' % (os.path.basename(m[0]), m[1], m[2]))
    for w, n in r['warnings']: print('  note (%d): %s' % (n, w))
    if not r['pdf']: print("  no --pdf given: highlighted text is not recovered and some labels are placed by estimate")
    if not r['ffmpeg']: print('  ffmpeg / ffprobe not found: movies were copied unchanged')
    print('wrote %s' % r['html'])
    return r['html']


if __name__ == '__main__':
    main()
