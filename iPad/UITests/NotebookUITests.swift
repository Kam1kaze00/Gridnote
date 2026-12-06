import XCTest

final class NotebookUITests: XCTestCase {
    func testOfflineLectureWorkflow() throws {
        continueAfterFailure = false
        let app = XCUIApplication()
        XCUIDevice.shared.orientation = .portrait
        app.launch()
        let create = app.buttons["New notebook"].firstMatch
        XCTAssertTrue(create.waitForExistence(timeout: 45), app.debugDescription)
        XCTAssertTrue(app.staticTexts["Ready offline"].firstMatch.waitForExistence(timeout: 15))
        let ready = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            app.state == .runningForeground && create.isHittable
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [ready], timeout: 20), .completed)
        create.tap()
        let menu = app.buttons["Notebook menu"].firstMatch
        XCTAssertTrue(menu.waitForExistence(timeout: 30), app.debugDescription)
        // Open from the launch orientation first, then exercise rotation in the editor.
        // WebKit can report pre-rotation tap coordinates during a simulator resize.
        XCUIDevice.shared.orientation = .landscapeLeft
        let landscape = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            app.frame.width > app.frame.height && menu.isHittable
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [landscape], timeout: 30), .completed)
        menu.tap()
        app.buttons["Open sample exercise"].firstMatch.tap()
        let saved = app.buttons["Saved"].firstMatch
        XCTAssertTrue(saved.waitForExistence(timeout: 15))
        let preview = app.buttons["Preview PDF"].firstMatch
        XCTAssertTrue(preview.waitForExistence(timeout: 15))
        // WebKit exposes pressed HTML buttons as switches in the iPad accessibility tree.
        func control(_ name: String) -> XCUIElement {
            app.descendants(matching: .any).matching(NSPredicate(format:"label == %@",name)).firstMatch
        }
        let refButton = app.buttons["Reference photos"].firstMatch
        refButton.tap()
        XCTAssertTrue(app.buttons["Add photos…"].firstMatch.waitForExistence(timeout: 10))
        app.buttons["Hide references"].firstMatch.tap()
        // Select the worksheet photo in the bundled disposable example.
        control("Selector").tap()
        let paper = app.descendants(matching: .any).matching(NSPredicate(format:"label == %@", "Notebook paper")).firstMatch
        XCTAssertTrue(paper.waitForExistence(timeout: 12))
        let p = paper.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx:paper.frame.width*0.74,dy:paper.frame.width*0.17))
        p.tap()
        let corner = app.buttons["Selection actions"].firstMatch
        if !corner.waitForExistence(timeout: 2) { p.tap() }
        XCTAssertTrue(corner.waitForExistence(timeout: 10),app.debugDescription)
        let turn = app.buttons["Rotate selection"].firstMatch
        XCTAssertTrue(turn.exists)
        turn.tap()
        app.buttons["+90°"].firstMatch.tap()
        corner.tap()
        app.buttons["Keep as reference"].firstMatch.tap()
        XCTAssertTrue(control("Page selection").waitForExistence(timeout: 10))
        let divider = control("Resize Reference photos")
        XCTAssertTrue(divider.waitForExistence(timeout: 10))
        let start = divider.coordinate(withNormalizedOffset: CGVector(dx:0.5,dy:0.5))
        let edgeBefore = divider.frame.midX
        start.press(forDuration:0.12, thenDragTo:start.withOffset(CGVector(dx:-90,dy:0)))
        XCTAssertLessThan(divider.frame.midX,edgeBefore-40)
        let referenceWidth = app.frame.maxX - divider.frame.midX
        control("Clip").tap()
        let batch = app.descendants(matching:.any).matching(NSPredicate(format:"label == %@", "Keep clipping this photo")).firstMatch
        XCTAssertTrue(batch.waitForExistence(timeout: 8))
        batch.tap()
        let photo = control("Current reference photo")
        XCTAssertTrue(photo.waitForExistence(timeout: 8))
        for (index,x) in [0.12,0.40].enumerated() {
            let start = photo.coordinate(withNormalizedOffset: CGVector(dx: x, dy: 0.12))
            let end = photo.coordinate(withNormalizedOffset: CGVector(dx: x + 0.36, dy: 0.55))
            start.press(forDuration: 0.12, thenDragTo: end)
            let name = "Clip " + String(index + 1)
            XCTAssertTrue(control(name).waitForExistence(timeout: 8),app.debugDescription)
        }
        control("Done").tap()
        control("Zoom reference in").tap()
        control("Fit reference to view").tap()
        let secondClip = control("Clip 2")
        secondClip.press(forDuration: 0.8)
        let copyImage = control("Copy")
        XCTAssertTrue(copyImage.waitForExistence(timeout: 8),app.debugDescription)
        copyImage.tap()
        XCTAssertTrue(app.staticTexts["Copied."].firstMatch.waitForExistence(timeout: 12),app.debugDescription)
        let referenceShot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        referenceShot.name = "Gridnote-iPad-Reference"
        referenceShot.lifetime = .keepAlways
        add(referenceShot)
        app.buttons["Hide references"].firstMatch.tap()
        // The normal file import, notebook database, PDF worker and system export
        // should all work using the resources in the installed app.
        preview.tap()
        let share = app.buttons["Share or save PDF"].firstMatch
        XCTAssertTrue(share.waitForExistence(timeout: 45), app.debugDescription)
        XCTAssertTrue(app.staticTexts["1 / 1"].firstMatch.waitForExistence(timeout: 45), app.debugDescription)
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = "Gridnote-iPad-PDF"
        attachment.lifetime = .keepAlways
        add(attachment)
        share.tap()
        let save = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Save to Files")).firstMatch
        XCTAssertTrue(save.waitForExistence(timeout: 25), app.debugDescription)
        app.terminate()
        XCUIDevice.shared.orientation = .portrait
        app.launch()
        let resume = app.buttons.matching(NSPredicate(format: "label CONTAINS[c] %@", "Continue notebook")).firstMatch
        XCTAssertTrue(resume.waitForExistence(timeout: 30), app.debugDescription)
        XCTAssertTrue(resume.label.contains("Series circuit"), resume.label)
        XCTAssertTrue(app.staticTexts["Ready offline"].firstMatch.waitForExistence(timeout: 30))
        let readyToResume = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            app.state == .runningForeground && app.frame.height > app.frame.width && resume.isHittable
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for:[readyToResume],timeout:30), .completed)
        resume.tap()
        XCTAssertTrue(preview.waitForExistence(timeout: 45),app.debugDescription)
        refButton.tap()
        XCTAssertTrue(control("Clip 1").waitForExistence(timeout: 10),app.debugDescription)
        XCTAssertEqual(app.frame.maxX - divider.frame.midX,referenceWidth,accuracy:3)
        XCTAssertTrue(control("Clip 2").exists)
        app.buttons["Hide references"].firstMatch.tap()
        let page = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        page.name = "Gridnote-iPad-Circuit"
        page.lifetime = .keepAlways
        add(page)
    }
}
