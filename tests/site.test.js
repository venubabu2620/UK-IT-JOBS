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
      const wanted = path.join(ROOT, url.pathname === '/' ? 'index.html' : url.pathname);
      // The pretend Supabase is not the real file, so its fingerprint cannot match: leave the check out.
      if (wanted.endsWith('.html') && fs.existsSync(wanted)) {
        const body = fs.readFileSync(wanted, 'utf8').replace(/ integrity="[^"]*" crossorigin="anonymous"/, '');
        return route.fulfill({ contentType: TYPES['.html'], body });
      }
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

test('the home page is always linked as / and never as /index.html', async () => {
  for (const file of PAGES) assert.doesNotMatch(fs.readFileSync(path.join(ROOT, file), 'utf8'), /["'][^"' ]*index\.html["']/, file);
  for (const file of ['ai-cv-studio.html', 'cv-templates.html']) {
    const { page, errors } = await open(file, signedOut);
    await page.waitForURL('http://site.test/');
    assert.deepEqual(errors, []);
    await page.close();
  }
});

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

test('job cards: IT support jobs say that a visa is unlikely, other jobs do not', async () => {
  const { page } = await open('index.html', signedIn);
  const unlikely = await page.evaluate(() => ['IT Support Technician', '2nd Line Service Desk Engineer', 'ICT Technician',
    'Service Desk Manager', 'Database Administrator', 'Data Analyst', 'Application Support Engineer', 'Python Developer'].filter(isVisaUnlikely));
  assert.deepEqual(unlikely, ['IT Support Technician', '2nd Line Service Desk Engineer', 'ICT Technician']);
  const tagged = await page.$$eval('#jobList article', (cards) =>
    cards.filter((card) => card.innerText.includes('May not get a visa')).map((card) => card.querySelector('h3').textContent));
  assert.ok(tagged.length > 0 && tagged.every((title) => title.startsWith('IT Support Analyst')));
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
  const head = 'title,company,apply_url,salary_min,salary_max\n', link = 'https://example.com/a';
  assert.match(await importFile(`${head}A,B,${link}\nC,D,`), /^Nothing imported\. Row 3 has no Apply link/);
  assert.match(await importFile(`${head}A,B,${link}\n,D,${link}`), /^Nothing imported\. Row 3 has no title or no company/);
  assert.match(await importFile(`${head}A,B,${link},forty,`), /^Nothing imported\. Row 2 has pay we cannot read/);
  assert.match(await importFile(`${head}A,B,${link},50000,40000`), /^Nothing imported\. Row 2 has a minimum pay higher/);
  assert.match(await importFile('title,apply_url\nA,x'), /no column called company/);
  assert.equal(await importFile(`Title,Company,Apply URL,Salary Min,salary_max\nA,B,${link},"45,000",£50k`), 'Imported 1 job successfully.');
  const saved = await page.evaluate(() => window.__FX.tables.jobs.find((job) => job.apply_url === 'https://example.com/a'));
  assert.deepEqual([saved.salary_min, saved.salary_max], [45000, 50000]);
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

test('jobs page: a picture link in the news cannot become code', async () => {
  const post = { id: 1, title: 'T', content: 'C', category: 'News', status: 'published', published_at: '2026-12-01T10:00:00Z' };
  const bad = { ...post, image_url: 'https://x.test/a"onerror="window.HACKED=1', title: '<img src=x onerror=window.HACKED=1>' };
  const { page } = await open('index.html', { ...signedIn, tables: { ...signedIn.tables, posts: [bad] } });
  await page.evaluate(() => { openNewsList(); openNews(0); });
  await page.waitForTimeout(200);
  assert.equal(await page.evaluate(() => window.HACKED ?? null), null);
  assert.equal(await page.locator('#newsDialogBody h3').textContent(), bad.title);
  assert.equal(await page.locator('#newsDialogBody img').getAttribute('src'), bad.image_url);
  await page.close();
});

test('jobs page: Load more keeps the jobs when the internet drops', async () => {
  const { page } = await open('index.html', signedIn);
  const cards = page.locator('#jobList article');
  const before = await cards.count();
  await page.evaluate(() => { window.__FX.offline = true; });
  await page.click('#loadMoreJobsButton');
  assert.equal(await cards.count(), before);
  assert.equal(await page.locator('#loadMoreJobsButton').textContent(), 'Could not load more. Press to try again');
  await page.evaluate(() => { window.__FX.offline = false; });
  await page.click('#loadMoreJobsButton');
  await page.waitForTimeout(200);
  assert.ok(await cards.count() > before);
  await page.close();
});

test('jobs page: a shared job is not called closed when the internet drops', async () => {
  const { page } = await open('index.html', signedIn);
  const box = page.locator('#sharedJob');
  await page.evaluate(async () => {
    window.__FX.offline = true;
    sessionStorage.setItem('ukit_shared_job', 'Python Developer 0');
    await showSharedJob();
    window.__FX.offline = false;
  });
  assert.match(await box.textContent(), /Could not load the shared job/);
  await box.getByText('Try again').dispatchEvent('click'); // the welcome pop-up may be on top
  await page.waitForTimeout(200);
  assert.match(await box.textContent(), /A friend shared this job/);
  await page.close();
});

test('AI CV Studio: a finished CV stays when another tool is opened', async () => {
  const { page } = await open('ai-cv-studio.html', signedIn);
  await page.evaluate(() => {
    selectTab('optimise');
    renderResults({ optimised_cv: 'MY CV\n- SQL', to_confirm: ['SQL'], original_ats_score: 40, new_ats_score: 60, exact_ats_score: 60, keyword_worth: { SQL: 5 } }, 'optimise');
  });
  await page.click('[data-tab="keywords"]');
  assert.equal(await page.locator('#results').isVisible(), false);
  assert.equal(await page.locator('#emptyState').isVisible(), true);
  await page.click('[data-tab="optimise"]');
  assert.equal(await page.locator('#cvPreview').textContent(), 'MY CV\n- SQL');
  await page.uncheck('.skill-tick'); // its buttons still work
  assert.equal(await page.locator('#cvPreview').textContent(), 'MY CV');
  await page.click('[data-tab="optimise"]'); // pressing the same tool again changes nothing
  assert.equal(await page.locator('#newScore').textContent(), '55');
  await page.close();
});

test('Team Portal: a double click saves a news post or employer only once', async () => {
  const { page } = await open('admin.html', signedIn);
  const saved = await page.evaluate(async () => {
    const from = supabaseClient.from.bind(supabaseClient);
    // Saving takes a moment, as on the real site.
    supabaseClient.from = (name) => {
      const table = from(name), insert = table.insert.bind(table);
      table.insert = (row) => ({ then: (done) => setTimeout(() => insert(row).then(done), 100) });
      return table;
    };
    const doubleClick = (form) => { const b = document.querySelector(`#${form} button:not([type="button"])`); b.click(); b.click(); };
    document.getElementById('newPost').click();
    document.getElementById('postTitle').value = 'Once';
    document.getElementById('postContent').value = 'Text';
    doubleClick('postForm');
    await new Promise((done) => setTimeout(done, 500));
    document.getElementById('addEmployer').click();
    document.getElementById('employerName').value = 'Once';
    doubleClick('employerForm');
    await new Promise((done) => setTimeout(done, 500));
    const count = (name, column) => window.__FX.tables[name].filter((row) => row[column] === 'Once').length;
    return [count('posts', 'title'), count('employers', 'name')];
  });
  assert.deepEqual(saved, [1, 1]);
  await page.close();
});

test('jobs page: Load more shows no job twice when new jobs arrived meanwhile', async () => {
  const { page } = await open('index.html', signedIn);
  const got = await page.evaluate(async () => {
    const table = window.__FX.tables.jobs;
    for (let i = 0; i < 5; i++) table.unshift({ ...table[3], id: `new-${i}`, apply_url: `https://x.test/new-${i}`, created_at: new Date().toISOString() });
    await fetchJobs(true);
    return { ids: [...document.querySelectorAll('#jobList article')].map((card) => card.dataset.jobId), more: !!document.getElementById('loadMoreJobsButton') };
  });
  assert.equal(new Set(got.ids).size, got.ids.length);
  assert.ok(got.ids.length > 50);
  assert.equal(got.more, false); // everything was read, so the button goes away
  await page.close();
});

test('jobs page: with no internet it says so, and Try again loads the jobs', async () => {
  const { page } = await open('index.html', { ...signedIn, offline: true });
  assert.match(await page.locator('#jobList').textContent(), /check your internet connection/);
  assert.equal(await page.locator('#resultsCount').textContent(), '');
  await page.evaluate(() => { window.__FX.offline = false; });
  await page.locator('#jobList').getByText('Try again').dispatchEvent('click');
  await page.waitForTimeout(200);
  assert.ok(await page.locator('#jobList article').count() > 0);
  await page.close();
});

test('Team Portal: with no internet, Activity Logs keeps its list and nothing asks for SQL', async () => {
  const log = Array.from({ length: 70 }, (_, i) => ({ id: i, action: 'job_created', details: `Job ${i}`, admin_email: 'a@x.test', created_at: new Date(Date.now() - i * 60000).toISOString() }));
  const { page } = await open('admin.html', { ...signedIn, tables: { ...signedIn.tables, admin_activity: log } });
  const got = await page.evaluate(async () => {
    window.__FX.offline = true;
    await loadActivity(true);
    await loadPosts();
    await loadEmployers();
    const text = (id) => document.getElementById(id).textContent;
    return { rows: document.getElementById('activityBody').rows.length, words: [text('actInfo'), text('postsBody'), text('employersBody')] };
  });
  assert.equal(got.rows, 50);
  for (const words of got.words) {
    assert.match(words, /check your internet connection/);
    assert.doesNotMatch(words, /SQL/);
  }
  await page.close();
});

test('CV Templates: no Buy button when we cannot check what the person owns', async () => {
  const tables = { ...signedIn.tables, cv_template_purchases: [{ user_id: signedIn.user.id, template_id: 'it-support' }] };
  const { page } = await open('cv-templates.html', { ...signedIn, tables, offline: true });
  assert.equal(await page.locator('[data-buy]').count(), 0);
  assert.match(await page.locator('#status').textContent(), /check your internet connection/);
  await page.evaluate(() => { window.__FX.offline = false; });
  await page.locator('[data-check]').first().click();
  await page.waitForTimeout(200);
  assert.equal(await page.locator('[data-dl]').count(), 1);
  assert.equal(await page.locator('[data-buy]').count(), 4);
  assert.equal(await page.locator('#status').textContent(), '');
  await page.close();
});

test('search finds words, not letters inside other words', async () => {
  const job = (id, title, job_description) => ({ id, title, company: 'Example', location: 'Leeds', job_description, apply_url: `https://example.com/${id}`, created_at: new Date().toISOString() });
  const jobs = [
    job('a', 'Power BI Developer', 'Reports.'),
    job('b', 'Mobile Engineer', 'Enterprise apps, great ability. A Bachelor&x27;s degree, you&39;re keen.'),
    job('c', 'C# Tester', 'ERP and .NET.'),
  ];
  const { page, errors } = await open('index.html', { ...signedIn, tables: { ...signedIn.tables, jobs } });
  const found = (words) => page.evaluate(async (value) => {
    document.getElementById('searchInput').value = value;
    await fetchJobs();
    return allJobs.map((item) => item.id).sort().join('');
  }, words);
  assert.equal(await found('bi'), 'a');
  assert.equal(await found('erp'), 'c');
  assert.equal(await found('dev'), 'a');
  assert.equal(await found('c#'), 'c');
  assert.equal(await found('.net'), 'c');
  assert.equal(await found('mobile leeds'), 'b');
  for (const words of ['visa', 'skilled worker visa', 'uk jobs', 'jobs in the United Kingdom']) assert.equal(await found(words), 'abc', words);
  assert.equal(await found('developers uk'), await found('developer'));
  assert.notEqual(await found('developer'), '');
  // Everyday words are left out, and a hyphen is read as a space.
  assert.equal(await found('mobile jobs in leeds'), 'b');
  assert.equal(await found('visa sponsorship'), 'abc');
  assert.equal(await found('power-bi'), 'a');
  assert.equal(await found('mobile'), 'b');
  await page.click('[data-job-details]');
  assert.match(await page.innerText('#jobDetailsBody'), /A Bachelor's degree, you're keen/);
  assert.deepEqual(errors, []);
  await page.close();
});

test('Team Portal: two Clean-up checks at once do not mix their lists', async () => {
  const { page } = await open('admin.html', signedIn);
  const got = await page.evaluate(async () => {
    const T = window.__FX.tables;
    T.jobs = [{ id: 'a', title: 'No link', company: 'A', apply_url: '', created_at: new Date().toISOString() },
      { id: 'b', title: 'Old', company: 'B', apply_url: 'https://x.test/b', created_at: '2026-01-01T00:00:00Z' }];
    document.querySelector('[data-page="automation"]').click();
    runCheck('old');
    document.getElementById('checkLinks').click(); // locked while the first check runs
    await new Promise((done) => setTimeout(done, 200));
    return [cleanupRows.map((job) => job.id), cleanupKind, document.getElementById('checkLinks').disabled];
  });
  assert.deepEqual(got, [['b'], 'old', false]);
  await page.close();
});

test('Team Portal: blank news, a blank employer and wrong pay are refused', async () => {
  const { page } = await open('admin.html', signedIn);
  const got = await page.evaluate(async () => {
    const $ = (id) => document.getElementById(id), rows = () => ['posts', 'employers', 'jobs'].map((t) => window.__FX.tables[t].length);
    const before = rows();
    const press = async (form) => { document.querySelector(`#${form} button:not([type="button"])`).click(); await new Promise((done) => setTimeout(done, 50)); };
    openPost(); $('postTitle').value = '  '; $('postContent').value = 'Text'; await press('postForm'); $('postDialog').close();
    $('addEmployer').click(); $('employerName').value = '  '; await press('employerForm'); $('employerDialog').close();
    openJob(); Object.entries({ jobTitle: 'T', jobCompany: 'C', jobUrl: 'https://x.test/n', salaryMin: 60000, salaryMax: 50000 }).forEach(([id, v]) => { $(id).value = v; });
    $('jobSponsorOk').checked = true; await press('jobForm');
    return { same: String(before) === String(rows()), words: [$('postError').textContent, $('employerError').textContent, $('formError').textContent] };
  });
  assert.equal(got.same, true);
  assert.deepEqual(got.words, ['Please write the title.', 'Please write the name.', 'The minimum pay is higher than the maximum pay.']);
  await page.close();
});

test('Team Portal: Analytics shows the range picked last, and no £0.00 when it cannot load', async () => {
  const { page } = await open('admin.html', signedIn);
  const got = await page.evaluate(async () => {
    const $ = (id) => document.getElementById(id), pause = (ms) => new Promise((done) => setTimeout(done, ms));
    page('analytics');
    await pause(100);
    const from = supabaseClient.from.bind(supabaseClient);
    let slow = true; // the first range answers late
    supabaseClient.from = (name) => {
      const table = from(name), then = table.then.bind(table), late = slow;
      table.then = (a, b) => (late ? pause(150).then(() => then(a, b)) : then(a, b));
      return table;
    };
    document.querySelector('[data-range="30"]').click();
    slow = false;
    document.querySelector('[data-range="7"]').click();
    await pause(400);
    const bars = $('chartDaily').querySelectorAll('.group').length;
    window.__FX.offline = true;
    await loadAnalytics();
    return { bars, sales: $('anSales').textContent, words: $('chartDaily').textContent };
  });
  assert.equal(got.bars, 7);
  assert.equal(got.sales, '—');
  assert.match(got.words, /check your internet connection/);
  await page.close();
});

test('Team Portal: Load more shows no job twice when new jobs arrived meanwhile', async () => {
  const { page } = await open('admin.html', signedIn);
  const ids = await page.evaluate(async () => {
    await searchJobs();
    const table = window.__FX.tables.jobs;
    for (let i = 0; i < 5; i++) table.unshift({ ...table[3], id: `new-${i}`, created_at: new Date().toISOString() });
    await searchJobs(true);
    return searchResults.map((job) => job.id);
  });
  assert.ok(ids.length > 50);
  assert.equal(new Set(ids).size, ids.length);
  await page.close();
});

test('Team Portal: a download for Excel cannot run formulas', async () => {
  const { page } = await open('admin.html', signedIn);
  assert.deepEqual(await page.evaluate(() => ['=1+1', '@x', '-5', 'C++ "dev"'].map(csvCell)), ['"\'=1+1"', '"\'@x"', '"\'-5"', '"C++ ""dev"""']);
  await page.close();
});

test('no internet: people who are signed in are not sent to the sign-in page', async () => {
  for (const file of ['index.html', 'ai-cv-studio.html', 'cv-templates.html']) {
    const { page } = await open(file, { ...signedIn, noServer: true });
    assert.match(await page.locator('#connectionBox').textContent(), /You are still signed in/);
    assert.ok(page.url().endsWith(file));
    await page.evaluate(() => { window.__FX.noServer = false; });
    await page.click('#connectionBox button');
    await page.waitForTimeout(200);
    assert.equal(await page.locator('#connectionBox').count(), 0);
    assert.ok(page.url().endsWith(file));
    await page.close();
  }
  const { page } = await open('admin.html', { ...signedIn, noServer: true });
  assert.equal(await page.locator('#deniedTitle').textContent(), 'Could not check your access');
  await page.evaluate(() => { window.__FX.noServer = false; });
  await page.click('#deniedRetry');
  await page.waitForTimeout(200);
  assert.equal(await page.locator('#app').isVisible(), true);
  await page.close();
});

test('jobs page: open boxes close when the person is signed out', async () => {
  const { page } = await open('index.html', signedIn);
  await page.evaluate(() => {
    document.querySelector('[data-job-details]').click();
    window.__listeners.forEach((listener) => listener('SIGNED_OUT', null));
  });
  assert.equal(await page.locator('dialog[open]').count(), 0);
  assert.equal(await page.locator('#loginPage').isVisible(), true);
  await page.close();
});

test('AI CV Studio: a slow old file does not replace a newer one', async () => {
  const { page } = await open('ai-cv-studio.html', signedIn);
  const got = await page.evaluate(async () => {
    window.mammoth = { extractRawText: async ({ arrayBuffer }) => {
      const value = new TextDecoder().decode(arrayBuffer);
      await new Promise((done) => setTimeout(done, value === 'OLD' ? 200 : 10));
      if (value === 'BAD') throw new Error('zip');
      return { value };
    } };
    const box = document.getElementById('cvFile');
    const choose = (text) => {
      const files = new DataTransfer();
      files.items.add(new File([text], `${text}.docx`));
      box.files = files.files;
      box.dispatchEvent(new Event('change'));
    };
    const words = () => [document.getElementById('cvText').value, document.getElementById('fileName').textContent];
    choose('OLD'); choose('NEW');
    await new Promise((done) => setTimeout(done, 350));
    const first = words();
    choose('BAD');
    await new Promise((done) => setTimeout(done, 100));
    return [first, words()];
  });
  assert.deepEqual(got, [['NEW', 'Selected: NEW.docx'], ['NEW', 'No CV selected yet.']]);
  await page.close();
});

test('AI CV Studio: text comes back after being signed out, only for the same person', async () => {
  for (const [who, expected] of [[signedIn.user.id, 'MY CV'], ['someone-else', '']]) {
    const { page } = await open('ai-cv-studio.html', signedIn);
    await page.evaluate((id) => {
      document.getElementById('cvText').value = 'MY CV';
      keepText();
      document.getElementById('cvText').value = '';
      currentUser = { id };
      restoreText();
    }, who);
    assert.equal(await page.locator('#cvText').inputValue(), expected);
    assert.equal(await page.evaluate(() => sessionStorage.getItem('ukit_cv_text')), null);
    await page.close();
  }
});

test('AI CV Studio: the payment window says how the plan renews and how to cancel', async () => {
  const { page } = await open('ai-cv-studio.html', signedIn);
  await page.evaluate(() => document.querySelector('.get-pro-btn').click());
  const words = await page.locator('#proDialog').textContent();
  for (const fact of [/£5\.99 today, then £5\.99 every month until you cancel/, /Manage plan/, /first 14 days/]) assert.match(words, fact);
  await page.close();
});

test('Back from the payment page or Google: the button works again', async () => {
  const back = () => dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
  let { page } = await open('cv-templates.html', signedIn);
  await page.evaluate(() => { sb.functions.invoke = () => new Promise(() => {}); });
  await page.locator('[data-buy]').first().click();
  await page.check('#agreeBox');
  await page.click('#payBtn');
  assert.equal(await page.locator('#payBtn').textContent(), 'Opening secure page...');
  await page.evaluate(back);
  assert.equal(await page.locator('#payBtn').textContent(), 'Pay £4.99');
  assert.equal(await page.locator('#payBtn').isEnabled(), true);
  await page.close();

  ({ page } = await open('index.html', signedOut));
  await page.click('#googleLoginButton');
  assert.equal(await page.locator('#googleLoginButton').isDisabled(), true);
  await page.evaluate(back);
  assert.equal(await page.locator('#googleLoginButton').isEnabled(), true);
  await page.close();
});

test('CV Templates: the preview box keeps the keyboard inside and closes with Esc', async () => {
  const { page } = await open('cv-templates.html', signedIn);
  await page.locator('[data-preview]').nth(1).click();
  for (let i = 0; i < 6; i++) {
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => document.activeElement === document.body || !!document.activeElement.closest('#modal')), true);
  }
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#modal').isVisible(), false);
  await page.close();
});

