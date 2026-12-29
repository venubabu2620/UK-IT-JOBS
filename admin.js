const SUPABASE_URL = 'https://mjmbpjulosdywzperdhe.supabase.co';
const SUPABASE_KEY = 'sb_publishable_voOWFppdSdr1LJPcelmGSQ_74FqLmKK';
const supabaseClient = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY);
let currentUser = null,
  currentRole = null,
  jobs = [],
  usersPage = 1,
  usersData = [];
const $ = (id) => document.getElementById(id);
const show = (id) => $(id).classList.remove('hidden');
const hide = (id) => $(id).classList.add('hidden');
function escapeHtml(v) {
  return String(v ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
}
// Browsers say "Failed to fetch" (or similar) when there is no internet.
const noInternet = (error) => /fetch|network|load failed/i.test(error.message);
// Plain words when something could not be loaded, or could not be saved or deleted.
function loadProblem(error) {
  return noInternet(error)
    ? 'Could not load this. Please check your internet connection and try again.'
    : 'Could not load this: ' + error.message;
}
function why(error) {
  return noInternet(error) ? 'please check your internet connection and try again.' : error.message;
}
const saveProblem = (error) => 'Could not save: ' + why(error);
function alertBox(msg, error = false) {
  const n = $('notice');
  n.textContent = msg;
  n.className = 'mb-5 rounded-xl p-4 text-sm ' + (error ? 'bg-red-50 text-red-700' : 'bg-emerald-50 text-emerald-800');
}
function setTheme(mode) {
  const dark = mode === 'dark' || (mode === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.classList.toggle('dark', dark);
  localStorage.setItem('ukit_admin_theme', mode);
  $('themeToggle').textContent = dark ? '☀' : '☾';
  document
    .querySelectorAll('.theme-choice')
    .forEach((b) => b.classList.toggle('border-emerald-500', b.dataset.theme === mode));
}
const PERMS = [
  ['jobs', 'Job Management', 'See, add and edit jobs, see reported jobs'],
  ['delete_jobs', 'Delete jobs', 'Delete jobs and block companies'],
  ['employers', 'Employers', 'Add and edit employers'],
  ['posts', 'News & Announcements', 'Write and publish news'],
  ['analytics', 'Analytics & Reports', 'Charts and job export'],
  ['activity', 'Activity Logs', 'See who did what'],
  ['sales', 'Subscriptions & Sales', 'CV Pro and template money'],
  ['automation', 'Clean-up', 'Remove duplicate and old jobs'],
  ['settings', 'Settings', 'Portal settings'],
];
const ALL_PERMS = PERMS.map((p) => p[0]);
const ROLE_DEFAULTS = {
  super_admin: ALL_PERMS,
  admin: ALL_PERMS,
  editor: ['jobs', 'employers', 'posts', 'analytics', 'activity'],
};
let currentPerms = [];
function effectivePerms(a) {
  if (a.role === 'super_admin') return ALL_PERMS.slice();
  return Array.isArray(a.permissions)
    ? a.permissions.filter((p) => ALL_PERMS.includes(p))
    : (ROLE_DEFAULTS[a.role] || []).slice();
}
function can(p) {
  return currentRole === 'super_admin' || currentPerms.includes(p);
}
function canPage(name) {
  if (name === 'dashboard') return true;
  if (name === 'reports') return can('jobs');
  if (name === 'admins' || name === 'users') return currentRole === 'super_admin';
  return can(name);
}
function applyPerms() {
  document.querySelectorAll('[data-page]').forEach((b) => b.classList.toggle('no-perm', !canPage(b.dataset.page)));
  document.querySelectorAll('[data-perm]').forEach((el) => el.classList.toggle('no-perm', !can(el.dataset.perm)));
  const kg = $('kpiRole').closest('.grid');
  if (kg) {
    const n = [...kg.children].filter((x) => !x.classList.contains('no-perm')).length;
    kg.classList.toggle('lg:grid-cols-4', n === 4);
    kg.classList.toggle('lg:grid-cols-3', n !== 4);
  }
}
let shownFor = null;
function page(name) {
  if (!canPage(name)) name = 'dashboard';
  sessionStorage.setItem('ukit_admin_page', name);
  document.querySelectorAll('.page').forEach((p) => p.classList.add('hidden'));
  const target = $('page-' + name);
  if (target) target.classList.remove('hidden');
  $('pageTitle').textContent =
    {
      dashboard: 'Dashboard',
      jobs: 'Job Management',
      reports: 'Reported jobs',
      posts: 'News & Announcements',
      admins: 'Team Management',
      employers: 'Employers',
      users: 'Users',
      analytics: 'Analytics & Reports',
      automation: 'Automation',
      activity: 'Activity Logs',
      settings: 'Settings',
      sales: 'Subscriptions & Sales',
    }[name] || 'Dashboard';
  document.querySelectorAll('.nav-btn').forEach((b) => {
    b.classList.toggle('nav-active', b.dataset.page === name);
  });
  if (name === 'users') loadUsers();
  if (name === 'jobs') {
    if (!jobsListLoaded) searchJobs();
    loadLocationOptions();
  }
  if (name === 'dashboard') loadLastUpdate();
  if (name === 'dashboard' || name === 'analytics') {
    /* one box, shown on both pages */ $(name + 'Clicks').append($('applyClicks'));
    loadApplyClicks();
  }
  if (name === 'reports') loadReports();
  if (name === 'sales') loadSales();
  if (name === 'analytics' && !analyticsLoaded) loadAnalytics();
}
async function logout() {
  sessionStorage.removeItem('ukit_admin_page');
  try {
    await supabaseClient.auth.signOut({ scope: 'local' });
  } catch (e) {
    console.warn('Sign out', e);
  }
  Object.keys(localStorage)
    .filter((k) => k.startsWith('sb-'))
    .forEach((k) => localStorage.removeItem(k));
  location.replace(location.href.split('#')[0].split('?')[0]);
}
// The full-page message instead of the portal: not on the team, or we could not check.
function showDenied(notOnTeam) {
  $('deniedIcon').textContent = notOnTeam ? '🔒' : '📶';
  $('deniedTitle').textContent = notOnTeam ? 'Not on the team yet' : 'Could not check your access';
  $('deniedText').textContent = notOnTeam
    ? 'This Google account has no Super Admin, Admin or Editor role. Ask a Super Admin to add you in Team Management.'
    : 'Please check your internet connection, then try again.';
  $('deniedRetry').classList.toggle('hidden', notOnTeam);
  hide('loading');
  hide('app');
  hide('login');
  $('login').classList.remove('grid');
  show('denied');
  $('denied').classList.add('grid');
}
async function checkAccess() {
  const { data, error } = await supabaseClient.auth.getSession();
  // The person is signed in, but we could not reach the server to renew it.
  if (!data.session && error?.name === 'AuthRetryableFetchError') showDenied(false);
  else await authorise(data.session);
}
// A slow connection: say so instead of only "Checking your admin access…".
setTimeout(() => {
  $('loading').textContent = 'This is taking longer than usual. Please check your internet connection.';
}, 5000);
async function authorise(session) {
  if (!session) {
    shownFor = null;
    hide('loading');
    hide('app');
    hide('denied');
    document.querySelectorAll('dialog[open]').forEach((box) => box.close());
    show('login');
    $('login').classList.add('grid');
    return;
  }
  currentUser = session.user;
  const { data, error } = await supabaseClient
    .from('admin_users')
    .select('*')
    .eq('user_id', currentUser.id)
    .maybeSingle();
  if (error) {
    // The check itself failed (such as no internet), so this says nothing about the person.
    // Someone already in the portal stays there; the database still checks every step.
    console.error('Admin check:', error);
    if (!shownFor?.startsWith(currentUser.id)) showDenied(false);
    return;
  }
  if (!data || !['admin', 'super_admin', 'editor'].includes(data.role)) {
    shownFor = null;
    showDenied(true);
    return;
  }
  currentRole = data.role;
  currentPerms = effectivePerms(data);
  applyPerms();
  hide('loading');
  hide('denied');
  hide('login');
  $('login').classList.remove('grid');
  show('app');
  $('sidebarEmail').textContent = currentUser.email || '';
  $('headerEmail').textContent = currentUser.email || '';
  $('sidebarRole').textContent = currentRole.replace('_', ' ').toUpperCase();
  $('kpiRole').textContent = { super_admin: 'Super Admin', admin: 'Admin', editor: 'Editor' }[currentRole];
  $('today').textContent = new Date().toLocaleDateString('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
  setTheme(localStorage.getItem('ukit_admin_theme') || 'light');
  /* Supabase repeats its sign-in event each time the tab is shown again: stay put unless the person or their access changed. */ const access =
    [currentUser.id, currentRole, ...currentPerms].join('|');
  if (access === shownFor) return;
  shownFor = access;
  page(sessionStorage.getItem('ukit_admin_page') || 'dashboard');
  if (can('jobs')) loadReports();
  await loadJobs();
  await loadPosts();
  if (currentRole === 'super_admin') await loadAdmins();
  await loadEmployers();
  await loadActivity();
  if (can('sales')) loadSales();
}
// "Jobs updated 12 minutes ago": read from the public list of update runs on GitHub.
const UPDATE_RUNS = 'venubabu2620/UK-IT-JOBS/actions/workflows/daily.yml';
let lastUpdateAt = 0;
function timeAgo(d) {
  const m = Math.max(0, Math.round((Date.now() - new Date(d)) / 60000)),
    say = (n, w) => `${n} ${w}${n === 1 ? '' : 's'} ago`;
  return m < 1
    ? 'just now'
    : m < 60
      ? say(m, 'minute')
      : m < 2880
        ? say(Math.floor(m / 60), 'hour')
        : say(Math.floor(m / 1440), 'day');
}
async function loadLastUpdate() {
  if (Date.now() - lastUpdateAt < 120000) return;
  lastUpdateAt = Date.now();
  let look = 'bg-slate-100 border-slate-200 text-slate-700',
    dot = 'bg-slate-400',
    bold = 'Could not check the last job update.',
    rest = '';
  try {
    const res = await fetch(`https://api.github.com/repos/${UPDATE_RUNS}/runs?per_page=20`, {
      headers: { Accept: 'application/vnd.github+json' },
    });
    if (!res.ok) throw new Error('GitHub answered ' + res.status);
    const runs = (await res.json()).workflow_runs || [];
    const last = runs.find((r) => r.status === 'completed' && !['cancelled', 'skipped'].includes(r.conclusion)),
      good = runs.find((r) => r.conclusion === 'success');
    if (!last) throw new Error('No finished updates');
    const running = runs[0].status !== 'completed' ? ' Updating again now.' : '';
    if (last.conclusion !== 'success') {
      look = 'bg-red-50 border-red-200 text-red-800';
      dot = 'bg-red-600';
      bold = 'The last job update failed';
      rest = `(${ukDateTime(last.updated_at)}). Last good one: ${good ? timeAgo(good.updated_at) : 'none of the last ' + runs.length}.`;
    } else if (Date.now() - new Date(good.updated_at) > 2 * 3600000) {
      look = 'bg-amber-50 border-amber-200 text-amber-900';
      dot = 'bg-amber-500';
      bold = 'No job update for more than 2 hours.';
      rest = `Last one: ${timeAgo(good.updated_at)} (${ukDateTime(good.updated_at)}).`;
    } else {
      look = 'bg-emerald-50 border-emerald-200 text-emerald-800';
      dot = 'bg-emerald-600';
      bold = 'Jobs updated ' + timeAgo(good.updated_at);
      rest = `(${ukDateTime(good.updated_at)})`;
    }
    rest += running;
  } catch (e) {
    lastUpdateAt = 0;
    console.warn('Last job update:', e);
  }
  const box = $('lastUpdate');
  box.className =
    'update-bar mb-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded-2xl border px-4 py-3 text-sm ' +
    look;
  box.innerHTML = `<span><i class="mr-2 inline-block h-2.5 w-2.5 rounded-full ${dot}" aria-hidden="true"></i><b>${escapeHtml(bold)}</b> ${escapeHtml(rest)}</span><a href="https://github.com/${UPDATE_RUNS}" target="_blank" rel="noopener noreferrer" class="font-semibold underline">See all updates</a>`;
}
const APPLY_PERIODS = [
  ['today', 'Today', 'today'],
  ['week', '7 days', 'in the last 7 days'],
  ['month', '30 days', 'in the last 30 days'],
];
let applyData = null,
  applyPeriod = 'week';
async function loadApplyClicks() {
  $('applyClicks').classList.toggle('hidden', !can('jobs'));
  if (!can('jobs')) return;
  const { data, error } = await supabaseClient.rpc('apply_click_summary');
  if (error) {
    console.error('Apply Now clicks:', error);
    applyData = null;
    $('applyFilter').innerHTML = '';
    $('applyBody').innerHTML =
      `<tr><td colspan="4" class="p-6 text-center text-slate-500">${/schema cache|function/i.test(error.message) ? 'Run the Apply Now clicks SQL in Supabase first (see the pull request).' : 'Could not load the clicks. Please try again.'}</td></tr>`;
    return;
  }
  applyData = data;
  renderApplyClicks();
}
function renderApplyClicks() {
  if (!applyData) return;
  const [, , when] = APPLY_PERIODS.find((p) => p[0] === applyPeriod),
    { total, top } = applyData[applyPeriod];
  $('applyInfo').textContent = `Top 10 jobs ${when}`;
  $('applyFilter').innerHTML = APPLY_PERIODS.map(
    ([key, label]) =>
      `<button data-apply-period="${key}" aria-pressed="${key === applyPeriod}" class="whitespace-nowrap rounded-full border px-3 py-1.5 text-sm font-semibold ${key === applyPeriod ? 'border-emerald-700 bg-emerald-700 text-white' : 'border-slate-200'}">${label} (${Number(applyData[key].total).toLocaleString()})</button>`,
  ).join('');
  $('applyBody').innerHTML =
    top
      .map(
        (j, i) =>
          `<tr class="row-border border-t"><td class="px-5 py-3 font-semibold">${i + 1}. ${escapeHtml(j.title || 'Untitled role')}</td><td class="px-5 py-3">${escapeHtml(j.company || '')}</td><td class="px-5 py-3">${escapeHtml(j.location || 'UK')}</td><td class="px-5 py-3 text-right font-bold text-emerald-700">${Number(j.clicks).toLocaleString()}<span class="md:hidden">${Number(j.clicks) === 1 ? 'click' : 'clicks'}</span></td></tr>`,
      )
      .join('') || `<tr><td colspan="4" class="p-6 text-center text-slate-500">No clicks ${when} yet.</td></tr>`;
}
$('applyFilter').addEventListener('click', (e) => {
  const b = e.target.closest('[data-apply-period]');
  if (!b) return;
  applyPeriod = b.dataset.applyPeriod;
  renderApplyClicks();
  $('applyFilter').querySelector('[aria-pressed="true"]').focus();
});
async function loadJobs() {
  $('kpiStatus').textContent = 'Checking';
  const { data, error } = await supabaseClient
    .from('jobs')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(1000);
  if (error) {
    $('kpiStatus').textContent = 'Issue';
    $('kpiJobs').textContent = '—';
    $('jobsBody').innerHTML =
      `<tr><td colspan="5" class="px-5 py-7 text-center text-red-600">${escapeHtml(loadProblem(error))}</td></tr>`;
    return false;
  }
  jobs = data || [];
  $('kpiStatus').textContent = 'Connected';
  renderJobs();
  loadJobCounts();
  if (jobsListLoaded) searchJobs();
}
async function loadJobCounts() {
  const midnight = new Date();
  midnight.setHours(0, 0, 0, 0);
  const [all, today] = await Promise.all([
    supabaseClient.from('jobs').select('*', { count: 'exact', head: true }),
    supabaseClient.from('jobs').select('*', { count: 'exact', head: true }).gte('created_at', midnight.toISOString()),
  ]);
  const total = all.error ? jobs.length : (all.count ?? jobs.length);
  totalJobsCount = total;
  $('exportJobs').textContent = `Download all ${total.toLocaleString()} jobs`;
  $('kpiJobs').textContent = total.toLocaleString();
  $('analyticsJobs').textContent = total.toLocaleString();
  $('kpiToday').textContent = today.error ? '—' : (today.count ?? 0).toLocaleString();
}
let searchResults = [],
  searchRead = 0, // how many rows were read, so Load more knows where to go on
  searchTotal = 0,
  searchTimer = null,
  searchSeq = 0,
  totalJobsCount = null,
  jobHours = 0,
  jobsListLoaded = false,
  locOptionsLoaded = false;
const SEARCH_PAGE = 50;
function jobQuery() {
  return ($('jobSearch').value || '').trim();
}
function findJob(id) {
  return [...searchResults, ...jobs].find((j) => String(j.id) === String(id));
}
function hasJobFilters() {
  return !!(jobQuery() || $('jobLoc').value || jobHours);
}
function setPostedButtons() {
  document.querySelectorAll('.posted-btn').forEach((b) => {
    const on = Number(b.dataset.hours) === jobHours;
    b.classList.toggle('bg-emerald-600', on);
    b.classList.toggle('text-white', on);
    b.classList.toggle('border-emerald-600', on);
  });
}
async function loadLocationOptions() {
  if (locOptionsLoaded) return;
  locOptionsLoaded = true;
  try {
    const all = await fetchAllJobs((q) => q, 'id,location');
    const m = new Map();
    all.forEach((r) => {
      const c = String(r.location || '')
        .split(',')[0]
        .trim();
      if (c) m.set(c, (m.get(c) || 0) + 1);
    });
    const top = [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 40);
    const sel = $('jobLoc');
    const cur = sel.value;
    sel.innerHTML =
      '<option value="">📍 All locations</option>' +
      top
        .map(([c, n]) => `<option value="${escapeHtml(c)}">${escapeHtml(c)} (${n.toLocaleString()})</option>`)
        .join('');
    sel.value = cur;
  } catch (e) {
    locOptionsLoaded = false;
    console.warn('Locations', e);
  }
}
// Rows move down when new ones arrive, so the next page can start with some we already have.
function addNew(list, rows) {
  const have = new Set(list.map((x) => x.id));
  return list.concat(rows.filter((x) => !have.has(x.id)));
}
async function searchJobs(append = false) {
  clearTimeout(searchTimer);
  setPostedButtons();
  const q = jobQuery()
    .replace(/[,()%*\\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const loc = $('jobLoc')
    .value.replace(/[,()%*\\]/g, ' ')
    .trim();
  const seq = ++searchSeq;
  const info = $('jobSearchInfo');
  info.className = 'px-5 py-3 text-sm bg-slate-50 text-slate-600';
  info.textContent = 'Loading jobs…';
  const from = append ? searchRead : 0;
  let req = supabaseClient.from('jobs').select('*', { count: 'exact' });
  if (q) req = req.or(`title.ilike.%${q}%,company.ilike.%${q}%`);
  if (loc) req = req.ilike('location', `%${loc}%`);
  if (jobHours) req = req.gte('created_at', new Date(Date.now() - jobHours * 3600000).toISOString());
  const { data, count, error } = await req
    .order('created_at', { ascending: false })
    .order('id')
    .range(from, from + SEARCH_PAGE - 1);
  if (seq !== searchSeq) return false;
  if (error) {
    info.className = 'px-5 py-3 text-sm bg-red-50 text-red-700';
    info.textContent = loadProblem(error);
    return false;
  }
  searchResults = append ? addNew(searchResults, data || []) : data || [];
  searchRead = from + (data || []).length;
  searchTotal = count ?? searchResults.length;
  jobsListLoaded = true;
  renderJobs();
}
function clearJobFilters() {
  $('jobSearch').value = '';
  $('globalSearch').value = '';
  $('jobLoc').value = '';
  jobHours = 0;
  searchJobs();
}
function renderJobs() {
  const filtered = hasJobFilters();
  const row = (j) =>
    `<tr class="row-border border-t border-slate-100"><td class="px-5 py-4 font-semibold">${escapeHtml(j.title || 'Untitled')}${j.added_by_team ? ' <span class="ml-1 whitespace-nowrap rounded-full bg-sky-100 px-2 py-0.5 text-[11px] font-bold text-sky-800">Added by team</span>' : ''}</td><td class="px-5 py-4">${escapeHtml(j.company || '—')}</td><td class="px-5 py-4">${escapeHtml(j.location || '—')}</td><td class="px-5 py-4 text-slate-500">${ukDate(j.created_at)}</td><td class="px-5 py-4 whitespace-nowrap"><button data-edit="${escapeHtml(j.id)}" class="mr-3 font-semibold text-emerald-600">Edit</button>${!can('delete_jobs') ? '' : `<button data-delete="${escapeHtml(j.id)}" class="font-semibold text-red-600">Delete</button>`}</td></tr>`;
  const list = jobsListLoaded ? searchResults : jobs.slice(0, SEARCH_PAGE);
  $('jobsBody').innerHTML = list.length
    ? list.map(row).join('')
    : `<tr><td colspan="5" class="px-5 py-8 text-center text-slate-400">${filtered ? 'No matching jobs.' : 'No jobs found.'}</td></tr>`;
  const info = $('jobSearchInfo');
  if (jobsListLoaded) {
    const parts = [];
    if (jobQuery()) parts.push(`"${escapeHtml(jobQuery())}"`);
    if ($('jobLoc').value) parts.push(escapeHtml($('jobLoc').value));
    if (jobHours) parts.push('last ' + document.querySelector(`.posted-btn[data-hours="${jobHours}"]`).textContent);
    info.className =
      'px-5 py-3 text-sm ' + (filtered ? 'bg-emerald-50 text-emerald-800' : 'bg-slate-50 text-slate-600');
    info.innerHTML = filtered
      ? `${parts.join(' · ')}: <b>${searchTotal.toLocaleString()} job${searchTotal === 1 ? '' : 's'}</b> <button id="clearJobFilters" class="ml-2 underline">Clear filters</button>`
      : `All jobs: <b>${searchTotal.toLocaleString()}</b>, newest first`;
  } else {
    info.className = 'hidden';
  }
  const more = jobsListLoaded && searchRead < searchTotal;
  $('jobsMoreWrap').classList.toggle('hidden', !more);
  if (more)
    $('jobsMore').textContent =
      `Load more (${searchResults.length.toLocaleString()} of ${searchTotal.toLocaleString()} shown)`;
  $('recentJobs').innerHTML = jobs.slice(0, 5).length
    ? jobs
        .slice(0, 5)
        .map(
          (j) =>
            `<tr class="row-border border-t border-slate-100"><td class="px-3 py-3 font-semibold">${escapeHtml(j.title || 'Untitled')}</td><td class="px-3 py-3">${escapeHtml(j.company || '—')}</td><td class="px-3 py-3">${escapeHtml(j.location || '—')}</td><td class="px-3 py-3 text-slate-500">${ukDate(j.created_at)}</td></tr>`,
        )
        .join('')
    : '<tr><td colspan="4" class="px-3 py-6 text-center text-slate-400">No jobs found.</td></tr>';
}
function openJob(j = null) {
  $('jobForm').reset();
  $('formError').textContent = '';
  $('dialogTitle').textContent = j ? 'Edit job' : 'Add job';
  $('jobId').value = j?.id || '';
  $('jobTitle').value = j?.title || '';
  $('jobCompany').value = j?.company || '';
  $('jobLocation').value = j?.location || '';
  $('jobUrl').value = j?.apply_url || '';
  $('salaryMin').value = j?.salary_min ?? '';
  $('salaryMax').value = j?.salary_max ?? '';
  $('jobDescription').value = j?.job_description || '';
  /* Jobs the job update found itself are checked every time, so no tick is needed to edit them. */ const teamJob =
    !j || !!j.added_by_team;
  $('sponsorBox').classList.toggle('hidden', !teamJob);
  $('sponsorBox').classList.toggle('flex', teamJob);
  $('jobSponsorOk').required = teamJob;
  $('jobSponsorOk').checked = !!j?.added_by_team;
  $('jobDialog').showModal();
}
const payWrongWay = (min, max) => min !== '' && max !== '' && min != null && max != null && Number(min) > Number(max);
// The website needs a real web address for the Apply button.
const isWebLink = (value) => /^https?:\/\/\S+$/i.test(value);
async function saveJob(e) {
  e.preventDefault();
  const id = $('jobId').value;
  // "required" lets spaces through, so check for real words here.
  const missing = !$('jobTitle').value.trim()
    ? ['jobTitle', 'Please add the job title.']
    : !$('jobCompany').value.trim()
      ? ['jobCompany', 'Please add the company.']
      : !isWebLink($('jobUrl').value.trim())
        ? ['jobUrl', 'Please add the Apply link. It starts with https://']
        : payWrongWay($('salaryMin').value, $('salaryMax').value)
          ? ['salaryMin', 'The minimum pay is higher than the maximum pay.']
          : null;
  $('formError').textContent = missing ? missing[1] : '';
  if (missing) return $(missing[0]).focus();
  const payload = {
    title: $('jobTitle').value.trim(),
    company: $('jobCompany').value.trim(),
    location: $('jobLocation').value.trim() || null,
    apply_url: $('jobUrl').value.trim(),
    salary_min: $('salaryMin').value === '' ? null : Number($('salaryMin').value),
    salary_max: $('salaryMax').value === '' ? null : Number($('salaryMax').value),
    job_description: $('jobDescription').value.trim(),
  };
  if ($('jobSponsorOk').checked) payload.added_by_team = true;
  $('saveJob').disabled = true;
  $('saveJob').textContent = 'Saving…';
  const result = id
    ? await supabaseClient.from('jobs').update(payload).eq('id', id)
    : await supabaseClient.from('jobs').insert(payload);
  $('saveJob').disabled = false;
  $('saveJob').textContent = 'Save job';
  if (result.error) {
    $('formError').textContent =
      result.error.code === '23505' ? 'Another job already has this Apply link.' : saveProblem(result.error);
    return;
  }
  $('jobDialog').close();
  alertBox(id ? 'Job updated successfully.' : 'Job added successfully.');
  await logAction(id ? 'job_updated' : 'job_created', payload.title + ' — ' + payload.company);
  await loadJobs();
  await loadActivity();
}
// Reported jobs: sent from "Report this job" on the website.
const REPORTS_MAX = 200;
let reports = [],
  reportsTab = 'open',
  reportsSeq = 0;
async function loadReports() {
  const seq = ++reportsSeq,
    tab = reportsTab;
  if (!reports.length) $('reportsList').innerHTML = '<p class="p-6 text-center text-slate-500">Loading…</p>';
  const list = supabaseClient.from('job_reports').select('*');
  const [rows, open] = await Promise.all([
    (tab === 'done' ? list.not('done_at', 'is', null) : list.is('done_at', null))
      .order('created_at', { ascending: false })
      .limit(REPORTS_MAX),
    supabaseClient.from('job_reports').select('*', { count: 'exact', head: true }).is('done_at', null),
  ]);
  if (seq !== reportsSeq) return;
  if (rows.error) {
    reports = [];
    $('reportsList').innerHTML =
      `<p class="p-6 text-center text-red-600">${/job_reports/.test(rows.error.message) && !/permission/i.test(rows.error.message) ? 'Run the reported jobs SQL in Supabase first.' : escapeHtml(loadProblem(rows.error))}</p>`;
    return;
  }
  // Which of these jobs are still on the website?
  const ids = [...new Set(rows.data.map((r) => r.job_id))],
    live = new Set();
  let known = true;
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error } = await supabaseClient
      .from('jobs')
      .select('id')
      .in('id', ids.slice(i, i + 100));
    if (error) {
      known = false;
      break;
    }
    (data || []).forEach((j) => live.add(String(j.id)));
  }
  if (seq !== reportsSeq) return;
  reports = rows.data.map((r) => ({ ...r, gone: known && !live.has(r.job_id) }));
  renderReports(open.error ? null : open.count);
}
function renderReports(openCount) {
  const badge = $('reportsBadge');
  badge.textContent = openCount > 99 ? '99+' : openCount || '';
  badge.classList.toggle('hidden', !openCount);
  document.querySelectorAll('.reports-tab').forEach((b) => {
    const on = b.dataset.reports === reportsTab;
    b.classList.toggle('bg-emerald-600', on);
    b.classList.toggle('text-white', on);
    b.classList.toggle('border-emerald-600', on);
    b.setAttribute('aria-pressed', on);
    if (b.dataset.reports === 'open')
      b.textContent = 'To check' + (openCount ? ` (${openCount.toLocaleString()})` : '');
  });
  const btn = 'rounded-xl border px-3 py-2 font-semibold ';
  $('reportsList').innerHTML =
    reports
      .map(
        (r) =>
          `<div class="row-border flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 p-4 first:border-t-0"><div class="min-w-0 flex-1 basis-64"><span class="inline-block rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-bold text-amber-800">${escapeHtml(r.reason)}</span>${r.gone ? ' <span class="inline-block rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-semibold text-slate-700">No longer on the site</span>' : ''}<p class="mt-2 break-words font-bold">${escapeHtml(r.job_title || 'Untitled')}</p><p class="muted text-slate-500">${escapeHtml(r.company || '—')}, ${ukDateTime(r.created_at)}</p>${r.note ? `<p class="mt-1 whitespace-pre-line break-words">“${escapeHtml(r.note)}”</p>` : ''}</div><div class="flex flex-wrap gap-2">${/^https?:\/\//i.test(r.apply_url || '') ? `<a href="${escapeHtml(r.apply_url)}" target="_blank" rel="noopener noreferrer" class="${btn}border-slate-200">Open advert</a>` : ''}${!r.gone && can('delete_jobs') ? `<button type="button" data-report-delete="${r.id}" class="${btn}border-red-200 text-red-600">Delete job</button>` : ''}${r.done_at ? `<button type="button" data-report-reopen="${r.id}" class="${btn}border-slate-200">Check again</button>` : `<button type="button" data-report-done="${r.id}" class="${btn}border-emerald-600 bg-emerald-600 text-white">Done</button>`}</div></div>`,
      )
      .join('') ||
    `<p class="p-8 text-center text-slate-500">${reportsTab === 'done' ? 'Nothing here yet.' : 'No reports to check.'}</p>`;
  if (reports.length === REPORTS_MAX)
    $('reportsList').insertAdjacentHTML(
      'beforeend',
      `<p class="muted border-t border-slate-100 p-3 text-center text-xs text-slate-500">Showing the newest ${REPORTS_MAX}.</p>`,
    );
}
function reportLabel(r) {
  return [r.reason, r.job_title, r.company].filter(Boolean).join(' — ');
}
async function setReportDone(id, done) {
  const r = reports.find((x) => String(x.id) === id);
  if (!r) return;
  const { error } = await supabaseClient
    .from('job_reports')
    .update({ done_at: done ? new Date().toISOString() : null })
    .eq('id', r.id);
  if (error) {
    alertBox('Could not update the report: ' + why(error), true);
    return;
  }
  await logAction(done ? 'report_done' : 'report_reopened', reportLabel(r));
  await loadReports();
  await loadActivity();
}
async function deleteReportedJob(id) {
  const r = reports.find((x) => String(x.id) === id);
  if (r) await deleteJobs(r.job_id, r.job_title, r.company);
}
async function removeJob(id) {
  const j = findJob(id);
  if (j) await deleteJobs(j.id, j.title, j.company);
}
// Asks what to delete, then deletes and blocks it in one step so the hourly update leaves it out.
function askDelete(title, company) {
  const d = $('deleteDialog');
  $('deleteWhat').textContent = [title || 'Untitled', company].filter(Boolean).join(', ');
  $('deleteCompany').textContent = company || '';
  const scopes = d.querySelectorAll('[name=deleteScope]');
  scopes[0].checked = true;
  scopes[1].closest('label').classList.toggle('hidden', !String(company || '').trim());
  d.returnValue = '';
  d.showModal();
  return new Promise((done) =>
    d.addEventListener(
      'close',
      () => done(d.returnValue === 'delete' ? d.querySelector('[name=deleteScope]:checked').value : null),
      { once: true },
    ),
  );
}
async function deleteJobs(id, title, company) {
  if (!can('delete_jobs')) return;
  const scope = await askDelete(title, company);
  if (!scope) return;
  const { data, error } = await supabaseClient.rpc('delete_and_block_job', {
    p_job_id: String(id),
    p_whole_company: scope === 'company',
  });
  if (error) {
    alertBox(
      /schema cache/i.test(error.message)
        ? 'Not deleted. Run the blocked jobs SQL in Supabase first.'
        : 'Delete failed: ' + why(error),
      true,
    );
    return;
  }
  const n = Number(data) || 1;
  alertBox(
    scope === 'company'
      ? `${company} is blocked. ${n.toLocaleString()} job${n === 1 ? '' : 's'} deleted.`
      : 'Job deleted. It will not come back.',
  );
  await logAction(
    scope === 'company' ? 'company_blocked' : 'job_deleted',
    scope === 'company'
      ? `${company}: ${n} job${n === 1 ? '' : 's'} deleted`
      : [title, company].filter(Boolean).join(' — ') || String(id),
  );
  if (can('jobs')) await loadReports();
  await loadJobs();
  await loadActivity();
}
const BLOCKED_MAX = 500;
let blockedRows = [];
async function loadBlocked() {
  const box = $('blockedList');
  const { data, error } = await supabaseClient
    .from('blocked_jobs')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(BLOCKED_MAX);
  if (error) {
    box.innerHTML = `<p class="py-4 text-red-600">${/schema cache/i.test(error.message) ? 'Run the blocked jobs SQL in Supabase first.' : escapeHtml(loadProblem(error))}</p>`;
    return;
  }
  blockedRows = data || [];
  box.innerHTML =
    blockedRows
      .map(
        (b) =>
          `<div class="flex items-center justify-between gap-3 border-t border-slate-200 py-3 dark:border-slate-700"><div class="min-w-0"><p class="break-words font-bold">${escapeHtml(b.title ?? b.company)}</p><p class="text-slate-600 dark:text-slate-300">${b.title === null ? 'Whole company. Blocked' : escapeHtml(b.company || 'No company') + '. Deleted'} ${ukDate(b.created_at)}</p></div><button type="button" data-unblock="${b.id}" class="shrink-0 rounded-xl border border-slate-200 px-3 py-2 font-semibold dark:border-slate-700">Undo</button></div>`,
      )
      .join('') ||
    '<p class="border-t border-slate-200 py-6 text-center text-slate-600 dark:border-slate-700 dark:text-slate-300">Nothing is blocked.</p>';
  if (blockedRows.length === BLOCKED_MAX)
    box.insertAdjacentHTML(
      'beforeend',
      `<p class="py-2 text-center text-xs text-slate-600 dark:text-slate-300">Showing the newest ${BLOCKED_MAX}.</p>`,
    );
}
async function unblock(id, button) {
  const b = blockedRows.find((x) => String(x.id) === id);
  if (!b) return;
  button.disabled = true;
  const { error } = await supabaseClient.from('blocked_jobs').delete().eq('id', b.id);
  if (error) {
    button.disabled = false;
    button.textContent = 'Try again';
    console.error('Undo failed:', error);
    return;
  }
  await logAction('block_undone', [b.title, b.company].filter(Boolean).join(' — '));
  await loadBlocked();
  await loadActivity();
}
document.querySelectorAll('.nav-btn').forEach((b) => b.addEventListener('click', () => page(b.dataset.page)));
$('googleLogin').addEventListener('click', async () => {
  $('googleLogin').disabled = true;
  $('loginError').className = 'mt-3 text-sm text-slate-500';
  $('loginError').textContent = 'Redirecting to Google…';
  const { error } = await supabaseClient.auth.signInWithOAuth({
    provider: 'google',
    options: { redirectTo: location.href.split('#')[0].split('?')[0] },
  });
  if (error) {
    $('loginError').className = 'mt-3 text-sm text-red-600';
    $('loginError').textContent = error.message;
    $('googleLogin').disabled = false;
  }
});
['signOut', 'mobileOut', 'deniedOut'].forEach((id) => $(id).addEventListener('click', logout));
$('addJob').addEventListener('click', () => openJob());
$('quickAdd').addEventListener('click', () => {
  page('jobs');
  openJob();
});
$('jobForm').addEventListener('submit', saveJob);
$('closeDialog').addEventListener('click', () => $('jobDialog').close());
$('cancelDialog').addEventListener('click', () => $('jobDialog').close());
$('refreshJobs').addEventListener('click', (e) => withRefresh(e.currentTarget, loadJobs));
$('jobSearch').addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => searchJobs(), 400);
});
$('jobSearch').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') searchJobs();
});
$('searchJobsBtn').addEventListener('click', () => searchJobs());
$('jobLoc').addEventListener('change', () => searchJobs());
document.querySelectorAll('.posted-btn').forEach((b) =>
  b.addEventListener('click', () => {
    jobHours = Number(b.dataset.hours);
    searchJobs();
  }),
);
$('jobSearchInfo').addEventListener('click', (e) => {
  if (e.target.closest('#clearJobFilters')) clearJobFilters();
});
$('jobsMore').addEventListener('click', () => searchJobs(true));
$('globalSearch').addEventListener('input', () => {
  page('jobs');
  $('jobSearch').value = $('globalSearch').value;
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => searchJobs(), 400);
});
$('jobsBody').addEventListener('click', (e) => {
  const edit = e.target.closest('[data-edit]'),
    del = e.target.closest('[data-delete]');
  if (edit) openJob(findJob(edit.dataset.edit));
  if (del) removeJob(del.dataset.delete);
});
$('openBlocked').addEventListener('click', () => {
  $('blockedList').innerHTML = '<p class="py-4">Loading…</p>';
  $('blockedDialog').showModal();
  loadBlocked();
});
$('blockedList').addEventListener('click', (e) => {
  const b = e.target.closest('[data-unblock]');
  if (b) unblock(b.dataset.unblock, b);
});
$('postStatus').addEventListener('change', togglePostAgain);
$('reportsList').addEventListener('click', async (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  b.disabled = true;
  const d = b.dataset;
  if (d.reportDone) await setReportDone(d.reportDone, true);
  else if (d.reportReopen) await setReportDone(d.reportReopen, false);
  else if (d.reportDelete) await deleteReportedJob(d.reportDelete);
  b.disabled = false;
});
document.querySelectorAll('.reports-tab').forEach((b) =>
  b.addEventListener('click', () => {
    reportsTab = b.dataset.reports;
    reports = [];
    loadReports();
  }),
);
$('themeToggle').addEventListener('click', () =>
  setTheme(document.documentElement.classList.contains('dark') ? 'light' : 'dark'),
);
document.querySelectorAll('.theme-choice').forEach((b) => b.addEventListener('click', () => setTheme(b.dataset.theme)));

