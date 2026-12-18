import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

/// What keyhtml/server.py is to the browser and desktop versions: the editor's requests (/edit,
/// /static/…, /files/…, /api/…) are answered here, from the app bundle and from the folders the user
/// gave the app. Nothing listens on a port: WebKit hands the requests of the app's own URL scheme to
/// SchemeHandler, which calls `respond`.
///
/// A deck path is "<location id>/<path inside that folder>", as LocationStore names its folders.
/// Files are read and written through NSFileCoordinator, so that a provider such as Dropbox downloads
/// what is not on the phone yet and uploads what changed.
final class Server {
    struct Request {
        var method = "GET"
        var path = "/"
        /// Still percent-encoded, as in the URL: decoded once, component by component.
        var encodedPath = "/"
        var query: [String: String] = [:]
        var headers: [String: String] = [:]
        var body = Data()

        func header(_ name: String) -> String? {
            headers.first { $0.key.caseInsensitiveCompare(name) == .orderedSame }?.value
        }
    }

    struct Response {
        enum Body {
            case data(Data)
            /// Part of a file, read while it is sent, so that a movie is never held in memory whole.
            case file(URL, offset: UInt64, length: UInt64)
        }
        var status = 200
        var headers: [String: String] = [:]
        var body: Body = .data(Data())
    }

    struct Failure: Error, LocalizedError {
        var message: String
        var status = 400
        init(_ message: String, _ status: Int = 400) { self.message = message; self.status = status }
        var errorDescription: String? { message }
    }

    struct Resolved {
        var location: Location
        var url: URL
        /// Path inside the location.
        var rel: String
    }

    static let imageExt: Set<String> = ["png", "jpg", "jpeg", "gif", "svg", "webp", "bmp", "avif", "tif", "tiff", "heic"]
    static let videoExt: Set<String> = ["mp4", "m4v", "webm", "mov", "ogv", "mkv"]
    static let audioExt: Set<String> = ["mp3", "wav", "m4a", "ogg", "aac", "flac"]

    let locations: LocationStore
    let staticDirectory: URL
    let backups: URL
    let version: String

    init(locations: LocationStore, staticDirectory: URL, backups: URL, version: String) {
        self.locations = locations
        self.staticDirectory = staticDirectory
        self.backups = backups
        self.version = version
    }

    // MARK: - Routing

    func respond(to request: Request) -> Response {
        do {
            return try route(request)
        } catch let failure as Failure {
            return Self.json(["error": failure.message], status: failure.status)
        } catch {
            return Self.json(["error": error.localizedDescription], status: 500)
        }
    }

    private func route(_ r: Request) throws -> Response {
        let path = r.path
        if r.method == "GET" || r.method == "HEAD" {
            if path == "/edit" || path == "/edit/" { return try sendFile(staticDirectory.appendingPathComponent("editor.html"), request: r) }
            if path.hasPrefix("/static/") {
                let url = try Self.descend(staticDirectory, Self.components(of: String(r.encodedPath.dropFirst("/static/".count))))
                return try sendFile(url, request: r)
            }
            if path.hasPrefix("/files/") {
                let target = try resolve(components: Self.components(of: String(r.encodedPath.dropFirst("/files/".count))))
                return try sendFile(target.url, request: r, coordinated: true)
            }
            switch path {
            case "/api/info": return Self.json(info())
            case "/api/list": return Self.json(try list(r.query["dir"] ?? ""))
            case "/api/load": return Self.json(try load(try Self.need(r.query["file"], "file")))
            case "/api/stat": return Self.json(try stat(try Self.need(r.query["file"], "file")))
            case "/favicon.ico": return Response(status: 204)
            default: throw Failure("not found", 404)
            }
        }
        guard r.method == "POST" else { throw Failure("method not allowed", 405) }
        switch path {
        case "/api/save":
            let d = try Self.object(r.body)
            return Self.json(try save(try Self.need(d["file"] as? String, "file"), html: d["html"] as? String ?? "",
                                      mtime: (d["mtime"] as? NSNumber)?.doubleValue, force: (d["force"] as? Bool) ?? false))
        case "/api/upload":
            return Self.json(try upload(deck: try Self.need(r.query["file"], "deck file"), name: r.query["name"] ?? "upload",
                                        data: r.body, page: Int(r.query["page"] ?? "1") ?? 1))
        case "/api/pdfpage":
            let d = try Self.object(r.body)
            return Self.json(try pdfPage(deck: try Self.need(d["file"] as? String, "file"), pdf: try Self.need(d["pdf"] as? String, "pdf"),
                                         page: (d["page"] as? NSNumber)?.intValue ?? 1))
        case "/api/export":
            let d = try Self.object(r.body)
            return Self.json(try exportStandalone(deck: try Self.need(d["file"] as? String, "file"), html: d["html"] as? String ?? "",
                                                  inlineVideo: (d["inline_video"] as? Bool) ?? true))
        case "/api/import", "/api/reveal", "/api/pptximport":
            throw Failure("not available on this device")
        default:
            throw Failure("not found", 404)
        }
    }

