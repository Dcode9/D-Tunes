'use strict';

const DEFAULT_SUPABASE_URL = 'https://gmwieijbrrztukqpfwkg.supabase.co';
const DEFAULT_FROM = "D'Tunes <tunes@d-verse.in>";
const DEFAULT_REPLY_TO = 'tunes@d-verse.in';
const DEFAULT_APP_URL = 'https://tunes.d-verse.in';
const RESEND_EMAILS_URL = 'https://api.resend.com/emails';
const UNSUBSCRIBE_TOKEN_RE = /^[a-f0-9]{32,128}$/i;

function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function extractFirstName(user) {
  const meta = (user && user.user_metadata) || {};
  const raw = meta.full_name || meta.name || meta.preferred_username || '';
  const trimmed = String(raw).trim();
  if (!trimmed) return '';
  return trimmed.split(/\s+/)[0].slice(0, 40);
}

function getResendApiKey(env = process.env) {
  return String(env.RESEND_API_KEY || env.RESEND_API || '').trim();
}

function getSupabaseConfig(env = process.env) {
  const url = String(env.SUPABASE_URL || env.DVERSE_SUPABASE_URL || DEFAULT_SUPABASE_URL)
    .trim()
    .replace(/\/+$/, '');
  const serviceRoleKey = String(env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  return { url, serviceRoleKey };
}

function buildUnsubscribeUrl(token, env = process.env) {
  const base = String(env.DTUNES_PUBLIC_URL || DEFAULT_APP_URL).trim().replace(/\/+$/, '');
  return `${base}/api/email/unsubscribe?token=${encodeURIComponent(token)}`;
}

function renderWelcomeEmail({ firstName = '', unsubscribeUrl = '', appUrl = DEFAULT_APP_URL } = {}) {
  const cleanAppUrl = String(appUrl || DEFAULT_APP_URL).trim().replace(/\/+$/, '');
  const safeName = firstName ? escapeHtml(firstName) : '';
  const greeting = safeName ? `Welcome to D'Tunes, ${safeName}.` : "Welcome to D'Tunes.";
  const plainGreeting = firstName ? `Welcome to D'Tunes, ${firstName}.` : "Welcome to D'Tunes.";
  const safeAppUrl = escapeHtml(cleanAppUrl);
  const safeAndroidUrl = escapeHtml(`${cleanAppUrl}/android`);
  const safeWindowsUrl = escapeHtml(`${cleanAppUrl}/windows`);
  const safeAboutUrl = escapeHtml(`${cleanAppUrl}/about`);
  const safeLogoUrl = escapeHtml(`${cleanAppUrl}/assets/DTunes_logo.png`);
  const safeHeroUrl = escapeHtml(`${cleanAppUrl}/assets/og-image.png`);
  const safeUnsubUrl = escapeHtml(unsubscribeUrl);

  const subject = "Welcome to D'Tunes — Music, ad-free.";

  const text = [
    plainGreeting,
    '',
    'Music, ad-free. High-quality audio, custom recommendations, and Vibe Mix—crafted with D\'UI across Web, Android, Wear OS, and Windows.',
    '',
    `Open D'Tunes: ${cleanAppUrl}`,
    `Android & Wear OS: ${cleanAppUrl}/android`,
    `Windows App: ${cleanAppUrl}/windows`,
    '',
    'What to try first:',
    '- Ad-free, high-quality audio: Stream uninterrupted with synced lyrics and a dark-first optical interface.',
    '- Vibe Mix & custom recommendations: Personalised mixes tuned to your listening habits and language.',
    '- Every screen, in sync: Import your Spotify and YouTube Music libraries once and pick up seamlessly across devices.',
    '',
    "Hit reply anytime if something feels off or if there's a feature you want next—every reply comes straight to me.",
    '',
    "— Dhairya, creator of D'Tunes (D'Verse)",
    '',
    unsubscribeUrl ? `Unsubscribe from D'Tunes updates: ${unsubscribeUrl}` : '',
  ]
    .filter((line, idx, arr) => !(line === '' && idx === arr.length - 1))
    .join('\n');

  const html = `<!DOCTYPE html>
<html lang="en" xmlns="http://www.w3.org/1999/xhtml">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="X-UA-Compatible" content="IE=edge">
  <meta name="color-scheme" content="dark only">
  <meta name="supported-color-schemes" content="dark only">
  <title>${escapeHtml(subject)}</title>
  <style>
    @import url('https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;500;600;700;800&family=JetBrains+Mono:wght@400;500&display=swap');
    :root { color-scheme: dark only; supported-color-schemes: dark only; }
    html, body { background-color: #000000 !important; color: #ffffff !important; }
    .dui-void { background-color: #000000 !important; background-image: linear-gradient(#000000, #000000) !important; }
    .dui-surface { background-color: #050508 !important; background-image: linear-gradient(#050508, #050508) !important; }
    .dui-card { background-color: #0b0c10 !important; background-image: linear-gradient(#0b0c10, #0b0c10) !important; }
    .dui-white-pill { background-color: #ffffff !important; background-image: linear-gradient(#ffffff, #ffffff) !important; color: #000000 !important; }
    .dui-ghost-pill { background-color: #12141a !important; background-image: linear-gradient(#12141a, #12141a) !important; color: #ffffff !important; }
    u + .body .dui-blend-screen { background: #000000; mix-blend-mode: screen; }
    u + .body .dui-blend-diff { background: #000000; mix-blend-mode: difference; }
    [data-ogsc] .dui-void, [data-ogsb] .dui-void { background-color: #000000 !important; }
    [data-ogsc] .dui-surface, [data-ogsb] .dui-surface { background-color: #050508 !important; }
    [data-ogsc] .dui-card, [data-ogsb] .dui-card { background-color: #0b0c10 !important; }
    @media only screen and (max-width: 600px) {
      .dui-outer { padding: 16px 10px !important; }
      .dui-pad { padding-left: 22px !important; padding-right: 22px !important; }
      .dui-h1 { font-size: 30px !important; line-height: 1.08 !important; }
      .dui-cta-cell { display: block !important; width: 100% !important; padding: 0 0 10px 0 !important; }
      .dui-cta-btn { display: block !important; text-align: center !important; }
      .dui-wm { font-size: 54px !important; }
    }
  </style>
</head>
<body class="body" bgcolor="#000000" style="margin:0;padding:0;background-color:#000000;background-image:linear-gradient(#000000,#000000);color:#ffffff;font-family:'Plus Jakarta Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;-webkit-font-smoothing:antialiased;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;">
    Ad-free, high-quality audio across Web, Android, Wear OS, and Windows.&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;
  </div>

  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="#000000" class="dui-void" style="background-color:#000000;background-image:linear-gradient(#000000,#000000);">
    <tr>
      <td align="center" class="dui-outer" style="padding:36px 16px;">
        <!-- Main D'UI Optical Shell -->
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="#050508" class="dui-surface" style="max-width:600px;background-color:#050508;background-image:linear-gradient(#050508,#050508);border:1px solid #1c1e26;border-radius:24px;overflow:hidden;">

          <!-- Top Bar -->
          <tr>
            <td class="dui-pad dui-surface" bgcolor="#050508" style="padding:24px 36px 18px 36px;background-color:#050508;background-image:radial-gradient(65% 120% at 88% 0%,rgba(120,180,255,0.20) 0%,rgba(5,5,8,0) 70%),linear-gradient(#050508,#050508);">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                <tr>
                  <td align="left" valign="middle">
                    <table role="presentation" cellspacing="0" cellpadding="0" border="0">
                      <tr>
                        <td valign="middle" style="padding-right:10px;">
                          <img src="${safeLogoUrl}" alt="D'Tunes" width="32" height="32" style="display:block;width:32px;height:32px;border-radius:8px;">
                        </td>
                        <td valign="middle" style="font-size:17px;font-weight:700;letter-spacing:-0.02em;color:#ffffff;">
                          D'Tunes
                        </td>
                      </tr>
                    </table>
                  </td>

                </tr>
              </table>
            </td>
          </tr>

          <!-- Optical Hero Artwork (matches tunes.d-verse.in/about) -->
          <tr>
            <td style="padding:0;background-color:#000000;border-top:1px solid #15171e;border-bottom:1px solid #15171e;">
              <a href="${safeAppUrl}" style="display:block;text-decoration:none;">
                <img src="${safeHeroUrl}" alt="D'Tunes — Music, ad-free." width="600" style="display:block;width:100%;max-width:600px;height:auto;border:0;">
              </a>
            </td>
          </tr>

          <!-- Symmetrical Editorial Welcome Block -->
          <tr>
            <td align="center" class="dui-pad dui-surface" bgcolor="#050508" style="padding:36px 36px 28px 36px;background-color:#050508;background-image:radial-gradient(60% 50% at 50% 0%,rgba(143,196,255,0.12) 0%,rgba(5,5,8,0) 75%),linear-gradient(#050508,#050508);">
              <div style="font-family:'JetBrains Mono',ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;letter-spacing:0.16em;text-transform:uppercase;color:#9fd0ff;margin-bottom:14px;">
                WELCOME ABOARD
              </div>
              <h1 class="dui-h1" style="margin:0 0 14px 0;font-size:36px;line-height:1.06;font-weight:700;letter-spacing:-0.035em;color:#ffffff;">
                ${greeting}
              </h1>
              <p style="margin:0 auto 28px auto;max-width:440px;font-size:15px;line-height:1.6;color:#9ca0a8;">
                Ad-free, high-quality audio with custom recommendations and Vibe Mix—designed to stay out of the way of your music.
              </p>

              <!-- Pure White Primary Pill + Frosted Glass Ghost Pill (D'UI Signature) -->
              <table role="presentation" cellspacing="0" cellpadding="0" border="0" align="center">
                <tr>
                  <td class="dui-cta-cell" align="center" style="padding:0 6px;">
                    <a href="${safeAppUrl}" class="dui-cta-btn dui-white-pill" style="display:inline-block;padding:13px 26px;background-color:#ffffff;background-image:linear-gradient(#ffffff,#ffffff);color:#000000;font-size:14px;font-weight:600;text-decoration:none;border-radius:999px;letter-spacing:-0.01em;">
                      Open D'Tunes
                    </a>
                  </td>
                  <td class="dui-cta-cell" align="center" style="padding:0 6px;">
                    <a href="${safeAndroidUrl}" class="dui-cta-btn dui-ghost-pill" style="display:inline-block;padding:12px 24px;background-color:#12141a;background-image:linear-gradient(#12141a,#12141a);color:#ffffff;font-size:14px;font-weight:600;text-decoration:none;border-radius:999px;border:1px solid #2b2e3a;letter-spacing:-0.01em;">
                      Get Android App
                    </a>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Symmetrical D'UI Optical Glass Feature Cards -->
          <tr>
            <td class="dui-pad dui-surface" bgcolor="#050508" style="padding:4px 36px 28px 36px;background-color:#050508;background-image:linear-gradient(#050508,#050508);">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="#0b0c10" class="dui-card" style="background-color:#0b0c10;background-image:linear-gradient(#0b0c10,#0b0c10);border:1px solid #1d2029;border-radius:18px;">
                <tr>
                  <td style="padding:20px 24px;border-bottom:1px solid #171922;">
                    <div style="font-family:'JetBrains Mono',ui-monospace,SFMono-Regular,Menlo,monospace;font-size:10px;letter-spacing:0.15em;text-transform:uppercase;color:#9fd0ff;margin-bottom:5px;">
                      01 &middot; LIBRARY
                    </div>
                    <div style="font-size:15px;font-weight:600;color:#ffffff;letter-spacing:-0.015em;margin-bottom:4px;">
                      Bring your Spotify &amp; YouTube Music playlists
                    </div>
                    <div style="font-size:13px;line-height:1.55;color:#8a8d94;">
                      Import your liked songs and playlists from Spotify or YouTube Music in a few taps and keep everything synced in your D'Verse cloud library.
                    </div>
                  </td>
                </tr>
                <tr>
                  <td style="padding:20px 24px;border-bottom:1px solid #171922;">
                    <div style="font-family:'JetBrains Mono',ui-monospace,SFMono-Regular,Menlo,monospace;font-size:10px;letter-spacing:0.15em;text-transform:uppercase;color:#9fd0ff;margin-bottom:5px;">
                      02 &middot; DISCOVERY
                    </div>
                    <div style="font-size:15px;font-weight:600;color:#ffffff;letter-spacing:-0.015em;margin-bottom:4px;">
                      Vibe Mix &amp; daily recommendations
                    </div>
                    <div style="font-size:13px;line-height:1.55;color:#8a8d94;">
                      Smart mixes tuned to your mood, language, and listening history—with synced lyrics built right in.
                    </div>
                  </td>
                </tr>
                <tr>
                  <td style="padding:20px 24px;">
                    <div style="font-family:'JetBrains Mono',ui-monospace,SFMono-Regular,Menlo,monospace;font-size:10px;letter-spacing:0.15em;text-transform:uppercase;color:#9fd0ff;margin-bottom:5px;">
                      03 &middot; ECOSYSTEM
                    </div>
                    <div style="font-size:15px;font-weight:600;color:#ffffff;letter-spacing:-0.015em;margin-bottom:4px;">
                      Web, Android, Wear OS &amp; Windows
                    </div>
                    <div style="font-size:13px;line-height:1.55;color:#8a8d94;">
                      One account across every screen—including Wear OS wrist controls and native Windows downloads.
                    </div>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Personal Founder Note -->
          <tr>
            <td align="center" class="dui-pad dui-surface" bgcolor="#050508" style="padding:4px 36px 26px 36px;background-color:#050508;background-image:linear-gradient(#050508,#050508);">
              <p style="margin:0 auto 10px auto;max-width:440px;font-size:13px;line-height:1.65;color:#9ca0a8;">
                Hit reply anytime if something feels off or if there's a feature you want next—every reply comes straight to my inbox.
              </p>
              <div style="font-size:13px;font-weight:600;color:#ffffff;letter-spacing:-0.01em;">
                — Dhairya, creator of D'Tunes
              </div>
            </td>
          </tr>

          <!-- Signature D'Tunes Optical Watermark & Footer -->
          <tr>
            <td align="center" class="dui-pad dui-void" bgcolor="#000000" style="padding:24px 36px 28px 36px;background-color:#000000;background-image:radial-gradient(70% 80% at 50% 100%,rgba(120,180,255,0.14) 0%,rgba(0,0,0,0) 75%),linear-gradient(#000000,#000000);border-top:1px solid #161820;">
              <div class="dui-wm" style="font-size:74px;line-height:0.92;font-weight:800;letter-spacing:-0.05em;color:#171a22;margin-bottom:18px;user-select:none;">
                D'Tunes
              </div>
              <div style="font-size:13px;line-height:1.8;color:#8a92a3;margin-bottom:12px;">
                <a href="${safeAppUrl}" style="color:#8a92a3;text-decoration:none;margin:0 8px;">Web</a>
                &middot;
                <a href="${safeAndroidUrl}" style="color:#8a92a3;text-decoration:none;margin:0 8px;">Android</a>
                &middot;
                <a href="${safeWindowsUrl}" style="color:#8a92a3;text-decoration:none;margin:0 8px;">Windows</a>
                &middot;
                <a href="${safeAboutUrl}" style="color:#8a92a3;text-decoration:none;margin:0 8px;">About</a>
              </div>
              <div style="font-size:11px;line-height:1.6;color:#525866;">
                Sent to you because you signed in to D'Tunes, part of <a href="https://d-verse.in" style="color:#8a92a3;text-decoration:none;">D'Verse</a>.
                ${safeUnsubUrl ? `<br><a href="${safeUnsubUrl}" style="color:#9fd0ff;text-decoration:underline;">Unsubscribe from D'Tunes updates</a>` : ''}
              </div>
            </td>
          </tr>

        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  return { subject, html, text };
}

function renderUnsubscribePage({ ok, message }) {
  const title = ok ? "Unsubscribed | D'Tunes" : "Invalid Link | D'Tunes";
  const heading = ok ? "You're unsubscribed." : 'We could not process that link.';
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta name="color-scheme" content="dark only">
  <meta name="supported-color-schemes" content="dark only">
  <title>${escapeHtml(title)}</title>
  <style>
    body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#000 radial-gradient(60% 50% at 80% 0%,rgba(120,180,255,.16),transparent 70%);color:#fff;font-family:'Plus Jakarta Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;padding:24px;-webkit-font-smoothing:antialiased;}
    .card{max-width:440px;width:100%;background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.12);box-shadow:inset 0 1px 0 rgba(255,255,255,.1);border-radius:24px;padding:36px 32px;text-align:center;backdrop-filter:blur(24px);}
    h1{margin:0 0 12px;font-size:24px;letter-spacing:-0.03em;color:#fff;}
    p{margin:0 0 26px;font-size:14px;line-height:1.6;color:#9ca0a8;}
    a{display:inline-block;padding:12px 26px;border-radius:999px;background:#fff;color:#000;text-decoration:none;font-size:14px;font-weight:600;}
  </style>
</head>
<body>
  <div class="card">
    <h1>${escapeHtml(heading)}</h1>
    <p>${escapeHtml(message)}</p>
    <a href="${escapeHtml(DEFAULT_APP_URL)}">Back to D'Tunes</a>
  </div>
</body>
</html>`;
}

async function fetchSupabaseUser(accessToken, { supabaseUrl, serviceRoleKey, fetchImpl = fetch }) {
  const res = await fetchImpl(`${supabaseUrl}/auth/v1/user`, {
    method: 'GET',
    headers: {
      apikey: serviceRoleKey,
      Authorization: `Bearer ${accessToken}`,
      Accept: 'application/json',
    },
  });
  if (!res.ok) return null;
  const user = await res.json();
  if (!user || !user.id || !user.email) return null;
  return user;
}

async function supabaseRest(pathAndQuery, { method = 'GET', body, prefer, supabaseUrl, serviceRoleKey, fetchImpl = fetch }) {
  const headers = {
    apikey: serviceRoleKey,
    Authorization: `Bearer ${serviceRoleKey}`,
    Accept: 'application/json',
  };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (prefer) headers.Prefer = prefer;

  const res = await fetchImpl(`${supabaseUrl}/rest/v1/${pathAndQuery}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch (_) {}
  return { ok: res.ok, status: res.status, data: json, raw: text };
}

async function sendWelcomeEmailForToken(accessToken, options = {}) {
  const fetchImpl = options.fetch || fetch;
  const env = options.env || process.env;

  if (!accessToken || typeof accessToken !== 'string') {
    return { ok: false, status: 401, error: 'Missing Authorization bearer token' };
  }

  const resendApiKey = getResendApiKey(env);
  const { url: supabaseUrl, serviceRoleKey } = getSupabaseConfig(env);

  if (!serviceRoleKey) {
    return { ok: false, status: 503, error: 'Supabase service role key is not configured' };
  }
  if (!resendApiKey) {
    return { ok: false, status: 503, error: 'Resend API key is not configured' };
  }

  const user = await fetchSupabaseUser(accessToken, { supabaseUrl, serviceRoleKey, fetchImpl });
  if (!user) {
    return { ok: false, status: 401, error: 'Invalid or expired session token' };
  }

  const userId = user.id;
  const email = String(user.email).trim().toLowerCase();
  const firstName = extractFirstName(user);
  const displayName = String(
    (user.user_metadata && (user.user_metadata.full_name || user.user_metadata.name)) || ''
  ).trim();

  const existingRes = await supabaseRest(
    `dtunes_email_subscriptions?user_id=eq.${encodeURIComponent(userId)}&select=user_id,unsubscribe_token,welcome_email_status,marketing_opt_in`,
    { supabaseUrl, serviceRoleKey, fetchImpl }
  );
  if (!existingRes.ok) {
    return { ok: false, status: 502, error: 'Failed to read email subscription state' };
  }

  let sub = Array.isArray(existingRes.data) ? existingRes.data[0] : null;
  if (sub && (sub.welcome_email_status === 'sent' || sub.welcome_email_status === 'sending')) {
    return { ok: true, status: 200, sent: false, alreadySent: true };
  }

  if (!sub) {
    const insertRes = await supabaseRest('dtunes_email_subscriptions', {
      method: 'POST',
      prefer: 'return=representation',
      body: {
        user_id: userId,
        email,
        display_name: displayName,
        marketing_opt_in: true,
        welcome_email_status: 'sending',
      },
      supabaseUrl,
      serviceRoleKey,
      fetchImpl,
    });
    if (!insertRes.ok) {
      if (insertRes.status === 409) {
        return { ok: true, status: 200, sent: false, alreadySent: true };
      }
      return { ok: false, status: 502, error: 'Failed to create email subscription row' };
    }
    sub = Array.isArray(insertRes.data) ? insertRes.data[0] : insertRes.data;
  } else {
    const patchRes = await supabaseRest(
      `dtunes_email_subscriptions?user_id=eq.${encodeURIComponent(userId)}&welcome_email_status=in.(pending,failed)`,
      {
        method: 'PATCH',
        prefer: 'return=representation',
        body: {
          email,
          display_name: displayName,
          welcome_email_status: 'sending',
          updated_at: new Date().toISOString(),
        },
        supabaseUrl,
        serviceRoleKey,
        fetchImpl,
      }
    );
    if (!patchRes.ok) {
      return { ok: false, status: 502, error: 'Failed to claim welcome email send' };
    }
    const updatedRows = Array.isArray(patchRes.data) ? patchRes.data : [];
    if (updatedRows.length === 0) {
      return { ok: true, status: 200, sent: false, alreadySent: true };
    }
    sub = updatedRows[0];
  }

  const unsubscribeUrl = sub && sub.unsubscribe_token ? buildUnsubscribeUrl(sub.unsubscribe_token, env) : '';
  const { subject, html, text } = renderWelcomeEmail({
    firstName,
    unsubscribeUrl,
    appUrl: String(env.DTUNES_PUBLIC_URL || DEFAULT_APP_URL).trim(),
  });

  const resendHeaders = {
    Authorization: `Bearer ${resendApiKey}`,
    'Content-Type': 'application/json',
  };
  const emailHeaders = {};
  if (unsubscribeUrl) {
    emailHeaders['List-Unsubscribe'] = `<${unsubscribeUrl}>`;
    emailHeaders['List-Unsubscribe-Post'] = 'List-Unsubscribe=One-Click';
  }

  const resendRes = await fetchImpl(RESEND_EMAILS_URL, {
    method: 'POST',
    headers: resendHeaders,
    body: JSON.stringify({
      from: String(env.RESEND_FROM_EMAIL || DEFAULT_FROM).trim(),
      reply_to: String(env.RESEND_REPLY_TO || DEFAULT_REPLY_TO).trim(),
      to: [email],
      subject,
      html,
      text,
      headers: emailHeaders,
    }),
  });

  const resendBodyText = await resendRes.text();
  let resendJson = null;
  try {
    resendJson = resendBodyText ? JSON.parse(resendBodyText) : null;
  } catch (_) {}

  if (!resendRes.ok) {
    const errMsg = (resendJson && (resendJson.message || resendJson.error)) || `Resend HTTP ${resendRes.status}`;
    await supabaseRest(`dtunes_email_subscriptions?user_id=eq.${encodeURIComponent(userId)}`, {
      method: 'PATCH',
      body: {
        welcome_email_status: 'failed',
        last_error: String(errMsg).slice(0, 500),
        updated_at: new Date().toISOString(),
      },
      supabaseUrl,
      serviceRoleKey,
      fetchImpl,
    });
    return { ok: false, status: 502, error: errMsg };
  }

  const providerId = (resendJson && resendJson.id) || null;
  await supabaseRest(`dtunes_email_subscriptions?user_id=eq.${encodeURIComponent(userId)}`, {
    method: 'PATCH',
    body: {
      welcome_email_status: 'sent',
      welcome_email_sent_at: new Date().toISOString(),
      welcome_email_provider_id: providerId,
      last_error: null,
      updated_at: new Date().toISOString(),
    },
    supabaseUrl,
    serviceRoleKey,
    fetchImpl,
  });

  return { ok: true, status: 200, sent: true, id: providerId };
}

async function unsubscribeByToken(token, options = {}) {
  const fetchImpl = options.fetch || fetch;
  const env = options.env || process.env;
  const cleanToken = String(token || '').trim();

  if (!UNSUBSCRIBE_TOKEN_RE.test(cleanToken)) {
    return { ok: false, status: 400, error: 'Invalid unsubscribe token' };
  }

  const { url: supabaseUrl, serviceRoleKey } = getSupabaseConfig(env);
  if (!serviceRoleKey) {
    return { ok: false, status: 503, error: 'Supabase service role key is not configured' };
  }

  const patchRes = await supabaseRest(
    `dtunes_email_subscriptions?unsubscribe_token=eq.${encodeURIComponent(cleanToken)}`,
    {
      method: 'PATCH',
      prefer: 'return=representation',
      body: {
        marketing_opt_in: false,
        updated_at: new Date().toISOString(),
      },
      supabaseUrl,
      serviceRoleKey,
      fetchImpl,
    }
  );

  if (!patchRes.ok) {
    return { ok: false, status: 502, error: 'Failed to update email preferences' };
  }
  const rows = Array.isArray(patchRes.data) ? patchRes.data : [];
  if (rows.length === 0) {
    return { ok: false, status: 404, error: 'Subscription not found' };
  }
  return { ok: true, status: 200, unsubscribed: true };
}

module.exports = {
  renderWelcomeEmail,
  renderUnsubscribePage,
  sendWelcomeEmailForToken,
  unsubscribeByToken,
  extractFirstName,
  buildUnsubscribeUrl,
};
