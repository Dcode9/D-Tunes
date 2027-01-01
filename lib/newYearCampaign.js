'use strict';

const DEFAULT_SUPABASE_URL = 'https://gmwieijbrrztukqpfwkg.supabase.co';
const DEFAULT_FROM = "D'Tunes <tunes@d-verse.in>";
const DEFAULT_REPLY_TO = 'tunes@d-verse.in';
const DEFAULT_APP_URL = 'https://tunes.d-verse.in';
const RESEND_EMAILS_URL = 'https://api.resend.com/emails';
const DEFAULT_ADMIN_EMAILS = ['9dhairy@gmail.com'];
const NEW_YEAR_2027_CAMPAIGN_KEY = 'new-year-2027';
const DEFAULT_NEW_YEAR_2027_SCHEDULE_ISO = '2026-12-31T18:30:00.000Z';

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

function buildUnsubscribeUrl(token, env = process.env) {
  const base = String(env.DTUNES_PUBLIC_URL || DEFAULT_APP_URL).trim().replace(/\/+$/, '');
  return `${base}/api/email/unsubscribe?token=${encodeURIComponent(token)}`;
}

function renderNewYear2027Email({ firstName = '', unsubscribeUrl = '', appUrl = DEFAULT_APP_URL } = {}) {
  const safeName = firstName ? escapeHtml(firstName) : '';
  const baseAppUrl = appUrl.replace(/\/+$/, '');
  const newYearUrl = `${baseAppUrl}/new-year.html`;
  const safeAppUrl = escapeHtml(baseAppUrl);
  const safeNewYearUrl = escapeHtml(newYearUrl);
  const safeUnsubUrl = unsubscribeUrl ? escapeHtml(unsubscribeUrl) : '';

  const subject = firstName
    ? `Happy 2027, ${firstName} — your New Year mixes are live`
    : 'Happy 2027 — your New Year mixes are live on D\'Tunes';
  const greeting = safeName ? `Happy 2027, ${safeName}.` : 'Happy 2027.';

  const text = [
    firstName ? `Happy 2027, ${firstName}.` : 'Happy 2027.',
    '',
    "Thanks for listening with D'Tunes. To kick off the year, your New Year 2027 seasonal mixes are live right now—shaped around your listening history and languages.",
    '',
    `Open New Year 2027 Mixes: ${newYearUrl}`,
    `Open D'Tunes: ${baseAppUrl}`,
    '',
    '01 — New Year 2027 & Midnight Countdown',
    'Built around your top tracks and languages for the first day of the year.',
    '',
    '02 — First Light 2027 & Naya Saal Classics',
    'Fresh morning sets alongside timeless regional favorites.',
    '',
    '03 — Dance Floor 2027, Slow Dance & 2027 Anthems',
    'All 7 seasonal mixes are live on Web (top 4 on Android) through 1 Jan.',
    '',
    "Wishing you a great year ahead. Hit reply anytime if there's anything you want to see in D'Tunes this year.",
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
    Your New Year 2027 mixes are live on D'Tunes through 1 Jan — seven curated sets on web, four on Android.&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;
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
              <span class="dt-accent" style="font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;font-size:11px;font-weight:600;letter-spacing:0.14em;text-transform:uppercase;color:#1d70e8;">NEW YEAR 2027</span>
            </td>
          </tr>
          <tr>
            <td class="dt-h1 dt-ink" style="padding:0 0 14px 0;font-size:32px;line-height:1.14;font-weight:800;letter-spacing:-0.03em;color:#111111;">
              ${greeting}
            </td>
          </tr>
          <tr>
            <td class="dt-muted" style="padding:0 0 26px 0;font-size:16px;line-height:1.6;color:#52525b;">
              Thanks for listening with D'Tunes. Your New Year 2027 seasonal mixes are live right now&#8212;shaped around your listening history and languages, available through 1 Jan.
            </td>
          </tr>
          <tr>
            <td style="padding:0 0 32px 0;">
              <table role="presentation" cellspacing="0" cellpadding="0" border="0">
                <tr>
                  <td class="dt-btn-cell" style="padding:0 10px 0 0;">
                    <a href="${safeNewYearUrl}" class="dt-btn-primary" style="display:inline-block;padding:13px 24px;border-radius:10px;background-color:#111111;color:#ffffff;font-size:15px;font-weight:600;text-decoration:none;letter-spacing:-0.01em;">Open New Year 2027 Mixes</a>
                  </td>
                  <td class="dt-btn-cell" style="padding:0;">
                    <a href="${safeAppUrl}" class="dt-btn-secondary" style="display:inline-block;padding:12px 22px;border-radius:10px;background-color:transparent;border:1px solid #d4d4d8;color:#111111;font-size:15px;font-weight:600;text-decoration:none;letter-spacing:-0.01em;">Open D'Tunes</a>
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
                    <div class="dt-ink" style="font-size:15px;font-weight:700;color:#111111;margin:0 0 4px 0;">New Year 2027 &amp; Midnight Countdown</div>
                    <div class="dt-muted" style="font-size:14px;line-height:1.55;color:#52525b;">Personalized around your top tracks and languages to start the year right.</div>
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
                    <div class="dt-ink" style="font-size:15px;font-weight:700;color:#111111;margin:0 0 4px 0;">First Light 2027 &amp; Naya Saal Classics</div>
                    <div class="dt-muted" style="font-size:14px;line-height:1.55;color:#52525b;">Fresh morning sets paired with timeless regional favorites.</div>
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
                    <div class="dt-ink" style="font-size:15px;font-weight:700;color:#111111;margin:0 0 4px 0;">Dance Floor 2027, Slow Dance &amp; 2027 Anthems</div>
                    <div class="dt-muted" style="font-size:14px;line-height:1.55;color:#52525b;">All 7 seasonal mixes on Web, top 4 on Android&#8212;signed-in listeners only, live through 1 Jan.</div>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td class="dt-muted" style="padding:26px 0 0 0;font-size:13px;line-height:1.6;color:#71717a;">
              Wishing you a great year ahead. Hit reply anytime if there's anything you want to see in D'Tunes this year.<br>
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

function getAdminEmails(env = process.env) {
  const raw = String(env.DTUNES_ADMIN_EMAILS || '').trim();
  if (!raw) return DEFAULT_ADMIN_EMAILS;
  return raw.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
}

// Gate for the admin control page. The send path already refuses without a
// valid admin session; the page that drives it must refuse the same way, so the
// page is not readable by anyone who guesses the URL.
async function authorizeNewYearBroadcast(accessToken, options = {}) {
  const fetchImpl = options.fetch || fetch;
  const env = options.env || process.env;
  if (!accessToken || typeof accessToken !== 'string') {
    return { ok: false, status: 401, error: 'Missing Authorization bearer token' };
  }
  const supabaseUrl = String(env.SUPABASE_URL || env.DVERSE_SUPABASE_URL || DEFAULT_SUPABASE_URL).trim().replace(/\/+$/, '');
  const serviceRoleKey = String(env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!serviceRoleKey) {
    return { ok: false, status: 503, error: 'Supabase service role key is not configured' };
  }
  const adminEmails = getAdminEmails(env);
  if (accessToken === serviceRoleKey) {
    return { ok: true, status: 200, email: adminEmails[0] || '' };
  }
  let caller = null;
  try {
    caller = await fetchCallerUser(accessToken, { supabaseUrl, serviceRoleKey, fetchImpl });
  } catch (_) {
    // Fail closed: if the session cannot be verified, the page does not render.
    return { ok: false, status: 401, error: 'Invalid or expired session token' };
  }
  if (!caller) {
    return { ok: false, status: 401, error: 'Invalid or expired session token' };
  }
  const callerEmail = String(caller.email || '').trim().toLowerCase();
  if (!adminEmails.includes(callerEmail)) {
    return { ok: false, status: 403, error: 'Forbidden: admin account required' };
  }
  return { ok: true, status: 200, email: callerEmail };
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
  try { json = text ? JSON.parse(text) : null; } catch (_) {}
  return { ok: res.ok, status: res.status, data: json, raw: text };
}

async function listAllSupabaseUsers({ supabaseUrl, serviceRoleKey, fetchImpl = fetch }) {
  const users = [];
  for (let page = 1; page <= 10; page += 1) {
    const res = await fetchImpl(`${supabaseUrl}/auth/v1/admin/users?page=${page}&per_page=1000`, {
      method: 'GET',
      headers: {
        apikey: serviceRoleKey,
        Authorization: `Bearer ${serviceRoleKey}`,
        Accept: 'application/json',
      },
    });
    if (!res.ok) return { ok: false, status: res.status, users: [] };
    const data = await res.json();
    const batch = Array.isArray(data && data.users) ? data.users : Array.isArray(data) ? data : [];
    users.push(...batch);
    if (batch.length < 1000) break;
  }
  return { ok: true, users };
}

async function fetchCallerUser(accessToken, { supabaseUrl, serviceRoleKey, fetchImpl = fetch }) {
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
  return user && user.id && user.email ? user : null;
}

async function sendNewYear2027Campaign(accessToken, options = {}) {
  const fetchImpl = options.fetch || fetch;
  const env = options.env || process.env;
  const dryRun = Boolean(options.dryRun);
  const testOnly = Boolean(options.testOnly);
  const delayMs = Number.isFinite(options.delayMs) ? Math.max(0, options.delayMs) : 120;
  const rawScheduledAt = options.scheduledAt === undefined ? (testOnly ? '' : DEFAULT_NEW_YEAR_2027_SCHEDULE_ISO) : String(options.scheduledAt || '').trim();
  const scheduledAt = rawScheduledAt && Date.parse(rawScheduledAt) > Date.now() + 60 * 1000 ? rawScheduledAt : '';

  if (!accessToken || typeof accessToken !== 'string') {
    return { ok: false, status: 401, error: 'Missing Authorization bearer token' };
  }

  const resendApiKey = String(env.RESEND_API_KEY || env.RESEND_API || '').trim();
  const supabaseUrl = String(env.SUPABASE_URL || env.DVERSE_SUPABASE_URL || DEFAULT_SUPABASE_URL).trim().replace(/\/+$/, '');
  const serviceRoleKey = String(env.SUPABASE_SERVICE_ROLE_KEY || '').trim();

  if (!serviceRoleKey) {
    return { ok: false, status: 503, error: 'Supabase service role key is not configured' };
  }
  if (!dryRun && !resendApiKey) {
    return { ok: false, status: 503, error: 'Resend API key is not configured' };
  }

  const adminEmails = getAdminEmails(env);
  let callerEmail = '';
  if (accessToken === serviceRoleKey) {
    callerEmail = adminEmails[0] || '9dhairy@gmail.com';
  } else {
    const caller = await fetchCallerUser(accessToken, { supabaseUrl, serviceRoleKey, fetchImpl });
    if (!caller) {
      return { ok: false, status: 401, error: 'Invalid or expired session token' };
    }
    callerEmail = String(caller.email || '').trim().toLowerCase();
    if (!adminEmails.includes(callerEmail)) {
      return { ok: false, status: 403, error: 'Forbidden: admin account required' };
    }
  }

  const usersRes = await listAllSupabaseUsers({ supabaseUrl, serviceRoleKey, fetchImpl });
  if (!usersRes.ok) {
    return { ok: false, status: 502, error: 'Failed to list Supabase users' };
  }

  const [subsRes, sentRes] = await Promise.all([
    supabaseRest('dtunes_email_subscriptions?select=user_id,email,marketing_opt_in,unsubscribe_token', {
      supabaseUrl,
      serviceRoleKey,
      fetchImpl,
    }),
    supabaseRest(`dtunes_email_campaign_sends?campaign_key=eq.${encodeURIComponent(NEW_YEAR_2027_CAMPAIGN_KEY)}&select=user_id,status`, {
      supabaseUrl,
      serviceRoleKey,
      fetchImpl,
    }),
  ]);
  if (!subsRes.ok || !sentRes.ok) {
    return { ok: false, status: 502, error: 'Failed to read email subscription or campaign tables' };
  }

  const subByUser = new Map();
  for (const row of Array.isArray(subsRes.data) ? subsRes.data : []) {
    subByUser.set(row.user_id, row);
  }
  const sentByUser = new Map();
  for (const row of Array.isArray(sentRes.data) ? sentRes.data : []) {
    sentByUser.set(row.user_id, row.status);
  }

  const eligible = [];
  let skippedOptOut = 0;
  let skippedAlreadySent = 0;

  for (const user of usersRes.users) {
    const email = String((user && user.email) || '').trim().toLowerCase();
    if (!user || !user.id || !email) continue;
    if (testOnly && email !== callerEmail) continue;
    const sub = subByUser.get(user.id);
    if (!testOnly && sub && sub.marketing_opt_in === false) {
      skippedOptOut += 1;
      continue;
    }
    const existingStatus = sentByUser.get(user.id);
    if (!testOnly && (existingStatus === 'sent' || existingStatus === 'sending')) {
      skippedAlreadySent += 1;
      continue;
    }
    eligible.push({ user, email, sub });
  }

  if (dryRun) {
    return {
      ok: true,
      status: 200,
      dryRun: true,
      testOnly,
      scheduledAt: scheduledAt || null,
      totalUsers: usersRes.users.length,
      eligibleCount: eligible.length,
      skippedOptOut,
      skippedAlreadySent,
      recipients: eligible.map((item) => item.email),
    };
  }

  const appUrl = String(env.DTUNES_PUBLIC_URL || DEFAULT_APP_URL).trim();
  const from = String(env.RESEND_FROM_EMAIL || DEFAULT_FROM).trim();
  const replyTo = String(env.RESEND_REPLY_TO || DEFAULT_REPLY_TO).trim();
  const sent = [];
  const failed = [];

  for (let i = 0; i < eligible.length; i += 1) {
    const { user, email, sub } = eligible[i];
    if (i > 0 && delayMs > 0) {
      await new Promise((r) => setTimeout(r, delayMs));
    }

    let unsubscribeToken = sub && sub.unsubscribe_token;
    if (!unsubscribeToken && !testOnly) {
      const insSub = await supabaseRest('dtunes_email_subscriptions', {
        method: 'POST',
        prefer: 'return=representation',
        body: {
          user_id: user.id,
          email,
          display_name: String((user.user_metadata && (user.user_metadata.full_name || user.user_metadata.name)) || '').trim(),
          marketing_opt_in: true,
          welcome_email_status: 'pending',
        },
        supabaseUrl,
        serviceRoleKey,
        fetchImpl,
      });
      if (insSub.ok && Array.isArray(insSub.data) && insSub.data[0]) {
        unsubscribeToken = insSub.data[0].unsubscribe_token;
      }
    }

    if (!testOnly) {
      const claimRes = await supabaseRest('dtunes_email_campaign_sends', {
        method: 'POST',
        prefer: 'resolution=merge-duplicates,return=representation',
        body: {
          campaign_key: NEW_YEAR_2027_CAMPAIGN_KEY,
          user_id: user.id,
          email,
          status: 'sending',
          updated_at: new Date().toISOString(),
        },
        supabaseUrl,
        serviceRoleKey,
        fetchImpl,
      });
      if (!claimRes.ok) {
        failed.push({ email, error: 'Failed to claim campaign row' });
        continue;
      }
    }

    const unsubscribeUrl = unsubscribeToken ? buildUnsubscribeUrl(unsubscribeToken, env) : '';
    const { subject, html, text } = renderNewYear2027Email({
      firstName: extractFirstName(user),
      unsubscribeUrl,
      appUrl,
    });

    const emailHeaders = {};
    if (unsubscribeUrl) {
      emailHeaders['List-Unsubscribe'] = `<${unsubscribeUrl}>`;
      emailHeaders['List-Unsubscribe-Post'] = 'List-Unsubscribe=One-Click';
    }

    const resendRes = await fetchImpl(RESEND_EMAILS_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${resendApiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from,
        reply_to: replyTo,
        to: [email],
        subject,
        html,
        text,
        headers: emailHeaders,
        ...(scheduledAt ? { scheduled_at: scheduledAt } : {}),
      }),
    });
    const resendText = await resendRes.text();
    let resendJson = null;
    try { resendJson = resendText ? JSON.parse(resendText) : null; } catch (_) {}

    if (!resendRes.ok) {
      const errMsg = (resendJson && (resendJson.message || resendJson.error)) || `Resend HTTP ${resendRes.status}`;
      failed.push({ email, error: errMsg });
      if (!testOnly) {
        await supabaseRest(
          `dtunes_email_campaign_sends?campaign_key=eq.${encodeURIComponent(NEW_YEAR_2027_CAMPAIGN_KEY)}&user_id=eq.${encodeURIComponent(user.id)}`,
          {
            method: 'PATCH',
            body: { status: 'failed', last_error: String(errMsg).slice(0, 500), updated_at: new Date().toISOString() },
            supabaseUrl,
            serviceRoleKey,
            fetchImpl,
          }
        );
      }
      continue;
    }

    const providerId = (resendJson && resendJson.id) || null;
    sent.push({ email, id: providerId });
    if (!testOnly) {
      await supabaseRest(
        `dtunes_email_campaign_sends?campaign_key=eq.${encodeURIComponent(NEW_YEAR_2027_CAMPAIGN_KEY)}&user_id=eq.${encodeURIComponent(user.id)}`,
        {
          method: 'PATCH',
          body: {
            status: 'sent',
            provider_id: providerId,
            sent_at: new Date().toISOString(),
            last_error: null,
            updated_at: new Date().toISOString(),
          },
          supabaseUrl,
          serviceRoleKey,
          fetchImpl,
        }
      );
    }
  }

  return {
    ok: true,
    status: 200,
    dryRun: false,
    testOnly,
    scheduledAt: scheduledAt || null,
    sentCount: sent.length,
    failedCount: failed.length,
    skippedOptOut,
    skippedAlreadySent,
    sent,
    failed,
  };
}



