const SUPABASE_URL = 'https://mjmbpjulosdywzperdhe.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_voOWFppdSdr1LJPcelmGSQ_74FqLmKK';

const supabaseClient = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

let allJobs = []; // jobs loaded so far for the current search
let activeFilter = 'all';
let pickedCity = ''; // a city under Popular Locations
let otherLocationsOnly = false; // "Others" under Popular Locations
let loadedRows = 0; // how many rows of the current search were read, so Load more knows where to go on
let totalMatches = 0; // how many jobs in the database match the current search
let searchRequestId = 0; // ignores slow responses from older searches
let isLoadingJobs = false;
const JOBS_PAGE_SIZE = 50;

// Saved jobs live in the person's account (saved_jobs table), so they show on every device.
// This is the copy the page works from.
let savedJobs = [];
let savedJobsUser = null; // id of the person savedJobs belongs to
let savedJobsState = 'loading'; // 'loading', 'ready' or 'failed'
let savedJobsQueue = Promise.resolve(); // one database step at a time, in the order of the clicks
const OLD_SAVED_JOBS_KEY = 'uk_it_jobs_saved_jobs'; // where they were kept before: this browser only

function queueSavedJobs(step) {
  savedJobsQueue = savedJobsQueue.then(step).catch((error) => console.error('Saved jobs:', error));
  return savedJobsQueue;
}

function setSavedJobsUser(user) {
  savedJobs = [];
  savedJobsUser = user ? user.id : null;
  savedJobsState = 'loading';
  hideSavedJobs();
  updateSavedCount();
  if (user) loadSavedJobs();
}

function loadSavedJobs() {
  const userId = savedJobsUser;
  return queueSavedJobs(async () => {
    if (userId !== savedJobsUser) return;
    await moveOldSavedJobs(userId);
    const { data, error } = await supabaseClient
      .from('saved_jobs')
      .select('job_key, job')
      .eq('user_id', userId)
      .order('saved_at', { ascending: false });
    if (userId !== savedJobsUser) return; // someone else signed in meanwhile
    if (error) {
      console.error('Unable to load saved jobs:', error);
      if (savedJobsState !== 'ready') savedJobsState = 'failed';
    } else {
      savedJobs = (data || []).map((row) => ({ ...row.job, key: row.job_key }));
      savedJobsState = 'ready';
      await markClosedJobs(savedJobs);
      if (userId !== savedJobsUser) return;
    }
    refreshSavedJobs();
  });
}

// Moves jobs saved in this browser before accounts kept them. They stay in the browser if it fails.
async function moveOldSavedJobs(userId) {
  let old = [];
  try {
    old = JSON.parse(localStorage.getItem(OLD_SAVED_JOBS_KEY) || '[]');
  } catch (e) {}
  if (!Array.isArray(old)) return;
  old = old.filter((job) => job && job.key).slice(0, 500);
  if (!old.length) return;
  const now = Date.now();
  const { error } = await supabaseClient.from('saved_jobs').upsert(
    old.map((job, i) => ({ ...savedJobRow(job, userId), saved_at: new Date(now - i * 1000).toISOString() })),
    { onConflict: 'user_id,job_key', ignoreDuplicates: true },
  );
  if (error) return console.error('Unable to move saved jobs:', error);
  localStorage.removeItem(OLD_SAVED_JOBS_KEY);
}

function savedJobRow(job, userId) {
  return {
    user_id: userId,
    job_key: String(job.key),
    job: {
      id: job.id || null,
      title: job.title || 'Untitled role',
      company: job.company || 'Unknown company',
      location: job.location || 'United Kingdom',
      job_description: (job.job_description || '').slice(0, 3000),
      apply_url: job.apply_url || '#',
      created_at: job.created_at || null,
    },
  };
}

// A saved job that is no longer on the site is marked closed. One that was listed again
// (same title and company) stays open and uses the new link.
async function markClosedJobs(jobs) {
  const listed = [];
  const find = async (column, values, size) => {
    const wanted = [...new Set(values.filter(Boolean))];
    for (let i = 0; i < wanted.length; i += size) {
      const { data, error } = await supabaseClient
        .from('jobs')
        .select('id, title, company, apply_url')
        .in(column, wanted.slice(i, i + size));
      if (error) throw error;
      listed.push(...(data || []));
    }
  };
  const same = (a, b) => (a || '').trim().toLowerCase() === (b || '').trim().toLowerCase();
  try {
    await find(
      'id',
      jobs.map((job) => job.id),
      100,
    );
    const ids = new Set(listed.map((job) => job.id));
    await find(
      'title',
      jobs.filter((job) => !ids.has(job.id)).map((job) => job.title),
      40,
    );
  } catch (error) {
    return console.error('Unable to check saved jobs:', error); // not sure, so nothing is called closed
  }
  jobs.forEach((job) => {
    const match =
      listed.find((item) => item.id === job.id) ||
      listed.find((item) => same(item.title, job.title) && same(item.company, job.company));
    job.closed = !match;
    if (match) {
      job.id = match.id;
      job.apply_url = match.apply_url || job.apply_url;
    }
  });
}

// Shows the change at once, then saves it. Puts it back if saving fails.
function changeSavedJob(job, save) {
  const userId = savedJobsUser;
  if (!userId) return;
  const put = (on) => {
    savedJobs = savedJobs.filter((item) => item.key !== job.key);
    if (on) savedJobs.unshift(job);
    refreshSavedJobs();
  };
  put(save);
  queueSavedJobs(async () => {
    const table = supabaseClient.from('saved_jobs');
    const { error } = save
      ? await table.upsert(savedJobRow(job, userId), { onConflict: 'user_id,job_key', ignoreDuplicates: true })
      : await table.delete().eq('user_id', userId).eq('job_key', job.key);
    if (userId !== savedJobsUser) return;
    if (error) {
      console.error('Unable to change saved job:', error);
      put(!save);
      alert(
        /saved jobs limit/.test(error.message)
          ? 'You have saved 500 jobs, and that is the most we can keep. Remove one first, then save this one.'
          : save
            ? 'Could not save this job. Please try again.'
            : 'Could not remove this job. Please try again.',
      );
    } else if (savedJobs.some((item) => item.key === job.key) !== save) {
      put(save); // the list was still loading when the heart was pressed
    }
  });
}

function refreshSavedJobs() {
  updateSavedCount();
  if (allJobs.length) renderJobs(allJobs);
  if (sharedJobShown) drawSharedJob(document.getElementById('sharedJob'), sharedJobShown);
  if (!document.getElementById('savedJobsPanel').classList.contains('hidden')) renderSavedJobs();
}

function jobKey(job) {
  return job.apply_url || job.id || `${job.title || ''}|${job.company || ''}|${job.location || ''}`;
}

function findSavedJob(job) {
  const key = jobKey(job);
  return savedJobs.find((saved) => saved.key === key || (saved.id && saved.id === job.id));
}

function isJobSaved(job) {
  return !!findSavedJob(job);
}

function toggleSaveJob(event, applyUrl) {
  event.preventDefault();
  event.stopPropagation();

  const job = [...allJobs, sharedJobShown].find((item) => item && (item.apply_url || '') === applyUrl);
  if (!job) return;

  const saved = findSavedJob(job);
  if (saved) changeSavedJob(saved, false);
  else changeSavedJob({ ...job, key: jobKey(job) }, true);
}

function updateSavedCount() {
  const savedBadge = document.getElementById('savedCount');
  savedBadge.innerText = savedJobs.length;
  savedBadge.classList.toggle('hidden', savedJobs.length === 0);
  const mobileCount = document.getElementById('mobileSavedCount');
  if (mobileCount) mobileCount.innerText = savedJobs.length;
}

function showSavedJobs() {
  document.getElementById('savedJobsPanel').classList.remove('hidden');
  document.getElementById('jobList').classList.add('hidden');
  document.getElementById('savedJobsPanel').scrollIntoView({ behavior: 'smooth', block: 'start' });
  renderSavedJobs();
  if (savedJobsUser) loadSavedJobs(); // picks up changes made on another device
}

function hideSavedJobs() {
  document.getElementById('savedJobsPanel').classList.add('hidden');
  document.getElementById('jobList').classList.remove('hidden');
}

function removeSavedJob(event, key) {
  event.preventDefault();
  event.stopPropagation();

  const saved = savedJobs.find((job) => job.key === key);
  if (saved) changeSavedJob(saved, false);
}

