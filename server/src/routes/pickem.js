// Playoff pick'em routes (docs/API.md "Pick'em"): public by link, managed by its creator.
import express from 'express';
import { requireUser, validate, limiters, notFound } from '../security/middleware.js';
import { config } from '../config.js';
import { PoolBody, PicksBody } from '../services/pickem.js';

export function pickemRoutes({ pickem }) {
  const r = express.Router();
  const url = p => `${config.publicOrigin}/#/p/${p.token}`;
  const pub = p => ({ id: p.id, token: p.token, name: p.name, season: p.season, points: p.points, entries: p.entries ?? 0, createdAt: p.createdAt, url: url(p) });

  r.get('/pickem/:token', limiters.group, async (req, res) => {
    const pool = pickem.byToken(req.params.token);
    if (!pool) throw notFound('This pick’em link is invalid or has been turned off.');
    res.set('Cache-Control', 'private, no-store');
    const entryToken = typeof req.get('X-Entry-Token') === 'string' ? req.get('X-Entry-Token') : null;
    res.json(await pickem.view(pool, entryToken && entryToken.length >= 20 ? entryToken : null));
  });
  // The stop link in reminder emails (#/pickem/stop/<entryToken>): forget that entry's email.
  r.post('/pickem/email/stop', limiters.auth, (req, res) => {
    res.json(pickem.stopEmail(req.body?.token));
  });
  r.post('/pickem/:token/picks', limiters.pickem, async (req, res) => {
    const pool = pickem.byToken(req.params.token);
    if (!pool) throw notFound('This pick’em link is invalid or has been turned off.');
    const body = validate(PicksBody, req.body);
    if (!body.entryToken) req.app.locals.stats?.count('pickem.entry');
    res.json(await pickem.submit(pool, body));
  });

  const admin = express.Router();
  admin.use(requireUser);
  admin.get('/pickem', (req, res) => res.json({ pools: pickem.listMine(req.user.id).map(pub) }));
  admin.post('/pickem', (req, res) => {
    const pool = pickem.create(req.user.id, validate(PoolBody, req.body));
    req.app.locals.stats?.count('pickem.create');
    res.status(201).json({ pool: pub(pool) });
  });
  admin.get('/pickem/:id', (req, res) => {
    const pool = pickem.requireMine(req.user.id, req.params.id);
    res.json({ pool: pub(pool), entries: pickem.entriesFor(req.user.id, pool.id) });
  });
  admin.patch('/pickem/:id', (req, res) => res.json({ pool: pub(pickem.update(req.user.id, req.params.id, validate(PoolBody.partial(), req.body))) }));
  admin.delete('/pickem/:id', (req, res) => { pickem.remove(req.user.id, req.params.id); res.json({ ok: true }); });
  admin.delete('/pickem/:id/entries/:entryId', (req, res) => { pickem.removeEntry(req.user.id, req.params.id, req.params.entryId); res.json({ ok: true }); });
  r.use('/admin', admin);
  return r;
}
