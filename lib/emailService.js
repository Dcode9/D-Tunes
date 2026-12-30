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
  const greeting = safeName ? `Welcome to D'Tunes, ${safeName}.` : "Welcome to D'Tunes.";
  const plainGreeting = firstName ? `Welcome to D'Tunes, ${firstName}.` : "Welcome to D'Tunes.";
  const safeAppUrl = escapeHtml(appUrl);
  const safeUnsubUrl = escapeHtml(unsubscribeUrl);

  const subject = "Welcome to D'Tunes — your music, distraction-free";

  const text = [
    plainGreeting,
    '',
    "You're in. D'Tunes is built to keep music simple, fast, and yours—across the web, Android, and Wear OS.",
    '',
    `Open D'Tunes: ${appUrl}`,
    '',
    'A few things to try first:',
    '- Bring your playlists over with the built-in importer.',
    '- Listen across web, Android, and Wear OS with synced library and preferences.',
    '- Enjoy a dark-first, clutter-free player designed around your queue.',
    '',
    "Hit reply anytime if something feels off or if there's a feature you want next—every reply goes straight to me.",
    '',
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
  <meta name="color-scheme" content="dark">
  <meta name="supported-color-schemes" content="dark">
  <title>${escapeHtml(subject)}</title>
</head>
<body style="margin:0;padding:0;background-color:#0b0b10;color:#f4f4f8;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;">
    Your music, distraction-free across web, Android, and Wear OS.
  </div>
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#0b0b10;">
    <tr>
      <td align="center" style="padding:32px 16px;">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:580px;background-color:#14141f;border:1px solid #26263a;border-radius:18px;overflow:hidden;">
          <tr>
            <td style="padding:28px 32px 20px 32px;background:linear-gradient(135deg,#1a1730 0%,#14141f 60%,#1d1528 100%);border-bottom:1px solid #26263a;">
              <div style="font-size:12px;letter-spacing:0.14em;text-transform:uppercase;color:#a78bfa;font-weight:600;">D'VERSE AUDIO</div>
              <div style="margin-top:8px;font-size:26px;line-height:1.25;font-weight:700;color:#ffffff;">${greeting}</div>
            </td>
          </tr>
          <tr>
            <td style="padding:28px 32px 12px 32px;font-size:15px;line-height:1.65;color:#d4d4e3;">
              <p style="margin:0 0 20px 0;">
                You're in. D'Tunes is built to keep music simple, fast, and yours—across the web, Android, and Wear OS.
              </p>
              <table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin:0 0 26px 0;">
                <tr>
                  <td align="center" style="border-radius:999px;background-color:#7c3aed;">
                    <a href="${safeAppUrl}" style="display:inline-block;padding:13px 26px;font-size:14px;font-weight:600;color:#ffffff;text-decoration:none;border-radius:999px;">
                      Open D'Tunes &rarr;
                    </a>
                  </td>
                </tr>
              </table>
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#1a1a28;border:1px solid #28283d;border-radius:12px;">
                <tr>
                  <td style="padding:18px 20px;">
                    <div style="font-size:13px;font-weight:600;color:#ffffff;margin-bottom:10px;">Start here</div>
                    <div style="font-size:14px;line-height:1.6;color:#c7c7da;margin-bottom:8px;">
                      <strong style="color:#ffffff;">Bring your library:</strong> Import playlists and keep your favourites synced in the cloud.
                    </div>
                    <div style="font-size:14px;line-height:1.6;color:#c7c7da;margin-bottom:8px;">
                      <strong style="color:#ffffff;">Listen anywhere:</strong> Move seamlessly between web, Android, and Wear OS.
                    </div>
                    <div style="font-size:14px;line-height:1.6;color:#c7c7da;">
                      <strong style="color:#ffffff;">Built for focus:</strong> Dark-first D'UI craft with zero clutter around your queue.
                    </div>
                  </td>
                </tr>
              </table>
              <p style="margin:24px 0 6px 0;font-size:14px;color:#b8b8cf;">
                Hit reply anytime if something feels off or if there's a feature you want next—every reply comes straight to me.
              </p>
              <p style="margin:0 0 8px 0;font-size:14px;color:#ffffff;font-weight:600;">
                — Dhairya, creator of D'Tunes
              </p>
            </td>
          </tr>
          <tr>
            <td style="padding:18px 32px 24px 32px;border-top:1px solid #232336;font-size:12px;line-height:1.6;color:#8a8aa3;">
              You're receiving this because you signed in to D'Tunes (part of D'Verse).
              ${safeUnsubUrl ? `<br><a href="${safeUnsubUrl}" style="color:#a78bfa;text-decoration:underline;">Unsubscribe from D'Tunes updates</a>` : ''}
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
    body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0b0b10;color:#f4f4f8;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;padding:24px;}
    .card{max-width:440px;width:100%;background:#14141f;border:1px solid #26263a;border-radius:18px;padding:32px;text-align:center;}
    h1{margin:0 0 12px;font-size:22px;color:#fff;}
    p{margin:0 0 24px;font-size:14px;line-height:1.6;color:#c7c7da;}
    a{display:inline-block;padding:11px 22px;border-radius:999px;background:#7c3aed;color:#fff;text-decoration:none;font-size:14px;font-weight:600;}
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
      // Handle race condition where another request just inserted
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
