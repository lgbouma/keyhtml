"""Browser smoke test: the editor and the player load a deck without JavaScript errors.
Needs Playwright with Chromium (pip install playwright && playwright install chromium);
skipped otherwise.  Run:  python -m unittest tests.test_ui_smoke
"""
import os
import re
import shutil
import socket
import sys
import tempfile
import threading
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))
from keyhtml.server import make_server  # noqa: E402

try:
    from playwright.sync_api import sync_playwright
except ImportError:  # pragma: no cover
    sync_playwright = None

EXAMPLES = os.path.join(os.path.dirname(__file__), '..', 'examples')


def free_port():
    s = socket.socket()
    s.bind(('127.0.0.1', 0))
    port = s.getsockname()[1]
    s.close()
    return port


IPHONE = ('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) '
          'Version/18.0 Mobile/15E148 Safari/604.1')

# what the iOS app injects before the editor loads, as far as the editor can tell: it records every call,
# a show ends on the fourth slide
APP = '''window.khCalls = [];
window.khMobile = {
  platform: 'ios', version: '0.1.0', features: { pdf: false, standalone: false, share: true },
  pretty: function (f) { return 'On My iPhone > ' + String(f || '').replace(/^.*\\//, ''); },
  invoke: function (name, arg) {
    window.khCalls.push(['invoke', name, arg === undefined ? null : arg]);
    return new Promise(function (ok) { setTimeout(function () { ok(name === 'play' ? { slide: 3 } : null); }, 50); });
  },
  send: function (name, arg) { window.khCalls.push(['send', name, arg]); },
  onCommand: function (fn) { window.khCommand = fn; }
};'''


class Finger:
    """Touches sent through the DevTools protocol: the page gets the touch events a screen would give it."""
    def __init__(self, page):
        self.page = page
        self.cdp = page.context.new_cdp_session(page)

    def send(self, kind, *points):
        self.cdp.send('Input.dispatchTouchEvent', {'type': kind, 'touchPoints': [
            {'x': x, 'y': y, 'id': i, 'radiusX': 10, 'radiusY': 10, 'force': 1} for i, (x, y) in enumerate(points)]})

    def at(self, sel):
        """The middle of an element, scrolled into view first."""
        return self.page.evaluate("(s) => { var e = document.querySelector(s); e.scrollIntoView({block: 'nearest', inline: 'nearest'});"
                                  "var r = e.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; }", sel)

    def tap(self, x, y=None, hold=40):
        if y is None:
            x, y = self.at(x)
        self.send('touchStart', (x, y))
        self.page.wait_for_timeout(hold)
        self.send('touchEnd')
        self.page.wait_for_timeout(120)

    def item(self, text):
        """Tap the item of the open menu whose label starts with `text`."""
        x, y = self.page.evaluate("(t) => { var e = Array.from(document.querySelectorAll('.popover .menu-item')).filter(function (m) {"
                                  "return m.textContent.indexOf(t) === 0; })[0]; e.scrollIntoView({block: 'nearest'});"
                                  "var r = e.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; }", text)
        self.tap(x, y)

    def slide(self, x, y, dx, dy, lift=True):
        for i in range(9):
            self.send('touchMove' if i else 'touchStart', (x + dx * i / 8, y + dy * i / 8))
            self.page.wait_for_timeout(16)
        if lift:
            self.send('touchEnd')
            self.page.wait_for_timeout(120)

    def pinch(self, x, y, d0, d1):
        """Two fingers on a level line around (x, y), from d0 apart to d1 apart."""
        self.send('touchStart', (x - d0 / 2, y))
        for i in range(9):
            d = d0 + (d1 - d0) * i / 8
            self.send('touchMove' if i else 'touchStart', (x - d / 2, y), (x + d / 2, y))
            self.page.wait_for_timeout(16)
        self.send('touchEnd', (x - d1 / 2, y))
        self.send('touchEnd')
        self.page.wait_for_timeout(120)


