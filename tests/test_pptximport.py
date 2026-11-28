"""The PowerPoint importer on a small hand-made .pptx (no PDF, no media).
Run:  python -m unittest tests.test_pptximport   (needs Pillow; skipped otherwise)"""
import os
import re
import shutil
import sys
import tempfile
import unittest
import zipfile

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))

try:
    import PIL  # noqa: F401
    from keyhtml import pptximport
except ImportError:  # pragma: no cover
    pptximport = None

A = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"'
NS = A + ' xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/'


def rels(*pairs):
    return ('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
            ''.join('<Relationship Id="%s" Type="%s%s" Target="%s"/>' % (i, REL, t, tg) for i, t, tg in pairs) + '</Relationships>')


def sp(i, name, x, y, w, h, body='', geom='<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>', extra='', txbox=True, xattr=''):
    return ('<p:sp><p:nvSpPr><p:cNvPr id="%d" name="%s"/><p:cNvSpPr%s/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm%s><a:off x="%d" y="%d"/><a:ext cx="%d" cy="%d"/></a:xfrm>%s%s</p:spPr>'
            '<p:txBody><a:bodyPr lIns="50800" tIns="50800" rIns="50800" bIns="50800" anchor="ctr"/><a:lstStyle/>%s</p:txBody></p:sp>') % (
        i, name, ' txBox="1"' if txbox else '', xattr, x * 12700, y * 12700, w * 12700, h * 12700, geom, extra, body or '<a:p><a:pPr/></a:p>')


SLIDE1 = (
    sp(2, 'Title', 100, 50, 800, 100,
       '<a:p><a:pPr algn="ctr"><a:defRPr b="1" sz="6400"><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:latin typeface="Arial"/></a:defRPr></a:pPr>'
       '<a:r><a:t>Radius R</a:t></a:r><a:r><a:rPr baseline="-5999"/><a:t>p</a:t></a:r><a:r><a:rPr><a:solidFill><a:srgbClr val="FAE232"/></a:solidFill></a:rPr><a:t> matters</a:t></a:r></a:p>') +
    sp(3, 'Fade', 0, 0, 1920, 300, extra='<a:gradFill><a:gsLst><a:gs pos="0"><a:srgbClr val="000000"><a:alpha val="84000"/></a:srgbClr></a:gs>'
       '<a:gs pos="100000"><a:srgbClr val="000000"><a:alpha val="0"/></a:srgbClr></a:gs></a:gsLst><a:lin ang="5400000"/></a:gradFill>', txbox=False) +
    sp(4, 'Line', 200, 600, 400, 0, geom='<a:prstGeom prst="line"><a:avLst/></a:prstGeom>',
       extra='<a:ln w="50800"><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:headEnd type="triangle" len="sm"/><a:tailEnd type="triangle" len="sm"/></a:ln>', txbox=False) +
    sp(5, 'Curve', 700, 500, 300, 150, geom='<a:custGeom><a:avLst/><a:pathLst><a:path w="21600" h="21600"><a:moveTo><a:pt x="0" y="21600"/></a:moveTo>'
       '<a:cubicBezTo><a:pt x="5000" y="0"/><a:pt x="15000" y="0"/><a:pt x="21600" y="10000"/></a:cubicBezTo></a:path></a:pathLst></a:custGeom>',
       extra='<a:noFill/><a:ln w="25400"><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill><a:tailEnd type="arrow"/></a:ln>', txbox=False) +
    sp(6, 'List', 100, 700, 600, 200,
       '<a:p><a:pPr marL="381000" indent="-381000"><a:buChar char="&#8226;"/><a:defRPr sz="3200"><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></a:defRPr></a:pPr><a:r><a:t>one</a:t></a:r></a:p>'
       '<a:p><a:pPr marL="381000" indent="-381000"><a:buChar char="&#8226;"/><a:defRPr sz="3200"><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></a:defRPr></a:pPr><a:r><a:t>two</a:t></a:r></a:p>') +
    sp(7, 'Cover', 1200, 700, 300, 100, extra='<a:solidFill><a:srgbClr val="112233"/></a:solidFill>', txbox=False) +
    '<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="8" name="Table"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>'
    '<p:xfrm><a:off x="12700000" y="1270000"/><a:ext cx="5080000" cy="1270000"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table">'
    '<a:tbl><a:tblPr/><a:tblGrid><a:gridCol w="2540000"/><a:gridCol w="2540000"/></a:tblGrid>' +
    ''.join('<a:tr h="635000">' + ''.join('<a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="1800"/></a:pPr><a:r><a:t>%s</a:t></a:r></a:p></a:txBody><a:tcPr anchor="ctr"/></a:tc>' % c for c in row) + '</a:tr>'
            for row in (('Name', 'Age'), ('Pleiades', '112'))) +
    '</a:tbl></a:graphicData></a:graphic></p:graphicFrame>')

