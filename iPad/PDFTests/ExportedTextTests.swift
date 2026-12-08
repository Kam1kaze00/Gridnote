import PDFKit
import UIKit
import WebKit
import XCTest

final class ExportedTextTests: XCTestCase {
    private func exerciseLines() throws -> [String] {
        let url = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "ipad-pdf-lines", withExtension: "json"))
        return try JSONDecoder().decode([String].self, from: Data(contentsOf: url))
    }

    @MainActor
    func testFindAndCopyInExportedNotebook() async throws {
        // Use the installed app’s offline WKWebView and the same exporter as Share PDF.
        let web = try await loadedNotebookEditor()
        let lines = try exerciseLines()
        let value = try await web.callAsyncJavaScript("""
            const {blank, inks, H} = await import(new URL("./engine.mjs", document.baseURI).href);
            const {bytes64, makePDF, readPDF, pdfTextItems, paintObject} = await import(new URL("./render.mjs", document.baseURI).href);
            const book = blank();
            book.objects = lines.map((text, page) => ({
              id:crypto.randomUUID(),frame:[[40,page * H + 50],[515,34]],
              content:{text:{_0:text,_1:inks[0],_2:20}}
            }));
            const bytes = await makePDF(book, null);
            const reader = await readPDF(bytes.slice());
            const selected = [];
            try {
              for (let i = 3; i <= reader.numPages; i++) {
                const page = await reader.getPage(i);
                selected.push((await pdfTextItems(page)).map(item => item.str).join(""));
              }
            } finally { await reader.destroy(); }
            // The last formula is at the left edge of this right-to-left line.
            // Measure its ink on the notebook canvas independently of PDF selection.
            const ctx = document.createElement("canvas").getContext("2d");
            let formula;
            paintObject(ctx, book.objects.at(-1), undefined, (line, x, top, size) => {
              const text = "t > 3";
              if (!line.endsWith(text)) throw Error("Expected the comparison exercise");
              const width = ctx.measureText(text).width;
              formula = [x + 1, x + width - 1, lines.length * H - top - size / 2];
            });
            return {pdf:bytes64(bytes), selected, formula};
            """, arguments: ["lines": lines], in: nil, contentWorld: .page)
        let result = try XCTUnwrap(value as? [String: Any])
        XCTAssertEqual(result["selected"] as? [String], Array(lines.dropFirst(2)))
        let encoded = try XCTUnwrap(result["pdf"] as? String)
        let bytes = try XCTUnwrap(Data(base64Encoded: encoded))
        let document = try XCTUnwrap(PDFDocument(data: bytes))
        XCTAssertEqual(document.pageCount, lines.count)
        let standard = XCTAttachment(data: bytes, uniformTypeIdentifier: "com.adobe.pdf")
        standard.name = "Shared mixed-language PDF"
        standard.lifetime = .keepAlways
        add(standard)
        let readings = try PDFPageReading.read(document, lines: lines)
        let report = XCTAttachment(data: try JSONEncoder().encode(readings), uniformTypeIdentifier: "public.json")
        report.name = "iPad mixed-language selections"
        report.lifetime = .keepAlways
        add(report)
        let endpoints = try XCTUnwrap(result["formula"] as? [Double])
        XCTAssertEqual(endpoints.count, 3)
        let lastPage = try XCTUnwrap(document.page(at: lines.count - 1))
        if endpoints.count == 3 {
            let start = CGPoint(x: endpoints[0], y: endpoints[2])
            let end = CGPoint(x: endpoints[1], y: endpoints[2])
            XCTAssertEqual(lastPage.selection(from: start, to: end)?.string, "t > 3",
                           "Dragging over the printed formula should select its numbers and sign")
        }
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
        for index in lines.indices {
            let phrase = lines[index]
            XCTAssertEqual(readings[index].selection, phrase)
            let page = try XCTUnwrap(document.page(at: index))
            let selection = try XCTUnwrap(document.findString(phrase, withOptions: []).first {
                $0.pages.first === page
            })
            XCTAssertEqual(selection.string, phrase)
            XCTAssertGreaterThan(selection.bounds(for: page).width, 55)
            XCTAssertEqual(selection.bounds(for: page).midY, page.bounds(for: .mediaBox).maxY - 64, accuracy: 5)
        }
    }

    @MainActor
    func testCopyMixedParagraphOnOnePage() async throws {
        let web = try await loadedNotebookEditor()
        let lines = try exerciseLines()
        let value = try await web.callAsyncJavaScript("""
            const {blank, inks} = await import(new URL("./engine.mjs", document.baseURI).href);
            const {bytes64, makePDF} = await import(new URL("./render.mjs", document.baseURI).href);
            const book = blank();
            book.objects = [{
              id:crypto.randomUUID(), frame:[[40,50],[515,420]],
              content:{text:{_0:lines.join("\\n"),_1:inks[0],_2:20}}
            }];
            return bytes64(await makePDF(book, null));
            """, arguments: ["lines": lines], in: nil, contentWorld: .page)
        let encoded = try XCTUnwrap(value as? String)
        let bytes = try XCTUnwrap(Data(base64Encoded: encoded))
        let document = try XCTUnwrap(PDFDocument(data: bytes))
        XCTAssertEqual(document.pageCount, 1)
        let page = try XCTUnwrap(document.page(at: 0))
        let copied = try XCTUnwrap(page.selection(for: page.bounds(for: .mediaBox))?.string)
        let pdf = XCTAttachment(data: bytes, uniformTypeIdentifier: "com.adobe.pdf")
        pdf.name = "Mixed paragraph on one page"
        pdf.lifetime = .keepAlways
        add(pdf)
        let expected = lines.joined(separator: "\n")
        XCTAssertEqual(page.string, expected)
        XCTAssertEqual(copied, expected)
    }
}
