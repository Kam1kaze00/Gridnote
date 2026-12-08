import PDFKit
import UIKit
import WebKit
import XCTest

final class ExportedTextTests: XCTestCase {
    @MainActor
    func testFindAndCopyInExportedNotebook() async throws {
        // Use the installed app’s offline WKWebView and the same exporter as Share PDF.
        let web = try await loadedNotebookEditor()
        let fixture = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "ipad-pdf-lines", withExtension: "json"))
        let lines = try JSONDecoder().decode([String].self, from: Data(contentsOf: fixture))
        let value = try await web.callAsyncJavaScript("""
            const {blank, inks, H} = await import(new URL("./engine.mjs", document.baseURI).href);
            const {bytes64, makePDF, readPDF, pdfTextItems} = await import(new URL("./render.mjs", document.baseURI).href);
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
        let firefoxDocument = try XCTUnwrap(PDFDocument(data: firefox))
        let readings = try ["standard": document, "firefox": firefoxDocument].mapValues {
            try PDFPageReading.read($0, lines: lines)
        }
        let report = XCTAttachment(data: try JSONEncoder().encode(readings), uniformTypeIdentifier: "public.json")
        report.name = "iPad mixed-language selections"
        report.lifetime = .keepAlways
        add(report)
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
            XCTAssertEqual(readings["standard"]?[index].selection, phrase)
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
