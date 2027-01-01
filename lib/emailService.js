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
  const safeName = firstName ? escapeHtml(firstName) : '';
  const safeAppUrl = escapeHtml(appUrl);
  const safeAndroidUrl = escapeHtml(`${appUrl.replace(/\/+$/, '')}/android`);
  const safeUnsubUrl = unsubscribeUrl ? escapeHtml(unsubscribeUrl) : '';
  const subject = firstName ? `Welcome to D'Tunes, ${firstName}` : "Welcome to D'Tunes";
  const greeting = safeName ? `Welcome to D'Tunes, ${safeName}.` : "Welcome to D'Tunes.";

  const text = [
    firstName ? `Welcome to D'Tunes, ${firstName}.` : "Welcome to D'Tunes.",
    '',
    'High-quality, ad-free audio with Vibe Mix, synced lyrics, and one library across every screen—built to stay out of the way of your music.',
    '',
    `Open D'Tunes: ${appUrl}`,
    `Get Android App: ${appUrl.replace(/\/+$/, '')}/android`,
    '',
    '01 — Import Spotify & YouTube Music',
    "Bring over liked songs and playlists in a few taps and keep them synced in your D'Verse cloud library.",
    '',
    '02 — Vibe Mix & synced lyrics',
    'Daily recommendations tuned to your mood, language, and listening habits—with real-time lyrics built in.',
    '',
    '03 — Web, Android, Wear OS & Windows',
    'Pick up where you left off across every screen—including Wear OS wrist controls and native Windows downloads.',
    '',
    "Hit reply anytime if something feels off or if there's a feature you want.",
    "— Dhairya, creator of D'Tunes (D'Verse)",
    '',
    unsubscribeUrl ? `Unsubscribe from D'Tunes updates: ${unsubscribeUrl}` : '',
  ]
    .filter((line, idx, arr) => !(line === '' && idx === arr.length - 1))
    .join('\n');

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="X-UA-Compatible" content="IE=edge">
  <meta name="x-apple-disable-message-reformatting">
  <meta name="color-scheme" content="light dark">
  <meta name="supported-color-schemes" content="light dark">
  <title>${escapeHtml(subject)}</title>
  <style>
    :root {
      color-scheme: light dark;
      supported-color-schemes: light dark;
    }
    html, body {
      margin: 0 !important;
      padding: 0 !important;
      width: 100% !important;
      background-color: #ffffff;
      color: #111111;
      -webkit-text-size-adjust: 100%;
      -ms-text-size-adjust: 100%;
    }
    table, td {
      border-collapse: collapse !important;
    }
    a {
      color: #111111;
    }
    @media (prefers-color-scheme: dark) {
      html, body, .dt-surface {
        background-color: #121212 !important;
        color: #f4f4f5 !important;
      }
      .dt-ink {
        color: #f4f4f5 !important;
      }
      .dt-muted {
        color: #a1a1aa !important;
      }
      .dt-divider {
        border-color: #27272a !important;
      }
      .dt-btn-primary {
        background-color: #ffffff !important;
        color: #111111 !important;
      }
      .dt-btn-secondary {
        background-color: transparent !important;
        border-color: #3f3f46 !important;
        color: #f4f4f5 !important;
      }
      .dt-accent {
        color: #60a5fa !important;
      }
    }
    @media only screen and (max-width: 600px) {
      .dt-wrap {
        padding: 20px 16px 32px 16px !important;
      }
      .dt-h1 {
        font-size: 28px !important;
        line-height: 1.15 !important;
      }
      .dt-btn-cell {
        display: block !important;
        width: 100% !important;
        padding: 0 0 10px 0 !important;
      }
      .dt-btn-primary, .dt-btn-secondary {
        display: block !important;
        text-align: center !important;
      }
    }
  </style>