function renderSavedJobs() {
  const container = document.getElementById('savedJobsList');
  const summary = document.getElementById('savedJobsSummary');
  const saved = savedJobs;

  if (savedJobsState !== 'ready' && saved.length === 0) {
    summary.innerText = '';
    container.innerHTML = `<p class="col-span-full py-10 text-center text-sm text-slate-600">${
      savedJobsState === 'failed'
        ? 'Your saved jobs could not be loaded. Please try again in a moment.'
        : 'Loading your saved jobs…'
    }</p>`;
    return;
  }

  summary.innerText = `${saved.length} saved ${saved.length === 1 ? 'job' : 'jobs'}, on all your devices`;

  if (saved.length === 0) {
    container.innerHTML = `
          <div class="col-span-full text-center py-10 bg-white border border-dashed border-amber-300 rounded-xl">
            <div class="text-3xl mb-2">♡</div>
            <p class="font-semibold text-slate-700">No saved jobs yet</p>
            <p class="text-xs text-slate-500 mt-1">Tap the heart on any job to save it here.</p>
          </div>
        `;
    return;
  }

  container.innerHTML = saved
    .map(
      (job) => `
        <div class="bg-white border border-slate-200 rounded-xl p-5 shadow-sm flex flex-col justify-between">
          <div>
            <div class="flex items-start justify-between gap-2 mb-2">
              <h3 class="font-semibold text-slate-900 line-clamp-2">
                ${escapeHtml(job.title)}
              </h3>
              <button
                data-key="${escapeHtml(job.key)}" onclick="removeSavedJob(event, this.dataset.key)"
                class="text-amber-600 hover:text-red-600 text-lg shrink-0"
                title="Remove saved job"
              >♥</button>
            </div>

            <p class="text-xs font-medium text-emerald-600 mb-1">
              ${escapeHtml(job.company)}
            </p>

            <p class="text-xs text-slate-500 mb-3">
              📍 ${escapeHtml(placeLabel(job.location))}
            </p>

            <p class="text-xs text-slate-600 line-clamp-3 mb-4 leading-relaxed">
              ${escapeHtml(advertText(job) || 'No description available.')}
            </p>
          </div>

          <div class="flex gap-2">
            <button
              data-key="${escapeHtml(job.key)}" onclick="removeSavedJob(event, this.dataset.key)"
              class="flex-1 py-2 bg-white hover:bg-slate-50 text-slate-600 text-xs font-medium rounded-lg border border-slate-200 transition"
            >
              Remove
            </button>

            ${
              job.closed
                ? `<span class="flex-1 block text-center py-2 bg-slate-100 text-slate-600 text-xs font-medium rounded-lg">Closed</span>`
                : `<a
              href="${escapeHtml(job.apply_url || '#')}"
              data-apply-job="${escapeHtml(job.id || '')}"
              target="_blank"
              rel="noopener noreferrer"
              class="flex-1 block text-center py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-medium rounded-lg transition"
            >
              Apply Now →
            </a>`
            }
          </div>
        </div>
      `,
    )
    .join('');
}

// Some adverts arrive with codes such as &amp; or &pound; in them. Shows the real characters.
// In some the # is missing (&x27; instead of &#x27;), so it is put back first.
function advertText(job) {
  const box = document.createElement('textarea');
  box.innerHTML = String(job.job_description || '')
    .replace(/&(x[0-9a-f]{2,4}|\d{2,4});/gi, '&#$1;')
    .replace(/</g, '&lt;');
  return box.value;
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}
// Defence / government employers whose IT jobs usually need UK security clearance.
const CLEARANCE_COMPANIES =
  /\b(BAE Systems|Thales|Leonardo|Leidos|QinetiQ|MBDA|Babcock|Raytheon|Lockheed|Northrop|General Dynamics|Roke|Chemring|AWE)\b/i;
// Lowest yearly pay for a Skilled Worker visa in most cases (gov.uk/skilled-worker-visa,
// checked December 2026). If the rules change, update these here and in how-we-pick-jobs.html.
const VISA_MIN_PAY = 41700,
  VISA_LOWEST_PAY = 33400;
// True when the advert gives yearly pay and even its top figure is under the lowest level.
// Figures under £10,000 are daily or hourly rates, so they are ignored.
function isLowPay(job) {
  const top = Number(job.salary_max) || Number(job.salary_min) || 0;
  return top >= 10000 && top < VISA_LOWEST_PAY;
}
// IT support jobs came off the Temporary Shortage List on 1 January 2027 (Immigration Rules HC 791),
// so most cannot get a new Skilled Worker visa. Managers and leads are other jobs in the rules.
const SUPPORT_TITLE =
  /\b(service desk|help ?desk|deskside|desktop (support|engineer|technician)|(1st|2nd|first|second)([ /-]+(1st|2nd|first|second))?[ -]line|IC?T ([a-z]+ )?(support|technician)|IC?T assistant|IT operations technician|support technician)\b/i;
const NOT_SUPPORT_TITLE = /\b(manager|head|lead|leader|director|project|developer|architect)\b/i;
function isVisaUnlikely(title) {
  return SUPPORT_TITLE.test(title) && !NOT_SUPPORT_TITLE.test(title);
}
const CLEARANCE_WORDS = /\b(SC|DV|eSC|eDV)\b|security clearance/;
// Touch screens: tapping a badge opens its note and closes any other.
// Tapping anywhere else closes it.
function toggleSponsorTip(event, badge) {
  event.stopPropagation();
  // With a mouse the note follows the hover only, so a click must not pin it open.
  if (window.matchMedia('(hover:hover) and (pointer:fine)').matches) return;
  const open = !badge.classList.contains('tip-open');
  document.querySelectorAll('.sponsor-badge.tip-open').forEach((el) => el.classList.remove('tip-open'));
  if (open) badge.classList.add('tip-open');
}
document.addEventListener('click', () => {
  document.querySelectorAll('.sponsor-badge.tip-open').forEach((el) => el.classList.remove('tip-open'));
});
// A job in several cities is saved once, with its places joined by " | ".
function jobPlaces(location) {
  return String(location || '')
    .split('|')
    .map((p) => p.trim())
    .filter(Boolean);
}
function placeLabel(location, fallback = 'United Kingdom') {
  const places = jobPlaces(location);
  if (!places.length) return fallback;
  return places.length > 1 ? `${places[0]} +${places.length - 1} more` : places[0];
}
// Finds the job by the id on its card. Advert text must never be put inside an onclick.
function shareJobCard(button) {
  const id = button.closest('article[data-job-id]').dataset.jobId;
  const job = [...allJobs, sharedJobShown].find((item) => item && String(item.id) === id);
  if (job) shareJob(job);
}
function shareJob(job) {
  const title = job.title || 'UK IT Job';
  const company = job.company || '';
  const location = jobPlaces(job.location).join(', ');
  const siteUrl = window.location.origin + window.location.pathname;
  const applyUrl = job.apply_url || '';
  const shareUrl = `${siteUrl}?job=${encodeURIComponent(job.id || job.title || '')}`;
  const shareText =
    `${title}${company ? ` at ${company}` : ''}${location ? ` — ${location}` : ''}\n\n` +
    `View this job on UK IT Jobs:\n${shareUrl}\n\n` +
    `Apply here:\n${applyUrl}`;
  if (navigator.share) {
    navigator
      .share({
        title: title,
        text: shareText,
        url: shareUrl,
      })
      .catch(() => {});
    return;
  }

  const whatsappUrl = `https://api.whatsapp.com/send?text=${encodeURIComponent(shareText)}`;
  window.open(whatsappUrl, '_blank', 'noopener,noreferrer');
}
// Words each role button looks for in the job title (Remote also checks the place and advert).
const CHIP_KEYWORDS = {
  remote: ['remote', 'work from home'],
  developer: [
    'developer',
    'software',
    'frontend',
    'front end',
    'backend',
    'back end',
    'full stack',
    'full-stack',
    'fullstack',
    'programmer',
    'web',
    'java',
    'python',
    'react',
    'mobile',
    'ios',
    'android',
    'embedded',
    'firmware',
    'application engineer',
    'applications engineer',
    'development engineer',
    'engineering manager',
    'staff engineer',
    'principal engineer',
  ],
  devops: [
    'devops',
    'cloud',
    'aws',
    'azure',
    'infrastructure',
    'kubernetes',
    'site reliability',
    'sre',
    'platform',
    'systems engineer',
    'system engineer',
    'linux',
    'mlops',
  ],
  data: [
    'data',
    'machine learning',
    'analytics',
    'artificial intelligence',
    'ai',
    'ml',
    'bi',
    'business intelligence',
    'mlops',
    'reporting analyst',
  ],
  cyber: [
    'security',
    'cyber',
    'soc',
    'penetration',
    'threat',
    'red team',
    'secops',
    'incident response',
    'detection and response',
    'grc',
  ],
  support: [
    'support',
    'helpdesk',
    'help desk',
    'administrator',
    'service desk',
    'technician',
    'desktop',
    'end user computing',
    'it engineer',
    'it field engineer',
    'it assistant',
    'it specialist',
  ],
  qa: ['qa', 'quality assurance', 'quality engineer', 'test'],
  network: ['network', 'cisco', 'firewall', 'ccna', 'telecom'],
  architect: ['architect'],
  project: ['project', 'product', 'programme', 'program manager', 'scrum', 'delivery manager', 'delivery lead', 'pmo'],
  analyst: [
    'business analyst',
    'systems analyst',
    'system analyst',
    'business systems',
    'business process',
    'process analyst',
    'requirements analyst',
  ],
  erp: ['sap', 'erp', 'dynamics', 'salesforce', 'oracle'],
  graduate: ['graduate', 'junior', 'entry level', 'trainee', 'apprentice', 'intern', 'internship', 'student'],
};

