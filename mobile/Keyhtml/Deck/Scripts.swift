import Foundation

/// The JavaScript the app adds to its pages.
enum Scripts {
    static func quote(_ s: String) -> String {
        let data = (try? JSONSerialization.data(withJSONObject: [s])) ?? Data("[\"\"]".utf8)
        return String(String(decoding: data, as: UTF8.self).dropFirst().dropLast())
    }

    static func json(_ object: Any) -> String {
        String(decoding: (try? JSONSerialization.data(withJSONObject: object)) ?? Data("{}".utf8), as: UTF8.self)
    }

    /// Errors and warnings of a page go to the app's log (Log.web).
    static let console = """
    (function () {
      var mh = window.webkit && webkit.messageHandlers && webkit.messageHandlers.kh;
      if (!mh) return;
      function send(level, args) {
        try {
          var text = Array.prototype.map.call(args, function (a) {
            if (a instanceof Error) return a.message + (a.stack ? '\\n' + a.stack : '');
            if (typeof a === 'object') { try { return JSON.stringify(a); } catch (e) { return String(a); } }
            return String(a);
          }).join(' ');
          mh.postMessage({ name: 'log', arg: { level: level, text: text.slice(0, 2000) } }).catch(function () {});
        } catch (e) {}
      }
      ['error', 'warn'].forEach(function (level) {
        var original = console[level];
        console[level] = function () { send(level, arguments); return original.apply(console, arguments); };
      });
      window.addEventListener('error', function (e) { send('error', [e.message + ' (' + (e.filename || '').replace(/^.*\\//, '') + ':' + e.lineno + ')']); });
      window.addEventListener('unhandledrejection', function (e) { send('error', ['unhandled rejection: ' + (e.reason && e.reason.message || e.reason)]); });
    })();
    """

    /// In a deck that is being shown: tells the app which slide is up, with its presenter notes, and
    /// keeps a swipe from changing the slide while the picture is zoomed in (the swipe then pans).
    static let player = """
    (function () {
      var mh = window.webkit && webkit.messageHandlers && webkit.messageHandlers.kh;
      if (!mh || window.top !== window) return;
      function post(name, arg) { try { mh.postMessage({ name: name, arg: arg }).catch(function () {}); } catch (e) {} }
      function slide() {
        var p = window.khPlayer;
        if (!p || !p.current) return;
        var c = p.current(), s = c.slide, notes = s ? s.querySelector('aside.kh-notes') : null;
        post('slide', { index: c.index, step: c.step, count: (p.slides || []).length,
          all: s ? Array.prototype.indexOf.call(document.querySelectorAll('.kh-slide'), s) : c.index,
          notes: notes ? notes.innerHTML : '' });
      }
      document.addEventListener('kh:slide', function () { setTimeout(slide, 0); });
      function zoomed() { return window.visualViewport && window.visualViewport.scale > 1.02; }
      ['touchstart', 'touchend', 'click'].forEach(function (type) {
        window.addEventListener(type, function (e) { if (zoomed()) e.stopPropagation(); }, true);
      });
      function ready() {
        var deck = document.querySelector('.kh-deck');
        post('deck', { isDeck: !!(deck && window.khPlayer), title: document.title,
          width: deck ? parseFloat(deck.getAttribute('data-width')) || 1920 : 0,
          height: deck ? parseFloat(deck.getAttribute('data-height')) || 1080 : 0 });
        slide();
        setTimeout(function () {
          var n = 0;
          Array.prototype.forEach.call(document.images, function (i) { if (i.complete && !i.naturalWidth && i.getAttribute('src')) n++; });
          post('missing', { count: n });
        }, 1500);
      }
      if (document.readyState === 'complete') setTimeout(ready, 0);
      else window.addEventListener('load', function () { setTimeout(ready, 0); });
    })();
    """

    /// WebKit does not hand the body of a request to the app when it is a Blob or a File (a picture chosen
    /// for a slide): it arrives empty. An ArrayBuffer does arrive, so such a body is read into one first.
    static let blobBodies = """
    (function () {
      var send = window.fetch;
      window.fetch = function (input, init) {
        if (!init || !(init.body instanceof Blob)) return send.call(window, input, init);
        return init.body.arrayBuffer().then(function (bytes) {
          var copy = {};
          for (var k in init) copy[k] = init[k];
          copy.body = bytes;
          return send.call(window, input, copy);
        });
      };
    })();
    """

    /// In the editor: window.khMobile, which keyhtml/static/js/mobile.js uses the way desktop.js uses
    /// the desktop app's window.khDesktop. `labels` maps a location id to the name shown for it.
    static func editor(labels: [String: String], version: String) -> String {
        blobBodies + """
        (function () {
          if (window.top !== window || location.pathname.replace(/\\/$/, '') !== '/edit') return;
          var mh = window.webkit.messageHandlers.kh, listeners = [], labels = \(json(labels));
          window.khMobile = {
            platform: 'ios',
            version: \(quote(version)),
            features: { pdf: false, standalone: true, share: true },
            pretty: function (file) {
              file = String(file || '').replace(/^\\/+/, '');
              var i = file.indexOf('/'), id = i < 0 ? file : file.slice(0, i), rest = i < 0 ? '' : file.slice(i + 1);
              var label = labels[id];
              if (label === undefined) return file;
              return label && rest ? label + ' ▸ ' + rest : (label || rest);
            },
            invoke: function (name, arg) { return mh.postMessage({ name: name, arg: arg === undefined ? null : arg }); },
            send: function (name, arg) { mh.postMessage({ name: name, arg: arg === undefined ? null : arg }).catch(function () {}); },
            onCommand: function (fn) { listeners.push(fn); },
            _command: function (name, arg) { listeners.forEach(function (fn) { try { fn(name, arg); } catch (e) { console.error(e); } }); }
          };
        })();
        """
    }
}
