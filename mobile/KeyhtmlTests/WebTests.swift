import WebKit
import XCTest
@testable import Keyhtml

/// A real web view talking to Server through the app's URL scheme: what the editor and the player do.
final class WebTests: XCTestCase {
    var root: URL!
    var documents: URL!
    var server: Server!
    var handler: SchemeHandler!
    var web: WKWebView!

    @MainActor
    override func setUp() async throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent("kh-web-" + UUID().uuidString)
        documents = root.appendingPathComponent("Documents")
        let fm = FileManager.default
        try fm.createDirectory(at: documents, withIntermediateDirectories: true)
        let examples = Bundle.main.resourceURL!.appendingPathComponent("examples")
        try fm.copyItem(at: examples.appendingPathComponent("demo.html"), to: documents.appendingPathComponent("demo.html"))
        try fm.copyItem(at: examples.appendingPathComponent("demo_assets"), to: documents.appendingPathComponent("demo_assets"))
        let store = LocationStore(stateDirectory: root.appendingPathComponent("state"), documents: documents)
        server = Server(locations: store, staticDirectory: Bundle.main.resourceURL!.appendingPathComponent("static"),
                        backups: root.appendingPathComponent("backups"), version: "9.9")
        handler = SchemeHandler(server: server)
        let configuration = WKWebViewConfiguration()
        configuration.setURLSchemeHandler(handler, forURLScheme: SchemeHandler.scheme)
        configuration.websiteDataStore = .nonPersistent()
        configuration.userContentController.addUserScript(WKUserScript(source: Scripts.blobBodies, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        configuration.allowsInlineMediaPlayback = true
        configuration.mediaTypesRequiringUserActionForPlayback = []
        web = WKWebView(frame: CGRect(x: 0, y: 0, width: 390, height: 700), configuration: configuration)
        UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first?.keyWindow?.addSubview(web)
    }

    @MainActor
    override func tearDown() async throws {
        web.removeFromSuperview()
        web = nil
        try? FileManager.default.removeItem(at: root)
    }

    /// Runs the body of an async JavaScript function in the page and returns what it returns.
    @MainActor
    private func js(_ body: String) async throws -> Any? {
        try await withCheckedThrowingContinuation { continuation in
            web.callAsyncJavaScript(body, arguments: [:], in: nil, in: .page) { result in
                continuation.resume(with: result.map { $0 as Any? })
            }
        }
    }

    @MainActor
    private func load(_ url: URL, until ready: String, timeout: TimeInterval = 30) async throws {
        web.load(URLRequest(url: url))
        let end = Date().addingTimeInterval(timeout)
        while Date() < end {
            try await Task.sleep(for: .milliseconds(200))
            if let ok = try? await js("return !!(\(ready))") as? Bool, ok { return }
        }
        XCTFail("page not ready: \(ready)")
    }

    @MainActor
    func testFetchSaveAndUploadReachTheServer() async throws {
        try await load(SchemeHandler.deckURL("local/demo.html"), until: "location.protocol === 'khapp:' && document.readyState === 'complete'")
        // WebKit gives a page of a scheme of the app's own no origin string; its requests and storage still work
        let origin = try await js("return location.origin + ' ' + location.host + ' ' + self.origin") as? String
        print("origin of an app page: \(origin ?? "?")")

        let info = try await js("return await (await fetch('/api/info')).json()") as? [String: Any]
        XCTAssertEqual(info?["version"] as? String, "9.9")

        // a JSON body, as /api/save gets it (with text outside ASCII)
        let saved = try await js("""
            const r = await fetch('/api/save', { method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ file: 'local/made.html', html: '<p>héllo ☃</p>', mtime: 0 }) });
            return { status: r.status, body: await r.json() };
            """) as? [String: Any]
        XCTAssertEqual(saved?["status"] as? Int, 200)
        XCTAssertEqual(try String(contentsOf: documents.appendingPathComponent("made.html")), "<p>héllo ☃</p>")

        // raw bytes, as /api/upload gets them: an ArrayBuffer, and a Blob (a chosen file), which only arrives
        // because Scripts.blobBodies turns it into an ArrayBuffer first
        let uploaded = try await js("""
            const bytes = new Uint8Array(70000); for (let i = 0; i < bytes.length; i++) bytes[i] = i % 251;
            const a = await fetch('/api/upload?file=' + encodeURIComponent('local/made.html') + '&name=' + encodeURIComponent('one two.bin'), { method: 'POST', body: bytes.buffer });
            const b = await fetch('/api/upload?file=local%2Fmade.html&name=blob.png', { method: 'POST', body: new Blob([bytes]) });
            return { a: await a.json(), b: await b.json(), statusA: a.status, statusB: b.status };
            """) as? [String: Any]
        XCTAssertEqual(uploaded?["statusA"] as? Int, 200)
        XCTAssertEqual((uploaded?["a"] as? [String: Any])?["size"] as? Int, 70000)
        XCTAssertEqual((uploaded?["a"] as? [String: Any])?["url"] as? String, "made_assets/one_two.bin")
        let expected = Data((0..<70000).map { UInt8($0 % 251) })
        XCTAssertEqual(try Data(contentsOf: documents.appendingPathComponent("made_assets/one_two.bin")), expected)
        XCTAssertEqual(uploaded?["statusB"] as? Int, 200)
        XCTAssertEqual((uploaded?["b"] as? [String: Any])?["size"] as? Int, 70000)
        XCTAssertEqual(try Data(contentsOf: documents.appendingPathComponent("made_assets/blob.png")), expected)

        // an error keeps its status and message
        let refused = try await js("const r = await fetch('/api/load?file=nowhere%2Fa.html'); return { status: r.status, body: await r.json() }") as? [String: Any]
        XCTAssertEqual(refused?["status"] as? Int, 404)
        XCTAssertNotNil((refused?["body"] as? [String: Any])?["error"])

        // settings survive in localStorage under this origin
        let value1 = try await js("localStorage.setItem('kh-test', '1'); return localStorage.getItem('kh-test')") as? String
        XCTAssertEqual(value1, "1")
    }

    @MainActor
    func testTheDeckPlaysWithItsPicturesAndMovie() async throws {
        try await load(SchemeHandler.deckURL("local/demo.html"), until: "window.khPlayer && document.readyState === 'complete'")
        let value2 = try await js("return khPlayer.slides.length") as? Int
        XCTAssertEqual(value2, 7)
        // every picture of the deck arrived
        let broken = try await js("""
            await Promise.all(Array.from(document.images).map(i => i.complete ? null : new Promise(r => { i.onload = i.onerror = r; })));
            return Array.from(document.images).filter(i => !i.naturalWidth).map(i => i.getAttribute('src'));
            """) as? [String]
        XCTAssertEqual(broken, [])
        // the movie loads through range requests
        let movie = try await js("""
            const v = document.querySelector('video');
            if (v.readyState < 1) await new Promise((resolve, reject) => {
              v.addEventListener('loadedmetadata', resolve); v.addEventListener('error', () => reject(new Error('movie error ' + (v.error && v.error.code))));
              setTimeout(() => reject(new Error('movie timeout, readyState ' + v.readyState + ' networkState ' + v.networkState)), 15000);
              v.load();
            });
            return { w: v.videoWidth, h: v.videoHeight, d: v.duration };
            """) as? [String: Any]
        XCTAssertGreaterThan((movie?["w"] as? Int) ?? 0, 0)
        XCTAssertGreaterThan((movie?["d"] as? Double) ?? 0, 0)
        // going to the next slide through the player's own interface
        let value3 = try await js("khPlayer.next(); return khPlayer.current().index") as? Int
        XCTAssertEqual(value3, 1)
    }

    @MainActor
    func testTheEditorOpensADeckAndSavesIt() async throws {
        let before = try String(contentsOf: documents.appendingPathComponent("demo.html"))
        try await load(SchemeHandler.editorURL("local/demo.html"), until: "window.KH && KH.model && KH.model.deck && KH.model.file && KH.assets")
        let value4 = try await js("return KH.model.file") as? String
        XCTAssertEqual(value4, "local/demo.html")
        let value5 = try await js("return KH.model.slides().length") as? Int
        XCTAssertEqual(value5, 7)
        // change the title's text, as typing would, and save
        let saved = try await js("""
            const body = document.querySelector('#canvas .kh-slide .kh-text .kh-body');
            body.textContent = 'Edited on the phone';
            KH.model.history.push();
            await KH.io.save({ quiet: true });
            return { dirty: KH.io.dirty, mtime: KH.model.mtime };
            """) as? [String: Any]
        XCTAssertEqual(saved?["dirty"] as? Bool, false)
        let after = try String(contentsOf: documents.appendingPathComponent("demo.html"))
        XCTAssertNotEqual(before, after)
        XCTAssertTrue(after.contains("Edited on the phone"))
        XCTAssertTrue(after.contains("class=\"kh-deck"))
        // the version before is kept
        let kept = try FileManager.default.contentsOfDirectory(atPath: root.appendingPathComponent("backups/local/demo.html").path)
        XCTAssertEqual(kept.count, 1)
    }
}
