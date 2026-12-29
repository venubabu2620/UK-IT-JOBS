// Runs the real payment functions with a pretend Dodo and a small pretend database:
// refunds, disputes, and pressing Pay again.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { stripTypeScriptTypes } = require('node:module');

const FOLDER = process.env.FUNCTIONS_FOLDER || path.join(__dirname, '../supabase/functions');
const SECRET = Buffer.from('test-secret').toString('base64');
const KEYS = { cv_plans: 'user_id', cv_pro_payments: 'payment_ref', cv_template_purchases: 'user_id,template_id', open_checkouts: 'user_id,item' };

function start() {
  const tables = { cv_plans: [{ user_id: 'u1', dodo_customer_id: 'c1' }], cv_pro_payments: [], cv_template_purchases: [], open_checkouts: [], refund_agreements: [] };
  const dodo = { payments: {}, checkouts: {}, made: 0 };
  const from = (name) => {
    const filters = [];
    let act = (rows) => rows;
    const run = async () => {
      await new Promise((done) => setTimeout(done, 2));
      return { data: act(tables[name].filter((row) => filters.every((f) => f(row)))), error: null };
    };
    const q = {
      select: () => q,
      eq: (k, v) => { filters.push((row) => row[k] === v); return q; },
      is: (k) => { filters.push((row) => row[k] == null); return q; },
      insert: (row) => { act = () => { tables[name].push(row); }; return q; },
      update: (change) => { act = (rows) => { rows.forEach((row) => Object.assign(row, change)); }; return q; },
      delete: () => { act = (rows) => { tables[name] = tables[name].filter((row) => !rows.includes(row)); }; return q; },
      upsert: (row, { onConflict, ignoreDuplicates }) => {
        assert.equal(onConflict, KEYS[name]);
        act = () => {
          const old = tables[name].find((x) => onConflict.split(',').every((k) => x[k] === row[k]));
          if (!old) tables[name].push({ ...row });
          else if (!ignoreDuplicates) Object.assign(old, row);
        };
        return q;
      },
      maybeSingle: async () => { const { data } = await run(); return { data: data[0] ? { ...data[0] } : null, error: null }; },
      then: (a, b) => run().then(a, b),
    };
    q.single = q.maybeSingle;
    return q;
  };
  const createClient = () => ({ from, auth: { getUser: async () => ({ data: { user: { id: 'u1', email: 'sam@example.com', user_metadata: {} } } }) } });
  const fetch = async (url, { method, body }) => {
    const [kind, id, action] = new URL(url).pathname.slice(1).split('/');
    if (kind === 'subscriptions') return Response.json({ items: [] });
    if (method === 'GET') return dodo[kind][id] ? Response.json(dodo[kind][id]) : Response.json({}, { status: 404 });
    if (action === 'expire') {
      // Dodo closes a page only when it has no payment and is still open
      const page = dodo.checkouts[id];
      if (!page) return Response.json({}, { status: 404 });
      if (page.payment_status || page.closed) return Response.json({ code: 'CHECKOUT_SESSION_NOT_OPEN' }, { status: 409 });
      page.closed = true;
      return Response.json({ id });
    }
    assert.equal(JSON.parse(body).customer.customer_id, 'c1');
    const session = `s${++dodo.made}`;
    dodo.checkouts[session] = { payment_status: null };
    return Response.json({ session_id: session, checkout_url: `https://pay.example/${session}` });
  };
  const load = (name) => {
    let handler;
    const code = stripTypeScriptTypes(fs.readFileSync(path.join(FOLDER, name, 'index.ts'), 'utf8').replace(/^import .*$/gm, ''));
    new Function('createClient', 'fetch', 'Deno', 'console', code)(createClient, fetch, {
      env: { get: (key) => ({ SITE_URL: undefined, DODO_WEBHOOK_SECRET: `whsec_${SECRET}` })[key] ?? (key === 'SITE_URL' ? undefined : 'x') },
      serve: (f) => { handler = f; },
    }, { error() {}, warn() {} });
    return handler;
  };
  const webhook = load('dodo-webhook'), checkout = load('dodo-checkout');
  return {
    tables, dodo,
    // Dodo sends a message
    async event(type, data) {
      const body = JSON.stringify({ type, data }), time = String(Math.floor(Date.now() / 1000));
      const signature = crypto.createHmac('sha256', Buffer.from(SECRET, 'base64')).update(`m.${time}.${body}`).digest('base64');
      const headers = { 'webhook-id': 'm', 'webhook-timestamp': time, 'webhook-signature': `v1,${signature}` };
      return (await webhook(new Request('http://x', { method: 'POST', body, headers }))).status;
    },
    // The person presses Pay
    async pay(product = 'template') {
      const body = JSON.stringify({ product, template_id: product === 'template' ? 'it-support' : undefined, agreed: true });
      const answer = await checkout(new Request('http://x', { method: 'POST', body, headers: { Authorization: 'Bearer x' } }));
      return { status: answer.status, ...(await answer.json()) };
    },
    payment(id, changes = {}) {
      dodo.payments[id] = {
        payment_id: id, total_amount: 499, created_at: '2026-12-29T10:00:00Z', customer: { customer_id: 'c1' }, refunds: [], disputes: [],
        metadata: { user_id: 'u1', plan: 'template', template_id: 'it-support' }, ...changes,
      };
      return { payment_id: id };
    },
  };
}
const FULL = { refund_status: 'full', refunds: [{ status: 'succeeded', amount: 499 }] };
const PART = { refund_status: 'partial', refunds: [{ status: 'succeeded', amount: 200 }, { status: 'failed', amount: 299 }] };

