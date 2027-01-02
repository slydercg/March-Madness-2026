// The app's bridge view controller. Registers the local PasskeyPlugin, PurchasesPlugin and LiveActivityPlugin,
// which are not npm packages, so Capacitor doesn't pick them up on its own.
// CapacitorView.swift creates this class (see docs/APP_STORE.md).

import UIKit
import Capacitor

class MainViewController: CAPBridgeViewController {
    override open func capacitorDidLoad() {
        bridge?.registerPluginInstance(PasskeyPlugin())
        bridge?.registerPluginInstance(PurchasesPlugin())
        bridge?.registerPluginInstance(LiveActivityPlugin())
    }
}
