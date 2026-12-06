import AppKit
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
  var valid: Bool {
    var roots = Set<String>(), seen = Set<String>()
    for item in items {
      guard !item.id.isEmpty, seen.insert(item.id).inserted, (0...3).contains(item.turns ?? 0),
        (50...250).contains(item.zoom ?? 100) else { return false }
      if let parent = item.parent {
        guard roots.contains(parent), item.png == nil, let r = item.crop, r.count == 4,
          r[0] >= 0, r[1] >= 0, r[2] > 0, r[3] > 0 else { return false }
      } else {
        guard item.png?.isEmpty == false, item.crop == nil else { return false }
        roots.insert(item.id)
      }
    }
    return active.map(seen.contains) ?? true
  }
}

extension NoteObject {
  var uprightFrame: CGRect {
    let full = layoutFrame ?? frame
    guard let angle = rotation, angle != 0, let ratio = rotationAspect else { return full }
    let a = angle * .pi / 180, h = full.width / (abs(cos(a))*ratio + abs(sin(a))), w = h*ratio
    return CGRect(x: full.midX-w/2, y: full.midY-h/2, width: w, height: h)
  }
  static func normalAngle(_ value: CGFloat) -> CGFloat {
    let n = value.rounded().truncatingRemainder(dividingBy: 360)
    return n >= 180 ? n-360 : n < -180 ? n+360 : n
  }
  func rotated(to value: CGFloat) -> Self {
    let angle = Self.normalAngle(value), prior = rotation ?? 0
    guard angle != prior else { return self }
    var next = self
    next.rotation = angle
    let pivot = CGPoint(x: frame.midX, y: frame.midY)
    if case .ink(let points, let color) = content {
      let points = points.map { p -> InkPoint in
        var q = p; q.position = rotatePoint(p.position, around: pivot, degrees:angle-prior);return q
      }
      next.content = .ink(points,color)
      next.frame = points.reduce(CGRect.null) { $0.union($1.bounds) }
    } else {
      let f = uprightFrame, a = angle * .pi / 180
      let w = abs(cos(a))*f.width + abs(sin(a))*f.height
      let h = abs(sin(a))*f.width + abs(cos(a))*f.height
      next.rotationAspect = f.width/f.height
      next.layoutFrame = nil
      next.frame = CGRect(x:pivot.x-w/2,y:pivot.y-h/2,width:w,height:h)
    }
    return next
  }
}
func rotatePoint(_ p: CGPoint, around c: CGPoint, degrees: CGFloat) -> CGPoint {
  let a = degrees * .pi / 180, dx=p.x-c.x, dy=p.y-c.y
  return CGPoint(x:c.x+dx*cos(a)-dy*sin(a),y:c.y+dx*sin(a)+dy*cos(a))
}

final class SelectionTurnButton: NSButton {
  var begin: ((NSEvent)->Void)?
  var move: ((NSEvent)->Void)?
  var end: ((NSEvent)->Void)?
  var exact: (()->Void)?
  override func mouseDown(with event: NSEvent) { window?.makeFirstResponder(self);begin?(event) }
  override func mouseDragged(with event: NSEvent) { move?(event) }
  override func mouseUp(with event: NSEvent) { end?(event) }
  override func accessibilityPerformPress() -> Bool { exact?();return true }
  override func keyDown(with event: NSEvent) {
    if [36,49,76].contains(event.keyCode) { exact?() } else { super.keyDown(with:event) }
  }
}

// Only bundled code can send shelf edits. Images are transferred once; edits such as
// moving a row or changing zoom carry metadata and reuse the notebook's image bytes.
final class ReferenceDock: NSView, WKScriptMessageHandler, WKNavigationDelegate {
  weak var canvas: NoteCanvas?
  var visibility: ((Bool)->Void)?
  private var web: WKWebView?
  private var ready = false
  private var pending: [()->Void] = []
  private var owner: String { canvas?.notebook.id.uuidString ?? "" }

