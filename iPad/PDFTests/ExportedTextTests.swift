import PDFKit
import UIKit
import WebKit
import XCTest

final class ExportedTextTests: XCTestCase {
    @MainActor
    private func notebookEditor() async throws -> WKWebView {
        // Use the installed app’s offline WKWebView and the same exporter as Share PDF.
        var editor: WKWebView?
        for _ in 0..<150 {
            let roots = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
                .flatMap { $0.windows }.compactMap { $0.rootViewController?.viewIfLoaded }
            editor = roots.flatMap { $0.subviews }.compactMap { $0 as? WKWebView }.first
            if let editor, editor.url?.scheme == "http", !editor.isLoading { break }
            try await Task.sleep(nanoseconds: 200_000_000)
        }
        return try XCTUnwrap(editor)
    }

    @MainActor
    func testFindAndCopyInExportedNotebook() async throws {
        let web = try await notebookEditor()
        let value = try await web.callAsyncJavaScript("""
            const {blank, inks, H} = await import("./engine.mjs");
            const {bytes64, makePDF, readPDF, pdfTextItems} = await import("./render.mjs");
            const book = blank();
            book.objects = ["Lecture voltage Ω", "שלום עולם", "מהירות 12 m/s"].map((text, page) => ({
              id:crypto.randomUUID(),frame:[[40,page * H + 50],[320,34]],
              content:{text:{_0:text,_1:inks[0],_2:20}}
            }));
            const firefox = await makePDF(book, null, undefined, {firefoxOrder:true});
            const reader = await readPDF(firefox.slice());
            const page = await reader.getPage(3);
            const selected = (await pdfTextItems(page)).map(item => item.str).join("");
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

    @MainActor
    func testSameMixedLanguagePDFInBothReaders() async throws {
        let lines = [
            "מהירות 12 m/s",
            "Speed: מהירות 12 m/s at t = 3 s",
            "בזמן t = 2.5 s המהירות היא −12.5 m/s",
            "מדידה 5–10 m/s²",
            "שָׁלוֹם 12 m/s",
            "היחס x < 5 כאשר t > 3",
        ]
        let web = try await notebookEditor()
        let result = try await web.callAsyncJavaScript("""
            const {blank, inks, H} = await import("./engine.mjs");
            const {bytes64, makePDF, readPDF, pdfTextItems} = await import("./render.mjs");
            const book = blank();
            book.objects = lines.map((text, i) => ({
              id:crypto.randomUUID(), frame:[[40,i*H+50],[520,40]],
              content:{text:{_0:text,_1:inks[0],_2:18}}
            }));
            const bytes = await makePDF(book, null);
            const reader = await readPDF(bytes.slice());
            try {
              const strings = [];
              for (let i=1; i<=reader.numPages; i++) {
                const page = await reader.getPage(i);
                strings.push((await pdfTextItems(page)).map(item => item.str).join(""));
              }
              return {file:bytes64(bytes), strings};
            } finally { await reader.destroy(); }
            """, arguments: ["lines": lines], in: nil, contentWorld: .page)
        let payload = try XCTUnwrap(result as? [String: Any])
        let bytes = try XCTUnwrap((payload["file"] as? String).flatMap { Data(base64Encoded: $0) })
        let attachment = XCTAttachment(data: bytes, uniformTypeIdentifier: "com.adobe.pdf")
        attachment.name = "Same PDF for both readers"
        attachment.lifetime = .keepAlways
        add(attachment)
        let strings = try XCTUnwrap(payload["strings"] as? [String])
        let pdf = try XCTUnwrap(PDFDocument(data: bytes))
        XCTAssertEqual(strings.count, lines.count)
        XCTAssertEqual(pdf.pageCount, lines.count)
        for (i, expected) in lines.enumerated() {
            let page = try XCTUnwrap(pdf.page(at: i))
            XCTAssertEqual(strings[i], expected, "Browser text on page \(i + 1)")
            let selected = page.selection(for: page.bounds(for: .mediaBox))
            XCTAssertEqual(selected?.string, expected, "Apple text on page \(i + 1)")
            XCTAssertTrue(pdf.findString(expected, withOptions: []).contains { $0.pages.first === page })
        }
    }
}
