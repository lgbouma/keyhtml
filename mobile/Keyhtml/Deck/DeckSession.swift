import Foundation
import Observation
import UIKit
import WebKit

/// One open deck: the web view that shows it (the deck's own player) and, while it is being edited,
/// the web view with the keyhtml editor. Both get their pages from Server through SchemeHandler.
///
/// The pages talk to the app through one message handler, "kh": the player page reports the slide it
/// shows (Scripts.player), and the editor asks for what a web page cannot do itself (Scripts.editor:
/// window.khMobile, the counterpart of the desktop app's window.khDesktop).
@Observable
final class DeckSession: NSObject {
    enum Mode { case view, edit }

    let file: String
    let name: String
    private(set) var mode: Mode = .view

    // What the player reports.
    private(set) var isDeck = false
    private(set) var loaded = false
    private(set) var aspect: CGFloat = 16.0 / 9.0
    /// Position in the show (skipped slides do not count) and among all slides of the file.
    private(set) var slide = 0
    private(set) var slideInFile = 0
    private(set) var count = 0
    private(set) var notes = ""
    /// Pictures the deck refers to that could not be loaded.
    private(set) var missingPictures = 0
    private(set) var failure: String?

    // What the editor reports.
    private(set) var editorReady = false
    private(set) var editorHasBackButton = true
    private(set) var dirty = false

    @ObservationIgnored let player: WKWebView
    @ObservationIgnored private(set) var editor: WKWebView?
    @ObservationIgnored private let app: AppModel
    /// The editor's Play is waiting for the show to end: called with the slide to return to.
    @ObservationIgnored private var showEnded: ((Int) -> Void)?
    @ObservationIgnored private var slideWanted: Int?
    /// A deck that does not exist yet: the editor starts it, and writes it at once.
    @ObservationIgnored private var isNew = false
    @ObservationIgnored private var delegate: WebDelegate!

    init(file: String, app: AppModel) {
        self.file = file
        self.name = (file as NSString).lastPathComponent
        self.app = app
        let relay = MessageRelay()
        self.player = Self.makeWebView(app: app, script: Scripts.player, at: .atDocumentEnd, relay: relay)
        super.init()
        relay.session = self
        delegate = WebDelegate(session: self)
        player.navigationDelegate = delegate
        player.uiDelegate = delegate
        player.accessibilityIdentifier = "player"
        loadPlayer(slide: nil)
    }

    // MARK: - Web views

