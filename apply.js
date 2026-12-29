// Job pages (job/*.html): anyone can read the job, but "Apply now" asks for a sign-in first,
// with Google or a code by email (email-code.js). After the sign-in the person is back at the same job.
(() => {
  const button = document.querySelector('a[data-apply]');
  if (!button) return;
  const SUPABASE_URL = 'https://mjmbpjulosdywzperdhe.supabase.co';
  const SUPABASE_KEY = 'sb_publishable_voOWFppdSdr1LJPcelmGSQ_74FqLmKK';
  const SESSION = 'sb-mjmbpjulosdywzperdhe-auth-token'; // where Supabase keeps the sign-in, shared with the jobs page

  function signedIn() {
    try { return Boolean(localStorage.getItem(SESSION)); }
    catch (e) { return true; } // this browser cannot keep a sign-in, so do not ask for one again and again
  }

  // Supabase is only loaded when it is needed, so the job pages stay quick.
  let client;
  function supabase() {
    client ||= new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.121.0/dist/umd/supabase.js';
      script.integrity = 'sha384-8iyj9fdzaHyaEbnrpV+/XO7DfQDpyCLUCXjvf8ZUSCdo2V6Tl2aFEkgp+PKsaN+p';
      script.crossOrigin = 'anonymous';
      script.onload = () => resolve(window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY));
      script.onerror = () => { client = null; reject(new Error('not loaded')); };
      document.head.append(script);
    });
    return client;
  }

  const box = document.createElement('dialog');
  box.className = 'sign-in-box';
  box.setAttribute('aria-labelledby', 'signInTitle');
  box.innerHTML = `
    <button type="button" class="close" aria-label="Close">&times;</button>
    <h2 id="signInTitle">Sign in to apply</h2>
    <p>It's free. You come straight back to this job.</p>
    <button type="button" class="google">Continue with Google</button>
    <div class="email" data-clarity-mask="true"></div>
    <p class="small" role="status">We use your email for your account. See the <a href="/privacy-policy.html">Privacy Policy</a>.</p>`;
  document.body.append(box);
  const google = box.querySelector('.google');
  const ready = () => { google.disabled = false; google.textContent = 'Continue with Google'; };

  box.querySelector('.close').onclick = () => box.close();
  box.addEventListener('click', (event) => { if (event.target === box) box.close(); });
  window.addEventListener('pageshow', (event) => { if (event.persisted) ready(); }); // back from the Google page

  google.onclick = async () => {
    google.disabled = true;
    google.textContent = 'Connecting to Google...';
    try {
      const { error } = await (await supabase()).auth.signInWithOAuth({
        provider: 'google',
        options: { redirectTo: location.origin + location.pathname },
      });
      if (error) throw error;
    } catch (e) {
      ready();
      box.querySelector('.small').textContent = 'Could not open the sign-in. Check your internet connection and try again.';
    }
  };

  // Signed in: point at the button.
  function welcome() {
    const note = document.createElement('p');
    note.className = 'signed-in-note';
    note.setAttribute('role', 'status');
    note.textContent = 'You are signed in. Press Apply now to continue.';
    button.after(note);
    button.focus();
  }

  const emailCode = document.createElement('script');
  emailCode.src = '/email-code.js?v=1';
  emailCode.onload = () => emailCodeSignIn(box.querySelector('.email'), supabase, () => { box.close(); welcome(); });
  document.head.append(emailCode);

  // Counts one Apply press for the team's dashboard, with no name or email, as the jobs page does.
  // The advert opens as normal even if counting fails.
  let counted = false;
  function count() {
    if (counted) return;
    counted = true;
    supabase()
      .then((c) => c.rpc('count_apply_click', { p_job_id: location.pathname.split('/').pop().replace('.html', '') }))
      .then(({ error }) => { if (error) console.warn('Apply press not counted:', error.message); })
      .catch(() => {});
  }

  function ask(event) {
    if (signedIn()) return count();
    event.preventDefault();
    if (!box.open) box.showModal();
  }
  button.addEventListener('click', ask);
  button.addEventListener('auxclick', (event) => { if (event.button === 1) ask(event); }); // middle button = new tab

  // Back from Google: keep the sign-in and tidy the address.
  if (/[#&]access_token=/.test(location.hash)) {
    supabase().then((c) => c.auth.getSession()).then(({ data }) => {
      history.replaceState(null, '', location.pathname);
      if (!data.session) return;
      welcome();
    }).catch(() => {});
  } else if (/[?#&]error=/.test(location.search + location.hash)) {
    history.replaceState(null, '', location.pathname); // the person pressed Cancel at Google
  }
})();
