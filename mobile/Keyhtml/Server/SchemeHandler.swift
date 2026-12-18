import Foundation
import WebKit

/// Gives the web views their "server": every request to khapp://local/… comes here and is answered by
/// Server, off the main thread.
final class SchemeHandler: NSObject, WKURLSchemeHandler {
    static let scheme = "khapp"
    static let origin = "khapp://local"

    static func url(_ path: String) -> URL { URL(string: origin + path)! }

    /// The URL of a deck in the player: /files/<location>/<path>, each part percent-encoded.
    static func deckURL(_ file: String, slide: Int? = nil) -> URL {
        let encoded = file.split(separator: "/").map { Self.encode(String($0)) }.joined(separator: "/")
        return url("/files/" + encoded + (slide.map { "#\($0)" } ?? ""))
    }

    static func editorURL(_ file: String) -> URL {
        url("/edit?file=" + encode(file))
    }

    static func encode(_ s: String) -> String {
        var allowed = CharacterSet.alphanumerics
        allowed.insert(charactersIn: "-._~")
        return s.addingPercentEncoding(withAllowedCharacters: allowed) ?? s
    }

    private let server: Server
    private let queue = DispatchQueue(label: "keyhtml.server", qos: .userInitiated, attributes: .concurrent)
    /// The tasks WebKit has not stopped. Only touched on the main thread: WebKit starts and stops tasks
    /// there, and answering a stopped task raises an exception, so every answer checks here first.
    private var running = Set<ObjectIdentifier>()

    init(server: Server) { self.server = server }

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        let id = ObjectIdentifier(task)
        running.insert(id)
        let request = Self.request(from: task.request)
        let url = task.request.url ?? Self.url("/")
        queue.async { [weak self] in
            guard let self else { return }
            let response = self.server.respond(to: request)
            self.send(response, for: task, id: id, url: url)
        }
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {
        running.remove(ObjectIdentifier(task))
    }

    /// Runs on the main thread if the task is still wanted; says whether it was.
    private func deliver(_ id: ObjectIdentifier, _ work: () -> Void) -> Bool {
        var alive = false
        DispatchQueue.main.sync {
            alive = self.running.contains(id)
            if alive { work() }
        }
        return alive
    }

    private func send(_ response: Server.Response, for task: WKURLSchemeTask, id: ObjectIdentifier, url: URL) {
        let head = HTTPURLResponse(url: url, statusCode: response.status, httpVersion: "HTTP/1.1", headerFields: response.headers)!
        guard deliver(id, { task.didReceive(head) }) else { return }
        var failure: Error?
        switch response.body {
        case .data(let data):
            if !data.isEmpty { guard deliver(id, { task.didReceive(data) }) else { return } }
        case .file(let file, let offset, let length):
            do {
                let handle = try FileHandle(forReadingFrom: file)
                defer { try? handle.close() }
                try handle.seek(toOffset: offset)
                var left = length
                while left > 0 {
                    guard let chunk = try handle.read(upToCount: Int(min(left, 1 << 19))), !chunk.isEmpty else { break }
                    left -= UInt64(chunk.count)
                    guard deliver(id, { task.didReceive(chunk) }) else { return }
                }
            } catch {
                failure = error
            }
        }
        _ = deliver(id) {
            if let failure { task.didFailWithError(failure) } else { task.didFinish() }
            self.running.remove(id)
        }
    }

    static func request(from r: URLRequest) -> Server.Request {
        var out = Server.Request()
        out.method = (r.httpMethod ?? "GET").uppercased()
        if let url = r.url, let parts = URLComponents(url: url, resolvingAgainstBaseURL: false) {
            out.path = parts.path
            out.encodedPath = parts.percentEncodedPath
            for item in parts.queryItems ?? [] { out.query[item.name] = item.value ?? "" }
        }
        out.headers = r.allHTTPHeaderFields ?? [:]
        if let body = r.httpBody {
            out.body = body
        } else if let stream = r.httpBodyStream {
            out.body = Self.drain(stream)
        }
        return out
    }

    private static func drain(_ stream: InputStream) -> Data {
        var data = Data()
        stream.open()
        defer { stream.close() }
        var buffer = [UInt8](repeating: 0, count: 1 << 16)
        while stream.hasBytesAvailable {
            let n = stream.read(&buffer, maxLength: buffer.count)
            if n <= 0 { break }
            data.append(buffer, count: n)
        }
        return data
    }
}