let posts = [],
  employers = [],
  adminsList = [];
async function logAction(action, details = '') {
  try {
    await supabaseClient
      .from('admin_activity')
      .insert({ admin_user_id: currentUser.id, admin_email: currentUser.email, action, details });
  } catch (e) {
    console.warn('Activity log unavailable', e);
  }
}
async function loadPosts() {
  const { data, error } = await supabaseClient.from('posts').select('*').order('created_at', { ascending: false });
  if (error) {
    $('postsBody').innerHTML =
      `<tr><td colspan="5" class="p-5 text-red-600">${escapeHtml(loadProblem(error))}</td></tr>`;
    return;
  }
  posts = data || [];
  $('postsBody').innerHTML = posts.length
    ? posts
        .map(
          (p) =>
            `<tr class="row-border border-t"><td class="p-4 font-semibold">${escapeHtml(p.title)}</td><td class="p-4">${escapeHtml(p.category || '—')}</td><td class="p-4">${escapeHtml(p.status)}</td><td class="p-4">${ukDate(p.published_at)}</td><td class="p-4 whitespace-nowrap"><button data-post-edit="${p.id}" class="mr-3 text-emerald-600 font-semibold">Edit</button><button data-post-delete="${p.id}" class="text-red-600 font-semibold">Delete</button></td></tr>`,
        )
        .join('')
    : '<tr><td colspan="5" class="p-5 text-center text-slate-500">No posts yet.</td></tr>';
  $('analyticsPosts').textContent = posts.filter((p) => p.status === 'published').length;
}
function openPost(p = null) {
  $('postForm').reset();
  $('postError').textContent = '';
  $('postId').value = p?.id || '';
  $('postDialogTitle').textContent = p ? 'Edit post' : 'Create post';
  $('postTitle').value = p?.title || '';
  $('postCategory').value = p?.category || 'Announcement';
  $('postContent').value = p?.content || '';
  $('postImage').value = p?.image_url || '';
  $('postStatus').value = p?.status || 'draft';
  togglePostAgain();
  $('postDialog').showModal();
}
// Only a post that is already on the website can be shown as new again.
function publishedPost() {
  return posts.find((p) => String(p.id) === $('postId').value && p.status === 'published' && p.published_at);
}
function togglePostAgain() {
  const on = !!publishedPost() && $('postStatus').value === 'published';
  $('postAgainBox').classList.toggle('hidden', !on);
  $('postAgainBox').classList.toggle('flex', on);
}
async function savePost(e) {
  e.preventDefault();
  const id = $('postId').value,
    status = $('postStatus').value,
    before = publishedPost();
  // "required" lets spaces through, so check for real words here.
  const empty = ['postTitle', 'postContent'].find((x) => !$(x).value.trim());
  $('postError').textContent = empty ? `Please write the ${empty === 'postTitle' ? 'title' : 'text'}.` : '';
  if (empty) return $(empty).focus();
  const payload = {
    title: $('postTitle').value.trim(),
    category: $('postCategory').value,
    content: $('postContent').value.trim(),
    image_url: $('postImage').value.trim() || null,
    status,
    published_at:
      status !== 'published'
        ? null
        : before && !$('postAgain').checked
          ? before.published_at
          : new Date().toISOString(),
    created_by: currentUser.id,
  };
  const q = id
    ? supabaseClient.from('posts').update(payload).eq('id', id)
    : supabaseClient.from('posts').insert(payload);
  // Locked while saving, so a double click cannot save it twice.
  const button = e.submitter;
  if (button) button.disabled = true;
  const { error } = await q;
  if (button) button.disabled = false;
  if (error) {
    $('postError').textContent = saveProblem(error);
    return;
  }
  $('postDialog').close();
  alertBox(
    status === 'published'
      ? 'Post published. Visitors see it under News on the website.'
      : 'Draft saved. Only admins can see drafts.',
  );
  await logAction(id ? 'post_updated' : 'post_created', payload.title);
  await loadPosts();
  await loadActivity();
}
function roleBadge(r) {
  const c =
    {
      super_admin: 'bg-emerald-100 text-emerald-800',
      admin: 'bg-sky-100 text-sky-800',
      editor: 'bg-amber-100 text-amber-800',
    }[r] || 'bg-slate-100 text-slate-700';
  return `<span class="whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-semibold ${c}">${{ super_admin: 'Super Admin', admin: 'Admin', editor: 'Editor' }[r] || escapeHtml(r)}</span>`;
}
function accessSummary(a) {
  if (a.role === 'super_admin') return '<span class="text-xs text-slate-500">Everything</span>';
  const ps = effectivePerms(a);
  const names = PERMS.filter((p) => ps.includes(p[0])).map((p) => p[1]);
  return `<div class="max-w-[340px] text-xs text-slate-600"><b>${ps.length} of ${PERMS.length}</b>${Array.isArray(a.permissions) ? ' <span class="text-emerald-700">(custom)</span>' : ' <span class="text-slate-400">(role default)</span>'}<div class="mt-1 text-slate-500">${escapeHtml(names.join(', ') || 'Dashboard only')}</div></div>`;
}
let permTarget = null;
function openPerms(uid) {
  const a = adminsList.find((x) => x.user_id === uid);
  if (!a) return;
  permTarget = a;
  $('permWho').textContent = (a.email || a.user_id) + ' · ' + ({ admin: 'Admin', editor: 'Editor' }[a.role] || a.role);
  const ps = effectivePerms(a);
  $('permList').innerHTML = PERMS.map(
    ([k, n, d]) =>
      `<label class="flex cursor-pointer items-center gap-3 rounded-xl border border-slate-200 px-3 py-2.5 hover:border-emerald-400 dark:border-slate-700"><input type="checkbox" value="${k}" class="h-4 w-4 accent-emerald-600" ${ps.includes(k) ? 'checked' : ''}><span><b class="block text-sm">${n}</b><span class="block text-xs text-slate-500 dark:text-slate-400">${d}</span></span></label>`,
  ).join('');
  $('permMsg').classList.add('hidden');
  $('permDialog').showModal();
}
function permPreset(role) {
  document
    .querySelectorAll('#permList input')
    .forEach((i) => (i.checked = (ROLE_DEFAULTS[role] || []).includes(i.value)));
}
async function savePerms(reset) {
  if (!permTarget) return;
  const list = reset ? null : [...document.querySelectorAll('#permList input:checked')].map((i) => i.value);
  const { error } = await supabaseClient.rpc('admin_set_permissions', {
    p_user_id: permTarget.user_id,
    p_permissions: list,
  });
  const m = $('permMsg');
  if (error) {
    m.className = 'mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700';
    m.textContent = /admin_set_permissions|function/i.test(error.message)
      ? 'Run the team-access SQL in Supabase first (see the pull request).'
      : saveProblem(error);
    return;
  }
  await logAction(
    'admin_permissions',
    (permTarget.email || permTarget.user_id) + ': ' + (reset ? 'role default' : list.join(', ') || 'dashboard only'),
  );
  $('permDialog').close();
  await loadAdmins();
  await loadActivity();
  alertBox('Access updated.');
}
async function loadAdmins() {
  const { data, error } = await supabaseClient.from('admin_users').select('*').order('created_at');
  if (error) {
    $('adminsBody').innerHTML = `<tr><td colspan="4" class="p-5 text-red-600">${escapeHtml(loadProblem(error))}</td></tr>`;
    return;
  }
  adminsList = data || [];
  const canManage = currentRole === 'super_admin';
  $('adminManageForm').classList.toggle('hidden', !canManage);
  $('adminsBody').innerHTML =
    (data || [])
      .map(
        (a) =>
          `<tr class="row-border border-t"><td class="p-4">${escapeHtml(a.email || 'Email not stored')}</td><td class="p-4">${roleBadge(a.role)}</td><td class="p-4">${accessSummary(a)}</td><td class="p-4 whitespace-nowrap">${canManage && a.role !== 'super_admin' ? `<button data-admin-perms="${a.user_id}" class="mr-3 font-semibold text-emerald-700">Edit access</button>` : ''}${canManage && a.user_id !== currentUser.id ? `<button data-admin-remove="${a.user_id}" class="text-red-600 font-semibold">Remove</button>` : ''}${!canManage || (a.role === 'super_admin' && a.user_id === currentUser.id) ? '—' : ''}</td></tr>`,
      )
      .join('') || '<tr><td colspan="4" class="p-5 text-center">No admins found.</td></tr>';
  $('adminsCards').innerHTML = (data || [])
    .map(
      (a) =>
        `<div class="surface rounded-2xl border border-slate-200 bg-white p-4"><div class="flex items-center justify-between gap-2"><b class="min-w-0 truncate text-sm">${escapeHtml(a.email || 'Email not stored')}</b>${roleBadge(a.role)}</div><div class="mt-2">${accessSummary(a)}</div>${canManage ? `<div class="mt-3 flex gap-4 text-sm">${a.role !== 'super_admin' ? `<button data-admin-perms="${a.user_id}" class="font-semibold text-emerald-700">Edit access</button>` : ''}${a.user_id !== currentUser.id ? `<button data-admin-remove="${a.user_id}" class="font-semibold text-red-600">Remove</button>` : ''}</div>` : ''}</div>`,
    )
    .join('');
}
async function addAdmin() {
  const msg = $('addAdminMsg');
  const say = (t, bad) => {
    msg.textContent = t;
    msg.className =
      'mt-2 rounded-lg px-3 py-2 text-sm ' + (bad ? 'bg-red-50 text-red-700' : 'bg-emerald-50 text-emerald-800');
  };
  if (currentRole !== 'super_admin') {
    say('Only Super Admin can add admins.', true);
    return;
  }
  const email = $('newAdminEmail').value.trim().toLowerCase(),
    role = $('newAdminRole').value;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    say('Enter a valid email address.', true);
    return;
  }
  const ownRole = 'This is your own account. You cannot change your own role, so you never lock yourself out.';
  if (email === currentUser.email?.toLowerCase() && role !== 'super_admin') {
    say(ownRole, true);
    return;
  }
  const btn = $('addAdminBtn');
  btn.disabled = true;
  try {
    const { data, error } = await supabaseClient.rpc('admin_add_by_email', { p_email: email, p_role: role });
    if (error) {
      say(
        /function|schema cache/i.test(error.message)
          ? 'Run the add-admin SQL in Supabase first (see the setup note).'
          : 'Could not add admin: ' + why(error),
        true,
      );
      return;
    }
    if (data === 'no_account') {
      say(`No account with ${email} yet. Ask them to sign in to the website with Google once, then try again.`, true);
      return;
    }
    if (data === 'own_role') {
      say(ownRole, true);
      return;
    }
    const label = { admin: 'Admin', editor: 'Editor', super_admin: 'Super Admin' }[role] || role;
    say(data === 'updated' ? `✓ ${email} is now ${label}.` : `✓ ${email} added as ${label}.`);
    await logAction('admin_added', email + ' (' + role + ')');
    $('newAdminEmail').value = '';
    await loadAdmins();
    await loadActivity();
  } finally {
    btn.disabled = false;
  }
}
async function removeAdmin(uid) {
  if (currentRole !== 'super_admin' || uid === currentUser.id) return;
  if (!confirm('Remove this administrator?')) return;
  const { error } = await supabaseClient.from('admin_users').delete().eq('user_id', uid);
  if (error) {
    alertBox('Not removed: ' + why(error), true);
    return;
  }
  await logAction('admin_removed', adminsList.find((a) => a.user_id === uid)?.email || uid);
  await loadAdmins();
  await loadActivity();
  alertBox('Administrator removed.');
}
async function loadEmployers() {
  const { data, error } = await supabaseClient.from('employers').select('*').order('created_at', { ascending: false });
  if (error) {
    $('employersBody').innerHTML =
      `<tr><td colspan="4" class="p-5 text-red-600">${escapeHtml(loadProblem(error))}</td></tr>`;
    return;
  }
  employers = data || [];
  $('analyticsEmployers').textContent = employers.length;
  $('employersBody').innerHTML =
    employers
      .map(
        (x) =>
          `<tr class="row-border border-t"><td class="p-4 font-semibold">${escapeHtml(x.name)}</td><td class="p-4">${x.website ? `<a class="text-emerald-600" href="${escapeHtml(x.website)}" target="_blank" rel="noopener">Website</a>` : '—'}</td><td class="p-4">${escapeHtml(x.status)}</td><td class="p-4"><button data-employer-delete="${x.id}" class="text-red-600 font-semibold">Delete</button></td></tr>`,
      )
      .join('') || '<tr><td colspan="4" class="p-5 text-center">No employers added.</td></tr>';
}
async function saveEmployer(e) {
  e.preventDefault();
  const payload = {
    name: $('employerName').value.trim(),
    website: $('employerWebsite').value.trim() || null,
    status: $('employerStatus').value,
  };
  $('employerError').textContent = payload.name ? '' : 'Please write the name.';
  if (!payload.name) return $('employerName').focus();
  const button = e.submitter;
  if (button) button.disabled = true;
  const { error } = await supabaseClient.from('employers').insert(payload);
  if (button) button.disabled = false;
  if (error) {
    $('employerError').textContent = saveProblem(error);
    return;
  }
  $('employerDialog').close();
  await logAction('employer_added', payload.name);
  await loadEmployers();
  await loadActivity();
  alertBox('Employer added.');
}
const ACTIONS = {
  job_created: ['Added job', 'g'],
  job_updated: ['Edited job', 'b'],
  job_deleted: ['Deleted job', 'r'],
  jobs_cleanup: ['Cleaned up jobs', 'r'],
  company_blocked: ['Blocked company', 'r'],
  block_undone: ['Undid block', 'g'],
  report_done: ['Checked report', 'g'],
  report_reopened: ['Reopened report', 'b'],
  jobs_csv_imported: ['Imported jobs', 'b'],
  jobs_exported: ['Exported jobs', 'b'],
  post_created: ['Added post', 'g'],
  post_updated: ['Edited post', 'b'],
  post_deleted: ['Deleted post', 'r'],
  employer_added: ['Added employer', 'g'],
  employer_deleted: ['Deleted employer', 'r'],
  admin_added: ['Added admin', 'g'],
  admin_removed: ['Removed admin', 'r'],
  admin_permissions: ['Changed access', 'b'],
  user_suspended: ['Suspended user', 'r'],
  user_restored: ['Restored user', 'g'],
};
const ACT_GROUPS = {
  jobs: [
    'job_created',
    'job_updated',
    'job_deleted',
    'jobs_cleanup',
    'company_blocked',
    'block_undone',
    'report_done',
    'report_reopened',
  ],
  posts: ['post_created', 'post_updated', 'post_deleted'],
  employers: ['employer_added', 'employer_deleted'],
  admins: ['admin_added', 'admin_removed', 'admin_permissions'],
  users: ['user_suspended', 'user_restored'],
  files: ['jobs_csv_imported', 'jobs_exported'],
};
const ACT_COLOURS = {
  g: 'bg-green-100 text-green-800',
  r: 'bg-red-100 text-red-800',
  b: 'bg-emerald-100 text-emerald-800',
};
let actRows = [],
  actRead = 0,
  actTotal = 0,
  actSeq = 0,
  actTimer;
