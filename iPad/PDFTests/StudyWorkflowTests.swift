import UIKit
import WebKit
import XCTest

final class StudyWorkflowTests: XCTestCase {
    @MainActor
    func testPracticeHintsFavoritePensSearchAndTransfer() async throws {
        var editor: WKWebView?
        for _ in 0..<150 {
            let roots = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
                .flatMap { $0.windows }.compactMap { $0.rootViewController?.viewIfLoaded }
            editor = roots.flatMap { $0.subviews }.compactMap { $0 as? WKWebView }.first
            if let editor, editor.url?.scheme == "http", !editor.isLoading { break }
            try await Task.sleep(nanoseconds: 200_000_000)
        }
        let web = try XCTUnwrap(editor)
        let source = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "study-workflow", withExtension: "js"))
        let script = try String(contentsOf: source, encoding: .utf8)
        let result = try await web.callAsyncJavaScript("return await " + script + "();", arguments: [:], in: nil, contentWorld: .page)
        XCTAssertEqual(result as? Bool, true)
    }
}
