import AppKit
import CoreText
import JavaScriptCore

/// Paint shaped text as vector outlines, so the PDF has one selectable copy of each line.
private final class OutlineTextLayout: NSLayoutManager {
  override func showCGGlyphs(_ glyphs: UnsafePointer<CGGlyph>, positions: UnsafePointer<CGPoint>,
                             count: Int, font: NSFont, textMatrix: CGAffineTransform,
                             attributes: [NSAttributedString.Key: Any], in context: CGContext) {
    context.saveGState()
    defer { context.restoreGState() }
    context.setFillColor((attributes[.foregroundColor] as? NSColor ?? .textColor).cgColor)
    for i in 0..<count {
      var transform = textMatrix
      transform.tx += positions[i].x
      transform.ty += positions[i].y
      if let path = CTFontCreatePathForGlyph(font as CTFont, glyphs[i], &transform) {
        context.addPath(path)
        context.fillPath()
      } else if CTFontGetSymbolicTraits(font as CTFont).contains(.traitColorGlyphs) {
        // Color emoji do not have scalable monochrome outlines.
        let size = font.pointSize
        let imageBounds = CGRect(x: -size, y: -size, width: size * 3, height: size * 3).integral
        let scale: CGFloat = 3
        guard let bitmap = CGContext(data: nil, width: Int(imageBounds.width * scale),
          height: Int(imageBounds.height * scale), bitsPerComponent: 8, bytesPerRow: 0,
          space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
        else { continue }
        bitmap.scaleBy(x: scale, y: scale)
        var glyph = glyphs[i], origin = CGPoint(x: -imageBounds.minX, y: -imageBounds.minY)
        CTFontDrawGlyphs(font as CTFont, &glyph, &origin, 1, bitmap)
        if let image = bitmap.makeImage() {
          context.saveGState(); context.concatenate(transform)
          context.draw(image, in: imageBounds); context.restoreGState()
        }
      }
    }
  }
}

final class PDFTextExport {
  private var records: [[String: Any]] = []
  var page = 0
  private var clipFrame = CGRect.zero
  private var pageTop: CGFloat = 0
  private var mask: CGPath?

  func clip(to object: NoteObject, pageTop: CGFloat) {
    self.pageTop = pageTop
    clipFrame = object.frame
    mask = object.rotationMask.map { points in
      let path = CGMutablePath()
      path.addLines(between: points)
      path.closeSubpath()
      return path
    }
  }

  private func visible(_ point: CGPoint, context: CGContext) -> Bool {
    let pdf = point.applying(context.ctm)
    let notebookPoint = CGPoint(x: pdf.x, y: pageTop + paperSize.height - pdf.y)
    return pdf.y > 0 && pdf.y <= paperSize.height && pdf.x >= 0 && pdf.x < paperSize.width &&
      clipFrame.contains(notebookPoint) && (mask?.contains(notebookPoint) ?? true) &&
      context.boundingBoxOfClipPath.contains(point)
  }