@unittest.skipUnless(sync_playwright, 'playwright not installed')
class UiSmokeTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.root = tempfile.mkdtemp(prefix='keyhtml-ui-')
        shutil.copy(os.path.join(EXAMPLES, 'demo.html'), cls.root)
        shutil.copytree(os.path.join(EXAMPLES, 'demo_assets'), os.path.join(cls.root, 'demo_assets'))
        cls.port = free_port()
        cls.srv, _ = make_server(cls.root, '127.0.0.1', cls.port)
        cls.thread = threading.Thread(target=cls.srv.serve_forever, daemon=True)
        cls.thread.start()
        cls.base = 'http://127.0.0.1:%d' % cls.port
        cls.pw = sync_playwright().start()
        cls.browser = cls.pw.chromium.launch()

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.pw.stop()
        cls.srv.shutdown()
        cls.srv.server_close()
        shutil.rmtree(cls.root, ignore_errors=True)

    def page(self):
        page = self.browser.new_page(viewport={'width': 1400, 'height': 900})
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.on('console', lambda m: errors.append(m.text) if m.type == 'error' else None)
        return page, errors

    def phone(self, name, w=390, h=844, app=False):
        """The editor on a touch screen with a coarse pointer, on a copy of the demo deck that no other test has open
        (two editors on one file would save over each other); `app` adds the stand-in for the iOS app."""
        shutil.copy(os.path.join(EXAMPLES, 'demo.html'), os.path.join(self.root, name))
        ctx = self.browser.new_context(viewport={'width': w, 'height': h}, has_touch=True, is_mobile=True,
                                       device_scale_factor=2, user_agent=IPHONE)
        self.addCleanup(ctx.close)
        if app:
            ctx.add_init_script(APP)
        page = ctx.new_page()
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.on('console', lambda m: errors.append(m.text) if m.type == 'error' else None)
        page.goto(self.base + '/edit?file=' + name)
        page.wait_for_selector('#canvas .kh-deck .kh-slide')
        page.wait_for_timeout(500)
        return page, errors, Finger(page)

    def test_editor_loads_deck(self):
        page, errors = self.page()
        page.goto(self.base + '/edit?file=demo.html')
        page.wait_for_selector('#canvas .kh-deck .kh-slide')
        page.wait_for_timeout(500)
        n = page.evaluate("document.querySelectorAll('#canvas .kh-slide').length")
        self.assertGreater(n, 1)
        self.assertGreater(page.evaluate("document.querySelectorAll('.nav-item').length"), 1)
        # a model operation works end to end: insert a shape, undo it
        before = page.evaluate("KH.model.elements().length")
        page.evaluate("KH.toolbar.insertShape('rect')")
        self.assertEqual(page.evaluate("KH.model.elements().length"), before + 1)
        page.keyboard.press('Escape')
        page.evaluate("KH.model.history.undo()")
        self.assertEqual(page.evaluate("KH.model.elements().length"), before)
        self.assertEqual(errors, [])

    def test_new_deck_gradient_and_magic_move(self):
        page, errors = self.page()
        page.goto(self.base + '/edit?file=fresh.html')
        page.wait_for_selector('#canvas .kh-deck .kh-slide')
        page.wait_for_timeout(500)
        ev = page.evaluate
        self.assertEqual(ev("KH.model.theme('--kh-bg')"), '#000000')
        # a fade shape is a two-stop gradient the inspector can read back
        ev("KH.toolbar.insertShape('fade')")
        self.assertEqual(ev("KH.canvas.sel[0].getAttribute('data-fill')"), 'linear|180|#000000|84|#000000|0')
        self.assertIn('linear-gradient', ev("KH.canvas.sel[0].style.background"))
        self.assertEqual(ev("KH.model.fillState(KH.canvas.sel[0]).a1"), 84)
        # duplicating a slide links its objects; Magic Move carries them to their new place
        ev("KH.nav.duplicate([0])")
        ev("(()=>{var M=KH.model,e=M.elements()[0];M.setGeom(e,{x:300,y:600});"
           "M.slide().setAttribute('data-transition','magic');M.slide().setAttribute('data-transition-duration','0.4');M.history.push();})()")
        links = ev("KH.model.slides().map(s=>KH.model.elements(s).map(e=>e.getAttribute('data-link')))")
        self.assertEqual(links[0], links[1])
        self.assertTrue(all(links[0]))
        ev("KH.io.save()")
        page.wait_for_timeout(600)
        self.assertEqual(errors, [])
        play, perrors = self.page()
        play.goto(self.base + '/files/fresh.html')
        play.wait_for_selector('.kh-slide.kh-current')
        play.wait_for_timeout(300)
        top = "Math.round(document.querySelector('.kh-slide.kh-current > .kh-el').getBoundingClientRect().top)"
        start = play.evaluate(top)
        play.keyboard.press('ArrowRight')
        play.wait_for_timeout(200)
        mid = play.evaluate(top)
        play.wait_for_timeout(500)
        end = play.evaluate(top)
        self.assertTrue(start < mid < end, (start, mid, end))
        self.assertEqual(play.evaluate("document.querySelectorAll('.kh-mm,.kh-mm-bg,.kh-leaving').length"), 0)
        self.assertEqual(perrors, [])

    def test_freeform_shapes_and_line_ends(self):
        page, errors = self.page()
        page.goto(self.base + '/edit?file=shapes.html')
        page.wait_for_selector('#canvas .kh-deck .kh-slide')
        page.wait_for_timeout(400)
        ev = page.evaluate
        ev("KH.toolbar.insertShape('carrow')")
        self.assertEqual(ev("KH.model.type(KH.canvas.sel[0])"), 'path')
        self.assertEqual(ev("KH.canvas.sel[0].querySelectorAll('svg path').length"), 2)   # the curve and its arrowhead
        # resizing redraws the outline in slide pixels: the stroke keeps its width
        ev("(()=>{var e=KH.canvas.sel[0]; KH.model.resizeTo(e, 1000, 250); KH.shapes.renderPath(e);})()")
        self.assertEqual(ev("KH.canvas.sel[0].querySelector('svg').getAttribute('viewBox')"), '0 0 1000 250')
        self.assertEqual(ev("KH.canvas.sel[0].querySelector('svg path').getAttribute('stroke-width')"), '2')
        ev("KH.toolbar.insertShape('darrow')")
        for cap, tag in (('bar', 'line'), ('dot', 'circle'), ('open', 'path')):
            ev("(()=>{var e=KH.canvas.sel[0]; e.setAttribute('data-cap', '%s'); KH.shapes.renderLine(e);})()" % cap)
            n = ev("KH.canvas.sel[0].querySelectorAll('svg > %s').length" % tag)
            self.assertEqual(n, 3 if tag == 'line' else 2, cap)   # the line itself plus two ends
        self.assertEqual(errors, [])

    def test_imported_deck_is_finished_on_open(self):
        # what `keyhtml import` writes: slides only, lines and freeform shapes not drawn yet
        raw = ('<!DOCTYPE html><html><head><meta charset="utf-8"><title>raw</title></head><body>'
               '<div class="kh-deck" data-width="1920" data-height="1080" style="--kh-bg:#000000;--kh-color:#ffffff"><section class="kh-slide">'
               '<div class="kh-el kh-shape kh-shape-line" style="left:100px;top:100px;width:400px;height:21px" data-stroke="#ffffff" data-stroke-width="4" data-arrow="end"></div>'
               '<div class="kh-el kh-shape kh-shape-path" style="left:100px;top:300px;width:300px;height:150px" data-d="M0,100C30,0 150,0 200,70" data-vb="200 100" data-stroke="#ff0000" data-stroke-width="3" data-arrow="end" data-cap="open"></div>'
               '<aside class="kh-notes"></aside></section></div></body></html>')
        with open(os.path.join(self.root, 'raw.html'), 'w', encoding='utf-8') as f:
            f.write(raw)
        page, errors = self.page()
        page.goto(self.base + '/edit?file=raw.html')
        page.wait_for_selector('#canvas .kh-deck .kh-slide')
        page.wait_for_timeout(600)
        self.assertEqual(page.evaluate("KH.$$('.kh-shape-line svg, .kh-shape-path svg', KH.model.deck).length"), 2)
        page.evaluate("KH.io.save()")
        page.wait_for_timeout(600)
        with open(os.path.join(self.root, 'raw.html'), encoding='utf-8') as f:
            saved = f.read()
        self.assertIn('kh-player-js', saved)
        self.assertEqual(errors, [])

    def test_moves_on_successive_clicks(self):
        page, errors = self.page()
        page.goto(self.base + '/edit?file=moves.html')
        page.wait_for_selector('#canvas .kh-deck .kh-slide')
        page.wait_for_timeout(400)
        page.evaluate("(()=>{var M=KH.model, e=M.create.shape({type:'rect',x:100,y:100,w:100,h:100}); e.id='mover';"
                      "e.setAttribute('data-motion','300|0|1|0.2|0|0;0|200|1|0.2|0|0|2'); e.setAttribute('data-motion-step','1'); M.add(e); M.history.push();})()")
        page.evaluate("KH.io.save()")
        page.wait_for_timeout(600)
        play, perrors = self.page()
        play.goto(self.base + '/files/moves.html')
        play.wait_for_selector('.kh-slide.kh-current')
        play.wait_for_timeout(300)
        where = ("(()=>{var d=document.querySelector('.kh-deck').getBoundingClientRect(), k=1920/d.width, r=document.getElementById('mover').getBoundingClientRect();"
                 "return [Math.round((r.left-d.left)*k), Math.round((r.top-d.top)*k)]})()")
        self.assertEqual(play.evaluate(where), [100, 100])
        play.keyboard.press('ArrowRight')
        play.wait_for_timeout(500)
        self.assertEqual(play.evaluate(where), [400, 100])      # the first move, on click 1
        play.keyboard.press('ArrowRight')
        play.wait_for_timeout(500)
        self.assertEqual(play.evaluate(where), [400, 300])      # the second starts where the first ended
        play.keyboard.press('ArrowLeft')
        play.wait_for_timeout(200)
        self.assertEqual(play.evaluate(where), [400, 100])
        self.assertEqual(perrors, [])

    def test_print_has_a_page_per_build(self):
        page, errors = self.page()
        page.goto(self.base + '/edit?file=print.html')
        page.wait_for_selector('#canvas .kh-deck .kh-slide')
        page.wait_for_timeout(400)
        # a appears on click 1, b on click 2; c is there and leaves on click 2; t comes 1 s after click 2 and leaves 3 s after it
        page.evaluate("(()=>{var M=KH.model; KH.nav.addSlide('blank');"
                      "[['a',{'data-build':'1'}],['b',{'data-build':'2'}],['c',{'data-build-out':'2'}],['t',{'data-build':'2','data-at':'1','data-until':'3'}]].forEach(function(o,i){"
                      "var e=M.create.shape({type:'rect',x:100+300*i,y:300,w:200,h:200}); e.id=o[0]; Object.keys(o[1]).forEach(function(k){e.setAttribute(k,o[1][k]);}); M.add(e);});"
                      "M.history.push();})()")
        page.evaluate("KH.io.save()")
        page.wait_for_timeout(600)
        self.assertEqual(errors, [])
        pr, perrors = self.page()
        pr.goto(self.base + '/files/print.html?print')
        pr.wait_for_selector('body.kh-print')
        shown = pr.evaluate("Array.from(document.querySelectorAll('.kh-slide'), s => Array.from(s.querySelectorAll('[id]'))"
                            ".filter(e => getComputedStyle(e).visibility === 'visible').map(e => e.id).join(''))")
        self.assertEqual(shown, ['', 'c', 'ac', 'ab', 'abt', 'ab'])   # the title slide, then the stages of the second slide
        pdf = pr.pdf(prefer_css_page_size=True, print_background=True)
        self.assertEqual(len(re.findall(rb'/Type\s*/Page\b', pdf)), 6)
        self.assertEqual(perrors, [])

    def test_pinch_zooms_at_the_pointer(self):
        page, errors = self.page()
        page.goto(self.base + '/edit?file=demo.html')
        page.wait_for_selector('#canvas .kh-deck .kh-slide')
        page.wait_for_timeout(300)
        # a pinch is a ctrl-wheel: the slide point under the pointer stays put while the zoom changes
        probe = '''(d) => { var c = document.querySelector('#canvas'), r = c.getBoundingClientRect();
          var x = r.left + r.width * 0.7, y = r.top + r.height * 0.6, C = KH.canvas;
          var p0 = C.toSlide({clientX: x, clientY: y}), z0 = C.zoom;
          for (var i = 0; i < 20; i++) c.dispatchEvent(new WheelEvent('wheel',
            {deltaY: d, ctrlKey: true, clientX: x, clientY: y, bubbles: true, cancelable: true}));
          var p1 = C.toSlide({clientX: x, clientY: y});
          return [C.zoom / z0, Math.hypot(p1.x - p0.x, p1.y - p0.y), C.fitMode]; }'''
        ratio, _, fit = page.evaluate(probe, -5)  # (while the slide still fits the window it stays centered)
        self.assertAlmostEqual(ratio, 2.718, 2)
        self.assertFalse(fit)
        ratio, drift, _ = page.evaluate(probe, -2)
        self.assertGreater(ratio, 1)
        self.assertLess(drift, 2)
        ratio, drift, _ = page.evaluate(probe, 1)
        self.assertLess(ratio, 1)
        self.assertLess(drift, 2)
        # a plain scroll does not zoom
        z = page.evaluate("KH.canvas.zoom")
        page.mouse.move(700, 450)
        page.mouse.wheel(0, 120)
        self.assertEqual(page.evaluate("KH.canvas.zoom"), z)
        self.assertEqual(errors, [])

    def test_escape_returns_to_editor_at_slide(self):
        page, errors = self.page()
        page.goto(self.base + '/edit?file=esc.html')
        page.wait_for_selector('#canvas .kh-deck .kh-slide')
        page.wait_for_timeout(400)
        page.evaluate("KH.nav.addSlide('blank'); KH.nav.addSlide('blank'); KH.nav.goto(0)")
        with page.context.expect_page() as info:
            page.evaluate("KH.io.playInTab(true)")
        play = info.value
        play.wait_for_selector('.kh-slide.kh-current')
        play.keyboard.press('ArrowRight')
        play.keyboard.press('ArrowRight')
        play.wait_for_timeout(300)
        self.assertEqual(play.evaluate("khPlayer.current().index"), 2)
        play.keyboard.press('Escape')
        page.wait_for_timeout(500)
        self.assertTrue(play.is_closed())
        self.assertEqual(page.evaluate("KH.model.cur"), 2)       # the slide that was escaped from
        # a deck opened on its own has no editor to return to: Escape opens the overview
        alone, aerrors = self.page()
        alone.goto(self.base + '/files/esc.html')
        alone.wait_for_selector('.kh-slide.kh-current')
        alone.keyboard.press('Escape')
        alone.wait_for_timeout(300)
        self.assertTrue(alone.evaluate("!!document.querySelector('#kh-overview.kh-on')"))
        self.assertEqual(errors + aerrors, [])

    def test_new_objects_follow_the_slide(self):
        page, errors = self.page()
        page.goto(self.base + '/edit?file=defaults.html')
        page.wait_for_selector('#canvas .kh-deck .kh-slide')
        page.wait_for_timeout(400)
        ev = page.evaluate
        shadow = "(()=>{var e=KH.canvas.sel[0]; KH.inspector.refresh(); var c=Array.from(document.querySelectorAll('#inspector label')).filter(l=>l.textContent.trim()==='On')[0].querySelector('input'); c.click(); return e.style.boxShadow;})()"
        ev("KH.toolbar.insertShape('rect')")                       # a new deck is black
        self.assertEqual(ev("KH.toHex(KH.canvas.sel[0].style.backgroundColor)"), '#000000')
        self.assertEqual(ev("KH.canvas.sel[0].style.borderWidth"), '')
        self.assertEqual(ev(shadow), 'rgb(255, 255, 255) 0px 0px 9px')
        ev("(()=>{KH.model.slides()[KH.model.cur].style.background='#ffffff';})()")
        ev("KH.toolbar.insertShape('rect')")
        self.assertEqual(ev("KH.toHex(KH.canvas.sel[0].style.backgroundColor)"), '#ffffff')
        self.assertEqual(ev(shadow), 'rgb(0, 0, 0) 0px 1px 15px')
        ev("KH.toolbar.insertShape('arrow')")
        self.assertEqual(ev("KH.canvas.sel[0].getAttribute('data-stroke-width')"), '2')
        v = ev("(()=>{var v=KH.model.create.video({src:'x.mp4',x:0,y:0,w:10,h:10,autoplay:true,muted:true}).querySelector('video'); return [v.hasAttribute('data-autoplay'), v.hasAttribute('muted')]})()")
        self.assertEqual(v, [True, True])
        self.assertEqual(errors, [])

    def test_player_advances(self):
        page, errors = self.page()
        page.goto(self.base + '/files/demo.html')
        page.wait_for_selector('.kh-slide')
        page.wait_for_timeout(300)
        page.keyboard.press('ArrowRight')
        page.wait_for_timeout(300)
        self.assertEqual(page.evaluate("location.hash"), '#2')
        self.assertEqual(errors, [])

    def test_compact_layout_on_phones_only(self):
        # what the layout looks like to a test: the classes on <html>, whether the page and the slide fit the window,
        # the toolbar's height, where the inspector lives
        look = '''() => { var c = document.documentElement.classList, s = KH.$('#canvas').getBoundingClientRect(),
          show = function (q) { var e = KH.$(q); return !!e && e.getClientRects().length > 0; };
          return {compact: c.contains('kh-compact'), landscape: c.contains('kh-landscape'), touch: c.contains('kh-touch'),
            fits: document.documentElement.scrollWidth <= innerWidth && s.left >= 0 && s.right <= innerWidth && s.top >= 0 && s.bottom <= innerHeight,
            bar: KH.$('#toolbar').offsetHeight, home: KH.$('#inspector').parentNode.id, inspector: show('#inspector'),
            status: show('#statusbar'), panel: show('#mb-panel'), slide: Math.round(s.width)}; }'''
        page, errors, _ = self.phone('upright.html')
        v = page.evaluate(look)
        self.assertEqual([v['compact'], v['landscape'], v['touch'], v['fits']], [True, False, True, True], v)
        self.assertEqual([v['home'], v['inspector'], v['status'], v['panel']], ['mb-panel-body', True, False, True], v)
        self.assertLess(v['bar'], 60, v)                              # one row of tools
        self.assertGreater(v['slide'], 250, v)                        # the slide gets most of the width
        self.assertEqual(errors, [])
        page, errors, finger = self.phone('sideways.html', 844, 390)
        v = page.evaluate(look)
        self.assertEqual([v['compact'], v['landscape'], v['fits']], [True, True, True], v)
        self.assertEqual([v['inspector'], v['status']], [False, False], v)   # the panel is one tap away
        finger.tap('#mb-panel-btn')
        v = page.evaluate(look)
        self.assertEqual([v['inspector'], v['fits']], [True, True], v)
        finger.tap('#mb-panel-btn')
        self.assertFalse(page.evaluate(look)['inspector'])
        self.assertEqual(errors, [])
        # a tablet keeps the regular layout and gets the touch input
        page, errors, _ = self.phone('tablet.html', 820, 1180)
        v = page.evaluate(look)
        self.assertEqual([v['compact'], v['touch'], v['home'], v['inspector'], v['status'], v['panel']],
                         [False, True, 'main', True, True, False], v)
        self.assertEqual(errors, [])
        # a desktop window is as it was, also after it has been narrow for a while
        page, errors = self.page()
        shutil.copy(os.path.join(EXAMPLES, 'demo.html'), os.path.join(self.root, 'window.html'))
        page.goto(self.base + '/edit?file=window.html')
        page.wait_for_selector('#canvas .kh-deck .kh-slide')
        page.wait_for_timeout(400)
        boxes = '''() => ['#toolbar', '#navigator', '#stage', '#canvas', '#notes-pane', '#inspector', '#statusbar'].map(function (q) {
          var r = KH.$(q).getBoundingClientRect(); return [q, r.left, r.top, r.width, r.height].join(' '); })'''
        v, wide = page.evaluate(look), page.evaluate(boxes)
        self.assertEqual([v['compact'], v['touch'], v['home'], v['status'], v['panel']], [False, False, 'main', True, False], v)
        page.set_viewport_size({'width': 600, 'height': 900})
        page.wait_for_timeout(300)
        v = page.evaluate(look)
        self.assertEqual([v['compact'], v['touch'], v['fits']], [True, False, True], v)
        page.set_viewport_size({'width': 1400, 'height': 900})
        page.wait_for_timeout(300)
        self.assertFalse(page.evaluate(look)['compact'])
        self.assertEqual(page.evaluate(boxes), wide)
        self.assertEqual(errors, [])

    def test_touch_selects_moves_and_edits(self):
        page, errors, finger = self.phone('fingers.html')
        ev = page.evaluate
        title = '#canvas .kh-slide.kh-current > .kh-el'
        where = "(()=>{var g=KH.model.geom(KH.$('%s')); return [g.x, g.y, g.w, g.h]})()" % title
        x, y = finger.at(title)
        g0, zoom = ev(where), ev("KH.canvas.zoom")
        finger.tap(x, y)                                              # a tap selects and moves nothing
        self.assertEqual(ev("KH.canvas.sel.length"), 1)
        self.assertEqual(ev(where), g0)
        finger.slide(x, y, 40, 30)                                    # one finger drags, as the mouse does
        g1 = ev(where)
        self.assertAlmostEqual((g1[0] - g0[0]) * zoom, 40, delta=12)  # (the guides may snap it by a few pixels)
        self.assertAlmostEqual((g1[1] - g0[1]) * zoom, 30, delta=12)
        self.assertEqual(g1[2:], g0[2:])
        ev("KH.model.history.undo()")
        self.assertEqual(ev(where), g0)
        # a second finger turns the drag into a pinch: the object goes back and nothing is left to undo
        steps = ev("KH.model.history.index")
        finger.slide(x, y, 40, 30, lift=False)
        self.assertNotEqual(ev(where), g0)
        finger.send('touchStart', (x + 40, y + 30), (x + 140, y + 30))
        finger.send('touchMove', (x + 30, y + 30), (x + 150, y + 30))
        finger.send('touchEnd', (x + 30, y + 30))
        finger.send('touchEnd')
        page.wait_for_timeout(100)
        self.assertEqual(ev(where), g0)
        self.assertEqual(ev("KH.model.history.index"), steps)
        ev("KH.canvas.fit()")
        # a double tap edits the text; typing goes into it; Done ends it
        x, y = finger.at(title)
        finger.tap(x, y)
        finger.tap(x, y)
        self.assertTrue(ev("!!KH.text.editing"))
        self.assertTrue(ev("document.activeElement.isContentEditable"))
        page.keyboard.type('Zq7')
        self.assertIn('Zq7', ev("KH.$('%s').textContent" % title))
        finger.tap('#mb-done')
        self.assertFalse(ev("!!KH.text.editing"))
        self.assertIn('Zq7', ev("KH.$('%s').textContent" % title))
        # a long press opens the object's menu
        x, y = finger.at(title)
        finger.tap(x, y, hold=650)
        self.assertGreater(ev("document.querySelectorAll('.popover .menu-item').length"), 3)
        finger.tap(x, 60)                                             # a touch outside closes it
        self.assertEqual(ev("document.querySelectorAll('.popover').length"), 0)
        self.assertEqual(errors, [])

    def test_touch_pinch_zooms(self):
        page, errors, finger = self.phone('spread.html')
        ev = page.evaluate
        x, y = finger.at('#canvas-wrap')
        z0, steps = ev("KH.canvas.zoom"), ev("KH.model.history.index")
        finger.pinch(x, y, 80, 240)
        z1 = ev("KH.canvas.zoom")
        self.assertGreater(z1, z0 * 2)
        self.assertLess(z1, z0 * 3.2)
        self.assertFalse(ev("KH.canvas.fitMode"))
        self.assertTrue(ev("KH.$('#mb-fit').getClientRects().length > 0"))   # the way back for one finger
        # two fingers moving together scroll the enlarged slide
        wrap = "[KH.$('#canvas-wrap').scrollLeft, KH.$('#canvas-wrap').scrollTop]"
        s0 = ev(wrap)
        finger.send('touchStart', (x - 60, y))
        for i in range(7):
            finger.send('touchMove' if i else 'touchStart', (x - 60 - 10 * i, y - 6 * i), (x + 60 - 10 * i, y - 6 * i))
            page.wait_for_timeout(16)
        finger.send('touchEnd')
        page.wait_for_timeout(100)
        s1 = ev(wrap)
        self.assertGreater(s1[0], s0[0] + 30)
        self.assertGreater(s1[1], s0[1] + 15)
        self.assertAlmostEqual(ev("KH.canvas.zoom"), z1, delta=z1 * 0.05)
        # pinching in past the window's size snaps back to the fit
        finger.pinch(x, y, 240, 40)
        self.assertTrue(ev("KH.canvas.fitMode"))
        self.assertAlmostEqual(ev("KH.canvas.zoom"), z0, 4)
        self.assertEqual(ev("KH.canvas.sel.length"), 0)               # the fingers touched nothing on the slide
        self.assertEqual(ev("KH.model.history.index"), steps)
        self.assertEqual(errors, [])

    def test_touch_slide_list_menus_and_panel(self):
        page, errors, finger = self.phone('lists.html')
        ev = page.evaluate
        finger.tap('.nav-item[data-i="2"]')                           # a tap on a thumbnail shows that slide
        self.assertEqual(ev("KH.model.cur"), 2)
        self.assertEqual(ev("KH.$('.nav-item.current').getAttribute('data-i')"), '2')
        # a long press and a drag move a slide; the list itself scrolls under a moving finger
        ids = "KH.model.slides().map(function (s, i) { return s.id || (s.id = 's' + i); })"
        order = ev(ids)
        x, y = finger.at('.nav-item[data-i="0"]')
        y2 = finger.at('.nav-item[data-i="2"]')[1]
        finger.send('touchStart', (x, y))
        page.wait_for_timeout(650)
        for i in range(1, 9):
            finger.send('touchMove', (x, y + (y2 - y + 10) * i / 8))
            page.wait_for_timeout(16)
        finger.send('touchEnd')
        page.wait_for_timeout(150)
        self.assertEqual(ev(ids), order[1:3] + order[:1] + order[3:])
        # the File menu opens under a finger and its items work
        finger.tap('#tb-file')
        items = ev("Array.from(document.querySelectorAll('.popover .menu-item'), function (e) { return e.textContent; })")
        self.assertTrue(any(s.startswith('Save') for s in items), items)
        fits = ev("(()=>{var r=KH.$('.popover').getBoundingClientRect(); return r.left>=0 && r.top>=0 && r.right<=innerWidth && r.bottom<=innerHeight})()")
        self.assertTrue(fits)
        finger.item('Keyboard Shortcuts')
        self.assertEqual(ev("document.querySelectorAll('.popover').length"), 0)
        self.assertEqual(ev("KH.$('#modal-layer .modal-head').textContent"), 'Keyboard shortcuts')
        fits = ev("(()=>{var r=KH.$('.modal').getBoundingClientRect(); return r.left>=0 && r.top>=0 && r.right<=innerWidth && r.bottom<=innerHeight})()")
        self.assertTrue(fits)
        ev("KH.toast('Something to say', 'error', 60000)")            # a message does not lie on the dialog's buttons
        clear = ev("(()=>{var t=KH.$('.toast:last-child').getBoundingClientRect(), b=KH.$('.modal .mbtn').getBoundingClientRect(); return t.bottom<=b.top || t.top>=b.bottom})()")
        self.assertTrue(clear)
        finger.tap('.modal .mbtn')
        self.assertEqual(ev("document.querySelectorAll('.modal').length"), 0)
        finger.tap('.toast:last-child')                               # and a tap puts it away
        self.assertEqual(ev("Array.from(document.querySelectorAll('.toast')).filter(function (t) { return /Something/.test(t.textContent); }).length"), 0)
        finger.tap('#tb-file')
        self.assertEqual(ev("document.querySelectorAll('.popover').length"), 1)
        x, y = ev("(()=>{var w=KH.$('#canvas-wrap').getBoundingClientRect(), x=w.right-6, y=w.bottom-6; return document.elementFromPoint(x, y).closest('.popover') ? null : [x, y]})()")
        finger.tap(x, y)                                              # a touch beside a menu closes it
        self.assertEqual(ev("document.querySelectorAll('.popover, .modal').length"), 0)
        # the panel under the slide: the inspector's tabs and the notes, folded away with the chevron
        shown = "['#inspector', '#notes-pane'].map(function (q) { return KH.$(q).getClientRects().length > 0; })"
        open_ = "document.documentElement.classList.contains('kh-panel-open')"
        if not ev(open_):
            finger.tap('#mb-panel-fold')
        finger.tap('.tb-tab[data-tab="document"]')
        self.assertEqual([ev("KH.inspector.tab"), ev(shown)], ['document', [True, False]])
        finger.tap('.tb-tab[data-tab="notes"]')
        self.assertEqual(ev(shown), [False, True])
        self.assertEqual(ev("KH.$('#notes-pane').parentNode.id"), 'mb-panel-body')
        tall = ev("KH.$('#canvas-wrap').offsetHeight")
        finger.tap('#mb-panel-fold')
        self.assertFalse(ev(open_))
        self.assertGreater(ev("KH.$('#canvas-wrap').offsetHeight"), tall + 100)
        finger.tap('.tb-tab[data-tab="format"]')                      # a tab of a folded panel opens it
        self.assertTrue(ev(open_))
        self.assertEqual([ev("KH.inspector.tab"), ev(shown)], ['format', [True, False]])
        self.assertEqual(errors, [])

    def test_app_bridge_plays_and_closes(self):
        page, errors, finger = self.phone('app.html', app=True)
        ev = page.evaluate
        calls = "khCalls.filter(function (c) { return c[0] === '%s'; })"
        self.assertTrue(ev("document.documentElement.classList.contains('kh-app') && KH.mobile.app"))
        self.assertEqual(ev("KH.io.pathLabel(KH.model.file)"), 'On My iPhone > app.html')
        state = ev(calls % 'send')[-1]
        self.assertEqual(state[1], 'state')
        self.assertEqual(sorted(state[2]), ['autosave', 'dirty', 'file'])
        self.assertTrue(state[2]['file'].endswith('app.html'))
        # the File menu leaves out what the app cannot do and shares instead of revealing
        finger.tap('#tb-file')
        items = ev("Array.from(document.querySelectorAll('.popover .menu-item'), function (e) { return e.firstChild.textContent; })")
        self.assertEqual([s for s in items if re.search('Rehears|PDF|Standalone|Finder|Path|New Tab', s)], [], items)
        finger.item('Share')
        page.wait_for_timeout(700)
        self.assertEqual(ev(calls % 'invoke')[-1], ['invoke', 'share', {'file': ev("KH.model.file")}])
        # Play saves the deck and hands it to the app, which says where the show ended
        make = "(()=>{var M=KH.model, e=M.create.shape({type:'rect',x:100,y:100,w:100,h:100}); e.id='%s'; M.add(e); M.history.push();})()"
        ev("KH.nav.goto(1)")
        ev(make % 'made1')
        finger.tap('#tb-play')
        page.wait_for_timeout(900)
        self.assertEqual(ev(calls % 'invoke')[-1], ['invoke', 'play', {'url': '/files/app.html', 'slide': 2}])
        self.assertEqual(ev("KH.model.cur"), 3)
        with open(os.path.join(self.root, 'app.html'), encoding='utf-8') as f:
            self.assertIn('id="made1"', f.read())
        # the back button saves what is new, then asks the app to close the editor
        ev(make % 'made2')
        before = len(ev(calls % 'invoke'))
        finger.tap('#mb-back')
        page.wait_for_timeout(900)
        done = ev(calls % 'invoke')[before:]
        self.assertEqual(done, [['invoke', 'close', None]])
        with open(os.path.join(self.root, 'app.html'), encoding='utf-8') as f:
            self.assertIn('id="made2"', f.read())
        self.assertFalse(ev(calls % 'send')[-1][2]['dirty'])
        # the app's own commands: a notice, and a save before it goes to the background
        ev("khCommand('notice', {text: 'Exported', kind: 'ok', ms: 4000})")
        self.assertIn('Exported', ev("KH.$('#toast-layer').textContent"))
        ev(make % 'made3')
        ev("khCommand('save')")
        page.wait_for_timeout(900)
        with open(os.path.join(self.root, 'app.html'), encoding='utf-8') as f:
            self.assertIn('id="made3"', f.read())
        self.assertEqual(errors, [])
