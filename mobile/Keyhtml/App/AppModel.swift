import Foundation
import Observation
import UIKit

/// What the app knows: the folders the user added, the decks found in them, and the deck that is open.
@Observable
final class AppModel {
    static let shared = AppModel()

    struct Deck: Identifiable, Hashable {
        /// "<location id>/<path inside it>": what Server and the editor call the deck.
        var file: String
        var name: String
        /// The folders between the location and the deck, "" when it lies directly in it.
        var folder: String
        var modified: Date?
        var id: String { file }
        var title: String { (name as NSString).deletingPathExtension }
    }

    struct Folder: Identifiable {
        var id: String
        var name: String
        /// A single deck opened without its folder.
        var isFile: Bool
        var available = true
        var decks: [Deck] = []
        /// The folder holds more than was looked through (DeckScanner's limits).
        var partial = false
    }

    private(set) var folders: [Folder] = []
    private(set) var recents: [String] = []
    private(set) var scanning = false
    var session: DeckSession?
    /// Something to tell the user, shown as an alert.
    var notice: String?

    @ObservationIgnored let locations: LocationStore
    @ObservationIgnored let server: Server
    @ObservationIgnored let handler: SchemeHandler
    @ObservationIgnored let documents: URL
    @ObservationIgnored let version: String
    @ObservationIgnored private let defaults = UserDefaults.standard
    @ObservationIgnored private var scanID = 0

    init() {
        let fm = FileManager.default
        documents = fm.urls(for: .documentDirectory, in: .userDomainMask)[0]
        let support = fm.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("keyhtml")
        try? fm.createDirectory(at: support, withIntermediateDirectories: true)
        version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0"
        if ProcessInfo.processInfo.arguments.contains("-uiTestReset") { Self.reset(support: support, documents: documents) }
        locations = LocationStore(stateDirectory: support, documents: documents)
        server = Server(locations: locations, staticDirectory: Bundle.main.resourceURL!.appendingPathComponent("static"),
                        backups: support.appendingPathComponent("backups"), version: version)
        handler = SchemeHandler(server: server)
        recents = defaults.stringArray(forKey: "recents") ?? []
        if !defaults.bool(forKey: "exampleInstalled") {
            installExample()
            defaults.set(true, forKey: "exampleInstalled")
        }
        folders = locations.locations.map { Folder(id: $0.id, name: Self.displayName($0), isFile: $0.isFile) }
    }

    /// A clean slate for the UI tests: no folders, no recents, only the example deck.
    private static func reset(support: URL, documents: URL) {
        let fm = FileManager.default
        try? fm.removeItem(at: support)
        for item in (try? fm.contentsOfDirectory(at: documents, includingPropertiesForKeys: nil)) ?? [] { try? fm.removeItem(at: item) }
        UserDefaults.standard.removeObject(forKey: "recents")
        UserDefaults.standard.removeObject(forKey: "exampleInstalled")
    }

    static func displayName(_ location: Location) -> String {
        guard location.id == Location.localID else { return location.name }
        return UIDevice.current.userInterfaceIdiom == .pad ? "On My iPad" : "On My iPhone"
    }

    /// The names the editor shows in place of location ids ("Dropbox ▸ talks/a.html"). A deck opened
    /// alone has none: its file name says it all.
    func labels() -> [String: String] {
        var out: [String: String] = [:]
        for location in locations.locations { out[location.id] = location.isFile ? "" : Self.displayName(location) }
        return out
    }

    // MARK: - Decks

    func deck(_ file: String) -> Deck? {
        for folder in folders { if let deck = folder.decks.first(where: { $0.file == file }) { return deck } }
        return nil
    }

    var recentDecks: [Deck] { recents.compactMap { deck($0) } }

