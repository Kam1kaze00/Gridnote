import AppKit
import UniformTypeIdentifiers
import WebKit

struct ReferencePhoto: Codable, Equatable {
  var id: String
  var name: String
  var png: Data?
  var parent: String?
  var crop: [Int]?
  var turns: Int?
  var zoom: Int?
}
struct ReferenceShelf: Codable, Equatable {
  var items: [ReferencePhoto] = []
  var active: String?
  var open = false
  var multiple: Bool?
  var panelWidth: CGFloat?
  var panelHeight: CGFloat?
  var valid: Bool {
    guard [panelWidth,panelHeight].compactMap({ $0 }).allSatisfy({ $0.isFinite && $0 > 0 }) else { return false }
    var roots = Set<String>()
    var seen = Set<String>()
    for item in items {
      guard !item.id.isEmpty, seen.insert(item.id).inserted, (0...3).contains(item.turns ?? 0),
        (50...250).contains(item.zoom ?? 100)
      else { return false }
      if let parent = item.parent {
        guard roots.contains(parent), item.png == nil, let r = item.crop, r.count == 4,
          r[0] >= 0, r[1] >= 0, r[2] > 0, r[3] > 0
        else { return false }
      } else {
        guard item.png?.isEmpty == false, item.crop == nil else { return false }
        roots.insert(item.id)
      }
    }
    return active.map(seen.contains) ?? true
  }
}

final class ReferenceDivider: NSView {
  static let thickness: CGFloat = 10
  var size: CGFloat = 330
  var limits: ClosedRange<CGFloat> = 200...600
  var resize: ((CGFloat, Bool) -> Void)?
  private var start: (x: CGFloat, size: CGFloat)?
  var isDragging: Bool { start != nil }
  override var acceptsFirstResponder: Bool { true }

  override init(frame: NSRect) {
    super.init(frame: frame)
    toolTip = "Drag to resize Reference photos"
    setAccessibilityElement(true)
    setAccessibilityRole(.splitter)
    setAccessibilityLabel("Resize Reference photos")
    setAccessibilityOrientation(.vertical)
  }
  required init?(coder: NSCoder) { nil }
  override func resetCursorRects() {
    super.resetCursorRects()
    addCursorRect(bounds, cursor: .resizeLeftRight)
  }
  override func draw(_ dirtyRect: NSRect) {
    chromeToolbar.setFill(); bounds.fill()
    (isDragging || window?.firstResponder === self ? appAccent : chromeMuted).setFill()
    NSBezierPath(roundedRect: NSRect(x:bounds.midX - 1.5, y:bounds.midY - 18, width:3, height:36),
                 xRadius:1.5, yRadius:1.5).fill()
  }
  override func mouseDown(with event: NSEvent) {
    window?.makeFirstResponder(self)
    start = (event.locationInWindow.x, size)
    needsDisplay = true
  }
  override func mouseDragged(with event: NSEvent) {
    guard let start else { return }
    resize?(start.size + start.x - event.locationInWindow.x, false)
  }
  override func mouseUp(with event: NSEvent) {
    guard let start else { return }
    self.start = nil
    let final = min(limits.upperBound, max(limits.lowerBound, (start.size + start.x - event.locationInWindow.x).rounded()))
    resize?(final, final != start.size)
    needsDisplay = true
  }
  func cancelDrag() {
    guard let start else { return }
    self.start = nil
    resize?(start.size, false)
    needsDisplay = true
  }
  override func keyDown(with event: NSEvent) {
    let step: CGFloat = event.modifierFlags.contains(.shift) ? 48 : 16
    switch event.keyCode {
    case 123: resize?(size + step, true)
    case 124: resize?(size - step, true)
    case 115: resize?(limits.lowerBound, true)
    case 119: resize?(limits.upperBound, true)
    case 53: cancelDrag(); window?.makeFirstResponder(nil)
    default: super.keyDown(with:event)
    }
  }
  override func accessibilityPerformIncrement() -> Bool { resize?(size + 16,true); return true }
  override func accessibilityPerformDecrement() -> Bool { resize?(size - 16,true); return true }
}