    // MARK: - Paths

    /// The components of a URL path, each decoded once. "." and ".." are refused, not resolved.
    static func components(of encodedPath: String) throws -> [String] {
        var out: [String] = []
        for part in encodedPath.split(separator: "/", omittingEmptySubsequences: true) {
            guard let c = String(part).removingPercentEncoding, c != ".", c != "..", !c.contains("/"), !c.contains("\0") else {
                throw Failure("path escapes the root directory", 403)
            }
            out.append(c)
        }
        return out
    }

    static func descend(_ base: URL, _ components: [String]) throws -> URL {
        var url = base
        for c in components { url.appendPathComponent(c) }
        return url
    }

    /// A deck path as the editor gives it in a query or a JSON body (already decoded).
    func resolve(_ path: String) throws -> Resolved {
        var parts: [String] = []
        for part in path.replacingOccurrences(of: "\\", with: "/").split(separator: "/", omittingEmptySubsequences: true) {
            let c = String(part)
            guard c != ".", c != "..", !c.contains("\0") else { throw Failure("path escapes the root directory", 403) }
            parts.append(c)
        }
        return try resolve(components: parts)
    }

    func resolve(components: [String]) throws -> Resolved {
        guard let first = components.first, let location = locations.location(first) else { throw Failure("no such folder", 404) }
        guard let base = locations.url(for: location) else {
            throw Failure("“\(location.name)” is not available any more. Add it again from the list of decks.", 404)
        }
        let rest = Array(components.dropFirst())
        if location.isFile {
            // Only the deck itself was handed over: whatever lies beside it is out of reach.
            guard rest.count == 1, rest[0] == base.lastPathComponent else { throw Failure("not found", 404) }
            return Resolved(location: location, url: base, rel: rest[0])
        }
        return Resolved(location: location, url: try Self.descend(base, rest), rel: rest.joined(separator: "/"))
    }

    // MARK: - API

    func info() -> [String: Any] {
        // pdf_backend: the editor only asks whether there is one. Here a PDF page becomes a picture.
        ["version": version, "root": "", "pdf_backend": "CoreGraphics", "platform": "ios"]
    }

    func list(_ dir: String) throws -> [String: Any] {
        let target = try resolve(dir)
        guard !target.location.isFile, Self.isDirectory(target.url) else { throw Failure("not a directory", 404) }
        var decks: [[String: Any]] = [], dirs: [String] = []
        let keys: Set<URLResourceKey> = [.isDirectoryKey, .contentModificationDateKey, .fileSizeKey]
        let items = Coordinated.contents(of: target.url, keys: Array(keys))
        for item in items.sorted(by: { $0.lastPathComponent.localizedCaseInsensitiveCompare($1.lastPathComponent) == .orderedAscending }) {
            let name = item.lastPathComponent
            let values = try? item.resourceValues(forKeys: keys)
            if values?.isDirectory == true {
                if !name.hasSuffix("_assets") && name != "node_modules" && name != "__pycache__" { dirs.append(name) }
            } else if Self.isDeckName(name) {
                decks.append(["name": name, "size": values?.fileSize ?? 0, "mtime": values?.contentModificationDate?.timeIntervalSince1970 ?? 0])
            }
        }
        return ["dir": ([target.location.id] + (target.rel.isEmpty ? [] : [target.rel])).joined(separator: "/"), "dirs": dirs, "decks": decks, "root": ""]
    }

