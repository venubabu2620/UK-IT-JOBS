/* Cookie choice. Google Analytics and Microsoft Clarity load only after the visitor presses Accept.
   The choice is kept in this browser for 6 months. Any element with data-cookie-settings opens it again. */
(() => {
  const KEY = 'ukit_cookie_choice', SIX_MONTHS = 182 * 864e5;
  const GA = 'G-HHZFJVE5LM', CLARITY = '1009icnskdq';

  function saved() {
    try {
      const c = JSON.parse(localStorage.getItem(KEY));
      return c && Date.now() - c.at < SIX_MONTHS ? c.value : null;
    } catch (e) { return null; }
  }

  function addScript(src) {
    const s = document.createElement('script');
    s.async = true; s.src = src;
    document.head.append(s);
  }

  function startStatistics() {
    window.dataLayer = window.dataLayer || [];
    window.gtag = function () { dataLayer.push(arguments); };
    gtag('consent', 'default', { analytics_storage: 'granted', ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied' });
    gtag('js', new Date());
    gtag('config', GA);
    addScript('https://www.googletagmanager.com/gtag/js?id=' + GA);

    window.clarity = window.clarity || function () { (window.clarity.q = window.clarity.q || []).push(arguments); };
    clarity('consentv2', { ad_Storage: 'denied', analytics_Storage: 'granted' });
    addScript('https://www.clarity.ms/tag/' + CLARITY);
  }

  function removeStatisticsCookies() {
    const domain = location.hostname.replace(/^www\./, '');
    document.cookie.split(';').map(c => c.split('=')[0].trim()).filter(n => /^(_ga|_clck$|_clsk$)/.test(n)).forEach(n => {
      for (const d of ['', '; domain=' + domain, '; domain=.' + domain]) document.cookie = n + '=; path=/; max-age=0' + d;
    });
  }

  function choose(value) {
    const before = saved();
    try { localStorage.setItem(KEY, JSON.stringify({ value, at: Date.now() })); } catch (e) {}
    document.getElementById('cookieChoice')?.remove();
    if (value === 'yes' && before !== 'yes') startStatistics();
    if (value === 'no') {
      removeStatisticsCookies();
      if (before === 'yes') location.reload(); // stops the statistics scripts already running
    }
  }

  function ask() {
    if (document.getElementById('cookieChoice')) return;
    const box = document.createElement('section');
    box.id = 'cookieChoice';
    box.setAttribute('aria-label', 'Cookie choice');
    box.innerHTML = `<style>
      #cookieChoice{position:fixed;z-index:2147483000;right:12px;bottom:12px;width:calc(100% - 24px);max-width:420px;box-sizing:border-box;padding:16px;border:1px solid #e2e8f0;border-radius:16px;background:#fff;color:#334155;box-shadow:0 12px 32px rgba(15,23,42,.22);font:14px/1.5 Inter,ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif}
      #cookieChoice b{color:#0f172a}
      #cookieChoice p{margin:4px 0 12px}
      #cookieChoice a{color:#047857;text-decoration:underline}
      #cookieChoice div{display:flex;gap:10px}
      #cookieChoice button{flex:1;min-height:44px;border:1px solid #047857;border-radius:12px;background:#047857;color:#fff;font:inherit;font-weight:700;cursor:pointer}
      #cookieChoice button:hover{background:#065f46}
      #cookieChoice button:focus-visible{outline:3px solid #6ee7b7;outline-offset:2px}
      html.dark #cookieChoice{background:#111c2e;border-color:#334155;color:#cbd5e1}
      html.dark #cookieChoice b{color:#f1f5f9}
      html.dark #cookieChoice a{color:#34d399}
      /* Room under the page, so the box never hides the last links. Goes away with the box. */
      body{padding-bottom:var(--cookie-room)}
      @media (max-width:1023.98px){#loginPage{padding-bottom:var(--cookie-room)}}
      @media (min-width:1024px){#loginPage>div:first-child{padding-bottom:var(--cookie-room)}}
    </style>
    <b>Can we use statistics cookies?</b>
    <p>Google Analytics and Microsoft Clarity show us how the site is used, including recordings of visits. <a href="/cookies-policy.html">Cookies Policy</a></p>
    <div><button type="button" data-choice="no">Reject</button><button type="button" data-choice="yes">Accept</button></div>`;
    box.addEventListener('click', e => { const v = e.target.dataset?.choice; if (v) choose(v); });
    document.body.append(box);
    const makeRoom = () => document.documentElement.style.setProperty('--cookie-room', box.offsetHeight + 28 + 'px');
    makeRoom();
    if (window.ResizeObserver) new ResizeObserver(makeRoom).observe(box); // the text wraps when the screen turns
  }

  function ready() {
    if (!saved()) ask();
    document.addEventListener('click', e => { if (e.target.closest?.('[data-cookie-settings]')) ask(); });
  }

  if (saved() === 'yes') startStatistics(); else removeStatisticsCookies();
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ready); else ready();
})();
