import Foundation
import os

/// The app's log: Console.app on a Mac shows it for a connected phone (subsystem io.github.lgbouma.keyhtml).
enum Log {
    private static let app = Logger(subsystem: "io.github.lgbouma.keyhtml", category: "app")
    private static let page = Logger(subsystem: "io.github.lgbouma.keyhtml", category: "web")

    static func info(_ text: String) { app.notice("\(text, privacy: .public)") }
    static func error(_ text: String) { app.error("\(text, privacy: .public)") }

    /// What the pages write to their console (Scripts.console).
    static func web(_ level: String, _ text: String) {
        if level == "error" { page.error("\(text, privacy: .public)") } else { page.info("\(level, privacy: .public): \(text, privacy: .public)") }
        #if DEBUG
        print("[web \(level)] \(text)")
        #endif
    }
}