    /// Looks through all folders again, off the main thread; each folder's decks appear as they are found.
    func refresh() {
        scanID += 1
        let id = scanID
        scanning = true
        let all = locations.locations
        folders = all.map { location in
            var folder = folders.first { $0.id == location.id } ?? Folder(id: location.id, name: Self.displayName(location), isFile: location.isFile)
            folder.name = Self.displayName(location)
            return folder
        }
        DispatchQueue.global(qos: .userInitiated).async { [self] in
            for location in all {
                let url = locations.url(for: location)
                let found = url.map { DeckScanner.decks(in: $0, location: location) }
                DispatchQueue.main.async { [self] in
                    guard id == scanID, let i = folders.firstIndex(where: { $0.id == location.id }) else { return }
                    folders[i].available = found != nil
                    folders[i].decks = found?.decks ?? []
                    folders[i].partial = found?.partial ?? false
                }
            }
            DispatchQueue.main.async { [self] in if id == scanID { scanning = false } }
        }
    }

    /// A deck was saved: its date in the list is stale.
    func deckChanged(_ file: String) { refresh() }

    func open(_ file: String, editing: Bool = false, new: Bool = false) {
        Log.info("open \(file)")
        session?.close()
        let opened = DeckSession(file: file, app: self)
        session = opened
        remember(file)
        UIApplication.shared.isIdleTimerDisabled = true // a talk must not dim the screen
        if editing { opened.edit(new: new) }
    }

    func closeDeck() {
        session?.close()
        session = nil
        UIApplication.shared.isIdleTimerDisabled = false
        refresh()
    }

    private func remember(_ file: String) {
        recents = ([file] + recents.filter { $0 != file }).prefix(8).map { $0 }
        defaults.set(recents, forKey: "recents")
    }

    // MARK: - Folders

    /// A folder chosen in the Files panel. A deck that had been opened alone and lies in it now gets
    /// its pictures: its entry is dropped, and it is reopened from the folder if it is the one showing.
    func addFolder(_ url: URL) {
        do {
            let location = try locations.add(url, isFile: false)
            let base = url.standardizedFileURL.path
            for single in locations.locations where single.isFile {
                guard let fileURL = locations.url(for: single) else { continue }
                let path = fileURL.standardizedFileURL.path
                guard path.hasPrefix(base + "/") else { continue }
                let moved = location.id + "/" + String(path.dropFirst(base.count + 1))
                let old = single.id + "/" + fileURL.lastPathComponent
                recents = recents.map { $0 == old ? moved : $0 }
                let wasOpen = session?.file == old
                locations.remove(single.id)
                if wasOpen { open(moved) }
            }
            defaults.set(recents, forKey: "recents")
            refresh()
        } catch {
            notice = "That folder could not be added: \(error.localizedDescription)"
        }
    }

    /// A deck chosen in the Files panel, or sent to the app by another one. Inside a folder the app
    /// already has, it is opened from there (with its pictures); otherwise it is remembered on its own.
    func openFile(_ url: URL) {
        guard Server.isDeckName(url.lastPathComponent) else { notice = "\(url.lastPathComponent) is not an .html file."; return }
        let path = url.standardizedFileURL.path
        for location in locations.locations where !location.isFile {
            guard let base = locations.url(for: location)?.standardizedFileURL.path, path.hasPrefix(base + "/") else { continue }
            open(location.id + "/" + String(path.dropFirst(base.count + 1)))
            refresh()
            return
        }
        do {
            let location = try locations.add(url, isFile: true)
            refresh()
            open(location.id + "/" + url.lastPathComponent)
        } catch {
            notice = "That file could not be opened: \(error.localizedDescription)"
        }
    }

    func remove(_ id: String) {
        locations.remove(id)
        recents.removeAll { $0.hasPrefix(id + "/") }
        defaults.set(recents, forKey: "recents")
        refresh()
    }

    /// The locations a new deck can be made in.
    var writableFolders: [Folder] { folders.filter { !$0.isFile && $0.available } }