    func load(_ file: String) throws -> [String: Any] {
        let target = try resolve(file)
        // Read first, ask whether it exists afterwards: a file that is still in the cloud may only appear
        // on this device once its provider has been asked for it.
        do {
            let data = try Coordinated.read(target.url) { try Data(contentsOf: $0) }
            return ["html": String(decoding: data, as: UTF8.self), "mtime": Self.modified(target.url), "exists": true, "file": file]
        } catch {
            if !FileManager.default.fileExists(atPath: target.url.path) { return ["html": "", "mtime": 0, "exists": false, "file": file] }
            throw error
        }
    }

    func stat(_ file: String) throws -> [String: Any] {
        let target = try resolve(file)
        guard let attributes = try? FileManager.default.attributesOfItem(atPath: target.url.path) else {
            return ["mtime": 0, "size": 0, "exists": false, "file": file]
        }
        return ["mtime": (attributes[.modificationDate] as? Date)?.timeIntervalSince1970 ?? 0,
                "size": (attributes[.size] as? NSNumber)?.intValue ?? 0, "exists": true, "file": file]
    }

    func save(_ file: String, html: String, mtime: Double?, force: Bool) throws -> [String: Any] {
        guard Self.isDeckName(file) else { throw Failure("deck file name must end in .html") }
        let target = try resolve(file)
        let fm = FileManager.default
        let exists = fm.fileExists(atPath: target.url.path)
        if exists, let expected = mtime, !force, expected != 0, abs(Self.modified(target.url) - expected) > 1e-3 {
            throw Failure("file changed on disk since it was loaded", 409)
        }
        if !target.location.isFile {
            try? fm.createDirectory(at: target.url.deletingLastPathComponent(), withIntermediateDirectories: true)
        }
        if exists { backUp(target) }
        let data = Data(html.utf8)
        try write(data, to: target)
        return ["mtime": Self.modified(target.url), "file": file, "size": data.count]
    }

    /// In the app's own folder a file is replaced in one step. In a provider's folder it is written in
    /// place: the provider would see the temporary file of a safe save as a new document to upload.
    private func write(_ data: Data, to target: Resolved) throws {
        let local = target.location.id == Location.localID
        try Coordinated.write(target.url) { url in
            if local { try data.write(to: url, options: .atomic) } else { try data.write(to: url) }
        }
    }

    /// The server on a computer keeps the previous version as <deck>.bak beside the deck. Here the last
    /// few versions are kept inside the app instead, so that nothing extra lands in Dropbox.
    private func backUp(_ target: Resolved) {
        let fm = FileManager.default
        let name = target.rel.replacingOccurrences(of: "/", with: "__")
        let dir = backups.appendingPathComponent(target.location.id).appendingPathComponent(name)
        guard let old = try? Coordinated.read(target.url, { try Data(contentsOf: $0) }) else { return }
        try? fm.createDirectory(at: dir, withIntermediateDirectories: true)
        let stamp = String(format: "%.0f", Date().timeIntervalSince1970 * 1000)
        try? old.write(to: dir.appendingPathComponent(stamp + ".html"))
        let kept = ((try? fm.contentsOfDirectory(atPath: dir.path)) ?? []).sorted()
        for extra in kept.dropLast(Self.backupsKept) { try? fm.removeItem(at: dir.appendingPathComponent(extra)) }
    }
    static let backupsKept = 8

    // MARK: - Pictures, movies, PDFs