function actBadge(a) {
  const m = ACTIONS[a];
  return m
    ? `<span class="whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-semibold ${ACT_COLOURS[m[1]]}">${m[0]}</span>`
    : `<span class="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-semibold text-slate-700">${escapeHtml(a)}</span>`;
}
async function loadActivity(append = false) {
  clearTimeout(actTimer);
  const q = $('actSearch')
      .value.replace(/[,()%*\\]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim(),
    type = $('actType').value,
    days = Number($('actDays').value),
    seq = ++actSeq;
  const from = append ? actRead : 0;
  let req = supabaseClient.from('admin_activity').select('*', { count: 'exact' });
  if (q) req = req.or(`details.ilike.%${q}%,admin_email.ilike.%${q}%,action.ilike.%${q}%`);
  if (type && ACT_GROUPS[type]) req = req.in('action', ACT_GROUPS[type]);
  if (days) req = req.gte('created_at', new Date(Date.now() - days * 864e5).toISOString());
  if (!append) $('actInfo').textContent = 'Loading…';
  const { data, count, error } = await req
    .order('created_at', { ascending: false })
    .order('id')
    .range(from, from + 49);
  if (seq !== actSeq) return;
  if (error) {
    // After "Load more" the list stays, and the same button tries again.
    $('actInfo').textContent = loadProblem(error);
    if (!append) {
      $('activityBody').innerHTML = '<tr><td colspan="4" class="p-5 text-slate-500">Nothing to show yet.</td></tr>';
      hide('actMoreWrap');
    }
    return false;
  }
  actRows = append ? addNew(actRows, data || []) : data || [];
  actRead = from + (data || []).length;
  actTotal = count ?? actRows.length;
  const filtered = q || type || days;
  $('activityBody').innerHTML =
    actRows
      .map(
        (a) =>
          `<tr class="row-border border-t"><td class="whitespace-nowrap p-4">${ukDateTime(a.created_at)}</td><td class="p-4">${escapeHtml(a.admin_email || 'Admin')}</td><td class="p-4">${actBadge(a.action)}</td><td class="p-4">${escapeHtml(a.details || '')}</td></tr>`,
      )
      .join('') ||
    `<tr><td colspan="4" class="p-5 text-center">${filtered ? 'No actions match these filters.' : 'No activity recorded yet.'}</td></tr>`;
  $('actInfo').innerHTML =
    `Showing <b>${actRows.length.toLocaleString()} of ${actTotal.toLocaleString()}</b> action${actTotal === 1 ? '' : 's'}` +
    (q ? ` matching “${escapeHtml(q)}”` : '') +
    (filtered ? ' · <button id="actClear" class="underline">Clear filters</button>' : '');
  if (actRead < actTotal) show('actMoreWrap');
  else hide('actMoreWrap');
}
function clearActFilters() {
  $('actSearch').value = '';
  $('actType').value = '';
  $('actDays').value = '0';
  loadActivity();
}
const USERS_FUNCTION_URL = SUPABASE_URL + '/functions/v1/admin-users';
async function callUsersFunction(payload) {
  const {
    data: { session },
  } = await supabaseClient.auth.getSession();
  if (!session?.access_token) throw new Error('Your session has expired. Sign in again.');
  const res = await fetch(USERS_FUNCTION_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + session.access_token,
      apikey: SUPABASE_KEY,
    },
    body: JSON.stringify(payload),
  });
  let body = {};
  try {
    body = await res.json();
  } catch {}
  if (!res.ok) throw new Error(body.error || body.message || 'Request failed (' + res.status + ')');
  return body;
}
function renderUsers() {
  const searching = !!usersQuery();
  $('usersCountLabel').textContent = searching ? 'Users found' : 'Users on this page';
  $('usersPageCount').textContent = usersData.length;
  $('usersConfirmedCount').textContent = usersData.filter((u) => u.email_confirmed_at).length;
  $('usersBannedCount').textContent = usersData.filter((u) => u.is_banned).length;
  $('usersPageLabel').textContent = searching
    ? `${usersData.length.toLocaleString()} found in all users`
    : 'Page ' + usersPage;
  $('usersPrev').disabled = searching || usersPage <= 1;
  $('usersNext').disabled = searching || usersData.length < 25;
  $('usersBody').innerHTML =
    usersData
      .map(
        (u) =>
          `<tr class="row-border border-t"><td class="p-3"><div class="font-semibold">${escapeHtml(u.full_name || u.email || 'Unnamed user')}</div>${u.full_name && u.email ? `<div class="break-all text-xs text-slate-500">${escapeHtml(u.email)}</div>` : ''}<div class="mt-1 max-w-56 truncate font-mono text-[10px] text-slate-400" title="${escapeHtml(u.id)}">${escapeHtml(u.id)}</div></td><td class="p-3 whitespace-nowrap">${ukDate(u.created_at)}</td><td class="p-3 whitespace-nowrap">${u.last_sign_in_at ? ukDateTime(u.last_sign_in_at) : 'Never'}</td><td class="p-3">${u.email_confirmed_at ? '<span class="pill bg-emerald-100 text-emerald-700">Confirmed</span>' : '<span class="pill bg-amber-100 text-amber-700">Unconfirmed</span>'}</td><td class="p-3">${u.is_banned ? '<span class="pill bg-red-100 text-red-700">Suspended</span>' : '<span class="pill bg-emerald-100 text-emerald-700">Active</span>'}</td><td class="p-3">${u.id === currentUser.id ? '<span class="text-slate-400">Current account</span>' : u.is_banned ? `<button data-user-action="unban" data-user-id="${escapeHtml(u.id)}" class="font-semibold text-emerald-700">Restore</button>` : `<button data-user-action="ban" data-user-id="${escapeHtml(u.id)}" class="font-semibold text-red-600">Suspend</button>`}</td></tr>`,
      )
      .join('') || '<tr><td colspan="6" class="p-6 text-center text-slate-500">No users match this search.</td></tr>';
}
const usersQuery = () => $('usersSearch').value.toLowerCase().trim();
let usersSeq = 0,
  usersTimer,
  allUsers = null; // allUsers: every account, kept while someone searches