function renderNewYearBroadcastAuthLoader() {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta name="color-scheme" content="light only">
  <title>Happy 2027 Broadcast · D'Tunes</title>
  <style>
    body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#000;color:#f5f7fa;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;padding:20px;-webkit-font-smoothing:antialiased;}
    .card{max-width:440px;width:100%;background:#0b0d12;border:1px solid #1b1f29;border-radius:22px;padding:28px 24px;box-sizing:border-box;}
    .eyebrow{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;letter-spacing:.14em;text-transform:uppercase;color:#7cc0ff;margin-bottom:8px;}
    h1{margin:0 0 10px;font-size:24px;letter-spacing:-0.03em;}
    p{margin:0 0 20px;font-size:14px;line-height:1.55;color:#9ba3b2;}
    .btn{display:block;width:100%;padding:14px 18px;border-radius:999px;font-size:14px;font-weight:700;cursor:pointer;border:0;margin-bottom:10px;text-align:center;text-decoration:none;box-sizing:border-box;-webkit-appearance:none;appearance:none;}
    .primary{background:#ffffff;color:#050608;}
    .accent{background:#1d70e8;color:#ffffff;}
    .danger{background:#dc2626;color:#ffffff;}
    .secondary{background:#141822;color:#eef2f7;border:1px solid #2c3342;}
    .btn:disabled{opacity:.5;cursor:not-allowed;}
    pre{margin:16px 0 0;padding:12px;background:#050608;border:1px solid #1b1f29;border-radius:12px;font-size:12px;color:#9fd0ff;white-space:pre-wrap;word-break:break-word;max-height:280px;overflow:auto;display:none;}
  </style>
</head>
<body>
  <div class="card">
    <div class="eyebrow">D'Tunes Admin · New Year 2027</div>
    <h1 id="heading">Checking admin session…</h1>
    <p id="msg">Verifying your signed-in D'Tunes account.</p>
    <div id="controls" style="display:none;">
      <button type="button" id="btnTest" class="btn primary">1. Send Instant Test to Me</button>
      <button type="button" id="btnAll" class="btn accent">2. Send Happy 2027 to All Users Now</button>
      <button type="button" id="btnDry" class="btn secondary">Dry Run (Check Count Only)</button>
    </div>
    <a id="authLink" class="btn primary" href="/auth.html?start=1" style="display:none;">Sign In as Admin</a>
    <pre id="out"></pre>
  </div>
  <script>
    (function () {
      var heading = document.getElementById('heading');
      var msg = document.getElementById('msg');
      var controls = document.getElementById('controls');
      var authLink = document.getElementById('authLink');
      var out = document.getElementById('out');
      var btnTest = document.getElementById('btnTest');
      var btnAll = document.getElementById('btnAll');
      var btnDry = document.getElementById('btnDry');
      var activeToken = '';
      var armedAll = false;

      function readToken() {
        var keys = ['dverse_supabase_auth_token', 'dverse_session_cache', 'dverse_auth_tokens', 'sb-gmwieijbrrztukqpfwkg-auth-token'];
        var stores = [localStorage, sessionStorage];
        for (var s = 0; s < stores.length; s++) {
          for (var i = 0; i < keys.length; i++) {
            try {
              var raw = stores[s].getItem(keys[i]);
              if (!raw) continue;
              var obj = JSON.parse(raw);
              if (obj && obj.access_token) return obj.access_token;
              if (obj && obj.currentSession && obj.currentSession.access_token) return obj.currentSession.access_token;
            } catch (_) {}
          }
        }
        return '';
      }

      function showOut(val) {
        out.style.display = 'block';
        out.textContent = typeof val === 'string' ? val : JSON.stringify(val, null, 2);
      }

      function setBusy(busy) {
        btnTest.disabled = busy;
        btnAll.disabled = busy;
        btnDry.disabled = busy;
      }

      function run(query) {
        if (!activeToken) {
          showOut('Missing admin token. Tap Sign In as Admin first.');
          authLink.style.display = 'block';
          return;
        }
        setBusy(true);
        showOut('Sending request…');
        fetch('/api/email/broadcast/new-year-2027' + query, {
          method: 'POST',
          headers: {
            Authorization: 'Bearer ' + activeToken,
            'Content-Type': 'application/json'
          },
          body: '{}'
        })
          .then(function (res) {
            return res.text().then(function (txt) {
              var parsed = txt;
              try { parsed = JSON.parse(txt); } catch (_) {}
              showOut({ httpStatus: res.status, response: parsed });
            });
          })
          .catch(function (err) {
            showOut('Network error: ' + (err && err.message ? err.message : String(err)));
          })
          .finally(function () {
            setBusy(false);
          });
      }

      btnTest.addEventListener('click', function () {
        armedAll = false;
        btnAll.className = 'btn accent';
        btnAll.textContent = '2. Send Happy 2027 to All Users Now';
        run('?testOnly=1&now=1');
      });

      btnAll.addEventListener('click', function () {
        if (!armedAll) {
          armedAll = true;
          btnAll.className = 'btn danger';
          btnAll.textContent = 'Tap Again to Confirm Send to All Users';
          showOut('Ready to send to all opted-in users. Tap the red button again to confirm.');
          return;
        }
        armedAll = false;
        btnAll.className = 'btn accent';
        btnAll.textContent = '2. Send Happy 2027 to All Users Now';
        run('?now=1');
      });

      btnDry.addEventListener('click', function () {
        armedAll = false;
        btnAll.className = 'btn accent';
        btnAll.textContent = '2. Send Happy 2027 to All Users Now';
        run('?dryRun=1&now=1');
      });

      activeToken = readToken();
      if (!activeToken) {
        heading.textContent = 'Admin Sign-In Needed';
        msg.textContent = "Sign in to D'Tunes with your admin account first, then reopen this page.";
        authLink.style.display = 'block';
        return;
      }

      fetch('/api/email/broadcast/new-year-2027', {
        headers: { Authorization: 'Bearer ' + activeToken, Accept: 'text/html' }
      })
        .then(function (res) {
          if (!res.ok) {
            return res.json().catch(function () { return {}; }).then(function (err) {
              heading.textContent = 'Session Expired or Unauthorized';
              msg.textContent = (err && err.error) || ('Unauthorized (' + res.status + '). Sign in again and reopen this page.');
              authLink.style.display = 'block';
            });
          }
          heading.textContent = 'Send Happy 2027 Email';
          msg.textContent = 'Tap 1 to send a test to yourself, or tap 2 (twice to confirm) to send to all opted-in users now.';
          controls.style.display = 'block';
        })
        .catch(function (e) {
          heading.textContent = 'Connection Error';
          msg.textContent = 'Could not verify session: ' + (e && e.message ? e.message : String(e));
          authLink.style.display = 'block';
        });
    })();
  </script>
</body>
</html>`;
}

function renderNewYearBroadcastControlPage(accessToken = '') {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta name="color-scheme" content="light only">
  <title>Happy 2027 Broadcast · D'Tunes</title>
  <style>
    body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#000;color:#f5f7fa;font-family:'Plus Jakarta Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;padding:20px;-webkit-font-smoothing:antialiased;}
    .card{max-width:440px;width:100%;background:#0b0d12;border:1px solid #1b1f29;border-radius:22px;padding:28px 24px;}
    .eyebrow{font-family:'JetBrains Mono',ui-monospace,monospace;font-size:11px;letter-spacing:.16em;text-transform:uppercase;color:#7cc0ff;margin-bottom:8px;}
    h1{margin:0 0 10px;font-size:24px;letter-spacing:-0.03em;}
    p{margin:0 0 20px;font-size:14px;line-height:1.55;color:#9ba3b2;}
    .btn{display:block;width:100%;padding:14px 18px;border-radius:999px;font-size:14px;font-weight:700;cursor:pointer;border:0;margin-bottom:10px;text-align:center;text-decoration:none;box-sizing:border-box;}
    .primary{background:#1d70e8;color:#fff;}
    .secondary{background:#141822;color:#eef2f7;border:1px solid #2c3342;}
    .btn:disabled{opacity:.5;cursor:not-allowed;}
    pre{margin:16px 0 0;padding:12px;background:#050608;border:1px solid #1b1f29;border-radius:12px;font-size:12px;color:#9fd0ff;white-space:pre-wrap;word-break:break-word;max-height:260px;overflow:auto;display:none;}
  </style>
</head>
<body>
  <div class="card">
    <div class="eyebrow">D'Tunes Admin · New Year 2027</div>
    <h1>Send Happy 2027 Email</h1>
    <p>First send an instant test to yourself. Once it looks right in Gmail, tap Send to All Users Now (skips opted-out &amp; already sent).</p>
    <button id="btnTest" class="btn primary">1. Send Instant Test to Me</button>
    <button id="btnSched" class="btn secondary">2. Send Happy 2027 to All Users Now</button>
    <button id="btnDry" class="btn secondary">Dry Run (Check Count Only)</button>
    <a id="btnAuth" class="btn secondary" href="/auth.html?start=1" style="display:none;">Sign In as Admin First</a>
    <pre id="out"></pre>
  </div>
  <script>
    (function () {
      var out = document.getElementById('out');
      var btnSched = document.getElementById('btnSched');
      var btnTest = document.getElementById('btnTest');
      var btnDry = document.getElementById('btnDry');
      var btnAuth = document.getElementById('btnAuth');

      var VERIFIED_TOKEN = ${JSON.stringify(String(accessToken || ''))};

      function readToken() {
        if (VERIFIED_TOKEN) return VERIFIED_TOKEN;
        var keys = ['dverse_session_cache', 'dverse_auth_tokens', 'sb-gmwieijbrrztukqpfwkg-auth-token'];
        for (var i = 0; i < keys.length; i++) {
          try {
            var raw = localStorage.getItem(keys[i]);
            if (!raw) continue;
            var obj = JSON.parse(raw);
            if (obj && obj.access_token) return obj.access_token;
            if (obj && obj.currentSession && obj.currentSession.access_token) return obj.currentSession.access_token;
          } catch (_) {}
        }
        return '';
      }

      function show(msg) {
        out.style.display = 'block';
        out.textContent = typeof msg === 'string' ? msg : JSON.stringify(msg, null, 2);
      }

      async function run(query) {
        var tok = readToken();
        if (!tok) {
          btnAuth.style.display = 'block';
          show('No active admin session found. Sign in with an admin account, then reload this page with your access token.');
          return;
        }
        btnSched.disabled = btnTest.disabled = btnDry.disabled = true;
        show('Working…');
        try {
          var res = await fetch('/api/email/broadcast/new-year-2027' + query, {
            method: 'POST',
            headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' },
            body: '{}'
          });
          var data = await res.json();
          show(data);
        } catch (err) {
          show('Error: ' + (err && err.message ? err.message : String(err)));
        } finally {
          btnSched.disabled = btnTest.disabled = btnDry.disabled = false;
        }
      }

      btnSched.onclick = function () {
        if (!window.confirm("Send the Happy 2027 email to all opted-in D'Tunes users now?")) return;
        run('?now=1');
      };
      btnTest.onclick = function () { run('?testOnly=1&now=1'); };
      btnDry.onclick = function () { run('?dryRun=1&now=1'); };

      if (!readToken()) btnAuth.style.display = 'block';
    })();
  </script>
</body>
</html>`;
}

module.exports = {
  renderNewYear2027Email,
  authorizeNewYearBroadcast,
  sendNewYear2027Campaign,
  NEW_YEAR_2027_CAMPAIGN_KEY,
  renderNewYearBroadcastControlPage,
  renderNewYearBroadcastAuthLoader,
};
