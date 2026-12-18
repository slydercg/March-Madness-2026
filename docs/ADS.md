# Ads and sponsors

How the app earns money without charging anyone: a sponsor strip on read-only board views that
we sell ourselves, with Google AdSense filling what is unsold on the website. The plan and the
pricing assumptions are in [MONETIZATION.md](MONETIZATION.md); this page is how it works and how
to turn each piece on.

## What shows where

| Surface | Organizer's own sponsor ("Presented by") | House ad (ours) | Google AdSense |
|---|---|---|---|
| Board view on the web (`#/b/:id`, share links `#/s/:token`) | top of the board | bottom strip | bottom strip, when no house ad is live |
| Board view in the iOS app | top of the board | bottom strip | never (Google does not allow AdSense in app web views; AdMob is the app route, see below) |
| Admin editor, Payments page, sign-up, account | none | none | none |

One slot per page. It is pinned above the tab bar on phones and at the bottom of the window on
wide screens, in a fixed-height strip so the board never jumps, and it lives outside the view so
tab changes and score polling do not reload it. If the ad script is blocked or Google has nothing
to show, the strip disappears.

## House ads

Set the `HOUSE_ADS` variable to a JSON array. Each entry:

```json
[
  { "id": "tonys-pizza", "name": "Tony’s Pizza", "tagline": "Two-for-one pies on game day",
    "url": "https://tonyspizza.example", "image": "/assets/ads/tonys.png",
    "events": ["ncaam"], "from": "2027-03-01T00:00:00Z", "to": "2027-04-10T00:00:00Z", "weight": 3 }
]
```

| Field | Required | Meaning |
|---|---|---|
| `id` | yes | Letters, digits, `-` and `_`; appears in the stats. |
| `name`, `url` | yes | The link must be `https://`. |
| `tagline` | no | One short line under the name. |
| `image` | no | A file under `web/assets/ads/`, served from our own origin so the image policy stays `'self'`. Square, 80×80 or larger. |
| `events` | no | Event ids (`ncaam`, `cfp`, `cfpgame`, `nfl`, `superbowl`). Omitted means every event. |
| `from`, `to` | no | ISO timestamps; the ad is live from `from` (inclusive) until `to` (exclusive). |
| `weight` | no | Relative share of boards, default 1. |

A board shows the same house ad all day (chosen from the live ones by board id and date, by
weight), so a page looks stable while the audience across boards is split by weight. An invalid
list is logged and ignored rather than half-applied. On Cloudflare the value is a plain var in
`worker/wrangler.jsonc`; on Node it is an environment variable.

## Google AdSense (website only)

1. Apply at google.com/adsense with `playsquarespool.com`. Approval takes days to weeks and needs
   the privacy page (already updated) and some real content on the site.
2. In AdSense, block the categories listed in MONETIZATION.md (gambling, sportsbooks, alcohol,
   dating) under Brand safety → Content → Blocking controls, and create one **display ad unit**.
3. Set `ADSENSE_CLIENT` (`ca-pub-…`) and deploy. The Worker then puts Google's script tag in
   the head of every page it serves (the iOS app's bundled copy of the page never gets it),
   `GET /ads.txt` answers with the ownership line, the `google-adsense-account` meta tag is in
   the page, and the security policy gains Google's ad hosts (`server/src/security/headers.js`).
   Any of Google's three verification methods works. Once the site is approved, set
   `ADSENSE_SLOT` (the ad unit's number) and deploy again: that is when ads appear in the slot.
   With neither var set, nothing about Google is sent.
4. Watch the browser console on a board page for a few days: if Google adds a host we have not
   listed, the policy blocks it and the console names it. Add it to the `ADSENSE` block in
   `headers.js`.

The client asks for non-personalized ads (`requestNonPersonalizedAds = 1`), so no consent
prompt is needed in the US and Apple's tracking prompt never applies. Google's policy does not
allow AdSense inside iframes, which is why the script runs on the page itself; the creatives
still render inside Google's own cross-origin frames.

### The iOS app: AdMob, later

AdSense may not be used inside a native app's web view, so the app shows house ads only. To add
Google ads to the app: install `@capacitor-community/admob`, add the AdMob app id and the
`SKAdNetworkItems` list to `Info.plist`, mount a banner from `web/js/ads.js` when `isNative()`
and the slot answer is a network unit, and update the App Store privacy label (advertising data,
not used for tracking). That is a new binary, so do it after the 1.0 review completes.

## Counting

`POST /api/ads/events` takes `{ unit, type }` where `type` is `impression` or `tap` and `unit`
is `sponsor:<boardId>` (the organizer's own line), `house:<id>` or `adsense`. Counts land in
`ad_stats` as one row per unit per UTC day. Nothing identifies a person: no user id, no address,
no cookie. An impression counts once per unit per page load, when half the element has been on
screen. Units that do not exist (an unknown house id, a board with no sponsor) are accepted and
dropped, so the table cannot be filled with noise; the route is rate limited per IP.

- Organizers see their own line's reach in the editor ("seen 1,240 times and tapped 37 times").
- Site totals: `GET /api/ads/stats?days=90`, for signed-in accounts whose email is in the
  `OWNER_EMAILS` var (comma-separated). Set it with `wrangler secret put OWNER_EMAILS` so the
  addresses stay out of the repository.

## Checklist before selling the first house ad
- A business entity, W-9 and an invoice template (MONETIZATION.md → Taxes).
- A one-page "Advertise with us" on the website with the reach numbers from `/api/ads/stats`.
- The sponsor's logo in `web/assets/ads/`, the entry in `HOUSE_ADS`, a deploy, and a look at a
  board on a phone and a desktop.
