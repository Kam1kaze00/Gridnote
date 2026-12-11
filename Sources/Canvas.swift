import AppKit

struct FavoritePen: Codable, Equatable {
  let tip: String
  let width: Double
  let color: Int
  let finish: String
  var label: String {
    "\(InkColor.colors[color].0) \(tip.lowercased()) · \(String(format: "%.1f", width)) pt"
  }
  static let initial = [
    FavoritePen(tip: "Pen", width: 1.8, color: 0, finish: "Inked"),
    FavoritePen(tip: "Fineliner", width: 1, color: 2, finish: "Inked"),
    FavoritePen(tip: "Brush", width: 3.4, color: 3, finish: "Inked"),
  ]
}
enum WritingTip: String, CaseIterable {
  case pen = "Pen", brush = "Brush", fineliner = "Fineliner", fountain = "Fountain", pencil = "Pencil"

  var defaultWidth: Double {
    switch self {
    case .fountain: return 2.0
    case .pencil: return 2.1
    case .pen: return 1.5
    case .brush: return 2
    case .fineliner: return 0.9
    }
  }
}

struct WritingStyle {
  let tip: WritingTip
  let width: Double
  let usesPressure: Bool
  let exponent: Double
  var finish: BrushFinish = .inked
  var seed: Int? = nil

  var recordsBristles: Bool { tip == .brush && finish == .dry }
  var isWriter = true
  var inkNib: InkNib? {
    guard isWriter else { return nil }
    return InkNib(tip: tip.rawValue, width: width, finish: tip == .brush ? finish : nil,
      seed: recordsBristles ? seed : nil, materialVersion: 2)
  }
  func radius(at force: Double?) -> CGFloat {
    guard usesPressure, tip != .fineliner, let force, force.isFinite else { return width / 2 }
    let level = pow(min(1, max(0, force)), exponent)
    let weight: Double
    switch tip {
    case .pen: weight = 0.74 + 0.36 * level * (0.72 + 0.28 * level)
    case .fountain: weight = 1.82 + 0.5 * level
    case .pencil: weight = 0.64 + 0.55 * level
    case .brush: weight = 0.18 + (finish == .dry ? 2.92 : 2.78) * pow(level, 1.46)
    case .fineliner: weight = 1
    }
    return width * weight / 2
  }

  func sampledRadius(force: Double?, previous: CGFloat?, distance: CGFloat, elapsed: Double,
                     lift: Bool, stylus: Bool, crossTilt: CGFloat = 0) -> CGFloat {
    guard usesPressure, tip != .fineliner else { return width / 2 }
    if lift, let previous {
      guard tip == .brush, distance >= 0.12 else { return previous }
      return max(radius(at: 0), previous * exp(-distance / max(1, CGFloat(width))))
    }
    let dt = max(0.001, elapsed)
    var contact = force
    if contact == nil && tip != .pen && !stylus {
      // A mouse has no load sensor. A slow pull spreads the brush, a flick narrows it.
      let speed = Double(distance) / dt
      contact = previous == nil ? 0.42 : 0.22 + 0.54 / (1 + speed / 230)
    }
    // A rolling ball deposits a little more ink on a slow line. Without a load
    // sensor, use a normal writing load rather than switching to solid felt ink.
    if tip == .pen {
      let speed = Double(distance) / dt
      let load = contact ?? (stylus ? nil : 0.62)
      if let load {
        let dwell = previous == nil ? 0 : 0.13 * (1 / (1 + speed / 180) - 0.40)
        contact = min(1, max(0, load + dwell))
      }
    }
    guard let contact else { return previous ?? width / 2 }
    let tiltGain: CGFloat = tip == .brush ? 0.65 : tip == .pencil ? 1.5 : 0
    let spread = 1 + tiltGain * min(1, abs(crossTilt)) * contact
    let target = radius(at: contact) * spread
    guard let previous else { return target }
    let response = tip == .brush ? (target > previous ? 0.014 : 0.010) : 0.025
    let contactLength = width * (tip == .brush ? 0.85 : 0.48)
    return target + (previous - target) * CGFloat(exp(-dt / response - distance / contactLength))
  }
  func fittedInk(_ raw: [InkPoint], smoothing: CGFloat, times: [TimeInterval] = [],
                 starts: Bool = true, lifted: Bool = false, marker: Bool = false) -> [InkPoint] {
    var points = smoothedInk(raw, amount: smoothing, times: times, technical: tip == .fineliner && !marker)
    guard tip == .brush, usesPressure, points.count >= 2 else { return points }
    if starts { taper(&points, fromStart: true) }
    if lifted { taper(&points, fromStart: false) }
    return points
  }

  // Work in paper distance so a sparse pair of samples and a high-rate tablet
  // have the same pointed tip. A tap keeps its full contact patch.
  private func taper(_ points: inout [InkPoint], fromStart: Bool) {
    let step = fromStart ? 1 : -1
    let first = fromStart ? 0 : points.count - 1
    let limit = width * (fromStart ? 1.25 : 2.2)
    var index = first, run: CGFloat = 0
    while points.indices.contains(index + step), run < 3 * limit {
      run += points[index].position.distance(to: points[index + step].position)
      index += step
    }
    guard run > 0.6 * width else { return }
    let span = min(limit, run / 3)
    let strength = min(1, (run / width - 0.6) / 1.5)
    var distance: CGFloat = 0
    index = first
    var traveled: [CGFloat] = [0]
    while points.indices.contains(index + step) {
      let next = index + step, a = points[index], b = points[next]
      let segment = a.position.distance(to: b.position)
      if distance + segment >= span {
        let t = (span - distance) / max(0.000001, segment)
        let shoulder = a.interpolated(to: b, by: t)
        let endRadius = shoulder.radius * (1 - strength * (fromStart ? 0.72 : 0.92))
        for (offset, d) in traveled.enumerated() {
          let n = first + step * offset
          let cap = endRadius + (shoulder.radius - endRadius) * d / span
          points[n].radius = min(points[n].radius, max(0.035 * width, cap))
        }
        if t > 0.001 && t < 0.999 { points.insert(shoulder, at: max(index, next)) }
        break
      }
      distance += segment
      traveled.append(distance)
      index = next
    }
  }

}

final class PenPreferences {
  private let defaults: UserDefaults
  init(defaults: UserDefaults = .standard) {
    self.defaults = defaults
    // Discard retired interface preferences without resetting pen or device tuning.
    for key in ["StudyMajor", "NotebookAppearance", "CartoonAppearance"]
    where defaults.object(forKey: key) != nil { defaults.removeObject(forKey: key) }
    applyPendingTuning()
  }

  private var connection = InputDevice.connected()
  var device: InputDevice { connection.profile }
  var deviceDescription: String {
    connection.name.map { $0 + " · Detected" } ?? "Ready for pen or mouse"
  }
  func detectDevice(vendor: Int? = nil) {
    connection = InputDevice.connected(vendor: vendor)
    applyPendingTuning()
  }
  func recognizeTabletPoint() {
    if device == .mouse {
      connection = (.other, "Active pen")
      applyPendingTuning()
    }
  }
  private func setTuning(_ key: String, _ setting: Any) {
    defaults.set(setting, forKey: deviceKey(key))
    if device == .mouse {
      var pending = defaults.dictionary(forKey: "PendingWriterTuning") ?? [:]
      pending[key] = setting
      defaults.set(pending, forKey: "PendingWriterTuning")
    }
  }
  private func applyPendingTuning() {
    guard device.pressure, let pending = defaults.dictionary(forKey: "PendingWriterTuning") else { return }
    for (key, setting) in pending { defaults.set(setting, forKey: deviceKey(key)) }
    defaults.removeObject(forKey: "PendingWriterTuning")
  }
  private func deviceKey(_ key: String) -> String { "Device." + device.rawValue + "." + key }
  private func deviceValue(_ key: String, fallback: Double, range: ClosedRange<Double>) -> Double {
    let legacy = device == .wacom ? value(key, fallback: fallback, range: range) : fallback
    return value(deviceKey(key), fallback: legacy, range: range)
  }
  private func value(_ key: String, fallback: Double, range: ClosedRange<Double>) -> Double {
    guard let number = defaults.object(forKey: key) as? Double, number.isFinite else {
      return fallback
    }
    return min(range.upperBound, max(range.lowerBound, number))
  }

  var smoothing: Double {
    get { deviceValue("Smoothing", fallback: device == .mouse ? 0.65 : 0.48, range: 0...1) }
    set { setTuning("Smoothing", newValue) }
  }
  func toolAppearance(_ tool: NoteTool) -> (name: String, symbol: String) {
    switch tool {
    case .brush:
      let symbol: String
      switch nib {
      case .pen: symbol = "pencil.tip"
      case .brush: symbol = "paintbrush.pointed"
      case .fineliner: symbol = "pencil.line"
      case .fountain: symbol = "fountainpen.tip"
      case .pencil: symbol = "pencil"
      }
      return (nib.rawValue, symbol)
    case .selector:
      return (selectionMode.rawValue, [.tap: "cursorarrow", .box: "rectangle.dashed", .lasso: "lasso"][selectionMode]!)
    case .eraser:
      return (eraseMode.rawValue, [.regular: "eraser", .stroke: "eraser.fill", .box: "square.dashed", .lasso: "lasso"][eraseMode]!)
    case .text:
      if code { return ("Code", "chevron.left.forwardslash.chevron.right") }
      return ("Text", [.natural: "textformat", .left: "text.alignleft", .center: "text.aligncenter", .right: "text.alignright"][textAlignment]!)
    case .insertSpace: return ("Drag down between lines", "arrow.up.and.down.text.horizontal")
    case .marker: return ("Highlighter", "highlighter")
    case .shapes:
      return (shape.rawValue, [.line: "line.diagonal", .arrow: "arrow.up.right", .rectangle: "rectangle", .ellipse: "oval", .axes: "chart.xyaxis.line"][shape]!)
    case .table: return (tableHeader ? "Table with header" : "Table", tableHeader ? "rectangle.topthird.inset.filled" : "tablecells")
    }
  }