async function loadAllUsers() {
  const found = new Map();
  for (let first = 1; first <= 400; first += 4) {
    const pages = await Promise.all(
      [0, 1, 2, 3].map((i) => callUsersFunction({ action: 'list', page: first + i, perPage: 25 })),
    );
    const before = found.size;
    pages.forEach((p) => (p.users || []).forEach((u) => found.set(u.id, u)));
    if (pages.some((p) => (p.users || []).length < 25) || found.size === before) break;
  }
  return [...found.values()];
}
async function loadUsers(fresh = true) {
  if (currentRole !== 'super_admin') {
    $('usersMessage').textContent = 'Only Super Admin can view registered users.';
    return;
  }
  clearTimeout(usersTimer);
  const seq = ++usersSeq,
    q = usersQuery();
  if (fresh) allUsers = null;
  if (!q || !allUsers) {
    $('usersMessage').textContent = q ? 'Searching all users…' : 'Loading registered users…';
    $('usersBody').innerHTML = '<tr><td colspan="6" class="p-6 text-center text-slate-500">Loading…</td></tr>';
  }
  try {
    let list;
    if (q) {
      const all = allUsers || (await loadAllUsers());
      if (seq !== usersSeq) return;
      allUsers = all;
      list = all.filter((u) => [u.email, u.id, u.full_name].join(' ').toLowerCase().includes(q));
    } else {
      list = (await callUsersFunction({ action: 'list', page: usersPage, perPage: 25 })).users || [];
      if (seq !== usersSeq) return;
    }
    usersData = list;
    renderUsers();
    $('usersMessage').textContent = q
      ? 'Clear the search to see the full list again.'
      : 'Showing up to 25 accounts on this page. Search looks at all users.';
  } catch (e) {
    if (seq !== usersSeq) return;
    $('usersBody').innerHTML =
      `<tr><td colspan="6" class="p-6 text-center text-red-600">${escapeHtml(loadProblem(e))}</td></tr>`;
    $('usersMessage').textContent = noInternet(e)
      ? ''
      : 'Could not load users. Check that the admin-users Edge Function is deployed and its secrets are configured.';
  }
}
async function changeUserStatus(id, action) {
  const u = usersData.find((x) => x.id === id);
  if (!u) return;
  const verb = action === 'ban' ? 'suspend' : 'restore';
  if (!confirm(`Are you sure you want to ${verb} ${u.email || 'this account'}?`)) return;
  try {
    await callUsersFunction({ action, id });
    await logAction(action === 'ban' ? 'user_suspended' : 'user_restored', u.email || id);
    alertBox('User account ' + (action === 'ban' ? 'suspended.' : 'restored.'));
    await loadUsers();
    await loadActivity();
  } catch (e) {
    alertBox('Could not update account: ' + why(e), true);
  }
}
function csvCell(v) {
  // Excel runs a cell that starts with one of these as a formula. The ' in front makes it plain text.
  const text = String(v ?? '').replace(/^(?=[=+\-@\t\r])/, "'");
  return '"' + text.replace(/"/g, '""') + '"';
}
async function exportJobs() {
  const btn = $('exportJobs'),
    bar = $('exportBar'),
    txt = $('exportText');
  const total = totalJobsCount || 0;
  btn.disabled = true;
  show('exportProgress');
  bar.style.width = '0%';
  txt.textContent = 'Downloading…';
  try {
    const rows = await fetchAllJobs(
      (q) => q,
      'id,title,company,location,apply_url,job_description,created_at',
      (n) => {
        const t = Math.max(total, n);
        bar.style.width = (t ? Math.min(100, (n / t) * 100) : 100) + '%';
        txt.textContent = `Downloading… ${n.toLocaleString()} / ${t.toLocaleString()}`;
      },
    );
    const cols = ['title', 'company', 'location', 'apply_url', 'job_description'];
    const csv =
      '\ufeff' +
      [
        [...cols, 'posted'].join(','),
        ...rows.map((j) => [...cols.map((k) => csvCell(j[k])), csvCell(ukDate(j.created_at))].join(',')),
      ].join('\r\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    a.download = `uk-it-jobs-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    bar.style.width = '100%';
    txt.textContent = `✓ Downloaded ${rows.length.toLocaleString()} jobs`;
    await logAction('jobs_exported', rows.length + ' jobs');
  } catch (e) {
    txt.textContent = '⚠ Download failed: ' + why(e);
  } finally {
    btn.disabled = false;
  }
}
function parseCSV(text) {
  const rows = [];
  let row = [],
    cell = '',
    quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i],
      n = text[i + 1];
    if (c === '"' && quoted && n === '"') {
      cell += '"';
      i++;
    } else if (c === '"') {
      quoted = !quoted;
    } else if (c === ',' && !quoted) {
      row.push(cell);
      cell = '';
    } else if ((c === '\n' || c === '\r') && !quoted) {
      if (c === '\r' && n === '\n') i++;
      row.push(cell);
      if (row.some((x) => x.trim())) rows.push(row);
      row = [];
      cell = '';
    } else cell += c;
  }
  row.push(cell);
  if (row.some((x) => x.trim())) rows.push(row);
  return rows;
}
// "45000", "45,000", "£45,000" and "45k" all mean 45000. Empty is null, anything unclear is NaN.
function readPay(text) {
  const value = String(text ?? '').replace(/[£,\s]/g, '');
  if (!value) return null;
  const m = value.match(/^(\d+(?:\.\d+)?)(k?)$/i);
  const pay = m ? Math.round(Number(m[1]) * (m[2] ? 1000 : 1)) : NaN;
  return pay < 1e7 ? pay : NaN;
}
// "3 rows have" or "Row 4 has": the first line of the file is the headings, so rows start at 2.
function rowsWith(list) {
  return list.length === 1
    ? `Row ${list[0]} has`
    : `${list.length} rows have (${list.slice(0, 5).join(', ')}${list.length > 5 ? '…' : ''})`;
}
async function importCSV() {
  const say = (text) => ($('importResult').textContent = text);
  const file = $('csvFile').files[0];
  if (!file) return say('Choose a CSV file first.');
  if (!$('csvSponsorOk').checked) return say('Please tick the box to say you checked the companies.');
  const button = $('importCsv');
  button.disabled = true; // so a double click cannot import it twice
  say('Importing…');
  try {
    const rows = parseCSV(await file.text());
    if (rows.length < 2) return say('CSV has no data rows.');
    const headers = rows.shift().map((x) => x.trim().toLowerCase().replace(/\s+/g, '_'));
    const missing = ['title', 'company', 'apply_url'].filter((name) => !headers.includes(name));
    if (missing.length) return say(`Nothing imported. The file has no column called ${missing.join(' or ')}.`);
    const records = rows.map((r) => {
      const cell = (name) => (r[headers.indexOf(name)] ?? '').trim();
      return {
        title: cell('title'),
        company: cell('company'),
        location: cell('location') || null,
        apply_url: cell('apply_url'),
        salary_min: readPay(cell('salary_min')),
        salary_max: readPay(cell('salary_max')),
        job_description: cell('job_description'),
        added_by_team: true,
      };
    });
    // Everything must be right before anything is saved, so nothing is left out without a word.
    const checks = [
      ['no title or no company', (j) => !j.title || !j.company],
      ['no Apply link (apply_url, starting with https://)', (j) => !isWebLink(j.apply_url)],
      ['pay we cannot read. Write it like 45000', (j) => Number.isNaN(j.salary_min) || Number.isNaN(j.salary_max)],
      ['a minimum pay higher than the maximum', (j) => payWrongWay(j.salary_min, j.salary_max)],
    ];
    for (const [problem, wrong] of checks) {
      const bad = records.flatMap((j, i) => (wrong(j) ? [i + 2] : []));
      if (bad.length) return say(`Nothing imported. ${rowsWith(bad)} ${problem}.`);
    }
    const { error } = await supabaseClient.from('jobs').insert(records);
    if (error)
      return say(
        error.code === '23505'
          ? 'Nothing imported. A job in this file has an Apply link that is already on the website, or twice in the file.'
          : 'Import failed: ' + why(error),
      );
    $('csvSponsorOk').checked = false;
    $('csvFile').value = '';
    await logAction('jobs_csv_imported', records.length + ' rows');
    say(`Imported ${records.length} job${records.length === 1 ? '' : 's'} successfully.`);
    await loadJobs();
    await loadActivity();
  } finally {
    button.disabled = false;
  }
}
let analyticsLoaded = false,
  analyticsSeq = 0, // ignores slow answers after another range was picked
  analyticsRange = 14,
  analyticsJobs = null;