    func assetsDirectory(of deck: Resolved) throws -> URL {
        guard !deck.location.isFile else {
            throw Failure("This deck was opened without its folder, so nothing can be added to it. Add the folder that holds it from the list of decks.")
        }
        let stem = deck.url.deletingPathExtension().lastPathComponent
        let dir = deck.url.deletingLastPathComponent().appendingPathComponent(stem + "_assets")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    static func sanitize(_ name: String) -> String {
        let base = (name as NSString).lastPathComponent
        var out = "", gap = false
        for ch in base.unicodeScalars {
            let ok = (ch.value < 128) && (CharacterSet.alphanumerics.contains(ch) || ch == "." || ch == "_" || ch == "-")
            if ok { out.unicodeScalars.append(ch); gap = false } else if !gap { out.append("_"); gap = true }
        }
        out = out.trimmingCharacters(in: CharacterSet(charactersIn: "._"))
        return out.isEmpty ? "file" : out
    }

    /// Writes the bytes into the assets folder: a file with the same content is used again, a different
    /// one of the same name gets a number.
    private func place(_ data: Data, named name: String, in assets: URL) throws -> URL {
        let ext = (name as NSString).pathExtension, base = (name as NSString).deletingPathExtension
        var candidate = assets.appendingPathComponent(name), i = 1
        let fm = FileManager.default
        while fm.fileExists(atPath: candidate.path) {
            let size = ((try? fm.attributesOfItem(atPath: candidate.path))?[.size] as? NSNumber)?.intValue
            if size == data.count, let same = try? Coordinated.read(candidate, { try Data(contentsOf: $0) }), same == data { return candidate }
            i += 1
            candidate = assets.appendingPathComponent(ext.isEmpty ? "\(base)-\(i)" : "\(base)-\(i).\(ext)")
        }
        try Coordinated.write(candidate) { try data.write(to: $0) }
        return candidate
    }

    func upload(deck: String, name: String, data: Data, page: Int) throws -> [String: Any] {
        guard !data.isEmpty else { throw Failure("\(name) arrived empty") }
        let target = try resolve(deck)
        let assets = try assetsDirectory(of: target)
        let file = try place(data, named: Self.sanitize(name), in: assets)
        return try describe(file, page: page)
    }

    func pdfPage(deck: String, pdf: String, page: Int) throws -> [String: Any] {
        let target = try resolve(deck)
        guard !target.location.isFile else { throw Failure("pdf not found: \(pdf)", 404) }
        let file = try Self.descend(target.url.deletingLastPathComponent(), Self.components(of: pdf))
        guard FileManager.default.fileExists(atPath: file.path) else { throw Failure("pdf not found: \(pdf)", 404) }
        return try describe(file, page: page)
    }

    private func describe(_ file: URL, page: Int) throws -> [String: Any] {
        let name = file.lastPathComponent, ext = file.pathExtension.lowercased()
        let dir = file.deletingLastPathComponent().lastPathComponent
        let size = ((try? FileManager.default.attributesOfItem(atPath: file.path))?[.size] as? NSNumber)?.intValue ?? 0
        var out: [String: Any] = ["name": name, "url": dir + "/" + name, "size": size]
        if ext == "pdf" {
            let rendered = try Coordinated.read(file) { try PDFPages.render($0, page: page) }
            out["kind"] = "pdf"; out["pdf"] = out["url"]; out["pages"] = rendered.pages; out["page"] = rendered.page
            out["url"] = dir + "/" + rendered.file.lastPathComponent
            out["width"] = rendered.width; out["height"] = rendered.height
        } else if Self.imageExt.contains(ext) {
            out["kind"] = "image"
            if ext == "svg", let size = try? Coordinated.read(file, { Self.svgSize(try Data(contentsOf: $0)) }) {
                out["width"] = size.width; out["height"] = size.height
            }
        } else if Self.videoExt.contains(ext) {
            out["kind"] = "video"
        } else if Self.audioExt.contains(ext) {
            out["kind"] = "audio"
        } else {
            out["kind"] = "file"
        }
        return out
    }

    /// The size an SVG says it has, from its viewBox or its width and height.
    static func svgSize(_ data: Data) -> CGSize? {
        let head = String(decoding: data.prefix(4096), as: UTF8.self)
        guard let tag = head.range(of: "<svg[^>]*>", options: .regularExpression).map({ String(head[$0]) }) else { return nil }
        func attribute(_ name: String) -> String? {
            guard let r = tag.range(of: "\\s\(name)=\"([^\"]+)\"", options: .regularExpression) else { return nil }
            let s = String(tag[r])
            return String(s[s.index(after: s.firstIndex(of: "\"")!)..<s.lastIndex(of: "\"")!])
        }
        if let box = attribute("viewBox") {
            let p = box.replacingOccurrences(of: ",", with: " ").split(separator: " ").compactMap { Double($0) }
            if p.count == 4 { return CGSize(width: p[2], height: p[3]) }
        }
        func number(_ s: String?) -> Double? {
            guard let s else { return nil }
            return Double(String(s.prefix { $0.isNumber || $0 == "." }))
        }
        if let w = number(attribute("width")), let h = number(attribute("height")) { return CGSize(width: w, height: h) }
        return nil
    }

    // MARK: - Standalone copy

    /// A single self-contained copy beside the deck: every picture and movie it refers to becomes a
    /// data: URI. Same rules as export_standalone in server.py.
    func exportStandalone(deck: String, html: String, inlineVideo: Bool) throws -> [String: Any] {
        let target = try resolve(deck)
        guard !target.location.isFile else { throw Failure("This deck was opened without its folder: add the folder that holds it first.") }
        let dir = target.url.deletingLastPathComponent()
        let made = standalone(html, beside: dir, inlineVideo: inlineVideo)
        let name = target.url.deletingPathExtension().lastPathComponent + "_standalone.html"
        let file = dir.appendingPathComponent(name)
        let data = Data(made.html.utf8)
        try Coordinated.write(file) { try data.write(to: $0) }
        let rel = (target.rel as NSString).deletingLastPathComponent
        return ["file": ([target.location.id] + (rel.isEmpty ? [] : [rel]) + [name]).joined(separator: "/"), "path": file.path,
                "size": data.count, "skipped": made.skipped]
    }

    /// The deck as it is on disk, made self-contained, in a temporary folder: what the share sheet sends.
    func standaloneCopy(of deck: String) throws -> URL {
        let target = try resolve(deck)
        var html = String(decoding: try Coordinated.read(target.url) { try Data(contentsOf: $0) }, as: UTF8.self)
        if !target.location.isFile { html = standalone(html, beside: target.url.deletingLastPathComponent(), inlineVideo: true).html }
        let fm = FileManager.default
        let dir = fm.temporaryDirectory.appendingPathComponent("share", isDirectory: true)
        try? fm.removeItem(at: dir)
        try fm.createDirectory(at: dir, withIntermediateDirectories: true)
        let out = dir.appendingPathComponent(target.url.lastPathComponent)
        try Data(html.utf8).write(to: out)
        return out
    }

    func standalone(_ html: String, beside dir: URL, inlineVideo: Bool) -> (html: String, skipped: [String]) {
        var skipped: [String] = []
        let mimeFix = ["mov": "video/mp4", "m4v": "video/mp4", "mkv": "video/webm", "m4a": "audio/mp4"]
        func dataURI(_ ref: String) -> String? {
            if ref.range(of: "^(data:|https?:|//|blob:|#)", options: .regularExpression) != nil { return nil }
            let clean = ref.components(separatedBy: "?")[0].components(separatedBy: "#")[0]
            guard let parts = try? Self.components(of: clean), !parts.isEmpty, let file = try? Self.descend(dir, parts),
                  FileManager.default.fileExists(atPath: file.path), !Self.isDirectory(file) else { return nil }
            let ext = file.pathExtension.lowercased()
            if (Self.videoExt.contains(ext) || Self.audioExt.contains(ext)) && !inlineVideo { skipped.append(ref); return nil }
            guard let bytes = try? Coordinated.read(file, { try Data(contentsOf: $0) }) else { return nil }
            let mime = mimeFix[ext] ?? Self.mimeType(for: file).components(separatedBy: ";")[0]
            return "data:\(mime);base64,\(bytes.base64EncodedString())"
        }
        var out = Self.replace(in: html, pattern: "((?:src|poster|href)=)([\"'])([^\"']+)\\2") { groups in
            guard let uri = dataURI(groups[3]) else { return nil }
            return groups[1] + groups[2] + uri + groups[2]
        }
        out = Self.replace(in: out, pattern: "url\\((['\"]?)([^)'\"]+)\\1\\)") { groups in
            guard let uri = dataURI(groups[2]) else { return nil }
            return "url(" + groups[1] + uri + groups[1] + ")"
        }
        return (out, skipped)
    }

    /// Replaces each match of the pattern by what `with` returns for its groups (nil keeps the match).
    static func replace(in text: String, pattern: String, with: ([String]) -> String?) -> String {
        guard let regex = try? NSRegularExpression(pattern: pattern) else { return text }
        let ns = text as NSString
        var out = "", last = 0
        for match in regex.matches(in: text, range: NSRange(location: 0, length: ns.length)) {
            let groups = (0..<match.numberOfRanges).map { i -> String in
                let r = match.range(at: i)
                return r.location == NSNotFound ? "" : ns.substring(with: r)
            }
            out += ns.substring(with: NSRange(location: last, length: match.range.location - last))
            out += with(groups) ?? groups[0]
            last = match.range.location + match.range.length
        }
        return out + ns.substring(from: last)
    }

    // MARK: - Files

    private func sendFile(_ url: URL, request: Request, coordinated: Bool = false) throws -> Response {
        let fm = FileManager.default
        // A file that is still in the cloud is fetched here; it may only exist, and its size is only right, afterwards.
        if coordinated { _ = try? Coordinated.read(url) { _ in } }
        guard fm.fileExists(atPath: url.path), !Self.isDirectory(url) else { throw Failure("not found", 404) }
        let attributes = try fm.attributesOfItem(atPath: url.path)
        let size = (attributes[.size] as? NSNumber)?.uint64Value ?? 0
        var start: UInt64 = 0, end: UInt64 = size == 0 ? 0 : size - 1
        var status = 200
        var headers = ["Content-Type": Self.mimeType(for: url), "Accept-Ranges": "bytes", "Cache-Control": "no-cache"]
        if let range = request.header("Range"), let parsed = Self.parseRange(range, size: size) {
            guard let (s, e) = parsed else {
                return Response(status: 416, headers: ["Content-Range": "bytes */\(size)", "Content-Length": "0"])
            }
            start = s; end = e; status = 206
            headers["Content-Range"] = "bytes \(start)-\(end)/\(size)"
        }
        let length = size == 0 ? 0 : end - start + 1
        headers["Content-Length"] = String(length)
        if let date = attributes[.modificationDate] as? Date { headers["Last-Modified"] = Self.httpDate.string(from: date) }
        if request.method == "HEAD" { return Response(status: status, headers: headers) }
        return Response(status: status, headers: headers, body: .file(url, offset: start, length: length))
    }

    /// nil: no usable Range header, send the whole file. .some(nil): a range outside the file (416).
    static func parseRange(_ header: String, size: UInt64) -> (UInt64, UInt64)?? {
        guard header.hasPrefix("bytes="), let dash = header.firstIndex(of: "-") else { return nil }
        let first = header[header.index(header.startIndex, offsetBy: 6)..<dash].trimmingCharacters(in: .whitespaces)
        let last = header[header.index(after: dash)...].split(separator: ",")[safe: 0].map { $0.trimmingCharacters(in: .whitespaces) } ?? ""
        var start: UInt64 = 0, end: UInt64 = size == 0 ? 0 : size - 1
        if !first.isEmpty {
            guard let s = UInt64(first) else { return nil }
            start = s
            if !last.isEmpty { guard let e = UInt64(last) else { return nil }; end = min(e, end) }
        } else if !last.isEmpty {
            guard let n = UInt64(last) else { return nil }
            start = n >= size ? 0 : size - n
        } else {
            return nil
        }
        if size == 0 || start > end || start >= size { return .some(nil) }
        return (start, end)
    }

    static let httpDate: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX"); f.timeZone = TimeZone(identifier: "GMT")
        f.dateFormat = "EEE, dd MMM yyyy HH:mm:ss 'GMT'"
        return f
    }()