test('a refunded template is locked again, a part refund only lowers the sale', async () => {
  const s = start();
  assert.equal(await s.event('payment.succeeded', s.payment('p1')), 200);
  assert.equal(s.tables.cv_template_purchases[0].amount_pence, 499);
  await s.event('refund.succeeded', s.payment('p1', PART));
  assert.equal(s.tables.cv_template_purchases[0].amount_pence, 299);
  await s.event('refund.succeeded', s.payment('p1', FULL));
  assert.deepEqual(s.tables.cv_template_purchases, []);
  await s.event('payment.succeeded', { payment_id: 'p1' }); // the first message comes late, or again
  assert.deepEqual(s.tables.cv_template_purchases, []);
});

test('a lost card dispute counts as a refund, a won one does not', async () => {
  const s = start();
  await s.event('payment.succeeded', s.payment('p1'));
  await s.event('payment.succeeded', s.payment('p1', { disputes: [{ dispute_status: 'dispute_won' }] }));
  assert.equal(s.tables.cv_template_purchases.length, 1);
  await s.event('dispute.lost', s.payment('p1', { disputes: [{ dispute_status: 'dispute_lost' }] }));
  assert.equal(s.tables.cv_template_purchases.length, 0);
});

test('refunding a second payment for the same template keeps it unlocked', async () => {
  const s = start();
  await s.event('payment.succeeded', s.payment('p1'));
  await s.event('payment.succeeded', s.payment('p2'));
  await s.event('refund.succeeded', s.payment('p2', FULL));
  assert.equal(s.tables.cv_template_purchases[0].dodo_payment_id, 'p1');
});

test('Pro payments follow refunds too', async () => {
  const s = start(), pro = { subscription_id: 'sub', total_amount: 599, metadata: { user_id: 'u1' } };
  await s.event('payment.succeeded', s.payment('p1', pro));
  await s.event('refund.succeeded', s.payment('p1', { ...pro, ...PART }));
  assert.equal(s.tables.cv_pro_payments[0].amount_pence, 399);
  await s.event('refund.succeeded', s.payment('p1', { ...pro, ...FULL }));
  assert.deepEqual(s.tables.cv_pro_payments, []);
  await s.event('payment.succeeded', s.payment('p2', { ...pro, total_amount: 0 }));
  assert.deepEqual(s.tables.cv_pro_payments, []);
});

test('pressing Pay again closes the old page and opens a new one', async () => {
  for (const product of ['template', 'cv_pro']) {
    const s = start();
    const urls = [];
    for (let i = 0; i < 3; i++) urls.push((await s.pay(product)).url);
    assert.deepEqual(urls, ['s1', 's2', 's3'].map((id) => `https://pay.example/${id}`));
    // Only the newest page can still be paid
    assert.deepEqual(Object.keys(s.dodo.checkouts).filter((id) => !s.dodo.checkouts[id].closed), ['s3']);
  }
});

test('pressing Pay in two tabs at the same moment gives one page', async () => {
  const s = start();
  const [a, b] = await Promise.all([s.pay(), s.pay()]);
  assert.ok(a.url);
  assert.equal(b.url, a.url);
});

test('a card form left halfway does not stop a new try', async () => {
  const s = start();
  await s.pay();
  s.dodo.checkouts.s1.payment_status = 'requires_payment_method';
  assert.equal((await s.pay()).url, 'https://pay.example/s2');
});

test('a paid page is not opened again; a failed or old one gives a new page', async () => {
  const s = start();
  const first = await s.pay();
  s.dodo.checkouts.s1.payment_status = 'succeeded';
  assert.equal((await s.pay()).status, 409);
  s.dodo.checkouts.s1.payment_status = 'processing';
  assert.equal((await s.pay()).status, 409);
  s.dodo.checkouts.s1.payment_status = 'failed';
  const second = await s.pay();
  assert.notEqual(second.url, first.url);
  s.tables.open_checkouts[0].created_at = new Date(Date.now() - 24 * 3600_000).toISOString();
  const third = await s.pay();
  assert.notEqual(third.url, second.url);
  delete s.dodo.checkouts.s3; // Dodo does not know the page any more
  assert.notEqual((await s.pay()).url, third.url);
});

test('after a refund the template can be bought again', async () => {
  const s = start();
  await s.pay();
  s.dodo.checkouts.s1.payment_status = 'succeeded';
  await s.event('payment.succeeded', s.payment('p1'));
  await s.event('refund.succeeded', s.payment('p1', FULL));
  assert.equal((await s.pay()).url, 'https://pay.example/s2');
});