  private var legacyTip: WritingTip {
    WritingTip(rawValue: defaults.string(forKey: deviceKey("Nib")) ?? "") ?? .brush
  }
  var favoritePens: [FavoritePen] {
    guard let data = defaults.data(forKey: "FavoritePens"),
      let pens = try? JSONDecoder().decode([FavoritePen].self, from: data),
      pens.count == 3,
      pens.allSatisfy({
        WritingTip(rawValue: $0.tip) != nil && (0.7...6).contains($0.width)
          && InkColor.colors.indices.contains($0.color)
      })
    else { return FavoritePen.initial }
    return pens
  }
  var currentPen: FavoritePen {
    FavoritePen(
      tip: nib.rawValue, width: width, color: colorIndex,
      finish: nib == .brush ? brushFinish.rawValue : "Inked")
  }
  func saveFavorite() {
    let list = Array(([currentPen] + favoritePens.filter { $0 != currentPen }).prefix(3))
    if let data = try? JSONEncoder().encode(list) { defaults.set(data, forKey: "FavoritePens") }
  }
  func useFavorite(_ index: Int) {
    let pens = favoritePens
    guard pens.indices.contains(index), let tip = WritingTip(rawValue: pens[index].tip) else {
      return
    }
    let pen = pens[index]; nib = tip; width = pen.width; colorIndex = pen.color
    if let finish = BrushFinish(rawValue: pen.finish) { brushFinish = finish }
  }
  var nib: WritingTip {
    get {
      let saved = defaults.string(forKey: "WritingTip") ?? defaults.string(forKey: deviceKey("Nib"))
      return saved == "Gel" ? .pen : WritingTip(rawValue: saved ?? "") ?? .brush
    }
    set { defaults.set(newValue.rawValue, forKey: "WritingTip") }
  }
  var usePressure: Bool {
    get { defaults.object(forKey: deviceKey("UsePressure")) as? Bool ?? true }
    set { setTuning("UsePressure", newValue) }
  }
  var brushFinish: BrushFinish {
    get { BrushFinish(rawValue: defaults.string(forKey: "BrushFinish") ?? "") ?? .inked }
    set { defaults.set(newValue.rawValue, forKey: "BrushFinish") }
  }
  var penFlow: Double {
    get { value("PenFlow", fallback: 1, range: 0.25...1) }
    set { defaults.set(newValue, forKey: "PenFlow") }
  }
  var writingStyle: WritingStyle {
    WritingStyle(
      tip: nib, width: width, usesPressure: usePressure, exponent: pressure, finish: brushFinish)
  }
  func restore(_ tool: NoteTool? = nil) {
    let scoped: [NoteTool: [String]] = [
      .brush: ["Nib", "UsePressure", "BrushWidth", "Smoothing", "Pressure"],
      .eraser: ["EraserDiameter"],
    ]
    let common: [NoteTool: [String]] = [
      .brush: [
        "FavoritePens", "InkColor", "WritingTip", "BrushFinish", "PenFlow", "PendingWriterTuning",
        "Width.Gel",
      ] + WritingTip.allCases.map { "Width." + $0.rawValue },
      .selector: ["SelectionMode", "SelectionMask", "AlignmentGuides"],
      .eraser: ["EraseMode"],
      .text: ["TextSize", "TextAlignment", "TextColor", "CodeBlocks", "TextTraits"],
      .marker: ["MarkerWidth", "MarkerOpacity", "MarkerColor"],
      .shapes: ["ShapeWidth", "Shape", "ConstrainShape"],
      .table: [
        "TableRows", "TableColumns", "TableHeader", "TableWidth", "TableHeight", "TableTextFormat",
      ]
    ]
    let profiles = tool == nil ? InputDevice.allCases : [device]
    for t in tool.map({ [$0] }) ?? NoteTool.allCases {
      for k in common[t] ?? [] { defaults.removeObject(forKey: k) }
      for k in scoped[t] ?? [] {
        if profiles.contains(.wacom) { defaults.removeObject(forKey: k) }
        for profile in profiles {
          defaults.removeObject(forKey: "Device." + profile.rawValue + "." + k)
        }
      }
    }
    if tool == nil {
      for profile in profiles {
        defaults.removeObject(forKey: "Device." + profile.rawValue + ".PenScrollSpeed")
      }
      defaults.removeObject(forKey: "PenScrollSpeed")
      defaults.removeObject(forKey: "PaletteVisible")
    }
  }
  var pressure: Double {
    get { deviceValue("Pressure", fallback: 1, range: 0.50...2) }
    set { setTuning("Pressure", newValue) }
  }
  var width: Double {
    get {
      let tip = nib
      let fallback =
        tip == legacyTip
        ? deviceValue("BrushWidth", fallback: tip.defaultWidth, range: 0.7...6) : tip.defaultWidth
      return value("Width." + tip.rawValue, fallback: fallback, range: 0.7...6)
    }
    set { defaults.set(newValue, forKey: "Width." + nib.rawValue) }
  }
  var scrollSpeed: Double {
    get { deviceValue("PenScrollSpeed", fallback: 0.30, range: 0.12...0.65) }
    set { defaults.set(newValue, forKey: deviceKey("PenScrollSpeed")) }
  }
  var colorIndex: Int {
    get { min(InkColor.colors.count - 1, max(0, defaults.integer(forKey: "InkColor"))) }
    set { defaults.set(newValue, forKey: "InkColor") }
  }
  var textSize: Double {
    get { value("TextSize", fallback: 14, range: 8...36) }
    set { defaults.set(newValue, forKey: "TextSize") }
  }
  var eraserDiameter: Double {
    get { deviceValue("EraserDiameter", fallback: 18, range: 6...36) }
    set { defaults.set(newValue, forKey: deviceKey("EraserDiameter")) }
  }
  var textAlignment: TypeAlignment {
    get { TypeAlignment(rawValue: defaults.string(forKey: "TextAlignment") ?? "") ?? .natural }
    set { defaults.set(newValue.rawValue, forKey: "TextAlignment") }
  }
  var textColor: Int {
    get { min(InkColor.colors.count - 1, max(0, defaults.integer(forKey: "TextColor"))) }
    set { defaults.set(newValue, forKey: "TextColor") }
  }
  var labelFormat: NotebookTextFormat {
    get {
      .init(
        size: textSize, color: InkColor.colors[textColor].1, alignment: textAlignment,
        traits: defaults.integer(forKey: "TextTraits"))
    }
    set {
      textSize = newValue.size
      textAlignment = newValue.alignment
      if let i = InkColor.colors.firstIndex(where: { $0.1 == newValue.color }) { textColor = i }
      defaults.set(newValue.traits, forKey: "TextTraits")
    }
  }
  var tableFormat: NotebookTextFormat {
    get {
      if let data = defaults.data(forKey: "TableTextFormat"),
        let format = try? JSONDecoder().decode(NotebookTextFormat.self, from: data)
      {
        return format
      }
      return .init(size: 11)
    }
    set { defaults.set(try? JSONEncoder().encode(newValue), forKey: "TableTextFormat") }
  }
  var eraseMode: EraseMode {
    get { EraseMode(rawValue: defaults.string(forKey: "EraseMode") ?? "") ?? .stroke }
    set { defaults.set(newValue.rawValue, forKey: "EraseMode") }
  }
  var selectionMask: Int {
    get { defaults.object(forKey: "SelectionMask") as? Int ?? 7 }
    set { defaults.set(newValue, forKey: "SelectionMask") }
  }
  var selectionMode: SelectMode {
    get { SelectMode(rawValue: defaults.string(forKey: "SelectionMode") ?? "") ?? .tap }
    set { defaults.set(newValue.rawValue, forKey: "SelectionMode") }
  }
  var markerWidth: Double {
    get { value("MarkerWidth", fallback: 11, range: 3...24) }
    set { defaults.set(newValue, forKey: "MarkerWidth") }
  }
  var markerOpacity: Double {
    get { value("MarkerOpacity", fallback: 0.38, range: 0.12...0.75) }
    set { defaults.set(newValue, forKey: "MarkerOpacity") }
  }
  var markerIndex: Int {
    get { min(4, max(0, defaults.integer(forKey: "MarkerColor"))) }
    set { defaults.set(newValue, forKey: "MarkerColor") }
  }
  var shapeWidth: Double {
    get { value("ShapeWidth", fallback: 2, range: 0.7...6) }
    set { defaults.set(newValue, forKey: "ShapeWidth") }
  }
  var shape: ShapeKind {
    get { ShapeKind(rawValue: defaults.string(forKey: "Shape") ?? "") ?? .line }
    set { defaults.set(newValue.rawValue, forKey: "Shape") }
  }
  var constrain: Bool {
    get { defaults.bool(forKey: "ConstrainShape") }
    set { defaults.set(newValue, forKey: "ConstrainShape") }
  }
  var code: Bool {
    get { defaults.bool(forKey: "CodeBlocks") }
    set { defaults.set(newValue, forKey: "CodeBlocks") }
  }
  var guides: Bool {
    get { defaults.object(forKey: "AlignmentGuides") as? Bool ?? true }
    set { defaults.set(newValue, forKey: "AlignmentGuides") }
  }
  private var tableHeader: Bool { defaults.object(forKey: "TableHeader") as? Bool ?? true }
  var grid: TableGrid {
    get {
      TableGrid(
        rows: defaults.object(forKey: "TableRows") as? Int ?? 3,
        columns: defaults.object(forKey: "TableColumns") as? Int ?? 3,
        header: tableHeader)
    }
    set {
      defaults.set(newValue.rows, forKey: "TableRows")
      defaults.set(newValue.columns, forKey: "TableColumns")
      defaults.set(newValue.header, forKey: "TableHeader")
    }
  }
  var tableSize: CGSize {
    get {
      CGSize(
        width: value("TableWidth", fallback: 240, range: 36...paperSize.width),
        height: value("TableHeight", fallback: 84, range: 18...paperSize.height))
    }
    set {
      defaults.set(newValue.width, forKey: "TableWidth")
      defaults.set(newValue.height, forKey: "TableHeight")
    }
  }
  var paletteVisible: Bool {
    get { defaults.object(forKey: "PaletteVisible") as? Bool ?? true }
    set { defaults.set(newValue, forKey: "PaletteVisible") }
  }
}

enum NoteTool: String, CaseIterable {
  case brush, selector, eraser, text, marker, shapes, table, insertSpace
  var title: String {
    switch self {
    case .brush: return "Writer"
    case .marker: return "Highlighter"
    case .insertSpace: return "Insert Space"
    default: return rawValue.capitalized
    }
  }
}
enum SelectMode: String, CaseIterable {
  case tap = "Tap"
  case box = "Rectangle"
  case lasso = "Lasso"
}

final class NoteCanvas: NSView, NSTextViewDelegate {
  static let objectsType = NSPasteboard.PasteboardType("app.gridnote.objects")
  let preferences: PenPreferences
  let clipboard: NSPasteboard
  private let textHistory = UndoManager()
  let history = UndoManager()
  var active = false
  var notebook = Notebook()
  var renderer = PaperRenderer()
  var readingPosition: (() -> WritingSpot?)?
  var visitPractice: ((WritingSpot) -> Void)?
  var pinReference: ((Data,String)->Void)?
  var cleanReference: ((NoteObject)->Void)?
  private var referenceRegion: CGRect?
  private let selectionCorner = NSButton()
  private let practiceButton = NSButton()
  private let rotationHandle = SelectionTurnButton()
  private var rotationStart: (object:NoteObject, before:[NoteObject], point:CGPoint, changed:Bool)?
  private var layersPopover: NSPopover?
  private var anglePopover: NSPopover?
  private var angleField: NSTextField?

  var didEdit: (() -> Void)?
  var pageOrderChanged: (([Int?], Int) -> Void)?
  var positionDidChange: (() -> Void)?
  var toolDidChange: (() -> Void)?
  var reportError: ((String, Error) -> Void)?
  var pageCount = 2
  var scale: CGFloat { frame.width / paperSize.width }
  var selectMode: SelectMode {
    get { preferences.selectionMode }
    set { preferences.selectionMode = newValue }
  }
  private var erasingRegion = false
  private var marqueeMode: SelectMode {
    if erasingRegion { return preferences.eraseMode == .box ? .box : .lasso }
    return selectMode == .tap ? .box : selectMode
  }
  private func included(_ object: NoteObject) -> Bool {
    let flag: Int
    switch object.content {
    case .ink: flag = 1
    case .text: flag = 2
    case .image: flag = 4
    }
    return preferences.selectionMask & flag != 0
  }
  func applySelectionFilters() {
    setSelection(selection.intersection(notebook.objects.filter(included).map(\.id)))
  }

  var tool: NoteTool = .brush { didSet { refreshTool() } }
  var buttons = TabletButtons()
  var tabletEraser = false { didSet { if tabletEraser != oldValue { refreshTool() } } }
  var panTimer: Timer?
  var pendingPan: CGFloat = 0
  var lastPanLocation: CGPoint?
  var lastTabletInput: (location: CGPoint, timestamp: TimeInterval, pressure: Float, tip: Bool)?
  var spacePan = false
  var translatedSideClick = false
  var ignoredTip = false
  var tipIsDown = false
  var penInProximity = false
  var penTraceLast = ""
  var penTraceCount = 0
  var lastPenPanMotion = TimeInterval.zero
  var scrollBy: ((CGFloat) -> Void)?
  var pinch: ((CGFloat, CGPoint) -> Void)?

  private var selection = Set<UUID>()
  private var selectedBounds: CGRect? {
    let bounds = notebook.objects.lazy.filter { self.selection.contains($0.id) }.reduce(CGRect.null)
    { $0.union($1.frame) }
    return bounds.isNull ? nil : bounds
  }
  private var ink: [InkPoint] = []
  private var inkColor: InkColor?
  private var strokeStyle = WritingStyle(tip: .brush, width: 2, usesPressure: true, exponent: 1)
  private var brushLifted = false
  private var lastInkMotion: TimeInterval = 0
  private var inkSmoothing: CGFloat = 0
  private var inkTimes: [TimeInterval] = []
  private var draftID = UUID()
  private var lastCheckpoint: TimeInterval = 0
  private var liveSegments: [InkFootprint] = []
  private var ballpointWidth: CGFloat?
  private var inkFlow: CGFloat = 1
  private var hasStylusPressure = false
  private var previewStart = 0
  private var inkBounds = CGRect.null
  private var lastErase: CGPoint?
  private var spaceGap: CGFloat?
  private var gestureOrigin: CGPoint?
  private var selectionScrollTimer: Timer?
  private var selectionPointerInWindow = CGPoint.zero
  private var selectionScrollTime: TimeInterval = 0
  private var selectionScrollRemainder: CGFloat = 0
  private var selectionPageEnd: CGFloat = 0
  var isSelecting: Bool {
    effectiveTool == .selector && (transformMode != nil || !marquee.isEmpty)
  }
  private var tapText: NoteObject?
  private(set) var formatCell: Int?
  private var originalObjects: [NoteObject]?
  private var transformBounds: CGRect?
  private var transformMode: TransformMode?
  private var marquee: [CGPoint] = []
  private var originalSelection = Set<UUID>()
  private var additiveSelection = false
  private var editing: TextEdit?
  private var cellEdit: (object: NoteObject, index: Int)?
  private var drawingBlock = false
  private var blockPreview: NoteObject?
  private var guideTargets: [CGRect] = []
  private var guideArea = CGRect.null
  private var activeGuides: [AlignGuide] = []
  private var measurement: (label: NSAttributedString, frame: CGRect)?
  private var codeButton: NSButton?
  var studyProblems: [StudyProblem] = [] { didSet { needsDisplay = true } }
  var onStudyPick: ((StudyProblem) -> Void)?
  var selectedObject: NoteObject? {
    selection.count == 1 ? notebook.objects.first { selection.contains($0.id) } : nil
  }

  private enum TransformMode {
    case move
    case resize(anchor: CGPoint)
  }
  private struct TextEdit {
    var object: NoteObject
    let view: NSTextView
    let existing: Bool
  }

  var editor: NSTextView? { editing?.view }
  var effectiveTool: NoteTool { buttons.eraserArmed || tabletEraser ? .eraser : tool }
  var hasSelection: Bool { !selection.isEmpty }
  private var currentColor: InkColor { InkColor.colors[preferences.colorIndex].1 }
  private var selectionPadding: CGFloat { 4 / max(0.1, scale) }

  init(preferences: PenPreferences, clipboard: NSPasteboard = .general) {
    self.clipboard = clipboard
    self.preferences = preferences
    super.init(frame: CGRect(origin: .zero, size: paperSize))
    configureSelectionButtons()
    history.groupsByEvent = false
    history.levelsOfUndo = 100
    registerForDraggedTypes([.fileURL, .png, .tiff])
    setAccessibilityRole(.group)
    setAccessibilityLabel("Notebook paper")
  }

  required init?(coder: NSCoder) { nil }
  override var isFlipped: Bool { true }
  override var isOpaque: Bool { true }
  override var acceptsFirstResponder: Bool { true }
  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
  override var undoManager: UndoManager? { history }

