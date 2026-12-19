// Paid upgrades (docs/PURCHASES.md). Today there is one product, the ad-free board: a one-time
// purchase per board that empties the ad slot on that board for everyone and drops the credit
// line from its keepsakes. The website pays through Stripe Checkout (hosted page, no card data
// here); the iOS app buys a consumable through the App Store and this service confirms the
// transaction with Apple's App Store Server API before granting anything. Both providers are
// talked to with plain fetch so the same code runs on Node and in the Worker.
import { config, now } from '../config.js';
import { uuid } from '../security/crypto.js';
import { HttpError, bad } from '../security/middleware.js';

export const PRODUCT_AD_FREE = 'adfree_board';
export const PRODUCT_BRANDED = 'branded_board'; // activates a business board for one event; includes ad-free
const PRODUCTS = [PRODUCT_AD_FREE, PRODUCT_BRANDED];

const STRIPE = 'https://api.stripe.com/v1';
const APPLE = { production: 'https://api.storekit.itunes.apple.com', sandbox: 'https://api.storekit-sandbox.itunes.apple.com' };

const unavailable = (what) => new HttpError(503, 'payments_unavailable', `${what} isn't available right now. Please try again in a few minutes.`);

const b64url = (buf) => Buffer.from(buf).toString('base64url');
const fromB64url = (s) => Buffer.from(s, 'base64url').toString('utf8');

async function importKey(pem) {
  const der = Buffer.from(pem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, ''), 'base64');
  return crypto.subtle.importKey('pkcs8', der, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
}