    static func mimeType(for url: URL) -> String {
        let ext = url.pathExtension.lowercased()
        let known: [String: String] = [
            "html": "text/html", "htm": "text/html", "js": "application/javascript", "mjs": "application/javascript", "css": "text/css",
            "json": "application/json", "svg": "image/svg+xml", "txt": "text/plain", "map": "application/json",
            "png": "image/png", "jpg": "image/jpeg", "jpeg": "image/jpeg", "gif": "image/gif", "webp": "image/webp", "avif": "image/avif",
            "bmp": "image/bmp", "tif": "image/tiff", "tiff": "image/tiff", "heic": "image/heic", "ico": "image/x-icon",
            "mp4": "video/mp4", "m4v": "video/mp4", "mov": "video/quicktime", "webm": "video/webm", "ogv": "video/ogg", "mkv": "video/x-matroska",
            "mp3": "audio/mpeg", "wav": "audio/wav", "m4a": "audio/mp4", "ogg": "audio/ogg", "aac": "audio/aac", "flac": "audio/flac",
            "pdf": "application/pdf", "woff": "font/woff", "woff2": "font/woff2", "ttf": "font/ttf", "otf": "font/otf",
        ]
        let mime = known[ext] ?? UTType(filenameExtension: ext)?.preferredMIMEType ?? "application/octet-stream"
        let text = mime.hasPrefix("text/") || mime == "application/javascript" || mime == "application/json" || mime == "image/svg+xml"
        return text ? mime + "; charset=utf-8" : mime
    }

