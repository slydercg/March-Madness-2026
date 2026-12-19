// Branded boards for businesses (docs/BRANDED.md): creation, the brand fields, no money, and
// activation through the (mocked) Stripe checkout, which also makes the board ad-free.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { createApp } from '../src/app.js';
import { createPurchases } from '../src/services/purchases.js';

const tipoff = '2099-03-16T22:40:00.000Z';
const tournament = {
  async get(ev = 'ncaam') { return { event: ev, season: 2027, source: 'test', tipoff, locked: false, games: [], rounds: {}, phases: [], partial: false, stale: false, updatedAt: new Date().toISOString() }; },
  async forBoard(ev) { return this.get(ev); }, async tipoff() { return tipoff; },
  async describe(ev) { return { id: ev, startWord: 'tipoff' }; },
  async status() { return { status: 'ok' }; },
};
const settings = { priceLabel: '$4.99', brandedPriceLabel: '$149', stripe: { secretKey: 'sk_test_x', priceAdFree: 'price_adfree', priceBranded: 'price_branded' }, apple: {} };
const calls = [];
const fetchImpl = async (url, init = {}) => {
  calls.push({ url, init });
  if (url.endsWith('/checkout/sessions/cs_brand')) return Response.json({ id: 'cs_brand', client_reference_id: calls.boardId, payment_status: 'paid', amount_total: 14900, currency: 'usd', livemode: false, metadata: { product: 'branded_board' } });
  if (url.endsWith('/checkout/sessions')) return Response.json({ id: 'cs_brand', url: 'https://checkout.stripe.com/c/pay/cs_brand' });
  return new Response('{}', { status: 500 });
};

