import Foundation

/// A place the app may read and write: a folder the user chose in the Files panel (Dropbox, iCloud
/// Drive, On My iPhone…), a single deck opened without its folder, or the app's own Documents folder.
///
/// iOS only lets the app into what the user picked, and only through the URL it handed over then. A
/// bookmark of that URL is what brings the access back at the next launch.
struct Location: Codable, Identifiable, Hashable {
    /// Short and stable: the first component of every deck path the editor sees ("L3f9a/talks/a.html").
    var id: String
    var name: String
    /// nil for the app's own Documents folder.
    var bookmark: Data?
    /// A single .html file rather than a folder: the pictures beside it cannot be read.
    var isFile: Bool
    var added: Date

    static let localID = "local"
}

final class LocationStore {
    private(set) var locations: [Location] = []
    private let file: URL
    private let documents: URL
    /// Bookmarks resolved in this run, with their access started; kept for as long as the app runs.
    private var resolved: [String: URL] = [:]
    private let lock = NSLock()

    init(stateDirectory: URL, documents: URL) {
        self.file = stateDirectory.appendingPathComponent("locations.json")
        self.documents = documents
        if let data = try? Data(contentsOf: file), let saved = try? JSONDecoder().decode([Location].self, from: data) {
            locations = saved
        }
        if !locations.contains(where: { $0.id == Location.localID }) {
            locations.insert(Location(id: Location.localID, name: "On My iPhone", bookmark: nil, isFile: false, added: Date()), at: 0)
        }
    }

    private func save() {
        try? FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        if let data = try? JSONEncoder().encode(locations) { try? data.write(to: file, options: .atomic) }
    }

    func location(_ id: String) -> Location? {
        lock.lock(); defer { lock.unlock() }
        return locations.first { $0.id == id }
    }

    /// The folder (or the file) behind a location, with access to it started. nil if the bookmark no
    /// longer resolves: the folder was deleted, or its provider (the Dropbox app) is gone.
    func url(for location: Location) -> URL? {
        if location.id == Location.localID { return documents }
        lock.lock(); defer { lock.unlock() }
        if let url = resolved[location.id] { return url }
        guard let bookmark = location.bookmark else { return nil }
        var stale = false
        guard let url = try? URL(resolvingBookmarkData: bookmark, options: [], relativeTo: nil, bookmarkDataIsStale: &stale) else { return nil }
        _ = url.startAccessingSecurityScopedResource()
        resolved[location.id] = url
        if stale, let fresh = try? url.bookmarkData(), let i = locations.firstIndex(where: { $0.id == location.id }) {
            locations[i].bookmark = fresh
            save()
        }
        return url
    }

    /// Remembers a folder or file the user just picked. Picking the same one again returns the entry
    /// that is already there.
    @discardableResult
    func add(_ url: URL, isFile: Bool) throws -> Location {
        let scoped = url.startAccessingSecurityScopedResource()
        let bookmark: Data
        do { bookmark = try url.bookmarkData() } catch {
            if scoped { url.stopAccessingSecurityScopedResource() }
            throw error
        }
        lock.lock(); defer { lock.unlock() }
        let path = url.standardizedFileURL.path
        if let same = locations.first(where: { $0.isFile == isFile && resolved[$0.id]?.standardizedFileURL.path == path }) {
            if scoped { url.stopAccessingSecurityScopedResource() } // the earlier access is still in use
            return same
        }
        var id: String
        repeat { id = (isFile ? "F" : "L") + String(format: "%05x", Int.random(in: 0..<0xFFFFF)) } while locations.contains { $0.id == id }
        let name = isFile ? url.lastPathComponent : Self.displayName(of: url)
        let location = Location(id: id, name: name, bookmark: bookmark, isFile: isFile, added: Date())
        locations.append(location)
        resolved[id] = url // access stays started
        save()
        return location
    }

    func remove(_ id: String) {
        guard id != Location.localID else { return }
        lock.lock(); defer { lock.unlock() }
        if let url = resolved.removeValue(forKey: id) { url.stopAccessingSecurityScopedResource() }
        locations.removeAll { $0.id == id }
        save()
    }

    /// "talks", or for the root of a provider its own name ("Dropbox").
    static func displayName(of url: URL) -> String {
        if let name = try? url.resourceValues(forKeys: [.localizedNameKey]).localizedName, !name.isEmpty { return name }
        return url.lastPathComponent
    }
}
