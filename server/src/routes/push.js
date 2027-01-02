import express from 'express';
import { z } from 'zod';
import { requireUser, validate, limiters, bad, notFound } from '../security/middleware.js';

const Device = z.object({
  token: z.string().min(20).max(512),
  platform: z.enum(['ios', 'android', 'web']).default('ios'),
});

export function pushRoutes({ push, boards }) {
  const r = express.Router();

  // Whether this account has any device registered, so the Account page can show the toggle state.
  r.get('/push/devices', requireUser, (req, res) => {
    res.json({ enabled: push.enabled, devices: push.deviceCount(req.user.id) });
  });

  r.post('/push/devices', limiters.push, requireUser, (req, res) => {
    const body = validate(Device, req.body);
    try { push.registerDevice(req.user.id, body); }
    catch { throw bad('That device token is not valid.'); }
    res.status(201).json({ ok: true });
  });

  // "Send a test notification" on the Account page: one alert to the caller's own devices,
  // answering with the APNs result so a broken setup is visible without reading the database.
  r.post('/push/test', limiters.push, requireUser, async (req, res) => {
    res.json(await push.sendTest(req.user.id));
  });

  // Live Activities (docs/LIVE_ACTIVITY.md): anyone on the board (by id or share link) can hand
  // in an activity's push token; the server updates the Lock Screen while the app is closed.
  const LiveBody = z.object({ token: z.string().min(64).max(200), name: z.string().trim().max(40).optional() });
  r.post('/boards/:id/live-activities', limiters.push, (req, res) => {
    const b = boards.get(req.params.id);
    const shareBoardId = req.get('x-share-token') ? boards.resolveShareToken(req.get('x-share-token')) : null;
    const role = boards.role(req.params.id, req.user?.id) || (b && shareBoardId === b.id ? 'link' : null);
    if (!b || !role) throw notFound('Board not found.');
    const body = validate(LiveBody, req.body);
    try { push.registerLiveActivity(b.id, body); }
    catch (e) { throw bad(e.message === 'too_many' ? 'This board has as many Lock Screen followers as it can take.' : 'That token is not valid.'); }
    res.status(201).json({ ok: true });
  });
  r.delete('/boards/:id/live-activities', limiters.push, (req, res) => {
    const { token } = validate(LiveBody.pick({ token: true }), req.body);
    push.unregisterLiveActivity(token);
    res.json({ ok: true });
  });

  r.delete('/push/devices', limiters.push, requireUser, (req, res) => {
    const { token } = validate(Device.pick({ token: true }), req.body);
    push.unregisterDevice(req.user.id, token);
    res.json({ ok: true });
  });

  return r;
}