  func load(_ value: Notebook) {
    resetInputForFocus()
    finishText()
    active = true
    studyProblems = []
    referenceRegion=nil;rotationStart=nil;anglePopover?.close();layersPopover?.close()
    notebook = value
    renderer = PaperRenderer(pdfData: value.sourcePDF)
    history.removeAllActions()
    selection.removeAll()
    pageCount = max(2, value.usedPages + 1)
    tool = .brush
    needsDisplay = true
  }

  func sizing(width: CGFloat, pages: Int) {
    pageCount = pages
    let unscaled = CGSize(width: paperSize.width, height: paperSize.height * CGFloat(pages))
    let newSize = CGSize(width: width, height: unscaled.height * width / paperSize.width)
    guard frame.size != newSize else { return }
    setFrameSize(newSize)
    setBoundsSize(unscaled)
    updateCodeButton()
    window?.invalidateCursorRects(for: self)
  }

  override func resetCursorRects() {
    super.resetCursorRects()
    guard active, !visibleRect.isEmpty else { return }
    let cursor: NSCursor
    if buttons.scrolling {
      cursor = .closedHand
    } else {
      switch effectiveTool {
      case .brush, .marker: cursor = Self.penCursor
      case .eraser: cursor = Self.createCursor(diameter: preferences.eraserDiameter, ring: true)
      case .insertSpace: cursor = .resizeUpDown
      case .shapes, .table: cursor = .crosshair
      case .selector: cursor = .arrow
      case .text: cursor = .iBeam
      }
    }
    addCursorRect(visibleRect, cursor: cursor)
  }

  private static let penCursor = createCursor(diameter: 4, ring: false)

  private static func createCursor(diameter: CGFloat, ring: Bool) -> NSCursor {
    let side = diameter + 4
    let image = NSImage(size: CGSize(width: side, height: side), flipped: false) { _ in
      let ellipse = NSBezierPath(ovalIn: CGRect(x: 2, y: 2, width: diameter, height: diameter))
      NSColor.white.setStroke()
      ellipse.lineWidth = ring ? 2.6 : 1.6
      ellipse.stroke()
      NSColor(srgbRed: 0.10, green: 0.14, blue: 0.16, alpha: 0.9).set()
      if ring {
        ellipse.lineWidth = 1.15
        ellipse.stroke()
      } else {
        ellipse.fill()
      }
      return true
    }
    return NSCursor(image: image, hotSpot: CGPoint(x: side / 2, y: side / 2))
  }

  func refreshTool() {
    updateSelectionButtons()
    positionDidChange?()
    window?.invalidateCursorRects(for: self)
    updateCodeButton()
    toolDidChange?()
    if let frame = selectedBounds {
      invalidate(frame, padding: selectionPadding + 8 / max(0.1, scale))
    }
  }

  func chooseTool(_ next: NoteTool) {
    referenceRegion = nil
    let cell = cellEdit?.index
    let id = editing?.object.id
    finishText()
    if next == .text, let id, notebook.objects.contains(where: { $0.id == id }) {
      setSelection([id])
    }
    formatCell = next == .text ? cell : nil
    finishGesture()
    buttons.eraserArmed = false
    buttons.eraserContact = false
    studyProblems = []
    tool = next
    window?.makeFirstResponder(self)
  }

  private func invalidate(_ rect: CGRect, padding: CGFloat = 4) {
    if !rect.isNull { setNeedsDisplay(rect.insetBy(dx: -padding, dy: -padding)) }
  }

  override func draw(_ dirtyRect: NSRect) {
    updateSelectionButtons()
    guard active, let context = NSGraphicsContext.current?.cgContext else { return }
    let first = max(0, Int(floor(dirtyRect.minY / paperSize.height)))
    let last = min(pageCount - 1, Int(floor(dirtyRect.maxY / paperSize.height)))
    if first <= last {
      for page in first...last {
        renderer.draw(
          page: page, design: notebook.paper(on: page), sourceIndex: notebook.sourceIndex(on: page),
          originalScale: notebook.originalPDFScale == true, context: context)
      }
    }
    for object in notebook.objects where object.id != editing?.object.id || cellEdit != nil {
      if let gap = spaceGap, gap > 0, let cut = gestureOrigin, object.frame.minY >= cut.y {
        guard object.frame.offsetBy(dx: 0, dy: gap).intersects(dirtyRect) else { continue }
        context.saveGState()
        context.translateBy(x: 0, y: gap)
        renderer.draw(object, context: context)
        context.restoreGState()
      } else if object.frame.intersects(dirtyRect) {
        renderer.draw(object, context: context)
      }
    }
    if let inkColor, inkBounds.insetBy(dx: -1, dy: -1).intersects(dirtyRect) {
      context.saveGState()
      if tool == .marker {
        context.setAlpha(preferences.markerOpacity)
        context.setBlendMode(.multiply)
      }
      defer { context.restoreGState() }
      func section(_ start: Int, _ end: Int) -> InkFootprint {
        renderer.footprint(
          strokeStyle.fittedInk(
            Array(ink[start...end]), smoothing: inkSmoothing, times: Array(inkTimes[start...end]),
            starts: start == 0, marker: tool == .marker),
          ballpointWidth: ballpointWidth, nib: strokeStyle.inkNib)
      }
      while ink.count - previewStart > 100 {
        let end = previewStart + 96
        liveSegments.append(section(previewStart, end))
        previewStart = end
      }
      let tail = ink.count > previewStart ? section(previewStart, ink.count - 1) : nil
      let visible = liveSegments.filter { $0.body.boundingBoxOfPath.intersects(dirtyRect) }
      InkFootprint.paint(color: inkColor, hasCore: tail?.core != nil || visible.first?.core != nil, nib: strokeStyle.inkNib, flow: inkFlow, context: context) { core in
        for path in visible { path.add(to: context, core: core) }
        tail?.add(to: context, core: core)
      }
    }
    if first <= last {
      context.setStrokeColor(CGColor(red: 0.53, green: 0.59, blue: 0.63, alpha: 1))
      context.setLineWidth(1.15 / max(0.1, scale))
      for page in first...last where page > 0 {
        let y = CGFloat(page) * paperSize.height
        context.move(to: CGPoint(x: 0, y: y))
        context.addLine(to: CGPoint(x: paperSize.width, y: y))
      }
      context.strokePath()
    }
    if let blockPreview { renderer.draw(blockPreview, context: context) }
    for problem in studyProblems where problem.frame.intersects(dirtyRect) {
      let f = problem.frame.insetBy(dx: -2, dy: -1)
      context.setFillColor(
        NSColor.systemYellow.withAlphaComponent(problem.origin == nil ? 0.22 : 0.08).cgColor)
      context.fill(f)
      context.setStrokeColor(NSColor.systemOrange.cgColor)
      context.setLineWidth(1 / scale)
      context.stroke(f)
    }
    if let gap = spaceGap, let start = gestureOrigin {
      let band = CGRect(x: 0, y: start.y, width: paperSize.width, height: gap)
      let guide = NSColor.systemTeal
      context.setFillColor(guide.withAlphaComponent(0.12).cgColor)
      context.fill(band)
      context.setFillColor(guide.cgColor)
      context.fill(CGRect(x: 0, y: band.maxY, width: band.width, height: 1.5 / scale))
    }
    drawSelection(context)
    if rotationStart?.changed == true, let object = selectedObject {
      let unit = 1 / max(0.1, scale)
      let label = NSAttributedString(string: "\(Int(object.rotation ?? 0))°", attributes: [
        .font: NSFont.monospacedDigitSystemFont(ofSize: 12 * unit, weight: .medium), .foregroundColor: NSColor.white])
      let size = label.size()
      let frame = CGRect(x: object.frame.midX - size.width/2 - 4*unit, y: object.frame.midY - size.height/2 - 2*unit, width: size.width+8*unit, height: size.height+4*unit)
      NSColor.darkGray.setFill(); NSBezierPath(roundedRect: frame, xRadius: 4*unit, yRadius: 4*unit).fill()
      label.draw(at: CGPoint(x: frame.minX+4*unit, y: frame.minY+2*unit))
    }
    context.setStrokeColor(NSColor.systemPink.withAlphaComponent(0.85).cgColor)
    context.setLineWidth(1 / max(0.1, scale))
    for guide in activeGuides {
      context.move(to: guide.a)
      context.addLine(to: guide.b)
    }
    context.strokePath()
    if let measurement {
      NSColor(srgbRed: 0.15, green: 0.21, blue: 0.21, alpha: 1).setFill()
      measurement.frame.fill()
      measurement.label.draw(
        at: CGPoint(x: measurement.frame.minX + 6 / scale, y: measurement.frame.minY + 3 / scale))
    }
  }

  private func drawSelection(_ context: CGContext) {
    let pixel = 1 / max(0.1, scale)
    context.saveGState()
    defer { context.restoreGState() }
    let outline = NSColor(srgbRed: 0.08, green: 0.48, blue: 0.43, alpha: 1)
    context.setStrokeColor(outline.cgColor)
    context.setLineWidth(pixel)
    if effectiveTool == .selector, let region = referenceRegion {
      context.setLineDash(phase: 0, lengths: [4 * pixel, 3 * pixel])
      context.stroke(region)
      context.setLineDash(phase: 0, lengths: [])
    } else if [.selector, .table, .text].contains(effectiveTool),
      let bounds = selectedBounds?.insetBy(dx: -selectionPadding, dy: -selectionPadding)
    {
      context.setLineDash(phase: 0, lengths: [4 * pixel, 3 * pixel])
      context.stroke(bounds)
      context.setLineDash(phase: 0, lengths: [])
      context.setFillColor(.white)
      for point in corners(of: bounds) {
        let rect = CGRect(
          x: point.x - 3 * pixel, y: point.y - 3 * pixel, width: 6 * pixel, height: 6 * pixel)
        context.fillEllipse(in: rect)
        context.strokeEllipse(in: rect)
      }
    }
    guard let start = marquee.first, let last = marquee.last, marquee.count >= 2 else { return }
    context.setFillColor(outline.withAlphaComponent(0.1).cgColor)
    context.setLineDash(phase: 0, lengths: [4 * pixel, 2 * pixel])
    if marqueeMode == .box {
      context.addRect(rectBetween(start, last))
    } else {
      context.move(to: start)
      context.addLines(between: marquee)
      context.closePath()
    }
    context.drawPath(using: .eoFillStroke)
  }

  private func corners(of rect: CGRect) -> [CGPoint] {
    [
      CGPoint(x: rect.minX, y: rect.minY), CGPoint(x: rect.maxX, y: rect.minY),
      CGPoint(x: rect.maxX, y: rect.maxY), CGPoint(x: rect.minX, y: rect.maxY),
    ]
  }

  private func rectBetween(_ a: CGPoint, _ b: CGPoint) -> CGRect {
    CGRect(x: min(a.x, b.x), y: min(a.y, b.y), width: abs(a.x - b.x), height: abs(a.y - b.y))
  }

  private func rectAround(_ points: [CGPoint]) -> CGRect {
    points.reduce(CGRect.null) { $0.union(CGRect(origin: $1, size: .zero)) }
  }

  private func sample(_ event: NSEvent, point: CGPoint, usingLastPressure: Bool = false) -> InkPoint
  {
    var force: Double?
    if !usingLastPressure && preferences.device != .sidecarUSB {
      if event.isTabletSample {
        force = Double(event.tipPressure)
      } else if let last = lastTabletInput, last.tip,
        (0...0.15).contains(event.timestamp - last.timestamp),
        event.locationInWindow.distance(to: last.location) < 20
      {
        force = Double(last.pressure)
      } else if penInProximity && event.pressure > 0 && event.pressure < 1 {
        force = Double(event.pressure)
      }
    }
    if force != nil { hasStylusPressure = true }
    let delta = point - (ink.last?.position ?? point)
    let distance = delta.length
    var crossTilt: CGFloat = 0
    if (strokeStyle.tip == .brush || strokeStyle.tip == .pencil), event.isTabletSample, distance > 0.01 {
      let tilt = event.tilt
      crossTilt = (tilt.x * delta.y - tilt.y * delta.x) / distance
    }
    let radius = strokeStyle.sampledRadius(
      force: force, previous: ink.last?.radius, distance: distance,
      elapsed: event.timestamp - (inkTimes.last ?? event.timestamp),
      lift: usingLastPressure, stylus: hasStylusPressure, crossTilt: crossTilt)
    let clamped = CGPoint(
      x: min(paperSize.width - radius, max(radius, point.x)),
      y: min(bounds.height - radius, max(radius, point.y)))
    return InkPoint(position: clamped, radius: radius)
  }

  func appendInk(_ event: NSEvent, location: CGPoint, isLift: Bool = false) {
    guard inkColor != nil else { return }
    var point = sample(event, point: location, usingLastPressure: isLift)
    let moved = ink.last.map { point.position.distance(to: $0.position) >= 0.12 } ?? true
    if moved { lastInkMotion = event.timestamp }
    if isLift { brushLifted = event.timestamp - lastInkMotion <= 0.09 }
    if let previous = ink.last, !moved {
      if !isLift && abs(point.radius - previous.radius) > 0.005 {
        let index = ink.count - 1
        ink[index].radius = index == 0 ? max(previous.radius, point.radius) : point.radius
        inkTimes[index] = event.timestamp
        inkBounds = inkBounds.union(ink[index].bounds)
        invalidate(previous.bounds.union(ink[index].bounds).union(ink[max(0, index - 1)].bounds))
      }
      return
    }
    if strokeStyle.recordsBristles {
      point.recordBrushMotion(after: ink.last, width: strokeStyle.width,
        elapsed: event.timestamp - (inkTimes.last ?? event.timestamp))
    }
    ink.append(point)
    inkTimes.append(event.timestamp)
    inkBounds = inkBounds.union(point.bounds)
    let tail = ink.suffix(5).reduce(CGRect.null) { $0.union($1.bounds) }
    invalidate(ink.count < 8 ? inkBounds : tail)
    if event.timestamp - lastCheckpoint > 0.8, ink.count > 2 {
      lastCheckpoint = event.timestamp
      notebook.revision += 1
      didEdit?()
    }
  }

