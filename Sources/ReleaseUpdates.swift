import AppKit
import Sparkle

final class ReleaseUpdates: NSObject, SPUUpdaterDelegate {
  static let shared = ReleaseUpdates()
  private lazy var controller = SPUStandardUpdaterController(
    startingUpdater: true, updaterDelegate: self, userDriverDelegate: nil)
  private(set) var installingBuild: String?

  func addCommand(to menu: NSMenu) {
    menu.addItem(withTitle: "Check for Updates…", action: #selector(check(_:)), keyEquivalent: "").target = self
  }

  @objc private func check(_ sender: Any?) {
    controller.checkForUpdates(sender)
  }

  func updater(_ updater: SPUUpdater, willInstallUpdate item: SUAppcastItem) {
    installingBuild = item.versionString
  }
}
