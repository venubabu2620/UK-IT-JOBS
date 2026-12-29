// Finds out who is signed in, also on a slow or broken connection.
// Used by the jobs page, AI CV Studio and CV Templates.
// Supabase answers "nobody" when it cannot reach its server to renew the sign-in. Without this file
// people without internet were sent to the sign-in page although they were still signed in.
function connectionBox(title, text, onRetry) {
  document.getElementById('connectionBox')?.remove();
  if (!title) return;
  const dark = document.documentElement.classList.contains('dark');
  const box = document.createElement('div');
  box.id = 'connectionBox';
  box.setAttribute('role', 'status');
  box.style.cssText = `position:fixed;inset:0;z-index:200;display:grid;place-items:center;padding:20px;text-align:center;font-family:Inter,ui-sans-serif,system-ui,sans-serif;background:${dark ? '#0b1220' : '#f8fafc'};color:${dark ? '#e2e8f0' : '#0f172a'}`;
  box.innerHTML = '<div style="max-width:380px"><p style="font-size:20px;font-weight:800;margin:0"></p><p style="font-size:15px;line-height:1.5;margin:10px 0 0"></p></div>';
  const [heading, words] = box.querySelectorAll('p');
  heading.textContent = title;
  words.textContent = text;
  if (onRetry) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = 'Try again';
    button.style.cssText = 'margin-top:18px;border:0;border-radius:12px;padding:12px 22px;font-size:15px;font-weight:700;color:#fff;background:#047857;cursor:pointer';
    button.addEventListener('click', () => {
      button.disabled = true;
      button.textContent = 'Checking…';
      onRetry();
    });
    box.firstChild.append(button);
  }
  document.body.append(box);
}

// The session, or null when the person is really signed out.
async function findSession(client) {
  for (;;) {
    const slow = setTimeout(() => connectionBox('This is taking longer than usual', 'Please check your internet connection.'), 5000);
    const { data, error } = await client.auth.getSession();
    clearTimeout(slow);
    if (data?.session || error?.name !== 'AuthRetryableFetchError') {
      if (error) console.error('Could not retrieve session:', error);
      connectionBox();
      return data?.session || null;
    }
    // Wait for the button, for the internet to come back, or for 20 seconds. Then look again.
    await new Promise((again) => {
      connectionBox('No internet connection', 'You are still signed in. Please check your connection and try again.', again);
      addEventListener('online', again, { once: true });
      setTimeout(again, 20000);
    });
  }
}