  override func mouseDown(with event: NSEvent) {
    startContact(event, at: convert(event.locationInWindow, from: nil))
  }

  func startContact(_ event: NSEvent, at point: CGPoint) {
    guard active, !tipIsDown, !buttons.scrolling, !ignoredTip else { return }
    tipIsDown = true
    window?.makeFirstResponder(self)
    finishText()
    if let problem = studyProblems.first(where: { $0.frame.insetBy(dx: -2, dy: -2).contains(point) }
    ) {
      onStudyPick?(problem)
      return
    }
    referenceRegion=nil
    gestureOrigin = point
    switch effectiveTool {
    case .insertSpace:
      spaceGap = 0
      needsDisplay = true
    case .brush, .marker:
      liveSegments.removeAll(keepingCapacity: true)
      previewStart = 0
      hasStylusPressure = false
      brushLifted = false
      draftID = UUID()
      lastCheckpoint = event.timestamp
      inkColor = tool == .marker ? markerColors[preferences.markerIndex].1 : currentColor
      strokeStyle =
        tool == .marker
        ? WritingStyle(
          tip: .fineliner, width: preferences.markerWidth, usesPressure: false, exponent: 1, isWriter: false)
        : preferences.writingStyle
      if strokeStyle.recordsBristles { strokeStyle.seed = Int(draftID.uuid.0) }
      ballpointWidth = strokeStyle.tip == .pen ? strokeStyle.width : nil
      inkFlow = ballpointWidth == nil ? 1 : preferences.penFlow
      inkSmoothing = preferences.smoothing
      appendInk(event, location: point)
    case .eraser:
      if !buttons.eraserArmed, !tabletEraser, [.box, .lasso].contains(preferences.eraseMode) {
        erasingRegion = true
        marquee = [point]
      } else {
        beginArmedErase(at: point)
      }
    case .selector:
      startSelection(at: point, event: event)
      if !marquee.isEmpty {
        selectionPageEnd = max(CGFloat(notebook.usedPages) * paperSize.height, visibleRect.maxY)
      }
    case .text:
      gestureOrigin = nil
      let existing = object(at: point).flatMap { o -> NoteObject? in
        if case .text = o.content { return o }
        return nil
      }
      startText(at: point, existing: existing)
    case .table, .shapes:
      if effectiveTool == .table, let o = object(at: point), o.table != nil {
        setSelection([o.id])
        beginCell(at: point, object: o)
      } else {
        drawingBlock = true
        updateBlock(to: point, shift: event.modifierFlags.contains(.shift))
      }
    }
  }

  override func mouseDragged(with event: NSEvent) {
    guard active, tipIsDown, !buttons.scrolling, !ignoredTip else { return }
    updateGesture(with: event)
  }

  func updateGesture(with event: NSEvent, location: CGPoint? = nil) {
    let point = location ?? convert(event.locationInWindow, from: nil)
    if spaceGap != nil, let start = gestureOrigin {
      let gap = insertionGap(from: start.y, to: point.y)
      if spaceGap != gap { spaceGap = gap; needsDisplay = true }
    } else if drawingBlock {
      updateBlock(to: point, shift: event.modifierFlags.contains(.shift))
    } else if inkColor != nil {
      appendInk(event, location: point)
    } else if lastErase != nil {
      erase(to: point)
    } else if transformMode != nil || !marquee.isEmpty {
      extendSelection(to: point)
      if isSelecting, let start = gestureOrigin, start.distance(to: point) * scale >= 4 {
        trackSelectionScroll(at: point)
      } else {
        stopSelectionScroll()
      }
    }
  }

  private func extendSelection(to point: CGPoint) {
    if transformMode != nil { transformSelection(to: point) }
    else if !marquee.isEmpty { updateMarquee(to: point) }
  }

  private func selectionScrollSpeed(at point: CGPoint) -> CGFloat {
    let visible = visibleRect
    let band = min(52, visible.height * scale / 4)
    guard band > 0 else { return 0 }
    let fromTop = (point.y - visible.minY) * scale
    let fromBottom = (visible.maxY - point.y) * scale
    let strength = min(1, max(0, 1 - min(fromTop, fromBottom) / band))
    return (fromTop < fromBottom ? -640 : 640) * strength * strength
  }

  private func trackSelectionScroll(at point: CGPoint) {
    guard selectionScrollSpeed(at: point) != 0 else { stopSelectionScroll(); return }
    selectionPointerInWindow = convert(point, to: nil)
    guard selectionScrollTimer == nil else { return }
    selectionScrollTime = ProcessInfo.processInfo.systemUptime
    let timer = Timer(timeInterval: 1.0 / 60, repeats: true) { [weak self] _ in
      self?.scrollSelection()
    }
    selectionScrollTimer = timer
    RunLoop.main.add(timer, forMode: .common)
  }

  private func scrollSelection() {
    guard tipIsDown, isSelecting, !buttons.scrolling, window != nil, let scrollBy
    else { stopSelectionScroll(); return }
    let now = ProcessInfo.processInfo.systemUptime
    let speed = selectionScrollSpeed(at: convert(selectionPointerInWindow, from: nil))
    let visible = visibleRect
    let remaining = (selectionPageEnd - visible.maxY) * scale
    guard speed != 0, speed > 0 || visible.minY > 0,
      speed < 0 || marquee.isEmpty || remaining >= 1
    else { stopSelectionScroll(); return }
    let desired = speed * min(0.05, now - selectionScrollTime) + selectionScrollRemainder
    selectionScrollTime = now
    let delta = (marquee.isEmpty ? desired : min(desired, max(0, remaining))).rounded(.towardZero)
    selectionScrollRemainder = desired - delta
    guard delta != 0 else { return }
    scrollBy(delta)
    let next = visibleRect
    if abs(next.minY - visible.minY) * scale < 0.01 { stopSelectionScroll(); return }
    if transformMode != nil, preferences.guides { refreshGuideTargets() }
    extendSelection(to: convert(selectionPointerInWindow, from: nil))
  }

  private func stopSelectionScroll() {
    selectionScrollTimer?.invalidate()
    selectionScrollTimer = nil
    selectionScrollRemainder = 0
  }

  override func mouseUp(with event: NSEvent) {
    guard active, tipIsDown || ignoredTip else { return }
    tipIsDown = false
    if !buttons.scrolling, !ignoredTip {
      let point = convert(event.locationInWindow, from: nil)
      finishContact(at: point, event: event)
    }
    ignoredTip = false
    returnToBrushAfterLift()
  }

  func returnToBrushAfterLift() {
    if buttons.eraserArmed && buttons.eraserContact {
      buttons.eraserContact = false
      buttons.eraserArmed = false
      tool = .brush
    }
  }

  private func insertionGap(from start: CGFloat, to end: CGFloat) -> CGFloat {
    let distance = max(0, end - start)
    guard distance * scale >= 3 else { return 0 }
    let page = max(0, Int(floor(start / paperSize.height)))
    let ruling = notebook.paper(on: page).ruling
    if ruling == .plain || notebook.sourceIndex(on: page) != nil { return distance }
    let spacing = ruling == .ruled ? 7 * 72 / 25.4 : paperGrid
    return (distance / spacing).rounded() * spacing
  }

  func finishContact(at point: CGPoint, event: NSEvent) {
    if spaceGap != nil, let start = gestureOrigin {
      let gap = insertionGap(from: start.y, to: point.y)
      if gap > 0, notebook.objects.contains(where: { $0.frame.minY >= start.y }) {
        let next = notebook.objects.map { object in
          object.frame.minY >= start.y
            ? object.transformed(from: .zero, offset: CGPoint(x: 0, y: gap)) : object
        }
        didChange(from: notebook.objects, to: next, name: "Insert Space")
        tool = .brush
      }
    } else if drawingBlock {
      updateBlock(to: point, shift: event.modifierFlags.contains(.shift))
    } else if inkColor != nil {
      appendInk(event, location: point, isLift: true)
    } else if lastErase != nil {
      erase(to: point)
    } else if transformMode != nil {
      transformSelection(to: point)
    } else if !marquee.isEmpty {
      endSelection(at: point)
    }
    let target = tapText
    finishGesture()
    if let target {
      startText(at: point, existing: target)
      if let view = editor {
        let base = target.uprightFrame
        let local = rotatePoint(point, around: CGPoint(x:base.midX, y:base.midY), degrees: -(target.rotation ?? 0))
        let caret = view.characterIndexForInsertion(at: view.convert(local, from: self))
        view.setSelectedRange(NSRange(location: min(view.string.utf16.count, caret), length: 0))
      }
    }
  }

  func finishGesture() {
    stopSelectionScroll()
    if spaceGap != nil { spaceGap = nil; needsDisplay = true }
    if drawingBlock {
      drawingBlock = false
      if let o = blockPreview {
        blockPreview = nil
        didChange(
          from: notebook.objects, to: notebook.objects + [o],
          name: o.table == nil ? "Draw Shape" : "Insert Table")
        if o.table != nil {
          tool = .selector
          setSelection([o.id])
        }
      }
    } else if let object = draftInk() {
      didChange(
        from: notebook.objects, to: notebook.objects + [object],
        name: tool == .marker ? "Highlight" : "Handwriting",
        redraw: object.frame)
    } else if let originalObjects {
      didChange(
        from: originalObjects, to: notebook.objects,
        name: lastErase == nil ? "Transform Selection" : "Erase", redraw: .null)
    }
    ink.removeAll(keepingCapacity: true)
    inkTimes.removeAll(keepingCapacity: true)
    inkColor = nil
    liveSegments.removeAll(keepingCapacity: true)
    previewStart = 0
    inkBounds = .null
    lastErase = nil
    originalObjects = nil
    transformBounds = nil
    updateGuides([])
    if let measurement { invalidate(measurement.frame); self.measurement = nil }
    guideTargets = []
    transformMode = nil
    gestureOrigin = nil
    tapText = nil
    invalidate(rectAround(marquee), padding: selectionPadding + 8)
    marquee.removeAll(keepingCapacity: true)
    erasingRegion = false
  }

  func beginArmedErase(at point: CGPoint) {
    if buttons.eraserArmed { buttons.eraserContact = true }
    originalObjects = notebook.objects
    erase(to: point)
  }

  private func erase(to point: CGPoint) {
    let previous = lastErase ?? point
    if lastErase == point { return }
    lastErase = point
    let radius = preferences.eraserDiameter * 0.5 / max(scale, 0.1)
    let touch = rectBetween(previous, point).insetBy(dx: -radius, dy: -radius)
    var redraw = CGRect.null
    if preferences.eraseMode == .regular {
      notebook.objects = notebook.objects.flatMap { object -> [NoteObject] in
        guard object.frame.intersects(touch),
          let fragments = object.erasingPart(from: previous, to: point, radius: radius)
        else { return [object] }
        redraw = redraw.union(object.frame)
        return fragments
      }
      invalidate(redraw)
      return
    }
    notebook.objects.removeAll { object in
      guard case .ink(let points, _) = object.content, object.frame.intersects(touch),
        let first = points.first
      else { return false }
      let hit: Bool
      if points.count == 1 {
        hit = distance(first.position, toSegmentFrom: previous, to: point) <= radius + first.radius
      } else {
        hit = zip(points, points.dropFirst()).contains { a, b in
          segmentsTouch(
            previous, point, a.position, b.position, radius: radius + max(a.radius, b.radius))
        }
      }
      if hit { redraw = redraw.union(object.frame) }
      return hit
    }
    invalidate(redraw)
  }

  private func startSelection(at point: CGPoint, event: NSEvent) {
    let shift = event.modifierFlags.contains(.shift)
    additiveSelection = shift
    if !shift, let bounds = selectedBounds {
      let handles = corners(of: bounds.insetBy(dx: -selectionPadding, dy: -selectionPadding))
      if let index = handles.firstIndex(where: { $0.distance(to: point) <= 8 / max(0.1, scale) }) {
        startTransform(bounds: bounds, mode: .resize(anchor: corners(of: bounds)[(index + 2) % 4]))
        return
      }
      if bounds.insetBy(dx: -selectionPadding, dy: -selectionPadding).contains(point) {
        if selection.count == 1, let hit = object(at: point), selection.contains(hit.id),
          case .text = hit.content
        {
          tapText = hit
        }
        startTransform(bounds: bounds, mode: .move)
        return
      }
    }
    if !shift, selectMode == .tap, let hit = object(at: point) {
      setSelection([hit.id])
      if case .text = hit.content { tapText = hit }
      startTransform(bounds: hit.frame, mode: .move)
      return
    }
    originalSelection = shift ? selection : []
    marquee = [point]
  }

  private func object(at point: CGPoint) -> NoteObject? {
    notebook.objects.reversed().first {
      included($0) && $0.contains(point, tolerance: 3.5 / max(0.1, scale))
    }
  }

  private func startTransform(bounds: CGRect, mode: TransformMode) {
    originalObjects = notebook.objects
    transformBounds = bounds
    transformMode = mode
    guideArea = .null
    refreshGuideTargets()
  }

  private func refreshGuideTargets() {
    let visible = visibleRect
    guard !guideArea.contains(visible) else { return }
    guideArea = visible.insetBy(dx: 0, dy: -visible.height / 2)
    guideTargets = (originalObjects ?? notebook.objects).compactMap {
      !selection.contains($0.id) && guideArea.intersects($0.frame) ? $0.frame : nil
    }
  }

