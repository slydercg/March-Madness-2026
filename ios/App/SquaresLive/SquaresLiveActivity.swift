// The Lock Screen and Dynamic Island views of a board's Live Activity (docs/LIVE_ACTIVITY.md).
// Data comes from SquaresActivityAttributes (ios/App/Shared); the app updates it while the
// board is open and the server pushes updates while it is not.
//
// NOT YET COMPILED — written without Xcode access; the iOS release workflow is the first build.

import ActivityKit
import SwiftUI
import WidgetKit

struct SquaresLiveActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: SquaresActivityAttributes.self) { context in
            LockScreenView(attributes: context.attributes, state: context.state)
                .activityBackgroundTint(Color(red: 0.07, green: 0.09, blue: 0.14))
                .activitySystemActionForegroundColor(.white)
                .widgetURL(URL(string: context.attributes.url))
        } dynamicIsland: { context in
            let s = context.state
            return DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    ScoreBlock(team: s.away, score: s.awayScore)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    ScoreBlock(team: s.home, score: s.homeScore)
                }
                DynamicIslandExpandedRegion(.center) {
                    Text(s.clock).font(.caption).foregroundStyle(.secondary)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    HolderLine(state: s, myName: context.attributes.myName)
                }
            } compactLeading: {
                Text("\(s.away) \(s.awayScore)").font(.caption2).monospacedDigit()
            } compactTrailing: {
                Text("\(s.homeScore) \(s.home)").font(.caption2).monospacedDigit()
            } minimal: {
                Image(systemName: s.mine ? "star.fill" : "square.grid.3x3")
                    .foregroundStyle(s.mine ? .yellow : .white)
            }
            .widgetURL(URL(string: context.attributes.url))
        }
    }
}

private struct LockScreenView: View {
    let attributes: SquaresActivityAttributes
    let state: SquaresActivityAttributes.ContentState

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text(attributes.boardName).font(.caption).foregroundStyle(.secondary).lineLimit(1)
                Spacer()
                Text(state.clock).font(.caption).foregroundStyle(.secondary)
            }
            HStack(alignment: .firstTextBaseline) {
                ScoreBlock(team: state.away, score: state.awayScore)
                Spacer()
                Text("at").font(.caption2).foregroundStyle(.secondary)
                Spacer()
                ScoreBlock(team: state.home, score: state.homeScore)
            }
            HolderLine(state: state, myName: attributes.myName)
        }
        .padding(14)
        .foregroundStyle(.white)
    }
}

private struct ScoreBlock: View {
    let team: String
    let score: Int
    var body: some View {
        HStack(spacing: 6) {
            Text(team).font(.headline)
            Text("\(score)").font(.title2.weight(.bold)).monospacedDigit()
        }
    }
}

// "Q3: Pat R. · $25 · yours" in one line, with the person's own digits when they have a square.
private struct HolderLine: View {
    let state: SquaresActivityAttributes.ContentState
    let myName: String
    var body: some View {
        HStack(spacing: 6) {
            if state.mine {
                Image(systemName: "star.fill").foregroundStyle(.yellow)
            }
            Text(state.final ? "\(state.unit): " : "\(state.unit) now: ").foregroundStyle(.secondary)
            + Text(state.holder.isEmpty ? "empty square" : state.holder).bold()
            + Text(state.amount > 0 ? " · $\(state.amount)" : "")
            + Text(state.mine ? (state.final ? " · you won" : " · you") : "")
            Spacer()
            if !state.myDigits.isEmpty {
                Text(state.myDigits).font(.caption).monospacedDigit().foregroundStyle(.secondary)
            }
        }
        .font(.subheadline)
        .lineLimit(1)
        .minimumScaleFactor(0.8)
    }
}