test('contact form: anyone can read the page, sending asks for sign-in and keeps the message', async () => {
  const send = async (page) => {
    await page.evaluate(() => {
      window.__sent = 0;
      window.fetch = async () => { window.__sent++; return new Response(JSON.stringify({ success: true })); };
    });
    for (const [box, text] of [['name', 'Sam'], ['email', 'sam@example.com'], ['message', 'Hello']]) await page.fill(`#${box}`, text);
    await page.selectOption('#topic', 'Technical issue');
    await page.click('#submitButton');
    await page.waitForTimeout(100);
    return page.evaluate(() => window.__sent);
  };
  const { page: out, errors } = await open('contact.html', signedOut);
  assert.equal(await out.locator('#contactForm').isVisible(), true);
  assert.equal(await out.locator('#signInBox').isVisible(), false);
  assert.equal(await send(out), 0);
  assert.equal(await out.locator('#signInBox').isVisible(), true);
  assert.equal(await out.locator('#submitButton').isEnabled(), true);
  await out.click('#signInGoogle');
  assert.equal(await out.evaluate(() => window.__signIn.options.redirectTo), 'http://site.test/contact.html');
  await out.reload(); // back from Google
  assert.deepEqual(await out.evaluate(() => ['name', 'email', 'topic', 'message'].map((id) => document.getElementById(id).value)),
    ['Sam', 'sam@example.com', 'Technical issue', 'Hello']);
  assert.deepEqual(errors, []);
  await out.close();

  const { page: back } = await open('contact.html#access_token=x', signedIn);
  assert.match(await back.locator('#formStatus').textContent(), /You are signed in/);
  assert.equal(new URL(back.url()).hash, '');
  assert.equal(await send(back), 1);
  assert.match(await back.locator('#formStatus').textContent(), /sent successfully/);
  await back.close();

  // The sign-in cannot be checked: nothing is sent, and the words say why.
  const { page: offline } = await open('contact.html', { ...signedIn, noServer: true });
  assert.equal(await send(offline), 0);
  assert.equal(await offline.locator('#signInBox').isVisible(), false);
  assert.match(await offline.locator('#formStatus').textContent(), /check your internet connection/);
  await offline.close();
});

