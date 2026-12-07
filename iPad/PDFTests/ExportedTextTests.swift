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
        let lines = [
            "Lecture voltage Ω", "שלום עולם", "מהירות 12 m/s",
            "Speed: מהירות 12 m/s at t = 3 s", "בזמן t = 2.5 s המהירות היא −12.5 m/s",
            "מדידה 5–10 m/s²", "שָׁלוֹם 12 m/s", "היחס x < 5 כאשר t > 3"
        ]
        let value = try await web.callAsyncJavaScript("""
            const {blank, inks, H} = await import("./engine.mjs");
            const {bytes64, makePDF, readPDF, pdfTextItems} = await import("./render.mjs");
            const book = blank();
            book.objects = lines.map((text, page) => ({
              id:crypto.randomUUID(),frame:[[40,page * H + 50],[515,34]],
              content:{text:{_0:text,_1:inks[0],_2:20}}
            }));
            const firefox = await makePDF(book, null, undefined, {firefoxOrder:true});
            const reader = await readPDF(firefox.slice());
            const selected = [];
            try {
              for (let i = 3; i <= reader.numPages; i++) {
                const page = await reader.getPage(i);
                selected.push((await pdfTextItems(page)).map(item => item.str).join(""));
              }
            } finally { await reader.destroy(); }
            return {apple:bytes64(await makePDF(book, null)), firefox:bytes64(firefox), selected};
            """, arguments: ["lines": lines], in: nil, contentWorld: .page)
        let result = try XCTUnwrap(value as? [String: Any])
        XCTAssertEqual(result["selected"] as? [String], Array(lines.dropFirst(2)))
        let firefox = try XCTUnwrap((result["firefox"] as? String).flatMap { Data(base64Encoded: $0) })
        let attachment = XCTAttachment(data: firefox, uniformTypeIdentifier: "com.adobe.pdf")
        attachment.name = "Firefox mixed-language PDF"
        attachment.lifetime = .keepAlways
        add(attachment)
        let encoded = try XCTUnwrap(result["apple"] as? String)
        let bytes = try XCTUnwrap(Data(base64Encoded: encoded))
        let document = try XCTUnwrap(PDFDocument(data: bytes))
        XCTAssertEqual(document.pageCount, lines.count)
        let standard = XCTAttachment(data: bytes, uniformTypeIdentifier: "com.adobe.pdf")
        standard.name = "Standard mixed-language PDF"
        standard.lifetime = .keepAlways
        add(standard)
        // On WebKit a directional boundary can have a caret at the far side of
        // the Hebrew word. Export must keep its leading letter with the word.
        let mixed = try XCTUnwrap(document.page(at: 3))
        let word = try XCTUnwrap(document.findString("מהירות", withOptions: []).first {
            $0.pages.first === mixed
        })
        XCTAssertEqual(word.string, "מהירות")
        let wordBounds = word.bounds(for: mixed)
        XCTAssertGreaterThan(wordBounds.width, 35)
        XCTAssertLessThan(wordBounds.width, 85)
        for index in [0, 1, 2, 4, 5, 6] {
            let phrase = lines[index]
            let page = try XCTUnwrap(document.page(at: index))
            let selection = try XCTUnwrap(document.findString(phrase, withOptions: []).first {
                $0.pages.first === page
            })
            XCTAssertEqual(selection.string, phrase)
            XCTAssertGreaterThan(selection.bounds(for: page).width, 55)
            XCTAssertEqual(selection.bounds(for: page).midY, page.bounds(for: .mediaBox).maxY - 64, accuracy: 5)
        }
    }
}
