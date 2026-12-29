// Sign in with a code sent by email. It works where Google blocks its own sign-in:
// inside other apps, such as a link opened in LinkedIn or Instagram.
// Used on the sign-in page (home.js) and in the "Sign in to apply" box on the job pages (apply.js).
// getClient returns the Supabase client; done(session) runs once the person is signed in.
function emailCodeSignIn(place, getClient, done = () => {}) {
  if (!document.getElementById('emailCodeStyle')) {
    const style = document.createElement('style');
    style.id = 'emailCodeStyle';
    style.textContent = `
      .email-code{margin-bottom:12px;text-align:left;font-size:14px}
      .email-code [hidden]{display:none!important}
      .email-code .or{display:flex;align-items:center;gap:10px;margin:12px 0;font-size:13px;opacity:.75}
      .email-code .or::before,.email-code .or::after{content:"";flex:1;height:1px;background:currentColor;opacity:.3}
      .email-code label{display:block;font-weight:600}
      .email-code input{width:100%;margin-top:6px;box-sizing:border-box;padding:11px 14px;border:1px solid #94a3b8;border-radius:8px;background:transparent;color:inherit;font:inherit;font-size:16px}
      .email-code input:focus-visible,.email-code button:focus-visible{outline:3px solid #10b981;outline-offset:2px}
      .email-code input[name=code]{text-align:center;font-size:22px;font-weight:700;letter-spacing:.25em}
      .email-code button{width:100%;min-height:44px;margin-top:10px;border:0;border-radius:8px;background:#047857;color:#fff;font:inherit;font-weight:700;cursor:pointer}
      .email-code button:disabled{opacity:.6;cursor:default}
      .email-code .links{display:flex;justify-content:space-between;gap:12px}
      .email-code .links button{width:auto;margin-top:4px;padding:0;background:none;color:inherit;font-size:13px;text-decoration:underline}
      .email-code .say{margin:8px 0 0;font-size:13px;text-align:center}
      .email-code .say:empty{display:none}`;
    document.head.append(style);
  }

  place.classList.add('email-code');
  place.innerHTML = `
    <div class="or">or</div>
    <form class="ask"><label>Your email address
      <input type="email" name="email" autocomplete="email" maxlength="254" required></label>
      <button>Email me a code</button></form>
    <form class="check" hidden><label><span class="sent"></span>
      <input name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9 ]{6,12}" title="The numbers from the email" maxlength="12" required></label>
      <button>Sign in</button>
      <div class="links"><button type="button" class="again">Send a new code</button><button type="button" class="other">Use another email</button></div></form>
    <p class="say" role="status"></p>`;
  const $ = (selector) => place.querySelector(selector);
  const ask = $('.ask'), check = $('.check'), again = $('.again');
  const say = (text) => { $('.say').textContent = text; };
  let email = '';

  function problem(error) {
    if (error?.code === 'otp_expired') return 'This code is wrong or too old. Check the newest email, or send a new code.';
    if (error?.code === 'over_email_send_rate_limit' || error?.status === 429) return 'Too many tries. Wait a minute, then try again.';
    if (error?.code === 'email_address_invalid' || error?.code === 'validation_failed') return 'Check your email address and try again.';
    return 'That did not work. Check your internet connection and try again.';
  }

  // Runs one request with its button off. Returns the answer, or null after telling the person what went wrong.
  async function run(button, wait, request) {
    const text = button.textContent;
    button.disabled = true;
    button.textContent = wait;
    say('');
    try {
      const { data, error } = await request((await getClient()).auth);
      if (error) throw error;
      return data;
    } catch (error) {
      say(problem(error));
      return null;
    } finally {
      button.disabled = false;
      button.textContent = text;
    }
  }

  const send = (button) => run(button, 'Sending...', (auth) => auth.signInWithOtp({ email }));

  ask.addEventListener('submit', async (event) => {
    event.preventDefault();
    email = ask.email.value.trim();
    if (!(await send(ask.querySelector('button')))) return;
    $('.sent').textContent = `Type the code we sent to ${email}`;
    ask.hidden = true;
    check.hidden = false;
    check.code.focus();
    say('No email? Look in your spam folder.');
  });

  again.addEventListener('click', async () => {
    if (await send(again)) say('New code sent. Use the newest email.');
  });

  $('.other').addEventListener('click', () => {
    check.hidden = true;
    check.reset();
    ask.hidden = false;
    ask.email.focus();
    say('');
  });

  check.addEventListener('submit', async (event) => {
    event.preventDefault();
    const token = check.code.value.replace(/\D/g, '');
    const data = await run(check.querySelector('button'), 'Signing in...', (auth) => auth.verifyOtp({ email, token, type: 'email' }));
    if (!data?.session) return;
    $('.other').click(); // ready for the next person if this one signs out
    ask.reset();
    done(data.session);
  });
}
