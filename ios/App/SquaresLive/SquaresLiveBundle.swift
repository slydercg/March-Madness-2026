// The widget extension's entry point: today only the Live Activity (docs/LIVE_ACTIVITY.md).
// NOT YET COMPILED — written without Xcode access; the iOS release workflow is the first build.

import SwiftUI
import WidgetKit

@main
struct SquaresLiveBundle: WidgetBundle {
    var body: some Widget {
        SquaresLiveActivity()
    }
}
