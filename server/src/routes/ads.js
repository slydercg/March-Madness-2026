import express from 'express';
import { z } from 'zod';
import { config } from '../config.js';
import { requireUser, validate, limiters, notFound } from '../security/middleware.js';
import { pickUnit, houseAds } from '../services/ads.js';
import { EVENT_IDS, DEFAULT_EVENT } from '../services/events.js';

// Public: the client asks what its one ad slot should show, and reports views and taps as
// anonymous counts. Owners read the totals. See docs/ADS.md.
const Unit = z.string().regex(/^(house:[\w-]{1,40}|adsense|sponsor:[\w-]{1,64})$/);
const AdEvent = z.object({ unit: Unit, type: z.enum(['impression', 'tap']) }).strict();

export function adsRoutes({ boards, adStats }) {
  const r = express.Router();

  r.get('/ads', (req, res) => {
    const { event, board, client } = validate(z.object({
      event: z.enum(EVENT_IDS).default(DEFAULT_EVENT),
      board: z.string().max(64).optional(),
      client: z.enum(['web', 'native']).default('web'),
    }), req.query);
    res.set('Cache-Control', 'private, no-store');
    // A board whose organizer bought the ad-free upgrade shows nothing in the slot, to anyone.
    if (board && boards.get(board)?.adFree) return res.json({ unit: null });
    res.json({ unit: pickUnit({ event, boardId: board || '', client }) });
  });

  r.post('/ads/events', limiters.ads, (req, res) => {
    const ev = validate(AdEvent, req.body);
    const [kind, id] = ev.unit.split(':');
    // Only units that exist can be counted, so the table cannot fill with made-up ids.
    const known = kind === 'adsense' ? Boolean(config.ads.adsenseClient)
      : kind === 'house' ? houseAds.some(a => a.id === id)
      : Boolean(boards.get(id)?.sponsor);
    if (known) adStats.record(ev);
    res.status(202).json({ ok: true });
  });

  r.get('/ads/stats', requireUser, (req, res) => {
    if (!config.ownerEmails.includes(String(req.user.email || '').toLowerCase())) throw notFound('Not found.');
    const days = Math.min(400, Math.max(1, Number(req.query.days) || 90));
    res.json({ days, adsense: Boolean(config.ads.adsenseClient), houseAds: houseAds.map(a => a.id), units: adStats.report(days) });
  });

  return r;
}