  func draw(_ string: NSAttributedString, in bounds: CGRect, context: CGContext) {
    // Quartz already writes ordinary Latin text with correct selection bounds.
    guard string.string.range(of: #"[\p{Hebrew}\p{Arabic}]"#, options: .regularExpression) != nil else {
      string.draw(with: bounds, options: [.usesLineFragmentOrigin, .usesFontLeading])
      return
    }
    let storage = NSTextStorage(attributedString: string), layout = OutlineTextLayout()
    let container = NSTextContainer(size: bounds.size)
    container.lineFragmentPadding = 0
    layout.addTextContainer(container)
    storage.addLayoutManager(layout)
    layout.ensureLayout(for: container)
    let all = layout.glyphRange(for: container)
    context.saveGState()
    defer { context.restoreGState() }
    context.clip(to: bounds)
    layout.drawBackground(forGlyphRange: all, at: bounds.origin)
    layout.drawGlyphs(forGlyphRange: all, at: bounds.origin)
    let transform = context.ctm
    var continuation = false
    layout.enumerateLineFragments(forGlyphRange: all) { fragment, used, _, line, _ in
      let range = layout.characterRange(forGlyphRange: line, actualGlyphRange: nil)
      let original = string.attributedSubstring(from: range)
      let shaped = CTLineCreateWithAttributedString(original)
      let baseline = bounds.minY + fragment.minY + layout.location(forGlyphAt: line.location).y
      let ns = original.string as NSString
      var positions: [Int: CGRect] = [:]
      for run in CTLineGetGlyphRuns(shaped) as! [CTRun] {
        let count = CTRunGetGlyphCount(run)
        var indices = [CFIndex](repeating: 0, count: count)
        var origins = [CGPoint](repeating: .zero, count: count)
        var advances = [CGSize](repeating: .zero, count: count)
        CTRunGetStringIndices(run, CFRange(), &indices)
        CTRunGetPositions(run, CFRange(), &origins)
        CTRunGetAdvances(run, CFRange(), &advances)
        for i in indices.indices where indices[i] < ns.length {
          let part = ns.rangeOfComposedCharacterSequence(at: indices[i])
          let box = CGRect(x: used.minX + origins[i].x, y: 0, width: advances[i].width, height: 1)
          positions[part.location] = (positions[part.location] ?? .null).union(box)
        }
      }
      var glyphs: [[String: Any]] = []
      let starts = positions.keys.sorted()
      for (i, start) in starts.enumerated() {
        let end = i + 1 < starts.count ? starts[i + 1] : ns.length
        let text = ns.substring(with: NSRange(location: start, length: end - start))
          .trimmingCharacters(in: .newlines)
        guard !text.isEmpty, let rect = positions[start] else { continue }
        let point = CGPoint(x: bounds.minX + rect.midX, y: bounds.minY + used.midY)
        if self.visible(point, context: context) {
          glyphs.append(["text":text, "index":i, "left":rect.minX, "width":rect.width])
        }
      }
      guard !glyphs.isEmpty, let font = string.attribute(.font, at: range.location,
          effectiveRange: nil) as? NSFont else { return }
      let origin = CGPoint(x: bounds.minX, y: baseline).applying(transform)
      self.records.append(["page": self.page, "glyphs": glyphs, "size": font.pointSize,
        "a": transform.a, "b": -transform.b, "c": transform.c, "d": -transform.d,
        "x": origin.x, "y": origin.y, "continuation": continuation && used.minX > 0.5 && abs(used.maxX - bounds.width) < 1])
      continuation = true
    }
  }

  func finish(_ original: Data) throws -> Data {
    guard !records.isEmpty else { return original }
    guard let js = JSContext() else { throw CocoaError(.fileWriteUnknown) }
    func resource(_ name: String, _ ext: String) throws -> URL {
      guard let url = Bundle.main.url(forResource: name, withExtension: ext)
      else { throw CocoaError(.fileNoSuchFile, userInfo: [NSFilePathErrorKey: name + "." + ext]) }
      return url
    }
    for name in ["pdf-lib", "pdf-encoding"] {
      let url = try resource(name, "js")
      js.evaluateScript(try String(contentsOf: url, encoding: .utf8), withSourceURL: url)
    }
    let font = try Data(contentsOf: resource("pdf-text", "ttf"))
    js.setObject(original.base64EncodedString(), forKeyedSubscript: "inputPDF" as NSString)
    js.setObject(font.base64EncodedString(), forKeyedSubscript: "fontData" as NSString)
    js.setObject(records, forKeyedSubscript: "lines" as NSString)
    js.evaluateScript("""
      (async () => {
        const doc = await PDFLib.PDFDocument.load(inputPDF, {updateMetadata:false, parseSpeed:Infinity});
        const encoding = GridnotePDFEncoding(PDFLib, doc, () => PDFLib.decodeFromBase64(fontData));
        for (const line of lines) {
          const page = doc.getPage(line.page);
          encoding.writeLogicalLine(page, line.glyphs, 0, 0, line.size, {
            a:line.a, b:line.b, c:line.c, d:line.d, tx:line.x, ty:0, pageTop:line.y - page.getHeight(), continuation:line.continuation
          });
        }
        await encoding.embed();
        globalThis.finishedPDF = await doc.saveAsBase64({objectsPerTick:Infinity, updateFieldAppearances:false});
      })().catch(e => { globalThis.pdfError = String(e); });
    """)
    guard let result = js.objectForKeyedSubscript("finishedPDF")?.toObject() as? String,
          let data = Data(base64Encoded: result) else {
      let reason = js.objectForKeyedSubscript("pdfError")?.toObject() as? String ?? js.exception?.toString()
      throw CocoaError(.fileWriteUnknown, userInfo: [NSLocalizedDescriptionKey: reason ?? "Could not encode the PDF text."])
    }
    return data
  }
}
