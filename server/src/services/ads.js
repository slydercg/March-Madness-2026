// Advertising: house ads we sell ourselves, Google AdSense as the fallback on the website, and
// daily counts for every unit (docs/ADS.md). Shared by the Node server and the Worker.
import { z } from 'zod';
import { config, now } from '../config.js';
import { EVENT_IDS } from './events.js';

// One house ad, as configured in HOUSE_ADS. Images must be our own files so the image policy
// (img-src 'self') stays as it is: drop them in web/assets/ads/.
export const HouseAd = z.object({
  id: z.string().regex(/^[\w-]{1,40}$/),
  name: z.string().trim().min(1).max(60),
  tagline: z.string().trim().max(90).optional(),
  url: z.string().trim().url().max(300).refine(u => u.startsWith('https://'), 'House ad links must be https.'),
  image: z.string().regex(/^\/assets\/ads\/[\w.-]+\.(png|svg|webp|jpg)$/).optional(),
  events: z.array(z.enum(EVENT_IDS)).min(1).optional(), // omitted = every event
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
  weight: z.number().int().min(1).max(100).default(1),
}).strict();

export function parseHouseAds(json, log = console) {
  if (!json || !json.trim()) return [];
  try {
    const r = z.array(HouseAd).safeParse(JSON.parse(json));
    if (r.success) return r.data;
    log.error('[ads] HOUSE_ADS ignored: ' + r.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; '));
  } catch (e) {
    log.error('[ads] HOUSE_ADS is not valid JSON: ' + e.message);
  }
  return [];
}

export const houseAds = parseHouseAds(config.ads.houseAdsJson);

export const dayOf = at => at.toISOString().slice(0, 10);

function hash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  return h;
}

export const unitOf = u => (u.kind === 'house' ? `house:${u.id}` : u.kind);

// What the slot shows for one board view: a house ad that is live for this event (the same one
// all day for a given board, rotated by weight across boards and days), else AdSense on the
// website when configured, else nothing.
export function pickUnit({ event, boardId = '', client = 'web', at = now(), ads = houseAds } = {}) {
  const live = ads.filter(a => (!a.events || a.events.includes(event))
    && (!a.from || at.getTime() >= Date.parse(a.from)) && (!a.to || at.getTime() < Date.parse(a.to)));
  if (live.length) {
    const total = live.reduce((s, a) => s + a.weight, 0);
    let n = hash(`${boardId}:${dayOf(at)}`) % total;
    for (const a of live) {
      n -= a.weight;
      if (n < 0) return { kind: 'house', id: a.id, name: a.name, tagline: a.tagline || null, url: a.url, image: a.image || null };
    }
  }
  if (client === 'web' && config.ads.adsenseClient && config.ads.adsenseSlot) {
    return { kind: 'adsense', client: config.ads.adsenseClient, slot: config.ads.adsenseSlot };
  }
  return null;
}

// Daily totals per unit. Nothing here identifies a person: no user ids, no addresses.
export function createAdStats(db) {
  const q = {
    bump: db.prepare(`INSERT INTO ad_stats (day, unit, kind, impressions, taps) VALUES (?, ?, ?, ?, ?)
                      ON CONFLICT(day, unit) DO UPDATE SET impressions = impressions + excluded.impressions, taps = taps + excluded.taps`),
    totals: db.prepare('SELECT COALESCE(SUM(impressions), 0) AS impressions, COALESCE(SUM(taps), 0) AS taps FROM ad_stats WHERE unit = ? AND day >= ?'),
    report: db.prepare(`SELECT unit, kind, SUM(impressions) AS impressions, SUM(taps) AS taps, COUNT(*) AS days, MIN(day) AS firstDay, MAX(day) AS lastDay
                        FROM ad_stats WHERE day >= ? GROUP BY unit ORDER BY impressions DESC`),
  };
  const since = days => dayOf(new Date(now().getTime() - days * 86400e3));
  return {
    record({ unit, type }, at = now()) {
      const kind = unit.split(':')[0];
      q.bump.run(dayOf(at), unit, kind, type === 'impression' ? 1 : 0, type === 'tap' ? 1 : 0);
    },
    totals(unit, days = 400) {
      const r = q.totals.get(unit, since(days));
      return { impressions: Number(r.impressions), taps: Number(r.taps) };
    },
    report(days = 90) {
      return q.report.all(since(days)).map(r => ({ ...r, impressions: Number(r.impressions), taps: Number(r.taps), days: Number(r.days) }));
    },
  };
}
