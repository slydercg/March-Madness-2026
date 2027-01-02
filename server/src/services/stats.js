// First-party product stats (docs/API.md "Funnel"): daily counters, nothing per person.
//   - Server events are counted where they happen: sign-ups, boards created, numbers drawn,
//     square requests, email subscribers, pick'em pools and entries, purchases.
//   - Page views come from the client (web/js/stats.js) as {route, client} counts, batched.
// The owner reads them as a funnel on #/funnel. No user ids, no IPs, no cookies: a day, a
// name and a number, which is all a two-person company needs to see whether organizers get
// from "made a board" to "drew the numbers".
import { z } from 'zod';
import { now } from '../config.js';
import { dayOf } from './ads.js';

// Routes the client may report, as the router names them. Anything else is dropped.
export const ROUTES = ['home', 'signin', 'signup', 'boards', 'board', 'share', 'recap', 'group', 'pickem', 'admin', 'editor', 'payments', 'account', 'status', 'funnel', 'other'];
export const ViewsBody = z.object({
  views: z.array(z.object({
    route: z.enum(ROUTES),
    client: z.enum(['web', 'native']),
    n: z.number().int().min(1).max(50),
  })).min(1).max(40),
});
// The funnel steps, in order, each a daily counter name.
export const FUNNEL = [
  ['view:home', 'Opened the home page'],
  ['signup', 'Signed up'],
  ['board.create', 'Created a board'],
  ['board.shared', 'Opened a shared board (participants)'],
  ['request', 'Asked for squares'],
  ['board.digits_drawn', 'Drew the numbers'],
  ['subscribe', 'Signed up for email updates'],
];

export function createStats(db) {
  const q = {
    bump: db.prepare(`INSERT INTO product_stats (day, name, n) VALUES (?, ?, ?)
                      ON CONFLICT(day, name) DO UPDATE SET n = n + excluded.n`),
    range: db.prepare('SELECT day, name, n FROM product_stats WHERE day >= ? ORDER BY day'),
  };
  const since = days => dayOf(new Date(now().getTime() - days * 86400e3));
  return {
    /** Count one event (or n) today. Never throws: stats must not break the request that caused them. */
    count(name, n = 1, at = now()) {
      try { q.bump.run(dayOf(at), name, n); } catch { /* a counter is never worth a failed request */ }
    },
    /** Client page views, already validated. */
    countViews(views, at = now()) {
      for (const v of views) this.count(`view:${v.route}`, v.n, at), this.count(`client:${v.client}`, v.n, at);
    },
    /** Totals per name and a per-day series, for the last `days` days. */
    report(days = 30) {
      const rows = q.range.all(since(days));
      const totals = {};
      const byDay = {};
      for (const r of rows) {
        totals[r.name] = (totals[r.name] || 0) + Number(r.n);
        (byDay[r.day] ||= {})[r.name] = Number(r.n);
      }
      return { days, totals, byDay, funnel: FUNNEL.map(([name, label]) => ({ name, label, n: totals[name] || 0 })) };
    },
  };
}