test('no internet: contact form and template download use plain words', async () => {
  const contact = (await open('contact.html', signedIn)).page;
  await contact.evaluate(() => { window.fetch = async () => { throw new TypeError('Failed to fetch'); }; });
  for (const [box, text] of [['name', 'Sam'], ['email', 'sam@example.com'], ['message', 'Hello']]) await contact.fill(`#${box}`, text);
  await contact.click('#submitButton');
  await contact.waitForTimeout(100);
  assert.match(await contact.locator('#formStatus').textContent(), /check your internet connection/);
  await contact.close();

  const tables = { ...signedIn.tables, cv_template_purchases: [{ user_id: signedIn.user.id, template_id: 'it-support' }] };
  const { page } = await open('cv-templates.html', { ...signedIn, tables });
  await page.evaluate(() => { window.fetch = async () => { throw new TypeError('Failed to fetch'); }; });
  await page.locator('[data-dl]').click();
  await page.waitForTimeout(100);
  assert.match(await page.locator('#status').textContent(), /check your internet connection/);
  await page.close();
});

test('job page: Apply now asks for sign-in first, and comes back to the same job', async () => {
  const applies = (page) => page.evaluate(() => {
    window.__open = false;
    document.addEventListener('click', (e) => { if (e.target.matches('[data-apply]')) { window.__open = !e.defaultPrevented; e.preventDefault(); } });
    document.querySelector('[data-apply]').click();
    return window.__open;
  });
  const { page, errors } = await open('tests/job-page.html', signedOut);
  assert.equal(await applies(page), false);
  assert.equal(await page.locator('.sign-in-box').isVisible(), true);
  await page.route('**/supabase-js**', (route) => route.fulfill({ contentType: 'text/javascript', headers: { 'access-control-allow-origin': '*' }, body: '' }));
  await page.evaluate((code) => { // the pretend Supabase cannot match the real file's fingerprint
    const add = document.head.append.bind(document.head);
    document.head.append = (el) => { if (!el.src) return add(el); (0, eval)(code); el.onload(); };
  }, FAKE_SUPABASE);
  await page.click('.google');
  await page.waitForFunction(() => window.__signIn);
  assert.deepEqual(await page.evaluate(() => window.__signIn), { provider: 'google', options: { redirectTo: 'http://site.test/tests/job-page.html' } });
  await page.click('.sign-in-box .close');
  assert.equal(await page.locator('.sign-in-box').isVisible(), false);

  await page.evaluate(() => localStorage.setItem('sb-mjmbpjulosdywzperdhe-auth-token', '{}'));
  await page.reload();
  assert.equal(await applies(page), true);
  assert.deepEqual(errors, []);
  await page.close();
});