    private static func makeWebView(app: AppModel, script: String, at time: WKUserScriptInjectionTime, relay: MessageRelay) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.setURLSchemeHandler(app.handler, forURLScheme: SchemeHandler.scheme)
        // Movies play in their place on the slide, and start with the slide as on a computer.
        configuration.allowsInlineMediaPlayback = true
        configuration.mediaTypesRequiringUserActionForPlayback = []
        configuration.allowsPictureInPictureMediaPlayback = false
        configuration.userContentController.addUserScript(WKUserScript(source: Scripts.console, injectionTime: .atDocumentStart, forMainFrameOnly: false))
        configuration.userContentController.addUserScript(WKUserScript(source: script, injectionTime: time, forMainFrameOnly: true))
        configuration.userContentController.addScriptMessageHandler(relay, contentWorld: .page, name: "kh")
        let view = WKWebView(frame: .zero, configuration: configuration)
        view.isOpaque = false
        view.backgroundColor = .black
        view.scrollView.backgroundColor = .black
        view.scrollView.contentInsetAdjustmentBehavior = .never
        view.scrollView.bounces = false
        view.allowsBackForwardNavigationGestures = false
        view.allowsLinkPreview = false
        #if DEBUG
        view.isInspectable = true
        #endif
        return view
    }

    private func loadPlayer(slide: Int?) {
        loaded = false
        failure = nil
        missingPictures = 0
        player.load(URLRequest(url: SchemeHandler.deckURL(file, slide: slide), cachePolicy: .reloadIgnoringLocalCacheData))
    }

    // MARK: - Viewing

    func next() { run("window.khPlayer && khPlayer.next()") }
    func previous() { run("window.khPlayer && khPlayer.prev()") }
    func go(to index: Int) { run("window.khPlayer && khPlayer.show(\(index), 0, 0)") }
    func overview() { run("window.khPlayer && khPlayer.overview()") }
    func reload() { loadPlayer(slide: slide + 1) }

    private func run(_ script: String) { player.evaluateJavaScript(script, completionHandler: nil) }

    // MARK: - Editing

    /// Shows the editor, at the slide that is showing. The editor's own Play comes back here too.
    func edit(new: Bool = false) {
        guard mode == .view else { return }
        isNew = new
        mode = .edit
        if let showEnded {
            self.showEnded = nil
            showEnded(slideInFile)
            return
        }
        guard editor == nil else { return }
        let relay = MessageRelay()
        relay.session = self
        let view = Self.makeWebView(app: app, script: Scripts.editor(labels: app.labels(), version: app.version), at: .atDocumentStart, relay: relay)
        view.navigationDelegate = delegate
        view.uiDelegate = delegate
        view.scrollView.isScrollEnabled = false
        view.accessibilityIdentifier = "editor"
        editor = view
        editorReady = false
        slideWanted = isDeck ? slideInFile : nil
        view.load(URLRequest(url: SchemeHandler.editorURL(file), cachePolicy: .reloadIgnoringLocalCacheData))
    }

    /// The editor is done: back to the deck as it now is on disk, at the slide that was being edited.
    private func closeEditor(at slide: Int?) {
        editor?.configuration.userContentController.removeAllScriptMessageHandlers()
        editor?.removeFromSuperview()
        editor = nil
        editorReady = false
        dirty = false
        endShow()
        mode = .view
        loadPlayer(slide: (slide ?? slideInFile) + 1)
        app.deckChanged(file)
    }

    /// Asks the editor to do something (keyhtml/static/js/mobile.js listens): "save", "saveAndClose".
    func command(_ name: String) {
        editor?.evaluateJavaScript("window.khMobile && khMobile._command(\(Scripts.quote(name)), null)", completionHandler: nil)
    }

    /// For an editor without a back button of its own.
    func leaveEditor() {
        guard let editor else { return }
        let script = "if (window.KH && KH.io && KH.io.dirty) { await KH.io.save({ quiet: true }); } return window.KH && KH.model ? KH.model.cur : null;"
        editor.callAsyncJavaScript(script, arguments: [:], in: nil, in: .page) { [weak self] result in
            self?.closeEditor(at: (try? result.get()) as? Int)
        }
    }

    /// The app is leaving the screen: what is unsaved must be written now.
    func saveNow() {
        if editor != nil { command("save") }
    }

    /// A reply the editor is still waiting for must be given, even when nothing will use it.
    private func endShow() {
        guard let showEnded else { return }
        self.showEnded = nil
        showEnded(slideInFile)
    }

    func close() {
        endShow()
        editor?.configuration.userContentController.removeAllScriptMessageHandlers()
        player.configuration.userContentController.removeAllScriptMessageHandlers()
        player.stopLoading()
        player.loadHTMLString("", baseURL: nil) // stops movies and sound
        editor?.loadHTMLString("", baseURL: nil)
        editor = nil
    }

    // MARK: - Messages from the pages

    fileprivate func received(_ message: WKScriptMessage, reply: @escaping (Any?, String?) -> Void) {
        guard let body = message.body as? [String: Any], let name = body["name"] as? String else { return reply(nil, "bad message") }
        let arg = body["arg"] as? [String: Any] ?? [:]
        if name == "log" {
            Log.web(arg["level"] as? String ?? "log", arg["text"] as? String ?? "")
            return reply(nil, nil)
        }
        guard message.frameInfo.isMainFrame else { return reply(nil, "not the page") }
        if message.webView === player { fromPlayer(name, arg); return reply(nil, nil) }
        guard message.webView === editor else { return reply(nil, "not the editor") }
        switch name {
        case "state":
            dirty = (arg["dirty"] as? Bool) ?? false
            if !editorReady, let open = arg["file"] as? String, !open.isEmpty {
                editorReady = true
                if isNew {
                    isNew = false
                    editor?.evaluateJavaScript("window.KH && KH.io && KH.io.save({ quiet: true })", completionHandler: nil)
                }
                if let wanted = slideWanted {
                    slideWanted = nil
                    editor?.evaluateJavaScript("window.KH && KH.io && KH.io.gotoSlide(\(wanted))", completionHandler: nil)
                }
            }
            reply(nil, nil)
        case "close":
            let at = (arg["slide"] as? NSNumber)?.intValue
            if let at { closeEditor(at: at); return reply(nil, nil) }
            editor?.evaluateJavaScript("window.KH && KH.model ? KH.model.cur : null") { [weak self] value, _ in
                self?.closeEditor(at: value as? Int)
            }
            reply(nil, nil)
        case "play":
            // Answered when the show ends (Edit is tapped again); see edit().
            let n = (arg["slide"] as? NSNumber)?.intValue ?? 1
            showEnded = { slide in reply(["slide": slide], nil) }
            mode = .view
            loadPlayer(slide: n)
        case "share":
            app.share(file)
            reply(nil, nil)
        default:
            reply(nil, "unknown request \(name)")
        }
    }

    private func fromPlayer(_ name: String, _ arg: [String: Any]) {
        switch name {
        case "deck":
            isDeck = (arg["isDeck"] as? Bool) ?? false
            let w = (arg["width"] as? NSNumber)?.doubleValue ?? 0, h = (arg["height"] as? NSNumber)?.doubleValue ?? 0
            if isDeck, w > 0, h > 0 { aspect = CGFloat(w / h) }
            loaded = true
        case "slide":
            let before = slide
            slide = (arg["index"] as? NSNumber)?.intValue ?? 0
            slideInFile = (arg["all"] as? NSNumber)?.intValue ?? slide
            count = (arg["count"] as? NSNumber)?.intValue ?? 0
            notes = arg["notes"] as? String ?? ""
            if slide != before, player.scrollView.zoomScale > 1.01 { player.scrollView.setZoomScale(1, animated: true) }
        case "missing":
            missingPictures = (arg["count"] as? NSNumber)?.intValue ?? 0
        default:
            break
        }
    }

    fileprivate func finished(_ view: WKWebView) {
        if view === editor {
            view.evaluateJavaScript("!!(window.KH && KH.mobile)") { [weak self] value, _ in
                self?.editorHasBackButton = (value as? Bool) ?? false
            }
        }
    }

    fileprivate func failed(_ view: WKWebView, _ error: Error) {
        if view === player { failure = error.localizedDescription; loaded = true }
    }
}