    func newDeck(named raw: String, in folder: String) {
        var name = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        name = name.replacingOccurrences(of: "/", with: "-").replacingOccurrences(of: ":", with: "-")
        guard !name.isEmpty, !name.hasPrefix(".") else { notice = "Give the presentation a name."; return }
        if !Server.isDeckName(name) { name += ".html" }
        let file = folder + "/" + name
        guard let target = try? server.resolve(file) else { notice = "That folder is not available."; return }
        if FileManager.default.fileExists(atPath: target.url.path) { notice = "\(name) already exists there."; return }
        open(file, editing: true, new: true)
    }

    // MARK: - Example, sharing

    /// The demo deck of the repository, in the app's own folder.
    @discardableResult
    func installExample() -> String? {
        let fm = FileManager.default
        guard let source = Bundle.main.resourceURL?.appendingPathComponent("examples") else { return nil }
        for name in ["demo.html", "demo_assets"] {
            let to = documents.appendingPathComponent(name)
            if !fm.fileExists(atPath: to.path) { try? fm.copyItem(at: source.appendingPathComponent(name), to: to) }
        }
        return fm.fileExists(atPath: documents.appendingPathComponent("demo.html").path) ? Location.localID + "/demo.html" : nil
    }

    /// The share sheet, with a self-contained copy of the deck: its pictures and movies inside the one
    /// file, so that whoever receives it can open it in a browser.
    func share(_ file: String) {
        DispatchQueue.global(qos: .userInitiated).async { [self] in
            do {
                let copy = try server.standaloneCopy(of: file)
                DispatchQueue.main.async {
                    guard let top = UIApplication.shared.topViewController else { return }
                    let sheet = UIActivityViewController(activityItems: [copy], applicationActivities: nil)
                    sheet.popoverPresentationController?.sourceView = top.view
                    sheet.popoverPresentationController?.sourceRect = CGRect(x: top.view.bounds.midX, y: 60, width: 1, height: 1)
                    top.present(sheet, animated: true)
                }
            } catch {
                DispatchQueue.main.async { self.notice = "The deck could not be shared: \(error.localizedDescription)" }
            }
        }
    }
}

/// Finds the decks of a folder: the .html files in it and a few levels below, leaving out the asset
/// folders. A provider's folder can be large and slow to list, so the search has limits.
enum DeckScanner {
    static let depth = 4
    static let directories = 400

    static func decks(in root: URL, location: Location) -> (decks: [AppModel.Deck], partial: Bool) {
        let keys: Set<URLResourceKey> = [.isDirectoryKey, .contentModificationDateKey]
        if location.isFile {
            let date = try? root.resourceValues(forKeys: keys).contentModificationDate
            return ([AppModel.Deck(file: location.id + "/" + root.lastPathComponent, name: root.lastPathComponent, folder: "", modified: date)], false)
        }
        var out: [AppModel.Deck] = []
        var queue: [(URL, [String])] = [(root, [])]
        var visited = 0, partial = false
        while !queue.isEmpty {
            let (dir, path) = queue.removeFirst()
            visited += 1
            if visited > directories { partial = true; break }
            let items = Coordinated.contents(of: dir, keys: Array(keys))
            for item in items {
                let name = item.lastPathComponent
                let values = try? item.resourceValues(forKeys: keys)
                if values?.isDirectory == true {
                    if name.hasSuffix("_assets") || name == "node_modules" || name == "__pycache__" { continue }
                    if path.count + 1 < depth { queue.append((item, path + [name])) } else { partial = true }
                } else if Server.isDeckName(name) {
                    out.append(AppModel.Deck(file: ([location.id] + path + [name]).joined(separator: "/"), name: name,
                                             folder: path.joined(separator: "/"), modified: values?.contentModificationDate))
                }
            }
        }
        out.sort { ($0.modified ?? .distantPast) > ($1.modified ?? .distantPast) }
        return (out, partial)
    }
}
