import XCTest
@testable import Keyhtml

/// The app's stand-in for keyhtml/server.py, on scratch folders.
final class ServerTests: XCTestCase {
    var root: URL!
    var documents: URL!
    var store: LocationStore!
    var server: Server!

    override func setUpWithError() throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent("kh-tests-" + UUID().uuidString)
        documents = root.appendingPathComponent("Documents")
        try FileManager.default.createDirectory(at: documents, withIntermediateDirectories: true)
        store = LocationStore(stateDirectory: root.appendingPathComponent("state"), documents: documents)
        server = Server(locations: store, staticDirectory: Bundle.main.resourceURL!.appendingPathComponent("static"),
                        backups: root.appendingPathComponent("backups"), version: "9.9")
    }

    override func tearDown() {
        try? FileManager.default.removeItem(at: root)
    }

    private func write(_ text: String, _ path: String) throws {
        let url = documents.appendingPathComponent(path)
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data(text.utf8).write(to: url)
    }

    private func json(_ response: Server.Response) throws -> [String: Any] {
        guard case .data(let data) = response.body else { XCTFail("no data"); return [:] }
        return try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
    }

    private func get(_ path: String, query: [String: String] = [:], headers: [String: String] = [:]) -> Server.Response {
        server.respond(to: Server.Request(method: "GET", path: path.removingPercentEncoding ?? path, encodedPath: path, query: query, headers: headers))
    }

    private func post(_ path: String, _ body: [String: Any]) throws -> Server.Response {
        server.respond(to: Server.Request(method: "POST", path: path, encodedPath: path, body: try JSONSerialization.data(withJSONObject: body)))
    }

    // MARK: paths

    func testPathsStayInsideTheirFolder() throws {
        XCTAssertEqual(try server.resolve("local/talks/a.html").url.path, documents.appendingPathComponent("talks/a.html").path)
        XCTAssertEqual(try server.resolve("local/talks/a.html").rel, "talks/a.html")
        XCTAssertThrowsError(try server.resolve("local/../secret.html"))
        XCTAssertThrowsError(try server.resolve("nowhere/a.html"))
        XCTAssertThrowsError(try Server.components(of: "local/%2e%2e/a.html"))
        XCTAssertEqual(try Server.components(of: "local/my%20talk/a%25b.html"), ["local", "my talk", "a%b.html"])
        XCTAssertEqual(get("/files/local/../x").status, 403)
        XCTAssertEqual(get("/files/nowhere/x").status, 404)
    }

    func testADeckOpenedAloneGivesNothingElse() throws {
        let outside = root.appendingPathComponent("elsewhere")
        try FileManager.default.createDirectory(at: outside, withIntermediateDirectories: true)
        try Data("<p>deck</p>".utf8).write(to: outside.appendingPathComponent("solo.html"))
        try Data("x".utf8).write(to: outside.appendingPathComponent("other.html"))
        let location = try store.add(outside.appendingPathComponent("solo.html"), isFile: true)
        XCTAssertTrue(location.isFile)
        XCTAssertEqual(try json(get("/api/load", query: ["file": location.id + "/solo.html"]))["html"] as? String, "<p>deck</p>")
        XCTAssertEqual(get("/files/\(location.id)/other.html").status, 404)
        XCTAssertEqual(get("/files/\(location.id)/solo_assets/a.png").status, 404)
        let upload = server.respond(to: Server.Request(method: "POST", path: "/api/upload", encodedPath: "/api/upload",
                                                       query: ["file": location.id + "/solo.html", "name": "a.png"], body: Data([1, 2, 3])))
        XCTAssertEqual(upload.status, 400)
        // saving the deck itself works
        let saved = try json(try post("/api/save", ["file": location.id + "/solo.html", "html": "<p>new</p>", "mtime": 0]))
        XCTAssertNotNil(saved["mtime"])
        XCTAssertEqual(try String(contentsOf: outside.appendingPathComponent("solo.html")), "<p>new</p>")
        // the same file picked again is the same entry
        XCTAssertEqual(try store.add(outside.appendingPathComponent("solo.html"), isFile: true).id, location.id)
    }

    // MARK: load, save

    func testLoadAndSaveWithConflictCheck() throws {
        let missing = try json(get("/api/load", query: ["file": "local/new.html"]))
        XCTAssertEqual(missing["exists"] as? Bool, false)
        XCTAssertEqual(try json(get("/api/stat", query: ["file": "local/new.html"]))["exists"] as? Bool, false)

        let first = try json(try post("/api/save", ["file": "local/sub/new.html", "html": "<p>one</p>", "mtime": 0]))
        let mtime = try XCTUnwrap(first["mtime"] as? Double)
        XCTAssertEqual(try String(contentsOf: documents.appendingPathComponent("sub/new.html")), "<p>one</p>")
        let loaded = try json(get("/api/load", query: ["file": "local/sub/new.html"]))
        XCTAssertEqual(loaded["html"] as? String, "<p>one</p>")
        XCTAssertEqual(try XCTUnwrap(loaded["mtime"] as? Double), mtime, accuracy: 1e-6)
        XCTAssertEqual(try json(get("/api/stat", query: ["file": "local/sub/new.html"]))["size"] as? Int, 10)

        // changed behind the editor's back: refused, unless forced
        Thread.sleep(forTimeInterval: 0.02)
        try write("<p>outside</p>", "sub/new.html")
        XCTAssertEqual(try post("/api/save", ["file": "local/sub/new.html", "html": "<p>two</p>", "mtime": mtime]).status, 409)
        XCTAssertEqual(try String(contentsOf: documents.appendingPathComponent("sub/new.html")), "<p>outside</p>")
        XCTAssertEqual(try post("/api/save", ["file": "local/sub/new.html", "html": "<p>two</p>", "mtime": mtime, "force": true]).status, 200)
        XCTAssertEqual(try String(contentsOf: documents.appendingPathComponent("sub/new.html")), "<p>two</p>")
        XCTAssertEqual(try post("/api/save", ["file": "local/notes.txt", "html": "x"]).status, 400)

        // what was replaced is kept inside the app
        let kept = root.appendingPathComponent("backups/local/sub__new.html")
        let backups = try FileManager.default.contentsOfDirectory(atPath: kept.path)
        XCTAssertEqual(backups.count, 1)
        XCTAssertEqual(try String(contentsOf: kept.appendingPathComponent(backups[0])), "<p>outside</p>")
    }

    func testOnlyAFewBackupsAreKept() throws {
        for i in 0..<(Server.backupsKept + 4) {
            XCTAssertEqual(try post("/api/save", ["file": "local/a.html", "html": "v\(i)", "force": true]).status, 200)
            Thread.sleep(forTimeInterval: 0.003)
        }
        let kept = try FileManager.default.contentsOfDirectory(atPath: root.appendingPathComponent("backups/local/a.html").path)
        XCTAssertEqual(kept.count, Server.backupsKept)
    }

    func testList() throws {
        try write("a", "b.html"); try write("a", "A.htm"); try write("a", "notes.txt"); try write("a", ".hidden.html")
        try write("a", "talk_assets/x.html"); try write("a", "sub/c.html")
        let listing = try json(get("/api/list", query: ["dir": "local"]))
        XCTAssertEqual((listing["decks"] as? [[String: Any]])?.compactMap { $0["name"] as? String }, ["A.htm", "b.html"])
        XCTAssertEqual(listing["dirs"] as? [String], ["sub"])
        XCTAssertEqual(try json(get("/api/list", query: ["dir": "local/sub"]))["dir"] as? String, "local/sub")
    }

    // MARK: files

    func testRanges() {
        XCTAssertNil(Server.parseRange("items=0-1", size: 10))
        var r = Server.parseRange("bytes=0-1", size: 10)
        XCTAssertEqual(r??.0, 0); XCTAssertEqual(r??.1, 1)
        r = Server.parseRange("bytes=4-", size: 10)
        XCTAssertEqual(r??.0, 4); XCTAssertEqual(r??.1, 9)
        r = Server.parseRange("bytes=-3", size: 10)
        XCTAssertEqual(r??.0, 7); XCTAssertEqual(r??.1, 9)
        r = Server.parseRange("bytes=2-500", size: 10)
        XCTAssertEqual(r??.1, 9)
        r = Server.parseRange("bytes=10-", size: 10)
        XCTAssertNotNil(r); XCTAssertNil(r!)
    }

    func testFilesAreServedWithRanges() throws {
        try write("0123456789", "talk_assets/data.txt")
        let whole = get("/files/local/talk_assets/data.txt")
        XCTAssertEqual(whole.status, 200)
        XCTAssertEqual(whole.headers["Content-Length"], "10")
        XCTAssertEqual(whole.headers["Content-Type"], "text/plain; charset=utf-8")
        guard case .file(_, let offset, let length) = whole.body else { return XCTFail("not a file") }
        XCTAssertEqual(offset, 0); XCTAssertEqual(length, 10)

        let part = get("/files/local/talk_assets/data.txt", headers: ["Range": "bytes=2-5"])
        XCTAssertEqual(part.status, 206)
        XCTAssertEqual(part.headers["Content-Range"], "bytes 2-5/10")
        XCTAssertEqual(part.headers["Content-Length"], "4")
        guard case .file(_, let o2, let l2) = part.body else { return XCTFail("not a file") }
        XCTAssertEqual(o2, 2); XCTAssertEqual(l2, 4)

        XCTAssertEqual(get("/files/local/talk_assets/data.txt", headers: ["range": "bytes=50-"]).status, 416)
        XCTAssertEqual(get("/files/local/talk_assets").status, 404)
        XCTAssertEqual(get("/files/local/my%20talk.html").status, 404)
        try write("x", "my talk.html")
        XCTAssertEqual(get("/files/local/my%20talk.html").status, 200)
    }

    func testTheEditorIsServedFromTheApp() {
        XCTAssertEqual(get("/edit").status, 200)
        XCTAssertEqual(get("/static/js/main.js").headers["Content-Type"], "application/javascript; charset=utf-8")
        XCTAssertEqual(get("/static/../Info.plist").status, 403)
        XCTAssertEqual(get("/static/nope.js").status, 404)
        XCTAssertEqual(get("/api/nope").status, 404)
    }

    // MARK: pictures, PDFs

    private func upload(_ name: String, _ data: Data, page: Int = 1) throws -> [String: Any] {
        try json(server.respond(to: Server.Request(method: "POST", path: "/api/upload", encodedPath: "/api/upload",
                                                   query: ["file": "local/talk.html", "name": name, "page": String(page)], body: data)))
    }

    func testUploadsLandBesideTheDeck() throws {
        let a = try upload("my photo (1).PNG", Data([1, 2, 3]))
        XCTAssertEqual(a["url"] as? String, "talk_assets/my_photo_1_.PNG")
        XCTAssertEqual(a["kind"] as? String, "image")
        XCTAssertEqual(try Data(contentsOf: documents.appendingPathComponent("talk_assets/my_photo_1_.PNG")), Data([1, 2, 3]))
        // the same bytes again: the same file; other bytes under the same name: a numbered file
        XCTAssertEqual(try upload("my photo (1).PNG", Data([1, 2, 3]))["url"] as? String, "talk_assets/my_photo_1_.PNG")
        XCTAssertEqual(try upload("my photo (1).PNG", Data([9, 9, 9]))["url"] as? String, "talk_assets/my_photo_1_-2.PNG")
        XCTAssertEqual(try upload("clip.mov", Data([0]))["kind"] as? String, "video")
        XCTAssertEqual(try upload("../../evil", Data([0]))["url"] as? String, "talk_assets/evil")
        let svg = try upload("fig.svg", Data("<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"300pt\" height=\"150pt\" viewBox=\"0 0 600 300\"></svg>".utf8))
        XCTAssertEqual(svg["width"] as? Double, 600); XCTAssertEqual(svg["height"] as? Double, 300)
        XCTAssertEqual(Server.svgSize(Data("<svg width=\"30\" height=\"15.5\">".utf8)), CGSize(width: 30, height: 15.5))
    }

    func testAPDFPageBecomesAPicture() throws {
        let pdf = try Data(contentsOf: Bundle.main.resourceURL!.appendingPathComponent("examples/demo_assets/testfig.pdf"))
        let page = try upload("fig.pdf", pdf)
        XCTAssertEqual(page["kind"] as? String, "pdf")
        XCTAssertEqual(page["pdf"] as? String, "talk_assets/fig.pdf")
        XCTAssertEqual(page["url"] as? String, "talk_assets/fig.p1.png")
        XCTAssertEqual(page["page"] as? Int, 1)
        XCTAssertGreaterThanOrEqual(try XCTUnwrap(page["pages"] as? Int), 1)
        let w = try XCTUnwrap(page["width"] as? Double), h = try XCTUnwrap(page["height"] as? Double)
        XCTAssertGreaterThan(w, 50); XCTAssertGreaterThan(h, 50)
        let png = try XCTUnwrap(UIImage(contentsOfFile: documents.appendingPathComponent("talk_assets/fig.p1.png").path))
        XCTAssertEqual(Double(png.size.width / png.size.height), w / h, accuracy: 0.01)
        XCTAssertGreaterThan(png.size.width, CGFloat(w)) // drawn larger than its size in points
        // another page of the same PDF, as the inspector asks for it; beyond the last page gives the last
        let again = try json(try post("/api/pdfpage", ["file": "local/talk.html", "pdf": "talk_assets/fig.pdf", "page": 99]))
        XCTAssertEqual(again["page"] as? Int, again["pages"] as? Int)
        XCTAssertEqual(try post("/api/pdfpage", ["file": "local/talk.html", "pdf": "talk_assets/none.pdf", "page": 1]).status, 404)
    }

    func testStandaloneCopyHoldsItsPictures() throws {
        try write("PNGDATA", "talk_assets/a.png"); try write("MOVIE", "talk_assets/m.mov")
        let html = "<img src=\"talk_assets/a.png\"><video src='talk_assets/m.mov'></video><a href=\"https://example.org\">x</a>" +
            "<div style=\"background:url(talk_assets/a.png)\"></div><img src=\"missing.png\">"
        let out = try json(try post("/api/export", ["file": "local/talk.html", "html": html, "inline_video": false]))
        XCTAssertEqual(out["file"] as? String, "local/talk_standalone.html")
        XCTAssertEqual(out["skipped"] as? [String], ["talk_assets/m.mov"])
        let written = try String(contentsOf: documents.appendingPathComponent("talk_standalone.html"))
        let png = "data:image/png;base64," + Data("PNGDATA".utf8).base64EncodedString()
        XCTAssertTrue(written.contains("<img src=\"\(png)\">"))
        XCTAssertTrue(written.contains("url(\(png))"))
        XCTAssertTrue(written.contains("src='talk_assets/m.mov'"))
        XCTAssertTrue(written.contains("href=\"https://example.org\""))
        XCTAssertTrue(written.contains("src=\"missing.png\""))
        let withMovie = server.standalone(html, beside: documents, inlineVideo: true)
        XCTAssertTrue(withMovie.html.contains("src='data:video/mp4;base64,"))

        try write(html, "talk.html")
        let shared = try server.standaloneCopy(of: "local/talk.html")
        XCTAssertEqual(shared.lastPathComponent, "talk.html")
        XCTAssertTrue(try String(contentsOf: shared).contains(png))
    }

    // MARK: finding decks, notes

    func testDecksAreFoundAFewLevelsDown() throws {
        try write("a", "top.html"); try write("a", "2026/roman/keyhtml/talk.html"); try write("a", "2026/roman/keyhtml/talk_assets/inner.html")
        try write("a", "a/b/c/d/e/too_deep.html"); try write("a", "node_modules/x.html"); try write("a", "readme.md")
        let found = DeckScanner.decks(in: documents, location: try XCTUnwrap(store.location("local")))
        XCTAssertEqual(Set(found.decks.map { $0.file }), ["local/top.html", "local/2026/roman/keyhtml/talk.html"])
        XCTAssertTrue(found.partial)
        let talk = try XCTUnwrap(found.decks.first { $0.name == "talk.html" })
        XCTAssertEqual(talk.folder, "2026/roman/keyhtml"); XCTAssertEqual(talk.title, "talk")
    }

    func testNotesBecomeText() {
        XCTAssertEqual(String(NotesText.attributed("Say <b>hello</b> &amp; wave.<br>Then&nbsp;stop.").characters), "Say hello & wave.\nThen\u{00A0}stop.")
        XCTAssertEqual(String(NotesText.attributed("<div>one</div><div>two &#8212; &#x41;</div>").characters), "one\ntwo — A")
        XCTAssertEqual(String(NotesText.attributed("").characters), "")
        let styled = NotesText.attributed("a <i>b</i>")
        XCTAssertEqual(styled.runs.count, 2)
    }

    func testEditorScriptNamesTheFolders() {
        let script = Scripts.editor(labels: ["L1": "Dropbox ▸ talks", "F2": ""], version: "1.2")
        XCTAssertTrue(script.contains("\"L1\":\"Dropbox ▸ talks\""))
        XCTAssertTrue(script.contains("version: \"1.2\""))
        XCTAssertEqual(Scripts.quote("a\"b\\c"), "\"a\\\"b\\\\c\"")
    }
}