EFFECT = ('<p:par><p:cTn id="%d" fill="hold"><p:stCondLst><p:cond delay="indefinite"/></p:stCondLst><p:childTnLst><p:par><p:cTn id="%d" fill="hold"><p:stCondLst><p:cond delay="0"/></p:stCondLst>'
          '<p:childTnLst><p:par><p:cTn id="%d" presetClass="%s" nodeType="clickEffect" presetID="1" fill="hold"><p:stCondLst><p:cond delay="0"/></p:stCondLst><p:childTnLst><p:set><p:cBhvr>'
          '<p:cTn id="%d" fill="hold"/><p:tgtEl><p:spTgt spid="%d"/></p:tgtEl></p:cBhvr></p:set></p:childTnLst></p:cTn></p:par></p:childTnLst></p:cTn></p:par></p:childTnLst></p:cTn></p:par>')
TIMING = ('<p:timing><p:tnLst><p:par><p:cTn id="1" nodeType="tmRoot"><p:childTnLst><p:seq><p:cTn id="2" nodeType="mainSeq"><p:childTnLst>' +
          EFFECT % (3, 4, 5, 'entr', 6, 6) + EFFECT % (7, 8, 9, 'exit', 10, 7) + '</p:childTnLst></p:cTn></p:seq></p:childTnLst></p:cTn></p:par></p:tnLst></p:timing>')


def slide(body, attrs='', after=''):
    return ('<p:sld %s%s><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>%s</p:spTree></p:cSld>%s</p:sld>' % (NS, attrs, body, after))


def write_pptx(path):
    z = zipfile.ZipFile(path, 'w')
    z.writestr('ppt/presentation.xml', '<p:presentation %s><p:sldIdLst><p:sldId id="256" r:id="rId2"/><p:sldId id="257" r:id="rId3"/></p:sldIdLst><p:sldSz cx="24384000" cy="13716000"/></p:presentation>' % NS)
    z.writestr('ppt/_rels/presentation.xml.rels', rels(('rId1', 'slideMaster', 'slideMasters/slideMaster1.xml'), ('rId2', 'slide', 'slides/slide1.xml'), ('rId3', 'slide', 'slides/slide2.xml')))
    z.writestr('ppt/theme/theme1.xml', '<a:theme %s><a:themeElements><a:clrScheme name="x"><a:dk1><a:srgbClr val="000000"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1>'
               '<a:accent1><a:srgbClr val="0076BA"/></a:accent1></a:clrScheme></a:themeElements></a:theme>' % A)
    z.writestr('ppt/slideMasters/slideMaster1.xml', '<p:sldMaster %s><p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="000000"/></a:solidFill></p:bgPr></p:bg><p:spTree/></p:cSld>'
               '<p:clrMap bg1="dk1" tx1="lt1" bg2="dk1" tx2="lt1"/></p:sldMaster>' % NS)
    z.writestr('ppt/slideLayouts/slideLayout1.xml', '<p:sldLayout %s><p:cSld><p:spTree/></p:cSld></p:sldLayout>' % NS)
    for n, xml in ((1, slide(SLIDE1, after=TIMING)),
                   (2, slide(sp(2, 'Title', 300, 400, 800, 100, '<a:p><a:pPr><a:defRPr sz="4000"><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></a:defRPr></a:pPr><a:r><a:t>Hidden</a:t></a:r></a:p>'),
                             attrs=' show="0"', after='<p:transition xmlns:p159="http://schemas.microsoft.com/office/powerpoint/2015/09/main" xmlns:p14="http://schemas.microsoft.com/office/powerpoint/2010/main" p14:dur="2000"><p159:morph option="byObject"/></p:transition>'))):
        z.writestr('ppt/slides/slide%d.xml' % n, xml)
        z.writestr('ppt/slides/_rels/slide%d.xml.rels' % n, rels(('rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml')))
    z.close()