// Whole words for short names (AI, ML, SAP, ERP); other words match from their start.
function rolePattern(word) {
  return '\\m' + word + (word.length <= 3 || word === 'intern' ? '\\M' : '');
}

// Remove characters that have a special meaning in Supabase filters.
function cleanSearchTerm(value) {
  return (value || '')
    .replace(/[,()"'*%\\:]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Words people type that adverts do not use to describe the job. Every job here is in the UK and
// from a visa sponsor, so "python jobs uk with visa sponsorship" is looked up as "python".
const FILLER_WORDS = /^(jobs?|roles?|vacanc(y|ies)|in|at|for|with|and|the|near|uk|visas?|sponsor(s|ed|ship)?)$/i;

// The words of a search that are looked up. "cyber-security" is read as "cyber security", and
// "developers" as "developer", which still finds both.
function searchWords(value) {
  return cleanSearchTerm(value)
    .replace(/([a-z0-9])-(?=[a-z0-9])/gi, '$1 ')
    .replace(/\b(skilled workers?|united kingdom)\b/gi, ' ')
    .split(' ')
    .filter((word) => word && !FILLER_WORDS.test(word))
    .map((word) => (/^[a-z]{4,}[a-rt-z]s$/i.test(word) ? word.slice(0, -1) : word));
}

// How one search word is looked up. Words match from their start, so "erp" does not find
// "enterprise", and "dev" still finds "developer". One or two letters ("BI", "AI") must be
// the whole word. Words with signs (c#, .net, node.js) are found anywhere, as typed.
function searchRule(word) {
  if (!/^[a-z0-9]+$/i.test(word)) return `ilike.%${word}%`;
  return `imatch.\\m${word}${word.length <= 2 ? '\\M' : ''}`;
}

// Builds the database query for the current search box and chip.
function buildJobsQuery() {
  let query = supabaseClient
    .from('jobs')
    .select('*', { count: 'exact' })
    .order('created_at', { ascending: false })
    .order('id'); // jobs posted at the same moment always come in the same order

  // Every word must be found somewhere in the job, in any order.
  searchWords(document.getElementById('searchInput').value).forEach((word) => {
    query = query.or(
      ['title', 'company', 'location', 'job_description'].map((column) => `${column}.${searchRule(word)}`).join(','),
    );
  });
  if (pickedCity) query = query.ilike('location', `%${pickedCity}%`);

  if (postedWithinDays) {
    query = query.gte('created_at', new Date(Date.now() - postedWithinDays * 86400000).toISOString());
  }

  if (otherLocationsOnly) {
    POPULAR_CITIES.forEach((city) => {
      query = query.not('location', 'ilike', `%${city}%`);
    });
  }

  // "Others" = job titles that don't fit any of the role buttons above.
  if (activeFilter === 'others') {
    // One combined check: a separate check per word is so slow that the database stops it.
    const words = Object.entries(CHIP_KEYWORDS)
      .filter(([chip]) => chip !== 'remote')
      .flatMap(([, words]) => words);
    query = query.not('title', 'imatch', `(${words.map(rolePattern).join('|')})`);
  }

  const keywords = CHIP_KEYWORDS[activeFilter];
  if (keywords) {
    const columns = activeFilter === 'remote' ? ['title', 'location', 'job_description'] : ['title'];
    query = query.or(
      keywords.flatMap((word) => columns.map((column) => `${column}.imatch.${rolePattern(word)}`)).join(','),
    );
  }

  return query;
}

// Loads the first page of results (append = false) or the next page (append = true).
async function fetchJobs(append = false) {
  const requestId = ++searchRequestId;
  const from = append ? loadedRows : 0;
  isLoadingJobs = true;

  if (!append) {
    document.getElementById('resultsCount').innerText = 'Searching jobs...';
  } else {
    const button = document.getElementById('loadMoreJobsButton');
    if (button) {
      button.disabled = true;
      button.textContent = 'Loading...';
    }
  }

  const { data, error, count } = await buildJobsQuery().range(from, from + JOBS_PAGE_SIZE - 1);

  // A newer search started while this one was loading: ignore this result.
  if (requestId !== searchRequestId) return;
  isLoadingJobs = false;

  if (error) {
    console.error('Error fetching jobs:', error);
    if (append) {
      // Keep the jobs already on the page; the same button tries again.
      const button = document.getElementById('loadMoreJobsButton');
      if (button) {
        button.disabled = false;
        button.textContent = 'Could not load more. Press to try again';
      }
      return;
    }

    allJobs = [];
    document.getElementById('resultsCount').innerText = '';
    document.getElementById('jobList').innerHTML = `
          <div class="no-results col-span-full mx-auto my-6 w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 text-center">
            <p class="text-base font-semibold text-slate-900">Could not load the jobs</p>
            <p class="mt-1 text-sm text-slate-500">Please check your internet connection.</p>
            <button type="button" onclick="fetchJobs()" class="mt-4 rounded-xl bg-emerald-600 px-5 py-2.5 text-sm font-semibold text-white">Try again</button>
          </div>`;
    return;
  }

  const rows = data || [];
  loadedRows = from + rows.length;
  // New jobs push the older ones down, so the next page can start with jobs that are already shown.
  const shown = new Set(append ? allJobs.map((job) => job.id) : []);
  allJobs = append ? allJobs.concat(rows.filter((job) => !shown.has(job.id))) : rows;
  totalMatches = count ?? allJobs.length;
  renderJobs(allJobs);
}

function loadMoreJobs() {
  if (!isLoadingJobs) fetchJobs(true);
}

// "Just now", "5h ago", "3d ago" from the date the job was added.
function postedAgo(dateValue) {
  const added = new Date(dateValue);
  if (!dateValue || isNaN(added)) return '';
  const hours = Math.floor((Date.now() - added) / 3600000);
  if (hours < 1) return 'Just now';
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

function renderJobs(jobs) {
  const container = document.getElementById('jobList');
  const countEl = document.getElementById('resultsCount');
  countEl.innerText = jobs.length
    ? `Showing ${jobs.length.toLocaleString('en-GB')} of ${totalMatches.toLocaleString('en-GB')} visa sponsor jobs`
    : 'No matching visa sponsor jobs';

  if (!jobs.length) {
    const term = document.getElementById('searchInput').value.trim();
    container.innerHTML = `
          <div class="no-results col-span-full mx-auto my-6 w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 text-center">
            <p class="text-base font-semibold text-slate-900">${term ? `No jobs match "${escapeHtml(term)}"` : 'No jobs match these filters'}</p>
            <p class="mt-1 text-sm text-slate-500">Try a shorter word, another role or Any time.</p>
            <button type="button" onclick="clearAllFilters()" class="mt-4 rounded-xl bg-emerald-600 px-5 py-2.5 text-sm font-semibold text-white">Clear search and filters</button>
          </div>`;
    return;
  }

  container.innerHTML =
    jobs.map(jobCardHtml).join('') +
    (loadedRows < totalMatches
      ? `
        <div class="col-span-full flex justify-center pt-2">
          <button id="loadMoreJobsButton" type="button" onclick="loadMoreJobs()" class="rounded-xl border border-emerald-200 bg-white px-6 py-3 text-sm font-bold text-emerald-700 shadow-sm transition hover:bg-emerald-50 disabled:cursor-wait disabled:opacity-60">
            Load more jobs (${(totalMatches - loadedRows).toLocaleString('en-GB')} more)
          </button>
        </div>`
      : '');
}

// One job card (used by the jobs list and the shared-job box).
function jobCardHtml(job) {
  const title = job.title || 'Untitled role';
  const company = job.company || 'Unknown company';
  const location = placeLabel(job.location);
  const allPlaces = jobPlaces(job.location).join(', ');
  const description = job.job_description || 'No description available.';
  const searchableDetails =
    `${title} ${location} ${description} ${job.job_type || ''} ${job.work_type || ''}`.toLowerCase();
  const workArrangement = /remote|work from home|work-from-home|fully distributed/.test(searchableDetails)
    ? 'Remote'
    : /hybrid/.test(searchableDetails)
      ? 'Hybrid'
      : /on[- ]site|onsite|office based|office-based/.test(searchableDetails)
        ? 'On-site'
        : '';
  const tags = [];
  const tagText = `${title} ${description}`.toLowerCase();
  [
    ['JavaScript', /javascript|typescript|node\.?js/],
    ['Python', /python/],
    ['AI / ML', /artificial intelligence|machine learning|\bai\b|\bml\b/],
    ['Cloud', /cloud|aws|azure|gcp/],
    ['Data', /data analyst|data engineer|data scientist|analytics|power bi|sql/],
    ['Cyber Security', /cyber security|cybersecurity|soc analyst|penetration test/],
    ['DevOps', /devops|kubernetes|terraform|ci\/cd/],
  ].forEach(([label, pattern]) => {
    if (pattern.test(tagText) && tags.length < 4) tags.push(label);
  });

  const saved = isJobSaved(job);
  const applyUrl = job.apply_url || '#';
  const saveUrl = applyUrl === '#' ? '' : applyUrl;

  return `
          <article data-job-id="${escapeHtml(job.id || '')}" class="job-card group flex h-full flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm transition duration-200 hover:-translate-y-0.5 hover:border-emerald-200 hover:shadow-lg">
            <div class="flex flex-1 flex-col p-4 sm:pt-5">
              <div class="mb-2 flex items-start gap-3 sm:mb-3">
              <div class="relative hidden sm:flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-slate-100 bg-emerald-50 text-base font-extrabold text-emerald-700">

  <span class="company-logo-fallback">
    ${escapeHtml(company.slice(0, 1).toUpperCase())}
  </span>

  ${(() => {
    const logo =
      job.company_logo ||
      job.company_logo_url ||
      job.logo_url ||
      job.logo ||
      job.employer_logo ||
      job.companyLogo ||
      '';

    return logo
      ? `<img
          src="${escapeHtml(logo)}"
          alt="${escapeHtml(company)} logo"
          loading="lazy"
          class="absolute inset-0 h-full w-full bg-white object-contain p-1"
          onerror="this.remove()"
        />`
      : '';
  })()}

</div> 
                <div class="min-w-0 flex-1">
                  <h3 class="break-words whitespace-normal text-[15px] font-bold leading-5 text-slate-900">${escapeHtml(title)}</h3>
                  <p class="mt-0.5 text-sm font-semibold text-emerald-700">${escapeHtml(company)}</p>
                </div>
                ${postedAgo(job.created_at) ? `<span class="shrink-0 pt-0.5 text-xs text-slate-500" title="Date posted">${postedAgo(job.created_at)}</span>` : ''}
              </div>

              <div class="job-tags relative mb-3 flex flex-wrap gap-1.5 text-xs">
                <span class="sponsor-badge relative inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2 py-1 font-semibold text-emerald-700" tabindex="0" onclick="toggleSponsorTip(event, this)"><span class="sponsor-tip" role="tooltip">On the Home Office list of approved visa sponsors. Check the advert says this role offers sponsorship.</span><svg class="h-3.5 w-3.5" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><path fill-rule="evenodd" d="M10 1.5l6.5 2.6v5.2c0 4-2.7 7.6-6.5 9.2-3.8-1.6-6.5-5.2-6.5-9.2V4.1L10 1.5zm3.2 6.2a.75.75 0 00-1.1-1l-3 3.3-1.3-1.3a.75.75 0 10-1.1 1.1l1.9 1.9a.75.75 0 001.1 0l3.5-4z" clip-rule="evenodd"/></svg>Licensed sponsor</span>
                <span class="place-tag inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-1 text-slate-600" title="${escapeHtml(allPlaces || location)}">📍 ${escapeHtml(location)}</span>
                ${CLEARANCE_COMPANIES.test(company) || CLEARANCE_WORDS.test(`${title} ${job.job_description || ''}`) ? `<span class="clearance-tag inline-flex items-center gap-1 rounded-full border border-slate-200 bg-slate-50 px-2 py-1 font-medium text-slate-700" title="Defence and some government jobs need UK security clearance, which new visa holders usually can't get"><svg class="h-3.5 w-3.5 text-amber-600" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><path fill-rule="evenodd" d="M8.3 2.9a2 2 0 013.4 0l6.1 10.6A2 2 0 0116.1 16.5H3.9a2 2 0 01-1.7-3L8.3 2.9zM10 7a1 1 0 00-1 1v3a1 1 0 102 0V8a1 1 0 00-1-1zm0 7.5a1 1 0 100-2 1 1 0 000 2z" clip-rule="evenodd"/></svg>May need security clearance</span>` : ''}
                ${isVisaUnlikely(title) ? `<span class="sponsor-badge low-pay clearance-tag inline-flex items-center gap-1 rounded-full border border-slate-200 bg-slate-50 px-2 py-1 font-medium text-slate-700" tabindex="0" onclick="toggleSponsorTip(event, this)"><span class="sponsor-tip" role="tooltip">From 1 January 2027, most IT support jobs cannot get a new Skilled Worker visa. Ask the employer before you apply.</span><svg class="h-3.5 w-3.5 text-amber-600" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><path fill-rule="evenodd" d="M8.3 2.9a2 2 0 013.4 0l6.1 10.6A2 2 0 0116.1 16.5H3.9a2 2 0 01-1.7-3L8.3 2.9zM10 7a1 1 0 00-1 1v3a1 1 0 102 0V8a1 1 0 00-1-1zm0 7.5a1 1 0 100-2 1 1 0 000 2z" clip-rule="evenodd"/></svg>May not get a visa</span>` : ''}
                ${isLowPay(job) ? `<span class="sponsor-badge low-pay clearance-tag inline-flex items-center gap-1 rounded-full border border-slate-200 bg-slate-50 px-2 py-1 font-medium text-slate-700" tabindex="0" onclick="toggleSponsorTip(event, this)"><span class="sponsor-tip" role="tooltip">Most Skilled Worker visas need pay of £${VISA_MIN_PAY.toLocaleString('en-GB')}, or £${VISA_LOWEST_PAY.toLocaleString('en-GB')} for some people. Check the rules on GOV.UK.</span><svg class="h-3.5 w-3.5 text-amber-600" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><path fill-rule="evenodd" d="M8.3 2.9a2 2 0 013.4 0l6.1 10.6A2 2 0 0116.1 16.5H3.9a2 2 0 01-1.7-3L8.3 2.9zM10 7a1 1 0 00-1 1v3a1 1 0 102 0V8a1 1 0 00-1-1zm0 7.5a1 1 0 100-2 1 1 0 000 2z" clip-rule="evenodd"/></svg>Pay may be too low</span>` : ''}
                ${workArrangement ? `<span class="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-1 font-medium text-emerald-700">🏠 ${workArrangement}</span>` : ''}
                ${job.job_type ? `<span class="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-1 text-slate-600">💼 ${escapeHtml(job.job_type)}</span>` : ''}
              </div>

              ${tags.length ? `<div class="mb-3 hidden flex-wrap gap-1.5 sm:flex">${tags.map((tag) => `<span class="rounded-full border border-emerald-100 bg-white px-2.5 py-1 text-[11px] font-medium text-emerald-800">${escapeHtml(tag)}</span>`).join('')}</div>` : ''}

              <!-- Phones: Apply, Save and Share in one row. Larger screens: Apply on its own row. -->
              <div class="mt-auto flex items-center gap-2 pt-1">
                <button type="button" data-job-details class="shrink-0 rounded-xl border border-emerald-600 bg-white px-2.5 py-2.5 text-sm font-bold text-emerald-700 focus:outline-none focus:ring-2 focus:ring-emerald-500 focus:ring-offset-2">Details</button>
                <a href="${escapeHtml(applyUrl)}" data-apply-job="${escapeHtml(job.id || '')}" target="_blank" rel="noopener noreferrer" class="block flex-1 whitespace-nowrap rounded-xl bg-emerald-600 px-2 py-2.5 text-center text-sm font-bold text-white shadow-sm transition hover:bg-emerald-700 focus:outline-none focus:ring-2 focus:ring-emerald-500 focus:ring-offset-2">Apply <span aria-hidden="true">→</span></a>
                <div class="flex items-center gap-2">
                  <button type="button" data-apply-url="${escapeHtml(saveUrl)}" onclick="toggleSaveJob(event, this.dataset.applyUrl)" aria-label="${saved ? 'Saved job' : 'Save job'}" class="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-slate-200 ${saved ? 'text-amber-600' : 'text-slate-500 hover:bg-amber-50 hover:text-amber-700'}"><svg class="h-[18px] w-[18px]" viewBox="0 0 24 24" fill="${saved ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20s-7-4.4-9.3-8.7C1.2 8.2 3 4.8 6.3 4.8c2 0 3.6 1.1 4.6 2.7h2.2c1-1.6 2.6-2.7 4.6-2.7 3.3 0 5.1 3.4 3.6 6.5C19 15.6 12 20 12 20z"/></svg></button>
                  <button type="button" onclick="shareJobCard(this)" aria-label="Share job" class="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-slate-200 text-slate-500 hover:bg-emerald-50 hover:text-emerald-700" title="Share job"><svg class="h-[18px] w-[18px]" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="m8.6 13.5 6.8 4M15.4 6.5l-6.8 4"/></svg></button>
                </div>
              </div>
            </div>
          </article>`;
}

// ---- Job details box: the start of the advert, without leaving the site ----
function openJobDetails(card) {
  const job = [...allJobs, sharedJobShown].find((item) => item && String(item.id) === card.dataset.jobId);
  if (!job) return;
  const posted = postedAgo(job.created_at);
  const text = advertText(job).trim();
  const applyUrl = job.apply_url || '';
  document.getElementById('jobDetailsBody').innerHTML = `
        <div class="p-5 sm:p-6">
          <div class="flex items-start justify-between gap-3">
            <div class="min-w-0">
              <h3 id="jobDetailsTitle" class="break-words text-lg font-extrabold leading-6 text-slate-900">${escapeHtml(job.title || 'Untitled role')}</h3>
              <p class="mt-1 text-sm font-semibold text-emerald-700">${escapeHtml(job.company || 'Unknown company')}</p>
              ${posted ? `<p class="mt-0.5 text-xs text-slate-500">Posted ${escapeHtml(posted.toLowerCase())}</p>` : ''}
            </div>
            <button type="button" data-news-close class="grid h-9 w-9 shrink-0 place-items-center rounded-xl border border-slate-200 text-slate-600 hover:bg-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500" aria-label="Close">✕</button>
          </div>
          <div id="jobDetailsTags" class="mt-3"></div>
          <p class="text-sm text-slate-700">📍 ${escapeHtml(jobPlaces(job.location).join(', ') || 'United Kingdom')}</p>
          <p class="mt-3 whitespace-pre-line break-words text-sm leading-6 text-slate-700">${escapeHtml(text || 'No description available.')}</p>
          ${/(…|\.\.\.)$/.test(text) && applyUrl ? '<p class="mt-3 text-xs text-slate-500">This is the start of the advert. Press Apply to read all of it.</p>' : ''}
          ${applyUrl ? `<a href="${escapeHtml(applyUrl)}" data-apply-job="${escapeHtml(job.id || '')}" target="_blank" rel="noopener noreferrer" class="mt-4 block rounded-xl bg-emerald-600 px-4 py-3 text-center text-sm font-bold text-white hover:bg-emerald-700">Apply Now <span aria-hidden="true">→</span></a>` : ''}
          <div class="mt-3 text-center">${
            reportedJobs.has(job.id)
              ? '<p class="py-2 text-sm text-slate-600">You reported this job. Thank you.</p>'
              : '<button type="button" data-report-job class="rounded-lg px-3 py-2 text-sm font-semibold text-slate-600 underline underline-offset-4 hover:text-slate-900">Report this job</button>'
          }</div>
        </div>`;
  document.querySelector('#jobDetailsBody [data-report-job]')?.addEventListener('click', () => openReportForm(job));
  // Same tags as on the card (sponsor, clearance, pay), minus the place, which is written in full.
  const tags = card.querySelector('.job-tags').cloneNode(true);
  tags.querySelector('.place-tag')?.remove();
  tags.querySelectorAll('.tip-open').forEach((el) => el.classList.remove('tip-open'));
  document.getElementById('jobDetailsTags').append(tags);
  const dialog = document.getElementById('jobDetailsDialog');
  dialog.showModal();
  dialog.scrollTop = 0;
}
// "Report this job": saved for the Team Portal's "Reported jobs" page, and emailed to the
// site owner through the same form service as the Contact page.
const REPORT_REASONS = [
  'The job is closed',
  'The link does not work',
  'The company does not sponsor visas',
  'It is not a tech job',
  'Something else',
];
const reportedJobs = new Set(); // ids reported since the page was opened

function openReportForm(job) {
  const body = document.getElementById('jobDetailsBody');
  body.innerHTML = `
        <form class="p-5 sm:p-6">
          <div class="flex items-start justify-between gap-3">
            <div class="min-w-0">
              <h3 id="jobDetailsTitle" tabindex="-1" class="text-lg font-extrabold leading-6 text-slate-900 focus:outline-none">What is wrong with this job?</h3>
              <p class="mt-1 break-words text-sm text-slate-600">${escapeHtml(job.title || 'Untitled role')}, ${escapeHtml(job.company || 'Unknown company')}</p>
            </div>
            <button type="button" data-news-close class="grid h-9 w-9 shrink-0 place-items-center rounded-xl border border-slate-200 text-slate-600 hover:bg-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500" aria-label="Close">✕</button>
          </div>
          <fieldset class="mt-4 space-y-2">
            <legend class="sr-only">Reason</legend>
            ${REPORT_REASONS.map(
              (reason) => `
              <label class="flex cursor-pointer items-center gap-3 rounded-xl border border-slate-200 px-3 py-2.5 text-sm text-slate-700 hover:bg-slate-50">
                <input type="radio" name="reason" value="${reason}" required class="h-4 w-4 shrink-0 accent-emerald-600">${reason}
              </label>`,
            ).join('')}
          </fieldset>
          <textarea name="note" rows="2" maxlength="1000" aria-label="Anything to add? Optional" placeholder="Anything to add? (optional)" class="mt-3 w-full rounded-xl border border-slate-300 px-3 py-2 text-base outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-100 sm:text-sm"></textarea>
          <p data-report-error role="alert" class="mt-2 hidden rounded-xl bg-red-50 p-3 text-sm text-red-800"></p>
          <button type="submit" class="mt-3 w-full rounded-xl bg-emerald-600 px-4 py-3 text-sm font-bold text-white hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-60">Send report</button>
          <p class="mt-2 text-center text-xs text-slate-500">Your name and email are not sent.</p>
        </form>`;
  document.getElementById('jobDetailsDialog').scrollTop = 0;
  document.getElementById('jobDetailsTitle').focus();
  const form = body.querySelector('form');
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    sendReport(job, form);
  });
}

async function saveReport(job, reason, note) {
  const { error } = await supabaseClient.rpc('report_job', {
    p_job_id: String(job.id),
    p_reason: reason,
    p_note: note,
  });
  if (error) throw error;
}

async function emailReport(job, reason, note) {
  const response = await fetch('https://api.web3forms.com/submit', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      access_key: 'd626edd0-1626-48f0-b19f-d5d4f8898fe2',
      from_name: 'UK IT Jobs Website',
      subject: `Job reported: ${reason}`,
      reason,
      job: job.title || 'Untitled role',
      company: job.company || 'Unknown company',
      location: jobPlaces(job.location).join(', '),
      note: note || 'None',
      job_on_site: `${window.location.origin}${window.location.pathname}?job=${encodeURIComponent(job.id)}`,
      advert_link: job.apply_url || 'None',
    }),
  });
  const result = await response.json();
  if (!response.ok || !result.success) throw new Error(result.message || 'Not sent');
}