  private func transformSelection(to point: CGPoint) {
    guard let before = originalObjects, let mode = transformMode, let bounds = transformBounds,
      let start = gestureOrigin
    else { return }
    if tapText != nil {
      guard start.distance(to: point) * scale > 4 else { return }
      tapText = nil
    }
    let oldBounds = selectedBounds ?? bounds
    let anchor: CGPoint
    let multiplier: CGFloat
    let offset: CGPoint
    switch mode {
    case .move:
      anchor = .zero
      multiplier = 1
      let lowerX = min(0, paperSize.width - bounds.width) - bounds.minX
      let upperX = max(0, paperSize.width - bounds.width) - bounds.minX
      let dx = min(upperX, max(lowerX, point.x - start.x))
      let dy = max(-bounds.minY, min(self.bounds.maxY - bounds.maxY, point.y - start.y))
      var move = CGPoint(x: dx, y: dy)
      if preferences.guides && (abs(dx) + abs(dy)) * scale > 2 {
        let (snap, guides) = alignment(
          for: bounds.offsetBy(dx: dx, dy: dy), near: guideTargets, tolerance: 4 / scale)
        move.x = min(upperX, max(lowerX, dx + snap.x))
        move.y = min(self.bounds.maxY - bounds.maxY, max(-bounds.minY, dy + snap.y))
        updateGuides(guides)
      } else {
        updateGuides([])
      }
      offset = move
    case .resize(let fixed):
      if selection.count == 1,
        let i = before.firstIndex(where: { selection.contains($0.id) && $0.table != nil })
      {
        let raw = point - start
        var f = before[i].frame
        let left = fixed.x >= f.maxX
        let top = fixed.y >= f.maxY
        let width = min(
          left ? fixed.x : paperSize.width - fixed.x, max(36, f.width + (left ? -raw.x : raw.x)))
        let height = min(paperSize.height, max(18, f.height + (top ? -raw.y : raw.y)))
        f = CGRect(
          x: left ? fixed.x - width : fixed.x, y: top ? max(0, fixed.y - height) : fixed.y,
          width: width, height: height)
        notebook.objects = before
        notebook.objects[i].frame = f
        notebook.objects[i].layoutFrame = nil
        measure(f, at: point, fixed: fixed)
        invalidate(oldBounds.union(f), padding: selectionPadding + 8)
        return
      }
      anchor = fixed
      let initial = start - anchor
      let wanted = (point - anchor).dot(initial) / max(0.001, initial.dot(initial))
      var limit: CGFloat = 30
      if bounds.maxX > anchor.x {
        limit = min(limit, (paperSize.width - anchor.x) / (bounds.maxX - anchor.x))
      }
      if bounds.minX < anchor.x { limit = min(limit, anchor.x / (anchor.x - bounds.minX)) }
      if bounds.minY < anchor.y { limit = min(limit, anchor.y / (anchor.y - bounds.minY)) }
      if bounds.maxY > anchor.y {
        limit = min(limit, (self.bounds.maxY - anchor.y) / (bounds.maxY - anchor.y))
      }
      multiplier = max(
        0.05, min(max(1, limit), max(min(1, 5 / max(bounds.width, bounds.height)), wanted)))
      offset = .zero
    }
    notebook.objects = before.map { object in
      selection.contains(object.id)
        ? object.transformed(from: anchor, scale: multiplier, offset: offset) : object
    }
    if case .resize(let fixed) = mode, let frame = selectedBounds {
      measure(frame, at: point, fixed: fixed)
    }
    updateCodeButton()
    invalidate(oldBounds.union(selectedBounds ?? oldBounds), padding: selectionPadding + 8)
  }

  private func updateMarquee(to point: CGPoint) {
    let oldBounds = rectAround(marquee)
    switch marqueeMode {
    case .tap: break
    case .box: marquee = [marquee[0], point]
    case .lasso:
      if let last = marquee.last, last.distance(to: point) > 1.5 / max(0.1, scale) {
        marquee.append(point)
      }
    }
    updateCodeButton()
    invalidate(oldBounds.union(rectAround(marquee)), padding: selectionPadding + 8)
  }

  private func endSelection(at point: CGPoint) {
    guard let start = marquee.first else { return }
    if erasingRegion {
      updateMarquee(to: point)
      let polygon = marqueeMode == .box ? corners(of: rectBetween(start, point)) : marquee
      let bounds = rectAround(polygon)
      let next = notebook.objects.filter { object in
        guard case .ink = object.content else { return true }
        if bounds.width + bounds.height < 4 / max(0.1, scale) {
          return !object.contains(
            point, tolerance: preferences.eraserDiameter / (2 * max(0.1, scale)))
        }
        return !polygonSelects(object, polygon: polygon, bounds: bounds)
      }
      didChange(from: notebook.objects, to: next, name: "Erase Strokes in Region")
      return
    }
    if point.distance(to: start) < 4 / max(0.1, scale) && marquee.count < 3
    {
      if let hit = object(at: point) {
        var ids = originalSelection
        if ids.remove(hit.id) == nil { ids.insert(hit.id) }
        setSelection(ids)
        if !additiveSelection, case .text = hit.content { tapText = hit }
      } else {
        setSelection(originalSelection)
      }
      return
    }
    updateMarquee(to: point)
    let polygon = marqueeMode == .box ? corners(of: rectBetween(start, point)) : marquee
    let bounds = rectAround(polygon)
    let hits = notebook.objects.filter {
      included($0) && polygonSelects($0, polygon: polygon, bounds: bounds)
    }
    setSelection(originalSelection.union(hits.map(\.id)))
    referenceRegion=bounds;needsDisplay=true
  }

  func setSelection(_ ids: Set<UUID>) {
    referenceRegion=nil
    if let bounds = selectedBounds { invalidate(bounds, padding: selectionPadding + 8) }
    selection = ids
    formatCell = nil
    updateCodeButton()
    positionDidChange?()
    toolDidChange?()
    if let bounds = selectedBounds { invalidate(bounds, padding: selectionPadding + 8) }
  }

  private func didChange(
    from previous: [NoteObject], to next: [NoteObject], name: String, redraw: CGRect? = nil
  ) {
    guard previous != next else { return }
    let group = !history.isUndoing && !history.isRedoing
    if group { history.beginUndoGrouping() }
    history.registerUndo(withTarget: self) { canvas in
      canvas.didChange(from: canvas.notebook.objects, to: previous, name: name)
      canvas.setSelection([])
    }
    history.setActionName(name)
    if group { history.endUndoGrouping() }
    studyProblems = []
    notebook.objects = next
    notebook.revision += 1
    if let redraw { invalidate(redraw) } else { needsDisplay = true }
    didEdit?()
  }

  func setPaper(_ design: PaperDesign?, on page: Int?) {
    let previous = page.flatMap { notebook.pagePaper?[$0] }
    let oldValue = page == nil ? notebook.defaultPaper : previous
    let value = page != nil && design == (notebook.defaultPaper ?? PaperDesign()) ? nil : design
    guard oldValue != value else { return }
    let group = !history.isUndoing && !history.isRedoing
    if group { history.beginUndoGrouping() }
    history.registerUndo(withTarget: self) { canvas in canvas.setPaper(oldValue, on: page) }
    history.setActionName("Change Paper")
    if group { history.endUndoGrouping() }
    if let page {
      var overrides = notebook.pagePaper ?? [:]
      overrides[page] = value
      notebook.pagePaper = overrides.isEmpty ? nil : overrides
    } else {
      notebook.defaultPaper = value
    }
    notebook.revision += 1
    needsDisplay = true
    didEdit?()
  }

  enum WritingKind { case handwriting, typedText }

  func clearWriting(_ kind: WritingKind, on page: Int? = nil) {
    finishText()
    finishGesture()
    let remaining = notebook.objects.flatMap { object -> [NoteObject] in
      switch (kind, object.content) {
      case (.handwriting, .ink) where object.instrument == nil,
           (.typedText, .text) where object.table == nil && object.codeStyle == nil:
        return page.map { removePageWriting(from: [object], page: $0) } ?? []
      default: return [object]
      }
    }
    guard remaining != notebook.objects else { return }
    didChange(from: notebook.objects, to: remaining,
      name: kind == .typedText ? "Remove Typed Text" : "Clear Writing")
    setSelection([])
  }

  func arrangePages(_ order: [Int?], name: String) {
    finishText()
    finishGesture()
    applyPageOrder(arrangedPages(notebook, order: order), order: order, name: name)
  }
  private func applyPageOrder(
    _ next: Notebook, order: [Int?], name: String, practice: WritingSpot? = nil
  ) {
    let previous = notebook
    let origin = practice == nil ? nil : readingPosition?()
    let group = !history.isUndoing && !history.isRedoing
    if group { history.beginUndoGrouping() }
    let oldCount = previous.usedPages
    var inverse = [Int?](repeating: nil, count: oldCount)
    for (new, old) in order.enumerated() {
      if let old { inverse[old] = new }
    }
    history.registerUndo(withTarget: self) { canvas in
      // Don't interrupt a student who has since moved to a different page.
      let destination = practice?.page == canvas.currentPage ? origin : nil
      canvas.applyPageOrder(previous, order: inverse, name: name, practice: destination)
    }
    pageOrderChanged?(order, oldCount)
    history.setActionName(name)
    if group { history.endUndoGrouping() }
    notebook = next
    notebook.referenceShelf = previous.referenceShelf
    notebook.revision = previous.revision + 1
    setSelection([])
    needsDisplay = true
    didEdit?()
    if let practice { visitPractice?(practice) }
  }

  var selectionCount: Int { selection.count }
  var hasSelectedInk: Bool {
    notebook.objects.contains { object in
      guard selection.contains(object.id), case .ink = object.content else { return false }
      return true
    }
  }

  @objc func eraseSelectedStrokes(_ sender: Any?) {
    let remaining = notebook.objects.filter { object in
      if selection.contains(object.id), case .ink = object.content { return false }
      return true
    }
    didChange(from: notebook.objects, to: remaining, name: "Erase Selected Strokes")
    setSelection(selection.intersection(remaining.map(\.id)))
  }

  @objc func delete(_ sender: Any?) {
    guard hasSelection else { return }
    didChange(
      from: notebook.objects, to: notebook.objects.filter { !selection.contains($0.id) },
      name: "Delete Selection")
    setSelection([])
  }

  var currentPage: Int {
    let visible = visibleRect
    let focus = visible.minY + min(visible.height * 0.24, 85)
    return max(0, min(pageCount - 1, Int(floor(focus / paperSize.height))))
  }

  func selectCurrentPage() {
    let top = CGFloat(currentPage) * paperSize.height
    let hits = notebook.objects.filter {
      included($0) && $0.frame.minY < top + paperSize.height && $0.frame.maxY > top
    }
    setSelection(Set(hits.map(\.id)))
  }

  override func selectAll(_ sender: Any?) {
    chooseTool(.selector)
    setSelection(Set(notebook.objects.filter(included).map(\.id)))
  }

  @objc func copy(_ sender: Any?) {
    let objects = notebook.objects.filter { selection.contains($0.id) }
    guard !objects.isEmpty, let data = try? PropertyListEncoder().encode(objects) else { return }
    clipboard.clearContents()
    clipboard.setData(data, forType: Self.objectsType)
    if objects.count == 1, let object = objects.first {
      switch object.content {
      case .text(let text, _, _): clipboard.setString(text, forType: .string)
      case .image(let image): clipboard.setData(image, forType: .png)
      case .ink: break
      }
    }
  }

  @objc func cut(_ sender: Any?) {
    copy(sender)
    delete(sender)
  }

  @objc func paste(_ sender: Any?) {
    guard active else { return }
    if let data = clipboard.data(forType: Self.objectsType),
      let objects = try? PropertyListDecoder().decode([NoteObject].self, from: data),
      !objects.isEmpty
    {
      insertCopies(objects)
      return
    }
    if importImages(from: clipboard) { return }
    if let text = clipboard.string(forType: .string),
      !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    {
      let (value, code) = CodeFormat.recognize(text)
      var object = textObject(at: insertionOrigin, text: value)
      if code || preferences.code {
        object.codeStyle = true
        sizeCode(&object)
      }
      insert([object], name: "Paste Text")
    }
  }

  private var insertionOrigin: CGPoint {
    let visible = visibleRect
    let x = max(paperGrid * 4.6, visible.minX + 18)
    return CGPoint(
      x: min(paperSize.width - 100, x), y: visible.minY + min(50, visible.height * 0.15))
  }

  private func insert(_ objects: [NoteObject], name: String) {
    finishText()
    finishGesture()
    didChange(from: notebook.objects, to: notebook.objects + objects, name: name)
    chooseTool(.selector)
    setSelection(Set(objects.map(\.id)))
  }

  var selectedImageIndex: Int? {
    guard selection.count == 1 else { return nil }
    return notebook.objects.firstIndex {
      if case .image = $0.content { return selection.contains($0.id) }; return false
    }
  }
  @objc func fitSelectedImage(_ sender: Any?) {
    guard let i = selectedImageIndex else { return }
    var next = notebook.objects
    let f = next[i].frame, inset = paperGrid * 2
    let scale = min(
      (paperSize.width - 2 * inset) / f.width, (paperSize.height - 2 * inset) / f.height)
    let w = f.width * scale, h = f.height * scale,
      top = floor(f.minY / paperSize.height) * paperSize.height
    next[i].frame = CGRect(
      x: (paperSize.width - w) / 2,
      y: max(top + inset, min(f.minY, top + paperSize.height - h - inset)), width: w, height: h)
    next[i].layoutFrame = nil
    didChange(from: notebook.objects, to: next, name: "Fit Image to Page")
  }

