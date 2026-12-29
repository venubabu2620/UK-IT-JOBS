// Runs the real payment function with a pretend Dodo and a pretend database.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { stripTypeScriptTypes } = require('node:module');

const FILE = process.env.CHECKOUT_FUNCTION || path.join(__dirname, '../supabase/functions/dodo-checkout/index.ts');
const CODE = stripTypeScriptTypes(fs.readFileSync(FILE, 'utf8').replace(/^import .*$/gm, ''));
const pause = () => new Promise((done) => setTimeout(done, 5));

// Presses "pay" once or several times at the same moment. Returns the customers used for payment.
async function pay({ plan = null, clicks = 1 } = {}) {
  const plans = new Map(plan ? [['u1', { user_id: 'u1', ...plan }]] : []);
  const state = { created: 0, paidBy: [], agreements: 0, plans };
  const table = (name) => {
    let act = () => {}, onlyIfNull = null;
    const run = async () => {
      await pause();
      if (name === 'cv_plans') act();
      return { error: null };
    };
    const q = {
      select: () => q, eq: () => q,
      is: (column) => { onlyIfNull = column; return q; },
      insert: () => { state.agreements++; return q; },
      upsert: (row, options) => {
        act = () => { if (!(options?.ignoreDuplicates && plans.has('u1'))) plans.set('u1', { ...plans.get('u1'), ...row }); };
        return q;
      },
      update: (change) => {
        act = () => { const row = plans.get('u1'); if (row && !(onlyIfNull && row[onlyIfNull])) Object.assign(row, change); };
        return q;
      },
      maybeSingle: async () => { await pause(); return { data: name === 'cv_plans' && plans.has('u1') ? { ...plans.get('u1') } : null, error: null }; },
      then: (done, fail) => run().then(done, fail),
    };
    q.single = q.maybeSingle;
    return q;
  };
  const createClient = () => ({
    auth: { getUser: async () => ({ data: { user: { id: 'u1', email: 'sam@example.com', user_metadata: {} } } }) },
    from: table,
  });
  const fetch = async (url, options) => {
    await pause();
    if (url.endsWith('/customers')) return Response.json({ customer_id: `customer-${++state.created}` });
    if (url.includes('/subscriptions?')) return Response.json({ items: [] });
    state.paidBy.push(JSON.parse(options.body).customer.customer_id);
    return Response.json({ checkout_url: 'https://pay.example' });
  };
  let handler;
  new Function('createClient', 'fetch', 'Deno', CODE)(createClient, fetch, {
    env: { get: (name) => (name === 'SITE_URL' ? undefined : 'x') }, serve: (f) => { handler = f; },
  });
  const press = () => handler(new Request('https://example.com', {
    method: 'POST', headers: { Authorization: 'Bearer x' }, body: JSON.stringify({ product: 'cv_pro', agreed: true }),
  }));
  state.answers = await Promise.all(Array.from({ length: clicks }, async () => (await press()).json()));
  return state;
}

test('a new customer is saved and used for the payment', async () => {
  const { answers, paidBy, plans, agreements } = await pay();
  assert.deepEqual(answers, [{ success: true, url: 'https://pay.example' }]);
  assert.deepEqual(paidBy, ['customer-1']);
  assert.equal(plans.get('u1').dodo_customer_id, 'customer-1');
  assert.equal(agreements, 1);
});

test('two payment pages at once both use the saved customer', async () => {
  const { answers, paidBy, plans, created } = await pay({ clicks: 2 });
  assert.equal(created, 2); // both really started at the same moment
  assert.ok(answers.every((answer) => answer.success));
  const saved = plans.get('u1').dodo_customer_id;
  assert.deepEqual(paidBy, [saved, saved]);
});

test('someone who used free checks first keeps their count', async () => {
  const { paidBy, plans } = await pay({ plan: { free_checks_used: 2, dodo_customer_id: null } });
  assert.deepEqual(paidBy, ['customer-1']);
  assert.equal(plans.get('u1').free_checks_used, 2);
});

test('a returning customer is not made again', async () => {
  const { created, paidBy } = await pay({ plan: { dodo_customer_id: 'old-customer' } });
  assert.equal(created, 0);
  assert.deepEqual(paidBy, ['old-customer']);
});
