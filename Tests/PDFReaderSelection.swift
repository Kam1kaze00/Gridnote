import Foundation
import PDFKit

// Inspect the same geometry a user selects on the page. Looking up the expected
// phrase first would hide extra characters before and after that phrase.
struct PDFPageReading: Encodable {
    let selection: String
    let foundOnPage: Bool

    static func read(_ document: PDFDocument, lines: [String]) throws -> [Self] {
        guard document.pageCount == lines.count else {
            throw failure("Expected one PDF page per exercise line")
        }
        return try lines.enumerated().map { index, line in
            guard let page = document.page(at: index) else { throw failure("Missing page \(index + 1)") }
            let selection = page.selection(for: page.bounds(for: .mediaBox))
            let found = document.findString(line, withOptions: []).contains {
                $0.pages.first === page && $0.string == line && !$0.bounds(for: page).isEmpty
            }
            return Self(selection: selection?.string ?? "", foundOnPage: found)
        }
    }

    static func failure(_ message: String) -> NSError {
        NSError(domain: "PDF reader test", code: 1, userInfo: [NSLocalizedDescriptionKey: message])
    }
}

#if GRIDNOTE_PDF_READER_CLI
@main
enum PDFReaderCLI {
    static func main() throws {
        let args = CommandLine.arguments
        guard args.count == 3, let document = PDFDocument(url: URL(fileURLWithPath: args[1])) else {
            throw PDFPageReading.failure("Could not open the test PDF")
        }
        let lines = try JSONDecoder().decode([String].self, from: Data(contentsOf: URL(fileURLWithPath: args[2])))
        let readings = try PDFPageReading.read(document, lines: lines)
        FileHandle.standardOutput.write(try JSONEncoder().encode(readings))
    }
}
#endif
