import express from 'express';
import { z } from 'zod';
import { requireUser, validate } from '../security/middleware.js';

// Paid upgrades for a board's admins (docs/PURCHASES.md), plus the Stripe webhook, which is
// mounted before the CSRF guard because Stripe's servers send it without our header.
export function purchaseRoutes({ boards, purchases }) {
  const r = express.Router();

  const status = (b) => ({
    adFree: b.adFree, adFreeAt: b.adFreeAt, product: purchases.PRODUCT_AD_FREE, price: purchases.priceLabel,
    web: purchases.web, ios: purchases.ios, purchases: purchases.listFor(b.id),
    // Branded boards: activation state and price (website checkout only).
    ...(b.kind === 'branded' ? { branded: { active: b.branded, activeAt: b.brandedAt, product: purchases.PRODUCT_BRANDED, ...purchases.branded } } : {}),
  });

  r.get('/admin/boards/:id/upgrade', requireUser, (req, res) => {
    res.json(status(boards.requireAdmin(req.params.id, req.user.id)));
  });

  r.post('/admin/boards/:id/upgrade/checkout', requireUser, async (req, res) => {
    const b = boards.requireAdmin(req.params.id, req.user.id);
    const { product } = validate(z.object({ product: z.enum([purchases.PRODUCT_AD_FREE, purchases.PRODUCT_BRANDED]).optional() }).strict(), req.body || {});
    res.json(await purchases.stripeCheckout(b, req.user, undefined, product || purchases.PRODUCT_AD_FREE));
  });

  r.post('/admin/boards/:id/upgrade/confirm', requireUser, async (req, res) => {
    const b = boards.requireAdmin(req.params.id, req.user.id);
    const { sessionId } = validate(z.object({ sessionId: z.string().min(1).max(200) }).strict(), req.body);
    const out = await purchases.stripeConfirm(b, req.user, sessionId);
    if (out.activated) req.app.locals.stats?.count('purchase');
    res.json({ ...status(boards.get(b.id)), ...out }); // out: adFree, activated, status, product
  });

  r.post('/admin/boards/:id/upgrade/apple', requireUser, async (req, res) => {
    const b = boards.requireAdmin(req.params.id, req.user.id);
    const { transactionId } = validate(z.object({ transactionId: z.string().min(1).max(40) }).strict(), req.body);
    const out = await purchases.appleConfirm(b, req.user, transactionId);
    if (out.activated) req.app.locals.stats?.count('purchase');
    res.json({ ...status(boards.get(b.id)), ...out });
  });

  return r;
}

export function stripeWebhookRoutes({ purchases }) {
  const r = express.Router();
  r.post('/stripe', async (req, res) => {
    const out = await purchases.stripeEvent(req.rawBody || '', req.get('stripe-signature'));
    res.json({ received: true, ...out });
  });
  return r;
}