test('job page: a signed-in Apply press is counted once, for the right job', async () => {
  const { page, errors } = await open('tests/job-page.html', signedOut);
  await page.evaluate((code) => {
    localStorage.setItem('sb-mjmbpjulosdywzperdhe-auth-token', '{}');
    window.__calls = [];
    const add = document.head.append.bind(document.head);
    document.head.append = (el) => { // the pretend Supabase cannot match the real file's fingerprint
      if (!el.src) return add(el);
      (0, eval)(code);
      const real = window.supabase.createClient;
      window.supabase.createClient = (...args) => Object.assign(real(...args), { rpc: async (...call) => { window.__calls.push(call); return { error: null }; } });
      el.onload();
    };
    document.addEventListener('click', (e) => { if (e.target.matches('[data-apply]')) e.preventDefault(); });
  }, FAKE_SUPABASE);
  await page.click('[data-apply]');
  await page.click('[data-apply]');
  await page.waitForFunction(() => window.__calls.length);
  await page.waitForTimeout(100);
  assert.deepEqual(await page.evaluate(() => window.__calls), [['count_apply_click', { p_job_id: 'job-page' }]]);
  assert.deepEqual(errors, []);
  await page.close();
});

test('Team Portal: someone who cancelled Pro is not in the monthly income', async () => {
  const [member] = signedIn.sales.subscribers;
  const subscribers = [member, { ...member, cancelling: false }, { ...member, cancelling: true }]; // the first has no "cancelling": the SQL is not run yet
  const { page } = await open('admin.html', { ...signedIn, sales: { ...signedIn.sales, subscribers } });
  await page.evaluate(() => loadSales());
  assert.equal(await page.locator('#salesActive').textContent(), '3');
  assert.equal(await page.locator('#salesMonthly').textContent(), '£11.98 / month');
  assert.equal(await page.locator('#kpiProMonthly').textContent(), '£11.98 / month');
  assert.equal(await page.locator('#subsBody').getByText('Cancelled, still has Pro').count(), 1);
  await page.close();
});

test('Support us: hidden until the link is set, then the box opens the right page', async () => {
  const { page, errors } = await open('index.html', signedIn);
  const link = fs.readFileSync(path.join(ROOT, 'home.js'), 'utf8').match(/const SUPPORT_URL = '([^']*)'/)[1];
  assert.equal(await page.locator('header nav [data-support]').isVisible(), link !== '');
  await page.evaluate(() => { document.querySelectorAll('dialog[open]').forEach((box) => box.close()); openSupport(); });
  assert.equal(await page.locator('#supportDialog').isVisible(), true);
  if (link) assert.equal(await page.locator('#supportLink').getAttribute('href'), link);
  await page.click('#supportDialog [data-news-close]');
  assert.equal(await page.locator('#supportDialog').isVisible(), false);
  assert.deepEqual(errors, []);
  await page.close();
});