async function sendReport(job, form) {
  const button = form.querySelector('[type="submit"]');
  const errorBox = form.querySelector('[data-report-error]');
  const reason = form.elements.reason.value;
  errorBox.classList.add('hidden');
  button.disabled = true;
  button.textContent = 'Sending…';
  try {
    const note = form.elements.note.value.trim();
    const sent = await Promise.allSettled([saveReport(job, reason, note), emailReport(job, reason, note)]);
    sent.filter((result) => result.status === 'rejected').forEach((result) => console.error('Report:', result.reason));
    // One of the two is enough for the report to reach the team.
    if (sent.every((result) => result.status === 'rejected')) throw new Error('Not saved or emailed');
    reportedJobs.add(job.id);
    if (!form.isConnected) return; // the box was closed or shows another job now
    form.innerHTML = `
          <div class="py-6 text-center" role="status">
            <p class="text-lg font-extrabold text-slate-900">Thank you</p>
            <p class="mt-1 text-sm text-slate-600">We got your report and will check this job.</p>
            <button type="button" data-news-close class="mt-5 rounded-xl bg-emerald-600 px-6 py-2.5 text-sm font-bold text-white hover:bg-emerald-700">Close</button>
          </div>`;
    form.querySelector('[data-news-close]').focus();
  } catch (error) {
    console.error('Report not sent:', error);
    errorBox.textContent = 'Your report could not be sent. Please try again in a moment.';
    errorBox.classList.remove('hidden');
    button.disabled = false;
    button.textContent = 'Send report';
  }
}

