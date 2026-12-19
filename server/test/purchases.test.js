// Paid ad-free board (docs/PURCHASES.md): Stripe and the App Store are mocked at fetch level;
// the routes, idempotent grants, webhook signature and the ad-slot switch are real.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { openDb } from '../src/db.js';
import { createApp } from '../src/app.js';
import { createPurchases, verifyStripeSignature } from '../src/services/purchases.js';

const tipoff = '2099-03-16T22:40:00.000Z';
const tournament = {
  async get(ev = 'ncaam') { return { event: ev, season: 2027, source: 'test', tipoff, locked: false, games: [], rounds: {}, phases: [], partial: false, stale: false, updatedAt: new Date().toISOString() }; },
  async forBoard(ev) { return this.get(ev); }, async tipoff() { return tipoff; },
  async describe(ev) { return { id: ev, startWord: 'tipoff' }; },
  async status() { return { status: 'ok' }; },
};

// A throwaway P-256 key stands in for the App Store Connect .p8 file.
const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
const settings = {
  priceLabel: '$4.99',
  stripe: { secretKey: 'sk_test_x', priceAdFree: 'price_adfree', webhookSecret: 'whsec_test' },
  apple: { issuerId: 'iss-1', keyId: 'KEY1', privateKey: pem, bundleId: 'com.playsquarespool.app', productAdFree: 'com.playsquarespool.app.adfree_board' },
};

// Fetch mock: records calls, answers from `answers` (url substring → responder).
const calls = [];
const answers = new Map();
const fetchImpl = async (url, init = {}) => {
  calls.push({ url, init });
  for (const [k, fn] of answers) if (url.includes(k)) { const r = fn(url, init); return new Response(JSON.stringify(r.body), { status: r.status || 200, headers: { 'content-type': 'application/json' } }); }
  return new Response('{}', { status: 500 });
};
const b64url = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const jws = (payload) => `${b64url({ alg: 'ES256' })}.${b64url(payload)}.sig`;

