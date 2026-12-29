// Runs the real AI CV Studio function with a pretend OpenAI and a pretend database.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { stripTypeScriptTypes } = require('node:module');

const FILE = process.env.CV_FUNCTION || path.join(__dirname, '../supabase/functions/cv-analyser/index.ts');
const CODE = stripTypeScriptTypes(fs.readFileSync(FILE, 'utf8').replace(/^import .*$/gm, ''));

const CV = 'Sam Example\nsam@example.com 07700 900123\nProfile\nTester\nKey Skills\n- SQL\nExperience\nWrote automated checks in Python for a shop.\nEducation\nBSc';
const JOB = 'QA Tester. You need SQL, Python and Selenium. Jira is useful.';
const NEEDS = {
  job_title: 'QA Tester',
  keywords: [
    { term: 'SQL', must_have: true, same_as: [] },
    { term: 'Selenium', must_have: true, same_as: [] },
    { term: 'Jira', must_have: false, same_as: [] },
    { term: 'Kubernetes', must_have: true, same_as: [] }, // not in the advert: must be dropped
  ],
};
const REVIEW = { summary: 'Good.', strengths: ['Clear'], weaknesses: [], matched_keywords: [], missing_keywords: [], improvement_suggestions: ['Add numbers'] };
const NEW_CV = CV.replace('Tester\n', 'QA Tester\n');
const ANSWERS = {
  analyse: { ats_score: 1, ...REVIEW },
  keywords: REVIEW,
  optimise: { ats_score: 1, ...REVIEW, evidence: [], optimised_cv: NEW_CV },
  generate: { ats_score: 1, ...REVIEW, evidence: [], generated_cv: NEW_CV },
};

// OpenAI's rules for an exact answer shape: every field listed as required, nothing extra.
function checkShape(shape) {
  if (shape.type === 'array') return checkShape(shape.items);
  if (shape.type !== 'object') return assert.ok(['string', 'integer', 'boolean'].includes(shape.type));
  assert.equal(shape.additionalProperties, false);
  assert.deepEqual(shape.required, Object.keys(shape.properties));
  Object.values(shape.properties).forEach(checkShape);
}
function fits(value, shape) {
  if (shape.type === 'array') return value.forEach((item) => fits(item, shape.items));
  if (shape.type !== 'object') return assert.equal(shape.type === 'integer' ? Number.isInteger(value) : typeof value === shape.type, true);
  assert.deepEqual(Object.keys(value).sort(), Object.keys(shape.properties).sort());
  Object.entries(value).forEach(([key, item]) => fits(item, shape.properties[key]));
}

async function run(action, { hangs = false, ai = (answer) => ({ status: 200, body: { output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(answer) }] }] } }) } = {}) {
  const plan = { free_checks_used: 1 };
  const sent = [];
  let handler;
  const table = () => {
    const q = { eq: () => q, select: () => q, maybeSingle: async () => ({ data: { ...plan } }), then: (done) => done({ data: [{}], error: null }) };
    q.update = (change) => { Object.assign(plan, change); return q; };
    return q;
  };
  const createClient = () => ({
    auth: { getUser: async () => ({ data: { user: { id: 'u1' } } }) },
    from: table,
    rpc: async () => ({ data: { allowed: true, is_pro: false, free_checks_used: 1, free_checks_limit: 3 }, error: null }),
  });
  const fetch = async (url, options) => {
    const request = JSON.parse(options.body);
    sent.push(request);
    assert.equal(request.store, false); // OpenAI must not keep the CV
    if (hangs) return new Promise((_, stop) => options.signal.addEventListener('abort', () => stop(options.signal.reason)));
    const answer = request.input.includes('List what this job description asks for') ? NEEDS : ANSWERS[action];
    const { status, body } = ai(answer);
    return new Response(JSON.stringify(body), { status });
  };
  const quiet = { ...console, error() {} };
  const limits = [];
  // The real time limit is noted, but the test waits only a moment.
  const quickLimit = { timeout: (ms) => { limits.push(ms); const stop = new AbortController(); if (hangs) setTimeout(() => stop.abort(), 20); return stop.signal; } };
  new Function('serve', 'createClient', 'fetch', 'Deno', 'console', 'AbortSignal', CODE)(
    (f) => { handler = f; }, createClient, fetch, { env: { get: () => 'x' } }, quiet, quickLimit,
  );
  const response = await handler(new Request('https://example.com', {
    method: 'POST', headers: { Authorization: 'Bearer x' }, body: JSON.stringify({ cvText: CV, jobDescription: JOB, action }),
  }));
  return { status: response.status, body: await response.json(), sent, plan, limits, answer: ANSWERS[action] };
}

for (const action of Object.keys(ANSWERS)) {
  test(`AI CV Studio: ${action} asks the AI correctly and returns a result`, async () => {
    const { status, body, sent, plan } = await run(action);
    assert.equal(status, 200);
    assert.equal(body.success, true);
    assert.equal(plan.free_checks_used, 1);
    sent.forEach((request) => {
      assert.equal(request.model, 'gpt-6-luna');
      assert.deepEqual(request.reasoning, { effort: 'none' }); // temperature is refused with any other effort
      assert.equal(request.temperature, 0);
      const { type, strict, schema } = request.text.format;
      assert.equal(type, 'json_schema');
      assert.equal(strict, true);
      checkShape(schema);
    });
    fits(NEEDS, sent[0].text.format.schema);
    fits(ANSWERS[action], sent[1].text.format.schema);
    assert.deepEqual(body.analysis.job_needs.keywords.map((k) => k.term), ['SQL', 'Selenium', 'Jira']);
    if (action === 'optimise' || action === 'generate') {
      const cv = body.analysis[action === 'optimise' ? 'optimised_cv' : 'generated_cv'];
      assert.match(cv, /Key Skills\n- Selenium\n- Jira\n- SQL/);
      assert.deepEqual(body.analysis.to_confirm, ['Selenium', 'Jira']);
      assert.ok(body.analysis.new_ats_score > body.analysis.original_ats_score);
    } else {
      assert.deepEqual(body.analysis.matched_keywords, ['SQL']);
      assert.deepEqual(body.analysis.missing_keywords, ['Selenium', 'Jira']);
    }
  });
}

const FAILURES = {
  'an error from OpenAI': () => ({ status: 400, body: { error: { message: 'no' } } }),
  'a refusal': () => ({ status: 200, body: { output: [{ content: [{ type: 'refusal', refusal: 'no' }] }] } }),
  'an answer cut in half': () => ({ status: 200, body: { status: 'incomplete', output: [{ content: [{ type: 'output_text', text: '{"summary":"Go' }] }] } }),
};
for (const [name, ai] of Object.entries(FAILURES)) {
  test(`AI CV Studio: ${name} gives the free check back`, async () => {
    const { status, body, plan } = await run('optimise', { ai });
    assert.equal(status, 500);
    assert.equal(plan.free_checks_used, 0);
    assert.match(body.error, /did not use one of your free checks/);
  });
}

test('AI CV Studio: an AI that never answers gives the free check back', { timeout: 5000 }, async () => {
  const { body, plan, limits } = await run('optimise', { hangs: true });
  assert.equal(body.success, false);
  assert.match(body.error, /did not use one of your free checks/);
  assert.equal(plan.free_checks_used, 0);
  assert.ok(limits[0] > 60_000 && limits[0] < 150_000); // Supabase stops the function at 150 seconds
});
