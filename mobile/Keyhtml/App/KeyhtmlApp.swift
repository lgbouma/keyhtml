import SwiftUI

/// keyhtml for iPhone and iPad: shows the decks of the folders the user adds (Dropbox, iCloud Drive, the
/// phone itself), plays them, and edits them with the same editor as on a computer.
@main
struct KeyhtmlApp: App {
    @State private var model = AppModel.shared
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        WindowGroup {
            LibraryView()
                .environment(model)
                .onOpenURL { url in model.openFile(url) } // "Open in keyhtml" in Files or another app
                .task {
                    model.refresh()
                    // For tests and screenshots: `-open local/demo.html [-edit YES]` goes straight to a deck.
                    if let file = UserDefaults.standard.string(forKey: "open"), model.session == nil {
                        model.open(file, editing: UserDefaults.standard.bool(forKey: "edit"))
                    }
                }
        }
        .onChange(of: scenePhase) { _, phase in
            // Going to the background: the editor writes what is not saved yet.
            if phase != .active { model.session?.saveNow() }
        }
    }
}