// Only the Details button opens the box; a click elsewhere on the card does nothing.
['jobList', 'sharedJob'].forEach((id) =>
  document.getElementById(id).addEventListener('click', (event) => {
    const button = event.target.closest('[data-job-details]');
    if (button) openJobDetails(button.closest('article[data-job-id]'));
  }),
);

// Counts Apply presses for the team's dashboard: once per job per visit, with no name or email.
// The advert opens as normal even if counting fails. auxclick = opened with the middle mouse button.
const countedApplies = new Set();
['click', 'auxclick'].forEach((type) =>
  document.addEventListener(type, async (event) => {
    const id = event.button < 2 && event.target.closest?.('[data-apply-job]')?.dataset.applyJob;
    if (!id || countedApplies.has(id)) return;
    countedApplies.add(id);
    const { error } = await supabaseClient.rpc('count_apply_click', { p_job_id: id });
    if (error) console.warn('Apply press not counted:', error.message);
  }),
);

// Starts a new search in the database for the current search box and chip.
let searchDebounceTimer = null;
function runSearch(delay = 0) {
  hideSavedJobs(); // a new search always shows its results
  clearTimeout(searchDebounceTimer);
  searchDebounceTimer = setTimeout(() => fetchJobs(false), delay);
}

const CHIP_BASE = 'filter-chip shrink-0 whitespace-nowrap px-3 py-1.5 rounded-full border font-medium transition';
const CHIP_ACTIVE = CHIP_BASE + ' active-chip border-emerald-600 bg-emerald-600 text-white';
const CHIP_IDLE = CHIP_BASE + ' border-slate-200 bg-white text-slate-700 hover:bg-slate-100';

