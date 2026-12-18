import SwiftUI
import UniformTypeIdentifiers
import WebKit

/// An open deck. Upright, the slide is at the top with its presenter notes under it; on its side the
/// slide fills the screen. Edit puts the keyhtml editor over it.
struct DeckScreen: View {
    let session: DeckSession
    @Environment(AppModel.self) private var model
    @State private var controlsShown = true
    @State private var hideTask: Task<Void, Never>?
    @State private var addingFolder = false

    var body: some View {
        GeometryReader { geometry in
            let sideways = geometry.size.width > geometry.size.height
            ZStack {
                Color.black.ignoresSafeArea()
                if sideways { fullScreen } else { upright }
                if session.mode == .edit, let editor = session.editor {
                    WebViewHost(view: editor).ignoresSafeArea()
                    if !session.editorHasBackButton { editorDone }
                }
            }
            .statusBarHidden(sideways && session.mode == .view)
            .persistentSystemOverlays(sideways ? .hidden : .automatic)
            .onChange(of: sideways) { _, now in if now { flashControls() } }
        }
        .preferredColorScheme(.dark)
        .fileImporter(isPresented: $addingFolder, allowedContentTypes: [.folder]) { result in
            if case .success(let url) = result { model.addFolder(url) }
        }
    }

    // MARK: - Upright: slide, controls, notes

    private var upright: some View {
        VStack(spacing: 0) {
            HStack(spacing: 4) {
                Button { model.closeDeck() } label: { Label("Decks", systemImage: "chevron.left").labelStyle(.titleAndIcon) }
                    .accessibilityIdentifier("back")
                Spacer(minLength: 8)
                Text(session.name).font(.subheadline.weight(.semibold)).lineLimit(1).truncationMode(.middle).foregroundStyle(.white)
                Spacer(minLength: 8)
                Menu {
                    Button { model.share(session.file) } label: { Label("Share…", systemImage: "square.and.arrow.up") }
                    Button { session.reload() } label: { Label("Reload", systemImage: "arrow.clockwise") }
                } label: {
                    Image(systemName: "ellipsis.circle").frame(width: 36, height: 36)
                }
                Button("Edit") { session.edit() }.fontWeight(.semibold).accessibilityIdentifier("edit")
            }
            .padding(.horizontal, 12).frame(height: 44)

            WebViewHost(view: session.player)
                .aspectRatio(session.isDeck ? session.aspect : nil, contentMode: .fit)
                .frame(maxHeight: session.isDeck ? nil : .infinity)
                .overlay { if !session.loaded { ProgressView().tint(.white) } }

            if let failure = session.failure {
                Text(failure).font(.footnote).foregroundStyle(.secondary).padding()
            }
            if session.isDeck {
                controls
                if session.missingPictures > 0 { missing }
                Divider().overlay(Color.white.opacity(0.15))
                notes
            }
        }
    }

    private var controls: some View {
        HStack(spacing: 0) {
            Button { session.previous() } label: { Image(systemName: "chevron.backward").frame(maxWidth: .infinity, minHeight: 48) }
                .accessibilityIdentifier("previous")
            Button { session.overview() } label: {
                Text(session.count > 0 ? "\(session.slide + 1) / \(session.count)" : " ")
                    .font(.subheadline.monospacedDigit()).foregroundStyle(.white).frame(minWidth: 90, minHeight: 48)
            }
            .accessibilityIdentifier("position")
            Button { session.next() } label: { Image(systemName: "chevron.forward").frame(maxWidth: .infinity, minHeight: 48) }
                .accessibilityIdentifier("next")
        }
        .font(.title3)
    }

