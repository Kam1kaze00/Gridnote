import PDFKit
import UIKit
import WebKit
import XCTest

final class ExportedTextTests: XCTestCase {
    @MainActor
    func testFindAndCopyInExportedNotebook() async throws {
        // Use the installed app’s offline WKWebView and the same exporter as Share PDF.
        var editor: WKWebView?
        for _ in 0..<150 {
            let roots = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
                .flatMap { $0.windows }.compactMap { $0.rootViewController?.viewIfLoaded }
            editor = roots.flatMap { $0.subviews }.compactMap { $0 as? WKWebView }.first
            if let editor, editor.url?.scheme == "http", !editor.isLoading { break }
            try await Task.sleep(nanoseconds: 200_000_000)
        }
        let web = try XCTUnwrap(editor)
        let value = try await web.callAsyncJavaScript("""
            const {blank, inks, H} = await import("./engine.mjs");
            const {bytes64, makePDF} = await import("./render.mjs");
            const book = blank();
            book.objects = ["Lecture voltage Ω", "שלום עולם"].map((text, page) => ({
              id:crypto.randomUUID(),frame:[[40,page * H + 50],[320,34]],
              content:{text:{_0:text,_1:inks[0],_2:20}}
            }));
            return bytes64(await makePDF(book, null));
            """, arguments: [:], in: nil, contentWorld: .page)
        let encoded = try XCTUnwrap(value as? String)
        let bytes = try XCTUnwrap(Data(base64Encoded: encoded))
        let document = try XCTUnwrap(PDFDocument(data: bytes))
        XCTAssertEqual(document.pageCount, 2)
        for (index, phrase) in ["Lecture voltage Ω", "שלום עולם"].enumerated() {
            let matches = document.findString(phrase, withOptions: [])
            XCTAssertEqual(matches.count, 1)
            let selection = try XCTUnwrap(matches.first)
            XCTAssertEqual(selection.string, phrase)
            let page = try XCTUnwrap(document.page(at: index))
            XCTAssertTrue(selection.pages.first === page)
            XCTAssertGreaterThan(selection.bounds(for: page).width, 55)
            XCTAssertEqual(selection.bounds(for: page).midY, page.bounds(for: .mediaBox).maxY - 64, accuracy: 5)
        }
    }
}