function applyChipFilter(filterType, chip) {
  activeFilter = filterType;
  const selected = chip || (window.event && window.event.currentTarget);

  // Reset every chip, then mark the chosen one. The active chip has no
  // hover colour, because on phones and iPads the hover colour sticks
  // after a tap and hid the white text.
  const roleSelect = document.getElementById('roleSelect');
  if (roleSelect) roleSelect.value = filterType;
  document.querySelectorAll('.filter-chip').forEach((btn) => {
    btn.className = btn === selected ? CHIP_ACTIVE : CHIP_IDLE;
    btn.setAttribute('aria-pressed', btn === selected ? 'true' : 'false');
  });

  runSearch();
}

// "Others" under Popular Locations = jobs outside the cities listed there.
const POPULAR_CITIES = ['London', 'Manchester', 'Birmingham', 'Bristol', 'Edinburgh'];
// No hover colour on these: on phones and iPads it sticks after a tap.
const CITY_IDLE = 'text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded border border-emerald-100';
const CITY_ACTIVE = 'city-active text-white font-semibold bg-emerald-600 px-2 py-0.5 rounded border border-emerald-600';

// Fill in the picked location (a city in the search box, or "Others").
function markCityButtons() {
  document.querySelectorAll('[data-city]').forEach((btn) => {
    const city = btn.dataset.city;
    const on = city === 'others' ? otherLocationsOnly : city === pickedCity;
    btn.className = on ? CITY_ACTIVE : CITY_IDLE;
    btn.setAttribute('aria-pressed', String(on));
  });
}

function setOtherLocations(on) {
  otherLocationsOnly = on;
  markCityButtons();
}

// Posted drop-down (one beside search on wide screens, one beside roles on phones).
let postedWithinDays = 0;
function applyPostedFilter(days) {
  postedWithinDays = Number(days) || 0;
  const label =
    { 0: 'Any time', 1: 'Last 24 hours', 3: 'Last 3 days', 7: 'Last 7 days', 14: 'Last 14 days' }[postedWithinDays] ||
    'Any time';
  document.querySelectorAll('.posted-label').forEach((el) => {
    el.textContent = label;
  });
  document
    .querySelectorAll('.posted-menu [data-days]')
    .forEach((b) => b.setAttribute('aria-selected', String(Number(b.dataset.days) === postedWithinDays)));
  runSearch();
}

// "Clear search and filters" on the no-results card.
function clearAllFilters() {
  document.getElementById('searchInput').value = '';
  pickedCity = '';
  setOtherLocations(false);
  applyPostedFilter(0);
  applyChipFilter('all', document.querySelector(".filter-chip[data-chip='all']"));
}

// Small Posted menu: opens under its button, same width as the button.
function closePostedMenus() {
  document.querySelectorAll('.posted-dd.open').forEach((dd) => {
    dd.classList.remove('open');
    dd.querySelector('.posted-btn').setAttribute('aria-expanded', 'false');
  });
}
function togglePostedMenu(event, button) {
  event.stopPropagation();
  const dd = button.closest('.posted-dd');
  const willOpen = !dd.classList.contains('open');
  closePostedMenus();
  if (willOpen) {
    dd.classList.add('open');
    button.setAttribute('aria-expanded', 'true');
  }
}
function pickPosted(event, days) {
  event.stopPropagation();
  closePostedMenus();
  applyPostedFilter(days);
}
document.addEventListener('click', closePostedMenus);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closePostedMenus();
});

function applyCityFilter(cityName) {
  if (cityName === 'others') {
    pickedCity = '';
    setOtherLocations(!otherLocationsOnly);
  } else {
    pickedCity = pickedCity === cityName ? '' : cityName; // tap again to clear
    setOtherLocations(false);
  }
  runSearch();
}

document.getElementById('searchInput').addEventListener('input', () => {
  runSearch(350);
});

async function copySiteLink() {
  const siteUrl = 'https://ukitjobs.co.uk/';
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(siteUrl);
    } else {
      const temporaryInput = document.createElement('textarea');
      temporaryInput.value = siteUrl;
      temporaryInput.style.position = 'fixed';
      temporaryInput.style.opacity = '0';
      document.body.appendChild(temporaryInput);
      temporaryInput.select();
      document.execCommand('copy');
      temporaryInput.remove();
    }
    const copyButtons = document.querySelectorAll('.copy-link-feedback');
    copyButtons.forEach((button) => {
      const original = button.textContent;
      button.textContent = 'Copied! ✓';
      setTimeout(() => (button.textContent = original), 2000);
    });
  } catch (error) {
    console.error('Could not copy website link:', error);
    alert('Unable to copy the link. Please copy it from the address bar.');
  }
}
// Automatically close the previous dropdown when another opens
function setupDropdownBehaviour() {
  const navigationGroups = [
    document.querySelector('nav[aria-label="Main navigation"]'),
    document.getElementById('mobileNavigation'),
  ].filter(Boolean);

  navigationGroups.forEach((group) => {
    const dropdowns = group.querySelectorAll('details');

    dropdowns.forEach((dropdown) => {
      dropdown.addEventListener('toggle', () => {
        if (!dropdown.open) return;

        dropdowns.forEach((other) => {
          if (other !== dropdown && other.open) {
            other.open = false;
          }
        });
      });
    });
  });

  // Close a dropdown when clicking anywhere outside it (including other menu
  // buttons such as Saved or Contact), or on one of its own links/buttons.
  document.addEventListener('click', (event) => {
    navigationGroups.forEach((group) => {
      group.querySelectorAll('details[open]').forEach((dropdown) => {
        const clickedInside = dropdown.contains(event.target);
        const clickedSummary =
          event.target.closest('summary') && dropdown.querySelector('summary').contains(event.target);
        const clickedItem = clickedInside && !clickedSummary && event.target.closest('a, button');
        if (!clickedInside || clickedItem) {
          dropdown.open = false;
        }
      });
    });
  });

  // Close dropdowns using Escape
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      navigationGroups.forEach((group) => {
        group.querySelectorAll('details[open]').forEach((dropdown) => {
          dropdown.open = false;
        });
      });
    }
  });
}

setupDropdownBehaviour();

// ===== Google-only authentication =====
function showAuthMessage(message, isError = false) {
  const element = document.getElementById('loginPageMessage');
  if (!element) return;
  element.textContent = message;
  element.className = `mt-4 text-center text-sm ${isError ? 'text-red-600' : 'text-emerald-700'}`;
}

async function signInWithGoogle() {
  const button = document.getElementById('googleLoginButton');
  const buttonText = document.getElementById('googleLoginButtonText');
  button.disabled = true;
  buttonText.textContent = 'Connecting to Google...';
  showAuthMessage('Redirecting to Google sign-in...');

  try {
    const { error } = await supabaseClient.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo: window.location.origin + window.location.pathname,
      },
    });
    if (error) throw error;
  } catch (error) {
    showAuthMessage(error.message || 'Google sign-in failed. Please try again.', true);
    button.disabled = false;
    buttonText.textContent = 'Continue with Google';
  }
}

