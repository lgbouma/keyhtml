import XCTest

/// Drives the real app in the simulator, on the example deck in the app's own folder.
/// With KH_SHOTS set to a folder (xcodebuild: TEST_RUNNER_KH_SHOTS=/some/folder), screenshots are written there.
final class KeyhtmlUITests: XCTestCase {
    var app: XCUIApplication!

    override func setUp() {
        continueAfterFailure = false
        app = XCUIApplication()
        app.launchArguments = ["-uiTestReset"]
        app.launch()
    }

    func shot(_ name: String) {
        guard let dir = ProcessInfo.processInfo.environment["KH_SHOTS"] else { return }
        try? XCUIScreen.main.screenshot().pngRepresentation.write(to: URL(fileURLWithPath: dir).appendingPathComponent(name + ".png"))
    }

    func testShowsTheExampleDeck() {
        XCTAssertTrue(app.navigationBars["keyhtml"].waitForExistence(timeout: 20))
        shot("01-library")
        let deck = app.buttons["deck:demo.html"]
        XCTAssertTrue(deck.waitForExistence(timeout: 10))
        deck.tap() // the middle of the row, where there is no text
        let position = app.buttons["position"]
        XCTAssertTrue(position.waitForExistence(timeout: 20))
        XCTAssertEqual(position.label, "1 / 7")
        XCTAssertTrue(app.staticTexts["notes"].label.contains("Open this file in a browser"))
        shot("02-player")
        app.buttons["next"].tap()
        XCTAssertTrue(app.buttons["2 / 7"].waitForExistence(timeout: 5))
        shot("03-next")
        app.buttons["previous"].tap()
        XCTAssertTrue(app.buttons["1 / 7"].waitForExistence(timeout: 5))

        // on its side the slide fills the screen; a swipe goes on
        XCUIDevice.shared.orientation = .landscapeLeft
        sleep(2)
        shot("04-sideways")
        app.webViews.firstMatch.swipeLeft()
        sleep(1)
        shot("05-sideways-next")
        XCUIDevice.shared.orientation = .portrait
        XCTAssertTrue(app.buttons["2 / 7"].waitForExistence(timeout: 5))

        app.buttons["edit"].tap()
        sleep(6)
        shot("06-editor")
    }

    /// The folder the Files app shows as "On My iPhone", which in a simulator is a plain folder of the Mac.
    func filesStorage() throws -> URL {
        let home = NSHomeDirectory()
        guard let range = home.range(of: "/data/Containers/") else { throw XCTSkip("not a simulator") }
        let groups = URL(fileURLWithPath: String(home[..<range.lowerBound])).appendingPathComponent("data/Containers/Shared/AppGroup")
        for group in (try? FileManager.default.contentsOfDirectory(at: groups, includingPropertiesForKeys: nil)) ?? [] {
            let plist = group.appendingPathComponent(".com.apple.mobile_container_manager.metadata.plist")
            guard let info = NSDictionary(contentsOf: plist), info["MCMMetadataIdentifier"] as? String == "group.com.apple.FileProvider.LocalStorage" else { continue }
            return group.appendingPathComponent("File Provider Storage")
        }
        throw XCTSkip("the simulator has no local Files storage yet")
    }

    /// A folder chosen in the Files panel: its decks are listed, shown with their pictures, and saved where they are.
    func testAddsAFolderFromFiles() throws {
        let files = FileManager.default
        let folder = try filesStorage().appendingPathComponent("Talks for the test")
        try? files.removeItem(at: folder)
        try files.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? files.removeItem(at: folder) }
        let examples = try XCTUnwrap(Bundle(for: KeyhtmlUITests.self).url(forResource: "examples", withExtension: nil))
        try files.copyItem(at: examples.appendingPathComponent("demo.html"), to: folder.appendingPathComponent("seeded.html"))
        try files.copyItem(at: examples.appendingPathComponent("demo_assets"), to: folder.appendingPathComponent("demo_assets"))

        XCTAssertTrue(app.navigationBars["keyhtml"].waitForExistence(timeout: 20))
        app.buttons["addFolder"].tap()
        // the Files panel: Browse (once more if it opened inside a folder), On My iPhone, the folder, Open
        XCTAssertTrue(app.buttons["Browse"].waitForExistence(timeout: 10))
        app.buttons["Browse"].tap()
        let place = app.cells["DOC.sidebar.item.On My iPhone"]
        if !place.waitForExistence(timeout: 3) { app.buttons["Browse"].tap() }
        XCTAssertTrue(place.waitForExistence(timeout: 10))
        place.tap()
        let cell = app.cells["Talks for the test, Folder"]
        XCTAssertTrue(cell.waitForExistence(timeout: 10))
        cell.tap()
        let open = app.navigationBars["FullDocumentManagerViewControllerNavigationBar"].buttons["Open"]
        XCTAssertTrue(open.waitForExistence(timeout: 10))
        sleep(1)
        open.tap()

        let deck = app.buttons["deck:seeded.html"]
        XCTAssertTrue(deck.waitForExistence(timeout: 20))
        shot("11-folder-added")
        deck.tap()
        XCTAssertTrue(app.buttons["1 / 7"].waitForExistence(timeout: 20))
        sleep(2)
        XCTAssertFalse(app.staticTexts.matching(NSPredicate(format: "label CONTAINS 'could not be'")).firstMatch.exists)
        shot("12-folder-deck")

        // the editor, by touch: a double tap on the title edits it, and what is typed is in the file in that folder
        app.buttons["edit"].tap()
        sleep(6)
        let window = app.windows.firstMatch
        window.coordinate(withNormalizedOffset: CGVector(dx: 0.59, dy: 0.274)).doubleTap()
        sleep(2)
        shot("12a-editing")
        for key in ["q", "z", "x"] {
            let lower = app.keys[key], upper = app.keys[key.uppercased()]
            if lower.exists { lower.tap() } else { upper.tap() }
        }
        sleep(1)
        shot("12b-typed")
        let seeded = folder.appendingPathComponent("seeded.html")
        let decks = app.webViews.buttons["Decks"].firstMatch
        if decks.waitForExistence(timeout: 5) { decks.tap() } else { window.coordinate(withNormalizedOffset: CGVector(dx: 0.1, dy: 0.097)).tap() }
        XCTAssertTrue(app.buttons["position"].waitForExistence(timeout: 20), "Decks did not leave the editor")
        XCTAssertTrue(try String(contentsOf: seeded, encoding: .utf8).lowercased().contains("qzx"), "what was typed is not in the file")
        shot("12c-back-in-player")
        app.buttons["back"].tap()

        // a new deck is written into that folder
        XCTAssertTrue(app.buttons["addMenu"].waitForExistence(timeout: 10))
        app.buttons["addMenu"].tap()
        app.buttons["New Presentation…"].tap()
        let name = app.textFields["newName"]
        XCTAssertTrue(name.waitForExistence(timeout: 5))
        name.tap()
        name.typeText("made on the phone")
        app.buttons["Talks for the test"].tap()
        shot("13-new")
        app.buttons["Create"].tap()
        // the editor opens on it, and the file is in the folder that was chosen
        let made = folder.appendingPathComponent("made on the phone.html")
        let deadline = Date().addingTimeInterval(30)
        while !files.fileExists(atPath: made.path), Date() < deadline { sleep(1) }
        XCTAssertTrue(files.fileExists(atPath: made.path), "the new deck was not written into the folder")
        let text = try String(contentsOf: made, encoding: .utf8)
        XCTAssertTrue(text.contains("kh-slide"), "the new deck has no slide")
        sleep(4)
        shot("14-new-in-editor")
    }
}