    // MARK: - Small things

    static func isDeckName(_ name: String) -> Bool {
        let lower = name.lowercased()
        return lower.hasSuffix(".html") || lower.hasSuffix(".htm")
    }

    static func isDirectory(_ url: URL) -> Bool {
        var dir: ObjCBool = false
        return FileManager.default.fileExists(atPath: url.path, isDirectory: &dir) && dir.boolValue
    }

    static func modified(_ url: URL) -> Double {
        ((try? FileManager.default.attributesOfItem(atPath: url.path))?[.modificationDate] as? Date)?.timeIntervalSince1970 ?? 0
    }

    static func json(_ object: [String: Any], status: Int = 200) -> Response {
        let data = (try? JSONSerialization.data(withJSONObject: object)) ?? Data("{}".utf8)
        return Response(status: status, headers: ["Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store",
                                                  "Content-Length": String(data.count)], body: .data(data))
    }

    private static func object(_ body: Data) throws -> [String: Any] {
        if body.isEmpty { return [:] }
        guard let d = try? JSONSerialization.jsonObject(with: body) as? [String: Any] else { throw Failure("invalid JSON body") }
        return d
    }

    private static func need<T>(_ value: T?, _ what: String) throws -> T {
        guard let value else { throw Failure("missing \(what)") }
        return value
    }
}