  private func insertCopies(_ objects: [NoteObject]) {
    let group = objects.reduce(CGRect.null) { $0.union($1.frame) }
    guard !group.isNull, group.width > 0, group.height > 0, group.minX.isFinite, group.minY.isFinite
    else { return }
    let isVisible = visibleRect.intersects(group.insetBy(dx: -12, dy: -12))
    let location = isVisible ? group.origin + CGPoint(x: 12, y: 12) : insertionOrigin
    if objects.count == 1, case .image = objects[0].content {
      var copy = objects[0]
      copy.id = UUID()
      placeImage(copy, near: location)
      return
    }
    let dx = max(0, min(paperSize.width - group.width, max(0, location.x))) - group.minX
    let dy = max(0, location.y) - group.minY
    let copies = objects.map { object -> NoteObject in
      var copy = object.transformed(
        from: group.origin, scale: 1, offset: CGPoint(x: dx, y: dy))
      copy.id = UUID()
      return copy
    }
    insert(copies, name: "Paste Selection")
  }

  func importImages(from urls: [URL], at location: CGPoint? = nil) {
    let origin = location ?? insertionOrigin
    var previous: CGRect?
    for url in urls {
      do {
        let data = try Data(contentsOf: url)
        if let frame = importImage(data, at: origin, pageY: location?.y, after: previous) {
          previous = frame
        }
      } catch { reportError?("Couldn’t import the image", error) }
    }
  }

  @discardableResult
  private func importImage(_ data: Data, at location: CGPoint? = nil, pageY: CGFloat? = nil,
    after previous: CGRect? = nil) -> CGRect?
  {
    do {
      let image = try PaperRenderer.importImage(data)
      let object = NoteObject(frame: CGRect(origin: .zero, size: image.size), content: .image(image.data))
      return placeImage(object, near: location ?? insertionOrigin, pageY: pageY, after: previous)
    } catch {
      reportError?("Couldn’t use that image", error)
      return nil
    }
  }

  @discardableResult
  private func placeImage(_ object: NoteObject, near origin: CGPoint, pageY: CGFloat? = nil,
    after previous: CGRect? = nil) -> CGRect
  {
    let visible = visibleRect
    let viewport = visible.isEmpty ? paperSize : visible.size
    let ptPerMM = 72.0 / 25.4
    let maxWidth = min(150 * ptPerMM, viewport.width * 0.85)
    let maxHeight = min(100 * ptPerMM, viewport.height * 0.6)
    let size = object.frame.size
    let factor = min(1, maxWidth / size.width, maxHeight / size.height)
    let focus = previous?.minY ?? pageY ?? (visible.minY + min(visible.height * 0.24, 85))
    var top = max(0, floor(focus / paperSize.height)) * paperSize.height
    let height = size.height * factor
    var y = origin.y
    if let previous {
      y = previous.maxY + paperGrid
      if y + height > top + paperSize.height - paperGrid {
        top += paperSize.height
        y = top + paperGrid
      }
    }
    let point = CGPoint(
      x: max(paperGrid, min(origin.x, paperSize.width - paperGrid - size.width * factor)),
      y: max(top + paperGrid, min(y, top + paperSize.height - paperGrid - height)))
    let placed = object.transformed(from: object.frame.origin, scale: factor, offset: point - object.frame.origin)
    insert([placed], name: "Insert Image")
    scrollToVisible(placed.frame)
    return placed.frame
  }

  override func draggingEntered(_ sender: NSDraggingInfo) -> NSDragOperation {
    active && sender.draggingPasteboard.availableType(from: [.png, .tiff, .fileURL]) != nil
      ? .copy : []
  }

  override func performDragOperation(_ sender: NSDraggingInfo) -> Bool {
    let point = convert(sender.draggingLocation, from: nil)
    return importImages(from: sender.draggingPasteboard, at: point)
  }

  private func importImages(from pasteboard: NSPasteboard, at location: CGPoint? = nil) -> Bool {
    let urls = pasteboard.readObjects(
      forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL] ?? []
    if urls.count > 1 {
      importImages(from: urls, at: location)
    } else if let data = pasteboard.data(forType: .png) ?? pasteboard.data(forType: .tiff) {
      importImage(data, at: location, pageY: location?.y)
    } else if !urls.isEmpty {
      importImages(from: urls, at: location)
    } else {
      return false
    }
    return true
  }

  private func textObject(at point: CGPoint, text: String = "") -> NoteObject {
    let x = min(paperSize.width - 92, max(5, point.x))
    let width = min(290, paperSize.width - x - 4)
    let size = preferences.textSize
    let color = InkColor.colors[preferences.textColor].1
    let string = NSAttributedString(string: text, attributes: preferences.labelFormat.attributes())
    let height = string.boundingRect(
      with: CGSize(width: width, height: 100_000),
      options: [.usesLineFragmentOrigin, .usesFontLeading]
    ).height
    let frame = CGRect(x: x, y: max(0, point.y), width: width, height: max(24, ceil(height) + 7))
    return NoteObject(
      frame: frame, content: .text(text, color, size), alignment: preferences.textAlignment,
      textTraits: preferences.labelFormat.traits)
  }

  private func startText(at point: CGPoint, existing: NoteObject? = nil) {
    var object = existing ?? textObject(at: point)
    if existing == nil && preferences.code { object.codeStyle = true }
    if object.table != nil {
      beginCell(at: point, object: object)
      return
    }
    guard case .text(let text, let color, _) = object.content else { return }
    setSelection(existing != nil && tool == .selector ? [object.id] : [])
    textHistory.removeAllActions()
    let editFrame = (object.rotation ?? 0) == 0 ? object.frame : object.uprightFrame
    let textView = NSTextView(frame: editFrame)
    textView.appearance = NSAppearance(named: .aqua)
    textView.isRichText = false
    textView.allowsUndo = true
    textView.isAutomaticQuoteSubstitutionEnabled = false
    textView.isAutomaticDashSubstitutionEnabled = false
    textView.isAutomaticTextReplacementEnabled = false
    textView.isAutomaticSpellingCorrectionEnabled = false
    textView.isContinuousSpellCheckingEnabled = false
    textView.isVerticallyResizable = false
    textView.isHorizontallyResizable = false
    textView.textContainerInset = .zero
    textView.textContainer?.lineFragmentPadding = 0
    textView.textContainer?.widthTracksTextView = true
    textView.textContainer?.heightTracksTextView = false
    textView.textContainer?.containerSize = CGSize(width: editFrame.width, height: 100_000)
    textView.font = object.textFormat.attributes(code: object.codeStyle != nil)[.font] as? NSFont
    textView.textColor = color.ns
    textView.backgroundColor = NSColor(srgbRed: 0.994, green: 1, blue: 0.994, alpha: 1)
    textView.insertionPointColor = .black
    textView.drawsBackground = true
    textView.string = text
    let style = NSMutableParagraphStyle()
    style.alignment = (object.alignment ?? .natural).value
    textView.defaultParagraphStyle = style
    textView.alignment = style.alignment
    var attributes = object.textFormat.attributes()
    attributes[.font] = textView.font!
    if textView.string.utf16.count > 0 {
      textView.textStorage?.setAttributes(
        attributes, range: NSRange(location: 0, length: textView.string.utf16.count))
    }
    textView.typingAttributes = attributes
    textView.delegate = self
    if let style = object.codeStyle {
      tintEditor(textView, format: object.textFormat, enabled: style)
    }
    if let cell = cellEdit, let grid = cell.object.table {
      let row = 1 + cell.index / grid.columns, column = 1 + cell.index % grid.columns
      textView.setAccessibilityLabel("Table, row \(row), column \(column)")
    } else {
      textView.setAccessibilityLabel(object.codeStyle == nil ? "Notebook text" : "Code block")
    }
    textView.wantsLayer = true
    textView.layer?.borderWidth = 0.65
    textView.layer?.borderColor = appAccent.cgColor
    editing = TextEdit(object: object, view: textView, existing: existing != nil)
    addSubview(textView)
    window?.makeFirstResponder(textView)
    textView.setSelectedRange(NSRange(location: text.utf16.count, length: 0))
    invalidate(object.frame)
    positionDidChange?()
  }

  func undoManager(for view: NSTextView) -> UndoManager? { textHistory }

  func rememberInteraction(in position: inout ViewPosition) {
    position.tool = tool.rawValue
    position.selection =
      selection.isEmpty ? nil : selection.sorted { $0.uuidString < $1.uuidString }
    if let editing {
      position.editing = cellEdit?.object.id ?? editing.object.id
      position.cell = cellEdit?.index
      let range = editing.view.selectedRange()
      position.caret = range.location
      position.selectionLength = range.length
    }
  }

  func restoreInteraction(_ position: ViewPosition) {
    tool = NoteTool(rawValue: position.tool ?? "") ?? .brush
    setSelection(Set(position.selection ?? []).intersection(notebook.objects.map(\.id)))
    if let id = position.editing, let object = notebook.objects.first(where: { $0.id == id }),
      case .text = object.content
    {
      if object.table != nil {
        guard let cell = position.cell else { return }
        beginCell(at: object.frame.origin, object: object, index: cell)
      } else {
        startText(at: object.frame.origin, existing: object)
      }
      if let view = editing?.view {
        let length = view.string.utf16.count
        let start = max(0, min(length, position.caret ?? length))
        view.setSelectedRange(
          NSRange(
            location: start, length: min(max(0, position.selectionLength ?? 0), length - start)))
      }
    }
  }

  func textViewDidChangeSelection(_ notification: Notification) { positionDidChange?() }

  var saveSnapshot: Notebook {
    var copy = notebook
    if let turn=rotationStart {copy.objects=turn.before}
    if let cellEdit, let editing,
      let i = copy.objects.firstIndex(where: { $0.id == cellEdit.object.id })
    {
      copy.objects[i].table?.cells[cellEdit.index] = editing.view.string
    } else if let editing {
      let view = editing.view
      if case .text(_, let color, let size) = editing.object.content {
        var object = editing.object
        object.content = .text(view.string, color, size)
        applyEditorFrame(view.frame, to: &object)
        let empty = view.string.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        if let index = copy.objects.firstIndex(where: { $0.id == object.id }) {
          if empty { copy.objects.remove(at: index) } else { copy.objects[index] = object }
        } else if !empty {
          copy.objects.append(object)
        }
      }
    }
    if !copy.objects.contains(where: { $0.id == draftID }), let object = draftInk() {
      copy.objects.append(object)
    }
    return copy
  }

  private func tintEditor(_ view: NSTextView, format: NotebookTextFormat, enabled: Bool) {
    guard let manager = view.layoutManager else { return }
    let value = CodeFormat.attributed(view.string, format: format, highlighted: enabled)
    let range = NSRange(location: 0, length: value.length)
    manager.removeTemporaryAttribute(.foregroundColor, forCharacterRange: range)
    value.enumerateAttribute(.foregroundColor, in: range) { color, r, _ in
      if let color {
        manager.addTemporaryAttribute(.foregroundColor, value: color, forCharacterRange: r)
      }
    }
  }

  func textDidChange(_ notification: Notification) {
    guard let editing else { return }
    let view = editing.view
    if let style = editing.object.codeStyle {
      tintEditor(view, format: editing.object.textFormat, enabled: style)
    }
    if cellEdit == nil, let container = view.textContainer, let layout = view.layoutManager {
      layout.ensureLayout(for: container)
      let height = max(24, layout.usedRect(for: container).maxY + 6)
      if abs(height - view.frame.height) > 0.5 {
        view.setFrameSize(CGSize(width: view.frame.width, height: height))
      }
    }
    notebook.revision += 1
    didEdit?()
  }

  func finishText(cancel: Bool = false) {
    guard let editing else { return }
    self.editing = nil
    positionDidChange?()
    let view = editing.view
    if window?.firstResponder === view { window?.makeFirstResponder(self) }
    view.removeFromSuperview()
    invalidate(editing.object.frame.union(view.frame))
    if let cell = cellEdit {
      cellEdit = nil
      if !cancel, let i = notebook.objects.firstIndex(where: { $0.id == cell.object.id }) {
        var next = notebook.objects
        next[i].table?.cells[cell.index] = view.string
        didChange(from: notebook.objects, to: next, name: "Edit Table Cell")
      } else if cancel {
        notebook.revision += 1
        didEdit?()
      }
      setSelection([cell.object.id])
      return
    }
    if cancel {
      notebook.revision += 1
      didEdit?()
      return
    }
    guard case .text(let oldText, let color, let size) = editing.object.content else { return }
    let isEmpty = view.string.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    if !editing.existing && isEmpty { return }
    if editing.existing && view.string == oldText { return }
    var object = editing.object
    object.content = .text(view.string, color, size)
    applyEditorFrame(view.frame, to: &object)
    var next = notebook.objects
    if let index = next.firstIndex(where: { $0.id == object.id }) {
      if isEmpty { next.remove(at: index) } else { next[index] = object }
    } else {
      next.append(object)
    }
    didChange(from: notebook.objects, to: next, name: editing.existing ? "Edit Text" : "Add Text")
  }

