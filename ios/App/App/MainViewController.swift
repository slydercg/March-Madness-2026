// The app's bridge view controller. Registers the local PasskeyPlugin, which is
// not an npm package, so Capacitor doesn't pick it up on its own.
// CapacitorView.swift creates this class (see docs/APP_STORE.md).

import UIKit
import Capacitor

class MainViewController: CAPBridgeViewController {
    override open func capacitorDidLoad() {
        bridge?.registerPluginInstance(PasskeyPlugin())
    }
}