// Back from the Google page: the browser can show this page as it was left, with the button still off.
window.addEventListener('pageshow', (event) => {
  if (!event.persisted) return;
  document.getElementById('googleLoginButton').disabled = false;
  document.getElementById('googleLoginButtonText').textContent = 'Continue with Google';
  showAuthMessage('');
});

let shownForUser = null;
function updateAuthUI(user) {
  const loginPage = document.getElementById('loginPage');
  const appContent = document.getElementById('appContent');
  const button = document.getElementById('authButton');
  const text = document.getElementById('authButtonText');

  document.documentElement.classList.remove('checking');
  if (user && user.id === shownForUser) return; // same person came back to the tab: leave the page as it is
  shownForUser = user ? user.id : null;
  if (user) {
    loginPage.classList.add('hidden');
    appContent.classList.remove('hidden');
    const displayName = user.email ? user.email.split('@')[0] : 'Account';
    if (text) text.textContent = displayName;
    const avatar = document.getElementById('authAvatar');
    if (avatar) avatar.textContent = displayName.slice(0, 1).toUpperCase();
    const mobileText = document.getElementById('mobileAuthButtonText');
    if (mobileText) mobileText.textContent = displayName;
    const emailLabel = document.getElementById('accountEmailLabel');
    if (emailLabel) emailLabel.textContent = user.email || 'Signed in';
    const mobileEmailLabel = document.getElementById('mobileAccountEmailLabel');
    if (mobileEmailLabel) mobileEmailLabel.textContent = user.email || 'Signed in';
    setSavedJobsUser(user);
    fetchJobs();
    showSharedJob();
    openLinkedSection();
    loadNews();
    showPromo(user);
    checkTeamMember(user);
  } else {
    showTeamLinks(null);
    document.querySelectorAll('dialog[open]').forEach((box) => box.close());
    appContent.classList.add('hidden');
    loginPage.classList.remove('hidden');
    if (text) text.textContent = 'Account';
    const mobileText = document.getElementById('mobileAuthButtonText');
    if (mobileText) mobileText.textContent = 'Account';
    allJobs = [];
    setSavedJobsUser(null);
    sessionStorage.removeItem(PROMO_KEY);
  }
}

// Team members (Super Admin, Admin, Editor) get a Team Portal button.
// Same site and same Supabase session, so no second sign-in.
function showTeamLinks(role) {
  const label = { super_admin: 'Super Admin', admin: 'Admin', editor: 'Editor' }[role];
  document.querySelectorAll('[data-team-only]').forEach((el) => {
    el.classList.toggle('hidden', !label);
    el.classList.toggle('flex', !!label);
  });
  document.querySelectorAll('[data-team-role]').forEach((el) => {
    el.textContent = label || '';
  });
}

async function checkTeamMember(user) {
  try {
    const { data } = await supabaseClient.from('admin_users').select('role').eq('user_id', user.id).maybeSingle();
    showTeamLinks(data?.role || null);
  } catch (e) {
    showTeamLinks(null);
  }
}

function toggleTheme() {
  const dark = document.documentElement.classList.toggle('dark');
  try {
    localStorage.setItem('ukit_theme', dark ? 'dark' : 'light');
  } catch (e) {}
}

async function signOutUser() {
  const { error } = await supabaseClient.auth.signOut();
  if (error) {
    alert('Could not sign out: ' + error.message);
    return;
  }
  updateAuthUI(null);
}

// Shared job links look like ?job=<job id>. Remember the id now, because
// signing in with Google reloads the page without it.
const SHARED_JOB_KEY = 'ukit_shared_job';
(function rememberSharedJob() {
  const params = new URLSearchParams(window.location.search);
  const ref = params.get('job');
  if (!ref) return;
  try {
    sessionStorage.setItem(SHARED_JOB_KEY, ref);
  } catch (e) {}
  params.delete('job');
  const rest = params.toString();
  history.replaceState(null, '', window.location.pathname + (rest ? '?' + rest : '') + window.location.hash);
})();

