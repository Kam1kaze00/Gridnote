import UIKit
import WebKit
import XCTest

final class StudyWorkflowTests: XCTestCase {
  @MainActor
  func testPracticeHintsFavoritePensSearchAndTransfer() async throws {
    let web = try await loadedNotebookEditor()
    let source = try XCTUnwrap(
      Bundle(for: Self.self).url(forResource: "study-workflow", withExtension: "js"))
    let script = try String(contentsOf: source, encoding: .utf8)
    let result = try await web.callAsyncJavaScript(
      "return await " + script, arguments: [:], in: nil, contentWorld: .page)
    XCTAssertEqual(result as? Bool, true)
  }
}
