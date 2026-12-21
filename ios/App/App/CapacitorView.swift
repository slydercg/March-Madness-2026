import SwiftUI
import Capacitor

public struct CapacitorView: UIViewControllerRepresentable {
    // One bridge for the app's lifetime. SwiftUI may call makeUIViewController again when
    // the scene is rebuilt; a fresh MainViewController would mean a fresh WebView, which
    // reloads the page and drops the in-memory session. Reusing the instance keeps the
    // WebView, and the signed-in state, across app switches.
    private static let controller = MainViewController()

    public func makeUIViewController(context: Context) -> CAPBridgeViewController {
        Self.controller
    }

    public func updateUIViewController(_ vc: CAPBridgeViewController, context: Context) {}
}