    private var missing: some View {
        let single = model.locations.location(String(session.file.prefix { $0 != "/" }))?.isFile ?? false
        return VStack(alignment: .leading, spacing: 6) {
            Text(single ? "This deck was opened without its folder, so its pictures and movies cannot be shown."
                        : "\(session.missingPictures) picture\(session.missingPictures == 1 ? "" : "s") of this deck could not be loaded.")
                .font(.footnote).foregroundStyle(.secondary)
            if single { Button("Add the Folder That Holds It…") { addingFolder = true }.font(.footnote.weight(.semibold)) }
        }
        .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 16).padding(.bottom, 10)
    }

    private var notes: some View {
        ScrollView {
            let text = NotesText.attributed(session.notes)
            Group {
                if text.characters.isEmpty {
                    Text("No presenter notes for this slide.").foregroundStyle(.secondary)
                } else {
                    Text(text).foregroundStyle(.white)
                }
            }
            .font(.body).frame(maxWidth: .infinity, alignment: .leading).padding(16)
            .accessibilityIdentifier("notes")
        }
    }

    // MARK: - On its side: the slide alone

    private var fullScreen: some View {
        ZStack(alignment: .top) {
            WebViewHost(view: session.player).ignoresSafeArea()
                .overlay { if !session.loaded { ProgressView().tint(.white) } }
            // A strip along the top edge brings the two buttons back; everywhere else belongs to the slide.
            Color.clear.frame(height: 30).contentShape(Rectangle()).onTapGesture { flashControls() }
            if controlsShown {
                HStack {
                    Button { model.closeDeck() } label: { Image(systemName: "chevron.left").modifier(Pill()) }
                        .accessibilityIdentifier("back")
                    Spacer()
                    if session.count > 0 { Text("\(session.slide + 1) / \(session.count)").font(.footnote.monospacedDigit()).modifier(Pill()) }
                    Spacer()
                    Button { session.edit() } label: { Text("Edit").modifier(Pill()) }
                        .accessibilityIdentifier("edit")
                }
                .padding(.horizontal, 14).padding(.top, 10)
                .transition(.opacity)
            }
        }
    }

    private func flashControls() {
        hideTask?.cancel()
        withAnimation(.easeOut(duration: 0.15)) { controlsShown = true }
        hideTask = Task {
            try? await Task.sleep(for: .seconds(3.5))
            if !Task.isCancelled { withAnimation(.easeIn(duration: 0.4)) { controlsShown = false } }
        }
    }

    // MARK: - Editing

    /// Only for an editor that has no back button of its own (an older copy of the editor's files).
    private var editorDone: some View {
        VStack {
            Spacer()
            HStack {
                Spacer()
                Button("Done") { session.leaveEditor() }.modifier(Pill()).padding(14).accessibilityIdentifier("editorDone")
            }
        }
    }
}

private struct Pill: ViewModifier {
    func body(content: Content) -> some View {
        content.font(.subheadline.weight(.semibold)).foregroundStyle(.white)
            .padding(.horizontal, 12).padding(.vertical, 7)
            .background(.black.opacity(0.55), in: Capsule())
            .overlay(Capsule().stroke(.white.opacity(0.25), lineWidth: 0.5))
    }
}

/// Shows a web view that the session owns. The web view outlives this view: turning the phone builds a
/// new host, and the same page moves into it.
struct WebViewHost: UIViewRepresentable {
    let view: WKWebView

    func makeUIView(context: Context) -> UIView {
        let container = UIView()
        container.backgroundColor = .black
        attach(to: container)
        return container
    }

    func updateUIView(_ container: UIView, context: Context) {
        if view.superview !== container { attach(to: container) }
    }

    private func attach(to container: UIView) {
        view.removeFromSuperview()
        view.frame = container.bounds
        view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        container.addSubview(view)
    }
}

extension DeckSession: Identifiable {}

/// Presenter notes are a little HTML (bold, italic, line breaks, sizes): enough of it is read here to
/// show them as text.
enum NotesText {
    static func attributed(_ html: String) -> AttributedString {
        var out = AttributedString()
        var bold = 0, italic = 0
        var pendingBreak = false
        func append(_ text: String) {
            guard !text.isEmpty else { return }
            if pendingBreak, !out.characters.isEmpty { out += AttributedString("\n") }
            pendingBreak = false
            var piece = AttributedString(text)
            if bold > 0 && italic > 0 { piece.inlinePresentationIntent = [.stronglyEmphasized, .emphasized] }
            else if bold > 0 { piece.inlinePresentationIntent = .stronglyEmphasized }
            else if italic > 0 { piece.inlinePresentationIntent = .emphasized }
            out += piece
        }
        var rest = Substring(html)
        while !rest.isEmpty {
            guard let open = rest.firstIndex(of: "<") else { append(decode(String(rest))); break }
            append(decode(String(rest[..<open])))
            guard let close = rest[open...].firstIndex(of: ">") else { break }
            let tag = rest[rest.index(after: open)..<close].lowercased()
            let name = tag.drop { $0 == "/" }.prefix { $0.isLetter || $0.isNumber }
            let closing = tag.hasPrefix("/")
            switch name {
            case "b", "strong": bold = max(0, bold + (closing ? -1 : 1))
            case "i", "em": italic = max(0, italic + (closing ? -1 : 1))
            case "br": if !out.characters.isEmpty { out += AttributedString("\n") }
            case "div", "p", "li": pendingBreak = true
            default: break
            }
            rest = rest[rest.index(after: close)...]
        }
        return out
    }

    static func decode(_ text: String) -> String {
        guard text.contains("&") else { return text }
        var s = text
        for (entity, character) in [("&nbsp;", "\u{00A0}"), ("&lt;", "<"), ("&gt;", ">"), ("&quot;", "\""), ("&#39;", "'"), ("&apos;", "'")] {
            s = s.replacingOccurrences(of: entity, with: character)
        }
        s = Server.replace(in: s, pattern: "&#(x[0-9a-fA-F]+|[0-9]+);") { groups in
            let body = groups[1]
            let value = body.hasPrefix("x") ? UInt32(body.dropFirst(), radix: 16) : UInt32(body)
            return value.flatMap { Unicode.Scalar($0) }.map { String(Character($0)) }
        }
        return s.replacingOccurrences(of: "&amp;", with: "&")
    }
}
