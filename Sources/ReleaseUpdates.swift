import AppKit
import Sparkle

final class ReleaseUpdates: NSObject, SPUUpdaterDelegate {
  static let shared = ReleaseUpdates()
  private lazy var controller = SPUStandardUpdaterController(
    startingUpdater: true, updaterDelegate: self, userDriverDelegate: nil)
  private(set) var installingBuild: String?
  private var probing = false
  private var requestedDuringProbe = false
  var availabilityChanged: ((Bool) -> Void)?
  private(set) var updateAvailable = false {
    didSet {
      if oldValue != updateAvailable { availabilityChanged?(updateAvailable) }
    }
  }

  func checkAtLaunch() {
    let updater = controller.updater
    guard !updater.sessionInProgress else { return }
    probing = true
    // Sparkle's information-only check validates the feed without presenting its installer.
    updater.checkForUpdateInformation()
  }

  func addCommand(to menu: NSMenu) {
    menu.addItem(withTitle: "Check for Updates…", action: #selector(check(_:)), keyEquivalent: "").target = self
  }

  @objc func check(_ sender: Any?) {
    if probing { requestedDuringProbe = true; return }
    controller.checkForUpdates(sender)
  }

  func updater(_ updater: SPUUpdater, didFindValidUpdate item: SUAppcastItem) {
    updateAvailable = true
  }

  func updaterDidNotFindUpdate(_ updater: SPUUpdater, error: Error) {
    updateAvailable = false
  }

  func updater(_ updater: SPUUpdater, userDidMake choice: SPUUserUpdateChoice,
               forUpdate item: SUAppcastItem, state: SPUUserUpdateState) {
    if choice == .skip { updateAvailable = false }
  }

  func updater(_ updater: SPUUpdater, didFinishUpdateCycleFor updateCheck: SPUUpdateCheck, error: Error?) {
    guard probing else { return }
    probing = false
    if requestedDuringProbe {
      requestedDuringProbe = false
      DispatchQueue.main.async { self.check(nil) }
    }
  }

  func updater(_ updater: SPUUpdater, willInstallUpdate item: SUAppcastItem) {
    installingBuild = item.versionString
  }
}