extension NoteObject {
  var uprightFrame: CGRect {
    let full = layoutFrame ?? frame
    guard let angle = rotation, angle != 0, let ratio = rotationAspect else { return full }
    let a = angle * .pi / 180
    let h = full.width / (abs(cos(a)) * ratio + abs(sin(a)))
    let w = h * ratio
    return CGRect(x: full.midX - w / 2, y: full.midY - h / 2, width: w, height: h)
  }
  static func normalAngle(_ value: CGFloat) -> CGFloat {
    let n = value.rounded().truncatingRemainder(dividingBy: 360)
    return n >= 180 ? n - 360 : n < -180 ? n + 360 : n
  }
  func rotated(to value: CGFloat) -> Self {
    let angle = Self.normalAngle(value)
    let prior = rotation ?? 0
    guard angle != prior else { return self }
    var next = self
    next.rotation = angle
    let pivot = CGPoint(x: frame.midX, y: frame.midY)
    var mask: [CGPoint]?
    if layoutFrame != nil || rotationMask != nil {
      let source =
        rotationMask ?? [
          CGPoint(x: frame.minX, y: frame.minY), CGPoint(x: frame.maxX, y: frame.minY),
          CGPoint(x: frame.maxX, y: frame.maxY), CGPoint(x: frame.minX, y: frame.maxY),
        ]
      mask = clippedPolygon(source, to: frame).map {
        rotatePoint($0, around: pivot, degrees: angle - prior)
      }
      guard let mask, mask.count >= 3 else { return self }
    }
    if case .ink(let points, let color) = content {
      let points = points.map { p -> InkPoint in
        var q = p
        q.position = rotatePoint(p.position, around: pivot, degrees: angle - prior)
        return q
      }
      next.content = .ink(points, color)
      next.frame = points.reduce(CGRect.null) { $0.union($1.bounds) }
    } else {
      let f = uprightFrame
      let a = angle * .pi / 180
      let w = abs(cos(a)) * f.width + abs(sin(a)) * f.height
      let h = abs(sin(a)) * f.width + abs(cos(a)) * f.height
      next.rotationAspect = f.width / f.height
      next.layoutFrame = nil
      let origin = rotatePoint(CGPoint(x: f.midX, y: f.midY), around: pivot, degrees: angle - prior)
      next.frame = CGRect(x: origin.x - w / 2, y: origin.y - h / 2, width: w, height: h)
    }
    if let mask {
      let bounds = mask.reduce(CGRect.null) { $0.union(CGRect(origin: $1, size: .zero)) }
      guard bounds.width > 0, bounds.height > 0 else { return self }
      next.rotationMask = mask
      next.layoutFrame = next.frame
      next.frame = bounds
    }
    return next
  }
}
private func clippedPolygon(_ original: [CGPoint], to frame: CGRect) -> [CGPoint] {
  var points = original
  for (axis, edge, sign) in [
    (0, frame.minX, 1.0), (0, frame.maxX, -1.0), (1, frame.minY, 1.0), (1, frame.maxY, -1.0),
  ] {
    guard var a = points.last else { return [] }
    var out: [CGPoint] = []
    for b in points {
      let first = axis == 0 ? a.x : a.y
      let second = axis == 0 ? b.x : b.y
      let inA = (first - edge) * sign >= 0
      let inB = (second - edge) * sign >= 0
      if inA != inB { out.append(a + (b - a) * ((edge - first) / (second - first))) }
      if inB { out.append(b) }
      a = b
    }
    points = out
  }
  return points
}
func rotatePoint(_ p: CGPoint, around c: CGPoint, degrees: CGFloat) -> CGPoint {
  let a = degrees * .pi / 180
  let dx = p.x - c.x
  let dy = p.y - c.y
  return CGPoint(x: c.x + dx * cos(a) - dy * sin(a), y: c.y + dx * sin(a) + dy * cos(a))
}