@unittest.skipUnless(pptximport, 'Pillow not installed')
class PptxImportTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.dir = tempfile.mkdtemp(prefix='keyhtml-pptx-')
        write_pptx(os.path.join(cls.dir, 'talk.pptx'))
        cls.report = pptximport.convert(os.path.join(cls.dir, 'talk.pptx'), cls.dir, 'talk')
        with open(os.path.join(cls.dir, 'talk.html'), encoding='utf-8') as f:
            cls.html = f.read()
        cls.slides = re.findall(r'<section.*?</section>', cls.html, re.S)

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.dir, ignore_errors=True)

    def el(self, needle, slide=0):
        """the opening tag of the object whose markup contains `needle`"""
        for m in re.finditer(r'<div class="kh-el[^>]*>.*', self.slides[slide]):
            if needle in m.group(0):
                return m.group(0)
        self.fail('no object with %r' % needle)

    def test_deck(self):
        self.assertEqual(self.report['slides'], 2)
        self.assertEqual(self.report['warnings'], [])
        self.assertIn('data-width="1920" data-height="1080"', self.html)
        self.assertIn('--kh-bg:#000000', self.html)       # the master's background
        self.assertIn('--kh-color:#ffffff', self.html)    # the color most text has
        self.assertTrue(os.path.isdir(self.report['assets']))

    def test_text_runs(self):
        t = self.el('Radius R')
        self.assertIn('left:100px;top:50px;width:800px;height:100px', t)
        self.assertIn('font-size:64px', t)
        self.assertIn('font-weight:700', t)
        self.assertIn('text-align:center', t)
        self.assertRegex(t, r'<sub[^>]*>p</sub>')                                 # a Keynote subscript (baseline -6%)
        self.assertIn('<span style="color:#fae232"> matters</span>', t)
        self.assertNotIn('color:#ffffff', t)                                      # the deck's own text color is not repeated

    def test_gradient_fill(self):
        t = self.el('data-fill=')
        self.assertIn('data-fill="linear|180|#000000|84|#000000|0"', t)
        self.assertIn('linear-gradient(180deg,rgba(0,0,0,0.84),rgba(0,0,0,0))', t)

    def test_line_with_bar_ends(self):
        t = self.el('kh-shape-line')
        for a in ('data-stroke="#ffffff"', 'data-stroke-width="4"', 'data-arrow="both"', 'data-cap="bar"'):
            self.assertIn(a, t)
        self.assertIn('left:200px', t)
        self.assertIn('width:400px', t)

    def test_freeform_path(self):
        t = self.el('kh-shape-path')
        for a in ('data-d="M0,21600C5000,0 15000,0 21600,10000"', 'data-vb="21600 21600"', 'data-stroke="#ff0000"', 'data-arrow="end"', 'data-cap="open"'):
            self.assertIn(a, t)

    def test_list_and_builds(self):
        t = self.el('<li')
        self.assertIn('data-build="1"', t)
        self.assertEqual(t.count('<li'), 2)
        self.assertIn('padding-left:30px', t)
        cover = self.el('background:#112233')
        self.assertIn('data-build-out="2"', cover)   # leaves on the second click
        self.assertNotIn('data-build="', cover)

    def test_table(self):
        t = self.el('<table')
        self.assertIn('left:1000px;top:100px;width:400px;height:100px', t)
        self.assertEqual(t.count('<td'), 4)
        self.assertIn('>Pleiades<', t)

    def test_hidden_slide_and_magic_move(self):
        tag = re.match(r'<section[^>]*>', self.slides[1]).group(0)
        self.assertIn('data-skip="1"', tag)
        self.assertIn('data-transition="magic"', tag)
        self.assertIn('data-transition-duration="2"', tag)
        self.assertIn('data-link=', self.el('Radius R'))           # "Title" on both slides: linked
        self.assertIn('data-link=', self.el('Hidden', 1))


if __name__ == '__main__':
    unittest.main()
