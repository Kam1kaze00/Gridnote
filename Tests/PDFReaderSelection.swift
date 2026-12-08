import Foundation
import PDFKit

// Inspect the same geometry a user selects on the page. Looking up the expected
// phrase first would hide extra characters before and after that phrase.
struct PageReading: Encodable {
    let selection: String
    let foundOnPage: Bool
}

let args = CommandLine.arguments
guard args.count == 3, let document = PDFDocument(url: URL(fileURLWithPath: args[1])) else {
    throw NSError(domain: "PDF reader test", code: 1, userInfo: [NSLocalizedDescriptionKey: "Could not open the test PDF"])
}
let expected = try JSONDecoder().decode([String].self, from: Data(contentsOf: URL(fileURLWithPath: args[2])))
guard document.pageCount == expected.count else {
    throw NSError(domain: "PDF reader test", code: 2, userInfo: [NSLocalizedDescriptionKey: "Expected one PDF page per exercise line"])
}
let readings = try expected.enumerated().map { index, line -> PageReading in
    guard let page = document.page(at: index) else {
        throw NSError(domain: "PDF reader test", code: 3, userInfo: [NSLocalizedDescriptionKey: "Missing page \(index + 1)"])
    }
    let selection = page.selection(for: page.bounds(for: .mediaBox))
    let found = document.findString(line, withOptions: []).contains {
        $0.pages.first === page && $0.string == line && !$0.bounds(for: page).isEmpty
    }
    return PageReading(selection: selection?.string ?? "", foundOnPage: found)
}
FileHandle.standardOutput.write(try JSONEncoder().encode(readings))
