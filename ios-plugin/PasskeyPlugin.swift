// Native passkeys for the Capacitor iOS app (iOS 16+).
//
// Why native: WebAuthn inside the Capacitor WKWebView runs on the capacitor://localhost
// origin, which can never match the server's relying-party ID, so navigator.credentials
// fails. ASAuthorization talks to iCloud Keychain directly (Face ID / Touch ID prompt)
// and produces the same JSON the web flow sends, with origin https://<rpId>.
//
// Setup (see docs/APP_STORE.md):
//   1. Copy this file into ios/App/App/ after `npx cap add ios`.
//   2. Add the Associated Domains capability with `webcredentials:<rpId>`.
//   3. Serve /.well-known/apple-app-site-association (the server does this when
//      APPLE_APP_ID is set).
//   4. Register the plugin in MainViewController (Capacitor 6+):
//        override open func capacitorDidLoad() { bridge?.registerPluginInstance(PasskeyPlugin()) }
//
// NOT YET COMPILED — written without Xcode access; build and test on a device.

import Foundation
import Capacitor
import AuthenticationServices

@objc(PasskeyPlugin)
public class PasskeyPlugin: CAPPlugin, CAPBridgedPlugin, ASAuthorizationControllerDelegate,
                            ASAuthorizationControllerPresentationContextProviding {
    public let identifier = "PasskeyPlugin"
    public let jsName = "Passkey"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "create", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "get", returnType: CAPPluginReturnPromise),
    ]

    private var pendingCall: CAPPluginCall?
    private var controller: ASAuthorizationController?

    // MARK: - Registration

    @objc func create(_ call: CAPPluginCall) {
        guard #available(iOS 16.0, *) else { return call.reject("Passkeys need iOS 16 or later") }
        guard let o = call.getObject("options"),
              let rp = o["rp"] as? [String: Any], let rpId = rp["id"] as? String,
              let user = o["user"] as? [String: Any],
              let userName = user["name"] as? String,
              let userIdB64 = user["id"] as? String, let userId = Data(base64URL: userIdB64),
              let challengeB64 = o["challenge"] as? String, let challenge = Data(base64URL: challengeB64)
        else { return call.reject("Invalid registration options") }

        let provider = ASAuthorizationPlatformPublicKeyCredentialProvider(relyingPartyIdentifier: rpId)
        let request = provider.createCredentialRegistrationRequest(challenge: challenge, name: userName, userID: userId)
        request.userVerificationPreference = .required
        if let exclude = o["excludeCredentials"] as? [[String: Any]], #available(iOS 17.4, *) {
            request.excludedCredentials = exclude.compactMap { ($0["id"] as? String).flatMap(Data.init(base64URL:)) }
                .map { ASAuthorizationPlatformPublicKeyCredentialDescriptor(credentialID: $0) }
        }
        perform(request, call: call)
    }

    // MARK: - Assertion

    @objc func get(_ call: CAPPluginCall) {
        guard #available(iOS 16.0, *) else { return call.reject("Passkeys need iOS 16 or later") }
        guard let o = call.getObject("options"),
              let rpId = o["rpId"] as? String,
              let challengeB64 = o["challenge"] as? String, let challenge = Data(base64URL: challengeB64)
        else { return call.reject("Invalid sign-in options") }

        let provider = ASAuthorizationPlatformPublicKeyCredentialProvider(relyingPartyIdentifier: rpId)
        let request = provider.createCredentialAssertionRequest(challenge: challenge)
        request.userVerificationPreference = .required
        if let allow = o["allowCredentials"] as? [[String: Any]] {
            request.allowedCredentials = allow.compactMap { ($0["id"] as? String).flatMap(Data.init(base64URL:)) }
                .map { ASAuthorizationPlatformPublicKeyCredentialDescriptor(credentialID: $0) }
        }
        perform(request, call: call)
    }

    private func perform(_ request: ASAuthorizationRequest, call: CAPPluginCall) {
        if pendingCall != nil { return call.reject("Another passkey request is in progress") }
        pendingCall = call
        DispatchQueue.main.async {
            let c = ASAuthorizationController(authorizationRequests: [request])
            c.delegate = self
            c.presentationContextProvider = self
            self.controller = c
            c.performRequests()
        }
    }

    // MARK: - Delegate → @simplewebauthn JSON shapes

    public func authorizationController(controller: ASAuthorizationController,
                                        didCompleteWithAuthorization authorization: ASAuthorization) {
        defer { pendingCall = nil; self.controller = nil }
        guard let call = pendingCall else { return }
        if #available(iOS 16.0, *),
           let reg = authorization.credential as? ASAuthorizationPlatformPublicKeyCredentialRegistration {
            guard let attestation = reg.rawAttestationObject else { return call.reject("No attestation returned") }
            let id = reg.credentialID.base64URLEncodedString()
            call.resolve(["credential": [
                "id": id, "rawId": id, "type": "public-key", "authenticatorAttachment": "platform",
                "clientExtensionResults": [String: Any](),
                "response": [
                    "clientDataJSON": reg.rawClientDataJSON.base64URLEncodedString(),
                    "attestationObject": attestation.base64URLEncodedString(),
                    "transports": ["internal", "hybrid"],
                ],
            ]])
        } else if #available(iOS 16.0, *),
                  let a = authorization.credential as? ASAuthorizationPlatformPublicKeyCredentialAssertion {
            let id = a.credentialID.base64URLEncodedString()
            call.resolve(["credential": [
                "id": id, "rawId": id, "type": "public-key", "authenticatorAttachment": "platform",
                "clientExtensionResults": [String: Any](),
                "response": [
                    "clientDataJSON": a.rawClientDataJSON.base64URLEncodedString(),
                    "authenticatorData": a.rawAuthenticatorData.base64URLEncodedString(),
                    "signature": a.signature.base64URLEncodedString(),
                    "userHandle": a.userID.base64URLEncodedString(),
                ],
            ]])
        } else {
            call.reject("Unsupported credential type")
        }
    }

    public func authorizationController(controller: ASAuthorizationController, didCompleteWithError error: Error) {
        let code = (error as? ASAuthorizationError)?.code == .canceled ? "CANCELLED" : "FAILED"
        pendingCall?.reject(error.localizedDescription, code)
        pendingCall = nil
        self.controller = nil
    }

    public func presentationAnchor(for controller: ASAuthorizationController) -> ASPresentationAnchor {
        return bridge?.webView?.window ?? ASPresentationAnchor()
    }
}

private extension Data {
    init?(base64URL s: String) {
        var b = s.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        while b.count % 4 != 0 { b += "=" }
        self.init(base64Encoded: b)
    }
    func base64URLEncodedString() -> String {
        base64EncodedString().replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }
}