final class RotationSlider: NSSlider {
  var begin: (() -> Void)?
  var end: (() -> Void)?
  override func mouseDown(with event: NSEvent) {
    begin?()
    super.mouseDown(with: event)
    end?()
  }
}

final class SelectionTurnButton: NSButton {
  var begin: ((NSEvent) -> Void)?
  var move: ((NSEvent) -> Void)?
  var end: ((NSEvent) -> Void)?
  var exact: (() -> Void)?
  override func mouseDown(with event: NSEvent) {
    window?.makeFirstResponder(self)
    begin?(event)
  }
  override func mouseDragged(with event: NSEvent) { move?(event) }
  override func mouseUp(with event: NSEvent) { end?(event) }
  override func accessibilityPerformPress() -> Bool {
    exact?()
    return true
  }
  override func keyDown(with event: NSEvent) {
    if [36, 49, 76].contains(event.keyCode) { exact?() } else { super.keyDown(with: event) }
  }
}

// Only bundled code can send shelf edits. Images are transferred once; edits such as
// moving a row or changing zoom carry metadata and reuse the notebook's image bytes.
final class ReferenceDock: NSView, WKScriptMessageHandler, WKNavigationDelegate {
  weak var canvas: NoteCanvas?
  var visibility: ((Bool) -> Void)?
  private var web: WKWebView?
  private var ready = false
  private var pending: [() -> Void] = []
  private var owner: String { canvas?.notebook.id.uuidString ?? "" }

