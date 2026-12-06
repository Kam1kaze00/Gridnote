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
            book.objects = ["Lecture voltage Ω", "שלום עולם", "מהירות 12 m/s"].map((text, page) => ({
              id:crypto.randomUUID(),frame:[[40,page * H + 50],[320,34]],
              content:{text:{_0:text,_1:inks[0],_2:20}}
            }));
            const {readPDF} = await import("./render.mjs");
            const firefox = await makePDF(book, null, undefined, {firefoxOrder:true});
            const reader = await readPDF(firefox.slice());
            const page = await reader.getPage(3);
            const selected = (await page.getTextContent()).items.map(item => item.str).join("");
            await reader.destroy();
            return {apple:bytes64(await makePDF(book, null)), firefox:bytes64(firefox), selected};

            """, arguments: [:], in: nil, contentWorld: .page)
        let result = try XCTUnwrap(value as? [String: String])
        XCTAssertEqual(result["selected"], "מהירות 12 m/s")
        let firefox = try XCTUnwrap(result["firefox"].flatMap { Data(base64Encoded: $0) })
        let attachment = XCTAttachment(data: firefox, uniformTypeIdentifier: "com.adobe.pdf")
        attachment.name = "Firefox mixed-language PDF"
        attachment.lifetime = .keepAlways
        add(attachment)
        let encoded = try XCTUnwrap(result["apple"])
        let bytes = try XCTUnwrap(Data(base64Encoded: encoded))
        let document = try XCTUnwrap(PDFDocument(data: bytes))
        XCTAssertEqual(document.pageCount, 3)
        for (index, phrase) in ["Lecture voltage Ω", "שלום עולם", "מהירות 12 m/s"].enumerated() {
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
