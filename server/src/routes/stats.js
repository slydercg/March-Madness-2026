// First-party product stats (docs/API.md "Funnel"): page views in, the funnel out.
import express from 'express';
import { validate, limiters, requireOwner } from '../security/middleware.js';
import { ViewsBody } from '../services/stats.js';

export function statsRoutes({ stats }) {
  const r = express.Router();
  // Anonymous, batched by the client (web/js/stats.js). Always 202: a counter is not worth an error.
  r.post('/stats/views', limiters.views, (req, res) => {
    stats.countViews(validate(ViewsBody, req.body).views);
    res.status(202).json({ ok: true });
  });
  r.get('/stats/funnel', requireOwner, (req, res) => {
    const days = Math.min(400, Math.max(1, Number(req.query.days) || 30));
    res.json(stats.report(days));
  });
  return r;
}