extension Array {
    subscript(safe index: Int) -> Element? { indices.contains(index) ? self[index] : nil }
}

/// Reading and writing through a file coordinator: a provider such as Dropbox or iCloud Drive then
/// downloads a file that is not on the device before it is read, and learns of what was written.
enum Coordinated {
    static func read<T>(_ url: URL, _ body: (URL) throws -> T) throws -> T {
        var coordinationError: NSError?
        var result: Result<T, Error>?
        NSFileCoordinator(filePresenter: nil).coordinate(readingItemAt: url, options: [.withoutChanges], error: &coordinationError) { actual in
            result = Result { try body(actual) }
        }
        if let coordinationError { throw coordinationError }
        guard let result else { throw Server.Failure("could not read \(url.lastPathComponent)", 500) }
        return try result.get()
    }

    /// What a folder holds. A folder of Dropbox or iCloud Drive is only filled in by its provider when it is
    /// read through a coordinator, so a plain listing could come back empty.
    static func contents(of directory: URL, keys: [URLResourceKey]) -> [URL] {
        let list: (URL) -> [URL] = {
            (try? FileManager.default.contentsOfDirectory(at: $0, includingPropertiesForKeys: keys, options: [.skipsHiddenFiles])) ?? []
        }
        return (try? read(directory, list)) ?? list(directory)
    }