let server, base, db, admin, other, boardId, purchases;
before(async () => {
  db = openDb(':memory:');
  purchases = createPurchases(db, { settings, fetchImpl });
  server = createApp({ db, tournament, webRoot: null, purchases }).listen(0);
  await new Promise(r => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  admin = (await call('POST', '/api/auth/signup', { body: { email: 'buy@example.com', password: 'correct horse battery', displayName: 'Buyer', client: 'native', firstBoard: { name: 'Paid board' } } })).json.token;
  other = (await call('POST', '/api/auth/signup', { body: { email: 'o@example.com', password: 'correct horse battery', displayName: 'Other', client: 'native', firstBoard: { name: 'Other board' } } })).json.token;
  boardId = (await call('GET', '/api/admin/boards', { token: admin })).json.boards[0].id;
});
after(() => server.close());

async function call(method, path, { token, body, headers = {}, raw } = {}) {
  const h = { 'X-Requested-With': 'fetch', ...headers };
  if (token) h.Authorization = `Bearer ${token}`;
  if (body !== undefined && raw === undefined) h['Content-Type'] = 'application/json';
  const res = await fetch(base + path, { method, headers: h, body: raw !== undefined ? raw : body !== undefined ? JSON.stringify(body) : undefined });
  return { status: res.status, json: await res.json().catch(() => null) };
}

test('upgrade status: off by default, both providers advertised when configured, admins only', async () => {
  const r = await call('GET', `/api/admin/boards/${boardId}/upgrade`, { token: admin });
  assert.equal(r.status, 200);
  assert.equal(r.json.adFree, false);
  assert.equal(r.json.price, '$4.99');
  assert.deepEqual(r.json.web, { available: true });
  assert.deepEqual(r.json.ios, { available: true, productId: 'com.playsquarespool.app.adfree_board' });
  assert.deepEqual(r.json.purchases, []);
  assert.equal((await call('GET', `/api/admin/boards/${boardId}/upgrade`, { token: other })).status, 404);
  assert.equal((await call('GET', `/api/admin/boards/${boardId}/upgrade`)).status, 401);
  // Unconfigured providers read as unavailable and refuse to start a checkout.
  const off = createPurchases(db, { settings: { priceLabel: '$4.99', stripe: {}, apple: {} }, fetchImpl });
  assert.deepEqual([off.web.available, off.ios.available], [false, false]);
  await assert.rejects(off.stripeCheckout({ id: boardId, name: 'x' }, { id: 'u' }), e => e.status === 503 && e.code === 'payments_unavailable');
});

test('website: checkout session is created for this board, the return visit confirms and grants once', async () => {
  answers.set('/checkout/sessions/cs_paid', () => ({ body: { id: 'cs_paid', client_reference_id: boardId, payment_status: 'paid', amount_total: 499, currency: 'usd', livemode: false, metadata: { user_id: 'u' } } }));
  answers.set('/checkout/sessions/cs_open', () => ({ body: { id: 'cs_open', client_reference_id: boardId, payment_status: 'unpaid' } }));
  answers.set('/checkout/sessions/cs_else', () => ({ body: { id: 'cs_else', client_reference_id: 'another-board', payment_status: 'paid' } }));
  answers.set('/checkout/sessions', (_u, init) => ({ body: { id: 'cs_new', url: 'https://checkout.stripe.com/c/pay/cs_new' } }));

  const co = await call('POST', `/api/admin/boards/${boardId}/upgrade/checkout`, { token: admin, body: {} });
  assert.equal(co.status, 200, JSON.stringify(co.json));
  assert.equal(co.json.url, 'https://checkout.stripe.com/c/pay/cs_new');
  const sent = new URLSearchParams(calls.at(-1).init.body);
  assert.equal(calls.at(-1).init.headers.authorization, 'Bearer sk_test_x');
  assert.equal(sent.get('mode'), 'payment');
  assert.equal(sent.get('line_items[0][price]'), 'price_adfree');
  assert.equal(sent.get('client_reference_id'), boardId);
  assert.match(sent.get('success_url'), new RegExp(`\\?checkout=\\{CHECKOUT_SESSION_ID\\}#/admin/b/${boardId}$`));
  assert.equal(sent.get('customer_email'), 'buy@example.com');

  // Not paid yet: nothing changes. Another board's session: refused.
  const open = await call('POST', `/api/admin/boards/${boardId}/upgrade/confirm`, { token: admin, body: { sessionId: 'cs_open' } });
  assert.equal(open.status, 200); assert.equal(open.json.adFree, false); assert.equal(open.json.status, 'unpaid');
  assert.equal((await call('POST', `/api/admin/boards/${boardId}/upgrade/confirm`, { token: admin, body: { sessionId: 'cs_else' } })).status, 400);
  assert.equal((await call('POST', `/api/admin/boards/${boardId}/upgrade/confirm`, { token: admin, body: { sessionId: 'nope' } })).status, 400);

  // Ads show before, nothing after.
  assert.ok((await call('GET', `/api/ads?event=ncaam&board=${boardId}`)).status === 200);
  const paid = await call('POST', `/api/admin/boards/${boardId}/upgrade/confirm`, { token: admin, body: { sessionId: 'cs_paid' } });
  assert.equal(paid.status, 200, JSON.stringify(paid.json));
  assert.equal(paid.json.adFree, true);
  assert.equal(paid.json.purchases.length, 1);
  assert.equal(paid.json.purchases[0].provider, 'stripe');
  assert.equal(paid.json.purchases[0].amountCents, 499);
  assert.equal(paid.json.purchases[0].environment, 'test');
  // Confirming again records nothing new.
  const again = await call('POST', `/api/admin/boards/${boardId}/upgrade/confirm`, { token: admin, body: { sessionId: 'cs_paid' } });
  assert.equal(again.json.purchases.length, 1);
  // The switch is visible everywhere it matters.
  assert.equal((await call('GET', `/api/admin/boards/${boardId}`, { token: admin })).json.board.adFree, true);
  assert.equal((await call('GET', `/api/boards/${boardId}/view`, { token: admin })).json.board.adFree, true);
  assert.deepEqual((await call('GET', `/api/ads?event=ncaam&board=${boardId}`)).json, { unit: null });
  // A second checkout for an ad-free board is refused.
  assert.equal((await call('POST', `/api/admin/boards/${boardId}/upgrade/checkout`, { token: admin, body: {} })).status, 409);
});

test('stripe webhook: signature required, paid checkout grants, other events are ignored', async () => {
  const other2 = (await call('POST', '/api/auth/signup', { body: { email: 'w@example.com', password: 'correct horse battery', displayName: 'Web', client: 'native', firstBoard: { name: 'Hook board' } } })).json.token;
  const hookBoard = (await call('GET', '/api/admin/boards', { token: other2 })).json.boards[0].id;
  const body = JSON.stringify({ type: 'checkout.session.completed', data: { object: { id: 'cs_hook', client_reference_id: hookBoard, payment_status: 'paid', amount_total: 499, currency: 'usd', livemode: true, metadata: { product: 'adfree_board' } } } });
  const t = Math.floor(Date.now() / 1000);
  const key = await crypto.subtle.importKey('raw', Buffer.from('whsec_test'), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sign = async (payload, ts = t) => Buffer.from(await crypto.subtle.sign('HMAC', key, Buffer.from(`${ts}.${payload}`))).toString('hex');
  const good = `t=${t},v1=${await sign(body)}`;
  assert.equal(await verifyStripeSignature(body, good, 'whsec_test'), true);
  assert.equal(await verifyStripeSignature(body, `t=${t},v1=${'0'.repeat(64)}`, 'whsec_test'), false);
  assert.equal(await verifyStripeSignature(body, `t=${t - 3600},v1=${await sign(body, t - 3600)}`, 'whsec_test'), false, 'stale timestamp');

  // No CSRF header on purpose: Stripe's servers do not send one.
  const post = (payload, sig) => fetch(base + '/api/webhooks/stripe', { method: 'POST', headers: { 'content-type': 'application/json', ...(sig ? { 'stripe-signature': sig } : {}) }, body: payload }).then(async r => ({ status: r.status, json: await r.json().catch(() => null) }));
  assert.equal((await post(body)).status, 400);
  assert.equal((await post(body, `t=${t},v1=deadbeef`)).status, 400);
  const ok = await post(body, good);
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  assert.equal(ok.json.handled, true);
  assert.equal((await call('GET', `/api/admin/boards/${hookBoard}`, { token: other2 })).json.board.adFree, true);
  // Replay: still one purchase row.
  await post(body, good);
  assert.equal((await call('GET', `/api/admin/boards/${hookBoard}/upgrade`, { token: other2 })).json.purchases.length, 1);
  // Unrelated event types are acknowledged and ignored.
  const noop = JSON.stringify({ type: 'payment_intent.created', data: { object: {} } });
  const r = await post(noop, `t=${t},v1=${await sign(noop)}`);
  assert.equal(r.status, 200); assert.equal(r.json.handled, false);
});

test('app store: the transaction must be this product, this app and this board; sandbox is tried after production', async () => {
  const token = (await call('POST', '/api/auth/signup', { body: { email: 'ios@example.com', password: 'correct horse battery', displayName: 'Ios', client: 'native', firstBoard: { name: 'Phone board' } } })).json.token;
  const bid = (await call('GET', '/api/admin/boards', { token })).json.boards[0].id;
  const tx = (over = {}) => ({ transactionId: '2000000123', bundleId: 'com.playsquarespool.app', productId: 'com.playsquarespool.app.adfree_board', appAccountToken: bid.toUpperCase(), price: 4990, currency: 'USD', type: 'Consumable', ...over });
  let current = tx();
  answers.set('api.storekit.itunes.apple.com/inApps/v1/transactions/', () => ({ status: 404, body: { errorCode: 4040010 } }));
  answers.set('api.storekit-sandbox.itunes.apple.com/inApps/v1/transactions/', () => ({ body: { signedTransactionInfo: jws(current) } }));

  // Wrong board, wrong product, refunded: refused.
  current = tx({ appAccountToken: '00000000-0000-4000-8000-000000000000' });
  assert.equal((await call('POST', `/api/admin/boards/${bid}/upgrade/apple`, { token, body: { transactionId: '2000000123' } })).status, 400);
  current = tx({ productId: 'com.playsquarespool.app.other' });
  assert.equal((await call('POST', `/api/admin/boards/${bid}/upgrade/apple`, { token, body: { transactionId: '2000000123' } })).status, 400);
  current = tx({ revocationDate: 1700000000000 });
  assert.equal((await call('POST', `/api/admin/boards/${bid}/upgrade/apple`, { token, body: { transactionId: '2000000123' } })).status, 400);
  assert.equal((await call('POST', `/api/admin/boards/${bid}/upgrade/apple`, { token, body: { transactionId: 'abc' } })).status, 400);
  assert.equal((await call('GET', `/api/admin/boards/${bid}`, { token })).json.board.adFree, false);

  current = tx();
  const before = calls.length;
  const ok = await call('POST', `/api/admin/boards/${bid}/upgrade/apple`, { token, body: { transactionId: '2000000123' } });
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  assert.equal(ok.json.adFree, true);
  assert.equal(ok.json.purchases[0].provider, 'apple');
  assert.equal(ok.json.purchases[0].environment, 'sandbox');
  assert.equal(ok.json.purchases[0].amountCents, 499);
  const urls = calls.slice(before).map(c => c.url);
  assert.ok(urls[0].startsWith('https://api.storekit.itunes.apple.com/'), 'production first');
  assert.ok(urls[1].startsWith('https://api.storekit-sandbox.itunes.apple.com/'), 'then sandbox');
  // The API call carried a signed ES256 JWT for our key.
  const auth = calls.slice(before)[0].init.headers.authorization;
  const [h, c] = auth.replace('Bearer ', '').split('.');
  assert.deepEqual(JSON.parse(Buffer.from(h, 'base64url')), { alg: 'ES256', kid: 'KEY1', typ: 'JWT' });
  const claims = JSON.parse(Buffer.from(c, 'base64url'));
  assert.equal(claims.iss, 'iss-1'); assert.equal(claims.aud, 'appstoreconnect-v1'); assert.equal(claims.bid, 'com.playsquarespool.app');
  // Retrying the same transaction (the app finishing late) adds nothing.
  await call('POST', `/api/admin/boards/${bid}/upgrade/apple`, { token, body: { transactionId: '2000000123' } });
  assert.equal((await call('GET', `/api/admin/boards/${bid}/upgrade`, { token })).json.purchases.length, 1);
  // Apple knows nothing about it anywhere: refused, not granted.
  answers.set('api.storekit-sandbox.itunes.apple.com/inApps/v1/transactions/', () => ({ status: 404, body: {} }));
  assert.equal((await call('POST', `/api/admin/boards/${bid}/upgrade/apple`, { token, body: { transactionId: '2000000999' } })).status, 400);
});
