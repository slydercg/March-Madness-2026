# Sports and events: what is wired, what could be next

Squares pools work for any event whose score is two numbers that change over time, or that
ends in one number per competitor. The board code is event-driven (`server/src/services/events.js`):
an event defines its season, start word, payout units (quarters, halves, rounds, games), axis
labels, a parser for a score feed and a projected start date. The themes in `web/css/themes.css`
are keyed by sport, so a new event in a known sport gets its look for free.

## Wired today

| Event | Sport | Theme | Feed | Payout units |
|---|---|---|---|---|
| NCAA Men's Basketball Tournament | basketball | Court | ESPN scoreboard (mirrors, snapshot, NCAA.com) | rounds |
| College Football Playoff, CFP single game | football | Gridiron | ESPN | quarters / rounds |
| Any FBS bowl game (single game) | football | Gridiron | ESPN (the CFP postseason request lists every bowl) | quarters |
| NFL Playoffs, Super Bowl | football | Gridiron | ESPN | rounds / quarters |
| Any NFL game, regular season or playoffs (single game) | football | Gridiron | ESPN weekly scoreboard, a rolling three-week window | quarters |

Single-game boards are the bar and restaurant product: a board per Sunday game or per bowl,
paid by quarter, set up in one step from the New board sheet (event, then the game).

## Themes ready, events not yet wired

| Theme | Sport | Look | First events to wire |
|---|---|---|---|
| Diamond | baseball | outfield grass, infield dirt, baselines, red stitching | World Series (per game, score by inning groups: 3, 6, 9 and final), MLB All-Star Game, College World Series |
| Pitch | soccer | mown stripes, penalty area, lime accent | FIFA World Cup 2026 is past; next: Gold Cup, MLS Cup, Champions League final, Women's World Cup 2027. Score by half and final; low scores mean the digit axes should use the last digit of goals plus shots on target, or a 0–9 goals grid |

## Candidate events, in rough order of pool popularity

| Event | Sport | Theme | Score shape | What the feed must give us |
|---|---|---|---|---|
| NBA Finals, WNBA Finals | basketball | Court (reuse) | per game, by quarter | ESPN `basketball/nba` scoreboard; same parser family as NCAA |
| Stanley Cup Final | hockey | new: Ice (white rink, blue lines, red center line, faceoff circles) | per game, by period (3) plus final | ESPN `hockey/nhl`; period and `END_PERIOD` names as in football |
| World Series | baseball | Diamond | per game, inning groups | ESPN `baseball/mlb`; innings arrive as linescores |
| MLS Cup, Gold Cup, UCL final | soccer | Pitch | by half and final | ESPN `soccer/<league>`; halves and stoppage time |
| College World Series | baseball | Diamond | per game | ESPN `baseball/college-baseball` |
| March Madness women's tournament | basketball | Court | rounds | ESPN `basketball/womens-college-basketball` |
| Masters, PGA Championship, US Open, The Open | golf | new: Fairway (green, bunker, flag) | leaderboard, not two scores: one axis is the winner's final score last digit, the other the runner-up's, or squares map to players | ESPN golf leaderboard; needs a different grid mode (single-number events) |
| Daytona 500, Indy 500 | motorsport | new: Oval (asphalt, checkered flag) | finishing position | ESPN racing results; squares map to car numbers (a 100-square grid fits 00–99 car numbers exactly) |
| UFC numbered cards, big boxing fights | combat | new: Ring (canvas, ropes) | round and method | ESPN MMA; one number per fight: round of finish times 10 plus method code |
| Kentucky Derby | horse racing | new: Track | finishing position | post positions 1–20; squares map to win/place pairs |
| Olympics medal table | multi | Classic | one number per country | aggregate feed; a seasonal novelty board |

Two kinds of board fall out of this:

1. **Two-score boards** (what exists): basketball, football, hockey, baseball, soccer. Only a new
   event definition and parser are needed; the grid, payouts and themes already work.
2. **Single-number boards**: golf, motorsport, combat, horse racing. The 10×10 grid becomes 100
   named squares drawn at random against a result number (car number, finishing position, round).
   This is a new grid mode: one axis, a result number instead of two score digits, and a payout
   per event rather than per period. Worth building once, since it unlocks four sports at once.

## Order of work suggested

1. Hockey (Stanley Cup Final, June): same parser family, one new theme, a huge pool audience.
2. World Series (October): Diamond is ready; add the event and inning-group payout units.
3. NBA Finals (June): zero theme work, one event definition.
4. Soccer (MLS Cup in December, Gold Cup in summer): Pitch is ready; decide the goals-axis rule.
5. Single-number grid mode, then the Daytona 500 (February) as its first event.
