#!/usr/bin/env bash
# Builds desktop/build/python: a private, relocatable Python with keyhtml, PyMuPDF and Pillow installed,
# which the packaged app runs as its server. Needs uv (https://docs.astral.sh/uv/).
#   PYTHON_VERSION=3.12 bash scripts/bundle-python.sh
set -euo pipefail
cd "$(dirname "$0")/.."
REPO="$(cd .. && pwd)"
VERSION="${PYTHON_VERSION:-3.12}"
OUT=build/python
TMP=build/.python-download

rm -rf "$OUT" "$TMP"
uv python install "$VERSION" --install-dir "$TMP" --no-bin >/dev/null 2>&1 || uv python install "$VERSION" --install-dir "$TMP"
SRC="$(find "$TMP" -maxdepth 1 -type d -name 'cpython-*' | head -1)"
[ -n "$SRC" ] || { echo "no Python found in $TMP" >&2; exit 1; }
cp -R "$SRC" "$OUT"          # -R, not -a: resolve nothing, keep the symlinks inside
rm -rf "$TMP"
PY="$OUT/bin/python3"

uv pip install --quiet --python "$PY" --break-system-packages --no-cache "$REPO" pillow
# without its optional dependencies (onnxruntime, numpy, … for layout analysis, 150 MB): keyhtml only converts pages to SVG
uv pip install --quiet --python "$PY" --break-system-packages --no-cache --no-deps pymupdf

# what a server does not need
LIB="$(echo "$OUT"/lib/python3.*)"
rm -rf "$LIB"/{test,idlelib,tkinter,turtledemo,ensurepip,lib2to3,pydoc_data,turtle.py} "$LIB"/config-*/*.a \
       "$LIB"/lib-dynload/_tkinter*.so "$LIB"/site-packages/{pip,pip-*,setuptools,setuptools-*,wheel,wheel-*} \
       "$OUT"/lib/{tcl*,tk*,itcl*,thread*,libtcl*,libtk*,pkgconfig} "$OUT"/share "$OUT"/include
rm -rf "$LIB"/site-packages/pymupdf/{mupdf-devel,layout}
find "$OUT/bin" -mindepth 1 ! -name 'python3*' -delete
find "$OUT" -name '__pycache__' -type d -prune -exec rm -rf {} +
# compiled now: the app bundle is signed and must not change when it runs
"$PY" -I -m compileall -q -j 0 "$LIB" >/dev/null || true

"$PY" -I -c "
import sys, os, tempfile, keyhtml, pymupdf, PIL
from keyhtml import pdfconvert
d = tempfile.mkdtemp(); doc = pymupdf.open(); doc.new_page().insert_text((72, 72), 'keyhtml'); doc.save(os.path.join(d, 'a.pdf'))
pdfconvert.pdf_to_svg(os.path.join(d, 'a.pdf'), 1, os.path.join(d, 'a.svg'))
assert '<svg' in open(os.path.join(d, 'a.svg')).read() and pdfconvert.available_backend() == 'pymupdf'
print('bundled python %s, keyhtml %s, PyMuPDF %s, Pillow %s' % (sys.version.split()[0], keyhtml.__version__, pymupdf.VersionBind, PIL.__version__))"

cat > build/THIRD-PARTY.txt <<NOTICE
keyhtml (MIT license) is distributed in this app together with:

  Electron and Chromium   MIT and BSD-style licenses   https://www.electronjs.org
  Python                  PSF License                  https://www.python.org
  Pillow                  MIT-CMU License              https://python-pillow.org
  PyMuPDF and MuPDF       GNU AGPL v3                  https://pymupdf.io
  MathJax                 Apache License 2.0           https://www.mathjax.org
  highlight.js            BSD 3-Clause License         https://highlightjs.org

PyMuPDF and MuPDF are licensed under the GNU Affero General Public License, version 3. Their source
is available from https://github.com/pymupdf/PyMuPDF and https://mupdf.com, and the source of keyhtml,
including the scripts that build this app, from https://github.com/lgbouma/keyhtml. The license texts
are in python/lib/python3.*/site-packages/*.dist-info inside this app.
NOTICE
du -sh "$OUT" | cut -f1