  private func draftInk() -> NoteObject? {
    guard let color = inkColor else { return nil }
    var object = NoteObject.ink(
      strokeStyle.fittedInk(ink, smoothing: inkSmoothing, times: inkTimes, lifted: brushLifted,
                            marker: tool == .marker), color: color, id: draftID)
    object?.inkNib = strokeStyle.inkNib
    object?.ballpointWidth = ballpointWidth
    if ballpointWidth != nil && inkFlow < 1 { object?.opacity = inkFlow }
    if tool == .marker {
      object?.instrument = "marker"
      object?.opacity = preferences.markerOpacity
    }
    return object
  }
  private func measure(_ frame: CGRect, at point: CGPoint, fixed: CGPoint) {
    guard preferences.guides else { return }
    let feedback = resizeFeedback(frame, targets: guideTargets, fixed: fixed, tolerance: 4 / scale)
    updateGuides(feedback.guides)
    var text = String(format: "%.1f × %.1f mm", frame.width * 25.4 / 72, frame.height * 25.4 / 72)
    if !feedback.matches.isEmpty { text += " · " + feedback.matches.joined(separator: "+") }
    let label = NSAttributedString(
      string: text,
      attributes: [.font: NSFont.systemFont(ofSize: 11 / scale), .foregroundColor: NSColor.white])
    let w = label.size().width + 12 / scale, h = label.size().height + 6 / scale
    let f = CGRect(
      x: max(visibleRect.minX, min(visibleRect.maxX - w, point.x + 10 / scale)),
      y: max(visibleRect.minY, min(visibleRect.maxY - h, point.y + 12 / scale)), width: w, height: h
    )
    if let old = measurement { invalidate(old.frame) }
    measurement = (label, f)
    invalidate(f)
  }
  private func updateGuides(_ next: [AlignGuide]) {
    guard activeGuides != next else { return }
    for g in activeGuides + next { invalidate(g.bounds, padding: 2 / scale) }
    activeGuides = next
  }
  private func updateBlock(to point: CGPoint, shift: Bool) {
    guard let start = gestureOrigin else { return }
    if let old = blockPreview { invalidate(old.frame) }
    if tool == .shapes {
      let p = CGPoint(x: min(paperSize.width - 3, max(3, point.x)), y: max(3, point.y))
      blockPreview =
        start.distance(to: p) > 1
        ? shapeInk(
          start, p, shape: preferences.shape, constrained: shift || preferences.constrain,
          width: preferences.shapeWidth, color: currentColor) : nil
    } else {
      var f = rectBetween(start, point)
      if start.distance(to: point) < 4 / scale {
        f = CGRect(origin: start, size: preferences.tableSize)
      }
      f.size.width = min(paperSize.width, max(36, f.width))
      f.size.height = min(paperSize.height, max(18, f.height))
      f.origin.x = max(0, min(paperSize.width - f.width, f.minX))
      blockPreview = newTable(frame: f, grid: preferences.grid)
    }
    if let next = blockPreview { invalidate(next.frame) }
  }
  private func newTable(frame: CGRect, grid: TableGrid) -> NoteObject {
    let format = preferences.tableFormat
    return NoteObject(
      frame: frame, content: .text("", format.color, format.size),
      alignment: format.alignment, textTraits: format.traits, table: grid)
  }

  func insertGrid(rows: Int, columns: Int) {
    let grid = TableGrid(
      rows: rows, columns: columns, header: selectedObject?.table?.header ?? preferences.grid.header
    )
    preferences.grid = grid
    let size = CGSize(
      width: min(paperSize.width - 8, CGFloat(columns) * 72), height: CGFloat(rows) * 28)
    var origin = insertionOrigin
    origin.x = min(origin.x, paperSize.width - size.width)
    insert([newTable(frame: CGRect(origin: origin, size: size), grid: grid)], name: "Insert Table")
  }

