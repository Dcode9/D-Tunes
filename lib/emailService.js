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
  const safeLogoUrl = escapeHtml(`${cleanAppUrl}/assets/DTunes_logo.png`);
  const safeUnsubUrl = escapeHtml(unsubscribeUrl);

  const subject = "Welcome to D'Tunes — your music, distraction-free";

  const text = [
    plainGreeting,
    '',
    "You're in. D'Tunes is built to keep music fast, personal, and clutter-free across web, Android, Wear OS, and Windows.",
    '',
    `Open D'Tunes: ${cleanAppUrl}`,
    `Android & Wear OS: ${cleanAppUrl}/android`,
    `Windows App: ${cleanAppUrl}/windows`,
    '',
    'Start here:',
    '- Import your playlists: Bring over your YouTube Music library and keep favourites synced in the cloud.',
    '- Every screen, in sync: Pick up right where you left off across web, Android, Wear OS, and Windows.',
    '- Built for focus: Dark-first D\'UI craft with synced lyrics, daily mixes, and zero clutter.',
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
  <meta name="color-scheme" content="dark">
  <meta name="supported-color-schemes" content="dark">
  <title>${escapeHtml(subject)}</title>
  <style>
    :root { color-scheme: dark; supported-color-schemes: dark; }
    @media only screen and (max-width: 600px) {
      .dt-shell { padding: 16px 10px !important; }
      .dt-pad { padding-left: 22px !important; padding-right: 22px !important; }
      .dt-h1 { font-size: 24px !important; line-height: 1.25 !important; }
      .dt-platform-cell { display: block !important; width: 100% !important; padding: 4px 0 !important; }
    }
  </style>
</head>
<body style="margin:0;padding:0;background-color:#050505;color:#f4f4f8;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;-webkit-font-smoothing:antialiased;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;">
    Import your playlists and listen distraction-free across web, Android, Wear OS, and Windows.&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;
  </div>
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#050505;">
    <tr>
      <td align="center" class="dt-shell" style="padding:36px 16px;">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:580px;background-color:#0d0d12;border:1px solid #22222e;border-radius:22px;overflow:hidden;">
          <!-- Top D'UI luminous accent hairline -->
          <tr>
            <td style="height:3px;line-height:3px;font-size:0;background:linear-gradient(90deg,#22d3ee 0%,#818cf8 55%,#c084fc 100%);background-color:#22d3ee;">&nbsp;</td>
          </tr>
          <!-- Hero Header -->
          <tr>
            <td class="dt-pad" style="padding:32px 34px 26px 34px;background:linear-gradient(145deg,#0b1c24 0%,#0d0d12 56%,#151024 100%);border-bottom:1px solid #1e1e2a;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                <tr>
                  <td width="52" valign="middle" style="padding-right:14px;">
                    <img src="${safeLogoUrl}" alt="D'Tunes" width="44" height="44" style="display:block;width:44px;height:44px;border-radius:12px;border:1px solid #2b2b3a;background-color:#111118;">
                  </td>
                  <td valign="middle">
                    <div style="font-size:11px;letter-spacing:0.16em;text-transform:uppercase;color:#22d3ee;font-weight:700;">D'VERSE AUDIO</div>
                    <div style="font-size:13px;color:#9ca3af;margin-top:2px;">D'Tunes Music Player</div>
                  </td>
                </tr>
              </table>
              <h1 class="dt-h1" style="margin:22px 0 10px 0;font-size:28px;line-height:1.2;font-weight:700;letter-spacing:-0.02em;color:#ffffff;">
                ${greeting}
              </h1>
              <p style="margin:0;font-size:15px;line-height:1.6;color:#c8cbd6;">
                You're in. D'Tunes is crafted to keep listening fast, personal, and completely distraction-free—wherever you play.
              </p>
              <table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin-top:24px;">
                <tr>
                  <td align="center" style="border-radius:999px;background-color:#22d3ee;">
                    <a href="${safeAppUrl}" style="display:inline-block;padding:13px 28px;font-size:14px;font-weight:700;color:#050505;text-decoration:none;border-radius:999px;letter-spacing:0.01em;">
                      Launch D'Tunes &rarr;
                    </a>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Feature Highlights -->
          <tr>
            <td class="dt-pad" style="padding:28px 34px 10px 34px;">
              <div style="font-size:11px;letter-spacing:0.14em;text-transform:uppercase;color:#71717a;font-weight:700;margin-bottom:14px;">
                START HERE
              </div>

              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#13131b;border:1px solid #222230;border-radius:16px;">
                <tr>
                  <td style="padding:18px 20px;border-bottom:1px solid #1e1e2b;">
                    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                      <tr>
                        <td width="36" valign="top" style="padding-top:2px;">
                          <div style="width:26px;height:26px;line-height:26px;text-align:center;border-radius:8px;background-color:#0e2a33;border:1px solid #164e63;color:#22d3ee;font-size:12px;font-weight:700;">01</div>
                        </td>
                        <td valign="top">
                          <div style="font-size:14px;font-weight:700;color:#ffffff;margin-bottom:3px;">Bring your library over</div>
                          <div style="font-size:13px;line-height:1.55;color:#a1a1b5;">
                            Use the built-in importer to pull in your YouTube Music playlists and keep your likes synced in the cloud.
                          </div>
                        </td>
                      </tr>
                    </table>
                  </td>
                </tr>
                <tr>
                  <td style="padding:18px 20px;border-bottom:1px solid #1e1e2b;">
                    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                      <tr>
                        <td width="36" valign="top" style="padding-top:2px;">
                          <div style="width:26px;height:26px;line-height:26px;text-align:center;border-radius:8px;background-color:#1e1b38;border:1px solid #3730a3;color:#a5b4fc;font-size:12px;font-weight:700;">02</div>
                        </td>
                        <td valign="top">
                          <div style="font-size:14px;font-weight:700;color:#ffffff;margin-bottom:3px;">Every screen, in sync</div>
                          <div style="font-size:13px;line-height:1.55;color:#a1a1b5;">
                            Move seamlessly between the web player, Android app, Wear OS watch controls, and the Windows app.
                          </div>
                        </td>
                      </tr>
                    </table>
                  </td>
                </tr>
                <tr>
                  <td style="padding:18px 20px;">
                    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                      <tr>
                        <td width="36" valign="top" style="padding-top:2px;">
                          <div style="width:26px;height:26px;line-height:26px;text-align:center;border-radius:8px;background-color:#261636;border:1px solid #581c87;color:#d8b4fe;font-size:12px;font-weight:700;">03</div>
                        </td>
                        <td valign="top">
                          <div style="font-size:14px;font-weight:700;color:#ffffff;margin-bottom:3px;">Built for focus</div>
                          <div style="font-size:13px;line-height:1.55;color:#a1a1b5;">
                            Dark-first D'UI design with synced lyrics, personalised daily mixes, and zero clutter around your queue.
                          </div>
                        </td>
                      </tr>
                    </table>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Platform Quick Links -->
          <tr>
            <td class="dt-pad" style="padding:18px 34px 10px 34px;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                <tr>
                  <td class="dt-platform-cell" width="33%" align="center" style="padding:0 4px 0 0;">
                    <a href="${safeAppUrl}" style="display:block;padding:10px 8px;background-color:#13131b;border:1px solid #232332;border-radius:10px;color:#e4e4ec;font-size:12px;font-weight:600;text-decoration:none;">
                      Web Player
                    </a>
                  </td>
                  <td class="dt-platform-cell" width="34%" align="center" style="padding:0 4px;">
                    <a href="${safeAndroidUrl}" style="display:block;padding:10px 8px;background-color:#13131b;border:1px solid #232332;border-radius:10px;color:#e4e4ec;font-size:12px;font-weight:600;text-decoration:none;">
                      Android &amp; Wear OS
                    </a>
                  </td>
                  <td class="dt-platform-cell" width="33%" align="center" style="padding:0 0 0 4px;">
                    <a href="${safeWindowsUrl}" style="display:block;padding:10px 8px;background-color:#13131b;border:1px solid #232332;border-radius:10px;color:#e4e4ec;font-size:12px;font-weight:600;text-decoration:none;">
                      Windows App
                    </a>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Personal Sign-off -->
          <tr>
            <td class="dt-pad" style="padding:20px 34px 26px 34px;">
              <p style="margin:0 0 8px 0;font-size:14px;line-height:1.65;color:#b4b4c7;">
                Hit reply anytime if something feels off or if there's a feature you want next—every reply comes straight to my inbox.
              </p>
              <p style="margin:0;font-size:14px;font-weight:600;color:#ffffff;">
                — Dhairya, creator of D'Tunes
              </p>
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td class="dt-pad" style="padding:18px 34px 24px 34px;background-color:#09090d;border-top:1px solid #1b1b26;font-size:12px;line-height:1.6;color:#717186;">
              You're receiving this because you signed in to D'Tunes, part of the <a href="https://d-verse.in" style="color:#a1a1b5;text-decoration:none;">D'Verse</a> ecosystem.
              ${safeUnsubUrl ? `<br><a href="${safeUnsubUrl}" style="color:#22d3ee;text-decoration:underline;">Unsubscribe from D'Tunes updates</a>` : ''}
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
  <title>${escapeHtml(title)}</title>
  <style>
    body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#050505;color:#f4f4f8;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;padding:24px;}
    .card{max-width:440px;width:100%;background:#0d0d12;border:1px solid #22222e;border-radius:20px;padding:32px;text-align:center;}
    h1{margin:0 0 12px;font-size:22px;color:#fff;}
    p{margin:0 0 24px;font-size:14px;line-height:1.6;color:#a1a1b5;}
    a{display:inline-block;padding:12px 24px;border-radius:999px;background:#22d3ee;color:#050505;text-decoration:none;font-size:14px;font-weight:700;}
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

  // 1. Check existing subscription record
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

  // 2. Claim send atomically (insert or update to 'sending')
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

  // 3. Send via Resend REST API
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
