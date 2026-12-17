import express from 'express';
import { z } from 'zod';
import { requireUser, validate, limiters, bad } from '../security/middleware.js';

const Device = z.object({
  token: z.string().min(20).max(512),
  platform: z.enum(['ios', 'android', 'web']).default('ios'),
});

export function pushRoutes({ push }) {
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

  r.delete('/push/devices', limiters.push, requireUser, (req, res) => {
    const { token } = validate(Device.pick({ token: true }), req.body);
    push.unregisterDevice(req.user.id, token);
    res.json({ ok: true });
  });

  return r;
}
