// In-app purchases for the Capacitor iOS app, on StoreKit 2 (iOS 15+).
//
// One consumable today: the ad-free board (docs/PURCHASES.md). A purchase is tied to one board
// through StoreKit's appAccountToken, which the app sets to the board's id (a UUID). The server
// confirms every transaction with Apple's App Store Server API before it grants anything, so the
// transaction stays unfinished until the web layer calls finish(); anything left unfinished is
// listed by unfinished() the next time the editor opens, and confirmed then.
//
// Setup (see docs/PURCHASES.md and docs/APP_STORE.md):
//   1. Copy this file into ios/App/App/ (next to PasskeyPlugin.swift).
//   2. Register it in MainViewController:
//        bridge?.registerPluginInstance(PurchasesPlugin())
//   3. Create the consumable in App Store Connect with the product id the server expects
//      (APPLE_PRODUCT_ADFREE, default com.playsquarespool.app.adfree_board) and add the
//      In-App Purchase capability to the App target.
//
// NOT YET COMPILED — written without Xcode access; build and test on a device with a sandbox
// tester account.

import Foundation
import Capacitor
import StoreKit

@objc(PurchasesPlugin)
public class PurchasesPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "PurchasesPlugin"
    public let jsName = "Purchases"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "products", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "purchase", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "finish", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "unfinished", returnType: CAPPluginReturnPromise),
    ]

    // products({ ids }) → { products: [{ id, displayPrice, displayName }] }
    @objc func products(_ call: CAPPluginCall) {
        guard #available(iOS 15.0, *) else { return call.reject("In-app purchases need iOS 15 or later") }
        let ids = call.getArray("ids", String.self) ?? []
        Task {
            do {
                let found = try await Product.products(for: ids)
                call.resolve(["products": found.map { ["id": $0.id, "displayPrice": $0.displayPrice, "displayName": $0.displayName] }])
            } catch {
                call.reject("Could not load products: \(error.localizedDescription)")
            }
        }
    }

    // purchase({ id, appAccountToken }) → { state: "purchased", transactionId, productId }
    //                                   | { state: "cancelled" } | { state: "pending" }
    @objc func purchase(_ call: CAPPluginCall) {
        guard #available(iOS 15.0, *) else { return call.reject("In-app purchases need iOS 15 or later") }
        guard let id = call.getString("id") else { return call.reject("Missing product id") }
        var options: Set<Product.PurchaseOption> = []
        if let token = call.getString("appAccountToken"), let uuid = UUID(uuidString: token) {
            options.insert(.appAccountToken(uuid))
        }
        Task {
            do {
                guard let product = try await Product.products(for: [id]).first else {
                    return call.reject("That product is not for sale right now")
                }
                let result = try await product.purchase(options: options)
                switch result {
                case .success(let verification):
                    switch verification {
                    case .verified(let tx):
                        // Left unfinished on purpose: finish() runs once the server has confirmed it.
                        call.resolve(["state": "purchased", "transactionId": String(tx.id), "productId": tx.productID])
                    case .unverified(_, let error):
                        call.reject("Apple could not verify the purchase: \(error.localizedDescription)")
                    }
                case .userCancelled:
                    call.resolve(["state": "cancelled"])
                case .pending:
                    call.resolve(["state": "pending"])
                @unknown default:
                    call.resolve(["state": "cancelled"])
                }
            } catch {
                call.reject("Purchase failed: \(error.localizedDescription)")
            }
        }
    }

    // finish({ transactionId }) → { ok }
    @objc func finish(_ call: CAPPluginCall) {
        guard #available(iOS 15.0, *) else { return call.reject("In-app purchases need iOS 15 or later") }
        guard let idString = call.getString("transactionId"), let id = UInt64(idString) else { return call.reject("Missing transaction id") }
        Task {
            for await result in Transaction.unfinished {
                if case .verified(let tx) = result, tx.id == id {
                    await tx.finish()
                    return call.resolve(["ok": true])
                }
            }
            call.resolve(["ok": false])
        }
    }

    // unfinished() → { transactions: [{ transactionId, productId, appAccountToken }] }
    @objc func unfinished(_ call: CAPPluginCall) {
        guard #available(iOS 15.0, *) else { return call.resolve(["transactions": []]) }
        Task {
            var out: [[String: Any]] = []
            for await result in Transaction.unfinished {
                if case .verified(let tx) = result, tx.revocationDate == nil {
                    out.append(["transactionId": String(tx.id), "productId": tx.productID,
                                "appAccountToken": tx.appAccountToken?.uuidString.lowercased() ?? ""])
                }
            }
            call.resolve(["transactions": out])
        }
    }
}
