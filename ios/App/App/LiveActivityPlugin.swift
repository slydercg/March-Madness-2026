// Live Activities for the Capacitor iOS app (docs/LIVE_ACTIVITY.md): a board's game on the
// Lock Screen and in the Dynamic Island. The web layer (web/js/native.js) starts one while a
// game is live, updates it on every poll while the board is open, and ends it at the final.
// The activity's push token goes back to the web layer (event "pushToken"), which registers it
// with the server so updates keep coming once the app is in the background.
//
// Setup (see docs/LIVE_ACTIVITY.md):
//   1. The SquaresLive widget extension target (ios/App/SquaresLive) draws the activity; the
//      attributes live in ios/App/Shared so both targets compile them.
//   2. Register here in MainViewController: bridge?.registerPluginInstance(LiveActivityPlugin())
//   3. App/Info.plist: NSSupportsLiveActivities = YES.
//
// NOT YET COMPILED — written without Xcode access; the iOS release workflow is the first build.

import ActivityKit
import Capacitor
import Foundation

@objc(LiveActivityPlugin)
public class LiveActivityPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "LiveActivityPlugin"
    public let jsName = "LiveActivity"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "isAvailable", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "update", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "end", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "list", returnType: CAPPluginReturnPromise),
    ]
    private var tokenTasks: [String: Task<Void, Never>] = [:]

    // isAvailable() → { available }  (iOS 16.2+, and not turned off in Settings)
    @objc func isAvailable(_ call: CAPPluginCall) {
        if #available(iOS 16.2, *) {
            call.resolve(["available": ActivityAuthorizationInfo().areActivitiesEnabled])
        } else {
            call.resolve(["available": false])
        }
    }

    // start({ boardId, boardName, myName, url, state }) → { id }
    // Ends any earlier activity for the same board first, so a board never has two.
    @objc func start(_ call: CAPPluginCall) {
        guard #available(iOS 16.2, *) else { return call.reject("Live Activities need iOS 16.2 or later") }
        guard let boardId = call.getString("boardId"), let boardName = call.getString("boardName"),
              let url = call.getString("url"), let stateObj = call.getObject("state"),
              let state = Self.state(from: stateObj) else { return call.reject("Missing board or state") }
        let attributes = SquaresActivityAttributes(boardId: boardId, boardName: boardName,
                                                   myName: call.getString("myName") ?? "", url: url)
        Task {
            for old in Activity<SquaresActivityAttributes>.activities where old.attributes.boardId == boardId {
                await old.end(nil, dismissalPolicy: .immediate)
            }
            do {
                let activity = try Activity.request(attributes: attributes,
                                                    content: .init(state: state, staleDate: Date().addingTimeInterval(20 * 60)),
                                                    pushType: .token)
                self.watchToken(activity)
                call.resolve(["id": activity.id])
            } catch {
                call.reject("Could not start the Live Activity: \(error.localizedDescription)")
            }
        }
    }

    // update({ id, state }) → { ok }
    @objc func update(_ call: CAPPluginCall) {
        guard #available(iOS 16.2, *) else { return call.reject("Live Activities need iOS 16.2 or later") }
        guard let id = call.getString("id"), let stateObj = call.getObject("state"),
              let state = Self.state(from: stateObj) else { return call.reject("Missing id or state") }
        guard let activity = Activity<SquaresActivityAttributes>.activities.first(where: { $0.id == id }) else {
            return call.resolve(["ok": false, "gone": true])
        }
        Task {
            await activity.update(.init(state: state, staleDate: Date().addingTimeInterval(20 * 60)))
            call.resolve(["ok": true])
        }
    }

    // end({ id, state? }) → { ok }. With a final state the activity stays on the Lock Screen a
    // while (the system decides, up to four hours); without one it goes at once.
    @objc func end(_ call: CAPPluginCall) {
        guard #available(iOS 16.2, *) else { return call.reject("Live Activities need iOS 16.2 or later") }
        guard let id = call.getString("id") else { return call.reject("Missing id") }
        guard let activity = Activity<SquaresActivityAttributes>.activities.first(where: { $0.id == id }) else {
            return call.resolve(["ok": false, "gone": true])
        }
        let finalState = call.getObject("state").flatMap(Self.state(from:))
        Task {
            if let s = finalState {
                await activity.end(.init(state: s, staleDate: nil), dismissalPolicy: .default)
            } else {
                await activity.end(nil, dismissalPolicy: .immediate)
            }
            self.tokenTasks[id]?.cancel()
            self.tokenTasks[id] = nil
            call.resolve(["ok": true])
        }
    }

    // list() → { activities: [{ id, boardId }] }: what survived a relaunch, so the web layer
    // can pick an activity back up instead of starting a second one.
    @objc func list(_ call: CAPPluginCall) {
        guard #available(iOS 16.2, *) else { return call.resolve(["activities": []]) }
        let items = Activity<SquaresActivityAttributes>.activities.map { a -> [String: Any] in
            self.watchToken(a)
            return ["id": a.id, "boardId": a.attributes.boardId]
        }
        call.resolve(["activities": items])
    }

    @available(iOS 16.2, *)
    private func watchToken(_ activity: Activity<SquaresActivityAttributes>) {
        if tokenTasks[activity.id] != nil { return }
        tokenTasks[activity.id] = Task { [weak self] in
            for await data in activity.pushTokenUpdates {
                let token = data.map { String(format: "%02x", $0) }.joined()
                self?.notifyListeners("pushToken", data: ["id": activity.id, "boardId": activity.attributes.boardId, "token": token])
            }
        }
    }

    private static func state(from o: JSObject) -> SquaresActivityAttributes.ContentState? {
        guard let away = o["away"] as? String, let home = o["home"] as? String else { return nil }
        let int = { (k: String) -> Int in (o[k] as? Int) ?? Int((o[k] as? Double) ?? 0) }
        return SquaresActivityAttributes.ContentState(
            away: away, home: home, awayScore: int("awayScore"), homeScore: int("homeScore"),
            clock: o["clock"] as? String ?? "", unit: o["unit"] as? String ?? "",
            holder: o["holder"] as? String ?? "", mine: o["mine"] as? Bool ?? false,
            amount: int("amount"), myDigits: o["myDigits"] as? String ?? "", final: o["final"] as? Bool ?? false)
    }
}