// Stripe signs webhooks with HMAC-SHA256 over "<timestamp>.<raw body>" (header Stripe-Signature:
// t=…,v1=…). Verified here without the SDK so the Worker needs no extra dependency.
export async function verifyStripeSignature(rawBody, header, secret, { clock = () => Date.now(), toleranceSec = 300 } = {}) {
  if (!header || !secret || typeof rawBody !== 'string') return false;
  const parts = Object.fromEntries(header.split(',').map(p => p.trim().split('=')).filter(([k, v]) => k && v).map(([k, ...v]) => [k, v.join('=')]));
  const t = Number(parts.t);
  if (!Number.isFinite(t) || Math.abs(clock() / 1000 - t) > toleranceSec) return false;
  const sigs = header.split(',').map(p => p.trim()).filter(p => p.startsWith('v1=')).map(p => p.slice(3));
  const key = await crypto.subtle.importKey('raw', Buffer.from(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = Buffer.from(await crypto.subtle.sign('HMAC', key, Buffer.from(`${t}.${rawBody}`))).toString('hex');
  return sigs.some(s => s.length === mac.length && timingSafeEqualHex(s, mac));
}

function timingSafeEqualHex(a, b) {
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

export function createPurchases(db, { settings = config.purchases, fetchImpl = (...a) => fetch(...a), clock = () => Date.now() } = {}) {
  const q = {
    insert: db.prepare(`INSERT OR IGNORE INTO purchases (id, board_id, user_id, product, provider, external_id, amount_cents, currency, environment, created_at)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
    byExternal: db.prepare('SELECT * FROM purchases WHERE provider = ? AND external_id = ?'),
    forBoard: db.prepare('SELECT * FROM purchases WHERE board_id = ? ORDER BY created_at'),
    markAdFree: db.prepare('UPDATE boards SET ad_free_at = COALESCE(ad_free_at, ?) WHERE id = ?'),
    markBranded: db.prepare('UPDATE boards SET branded_at = COALESCE(branded_at, ?), ad_free_at = COALESCE(ad_free_at, ?) WHERE id = ?'),
    boardExists: db.prepare('SELECT id FROM boards WHERE id = ?'),
  };
  const stripe = settings.stripe, apple = settings.apple;
  const stripeOn = Boolean(stripe.secretKey && stripe.priceAdFree);
  const brandedOn = Boolean(stripe.secretKey && stripe.priceBranded);
  const priceFor = (product) => (product === PRODUCT_BRANDED ? stripe.priceBranded : stripe.priceAdFree);
  const appleOn = Boolean(apple.issuerId && apple.keyId && apple.privateKey && apple.bundleId && apple.productAdFree);

  // Records a completed purchase and switches the board. Idempotent on (provider, external id):
  // the Stripe webhook and the return visit, or a retried App Store confirmation, grant once.
  function grant({ boardId, userId = null, product = PRODUCT_AD_FREE, provider, externalId, amountCents = null, currency = null, environment = null }) {
    if (!q.boardExists.get(boardId)) throw bad('That board no longer exists.');
    const at = new Date(clock()).toISOString();
    q.insert.run(uuid(), boardId, userId, product, provider, externalId, amountCents, currency, environment, at);
    if (product === PRODUCT_AD_FREE) q.markAdFree.run(at, boardId);
    if (product === PRODUCT_BRANDED) q.markBranded.run(at, at, boardId);
    return q.byExternal.get(provider, externalId);
  }

  // ── Stripe (website) ──────────────────────────────────────────────────────
  async function stripeCall(method, path, form) {
    let res;
    try {
      res = await fetchImpl(`${STRIPE}${path}`, {
        method,
        headers: { authorization: `Bearer ${stripe.secretKey}`, ...(form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}) },
        body: form ? new URLSearchParams(form).toString() : undefined,
      });
    } catch (e) {
      throw unavailable('Checkout');
    }
    const json = await res.json().catch(() => null);
    if (!res.ok) {
      const msg = json?.error?.message || `Stripe answered ${res.status}`;
      throw new HttpError(502, 'payments_unavailable', `Checkout failed: ${msg}`);
    }
    return json;
  }

  return {
    PRODUCT_AD_FREE,
    PRODUCT_BRANDED,
    priceLabel: settings.priceLabel,
    web: { available: stripeOn },
    ios: { available: appleOn, productId: apple.productAdFree },
    // Branded boards are activated on the website only (a business purchase, not an app feature).
    branded: { price: settings.brandedPriceLabel, web: { available: brandedOn } },
    listFor(boardId) {
      return q.forBoard.all(boardId).map(r => ({
        id: r.id, product: r.product, provider: r.provider, amountCents: r.amount_cents, currency: r.currency, environment: r.environment, createdAt: r.created_at,
      }));
    },
    grant,

    /** A hosted Stripe Checkout page for one board. The return URL carries the session id in the
     *  query string (before the hash, which the router owns) so the editor can confirm it. */
    async stripeCheckout(board, user, returnTo, product = PRODUCT_AD_FREE) {
      if (!PRODUCTS.includes(product)) throw bad('Unknown product.');
      if (product === PRODUCT_BRANDED && board.kind !== 'branded') throw bad('Only a branded board can be activated.');
      if (!(product === PRODUCT_BRANDED ? brandedOn : stripeOn)) throw unavailable('Checkout');
      if (product === PRODUCT_BRANDED ? board.branded : board.adFree) {
        throw new HttpError(409, 'already_upgraded', product === PRODUCT_BRANDED ? 'This board is already activated.' : 'This board is already ad-free.');
      }
      const back = `${config.publicOrigin}/?checkout={CHECKOUT_SESSION_ID}#/admin/b/${board.id}`;
      const session = await stripeCall('POST', '/checkout/sessions', {
        mode: 'payment',
        'line_items[0][price]': priceFor(product),
        'line_items[0][quantity]': '1',
        client_reference_id: board.id,
        'metadata[board_id]': board.id,
        'metadata[user_id]': user.id,
        'metadata[product]': product,
        'payment_intent_data[description]': `${product === PRODUCT_BRANDED ? 'Branded board' : 'Ad-free board'}: ${board.name}`,
        success_url: back,
        cancel_url: returnTo || `${config.publicOrigin}/#/admin/b/${board.id}`,
        ...(user.email ? { customer_email: user.email } : {}),
      });
      return { url: session.url, sessionId: session.id };
    },

    /** Confirms a Checkout Session on the return visit and grants if it is paid. */
    async stripeConfirm(board, user, sessionId) {
      if (!stripeOn) throw unavailable('Checkout');
      if (!/^cs_[\w]+$/.test(sessionId || '')) throw bad('That checkout reference is not valid.');
      const s = await stripeCall('GET', `/checkout/sessions/${encodeURIComponent(sessionId)}`);
      if (s.client_reference_id !== board.id) throw bad('That checkout belongs to a different board.');
      const product = PRODUCTS.includes(s.metadata?.product) ? s.metadata.product : PRODUCT_AD_FREE;
      if (s.payment_status !== 'paid') return { adFree: Boolean(board.adFree), activated: Boolean(board.branded), status: s.payment_status || 'unpaid', product };
      grant({ boardId: board.id, userId: user?.id || s.metadata?.user_id || null, product, provider: 'stripe', externalId: s.id,
        amountCents: Number.isFinite(s.amount_total) ? s.amount_total : null, currency: s.currency || null, environment: s.livemode ? 'production' : 'test' });
      return { adFree: true, activated: product === PRODUCT_BRANDED || Boolean(board.branded), status: 'paid', product };
    },

    /** Handles a verified Stripe event. Only checkout.session.completed (paid) grants. */
    async stripeEvent(rawBody, signature) {
      if (!stripe.webhookSecret) throw new HttpError(404, 'not_found', 'Not found.');
      if (!(await verifyStripeSignature(rawBody, signature, stripe.webhookSecret, { clock }))) {
        throw new HttpError(400, 'bad_signature', 'Webhook signature did not verify.');
      }
      let ev;
      try { ev = JSON.parse(rawBody); } catch { throw bad('Webhook body is not JSON.'); }
      if (ev.type !== 'checkout.session.completed' && ev.type !== 'checkout.session.async_payment_succeeded') return { handled: false };
      const s = ev.data?.object || {};
      if (s.payment_status !== 'paid' || !s.client_reference_id || (s.metadata?.product && !PRODUCTS.includes(s.metadata.product))) return { handled: false };
      if (!q.boardExists.get(s.client_reference_id)) return { handled: false }; // deleted meanwhile: nothing to switch
      grant({ boardId: s.client_reference_id, userId: s.metadata?.user_id || null, product: s.metadata?.product || PRODUCT_AD_FREE, provider: 'stripe', externalId: s.id,
        amountCents: Number.isFinite(s.amount_total) ? s.amount_total : null, currency: s.currency || null, environment: s.livemode ? 'production' : 'test' });
      return { handled: true };
    },

    // ── App Store (iOS) ───────────────────────────────────────────────────────
    async appleToken() {
      const key = await importKey(apple.privateKey);
      const iat = Math.floor(clock() / 1000);
      const header = b64url(JSON.stringify({ alg: 'ES256', kid: apple.keyId, typ: 'JWT' }));
      const claims = b64url(JSON.stringify({ iss: apple.issuerId, iat, exp: iat + 20 * 60, aud: 'appstoreconnect-v1', bid: apple.bundleId }));
      const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, Buffer.from(`${header}.${claims}`));
      return `${header}.${claims}.${b64url(sig)}`;
    },

    /** Looks a StoreKit transaction up with Apple (production first, then sandbox for TestFlight
     *  and development builds) and grants when it is this product, this app and this board. */
    async appleConfirm(board, user, transactionId) {
      if (!appleOn) throw unavailable('The App Store purchase');
      if (!/^\d{1,30}$/.test(String(transactionId || ''))) throw bad('That transaction id is not valid.');
      const token = await this.appleToken();
      let info = null, environment = null;
      for (const env of ['production', 'sandbox']) {
        let res;
        try {
          res = await fetchImpl(`${APPLE[env]}/inApps/v1/transactions/${transactionId}`, { headers: { authorization: `Bearer ${token}` } });
        } catch { throw unavailable('The App Store purchase'); }
        if (res.status === 404) continue; // not in this environment
        if (!res.ok) throw new HttpError(502, 'payments_unavailable', `The App Store answered ${res.status}. Please try again.`);
        const body = await res.json().catch(() => null);
        const jws = body?.signedTransactionInfo;
        if (typeof jws !== 'string' || jws.split('.').length !== 3) throw new HttpError(502, 'payments_unavailable', 'The App Store sent an unexpected answer.');
        // The payload is trusted because it came straight from Apple over the authenticated API.
        try { info = JSON.parse(fromB64url(jws.split('.')[1])); } catch { throw new HttpError(502, 'payments_unavailable', 'The App Store sent an unexpected answer.'); }
        environment = env;
        break;
      }
      if (!info) throw bad('Apple has no record of that purchase.');
      if (info.bundleId !== apple.bundleId || info.productId !== apple.productAdFree) throw bad('That purchase is for a different product.');
      if (info.revocationDate) throw bad('That purchase was refunded.');
      if (String(info.appAccountToken || '').toLowerCase() !== board.id.toLowerCase()) throw bad('That purchase was made for a different board.');
      grant({ boardId: board.id, userId: user?.id || null, provider: 'apple', externalId: String(info.transactionId || transactionId),
        amountCents: Number.isFinite(info.price) ? Math.round(info.price / 10) : null, currency: info.currency || null, environment });
      return { adFree: true, status: 'paid' };
    },
  };
}
