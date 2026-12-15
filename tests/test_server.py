"""Unit tests for the keyhtml server-side App (no browser needed).
Run:  python -m unittest discover tests
"""
import http.client
import json
import os
import shutil
import sys
import tempfile
import threading
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))
from keyhtml import pdfconvert  # noqa: E402
from keyhtml.server import App, AppError, make_server  # noqa: E402


class AppTests(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp(prefix='keyhtml-test-')
        self.app = App(self.root)

    def tearDown(self):
        shutil.rmtree(self.root, ignore_errors=True)

    def test_resolve_refuses_escape(self):
        with self.assertRaises(AppError):
            self.app.resolve('../etc/passwd')
        self.assertTrue(self.app.resolve('a/b.html').startswith(self.app.root))

    def test_save_load_roundtrip_and_backup(self):
        r = self.app.save('talk.html', '<html>v1</html>')
        self.assertTrue(os.path.exists(os.path.join(self.root, 'talk.html')))
        loaded = self.app.load('talk.html')
        self.assertEqual(loaded['html'], '<html>v1</html>')
        self.app.save('talk.html', '<html>v2</html>', r['mtime'])
        self.assertTrue(os.path.exists(os.path.join(self.root, 'talk.html.bak')))
        self.assertEqual(open(os.path.join(self.root, 'talk.html.bak')).read(), '<html>v1</html>')

    def test_save_conflict_detection(self):
        self.app.save('talk.html', 'a')
        with self.assertRaises(AppError) as cm:
            self.app.save('talk.html', 'b', expected_mtime=12345.0)
        self.assertEqual(cm.exception.status, 409)
        self.app.save('talk.html', 'c', expected_mtime=12345.0, force=True)
        self.assertEqual(self.app.load('talk.html')['html'], 'c')

    def test_stat_matches_load_and_save(self):
        self.assertFalse(self.app.stat('talk.html')['exists'])
        r = self.app.save('talk.html', 'hello')
        st = self.app.stat('talk.html')
        self.assertTrue(st['exists'])
        self.assertEqual(st['size'], 5)
        self.assertEqual(st['mtime'], r['mtime'])
        self.assertEqual(st['mtime'], self.app.load('talk.html')['mtime'])

    def test_list(self):
        self.app.save('talk.html', 'x')
        os.makedirs(os.path.join(self.root, 'sub'))
        os.makedirs(os.path.join(self.root, 'talk_assets'))
        res = self.app.list_dir('')
        self.assertEqual([d['name'] for d in res['decks']], ['talk.html'])
        self.assertEqual(res['dirs'], ['sub'])  # asset dirs hidden

    def test_upload_image_dedup_and_rename(self):
        self.app.save('talk.html', 'x')
        a = self.app.upload('talk.html', 'fig.png', b'PNG1')
        self.assertEqual(a['url'], 'talk_assets/fig.png')
        self.assertEqual(a['kind'], 'image')
        b = self.app.upload('talk.html', 'fig.png', b'PNG1')  # identical -> reused
        self.assertEqual(b['url'], 'talk_assets/fig.png')
        c = self.app.upload('talk.html', 'fig.png', b'PNG2')  # different -> renamed
        self.assertEqual(c['url'], 'talk_assets/fig-2.png')
        v = self.app.upload('talk.html', 'clip.mp4', b'MP4')
        self.assertEqual(v['kind'], 'video')

    @unittest.skipUnless(pdfconvert.available_backend(), 'no PDF backend installed')
    def test_pdf_to_svg(self):
        try:
            import pymupdf
        except ImportError:
            self.skipTest('pymupdf needed to generate a test PDF')
        doc = pymupdf.open()
        for i in range(2):
            page = doc.new_page(width=300, height=200)
            page.insert_text((50, 100), 'page %d' % (i + 1), fontsize=24)
        pdf_bytes = doc.tobytes()
        self.app.save('talk.html', 'x')
        res = self.app.upload('talk.html', 'fig.pdf', pdf_bytes)
        self.assertEqual(res['kind'], 'pdf')
        self.assertEqual(res['pages'], 2)
        self.assertEqual(res['url'], 'talk_assets/fig.p1.svg')
        self.assertAlmostEqual(res['width'], 300, delta=1)
        svg = open(os.path.join(self.root, 'talk_assets', 'fig.p1.svg')).read()
        self.assertIn('<svg', svg)
        self.assertNotIn('<text', svg)  # text converted to outlines
        p2 = self.app.pdf_page('talk.html', 'talk_assets/fig.pdf', 2)
        self.assertEqual(p2['url'], 'talk_assets/fig.p2.svg')

    def test_export_standalone_labels_quicktime_as_mp4(self):
        # Chrome will not load a data: URI labelled video/quicktime
        os.makedirs(os.path.join(self.root, 'talk_assets'), exist_ok=True)
        with open(os.path.join(self.root, 'talk_assets', 'clip.mov'), 'wb') as f:
            f.write(b'\x00\x00\x00\x14ftypqt  ')
        res = self.app.export_standalone('talk.html', '<video src="talk_assets/clip.mov"></video>')
        with open(res['path'], encoding='utf-8') as f:
            out = f.read()
        self.assertIn('src="data:video/mp4;base64,', out)

    def test_export_standalone_inlines_assets(self):
        self.app.save('talk.html', 'x')
        self.app.upload('talk.html', 'fig.svg', b'<svg xmlns="http://www.w3.org/2000/svg"/>')
        html = '<html><body><img src="talk_assets/fig.svg"><img src="https://x/y.png"></body></html>'
        res = self.app.export_standalone('talk.html', html)
        out = open(res['path']).read()
        self.assertIn('data:image/svg+xml;base64,', out)
        self.assertIn('https://x/y.png', out)
        self.assertNotIn('talk_assets/fig.svg', out)


class TokenTests(unittest.TestCase):
    """The desktop app starts the server with a token: nothing else may use the API."""

    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="keyhtml-token-")
        self.srv, _ = make_server(self.tmp, "127.0.0.1", 0, token="s3cret")
        self.port = self.srv.server_address[1]
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()

    def tearDown(self):
        self.srv.shutdown()
        self.srv.server_close()
        shutil.rmtree(self.tmp, ignore_errors=True)

    def request(self, method="GET", path="/api/info", headers=None, body=None):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        conn.request(method, path, body=body, headers=headers or {})
        r = conn.getresponse()
        r.read()
        conn.close()
        return r.status

    def test_requests_need_the_token(self):
        self.assertEqual(self.request(), 403)
        self.assertEqual(self.request(headers={"X-Keyhtml-Token": "wrong"}), 403)
        self.assertEqual(self.request(headers={"X-Keyhtml-Token": "s3cret"}), 200)
        self.assertEqual(self.request(path="/edit"), 403)
        body = json.dumps({"file": "a.html", "html": "<p>x</p>"})
        self.assertEqual(self.request("POST", "/api/save", body=body), 403)
        self.assertFalse(os.path.exists(os.path.join(self.tmp, "a.html")))
        self.assertEqual(self.request("POST", "/api/save", {"X-Keyhtml-Token": "s3cret"}, body), 200)

    def test_requests_must_name_this_server(self):
        # a page of another site whose name was re-pointed at 127.0.0.1 (DNS rebinding) sends its own Host
        self.assertEqual(self.request(headers={"X-Keyhtml-Token": "s3cret", "Host": "evil.example:%d" % self.port}), 403)
        self.assertEqual(self.request(headers={"X-Keyhtml-Token": "s3cret", "Host": "localhost:%d" % self.port}), 200)

    def test_no_token_means_open_as_before(self):
        srv, _ = make_server(self.tmp, "127.0.0.1", 0)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        try:
            conn = http.client.HTTPConnection("127.0.0.1", srv.server_address[1], timeout=5)
            conn.request("GET", "/api/info")
            self.assertEqual(conn.getresponse().status, 200)
            conn.close()
        finally:
            srv.shutdown()
            srv.server_close()


class PdfConvertTests(unittest.TestCase):
    def test_svg_size_parsing(self):
        d = tempfile.mkdtemp()
        p = os.path.join(d, 'a.svg')
        open(p, 'w').write('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 432 288" width="432" height="288"></svg>')
        self.assertEqual(pdfconvert.svg_size(p), (432.0, 288.0))
        shutil.rmtree(d)


if __name__ == '__main__':
    unittest.main()