const ROLE_TYPES = [
  ['Cyber Security', /secur|cyber|\bsoc\b|penetration|pen test|infosec|threat/i, 'bg-red-500'],
  [
    'Cloud / DevOps',
    /cloud|devops|\baws\b|azure|\bgcp\b|\bsre\b|site reliability|platform eng|kubernetes|infrastructure/i,
    'bg-sky-500',
  ],
  [
    'Data / AI',
    /\bdata\b|machine learning|\bml\b|\bai\b|analytics|scientist|\bbi\b|business intelligence|analyst/i,
    'bg-violet-500',
  ],
  ['QA / Testing', /\bqa\b|\btest|quality assurance/i, 'bg-emerald-500'],
  ['IT Support', /support|help ?desk|service desk|desktop|technician|1st line|2nd line|3rd line/i, 'bg-amber-500'],
  [
    'Software / Dev',
    /develop|engineer|software|programmer|full ?stack|front ?end|back ?end|java|python|\.net|react|architect/i,
    'bg-indigo-500',
  ],
];
function roleOf(title) {
  for (const [name, re] of ROLE_TYPES) if (re.test(title || '')) return name;
  return 'Other';
}
function vbars(el, items, fmt = (v) => v.toLocaleString(), showAll = true) {
  const max = Math.max(1, ...items.map((i) => i.v));
  el.className = 'mt-4';
  el.innerHTML = `<div class="flex h-48 items-end gap-1 border-b border-l border-slate-200 pl-1 pt-5">${items.map((i) => `<div class="group relative flex-1 rounded-t ${i.c || 'bg-emerald-500'} hover:opacity-80" style="height:${Math.max(1, Math.round((i.v / max) * 100))}%"><span class="absolute -top-4 left-1/2 -translate-x-1/2 whitespace-nowrap text-[10px] text-slate-600 ${showAll ? '' : 'hidden group-hover:block'}">${escapeHtml(fmt(i.v))}</span><span class="pointer-events-none absolute bottom-full left-1/2 z-10 mb-5 hidden -translate-x-1/2 whitespace-nowrap rounded-md bg-slate-900 px-2 py-1 text-[11px] text-white group-hover:block">${escapeHtml(i.tip || i.l + ': ' + fmt(i.v))}</span></div>`).join('')}</div><div class="mt-1 flex gap-1 pl-1 text-[9px] text-slate-400">${items.map((i, n) => `<span class="flex-1 truncate text-center">${items.length <= 14 || n % 3 === 0 ? escapeHtml(i.l) : ''}</span>`).join('')}</div>`;
}
function sbars(el, items) {
  const max = Math.max(0.01, ...items.map((i) => i.t + i.p));
  const f = (v) => '£' + v.toFixed(2);
  const seg = (n, v, cls, h) =>
    `<div class="${cls} flex items-center justify-center overflow-hidden text-[10px] font-semibold leading-tight text-white" style="height:${h}%">${n && h >= 9 ? `${n} · ${f(v)}` : ''}</div>`;
  const T = items.reduce((a, i) => ({ t: a.t + i.t, tc: a.tc + i.tc, p: a.p + i.p, pc: a.pc + i.pc }), {
    t: 0,
    tc: 0,
    p: 0,
    pc: 0,
  });
  el.className = 'mt-4 grid gap-6 lg:grid-cols-2 lg:items-center';
  el.innerHTML = `<div class="min-w-0"><div class="flex h-56 items-end gap-3 border-b border-l border-slate-200 pl-1 pt-5">${items
    .map((i) => {
      const hp = Math.round((i.p / max) * 85),
        ht = Math.round((i.t / max) * 85);
      return `<div class="group relative flex h-full flex-1 flex-col justify-end"><span class="mb-0.5 text-center text-[10px] font-semibold text-slate-700">${i.t + i.p ? f(i.t + i.p) : ''}</span>${i.p ? seg(i.pc, i.p, 'rounded-t bg-sky-500', hp) : ''}${i.t ? seg(i.tc, i.t, (i.p ? '' : 'rounded-t ') + 'bg-emerald-500', ht) : ''}<span class="pointer-events-none absolute bottom-full left-1/2 z-10 hidden -translate-x-1/2 whitespace-nowrap rounded-md bg-slate-900 px-2 py-1 text-[11px] text-white group-hover:block">${escapeHtml(i.l)}: ${i.tc} template${i.tc === 1 ? '' : 's'} ${f(i.t)} · ${i.pc} CV Pro ${f(i.p)}</span></div>`;
    })
    .join(
      '',
    )}</div><div class="mt-1 flex gap-3 pl-1 text-[10px] text-slate-400">${items.map((i) => `<span class="flex-1 text-center">${escapeHtml(i.l)}</span>`).join('')}</div></div>
<div class="min-w-0 overflow-x-auto"><table class="w-full text-left text-xs"><thead class="text-slate-500"><tr><th class="py-1">Month</th><th class="py-1 text-right">CV templates</th><th class="py-1 text-right">CV Pro payments</th><th class="py-1 text-right">Total</th></tr></thead><tbody>${items.map((i) => `<tr class="border-t border-slate-100"><td class="py-1">${escapeHtml(i.l)}</td><td class="py-1 text-right">${i.tc} · ${f(i.t)}</td><td class="py-1 text-right">${i.pc} · ${f(i.p)}</td><td class="py-1 text-right font-semibold">${f(i.t + i.p)}</td></tr>`).join('')}<tr class="border-t-2 border-slate-200 font-bold"><td class="py-1">6 months</td><td class="py-1 text-right text-emerald-700">${T.tc} · ${f(T.t)}</td><td class="py-1 text-right text-sky-700">${T.pc} · ${f(T.p)}</td><td class="py-1 text-right">${f(T.t + T.p)}</td></tr></tbody></table></div>`;
}
function hbars(el, items, color, total) {
  const max = Math.max(1, ...items.map((i) => i.v));
  el.className = 'mt-4 space-y-2';
  el.innerHTML = items.length
    ? items
        .map(
          (i, n) =>
            `<div class="flex items-center gap-3 text-sm" title="${escapeHtml(i.l)}: ${i.v.toLocaleString()}"><span class="w-36 shrink-0 truncate">${i.rank ? n + 1 + '. ' : ''}${escapeHtml(i.l)}</span><div class="h-3 flex-1 rounded bg-slate-100"><div class="h-3 rounded ${i.c || color}" style="width:${Math.max(2, Math.round((i.v / max) * 100))}%"></div></div><span class="w-24 shrink-0 text-right text-xs text-slate-500">${i.v.toLocaleString()}${total ? ' · ' + ((i.v / total) * 100).toFixed(i.v / total < 0.1 ? 1 : 0) + '%' : ''}</span></div>`,
        )
        .join('')
    : '<p class="text-slate-400">No data yet.</p>';
}
function topN(rows, key, n = 10) {
  const m = new Map();
  rows.forEach((r) => {
    const k = key(r);
    if (k) m.set(k, (m.get(k) || 0) + 1);
  });
  return [...m.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, n)
    .map(([l, v]) => ({ l, v, rank: true }));
}
function setRangeButtons() {
  document.querySelectorAll('.range-btn').forEach((b) => {
    const on = Number(b.dataset.range) === analyticsRange;
    b.classList.toggle('bg-emerald-600', on);
    b.classList.toggle('text-white', on);
    b.classList.toggle('border-emerald-600', on);
  });
  document.querySelectorAll('.rangeLabel').forEach((e) => (e.textContent = `(${analyticsRange} days)`));
}
async function loadAnalytics(force = false) {
  setRangeButtons();
  const seq = ++analyticsSeq;
  try {
    const R = analyticsRange;
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const days = [];
    for (let i = R - 1; i >= 0; i--) {
      const from = new Date(today);
      from.setDate(today.getDate() - i);
      const to = new Date(from);
      to.setDate(from.getDate() + 1);
      days.push({ from, to });
    }
    const prevStart = new Date(days[0].from);
    prevStart.setDate(prevStart.getDate() - R);
    const [counts, prev] = await Promise.all([
      Promise.all(
        days.map((d) =>
          supabaseClient
            .from('jobs')
            .select('*', { count: 'exact', head: true })
            .gte('created_at', d.from.toISOString())
            .lt('created_at', d.to.toISOString()),
        ),
      ),
      supabaseClient
        .from('jobs')
        .select('*', { count: 'exact', head: true })
        .gte('created_at', prevStart.toISOString())
        .lt('created_at', days[0].from.toISOString()),
    ]);
    if (seq !== analyticsSeq) return;
    const failed = [...counts, prev].find((c) => c.error);
    if (failed) throw failed.error;
    const vals = counts.map((c) => c.count || 0);
    const total = vals.reduce((a, b) => a + b, 0);
    const prevTotal = prev.count || 0;
    $('anNew').textContent = total.toLocaleString();
    if (prevTotal) {
      const pct = Math.round(((total - prevTotal) / prevTotal) * 100);
      $('anNewDiff').innerHTML =
        `<b class="${pct >= 0 ? 'text-emerald-600' : 'text-red-600'}">${pct >= 0 ? '▲' : '▼'} ${Math.abs(pct)}%</b> vs previous ${R} days`;
    } else $('anNewDiff').textContent = 'No jobs in the previous ' + R + ' days to compare';
    $('anAvg').textContent = Math.round(total / R).toLocaleString();
    const bi = vals.indexOf(Math.max(...vals));
    $('anBusiest').textContent = total
      ? `Busiest: ${days[bi].from.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })} (${vals[bi].toLocaleString()})`
      : '';
    vbars(
      $('chartDaily'),
      days.map((d, i) => {
        const wk = [0, 6].includes(d.from.getDay());
        const lbl = d.from.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric' });
        return {
          l: lbl,
          v: vals[i],
          c: wk ? 'bg-emerald-300' : 'bg-emerald-500',
          tip: `${d.from.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })} · ${vals[i].toLocaleString()} jobs`,
        };
      }),
      undefined,
      R <= 14,
    );
    const { data: sales, error: salesError } = await supabaseClient.rpc('admin_sales_overview');
    if (seq !== analyticsSeq) return;
    const ts = sales?.template_sales || [];
    const pp = sales?.pro_payments || [];
    const start0 = days[0].from;
    const tIn = ts.filter((t) => new Date(t.created_at) >= start0),
      pIn = pp.filter((x) => new Date(x.paid_at) >= start0);
    $('anSales').textContent = money(
      tIn.reduce((a, t) => a + (t.amount_pence || 0), 0) + pIn.reduce((a, x) => a + (x.amount_pence || 0), 0),
    );
    $('anSalesSub').textContent =
      `${tIn.length} template${tIn.length === 1 ? '' : 's'} · ${pIn.length} CV Pro payment${pIn.length === 1 ? '' : 's'}`;
    const months = [];
    for (let i = 5; i >= 0; i--) {
      const d = new Date(today.getFullYear(), today.getMonth() - i, 1);
      months.push({
        k: d.getFullYear() + '-' + d.getMonth(),
        l: d.toLocaleDateString('en-GB', { month: 'short', year: '2-digit' }),
        t: 0,
        p: 0,
        tc: 0,
        pc: 0,
      });
    }
    const mk = (d) => months.find((x) => x.k === d.getFullYear() + '-' + d.getMonth());
    ts.forEach((t) => {
      const m = mk(new Date(t.created_at));
      if (m) {
        m.t += (t.amount_pence || 0) / 100;
        m.tc++;
      }
    });
    pp.forEach((x) => {
      const m = mk(new Date(x.paid_at));
      if (m) {
        m.p += (x.amount_pence || 0) / 100;
        m.pc++;
      }
    });
    sbars($('chartSales'), months);
    if (salesError) {
      // "£0.00" would look like no sales.
      $('anSales').textContent = '—';
      $('anSalesSub').textContent = '';
      $('chartSales').className = 'mt-4 text-sm text-slate-600';
      $('chartSales').textContent = can('sales') ? loadProblem(salesError) : 'You need access to Subscriptions & Sales to see this.';
    }
    if (force || !analyticsJobs) analyticsJobs = await fetchAllJobs((q) => q, 'id,title,company,location');
    if (seq !== analyticsSeq) return;
    const all = analyticsJobs;
    const roles = new Map();
    all.forEach((j) => {
      const r = roleOf(j.title);
      roles.set(r, (roles.get(r) || 0) + 1);
    });
    const roleItems = [...ROLE_TYPES.map((r) => r[0]), 'Other']
      .map((name) => ({
        l: name,
        v: roles.get(name) || 0,
        c: (ROLE_TYPES.find((r) => r[0] === name) || [, , 'bg-slate-400'])[2],
      }))
      .sort((a, b) => b.v - a.v);
    hbars($('chartRoles'), roleItems, '', all.length);
    if (roleItems[0] && all.length) {
      $('anTopRole').textContent = roleItems[0].l;
      $('anTopRoleSub').textContent =
        `${roleItems[0].v.toLocaleString()} jobs · ${Math.round((roleItems[0].v / all.length) * 100)}% of all`;
    }
    hbars(
      $('chartCompanies'),
      topN(all, (r) => String(r.company || '').trim()),
      'bg-emerald-300',
      all.length,
    );
    hbars(
      $('chartCities'),
      topN(all, (r) =>
        String(r.location || '')
          .split(',')[0]
          .trim(),
      ),
      'bg-amber-300',
      all.length,
    );
    analyticsLoaded = true;
  } catch (e) {
    if (seq !== analyticsSeq) return;
    analyticsLoaded = false;
    ['anNew', 'anAvg', 'anSales', 'anTopRole'].forEach((id) => ($(id).textContent = '—'));
    ['anNewDiff', 'anBusiest', 'anSalesSub', 'anTopRoleSub'].forEach((id) => ($(id).textContent = ''));
    ['chartDaily', 'chartSales', 'chartCompanies', 'chartCities', 'chartRoles'].forEach((id) => {
      $(id).className = 'mt-4 text-sm text-red-600';
      $(id).textContent = loadProblem(e);
    });
    return false;
  }
}
let cleanupRows = [],
  cleanupKind = '';
