// The Live Activity's data, shared by the app (LiveActivityPlugin.swift starts and updates it)
// and the SquaresLive widget extension (SquaresLiveActivity.swift draws it). One activity per
// board the person follows: the game in progress, the square that is winning right now, and
// whether it is theirs. Everything is plain text the web layer already shows, so the widget
// never has to know the rules (docs/LIVE_ACTIVITY.md).
//
// NOT YET COMPILED — written without Xcode access; the iOS release workflow is the first build.

import ActivityKit
import Foundation

public struct SquaresActivityAttributes: ActivityAttributes {
    public struct ContentState: Codable, Hashable {
        public var away: String          // "BUF"
        public var home: String          // "KC"
        public var awayScore: Int
        public var homeScore: Int
        public var clock: String         // "Q3 · 4:12", "Halftime", "Final"
        public var unit: String          // "Q3", "Final", "Sweet 16"
        public var holder: String        // who holds the winning square right now ("" when empty)
        public var mine: Bool            // that holder matches the person's name on this phone
        public var amount: Int           // what the unit pays, dollars (0 when the board has no money)
        public var myDigits: String      // "7 / 3" (across / down), "" when the person has no square in play
        public var final: Bool

        public init(away: String, home: String, awayScore: Int, homeScore: Int, clock: String, unit: String,
                    holder: String, mine: Bool, amount: Int, myDigits: String, final: Bool) {
            self.away = away; self.home = home; self.awayScore = awayScore; self.homeScore = homeScore
            self.clock = clock; self.unit = unit; self.holder = holder; self.mine = mine
            self.amount = amount; self.myDigits = myDigits; self.final = final
        }
    }

    public var boardId: String
    public var boardName: String
    public var myName: String            // the name picked above the board ("" when none)
    public var url: String               // deep link back to the board

    public init(boardId: String, boardName: String, myName: String, url: String) {
        self.boardId = boardId; self.boardName = boardName; self.myName = myName; self.url = url
    }
}
