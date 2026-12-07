import CoreGraphics
import Foundation

// Retain samples that can paint the surviving band, including the cap of a thick
// stroke just outside it. The visible frame clips the outline at the exact page edge.
private func inkOnPages(_ object: NoteObject, top: CGFloat, bottom: CGFloat) -> [NoteObject] {
  guard case .ink(let points, let color) = object.content else { return [] }
  let clip = object.frame.intersection(CGRect(x: object.frame.minX, y: top,
    width: object.frame.width, height: bottom - top))
  guard !clip.isEmpty else { return [] }
  var pieces: [NoteObject] = []
  var run: [InkPoint] = []
  func flush() {
    if let piece = object.inkFragment(run, color: color, id: pieces.isEmpty ? object.id : UUID(), clip: clip) {
      pieces.append(piece)
    }
    run.removeAll(keepingCapacity: true)
  }
  if points.count == 1 { run = points }
  for (a, b) in zip(points, points.dropFirst()) {
    var lo: CGFloat = 0, hi: CGFloat = 1
    for (start, end) in [(a.bounds.maxY - top, b.bounds.maxY - top),
                         (bottom - a.bounds.minY, bottom - b.bounds.minY)] {
      if start < 0 && end < 0 { hi = -1; break }
      if start < 0 { lo = max(lo, start / (start - end)) }
      if end < 0 { hi = min(hi, start / (start - end)) }
    }
    guard hi > lo else { flush(); continue }
    if run.isEmpty { run.append(lo == 0 ? a : a.interpolated(to: b, by: lo)) }
    run.append(hi == 1 ? b : a.interpolated(to: b, by: hi))
    if hi < 1 { flush() }
  }
  flush()
  return pieces
}

// The map lists the old page at each new position. A nil entry is a fresh sheet.
func arrangedPages(_ notebook: Notebook, order: [Int?]) -> Notebook {
  let height = paperSize.height
  let destinations = Dictionary(
    uniqueKeysWithValues: order.enumerated().compactMap { i, old in old.map { ($0, i) } })
  var next = notebook
  next.practiceLinks = notebook.practiceLinks?.compactMap { link in
    guard let source = destinations[link.source], let page = destinations[link.page] else {
      return nil
    }
    var moved = link; moved.source = source; moved.page = page; return moved
  }
  next.minimumPages = max(1, order.count)
  var mapping = order.map { $0.flatMap { notebook.sourceIndex(on: $0) } ?? -1 }
  while mapping.last == -1 { mapping.removeLast() }
  next.sourcePages = mapping.count
  next.sourcePageMap = mapping
  next.pagePaper = Dictionary(
    uniqueKeysWithValues: order.enumerated().compactMap { i, old in
      old.flatMap { notebook.pagePaper?[$0] }.map { (i, $0) }
    })
  next.objects = notebook.objects.flatMap { o -> [NoteObject] in
    let first = max(0, Int(floor(o.frame.minY / height)))
    let last = max(first, pagesThrough(o.frame.maxY) - 1)
    var result: [NoteObject] = []
    var index = first
    while index <= last {
      guard let new = destinations[index] else {
        index += 1
        continue
      }
      let offset = new - index
      var end = index
      while end < last, destinations[end + 1] == end + 1 + offset { end += 1 }
      let top = CGFloat(index) * height
      let bottom = CGFloat(end + 1) * height
      var pieces: [NoteObject]
      if o.frame.minY >= top && o.frame.maxY <= bottom {
        pieces = [o]
      } else if case .ink = o.content {
        pieces = inkOnPages(o, top: top, bottom: bottom)
      } else {
        var piece = o
        piece.layoutFrame = o.layoutFrame ?? o.frame
        piece.frame = CGRect(
          x: o.frame.minX, y: max(o.frame.minY, top), width: o.frame.width,
          height: min(o.frame.maxY, bottom) - max(o.frame.minY, top))
        pieces = piece.frame.height > 0 ? [piece] : []
      }
      for var piece in pieces {
        if !result.isEmpty { piece.id = UUID() }
        result.append(
          offset == 0
            ? piece
            : piece.transformed(from: .zero, offset: CGPoint(x: 0, y: CGFloat(offset) * height)))
      }
      index = end + 1
    }
    return result
  }
  return next
}