async function fetchAllJobs(build, cols = 'id,title,company,location,apply_url,created_at', onPage) {
  const out = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await build(supabaseClient.from('jobs').select(cols))
      .order('id', { ascending: true })
      .range(from, from + 999);
    if (error) throw error;
    out.push(...(data || []));
    if (onPage) onPage(out.length);
    if (!data || data.length < 1000) break;
  }
  return out;
}
function setCleanupButtons(on) {
  ['checkDuplicates', 'checkLinks', 'checkExpired'].forEach((id) => ($(id).disabled = !on));
}
async function runCheck(kind) {
  const box = $('cleanupResult');
  box.classList.remove('hidden');
  box.innerHTML = '<span class="spin">↻</span> Checking all jobs…';
  cleanupRows = [];
  // One check at a time: two together would mix their lists, and Delete would remove jobs that are not shown.
  setCleanupButtons(false);
  const found = [];
  let title = '',
    groups = [];
  try {
    if (kind === 'duplicates') {
      const all = await fetchAllJobs((q) => q);
      const map = new Map();
      all.forEach((j) => {
        const k = [j.title, j.company, j.location]
          .map((v) =>
            String(v || '')
              .trim()
              .toLowerCase(),
          )
          .join('|');
        if (!map.has(k)) map.set(k, []);
        map.get(k).push(j);
      });
      map.forEach((list) => {
        if (list.length > 1) {
          list.sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0));
          found.push(...list.slice(1));
          groups.push({ j: list[0], n: list.length });
        }
      });
      groups.sort((a, b) => b.n - a.n);
      title = `Found ${found.length.toLocaleString()} duplicate${found.length === 1 ? '' : 's'} in ${all.length.toLocaleString()} jobs`;
    } else if (kind === 'links') {
      found.push(...(await fetchAllJobs((q) => q.or('apply_url.is.null,apply_url.eq.'))));
      title = `Found ${found.length.toLocaleString()} job${found.length === 1 ? '' : 's'} with no apply link`;
    } else {
      const days = Number($('oldDays').value);
      const cutoff = new Date(Date.now() - days * 86400000).toISOString();
      found.push(...(await fetchAllJobs((q) => q.lt('created_at', cutoff))));
      title = `Found ${found.length.toLocaleString()} job${found.length === 1 ? '' : 's'} older than ${days} days`;
    }
  } catch (e) {
    box.innerHTML = `<span class="text-red-600">Check failed: ${escapeHtml(why(e))}</span>`;
    return;
  } finally {
    setCleanupButtons(true);
  }
  cleanupRows = found;
  cleanupKind = kind;
  const line = (j, extra) =>
    `<div class="flex justify-between gap-3 border-t border-slate-100 py-2"><span>${escapeHtml(j.title || 'Untitled')} — ${escapeHtml(j.company || '—')} — ${escapeHtml(j.location || '—')}</span><span class="whitespace-nowrap text-slate-500">${extra}</span></div>`;
  const preview =
    kind === 'duplicates'
      ? groups
          .slice(0, 10)
          .map((g) => line(g.j, g.n + ' copies'))
          .join('')
      : found
          .slice(0, 10)
          .map((j) => line(j, ukDate(j.created_at)))
          .join('');
  box.innerHTML = `<b>${title}</b>${kind === 'duplicates' && found.length ? ' <span class="text-slate-500">(keeps the newest copy of each)</span>' : ''}<div class="mt-2">${preview || '<p class="py-2 text-slate-500">Nothing to clean up. 🎉</p>'}</div>${(kind === 'duplicates' ? groups.length : found.length) > 10 ? '<p class="mt-1 text-xs text-slate-500">Showing the first 10. Download the list to see all.</p>' : ''}${found.length ? `<div class="mt-3 flex flex-wrap gap-2"><button id="cleanupDelete" class="rounded-xl bg-red-600 px-4 py-2 text-sm font-semibold text-white">Delete ${found.length.toLocaleString()} job${found.length === 1 ? '' : 's'}</button><button id="cleanupCsv" class="rounded-xl border px-4 py-2 text-sm font-semibold">Download list (CSV)</button></div>` : ''}`;
}
function cleanupCsv() {
  const cols = ['id', 'title', 'company', 'location', 'apply_url', 'created_at'];
  const csv = [cols.join(','), ...cleanupRows.map((j) => cols.map((k) => csvCell(j[k])).join(','))].join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  a.download = 'cleanup-' + cleanupKind + '.csv';
  a.click();
  URL.revokeObjectURL(a.href);
}
async function cleanupDelete() {
  if (!can('automation')) return;
  const n = cleanupRows.length;
  if (!n || !confirm(`Delete ${n.toLocaleString()} job${n === 1 ? '' : 's'}? This cannot be undone.`)) return;
  const btn = $('cleanupDelete');
  btn.disabled = true;
  setCleanupButtons(false);
  let done = 0,
    failed = false;
  try {
    for (let i = 0; i < n; i += 200) {
      const ids = cleanupRows.slice(i, i + 200).map((j) => j.id);
      // The database answers with the jobs it really deleted: it skips them without an error if it says no.
      const { data, error } = await supabaseClient.from('jobs').delete().in('id', ids).select('id');
      if (error) throw error;
      done += (data || []).length;
      btn.textContent = `Deleting… ${done.toLocaleString()} / ${n.toLocaleString()}`;
    }
  } catch (e) {
    alertBox(`Deleted ${done.toLocaleString()} of ${n.toLocaleString()}, then stopped: ${why(e)}`, true);
    failed = true;
  }
  if (done) await logAction('jobs_cleanup', `${cleanupKind}: deleted ${done} jobs`);
  if (done === n) alertBox(`Deleted ${done.toLocaleString()} job${done === 1 ? '' : 's'}.`);
  else if (!failed)
    alertBox(
      done
        ? `Deleted ${done.toLocaleString()} of ${n.toLocaleString()} jobs. The others were already gone or could not be deleted.`
        : 'No jobs were deleted. They may be gone already, or your access does not allow it. Ask a Super Admin.',
      true,
    );
  cleanupRows = [];
  setCleanupButtons(true);
  $('cleanupResult').classList.add('hidden');
  await loadJobs();
  await loadActivity();
}
document.getElementById('newPost').addEventListener('click', () => openPost());
$('postForm').addEventListener('submit', savePost);
$('postCancel').addEventListener('click', () => $('postDialog').close());
$('postsBody').addEventListener('click', async (e) => {
  const ed = e.target.closest('[data-post-edit]'),
    del = e.target.closest('[data-post-delete]');
  if (ed) openPost(posts.find((p) => String(p.id) === ed.dataset.postEdit));
  if (del && confirm('Delete this post?')) {
    const { error } = await supabaseClient.from('posts').delete().eq('id', del.dataset.postDelete);
    if (error) alertBox('Not deleted: ' + why(error), true);
    else {
      await logAction(
        'post_deleted',
        posts.find((p) => String(p.id) === del.dataset.postDelete)?.title || del.dataset.postDelete,
      );
      await loadPosts();
      await loadActivity();
    }
  }
});
$('addAdminBtn').addEventListener('click', addAdmin);
['adminsBody', 'adminsCards'].forEach((id) =>
  $(id).addEventListener('click', (e) => {
    const b = e.target.closest('[data-admin-remove]');
    if (b) removeAdmin(b.dataset.adminRemove);
    const pb = e.target.closest('[data-admin-perms]');
    if (pb) openPerms(pb.dataset.adminPerms);
  }),
);
$('permSave').addEventListener('click', () => savePerms(false));
$('permReset').addEventListener('click', () => savePerms(true));
$('permClose').addEventListener('click', () => $('permDialog').close());
document
  .querySelectorAll('[data-perm-preset]')
  .forEach((b) => b.addEventListener('click', () => permPreset(b.dataset.permPreset)));
