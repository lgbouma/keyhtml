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