    static func write<T>(_ url: URL, _ body: (URL) throws -> T) throws -> T {
        var coordinationError: NSError?
        var result: Result<T, Error>?
        NSFileCoordinator(filePresenter: nil).coordinate(writingItemAt: url, options: [], error: &coordinationError) { actual in
            result = Result { try body(actual) }
        }
        if let coordinationError { throw coordinationError }
        guard let result else { throw Server.Failure("could not write \(url.lastPathComponent)", 500) }
        return try result.get()
    }
}

/// A page of a PDF as a picture. A computer converts PDF figures to SVG with PyMuPDF, which a phone
/// does not have; here the page is drawn at a few times its size into a PNG beside the PDF (fig.p1.png).
/// The slide keeps the link to the PDF, so the page can be converted again on a computer.
enum PDFPages {
    struct Rendered {
        var file: URL
        var pages: Int
        var page: Int
        /// In PDF points, as the SVG of a computer would say.
        var width: Double
        var height: Double
    }

    static func render(_ pdf: URL, page requested: Int) throws -> Rendered {
        guard let document = CGPDFDocument(pdf as CFURL), document.numberOfPages > 0 else { throw Server.Failure("not a PDF file: \(pdf.lastPathComponent)") }
        let number = max(1, min(requested, document.numberOfPages))
        guard let page = document.page(at: number) else { throw Server.Failure("page \(number) cannot be read") }
        var box = page.getBoxRect(.cropBox)
        if box.isEmpty { box = page.getBoxRect(.mediaBox) }
        let turned = page.rotationAngle % 180 != 0
        let size = turned ? CGSize(width: box.height, height: box.width) : box.size
        let out = pdf.deletingPathExtension().appendingPathExtension("p\(number).png")
        let fm = FileManager.default
        let fresh = fm.fileExists(atPath: out.path) && Server.modified(out) >= Server.modified(pdf)
        if !fresh {
            let scale = min(4, max(1, 2400 / max(size.width, size.height)))
            let width = Int((size.width * scale).rounded()), height = Int((size.height * scale).rounded())
            guard width > 0, height > 0,
                  let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
                                          space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
            else { throw Server.Failure("page \(number) cannot be drawn") }
            context.interpolationQuality = .high
            context.scaleBy(x: scale, y: scale)
            context.concatenate(page.getDrawingTransform(.cropBox, rect: CGRect(origin: .zero, size: size), rotate: 0, preserveAspectRatio: true))
            context.drawPDFPage(page)
            guard let image = context.makeImage(),
                  let destination = CGImageDestinationCreateWithURL(out as CFURL, UTType.png.identifier as CFString, 1, nil)
            else { throw Server.Failure("page \(number) cannot be drawn") }
            CGImageDestinationAddImage(destination, image, nil)
            guard CGImageDestinationFinalize(destination) else { throw Server.Failure("could not write \(out.lastPathComponent)") }
        }
        return Rendered(file: out, pages: document.numberOfPages, page: number, width: Double(size.width), height: Double(size.height))
    }
}