/// The web view's content controller keeps its message handler alive; this keeps it from keeping the
/// session (and through it the web view) alive in turn.
private final class MessageRelay: NSObject, WKScriptMessageHandlerWithReply {
    weak var session: DeckSession?
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage, replyHandler: @escaping (Any?, String?) -> Void) {
        guard let session else { return replyHandler(nil, "closed") }
        session.received(message, reply: replyHandler)
    }
}

/// Navigation stays inside the app's own pages; links to the web open in Safari.
private final class WebDelegate: NSObject, WKNavigationDelegate, WKUIDelegate {
    weak var session: DeckSession?
    init(session: DeckSession) { self.session = session }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url, let scheme = url.scheme?.lowercased() else { return decisionHandler(.cancel) }
        let main = action.targetFrame?.isMainFrame ?? true
        if scheme == SchemeHandler.scheme || (!main && ["about", "data", "blob", "http", "https"].contains(scheme)) || url.absoluteString == "about:blank" {
            return decisionHandler(.allow)
        }
        if ["http", "https", "mailto"].contains(scheme) { UIApplication.shared.open(url) }
        decisionHandler(.cancel)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { session?.finished(webView) }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { session?.failed(webView, error) }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { session?.failed(webView, error) }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { webView.reload() }

    /// window.open: the app has one page per web view. Links to the web go to Safari.
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = action.request.url, ["http", "https"].contains(url.scheme?.lowercased() ?? "") { UIApplication.shared.open(url) }
        return nil
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler() })
        present(alert, otherwise: completionHandler)
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(false) })
        alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler(true) })
        present(alert, otherwise: { completionHandler(false) })
    }

    private func present(_ alert: UIAlertController, otherwise: () -> Void) {
        guard let top = UIApplication.shared.topViewController else { return otherwise() }
        top.present(alert, animated: true)
    }
}

extension UIApplication {
    /// The view controller on top of the app's window, to present a system sheet from.
    var topViewController: UIViewController? {
        let scene = connectedScenes.compactMap { $0 as? UIWindowScene }.first { $0.activationState == .foregroundActive } ?? connectedScenes.compactMap { $0 as? UIWindowScene }.first
        var top = scene?.keyWindow?.rootViewController
        while let next = top?.presentedViewController { top = next }
        return top
    }
}
