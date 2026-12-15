"""Command line entry point: ``keyhtml [deck.html]`` and ``keyhtml import deck.pptx``."""
import argparse
import os
import sys
import threading
import webbrowser
import urllib.parse

from . import __version__
from .server import make_server


def main(argv=None):
    argv = sys.argv[1:] if argv is None else list(argv)
    if argv and argv[0] == "import":  # keyhtml import talk.pptx [--pdf talk.pdf]: convert, then open the result
        from . import pptximport
        rest = [a for a in argv[1:] if a != "--no-browser"]
        out = pptximport.main(rest)
        if "--no-browser" in argv:
            print("open it with: keyhtml %s" % out)
            return
        argv = [out]
    ap = argparse.ArgumentParser(prog="keyhtml", description="Keynote-like editor for HTML slide decks.",
                                 epilog="keyhtml import talk.pptx [--pdf talk.pdf] converts a PowerPoint deck (a Keynote export) first.")
    ap.add_argument("file", nargs="?", help="deck .html to open (created if missing)")
    ap.add_argument("--root", help="directory to serve (default: the deck's directory, or cwd)")
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--no-browser", action="store_true", help="do not open a browser window")
    ap.add_argument("--token", default=os.environ.get("KEYHTML_TOKEN"), help=argparse.SUPPRESS)  # desktop app: required on every request
    ap.add_argument("--exit-with-parent", action="store_true", help=argparse.SUPPRESS)  # desktop app: stop when stdin closes
    ap.add_argument("--version", action="version", version="keyhtml " + __version__)
    args = ap.parse_args(argv)

    file_rel = None
    if args.file:
        f = os.path.abspath(args.file)
        if not f.lower().endswith((".html", ".htm")):
            f += ".html"
        root = os.path.abspath(args.root) if args.root else os.path.dirname(f)
        file_rel = os.path.relpath(f, root).replace(os.sep, "/")
        if file_rel.startswith(".."):
            sys.exit("error: %s is not inside --root %s" % (f, root))
    else:
        root = os.path.abspath(args.root or os.getcwd())

    srv, app = make_server(root, args.host, args.port, token=args.token)
    host, port = srv.server_address[:2]
    url = "http://%s:%d/edit" % (host, port)
    if file_rel:
        url += "?file=" + urllib.parse.quote(file_rel)
    print("keyhtml %s" % __version__)
    print("  root:   %s" % app.root)
    print("  editor: %s" % url)
    backend = app.info()["pdf_backend"]
    print("  pdf:    %s" % (backend or "NO CONVERTER FOUND - run: pip install pymupdf"))
    print("Press Ctrl-C to stop.", flush=True)
    if args.exit_with_parent:  # the app that started this server holds our stdin: when it goes, so do we
        def watch():
            try:
                sys.stdin.buffer.read()
            finally:
                os._exit(0)
        threading.Thread(target=watch, daemon=True).start()
    if not args.no_browser:
        threading.Timer(0.4, lambda: webbrowser.open(url)).start()
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\nbye")
    finally:
        srv.server_close()


if __name__ == "__main__":
    main()
