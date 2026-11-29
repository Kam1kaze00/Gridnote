import AppKit

struct PublishedRelease: Decodable {
  let tag_name: String
  let draft: Bool
  let prerelease: Bool

  // Gridnote publishes numeric version tags. Compare 1.10 and 1.9 numerically.
  private static func components(_ text: String) -> [Int]? {
    let parts = text.split(separator: ".", omittingEmptySubsequences: false)
    guard (2...3).contains(parts.count) else { return nil }
    var numbers: [Int] = []
    for part in parts {
      guard (1...9).contains(part.count), part.utf8.allSatisfy({ (48...57).contains($0) }),
        let number = Int(part) else { return nil }
      numbers.append(number)
    }
    if numbers.count == 2 { numbers.append(0) }
    return numbers
  }

  var version: String { tag_name.hasPrefix("v") ? String(tag_name.dropFirst()) : tag_name }

  func compare(to installed: String) -> ComparisonResult? {
    guard !draft, !prerelease, let latest = Self.components(version),
      let current = Self.components(installed) else { return nil }
    if latest == current { return .orderedSame }
    return latest.lexicographicallyPrecedes(current) ? .orderedAscending : .orderedDescending
  }
}

final class ReleaseUpdates: NSObject {
  static let shared = ReleaseUpdates()
  private static let releases = URL(string: "https://github.com/Kam1kaze00/Gridnote/releases")!
  private var sheet: NSAlert?

  func addCommand(to menu: NSMenu) {
    menu.addItem(withTitle: "Check for Updates…", action: #selector(check(_:)), keyEquivalent: "").target = self
  }

  @objc private func check(_ sender: Any?) {
    guard sheet == nil, let window = NSApp.keyWindow ?? NSApp.mainWindow else { return }
    let installed = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "development"
    let alert = NSAlert()
    alert.messageText = "Checking for updates…"
    alert.informativeText = "Installed version: " + installed
    alert.addButton(withTitle: "Done")
    let releasesButton = alert.addButton(withTitle: "View Release")
    releasesButton.isEnabled = false
    var link = Self.releases.appendingPathComponent("latest")
    var request = URLRequest(url: URL(string: "https://api.github.com/repos/Kam1kaze00/Gridnote/releases/latest")!,
      cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 12)
    request.setValue("application/vnd.github+json", forHTTPHeaderField: "Accept")
    let task = URLSession.shared.dataTask(with: request) { [weak self, weak alert] data, response, _ in
      DispatchQueue.main.async {
        guard let alert, self?.sheet === alert else { return }
        let status = (response as? HTTPURLResponse)?.statusCode
        if status == 200, let data, let release = try? JSONDecoder().decode(PublishedRelease.self, from: data),
          let order = release.compare(to: installed) {
          link = Self.releases.appendingPathComponent("tag").appendingPathComponent(release.tag_name)
          switch order {
          case .orderedSame:
            alert.messageText = "Gridnote is up to date"
            alert.informativeText = "You have version " + installed + "."
          case .orderedDescending:
            alert.messageText = "Gridnote " + release.version + " is available"
            alert.informativeText = "You have version " + installed + ". Open the release for downloads and changes."
          case .orderedAscending:
            alert.messageText = "Your build is newer"
            alert.informativeText = "You have version " + installed + ". The latest public release is " + release.version + "."
          }
        } else {
          alert.messageText = "Couldn’t check for updates"
          alert.informativeText = (status == 403 || status == 429)
            ? "GitHub is limiting requests. Try again later or view the latest release."
            : "Check your connection and try again, or view the latest release."
        }
        releasesButton.isEnabled = true
        alert.layout()
      }
    }
    sheet = alert
    alert.beginSheetModal(for: window) { [weak self] response in
      task.cancel()
      self?.sheet = nil
      if response == .alertSecondButtonReturn { NSWorkspace.shared.open(link) }
    }
    task.resume()
  }
}