async function showSharedJob() {
  let ref = null;
  try {
    ref = sessionStorage.getItem(SHARED_JOB_KEY);
    sessionStorage.removeItem(SHARED_JOB_KEY);
  } catch (e) {}
  const box = document.getElementById('sharedJob');
  if (!ref || !box) return;
  let query = supabaseClient.from('jobs').select('*').limit(1);
  // Older links used the job title instead of the id.
  query = /^[0-9a-f-]{36}$/i.test(ref) ? query.eq('id', ref) : query.ilike('title', `%${cleanSearchTerm(ref)}%`);
  const { data, error } = await query;
  const job = data && data[0];
  if (error) {
    // Not sure if the job is still open, so do not call it closed. "Try again" looks for it once more.
    console.error('Shared job:', error);
    try {
      sessionStorage.setItem(SHARED_JOB_KEY, ref);
    } catch (e) {}
  }
  sharedJobShown = job || null;
  drawSharedJob(box, job, !!error);
  box.classList.remove('hidden');
  box.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

let sharedJobShown = null;
function drawSharedJob(box, job, failed = false) {
  const message = job
    ? 'A friend shared this job with you'
    : failed
      ? 'Could not load the shared job. Please check your internet connection.'
      : 'Sorry, the job you were sent has closed. Here are other visa sponsor jobs.';
  box.innerHTML = `
        <div class="shared-job-box mb-5 rounded-2xl border-2 border-emerald-500 bg-emerald-50 p-3 sm:p-4">
          <div class="mb-3 flex items-center justify-between gap-3">
            <p class="text-sm font-semibold text-emerald-800">${message}</p>
            <button type="button" onclick="closeSharedJob()" aria-label="Close" class="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-emerald-800"><svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg></button>
          </div>
          ${job ? `<div class="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">${jobCardHtml(job)}</div>` : ''}
          ${failed ? '<button type="button" onclick="showSharedJob()" class="rounded-xl bg-emerald-600 px-4 py-2 text-sm font-bold text-white hover:bg-emerald-700">Try again</button>' : ''}
        </div>`;
}

// Links such as ./#saved or ./#locations (used on the "page not found" page).
// The page is hidden until sign-in is checked, so the browser can't jump there itself.
function openLinkedSection() {
  const name = window.location.hash.slice(1);
  if (name === 'saved') return showSavedJobs();
  if (!['categories', 'locations', 'jobList'].includes(name)) return;
  document.getElementById(name).scrollIntoView({ behavior: 'smooth', block: name === 'jobList' ? 'start' : 'center' });
}

function closeSharedJob() {
  const box = document.getElementById('sharedJob');
  box.classList.add('hidden');
  box.innerHTML = '';
  sharedJobShown = null;
  try {
    sessionStorage.removeItem(SHARED_JOB_KEY);
  } catch (e) {}
}

async function refreshAuth() {
  const session = await findSession(supabaseClient);
  updateAuthUI(session?.user || null);
}

// Runs once. The listeners must stay here: in refreshAuth they would be added again and again.
async function initialiseAuth() {
  await refreshAuth();
  supabaseClient.auth.onAuthStateChange((event, session) => {
    // The first event only repeats what refreshAuth() found.
    if (session || event === 'SIGNED_OUT') updateAuthUI(session?.user || null);
  });
  // Refresh the UI when the same Supabase session changes in another tab/page.
  window.addEventListener('storage', (event) => {
    if (event.key && event.key.includes('auth-token')) refreshAuth();
  });
}

// Mobile navigation drawer controls
function closeMobileMenu() {
  const menu = document.getElementById('mobileNavigation');
  const toggle = document.getElementById('mobileMenuButton');
  if (menu) menu.classList.add('hidden');
  if (toggle) {
    toggle.setAttribute('aria-expanded', 'false');
    toggle.setAttribute('aria-label', 'Open navigation menu');
    toggle.textContent = '☰';
  }
}

document.getElementById('mobileMenuButton')?.addEventListener('click', () => {
  const menu = document.getElementById('mobileNavigation');
  const toggle = document.getElementById('mobileMenuButton');
  const willOpen = menu.classList.contains('hidden');
  menu.classList.toggle('hidden', !willOpen);
  toggle.setAttribute('aria-expanded', String(willOpen));
  toggle.setAttribute('aria-label', willOpen ? 'Close navigation menu' : 'Open navigation menu');
  toggle.textContent = willOpen ? '✕' : '☰';
});

document.addEventListener('click', (event) => {
  const menu = document.getElementById('mobileNavigation');
  const toggle = document.getElementById('mobileMenuButton');
  if (menu && toggle && !menu.contains(event.target) && !toggle.contains(event.target)) {
    closeMobileMenu();
  }
});

document.querySelectorAll('#mobileNavigation a').forEach((link) => {
  link.addEventListener('click', closeMobileMenu);
});

// Show the live number of jobs on the sign-in card.
async function showLoginJobCount() {
  const element = document.getElementById('loginJobCount');
  if (!element) return;
  const { count, error } = await supabaseClient.from('jobs').select('id', { count: 'exact', head: true });
  if (!error && count) element.textContent = count.toLocaleString('en-GB');
}

// ---- News & Announcements: published posts written in the admin ----
const NEWS_STYLES = {
  Announcement: { pill: 'bg-emerald-100 text-emerald-800', bg: 'from-emerald-700 to-emerald-500', icon: '📣' },
  'Job Updates': { pill: 'bg-sky-100 text-sky-800', bg: 'from-sky-700 to-sky-500', icon: '💼' },
  'Career Advice': { pill: 'bg-amber-100 text-amber-800', bg: 'from-amber-600 to-amber-400', icon: '💡' },
  'Festival Wishes': { pill: 'bg-rose-100 text-rose-800', bg: 'from-rose-600 to-rose-400', icon: '🎉' },
  News: { pill: 'bg-slate-200 text-slate-800', bg: 'from-slate-800 to-slate-600', icon: '📰' },
};
const NEWS_SEEN_KEY = 'ukit_news_seen';
let newsPosts = [];

function newsStyle(category) {
  return NEWS_STYLES[category] || NEWS_STYLES['News'];
}
function newsDate(value) {
  return value ? new Date(value).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
}
function newsVisual(post, size) {
  const style = newsStyle(post.category);
  if (/^https:\/\//i.test(post.image_url || ''))
    return `<img src="${escapeHtml(post.image_url)}" alt="" loading="lazy" class="h-full w-full object-cover">`;
  return `<div class="flex h-full w-full items-center justify-center bg-gradient-to-br ${style.bg} ${size}">${style.icon}</div>`;
}
function newsUnread() {
  const seen = Number(localStorage.getItem(NEWS_SEEN_KEY) || 0);
  return newsPosts.filter((p) => new Date(p.published_at).getTime() > seen).length;
}
function updateNewsBadge() {
  const n = newsUnread();
  ['newsCount', 'mobileNewsCount'].forEach((id) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.textContent = n > 9 ? '9+' : n;
    el.classList.toggle('hidden', n === 0);
  });
}
function renderNewsList() {
  const seen = Number(localStorage.getItem(NEWS_SEEN_KEY) || 0);
  document.getElementById('newsList').innerHTML = newsPosts.length
    ? newsPosts
        .map((post, i) => {
          const st = newsStyle(post.category);
          const isNew = new Date(post.published_at).getTime() > seen;
          return `<li><button type="button" data-news="${i}" class="flex w-full gap-3 rounded-2xl border ${isNew ? 'border-emerald-200 bg-emerald-50/60' : 'border-slate-200 bg-white'} p-3 text-left transition hover:shadow-md">
          <span class="h-16 w-16 shrink-0 overflow-hidden rounded-xl">${newsVisual(post, 'text-3xl')}</span>
          <span class="min-w-0 flex-1">
            <span class="flex items-center gap-2 text-[11px]"><span class="rounded-full px-2 py-0.5 font-bold ${st.pill}">${escapeHtml(post.category || 'News')}</span><span class="text-slate-500">${newsDate(post.published_at)}</span>${isNew ? '<span class="font-bold text-red-600">● New</span>' : ''}</span>
            <span class="mt-1 block font-bold leading-snug text-slate-900">${escapeHtml(post.title)}</span>
            <span class="mt-0.5 line-clamp-2 block text-xs text-slate-600">${escapeHtml(post.content)}</span>
          </span>
        </button></li>`;
        })
        .join('')
    : '<li class="rounded-2xl border border-dashed border-slate-200 p-8 text-center text-sm text-slate-500">No news yet. Check back soon.</li>';
}
function openNewsList() {
  renderNewsList();
  document.getElementById('newsListDialog').showModal();
  if (newsPosts.length) localStorage.setItem(NEWS_SEEN_KEY, String(new Date(newsPosts[0].published_at).getTime()));
  updateNewsBadge();
}
function openNews(index) {
  const post = newsPosts[index];
  if (!post) return;
  const style = newsStyle(post.category);
  document.getElementById('newsDialogBody').innerHTML = `
        <div class="h-44">${newsVisual(post, 'text-7xl')}</div>
        <div class="p-6">
          <div class="flex items-center gap-2 text-xs">
            <span class="rounded-full px-2.5 py-0.5 font-bold ${style.pill}">${escapeHtml(post.category || 'News')}</span>
            <span class="text-slate-500">${newsDate(post.published_at)}</span>
          </div>
          <h3 class="mt-3 text-2xl font-extrabold text-slate-900">${escapeHtml(post.title)}</h3>
          <p class="mt-3 whitespace-pre-line text-sm leading-relaxed text-slate-700">${escapeHtml(post.content)}</p>
          <div class="mt-6 text-right"><button type="button" data-news-close class="rounded-xl bg-slate-900 px-5 py-2.5 text-sm font-semibold text-white">Close</button></div>
        </div>`;
  document.getElementById('newsDialog').showModal();
}
async function loadNews() {
  const { data, error } = await supabaseClient
    .from('posts')
    .select('id,title,category,content,image_url,published_at')
    .eq('status', 'published')
    .order('published_at', { ascending: false })
    .limit(30);
  if (error) {
    console.warn('News not loaded:', error.message);
    return;
  }
  newsPosts = data || [];
  updateNewsBadge();
}
document.getElementById('newsList').addEventListener('click', (event) => {
  const item = event.target.closest('[data-news]');
  if (item) openNews(Number(item.dataset.news));
});
// Keep the page behind still while a news or job details box is open (iPad and iPhone scroll it otherwise).
let newsLockedAt = null;
function syncNewsScrollLock() {
  const open = ['newsListDialog', 'newsDialog', 'jobDetailsDialog', 'supportDialog'].some((id) => document.getElementById(id).open);
  if (open === (newsLockedAt !== null)) return;
  const style = document.body.style;
  if (open) {
    newsLockedAt = window.scrollY;
    Object.assign(style, { position: 'fixed', top: `-${newsLockedAt}px`, left: '0', right: '0' });
  } else {
    Object.assign(style, { position: '', top: '', left: '', right: '' });
    window.scrollTo({ top: newsLockedAt, behavior: 'instant' });
    newsLockedAt = null;
  }
}
// Closing a pop-up puts the focus ring back on the button that opened it. That helps keyboard users;
// after opening with a mouse or a finger it looks as if the button is still selected, so remove it.
let openedByPointer = false;
document.addEventListener(
  'click',
  (event) => {
    if (!document.querySelector('dialog[open]')) openedByPointer = event.detail > 0;
  },
  true,
);
['newsListDialog', 'newsDialog', 'jobDetailsDialog', 'supportDialog'].forEach((id) => {
  const dialog = document.getElementById(id);
  dialog.addEventListener('close', () => {
    if (openedByPointer && !document.querySelector('dialog[open]')) document.activeElement?.blur();
  });
  new MutationObserver(syncNewsScrollLock).observe(dialog, { attributes: true, attributeFilter: ['open'] });
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog || event.target.closest('[data-news-close], #supportLink')) dialog.close();
  });
});

// ---- Welcome popup promoting the CV tools (once per visit after sign-in) ----
const PROMO_KEY = 'ukit_promo_shown';
function showPromo(user) {
  if (sessionStorage.getItem(PROMO_KEY)) return;
  const dialog = document.getElementById('promoDialog');
  if (!dialog || dialog.open) return;
  sessionStorage.setItem(PROMO_KEY, '1');
  const name = user?.email ? user.email.split('@')[0] : '';
  document.getElementById('promoName').textContent = name ? ', ' + name : '';
  setTimeout(() => {
    if (!dialog.open) dialog.showModal();
  }, 800);
}
document.getElementById('promoDialog').addEventListener('click', (event) => {
  const dialog = document.getElementById('promoDialog');
  if (event.target === dialog || event.target.closest('[data-promo-close]')) dialog.close();
});

showLoginJobCount();
initialiseAuth();

updateSavedCount();

// Support us: an optional gift of any amount on Buy Me a Coffee. Dodo Payments does not allow donations.
// The buttons stay hidden while this is empty.
const SUPPORT_URL = ''; // like 'https://buymeacoffee.com/your-name'
function openSupport() {
  document.getElementById('supportDialog').showModal();
}
if (SUPPORT_URL) {
  document.getElementById('supportLink').href = SUPPORT_URL;
  document.querySelectorAll('[data-support]').forEach((button) => button.classList.replace('hidden', 'flex'));
}