  func formatTarget(table: Bool) -> NoteObject? {
    guard let object = selectedObject, case .text = object.content else { return nil }
    return table
      ? (object.table == nil ? nil : object)
      : (object.table == nil || formatCell != nil ? object : nil)
  }
  func currentFormat(table: Bool) -> NotebookTextFormat {
    if !table, let editing { return editing.object.textFormat }
    guard let object = formatTarget(table: table) else {
      return table ? preferences.tableFormat : preferences.labelFormat
    }
    if !table, let i = formatCell, let grid = object.table {
      return grid.formats?[grid.key(i)] ?? object.textFormat
    }
    return object.textFormat
  }
  func changeFormat(table: Bool, _ edit: (inout NotebookTextFormat) -> Void) {
    var style = currentFormat(table: table)
    edit(&style)
    guard var object = formatTarget(table: table),
      let i = notebook.objects.firstIndex(where: { $0.id == object.id })
    else {
      if table { preferences.tableFormat = style } else { preferences.labelFormat = style }
      return
    }
    if !table, let cell = formatCell, var grid = object.table {
      if grid.formats == nil { grid.formats = [:] }
      let key = grid.key(cell)
      grid.formats?[key] = style
      object.table = grid
    } else {
      object.textFormat = style
      if let overrides = object.table?.formats {
        object.table?.formats = overrides.mapValues {
          var f = $0; edit(&f); return f
        }
      }
      if object.table == nil, object.layoutFrame == nil,
        case .text(let value, _, _) = object.content
      {
        if object.codeStyle != nil {
          sizeCode(&object)
        } else {
          let string = NSAttributedString(string: value, attributes: style.attributes())
          object.frame.size.height = max(
            24,
            ceil(
              string.boundingRect(
                with: CGSize(width: object.frame.width, height: 100000),
                options: [.usesLineFragmentOrigin, .usesFontLeading]
              ).height) + 7)
        }
      }
    }
    var next = notebook.objects
    next[i] = object
    didChange(from: notebook.objects, to: next, name: "Format Text")
  }
  func configureTable(rows: Int, columns: Int, header: Bool, size: CGSize) {
    preferences.grid = TableGrid(rows: rows, columns: columns, header: header)
    preferences.tableSize = CGSize(
      width: min(paperSize.width, max(36, size.width)),
      height: min(paperSize.height, max(18, size.height)))
    guard var o = selectedObject, let grid = o.table,
      let index = notebook.objects.firstIndex(where: { $0.id == o.id })
    else { return }
    o.table = grid.resized(rows: rows, columns: columns, header: header)
    o.frame.size = preferences.tableSize
    o.frame.origin.x = min(o.frame.minX, paperSize.width - o.frame.width)
    o.layoutFrame = nil
    var next = notebook.objects
    next[index] = o
    didChange(from: notebook.objects, to: next, name: "Change Table")
  }
  private func beginCell(at point: CGPoint, object: NoteObject, index: Int? = nil) {
    guard let grid = object.table else {
      return
    }
    let layout = object.uprightFrame
    let local = rotatePoint(point, around: CGPoint(x:layout.midX, y:layout.midY), degrees: -(object.rotation ?? 0))
    guard
      let i = index
        ?? grid.cells.indices.first(where: { grid.cell($0, in: layout).contains(local) }),
      grid.cells.indices.contains(i)
    else { return }
    let visible = (object.rotation ?? 0) == 0 ? object.frame : layout
    let f = grid.cell(i, in: layout).intersection(visible).insetBy(dx: 2, dy: 1)
    guard f.width > 0 && f.height > 0 else { return }
    let style = grid.formats?[grid.key(i)] ?? object.textFormat
    let proxy = NoteObject(
      id: object.id, frame: f,
      content: .text(
        grid.cells[i], style.color, min(style.size, grid.cell(i, in: layout).height * 0.64)),
      alignment: style.alignment,
      textTraits: style.traits | (grid.header && i < grid.columns ? 1 : 0))
    cellEdit = (object, i)
    startText(at: f.origin, existing: proxy)
  }
  @discardableResult func advanceCell(backward: Bool) -> Bool {
    guard let cell = cellEdit else { return false }
    finishText()
    guard let object = selectedObject, let grid = object.table else { return true }
    let index = cell.index + (backward ? -1 : 1)
    if grid.cells.indices.contains(index) { beginCell(at: .zero, object: object, index: index) }
    return true
  }
  private func applyEditorFrame(_ frame: CGRect, to object: inout NoteObject) {
    let angle = object.rotation ?? 0
    object.frame = frame
    if angle != 0 { object.rotation = nil; object.rotationAspect = nil; object.layoutFrame = nil }
    sizeCode(&object)
    if angle != 0 { object = object.rotated(to: angle) }
  }
  private func sizeCode(_ o: inout NoteObject) {
    if o.codeStyle == nil, o.table == nil, case .text(let value, let color, let size) = o.content {
      let (source, recognized) = CodeFormat.recognize(value)
      if recognized {
        o.codeStyle = true
        o.content = .text(source, color, size)
      }
    }
    guard let style = o.codeStyle, case .text(let value, _, _) = o.content else { return }
    let h = CodeFormat.attributed(value, format: o.textFormat, highlighted: style).boundingRect(
      with: CGSize(width: max(1, o.frame.width - 10), height: 100000),
      options: [.usesLineFragmentOrigin, .usesFontLeading]
    ).height
    o.frame.size.height = max(24, ceil(h) + 8)
  }
  private func updateCodeButton() {
    codeButton?.removeFromSuperview()
    codeButton = nil
    guard [.selector, .text].contains(effectiveTool), let o = selectedObject,
      let style = o.codeStyle
    else { return }
    let b = NSButton(title: "</>", target: self, action: #selector(toggleCodeStyle(_:)))
    b.toolTip = style ? "Turn syntax colors off" : "Turn syntax colors on"
    b.setAccessibilityLabel(b.toolTip!)
    b.bezelStyle = .accessoryBarAction
    let u = 1 / max(0.1, scale)
    b.frame = CGRect(
      x: o.frame.maxX - 33 * u, y: max(0, o.frame.minY - 18 * u), width: 33 * u, height: 18 * u)
    addSubview(b)
    codeButton = b
  }
  @objc private func toggleCodeStyle(_ sender: Any?) {
    finishText()
    guard let o = selectedObject, let style = o.codeStyle,
      let i = notebook.objects.firstIndex(where: { $0.id == o.id })
    else { return }
    var next = notebook.objects
    next[i].codeStyle = !style
    didChange(from: notebook.objects, to: next, name: "Toggle Syntax Colors")
    updateCodeButton()
  }

  override func keyDown(with event: NSEvent) {
    switch event.keyCode {
    case 51, 117: delete(nil)
    case 53:
      if isSelecting {
        if let originalObjects { notebook.objects = originalObjects }
        finishGesture()
        needsDisplay = true
      }
      setSelection([])
    default: super.keyDown(with: event)
    }
  }
}

extension NoteCanvas {
  func setReferences(_ value: ReferenceShelf) {
    guard notebook.referenceShelf != value else { return }
    notebook.referenceShelf = value; notebook.revision += 1; didEdit?()
  }
  func addReferenceToPage(_ data: Data) {
    _ = importImage(data, at: insertionOrigin)
  }
  func replacePaper(_ original: NoteObject, with data: Data, restore: Bool) {
    guard let i = notebook.objects.firstIndex(of: original), case .image(let old) = original.content
    else { return }
    var list = notebook.objects; list[i].originalImage = restore ? nil : old;
    list[i].content = .image(data)
    didChange(
      from: notebook.objects, to: list,
      name: restore ? "Restore Paper Background" : "Remove Paper Background")
  }
  private func practiceStart(_ page: Int) -> WritingSpot {
    WritingSpot(zoom: readingPosition?()?.zoom ?? 1, x: 0, y: CGFloat(page) * paperSize.height, page: page)
  }
  @objc private func openPractice(_ sender: NSMenuItem) {
    setSelection([]); chooseTool(.brush); visitPractice?(practiceStart(sender.tag))
  }
  @objc func practiceAgain(_ sender: Any?) {
    guard let area = referenceRegion ?? selectedBounds, area.width > 0, area.height > 0,
      let png = selectionSnapshot()
    else { return }
    let from = max(0, Int(floor(area.minY / paperSize.height)))
    let page = max(from + 1, notebook.usedPages)
    guard page < 99_999 else { NSSound.beep(); return }
    let factor = min(1, (paperSize.width - 88) / area.width, paperSize.height * 0.52 / area.height)
    let frame = CGRect(
      x: 54, y: CGFloat(page) * paperSize.height + 24, width: area.width * factor,
      height: area.height * factor)
    var next = notebook
    next.minimumPages = page + 1
    next.objects.append(NoteObject(frame: frame, content: .image(png)))
    var designs = next.pagePaper ?? [:]; designs[page] = PaperDesign(); next.pagePaper = designs
    next.practiceLinks =
      (next.practiceLinks ?? []) + [
        PracticeLink(
          source: from, page: page,
          question: area.offsetBy(dx: 0, dy: -CGFloat(from) * paperSize.height),
          selectedIDs: Array(selection))
      ]
    let old = notebook.usedPages
    let order = (0...page).map { $0 < old ? Optional($0) : nil }
    applyPageOrder(next, order: order, name: "Practice Again", practice: practiceStart(page))
    chooseTool(.brush)
  }
  func selectionSnapshot() -> Data? {
    guard let f = referenceRegion ?? selectedBounds, f.width > 0, f.height > 0 else { return nil }
    let factor = min(3, 4096 / max(f.width, f.height)), w = max(1, Int(ceil(f.width * factor))),
      h = max(1, Int(ceil(f.height * factor)))
    guard
      let c = CGContext(
        data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0,
        space: CGColorSpaceCreateDeviceRGB(),
        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
    else { return nil }
    c.scaleBy(x: CGFloat(w) / f.width, y: -CGFloat(h) / f.height);
    c.translateBy(x: -f.minX, y: -f.maxY)
    if referenceRegion != nil {
      let first = max(0, Int(floor(f.minY / paperSize.height))),
        end = max(first + 1, Int(ceil(f.maxY / paperSize.height)))
      for p in first..<end {
        renderer.draw(
          page: p, design: notebook.paper(on: p), sourceIndex: notebook.sourceIndex(on: p),
          originalScale: notebook.originalPDFScale == true, context: c)
      }
    }
    for o in notebook.objects
    where (referenceRegion != nil || selection.contains(o.id)) && f.intersects(o.frame) {
      renderer.draw(o, context: c)
    }
    return c.makeImage().flatMap {
      NSBitmapImageRep(cgImage: $0).representation(using: .png, properties: [:])
    }
  }
  func handlesSelectionControl(at point: CGPoint) -> Bool {
    return rotationStart != nil
      || [rotationHandle, selectionCorner, practiceButton].contains {
        !$0.isHidden && $0.frame.contains(point)
      }
  }
  private func configureSelectionButtons() {
    for (b, label, symbol) in [
      (selectionCorner, "Selection actions", "ellipsis"),
      (rotationHandle, "Rotate selection", "arrow.clockwise"),
    ] {
      b.image = NSImage(systemSymbolName: symbol, accessibilityDescription: label);
      b.setAccessibilityLabel(label); b.bezelStyle = .regularSquare
      b.isBordered = false; b.wantsLayer = true;
      b.layer?.backgroundColor = NSColor(srgbRed: 0.13, green: 0.28, blue: 0.25, alpha: 1).cgColor;
      b.contentTintColor = .white; b.isHidden = true; addSubview(b)
    }
    practiceButton.title = "Practice Again"
    practiceButton.target = self; practiceButton.action = #selector(practiceAgain(_:))
    practiceButton.setAccessibilityLabel("Practice Again")
    practiceButton.isBordered = false; practiceButton.wantsLayer = true
    practiceButton.layer?.backgroundColor = selectionCorner.layer?.backgroundColor
    practiceButton.contentTintColor = .white; practiceButton.isHidden = true;
    addSubview(practiceButton)
    selectionCorner.target = self; selectionCorner.action = #selector(cornerMenu(_:))
    rotationHandle.toolTip = "Drag to rotate. Click for an exact angle."
    rotationHandle.begin = { [weak self] e in
      guard let self, let o = self.selectedObject else { return }
      self.rotationStart = (
        o, self.notebook.objects, self.convert(e.locationInWindow, from: nil), false
      )
    }
    rotationHandle.move = { [weak self] e in self?.dragRotation(e) }
    rotationHandle.end = { [weak self] e in
      guard let self, self.rotationStart != nil else { return }
      self.dragRotation(e)
      guard let start = self.rotationStart else { return }; self.rotationStart = nil;
      self.needsDisplay = true
      if start.changed {
        self.didChange(from: start.before, to: self.notebook.objects, name: "Rotate Selection")
      } else {
        self.showExactAngle()
      }
    }
    rotationHandle.exact = { [weak self] in self?.showExactAngle() }
  }
  private func dragRotation(_ event: NSEvent) {
    guard let source = rotationStart,
      let i = source.before.firstIndex(where: { $0.id == source.object.id })
    else { return }
    let p = convert(event.locationInWindow, from: nil), f = source.object.frame
    if !source.changed && p.distance(to: source.point) * scale < 3 { return }
    func angle(_ p: CGPoint) -> CGFloat { atan2(p.y - f.midY, p.x - f.midX) * 180 / .pi }
    let raw = angle(p) - angle(source.point) + (source.object.rotation ?? 0),
      snap = (raw / 90).rounded() * 90
    let value =
      event.modifierFlags.contains(.shift)
      ? (raw / 15).rounded() * 15 : abs(raw - snap) <= 2 ? snap : raw
    notebook.objects[i] = source.object.rotated(to: value); rotationStart?.changed = true;
    needsDisplay = true
  }
  private func updateSelectionButtons() {
    let show = active && effectiveTool == .selector && editing == nil
    guard show, let f = referenceRegion ?? selectedBounds, visibleRect.intersects(f) else {
      selectionCorner.isHidden = true; practiceButton.isHidden = true;
      rotationHandle.isHidden = true; return
    }
    let k = max(0.1, scale), v = visibleRect
    let margin = 3 / k, height = 24 / k
    let paper = v.insetBy(dx: margin, dy: margin)
    let mark = f.insetBy(dx: -12 / k, dy: -12 / k)
    func pinned(_ x: CGFloat, _ y: CGFloat, width: CGFloat) -> CGRect {
      let w = width / k
      return CGRect(
        x: max(paper.minX, min(paper.maxX - w, x - w / 2)),
        y: max(paper.minY, min(paper.maxY - height, y - height / 2)),
        width: w, height: height)
    }
    func place(_ b: NSButton, _ rect: CGRect) {
      if b.frame != rect { b.frame = rect }
      b.layer?.cornerRadius = b === rotationHandle ? 12 / k : 5 / k
      b.isHidden = false
    }
    var corner = pinned(mark.maxX + 15 / k, mark.minY - height / 2, width: 30)
    if corner.intersects(mark), mark.minX - 30 / k >= paper.minX {
      corner = pinned(mark.minX - 15 / k, corner.midY, width: 30)
    }
    place(selectionCorner, corner)
    var handles = [corner]
    if referenceRegion == nil, let o = selectedObject {
      let a = (o.rotation ?? 0) * .pi / 180, reach = o.uprightFrame.height / 2 + 24 / k
      let dx = sin(a) * reach, dy = -cos(a) * reach
      // Compare final frames. Scrolling can pin both buttons to the same corner.
      let preferred = pinned(f.midX + dx, f.midY + dy, width: 24)
      let candidates = [
        preferred,
        pinned(corner.minX - 16 / k, corner.midY, width: 24),
        pinned(corner.maxX + 16 / k, corner.midY, width: 24),
        pinned(f.midX - dx, f.midY - dy, width: 24),
        pinned(corner.midX, corner.maxY + 16 / k, width: 24),
        pinned(corner.midX, corner.minY - 16 / k, width: 24),
      ].filter { !corner.insetBy(dx: -margin, dy: -margin).intersects($0) }
      let best = candidates.first { rect in
        !rect.intersects(mark) || (rect == preferred &&
          abs(rect.midX - f.midX - dx) < 0.001 && abs(rect.midY - f.midY - dy) < 0.001)
      }
      if let handle = best ?? candidates.first {
        place(rotationHandle, handle)
        handles.append(handle)
      } else {
        rotationHandle.isHidden = true
      }
    } else {
      rotationHandle.isHidden = true
    }
    var practice = pinned(f.minX + 52 / k, mark.maxY + height / 2, width: 104)
    practice.origin.y = mark.maxY
    for rect in handles where rect.maxX + margin > practice.minX && rect.minX - margin < practice.maxX {
      practice.origin.y = max(practice.minY, rect.maxY + 4 / k)
    }
    if rotationStart == nil && paper.contains(practice) {
      place(practiceButton, practice)
      practiceButton.font = .systemFont(ofSize: 12 / k, weight: .medium)
    } else {
      practiceButton.isHidden = true
    }
  }
  @objc private func cornerMenu(_ sender: NSButton) {
    let menu = NSMenu()
    func add(_ label: String, _ action: Selector) {
      let item = menu.addItem(withTitle: label, action: action, keyEquivalent: "");
      item.target = self
    }
    add("Practice Again", #selector(practiceAgain(_:)))
    if let area = referenceRegion ?? selectedBounds {
      let source = max(0, Int(floor(area.minY / paperSize.height)))
      let local = area.offsetBy(dx: 0, dy: -CGFloat(source) * paperSize.height)
      for link in notebook.practiceLinks ?? [] where link.source == source {
        let sameIDs = !selection.isEmpty && Set(link.selectedIDs ?? []) == selection
        let sameRegion = link.question.map {
          abs($0.minX-local.minX)<4 && abs($0.minY-local.minY)<4 &&
          abs($0.width-local.width)<6 && abs($0.height-local.height)<6
        } ?? false
        if sameIDs || sameRegion {
          let item = menu.addItem(
            withTitle: "Open attempt · Page " + String(link.page + 1),
            action: #selector(openPractice(_:)), keyEquivalent: "")
          item.target = self; item.tag = link.page
        }
      }
    }
    add("Keep as Reference", #selector(pinSelection(_:)))
    if selectedBounds != nil {
      add("Layer Order",#selector(showLayers(_:)))
      if let o = selectedObject, case .image = o.content {
        add(
          o.originalImage == nil ? "Remove Paper Background" : "Restore Paper Background",
          #selector(backgroundSelection(_:)))
      }
      add("Copy", #selector(copy(_:))); add("Delete Selection", #selector(delete(_:)))
    }
    menu.popUp(positioning: nil, at: CGPoint(x: 0, y: sender.bounds.maxY), in: sender)
  }
  private func neighbor(of o: NoteObject, direction: Int, in f: CGRect) -> Int? {
    let peers = notebook.objects.indices.filter { notebook.objects[$0].frame.intersects(f) }
    guard let idx = peers.firstIndex(where: { notebook.objects[$0].id == o.id }),
      peers.indices.contains(idx + direction)
    else { return nil }
    return peers[idx + direction]
  }
  @objc private func showLayers(_ sender: Any?) {
    guard let area=selectedBounds else {return}
    let pane=LayerListController()
    pane.entries=notebook.objects.reversed().filter{$0.frame.intersects(area)}.map { o in
      let label:String
      switch o.content {
      case .image: label="Photo"
      case .ink: label=o.instrument=="shape" ? "Shape" : o.instrument=="marker" ? "Highlighter" : "Handwriting"
      case .text(let text,_,_): label=o.table != nil ? "Table" : o.codeStyle != nil ? "Code" : String(text.prefix(38))
      }
      return .init(id:o.id,name:label,selected:selection.contains(o.id))
    }
    pane.move={ [weak self] id,direction in
      guard let self,let i=self.notebook.objects.firstIndex(where:{$0.id==id}),
        let j=self.neighbor(of:self.notebook.objects[i],direction:direction,in:area) else{return}
      var list=self.notebook.objects
      let object=list.remove(at:i);list.insert(object,at:j)
      self.didChange(from:self.notebook.objects,to:list,name:"Change Layer Order")
    }
    layersPopover?.close()
    let pop=NSPopover();pop.behavior = .transient;pop.contentViewController=pane
    pop.contentSize=pane.view.fittingSize;layersPopover=pop
    pop.show(relativeTo:selectionCorner.bounds,of:selectionCorner,preferredEdge:.maxY)
  }
  @objc private func pinSelection(_ sender: Any?) {
    if let data = selectionSnapshot() {
      pinReference?(data, referenceRegion == nil ? "Page selection" : "Page clip")
    }
  }
  @objc private func backgroundSelection(_ sender: Any?) {
    if let o = selectedObject { cleanReference?(o) }
  }
  private func showExactAngle() {
    guard let o = selectedObject else { return }
    let pane = NSViewController(), field = NSTextField(string: "\(Int(o.rotation ?? 0))")
    let done = NSButton(title: "Done", target: self, action: #selector(applyAngle(_:)))
    func quarterTurn(_ delta: Int) -> NSButton {
      let b = NSButton(
        title: delta < 0 ? "−90°" : "+90°", target: self, action: #selector(stepAngle(_:)))
      b.tag = delta
      return b
    }
    let slider = RotationSlider(
      value: Double(o.rotation ?? 0), minValue: -180, maxValue: 180, target: self,
      action: #selector(slideAngle(_:)))
    slider.setAccessibilityLabel("Rotation in degrees")
    slider.isContinuous = true
    slider.begin = { [weak self] in
      guard let self, let object = self.selectedObject else { return }
      self.rotationStart = (object, self.notebook.objects, .zero, false)
    }
    slider.end = { [weak self] in
      guard let self, let start = self.rotationStart else { return }
      self.rotationStart = nil
      if start.changed {
        self.didChange(from: start.before, to: self.notebook.objects, name: "Rotate Selection")
      }
      self.needsDisplay = true
    }
    let row = NSStackView(views: [quarterTurn(-90), field, quarterTurn(90), done])
    row.spacing = 6
    field.widthAnchor.constraint(equalToConstant: 52).isActive = true
    field.setAccessibilityLabel("Angle in degrees"); field.target = self;
    field.action = #selector(applyAngle(_:))
    let stack = NSStackView(views: [row, slider]); stack.orientation = .vertical
    stack.edgeInsets = NSEdgeInsets(top: 8, left: 10, bottom: 8, right: 10)
    slider.widthAnchor.constraint(equalTo: row.widthAnchor).isActive = true
    pane.view = stack; let pop = NSPopover(); pop.behavior = .transient;
    pop.contentViewController = pane; pop.contentSize = stack.fittingSize
    anglePopover = pop; angleField = field;
    pop.show(relativeTo: rotationHandle.bounds, of: rotationHandle, preferredEdge: .maxY);
    field.selectText(nil)
  }
  @objc private func slideAngle(_ slider: NSSlider) {
    guard let o = selectedObject, let i = notebook.objects.firstIndex(where: { $0.id == o.id })
    else { return }
    let value = NoteObject.normalAngle(slider.doubleValue)
    angleField?.integerValue = Int(value)
    if let start = rotationStart {
      notebook.objects[i] = start.object.rotated(to: value); rotationStart?.changed = true;
      needsDisplay = true
    } else {
      var next = notebook.objects; next[i] = o.rotated(to: value)
      didChange(from: notebook.objects, to: next, name: "Rotate Selection")
    }
  }
  @objc private func stepAngle(_ button: NSButton) {
    guard let o = selectedObject else { return }
    angleField?.integerValue = Int(NoteObject.normalAngle((o.rotation ?? 0) + CGFloat(button.tag)))
    applyAngle(button)
  }
  @objc private func applyAngle(_ sender: Any?) {
    guard let o = selectedObject, let value = Double(angleField?.stringValue ?? ""), value.isFinite
    else { return }
    didChange(
      from: notebook.objects,
      to: notebook.objects.map { $0.id == o.id ? o.rotated(to: value) : $0 },
      name: "Rotate Selection");
    anglePopover?.close()
  }
}