$('addEmployer').addEventListener('click', () => {
  $('employerForm').reset();
  $('employerError').textContent = '';
  $('employerDialog').showModal();
});
$('employerForm').addEventListener('submit', saveEmployer);
$('employerCancel').addEventListener('click', () => $('employerDialog').close());
$('employersBody').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-employer-delete]');
  if (b && confirm('Delete employer?')) {
    const { error } = await supabaseClient.from('employers').delete().eq('id', b.dataset.employerDelete);
    if (error) alertBox('Not deleted: ' + why(error), true);
    else {
      await logAction(
        'employer_deleted',
        employers.find((x) => String(x.id) === b.dataset.employerDelete)?.name || b.dataset.employerDelete,
      );
      await loadEmployers();
      await loadActivity();
    }
  }
});
$('refreshUsers').addEventListener('click', (e) => withRefresh(e.currentTarget, () => loadUsers()));
$('usersSearch').addEventListener('input', () => {
  clearTimeout(usersTimer);
  usersTimer = setTimeout(() => loadUsers(false), 350);
});
$('usersPrev').addEventListener('click', () => {
  if (usersPage > 1) {
    usersPage--;
    loadUsers();
  }
});
$('usersNext').addEventListener('click', () => {
  if (usersData.length === 25) {
    usersPage++;
    loadUsers();
  }
});
$('usersBody').addEventListener('click', (e) => {
  const b = e.target.closest('[data-user-action]');
  if (b) changeUserStatus(b.dataset.userId, b.dataset.userAction);
});
$('exportJobs').addEventListener('click', exportJobs);
$('actSearch').addEventListener('input', () => {
  clearTimeout(actTimer);
  actTimer = setTimeout(() => loadActivity(), 350);
});
$('actType').addEventListener('change', () => loadActivity());
$('actDays').addEventListener('change', () => loadActivity());
$('actMore').addEventListener('click', () => loadActivity(true));
$('actInfo').addEventListener('click', (e) => {
  if (e.target.id === 'actClear') clearActFilters();
});
$('importCsv').addEventListener('click', importCSV);
$('checkDuplicates').addEventListener('click', () => runCheck('duplicates'));
$('checkExpired').addEventListener('click', () => runCheck('old'));
$('checkLinks').addEventListener('click', () => runCheck('links'));
$('cleanupResult').addEventListener('click', (e) => {
  if (e.target.closest('#cleanupDelete')) cleanupDelete();
  if (e.target.closest('#cleanupCsv')) cleanupCsv();
});
const TEMPLATE_NAMES = {
  'software-engineer': 'Software Engineer',
  'cloud-devops': 'Cloud / DevOps',
  'data-analyst': 'Data Analyst',
  'cyber-security': 'Cyber Security',
  'it-support': 'IT Support',
};
const CV_PRO_PRICE_PENCE = 599;
function money(p) {
  return '£' + (Number(p || 0) / 100).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function ukDate(d) {
  return d ? new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '—';
}
function ukDateTime(d) {
  return d
    ? new Date(d).toLocaleString('en-GB', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
        hour12: true,
      })
    : '—';
}
async function loadAgreements() {
  const { data, error } = await supabaseClient.rpc('admin_refund_agreements');
  if (error) {
    $('agreementsBody').innerHTML =
      '<tr><td colspan="3" class="p-6 text-center text-slate-400">Could not load the agreements.</td></tr>';
    return false;
  }
  const when = (v) =>
    new Date(v).toLocaleString('en-GB', {
      timeZone: 'Europe/London',
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  $('agreementsBody').innerHTML = data?.length
    ? data
        .map(
          (a) =>
            `<tr class="row-border border-t border-slate-100" title="${escapeHtml(a.wording)}"><td class="p-4">${escapeHtml(a.email || '—')}</td><td class="p-4">${a.product === 'cv_pro' ? 'AI CV Studio Pro' : 'CV template: ' + escapeHtml(TEMPLATE_NAMES[a.template_id] || a.template_id)}</td><td class="p-4">${when(a.agreed_at)}</td></tr>`,
        )
        .join('')
    : '<tr><td colspan="3" class="p-6 text-center text-slate-400">No agreements yet.</td></tr>';
}
async function loadSales() {
  const agreements = loadAgreements();
  $('salesMessage').classList.add('hidden');
  const { data, error } = await supabaseClient.rpc('admin_sales_overview');
  if (error) {
    $('salesMessage').textContent = loadProblem(error);
    $('salesMessage').classList.remove('hidden');
    $('subsBody').innerHTML = $('templateSalesBody').innerHTML =
      '<tr><td colspan="4" class="p-6 text-center text-slate-400">No data</td></tr>';
    return false;
  }
  const subs = data.subscribers || [],
    sales = data.template_sales || [],
    active = subs.filter((s) => s.active).length,
    // Someone who cancelled keeps Pro until the paid month ends, but will not pay again.
    paying = subs.filter((s) => s.active && !s.cancelling).length;
  $('salesActive').textContent = active.toLocaleString();
  $('kpiPro').textContent = active.toLocaleString();
  $('kpiProMonthly').textContent = money(paying * CV_PRO_PRICE_PENCE) + ' / month';
  $('kpiTemplates').textContent = Number(data.template_sales_count || 0).toLocaleString();
  $('kpiTemplatesTotal').textContent = money(data.template_sales_pence) + ' total';
  $('salesMonthly').textContent = money(paying * CV_PRO_PRICE_PENCE) + ' / month';
  $('salesTemplates').textContent = Number(data.template_sales_count || 0).toLocaleString();
  $('salesTemplatesTotal').textContent = money(data.template_sales_pence) + ' total';
  $('salesFree').textContent = Number(data.free_checks_used || 0).toLocaleString();
  $('salesFreeUsers').textContent = 'by ' + Number(data.free_check_users || 0).toLocaleString() + ' users';
  const pill = (s) =>
    s.active && s.cancelling
      ? '<span class="pill bg-amber-100 text-amber-800">Cancelled, still has Pro</span>'
      : s.active
      ? '<span class="pill bg-emerald-100 text-emerald-800">Active</span>'
      : `<span class="pill bg-red-100 text-red-700">${escapeHtml(['canceled', 'cancelled'].includes(s.status) ? 'Cancelled' : (s.status || 'Ended').replace('_', ' '))}</span>`;
  $('subsBody').innerHTML = subs.length
    ? subs
        .map(
          (s) =>
            `<tr class="row-border border-t border-slate-100"><td class="p-4">${escapeHtml(s.email || '—')}</td><td class="p-4">${pill(s)}</td><td class="p-4">${ukDate(s.pro_until)}</td></tr>`,
        )
        .join('')
    : '<tr><td colspan="3" class="p-6 text-center text-slate-400">No CV Pro subscribers yet.</td></tr>';
  $('templateSalesBody').innerHTML = sales.length
    ? sales
        .map(
          (t) =>
            `<tr class="row-border border-t border-slate-100"><td class="p-4 font-semibold">${escapeHtml(TEMPLATE_NAMES[t.template_id] || t.template_id)}</td><td class="p-4">${escapeHtml(t.email || '—')}</td><td class="p-4">${money(t.amount_pence)}</td><td class="p-4">${ukDate(t.created_at)}</td></tr>`,
        )
        .join('')
    : '<tr><td colspan="4" class="p-6 text-center text-slate-400">No template sales yet.</td></tr>';
  return agreements;
}
$('refreshSales').addEventListener('click', (e) => withRefresh(e.currentTarget, loadSales));
$('refreshAnalytics').addEventListener('click', (e) =>
  withRefresh(e.currentTarget, () => {
    loadApplyClicks();
    return loadAnalytics(true);
  }),
);
document.querySelectorAll('.range-btn').forEach((b) =>
  b.addEventListener('click', () => {
    analyticsRange = Number(b.dataset.range);
    loadAnalytics();
  }),
);
async function withRefresh(btn, fn) {
  if (btn.disabled) return;
  const label = btn.dataset.label || (btn.dataset.label = btn.innerHTML);
  btn.disabled = true;
  btn.classList.add('opacity-70', 'cursor-wait');
  btn.innerHTML = '<span class="spin">↻</span> Refreshing…';
  const started = Date.now();
  let ok = true;
  try {
    if ((await fn()) === false) ok = false;
  } catch (e) {
    ok = false;
    console.error('Refresh failed', e);
  }
  const wait = 600 - (Date.now() - started);
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  btn.classList.remove('opacity-70', 'cursor-wait');
  btn.innerHTML = ok ? '✓ Updated' : '⚠ Failed';
  btn.classList.add(ok ? 'text-emerald-700' : 'text-red-600');
  setTimeout(() => {
    btn.innerHTML = label;
    btn.classList.remove('text-emerald-700', 'text-red-600');
    btn.disabled = false;
  }, 1500);
}
function setMenu(open) {
  $('sidebar').classList.toggle('open', open);
  $('menuShade').classList.toggle('hidden', !open);
  $('menuToggle').setAttribute('aria-expanded', String(open));
}
$('menuToggle').addEventListener('click', () => setMenu(!$('sidebar').classList.contains('open')));
$('menuShade').addEventListener('click', () => setMenu(false));
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') setMenu(false);
});
$('sidebar').addEventListener('click', (e) => {
  if (e.target.closest('.nav-btn')) setMenu(false);
});
(async () => {
  await checkAccess();
  $('deniedRetry').addEventListener('click', async () => {
    const button = $('deniedRetry');
    button.disabled = true;
    button.textContent = 'Checking…';
    await checkAccess();
    button.disabled = false;
    button.textContent = 'Try again';
  });
  // Internet is back: check again by itself if the page is showing "Could not check".
  addEventListener('online', () => {
    if (!$('denied').classList.contains('hidden')) checkAccess();
  });
  supabaseClient.auth.onAuthStateChange((event, s) => {
    // The first event only repeats what checkAccess() found.
    if (s || event === 'SIGNED_OUT') setTimeout(() => authorise(s), 0);
  });
})();
// Back from the Google page: the browser can show this page as it was left, with the button still off.
addEventListener('pageshow', (e) => {
  if (!e.persisted) return;
  $('googleLogin').disabled = false;
  $('loginError').textContent = '';
});
