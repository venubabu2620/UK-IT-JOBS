// Made-up people, jobs and sales for the tests. Nothing here is real.
const ago = (days) => new Date(Date.now() - days * 864e5).toISOString();

const TITLES = ['Python Developer', 'Data Engineer', 'Cloud Architect', 'IT Support Analyst', 'QA Tester', 'Security Analyst'];
const CITIES = ['London', 'Leeds', 'Manchester | York', 'United Kingdom'];
const jobs = Array.from({ length: 60 }, (_, i) => ({
  id: `job-${i}`,
  title: `${TITLES[i % TITLES.length]} ${i}`,
  company: `Example ${i} Ltd`,
  location: CITIES[i % CITIES.length],
  job_description: `Advert number ${i}. Hybrid role.`,
  apply_url: `https://example.com/apply/${i}`,
  created_at: ago(1 + i / 4),
}));

// Adverts with text that tries to break a button or run as code.
const nastyJobs = [
  {
    id: 'nasty-1', title: 'O\'Neil "Lead" &quot; Developer', company: "D'Arcy & Co", location: 'Leeds',
    job_description: '&quot;+(window.HACKED=1)+&quot; <img src=x onerror="window.HACKED=1">',
    apply_url: "https://example.com/a?b='1'&c=2", created_at: ago(0.1),
  },
  {
    id: 'nasty-2', title: '<script>window.HACKED=1</script> Tester', company: '<b>C</b>', location: 'York',
    job_description: 'line one\nline two', apply_url: 'https://example.com/"onmouseover="window.HACKED=1', created_at: ago(0.2),
  },
];

const me = { id: 'u1', email: 'sam@example.com' };
const tables = {
  jobs: [...nastyJobs, ...jobs],
  saved_jobs: [],
  posts: [{ id: 1, title: 'Welcome', category: 'News', content: 'Hello.', status: 'published', published_at: ago(1), created_at: ago(1) }],
  admin_users: [
    { user_id: 'u1', email: 'sam@example.com', role: 'super_admin', created_at: ago(9) },
    { user_id: 'u2', email: 'jo@example.com', role: 'editor', permissions: ['jobs', 'posts'], created_at: ago(2) },
  ],
  employers: [{ id: 1, name: 'Example Ltd', website: 'https://example.com', status: 'active', created_at: ago(3) }],
  admin_activity: [{ id: 1, action: 'job_created', admin_email: 'sam@example.com', details: 'Example', created_at: ago(1) }],
  job_reports: [{ id: 1, job_id: 'job-1', job_title: 'Data Engineer', company: 'Example Ltd', reason: 'Link does not work', note: '', status: 'open', created_at: ago(1) }],
  blocked_jobs: [], cv_plans: [], cv_template_purchases: [],
};
const sales = {
  subscribers: [{ email: 'a@example.com', status: 'active', pro_until: ago(-20), active: true }],
  template_sales: [{ email: 'a@example.com', template_id: 'data-analyst', amount_pence: 499, created_at: ago(2) }],
  pro_payments: [{ amount_pence: 599, paid_at: ago(8) }],
  template_sales_count: 1, template_sales_pence: 499, free_checks_used: 5, free_check_users: 3,
};
const users = [{ id: 'u1', email: 'sam@example.com', full_name: 'Sam', created_at: ago(9), last_sign_in_at: ago(0), email_confirmed_at: ago(9) }];

module.exports = { signedIn: { user: me, tables, sales, users }, signedOut: { user: null, tables, sales, users } };