  func prepare() {
    guard web == nil, let url=Bundle.main.url(forResource:"reference",withExtension:"html") else { return }
    let config=WKWebViewConfiguration()
    config.userContentController.add(self, name:"reference")
    let view=WKWebView(frame:bounds,configuration:config)
    view.setValue(false,forKey:"drawsBackground")
    view.autoresizingMask=[.width,.height];view.navigationDelegate=self;addSubview(view);web=view
    view.loadFileURL(url,allowingReadAccessTo:url.deletingLastPathComponent())
  }
  func stop() { web?.configuration.userContentController.removeScriptMessageHandler(forName:"reference") }
  func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy)->Void) {
    decisionHandler(action.request.url == Bundle.main.url(forResource:"reference",withExtension:"html") ? .allow : .cancel)
  }
  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
    ready=false;webView.reload()
  }
  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    ready=true;sync()
    let tasks=pending;pending.removeAll();tasks.forEach { $0() }
  }
  private func execute(_ body: String,_ args: [String:Any]=[:], completion: ((Any?)->Void)?=nil) {
    let id=owner
    let invoke = { [weak self] in
      guard let self, self.owner==id else { return }
      self.web?.callAsyncJavaScript(body,arguments:args,in:nil,in:.page) { result in
        guard self.owner==id else { return }
        switch result {
        case .success(let value):completion?(value)
        case .failure(let e):self.canvas?.reportError?("Reference photos",e)
        }
      }
    }
    prepare()
    if ready { invoke() } else { pending.append(invoke) }
  }
  func sync() {
    guard let canvas, ready else {return}
    let value=canvas.notebook.referenceShelf ?? ReferenceShelf()
    if let data=try? JSONEncoder().encode(value),let json=String(data:data,encoding:.utf8){
      execute("restoreReference(id, JSON.parse(json))",["id":owner,"json":json])
    }
  }
  func show(_ open:Bool){
    guard let canvas else{return}
    var s=canvas.notebook.referenceShelf ?? ReferenceShelf();s.open=open
    canvas.setReferences(s);visibility?(open)
    if open { prepare() };sync()
  }
  func pin(_ data:Data,name:String){
    guard let canvas else{return}
    var s=canvas.notebook.referenceShelf ?? ReferenceShelf()
    let entry=ReferencePhoto(id:UUID().uuidString,name:name,png:data)
    s.items.append(entry);s.active=entry.id;s.open=true
    canvas.setReferences(s);visibility?(true);prepare();sync()
  }
  func clean(_ photo:NoteObject){
    guard case .image(let data)=photo.content else{return}
    if let original=photo.originalImage {canvas?.replacePaper(photo,with:original,restore:true);return}
    execute("return await GridnoteReferences.clearPaper(png)",["png":data.base64EncodedString()]){[weak self] result in
      if let text=result as? String,let next=Data(base64Encoded:text){self?.canvas?.replacePaper(photo,with:next,restore:false)}
    }
  }
  func userContentController(_ userContentController: WKUserContentController,didReceive message:WKScriptMessage){
    guard message.frameInfo.isMainFrame,let m=message.body as? [String:Any],let type=m["type"] as? String,
      m["id"] as? String == owner,let canvas else{return}
    switch type {
    case "change":
      guard let object=m["value"],let data=try? JSONSerialization.data(withJSONObject:object),
        var state=try? JSONDecoder().decode(ReferenceShelf.self,from:data) else{return}
      let old=Dictionary(uniqueKeysWithValues:(canvas.notebook.referenceShelf?.items ?? []).map{($0.id,$0)})
      for i in state.items.indices where state.items[i].parent==nil && state.items[i].png==nil { state.items[i].png=old[state.items[i].id]?.png }
      if state.valid {canvas.setReferences(state);visibility?(state.open)}
    case "pick":
      let id=owner,panel=NSOpenPanel();panel.allowedContentTypes=[.image];panel.allowsMultipleSelection=true
      if let window {panel.beginSheetModal(for:window){[weak self] r in
        guard r == .OK,self?.owner==id else{return}
        for url in panel.urls {do{let data=try PaperRenderer.importImage(Data(contentsOf:url)).data;self?.pin(data,name:url.deletingPathExtension().lastPathComponent)}catch{self?.canvas?.reportError?("Open reference",error)}}
      }}
    case "insert":
      if let str=m["png"] as? String,let data=Data(base64Encoded:str){canvas.addReferenceToPage(data)}
    default:break
    }
  }
}
