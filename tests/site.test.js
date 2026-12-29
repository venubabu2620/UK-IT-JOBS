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

// Supabase repeats its sign-in event when a tab is shown again.
const signInAgain = (page) => page.evaluate(async () => {
  window.__listeners.forEach((listener) => listener('SIGNED_IN', { user: window.__FX.user }));
  await new Promise((done) => setTimeout(done, 200));
});

test('Team Portal: stays open when the internet drops, and recovers by itself', async () => {
  const { page } = await open('admin.html', signedIn);
  await page.evaluate(() => { window.__FX.offline = true; });
  await signInAgain(page);
  assert.equal(await page.locator('#app').isVisible(), true);
  assert.equal(await page.locator('#denied').isVisible(), false);
  await page.close();

  const second = (await open('admin.html', { ...signedIn, offline: true })).page;
  assert.equal(await second.locator('#deniedTitle').textContent(), 'Could not check your access');
  assert.equal(await second.locator('#app').isVisible(), false);
  await second.evaluate(() => { window.__FX.offline = false; window.dispatchEvent(new Event('online')); });
  await second.waitForTimeout(200);
  assert.equal(await second.locator('#app').isVisible(), true);
  assert.equal(await second.locator('#denied').isVisible(), false);
  await second.close();
});

test('Team Portal: someone removed from the team loses the portal', async () => {
  const { page } = await open('admin.html', signedIn);
  await page.evaluate(() => { window.__FX.tables.admin_users = []; });
  await signInAgain(page);
  assert.equal(await page.locator('#app').isVisible(), false);
  assert.equal(await page.locator('#deniedTitle').textContent(), 'Not on the team yet');
  await page.close();
});

test('Team Portal: Clean-up only says "Deleted" when jobs are really gone', async () => {
  for (const refuseDelete of [true, false]) {
    const { page } = await open('admin.html', { ...signedIn, refuseDelete });
    page.on('dialog', (dialog) => dialog.accept());
    await page.evaluate(() => document.querySelector('[data-page="automation"]').click());
    await page.evaluate(() => { document.getElementById('oldDays').value = '14'; });
    await page.click('#checkExpired');
    await page.click('#cleanupDelete');
    await page.waitForTimeout(200);
    const notice = await page.locator('#notice').textContent();
    const logged = await page.evaluate(() => window.__FX.tables.admin_activity.some((row) => row.action === 'jobs_cleanup'));
    if (refuseDelete) assert.match(notice, /^No jobs were deleted/);
    else assert.match(notice, /^Deleted \d+ jobs?\.$/);
    assert.equal(logged, !refuseDelete);
    await page.close();
  }
});

test('Team Portal: a Super Admin cannot change their own role', async () => {
  const { page } = await open('admin.html', signedIn);
  await page.evaluate(() => document.querySelector('[data-page="admins"]').click());
  const add = async (email, role) => {
    await page.fill('#newAdminEmail', email);
    await page.selectOption('#newAdminRole', role);
    await page.click('#addAdminBtn');
    await page.waitForTimeout(100);
    return page.locator('#addAdminMsg').textContent();
  };
  assert.match(await add('Sam@example.com', 'editor'), /^This is your own account/);
  assert.match(await add('jo@example.com', 'admin'), /jo@example\.com added as Admin/);
  await page.close();
});

test('Team Portal: Add job asks for the Apply link', async () => {
  const { page } = await open('admin.html', signedIn);
  await page.evaluate(() => document.querySelector('[data-page="jobs"]').click());
  await page.click('#addJob');
  await page.fill('#jobTitle', 'Tester');
  await page.fill('#jobCompany', 'Example Ltd');
  await page.check('#jobSponsorOk');
  await page.click('#saveJob');
  assert.equal(await page.locator('#formError').textContent(), 'Please add the Apply link. It starts with https://');
  await page.fill('#jobUrl', 'javascript:alert(1)');
  await page.click('#saveJob');
  assert.equal(await page.locator('#jobDialog').isVisible(), true);
  await page.fill('#jobUrl', 'https://example.com/new');
  await page.click('#saveJob');
  await page.waitForTimeout(200);
  assert.equal(await page.locator('#jobDialog').isVisible(), false);
  const saved = await page.evaluate(() => window.__FX.tables.jobs.find((job) => job.apply_url === 'https://example.com/new'));
  assert.equal(saved.job_description, '');
  await page.close();
});

test('Team Portal: CSV import needs an Apply link in every row', async () => {
  const { page } = await open('admin.html', signedIn);
  await page.evaluate(() => document.querySelector('[data-page="settings"]').click());
  const importFile = async (text) => {
    await page.setInputFiles('#csvFile', { name: 'jobs.csv', mimeType: 'text/csv', buffer: Buffer.from(text) });
    await page.check('#csvSponsorOk');
    await page.click('#importCsv');
    await page.waitForTimeout(200);
    return page.locator('#importResult').textContent();
  };
  assert.match(await importFile('title,company,apply_url\nA,B,https://example.com/a\nC,D,'), /^Nothing imported\. 1 row has no/);
  assert.equal(await importFile('title,company,apply_url\nA,B,https://example.com/a'), 'Imported 1 jobs successfully.');
  await page.close();
});

test('jobs page: two open tabs do not add more and more listeners', async () => {
  const { page } = await open('index.html', signedIn);
  for (let i = 0; i < 4; i++) {
    await page.evaluate(() => window.dispatchEvent(new StorageEvent('storage', { key: 'sb-x-auth-token' })));
    await page.waitForTimeout(50);
  }
  assert.equal(await page.evaluate(() => window.__listeners.length), 1);
  await page.close();
});