</head>
<body class="dt-surface" style="margin:0;padding:0;width:100%;background-color:#ffffff;color:#111111;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;-webkit-font-smoothing:antialiased;">
  <div style="display:none;font-size:1px;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;mso-hide:all;">
    High-quality, ad-free audio with Vibe Mix, synced lyrics, and one library across every screen.&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;
  </div>
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" class="dt-surface" style="width:100%;background-color:#ffffff;">
    <tr>
      <td align="center" class="dt-wrap" style="padding:28px 20px 40px 20px;">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="width:100%;max-width:560px;">
          <tr>
            <td style="padding:0 0 28px 0;">
              <span class="dt-ink" style="font-size:26px;font-weight:800;letter-spacing:-0.04em;color:#111111;line-height:1;">D'Tunes</span>
            </td>
          </tr>
          <tr>
            <td style="padding:0 0 8px 0;">
              <span class="dt-accent" style="font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;font-size:11px;font-weight:600;letter-spacing:0.14em;text-transform:uppercase;color:#1d70e8;">WELCOME ABOARD</span>
            </td>
          </tr>
          <tr>
            <td class="dt-h1 dt-ink" style="padding:0 0 14px 0;font-size:32px;line-height:1.14;font-weight:800;letter-spacing:-0.03em;color:#111111;">
              ${greeting}
            </td>
          </tr>
          <tr>
            <td class="dt-muted" style="padding:0 0 26px 0;font-size:16px;line-height:1.6;color:#52525b;">
              High-quality, ad-free audio with Vibe Mix, synced lyrics, and one library across every screen&#8212;built to stay out of the way of your music.
            </td>
          </tr>
          <tr>
            <td style="padding:0 0 32px 0;">
              <table role="presentation" cellspacing="0" cellpadding="0" border="0">
                <tr>
                  <td class="dt-btn-cell" style="padding:0 10px 0 0;">
                    <a href="${safeAppUrl}" class="dt-btn-primary" style="display:inline-block;padding:13px 24px;border-radius:10px;background-color:#111111;color:#ffffff;font-size:15px;font-weight:600;text-decoration:none;letter-spacing:-0.01em;">Open D'Tunes</a>
                  </td>
                  <td class="dt-btn-cell" style="padding:0;">
                    <a href="${safeAndroidUrl}" class="dt-btn-secondary" style="display:inline-block;padding:12px 22px;border-radius:10px;background-color:transparent;border:1px solid #d4d4d8;color:#111111;font-size:15px;font-weight:600;text-decoration:none;letter-spacing:-0.01em;">Get Android App</a>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td class="dt-divider" style="border-top:1px solid #e4e4e7;padding:20px 0;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                <tr>
                  <td width="34" valign="top" class="dt-accent" style="font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;font-size:12px;font-weight:600;color:#1d70e8;padding-top:2px;">01</td>
                  <td valign="top">
                    <div class="dt-ink" style="font-size:15px;font-weight:700;color:#111111;margin:0 0 4px 0;">Import Spotify &amp; YouTube Music</div>
                    <div class="dt-muted" style="font-size:14px;line-height:1.55;color:#52525b;">Bring over liked songs and playlists in a few taps and keep them synced in your D'Verse cloud library.</div>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td class="dt-divider" style="border-top:1px solid #e4e4e7;padding:20px 0;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                <tr>
                  <td width="34" valign="top" class="dt-accent" style="font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;font-size:12px;font-weight:600;color:#1d70e8;padding-top:2px;">02</td>
                  <td valign="top">
                    <div class="dt-ink" style="font-size:15px;font-weight:700;color:#111111;margin:0 0 4px 0;">Vibe Mix &amp; synced lyrics</div>
                    <div class="dt-muted" style="font-size:14px;line-height:1.55;color:#52525b;">Daily recommendations tuned to your mood, language, and listening habits&#8212;with real-time lyrics built in.</div>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td class="dt-divider" style="border-top:1px solid #e4e4e7;border-bottom:1px solid #e4e4e7;padding:20px 0;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                <tr>
                  <td width="34" valign="top" class="dt-accent" style="font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;font-size:12px;font-weight:600;color:#1d70e8;padding-top:2px;">03</td>
                  <td valign="top">
                    <div class="dt-ink" style="font-size:15px;font-weight:700;color:#111111;margin:0 0 4px 0;">Web, Android, Wear OS &amp; Windows</div>
                    <div class="dt-muted" style="font-size:14px;line-height:1.55;color:#52525b;">Pick up where you left off across every screen&#8212;including Wear OS wrist controls and native Windows downloads.</div>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td class="dt-muted" style="padding:26px 0 0 0;font-size:13px;line-height:1.6;color:#71717a;">
              Hit reply anytime if something feels off or if there's a feature you want.<br>
              &#8212; Dhairya, creator of D'Tunes (D'Verse)
              ${safeUnsubUrl ? `<br><br><a href="${safeUnsubUrl}" class="dt-muted" style="color:#71717a;text-decoration:underline;">Unsubscribe from D'Tunes updates</a>` : ''}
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
  <meta name="color-scheme" content="light only">
  <meta name="supported-color-schemes" content="light only">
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

const { renderNewYear2027Email, sendNewYear2027Campaign, renderNewYearBroadcastControlPage,
  renderNewYearBroadcastAuthLoader, authorizeNewYearBroadcast } = require('./newYearCampaign');

module.exports = {
  renderWelcomeEmail,
  renderUnsubscribePage,
  sendWelcomeEmailForToken,
  unsubscribeByToken,
  extractFirstName,
  buildUnsubscribeUrl,
  renderNewYear2027Email,
  sendNewYear2027Campaign,
  renderNewYearBroadcastControlPage,
  renderNewYearBroadcastAuthLoader,
  authorizeNewYearBroadcast,
};