  func prepare() {
    guard web == nil, let url = Bundle.main.url(forResource: "reference", withExtension: "html")
    else { return }
    let config = WKWebViewConfiguration()
    config.userContentController.add(self, name: "reference")
    let view = WKWebView(frame: bounds, configuration: config)
    view.setValue(false, forKey: "drawsBackground")
    view.autoresizingMask = [.width, .height]
    view.navigationDelegate = self
    addSubview(view)
    web = view
    view.loadFileURL(url, allowingReadAccessTo: url.deletingLastPathComponent())
  }
  func stop() {
    web?.configuration.userContentController.removeScriptMessageHandler(forName: "reference")
  }
  func webView(
    _ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
    decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
  ) {
    decisionHandler(
      action.request.url == Bundle.main.url(forResource: "reference", withExtension: "html")
        ? .allow : .cancel)
  }
  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
    ready = false
    webView.reload()
  }
  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    ready = true
    sync()
    let tasks = pending
    pending.removeAll()
    tasks.forEach { $0() }
  }
  private func execute(
    _ body: String, _ args: [String: Any] = [:], completion: ((Any?) -> Void)? = nil
  ) {
    let id = owner
    let invoke = { [weak self] in
      guard let self, self.owner == id else { return }
      self.web?.callAsyncJavaScript(body, arguments: args, in: nil, in: .page) { result in
        guard self.owner == id else { return }
        switch result {
        case .success(let value): completion?(value)
        case .failure(let e): self.canvas?.reportError?("Reference photos", e)
        }
      }
    }
    prepare()
    if ready { invoke() } else { pending.append(invoke) }
  }
  func sync() {
    guard let canvas, ready else { return }
    let value = canvas.notebook.referenceShelf ?? ReferenceShelf()
    if let data = try? JSONEncoder().encode(value), let json = String(data: data, encoding: .utf8) {
      execute("restoreReference(id, JSON.parse(json))", ["id": owner, "json": json])
    }
  }
  func hasKeyboardFocus(in window: NSWindow?) -> Bool {
    guard !isHidden, let web, let responder = window?.firstResponder as? NSView else {
      return false
    }
    return responder === web || responder.isDescendant(of: web)
  }
  func pastePhotos(from pasteboard: NSPasteboard) -> Bool {
    let urls =
      pasteboard.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true])
      as? [URL] ?? []
    if !urls.isEmpty {
      importURLs(urls)
      return true
    }
    let type = pasteboard.availableType(from: [.png, .tiff])
      ?? pasteboard.types?.first { UTType($0.rawValue)?.conforms(to: .image) == true }
    guard let type, let data = pasteboard.data(forType: type) else {
      return false
    }
    do { pin(try PaperRenderer.importImage(data).data, name: "Pasted photo") } catch {
      canvas?.reportError?("Paste reference photo", error)
    }
    return true
  }
  func copyPhoto() {
    execute("await shelf.copy()")
  }
  func pastePhoto() {
    if let canvas, !pastePhotos(from: canvas.clipboard) {
      execute("shelf.say('Copy a photo first.')")
    }
  }
  private func importURLs(_ urls: [URL]) {
    var entries: [ReferencePhoto] = []
    for url in urls {
      do {
        let data = try PaperRenderer.importImage(Data(contentsOf: url)).data
        entries.append(
          ReferencePhoto(
            id: UUID().uuidString, name: url.deletingPathExtension().lastPathComponent, png: data))
      } catch { canvas?.reportError?("Open reference photo", error) }
    }
    pin(entries)
  }
  func show(_ open: Bool) {
    guard let canvas else { return }
    var s = canvas.notebook.referenceShelf ?? ReferenceShelf()
    s.open = open
    canvas.setReferences(s)
    visibility?(open)
    if open {
      prepare()
      sync()
      if let web { window?.makeFirstResponder(web) }
      execute("document.getElementById('dock').focus({preventScroll:true})")
    } else {
      window?.makeFirstResponder(canvas)
      sync()
    }
  }
  func pin(_ data: Data, name: String) {
    pin([ReferencePhoto(id: UUID().uuidString, name: name, png: data)])
  }
  private func pin(_ entries: [ReferencePhoto]) {
    guard let canvas, let last = entries.last else { return }
    var s = canvas.notebook.referenceShelf ?? ReferenceShelf()
    s.items.append(contentsOf: entries)
    s.active = last.id
    s.open = true
    canvas.setReferences(s)
    visibility?(true)
    prepare()
    sync()
  }
  func clean(_ photo: NoteObject) {
    guard case .image(let data) = photo.content else { return }
    if let original = photo.originalImage {
      canvas?.replacePaper(photo, with: original, restore: true)
      return
    }
    execute("return await GridnoteReferences.clearPaper(png)", ["png": data.base64EncodedString()])
    { [weak self] result in
      if let text = result as? String, let next = Data(base64Encoded: text) {
        self?.canvas?.replacePaper(photo, with: next, restore: false)
      }
    }
  }
  func userContentController(
    _ userContentController: WKUserContentController, didReceive message: WKScriptMessage
  ) {
    guard message.frameInfo.isMainFrame, let m = message.body as? [String: Any],
      let type = m["type"] as? String,
      m["id"] as? String == owner, let canvas
    else { return }
    switch type {
    case "change":
      guard let object = m["value"], let data = try? JSONSerialization.data(withJSONObject: object),
        var state = try? JSONDecoder().decode(ReferenceShelf.self, from: data)
      else { return }
      let old = Dictionary(
        uniqueKeysWithValues: (canvas.notebook.referenceShelf?.items ?? []).map { ($0.id, $0) })
      for i in state.items.indices where state.items[i].parent == nil && state.items[i].png == nil {
        state.items[i].png = old[state.items[i].id]?.png
      }
      // The native divider can move between two messages from the embedded photo viewer.
      state.panelWidth = canvas.notebook.referenceShelf?.panelWidth
      state.panelHeight = canvas.notebook.referenceShelf?.panelHeight
      if state.valid {
        canvas.setReferences(state)
        visibility?(state.open)
        if !state.open { window?.makeFirstResponder(canvas) }
      }
    case "copy":
      guard let png = m["png"] as? String, let data = Data(base64Encoded: png) else { return }
      canvas.clipboard.clearContents()
      let copied = canvas.clipboard.setData(data, forType: .png)
      execute("shelf.say(message)", ["message":copied ? "Copied." : "Could not copy this photo."])
    case "paste":
      pastePhoto()
    case "pick":
      let id = owner
      let panel = NSOpenPanel()
      panel.allowedContentTypes = [.image]
      panel.allowsMultipleSelection = true
      if let window {
        panel.beginSheetModal(for: window) { [weak self] r in
          guard r == .OK, self?.owner == id else { return }
          self?.importURLs(panel.urls)
        }
      }
    case "insert":
      if let str = m["png"] as? String, let data = Data(base64Encoded: str) {
        canvas.addReferenceToPage(data)
      }
    default: break
    }
  }
}

