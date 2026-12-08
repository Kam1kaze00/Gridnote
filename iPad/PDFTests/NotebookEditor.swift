import UIKit
import WebKit
import XCTest

@MainActor
func loadedNotebookEditor() async throws -> WKWebView {
    for _ in 0..<200 {
        let windows = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
            .flatMap { $0.windows }
        let editors = windows.compactMap { $0.rootViewController?.viewIfLoaded }
            .flatMap { $0.subviews }.compactMap { $0 as? WKWebView }
        for editor in editors where editor.url?.host == "127.0.0.1" && !editor.isLoading {
            let ready = try? await editor.evaluateJavaScript(
                "location.pathname.startsWith('/app/') && document.readyState === 'complete' && !!document.getElementById('sheet')")
            if ready as? Bool == true { return editor }
        }
        try await Task.sleep(nanoseconds: 200_000_000)
    }
    throw NSError(domain: "Gridnote iPad tests", code: 1,
                  userInfo: [NSLocalizedDescriptionKey: "The bundled notebook editor did not finish loading"])
}
