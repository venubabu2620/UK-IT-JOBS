// Opens the real pages in a real browser with made-up data and presses the buttons.
// Run from the tests folder:  npm install && npx playwright install chromium && npm test
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const { signedIn, signedOut } = require('./data.js');

const ROOT = path.join(__dirname, '..');
const FAKE_SUPABASE = fs.readFileSync(path.join(__dirname, 'fake-supabase.js'), 'utf8');
const PAGES = fs.readdirSync(ROOT).filter((name) => name.endsWith('.html'));
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };

let browser;
before(async () => { browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined }); });
after(() => browser.close());

// Opens one page. Files come from this folder; everything outside it is blocked.
async function open(file, data) {
  const page = await browser.newPage({ viewport: { width: 1300, height: 900 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.hostname === 'site.test') {
      const wanted = path.join(ROOT, url.pathname);
      if (fs.existsSync(wanted)) return route.fulfill({ path: wanted, contentType: TYPES[path.extname(wanted)] });
      errors.push(`missing file: ${url.pathname}`);
      return route.fulfill({ status: 404, body: '' });
    }
    if (url.pathname.includes('supabase-js')) return route.fulfill({ contentType: TYPES['.js'], body: FAKE_SUPABASE });
    if (url.hostname === 'cdn.tailwindcss.com') return route.fulfill({ contentType: TYPES['.js'], body: 'window.tailwind={}' });
    if (url.pathname.includes('pdf')) return route.fulfill({ contentType: TYPES['.js'], body: 'export const GlobalWorkerOptions = {}, getDocument = () => {};' });
    return route.fulfill({ contentType: TYPES['.js'], body: '' });
  });
  await page.addInitScript((fx) => {
    window.__FX = fx;
    window.shared = [];
    navigator.share = (data) => { window.shared.push(data); return Promise.resolve(); };
    localStorage.setItem('ukit_cookie_choice', JSON.stringify({ value: 'no', at: Date.now() }));
    // No Tailwind here, so hide "hidden" things ourselves.
    addEventListener('DOMContentLoaded', () => {
      const style = document.createElement('style');
      style.textContent = '.hidden{display:none!important}';
      document.head.append(style);
    });
  }, data);
  await page.goto(`http://site.test/${file}`);
  await page.waitForTimeout(300);
  return { page, errors };
}

for (const file of PAGES) {
  test(`${file} opens without errors, signed in and signed out`, async () => {
    for (const data of [signedIn, signedOut]) {
      const { page, errors } = await open(file, data);
      assert.deepEqual(errors, []);
      await page.close();
    }
  });

  test(`${file} has no links to missing pages`, () => {
    const html = fs.readFileSync(path.join(ROOT, file), 'utf8');
    for (const [, link] of html.matchAll(/(?:href|src)="([^"$]+)"/g)) {
      if (/^(https?:|mailto:|tel:|data:|#|\/\/)/.test(link)) continue;
      const target = link.split(/[?#]/)[0].replace(/^\.?\//, '') || 'index.html';
      assert.ok(fs.existsSync(path.join(ROOT, target)), `${file} links to ${link}`);
    }
  });
}

test('jobs page: signed-out visitors see the sign-in page, not the jobs', async () => {
  const { page } = await open('index.html', signedOut);
  assert.equal(await page.locator('#loginPage').isVisible(), true);
  assert.equal(await page.locator('#appContent').isVisible(), false);
  await page.close();
});

test('jobs page: list, Load more, search and role buttons', async () => {
  const { page, errors } = await open('index.html', signedIn);
  const cards = page.locator('#jobList article');
  assert.equal(await cards.count(), 50);
  await page.evaluate(() => loadMoreJobs());
  await page.waitForTimeout(100);
  assert.equal(await cards.count(), 62);
  await page.evaluate(() => { document.getElementById('searchInput').value = 'python london'; runSearch(); });
  await page.waitForTimeout(400);
  assert.equal(await cards.count(), 5);
  await page.evaluate(() => clearAllFilters());
  await page.waitForTimeout(400);
  await page.evaluate(() => applyChipFilter('qa', document.querySelector('[data-chip="qa"]')));
  await page.waitForTimeout(400);
  const titles = await cards.locator('h3').allTextContents();
  assert.ok(titles.length > 5 && titles.every((title) => /qa|test/i.test(title)), titles.join());
  assert.deepEqual(errors, []);
  await page.close();
});

test('job cards: Details, Share, Save and Remove work, even with nasty adverts', async () => {
  const { page, errors } = await open('index.html', signedIn);
  const result = await page.evaluate(async () => {
    const pause = () => new Promise((done) => setTimeout(done, 30));
    const ids = [...document.querySelectorAll('#jobList article')].slice(0, 8).map((card) => card.dataset.jobId);
    const card = (id) => document.querySelector(`#jobList article[data-job-id="${id}"]`);
    const out = { ids, shared: [], saved: [], removed: 0 };
    for (const id of ids) {
      card(id).querySelector('[aria-label="Share job"]').click();
      if (window.shared.at(-1)?.url.endsWith(`?job=${id}`)) out.shared.push(id);
      card(id).querySelector('[aria-label="Save job"]').click();
      await pause();
      if (card(id).querySelector('[aria-label="Saved job"]')) out.saved.push(id);
    }
    showSavedJobs();
    await pause();
    for (let i = 0; i < ids.length; i++) {
      const before = savedJobs.length;
      document.querySelector('#savedJobsList button').click();
      await pause();
      if (savedJobs.length === before - 1) out.removed++;
    }
    hideSavedJobs();
    card('nasty-1').querySelector('[data-job-details]').click();
    await pause();
    out.hacked = window.HACKED ?? null;
    return out;
  });
  assert.ok(result.ids.includes('nasty-1') && result.ids.includes('nasty-2'));
  assert.deepEqual(result.shared, result.ids);
  assert.deepEqual(result.saved, result.ids);
  assert.equal(result.removed, result.ids.length);
  assert.equal(result.hacked, null);
  assert.deepEqual(errors, []);
  await page.close();
});

test('Team Portal: every section opens for a Super Admin', async () => {
  const { page, errors } = await open('admin.html', signedIn);
  const names = await page.evaluate(() => [...new Set([...document.querySelectorAll('[data-page]')].map((button) => button.dataset.page))]);
  assert.ok(names.length >= 12, names.join());
  for (const name of names) {
    await page.evaluate((section) => document.querySelector(`[data-page="${section}"]`).click(), name);
    await page.waitForTimeout(60);
    assert.equal(await page.locator(`#page-${name}`).isVisible(), true, name);
  }
  assert.equal(await page.evaluate(() => window.HACKED ?? null), null);
  assert.deepEqual(errors, []);
  await page.close();
});

test('Team Portal: people outside the team are kept out', async () => {
  const outsider = { ...signedIn, user: { id: 'someone-else', email: 'x@example.com' } };
  const { page } = await open('admin.html', outsider);
  assert.equal(await page.locator('#app').isVisible(), false);
  assert.equal(await page.locator('#denied').isVisible(), true);
  await page.close();
});