// A tall stack of strokes uses reusable rows and scrolls inside the popover.
final class LayerListController: NSViewController, NSTableViewDataSource, NSTableViewDelegate {
  struct Entry {
    var id: UUID
    var name: String
    var selected: Bool
  }
  var entries: [Entry] = []
  var move: ((UUID, Int) -> Void)?
  private let table = NSTableView()
  override func loadView() {
    let scroll = NSScrollView()
    scroll.hasVerticalScroller = true
    scroll.drawsBackground = false
    let column = NSTableColumn(identifier: NSUserInterfaceItemIdentifier("Layer"))
    column.width = 244
    table.addTableColumn(column)
    table.headerView = nil
    table.rowHeight = 30
    table.backgroundColor = .clear
    table.delegate = self
    table.dataSource = self
    table.columnAutoresizingStyle = .lastColumnOnlyAutoresizingStyle
    table.setAccessibilityLabel("Layer order, front first")
    scroll.documentView = table
    let title = NSTextField(labelWithString: "Layer order · front first")
    title.font = NSFont.systemFont(ofSize: 13, weight: .semibold)
    let stack = NSStackView(views: [title, scroll])
    stack.orientation = .vertical
    stack.alignment = .leading
    stack.edgeInsets = NSEdgeInsets(top: 9, left: 10, bottom: 8, right: 10)
    scroll.widthAnchor.constraint(equalToConstant: 250).isActive = true
    scroll.heightAnchor.constraint(equalToConstant: CGFloat(min(8, max(1, entries.count))) * 32)
      .isActive = true
    view = stack
    preferredContentSize = stack.fittingSize
  }
  func numberOfRows(in tableView: NSTableView) -> Int { entries.count }
  func tableView(_ tableView: NSTableView, shouldSelectRow row: Int) -> Bool { false }
  func tableView(_ tableView: NSTableView, viewFor tableColumn: NSTableColumn?, row: Int) -> NSView?
  {
    let key = NSUserInterfaceItemIdentifier("Layer controls")
    let stack: NSStackView
    if let existing = tableView.makeView(withIdentifier: key, owner: self) as? NSStackView {
      stack = existing
    } else {
      let label = NSTextField(labelWithString: "")
      label.lineBreakMode = .byTruncatingTail
      label.setContentHuggingPriority(.defaultLow, for: .horizontal)
      let buttons = [1, -1].map { direction -> NSButton in
        let b = NSButton(
          title: direction == 1 ? "↑" : "↓", target: self, action: #selector(reorder(_:)))
        b.tag = direction
        b.widthAnchor.constraint(equalToConstant: 32).isActive = true
        return b
      }
      stack = NSStackView(views: [label] + buttons)
      stack.identifier = key
      stack.spacing = 4
    }
    let entry = entries[row]
    let label = stack.arrangedSubviews[0] as! NSTextField
    label.stringValue = entry.name
    label.font = NSFont.systemFont(ofSize: 12, weight: entry.selected ? .semibold : .regular)
    for case let b as NSButton in stack.arrangedSubviews.dropFirst() {
      b.isEnabled = entries.indices.contains(row - b.tag)
      b.setAccessibilityLabel("Move " + entry.name + (b.tag == 1 ? " forward" : " backward"))
    }
    return stack
  }
  @objc private func reorder(_ sender: NSButton) {
    let row = table.row(for: sender)
    let next = row - sender.tag
    guard entries.indices.contains(row), entries.indices.contains(next) else { return }
    move?(entries[row].id, sender.tag)
    entries.swapAt(row, next)
    table.reloadData()
  }
}
