import SwiftUI
import UniformTypeIdentifiers

/// The first screen: the decks of every folder the app was given, newest first.
struct LibraryView: View {
    @Environment(AppModel.self) private var model
    @State private var picking: Picking?
    @State private var search = ""
    @State private var naming = false
    @State private var newName = ""
    @State private var newFolder = Location.localID

    /// What the Files panel is open for.
    enum Picking: Identifiable {
        case folder, file
        var id: Int { hashValue }
    }

    var body: some View {
        @Bindable var model = model
        NavigationStack {
            List {
                if !model.recentDecks.isEmpty && search.isEmpty {
                    Section("Recent") {
                        ForEach(model.recentDecks.prefix(4)) { deck in row(deck, showFolder: true) }
                    }
                }
                ForEach(model.folders) { folder in
                    if !folder.isFile { section(folder) }
                }
                let singles = model.folders.filter { $0.isFile }
                if !singles.isEmpty {
                    Section {
                        ForEach(singles) { single in
                            if let deck = single.decks.first {
                                row(deck, showFolder: false)
                                    .swipeActions { Button("Remove", role: .destructive) { model.remove(single.id) } }
                            } else if !single.available {
                                Label(single.name, systemImage: "exclamationmark.triangle").foregroundStyle(.secondary)
                                    .swipeActions { Button("Remove", role: .destructive) { model.remove(single.id) } }
                            }
                        }
                    } header: {
                        Text("Opened on their own")
                    } footer: {
                        Text("A deck opened without its folder shows no pictures or movies. Add the folder that holds it instead.")
                    }
                }
                Section {
                    Button { picking = .folder } label: { Label("Add a Folder…", systemImage: "folder.badge.plus") }
                        .accessibilityIdentifier("addFolder")
                } footer: {
                    Text("Choose the folder that holds your talks, in Dropbox, iCloud Drive or on this device. keyhtml shows the .html decks in it and edits them in place.")
                }
            }
            .navigationTitle("keyhtml")
            .searchable(text: $search, prompt: "Search decks")
            .refreshable { model.refresh() }
            .overlay { if model.scanning && model.folders.allSatisfy({ $0.decks.isEmpty }) { ProgressView() } }
            .toolbar {
                ToolbarItem(placement: .primaryAction) {
                    Menu {
                        Button { newName = ""; newFolder = model.writableFolders.first?.id ?? Location.localID; naming = true } label: { Label("New Presentation…", systemImage: "plus.rectangle") }
                        Button { picking = .folder } label: { Label("Add a Folder…", systemImage: "folder.badge.plus") }
                        Button { picking = .file } label: { Label("Open a File…", systemImage: "doc") }
                        Divider()
                        Button { if let file = model.installExample() { model.refresh(); model.open(file) } } label: { Label("Open the Example", systemImage: "sparkles.rectangle.stack") }
                    } label: {
                        Image(systemName: "plus")
                    }
                    .accessibilityIdentifier("addMenu")
                }
            }
            .fileImporter(isPresented: Binding(get: { picking != nil }, set: { if !$0 { picking = nil } }),
                          allowedContentTypes: picking == .file ? [.html] : [.folder], allowsMultipleSelection: false) { result in
                let what = picking
                picking = nil
                guard case .success(let urls) = result, let url = urls.first else { return }
                // once the Files panel is gone: the deck's screen cannot come up over a closing panel
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) {
                    if what == .file { model.openFile(url) } else { model.addFolder(url) }
                }
            }
            .sheet(isPresented: $naming) { newDeckSheet }
            .alert("keyhtml", isPresented: Binding(get: { model.notice != nil }, set: { if !$0 { model.notice = nil } })) {
                Button("OK", role: .cancel) {}
            } message: {
                Text(model.notice ?? "")
            }
        }
        .preferredColorScheme(.dark)
        .fullScreenCover(item: $model.session) { session in
            DeckScreen(session: session).environment(self.model)
        }
    }

    private func matches(_ deck: AppModel.Deck) -> Bool {
        search.isEmpty || deck.name.localizedCaseInsensitiveContains(search) || deck.folder.localizedCaseInsensitiveContains(search)
    }

    @ViewBuilder
    private func section(_ folder: AppModel.Folder) -> some View {
        let decks = folder.decks.filter(matches)
        Section {
            if !folder.available {
                Label("This folder is not available any more. Remove it and add it again.", systemImage: "exclamationmark.triangle")
                    .font(.footnote).foregroundStyle(.secondary)
            } else if decks.isEmpty {
                Text(search.isEmpty ? (model.scanning ? "Looking for decks…" : "No .html decks here yet.") : "No match.")
                    .font(.footnote).foregroundStyle(.secondary)
            }
            ForEach(decks) { deck in row(deck, showFolder: false) }
        } header: {
            HStack {
                Label(folder.name, systemImage: folder.id == Location.localID ? "iphone" : "folder")
                Spacer()
                if folder.id != Location.localID {
                    Menu {
                        Button("Remove from keyhtml", role: .destructive) { model.remove(folder.id) }
                    } label: {
                        Image(systemName: "ellipsis.circle")
                    }
                    .accessibilityLabel("Folder options")
                }
            }
        } footer: {
            if folder.partial && search.isEmpty { Text("Only the first \(DeckScanner.depth) levels of this folder are searched.") }
        }
    }

    private func row(_ deck: AppModel.Deck, showFolder: Bool) -> some View {
        Button { model.open(deck.file) } label: {
            VStack(alignment: .leading, spacing: 3) {
                Text(deck.title).font(.body.weight(.medium)).foregroundStyle(.primary)
                HStack(spacing: 6) {
                    if let where_ = place(deck, showFolder: showFolder) { Text(where_).lineLimit(1).truncationMode(.head) }
                    if let date = deck.modified { Text(date, format: .relative(presentation: .named)) }
                }
                .font(.footnote).foregroundStyle(.secondary)
            }
            // the whole row is the button, not only its text
            .frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("deck:" + deck.name)
        .swipeActions(edge: .trailing) {
            Button { model.open(deck.file, editing: true) } label: { Label("Edit", systemImage: "pencil") }.tint(.accentColor)
        }
        .contextMenu {
            Button { model.open(deck.file) } label: { Label("Show", systemImage: "play.rectangle") }
            Button { model.open(deck.file, editing: true) } label: { Label("Edit", systemImage: "pencil") }
            Button { model.share(deck.file) } label: { Label("Share…", systemImage: "square.and.arrow.up") }
        }
    }

    private func place(_ deck: AppModel.Deck, showFolder: Bool) -> String? {
        let folderName = model.folders.first { deck.file.hasPrefix($0.id + "/") }.map { $0.isFile ? "" : $0.name } ?? ""
        let parts = (showFolder ? [folderName] : []) + [deck.folder]
        let text = parts.filter { !$0.isEmpty }.joined(separator: " ▸ ")
        return text.isEmpty ? nil : text
    }

    private var newDeckSheet: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Name", text: $newName).autocorrectionDisabled().accessibilityIdentifier("newName")
                }
                Section("Where") {
                    Picker("Folder", selection: $newFolder) {
                        ForEach(model.writableFolders) { folder in Text(folder.name).tag(folder.id) }
                    }
                    .pickerStyle(.inline).labelsHidden()
                }
            }
            .navigationTitle("New Presentation").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { naming = false } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Create") {
                        naming = false
                        let name = newName, folder = newFolder
                        DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { model.newDeck(named: name, in: folder) }
                    }
                        .disabled(newName.trimmingCharacters(in: .whitespaces).isEmpty)
                }
            }
        }
        .presentationDetents([.medium])
    }
}