let server, base, token, id;
before(async () => {
  const db = openDb(':memory:');
  server = createApp({ db, tournament, webRoot: null, purchases: createPurchases(db, { settings, fetchImpl }) }).listen(0);
  await new Promise(r => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  token = (await call('POST', '/api/auth/signup', { body: { email: 'biz@example.com', password: 'correct horse battery', displayName: 'Tony', client: 'native' } })).json.token;
});
after(() => server.close());

async function call(method, path, { token, body } = {}) {
  const h = { 'X-Requested-With': 'fetch' };
  if (token) h.Authorization = `Bearer ${token}`;
  if (body !== undefined) h['Content-Type'] = 'application/json';
  const res = await fetch(base + path, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
  return { status: res.status, json: await res.json().catch(() => null) };
}

test('a branded board starts with the business as its sponsor, no price and an empty brand', async () => {
  const missing = await call('POST', '/api/admin/boards', { token, body: { name: 'Tony’s Super Bowl', event: 'superbowl', kind: 'branded' } });
  assert.equal(missing.status, 400);
  const r = await call('POST', '/api/admin/boards', { token, body: { name: 'Tony’s Super Bowl', event: 'superbowl', kind: 'branded', business: 'Tony’s Pizza' } });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  id = r.json.board.id; calls.boardId = id;
  assert.equal(r.json.board.kind, 'branded');
  assert.equal(r.json.board.branded, false);
  const b = (await call('GET', `/api/admin/boards/${id}`, { token })).json.board;
  assert.equal(b.sponsor.name, 'Tony’s Pizza');
  assert.equal(b.squarePrice, 0);
  assert.equal(b.payHandles, null);
  assert.deepEqual(b.brand, { offer: '', prizes: {}, cta: null, terms: '' });
  // Listed with its kind, and the view says what it is.
  const list = (await call('GET', '/api/admin/boards', { token })).json.boards;
  assert.equal(list.find(x => x.id === id).kind, 'branded');
  const view = (await call('GET', `/api/boards/${id}/view`, { token })).json;
  assert.equal(view.board.kind, 'branded');
  assert.equal(view.board.branded, false);
  assert.deepEqual(view.board.brand, { offer: '', prizes: {}, cta: null, terms: '' });
  // A plain board is still the default and has no brand.
  const plain = await call('POST', '/api/admin/boards', { token, body: { name: 'Family pool', event: 'superbowl' } });
  assert.equal(plain.json.board.kind, 'pool');
  assert.equal((await call('GET', `/api/admin/boards/${plain.json.board.id}`, { token })).json.board.brand, null);
  assert.equal((await call('PATCH', `/api/admin/boards/${plain.json.board.id}/brand`, { token, body: { offer: 'x' } })).status, 400);
});

test('brand: offer, prizes keyed by the event’s rounds, a call to action, fine print', async () => {
  const bad = await call('PATCH', `/api/admin/boards/${id}/brand`, { token, body: { prizes: { nope: '$5' } } });
  assert.equal(bad.status, 400);
  assert.equal((await call('PATCH', `/api/admin/boards/${id}/brand`, { token, body: { cta: { label: 'Book', url: 'not a site' } } })).status, 400);
  assert.equal((await call('PATCH', `/api/admin/boards/${id}/brand`, { token, body: {} })).status, 400);
  const ok = await call('PATCH', `/api/admin/boards/${id}/brand`, { token, body: {
    offer: 'Every square gets 10% off your next visit',
    prizes: { q1: '$25 gift card', q2: '', q3: 'Free pizza for a month', final: '$100 gift card' },
    cta: { label: 'Book a table', url: 'tonyspizza.com/squares' },
    terms: 'One prize per person.',
  } });
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  assert.deepEqual(ok.json.board.brand, {
    offer: 'Every square gets 10% off your next visit',
    prizes: { q1: '$25 gift card', q3: 'Free pizza for a month', final: '$100 gift card' }, // blanks drop out
    cta: { label: 'Book a table', url: 'https://tonyspizza.com/squares' },
    terms: 'One prize per person.',
  });
  // A partial patch keeps the rest; clearing the button works.
  const part = await call('PATCH', `/api/admin/boards/${id}/brand`, { token, body: { cta: null } });
  assert.equal(part.json.board.brand.cta, null);
  assert.equal(part.json.board.brand.offer, 'Every square gets 10% off your next visit');
  // Non-admins cannot touch it.
  const other = (await call('POST', '/api/auth/signup', { body: { email: 'x@example.com', password: 'correct horse battery', displayName: 'X', client: 'native' } })).json.token;
  assert.equal((await call('PATCH', `/api/admin/boards/${id}/brand`, { token: other, body: { offer: 'hijack' } })).status, 404);
});

test('no money on a branded board: payments are refused, prize values still add up', async () => {
  const pay = await call('PATCH', `/api/admin/boards/${id}/payments`, { token, body: { squarePrice: 10 } });
  assert.equal(pay.status, 400);
  assert.match(pay.json.message, /collects no money/);
  const payouts = { rounds: { q1: { enabled: true, amount: 25 }, q2: { enabled: false, amount: 0 }, q3: { enabled: true, amount: 60 }, final: { enabled: true, amount: 100 } } };
  const r = await call('PATCH', `/api/admin/boards/${id}`, { token, body: { payouts } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal((await call('GET', `/api/boards/${id}/view`, { token })).json.totals.pool, 185);
});

test('activation: a per-event Stripe purchase flips branded and ad-free together', async () => {
  const st = await call('GET', `/api/admin/boards/${id}/upgrade`, { token });
  assert.equal(st.status, 200);
  assert.deepEqual(st.json.branded, { active: false, activeAt: null, product: 'branded_board', price: '$149', web: { available: true } });
  // The product must match the board kind.
  const plainId = (await call('GET', '/api/admin/boards', { token })).json.boards.find(x => x.kind === 'pool').id;
  assert.equal((await call('POST', `/api/admin/boards/${plainId}/upgrade/checkout`, { token, body: { product: 'branded_board' } })).status, 400);
  assert.equal((await call('GET', `/api/admin/boards/${plainId}/upgrade`, { token })).json.branded, undefined);

  const co = await call('POST', `/api/admin/boards/${id}/upgrade/checkout`, { token, body: { product: 'branded_board' } });
  assert.equal(co.status, 200, JSON.stringify(co.json));
  const sent = new URLSearchParams(calls.at(-1).init.body);
  assert.equal(sent.get('line_items[0][price]'), 'price_branded');
  assert.equal(sent.get('metadata[product]'), 'branded_board');

  const done = await call('POST', `/api/admin/boards/${id}/upgrade/confirm`, { token, body: { sessionId: 'cs_brand' } });
  assert.equal(done.status, 200, JSON.stringify(done.json));
  assert.equal(done.json.product, 'branded_board');
  assert.equal(done.json.branded.active, true);
  assert.equal(done.json.adFree, true);
  assert.equal(done.json.purchases[0].product, 'branded_board');
  assert.equal(done.json.purchases[0].amountCents, 14900);
  const view = (await call('GET', `/api/boards/${id}/view`, { token })).json.board;
  assert.equal(view.branded, true);
  assert.equal(view.adFree, true);
  assert.deepEqual((await call('GET', `/api/ads?event=superbowl&board=${id}`)).json, { unit: null });
  // Activating twice is refused.
  assert.equal((await call('POST', `/api/admin/boards/${id}/upgrade/checkout`, { token, body: { product: 'branded_board' } })).status, 409);
  // A branded template carries the kind and brand to the new board, with fresh activation.
  const copy = await call('POST', '/api/admin/boards', { token, body: { name: 'Tony’s CFP', event: 'cfp', templateId: id } });
  assert.equal(copy.status, 201, JSON.stringify(copy.json));
  assert.equal(copy.json.board.kind, 'branded');
  assert.equal(copy.json.board.branded, false);
  assert.equal((await call('GET', `/api/admin/boards/${copy.json.board.id}`, { token })).json.board.brand.offer, 'Every square gets 10% off your next visit');
});
