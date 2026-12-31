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
  const cleanAppUrl = String(appUrl || DEFAULT_APP_URL).trim().replace(/\/+$/, '');
  const safeName = firstName ? escapeHtml(firstName) : '';
  const greeting = safeName ? `Happy 2027, ${safeName}.` : 'Happy 2027.';
  const plainGreeting = firstName ? `Happy 2027, ${firstName}.` : 'Happy 2027.';
  const safeAppUrl = escapeHtml(cleanAppUrl);
  const safeAndroidUrl = escapeHtml(`${cleanAppUrl}/android`);
  const safeWindowsUrl = escapeHtml(`${cleanAppUrl}/windows`);
  const safeAboutUrl = escapeHtml(`${cleanAppUrl}/about`);
  const safeLogoUrl = escapeHtml(`${cleanAppUrl}/assets/DTunes_logo.png`);
  const safeHeroUrl = escapeHtml(`${cleanAppUrl}/dist/new-year-2027/new-year-2027.webp`);
  const safeUnsubUrl = escapeHtml(unsubscribeUrl);

  const subject = "Happy 2027 from D'Tunes — Your New Year mixes are live";

  const text = [
    plainGreeting,
    '',
    "Thank you for listening on D'Tunes in 2026. To ring in the new year, a special New Year 2027 shelf is live right now—built around the music and languages you already love, with zero ads.",
    '',
    `Listen to your 2027 mixes: ${cleanAppUrl}`,
    `Get Android App: ${cleanAppUrl}/android`,
    '',
    "What's waiting inside (7 mixes on Web, 4 on Android — live through 1 Jan):",
    '- New Year 2027 & Midnight Countdown: The last hour, then the first song of 2027.',
    '- Dance Floor 2027 & 2027 Anthems: High-energy party picks and anthems for the year ahead.',
    '- Slow Dance at Midnight & Naya Saal Classics: Quiet midnight tracks plus timeless new-year classics.',
    '- First Light 2027: Slow, warm songs ready for the first morning of the year.',
    '',
    "Just sign in to unlock your personalized shelf—and hit reply anytime with what you want to see in D'Tunes this year. Wishing you a loud, joyful 2027.",
    '',
    "— Dhairya, creator of D'Tunes (D'Verse)",
    '',
    unsubscribeUrl ? `Unsubscribe from D'Tunes updates: ${unsubscribeUrl}` : '',
  ]
    .filter((line, idx, arr) => !(line === '' && idx === arr.length - 1))
    .join('\n');

  const html = `<!DOCTYPE html>
<html lang="en" xmlns="http://www.w3.org/1999/xhtml" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="X-UA-Compatible" content="IE=edge">
  <meta name="x-apple-disable-message-reformatting">
  <meta name="color-scheme" content="dark only">
  <meta name="supported-color-schemes" content="dark only">
  <title>${escapeHtml(subject)}</title>
  <style>
    @import url('https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;500;600;700;800&family=JetBrains+Mono:wght@500&display=swap');
    :root { color-scheme: dark only; supported-color-schemes: dark only; }
    html, body { margin: 0 !important; padding: 0 !important; width: 100% !important; background-color: #000000 !important; background-image: linear-gradient(#000000, #000000) !important; color: #f5f7fa !important; -webkit-text-size-adjust: 100%; -ms-text-size-adjust: 100%; }
    table, td { border-collapse: collapse !important; mso-table-lspace: 0pt !important; mso-table-rspace: 0pt !important; }
    img { border: 0; outline: none; text-decoration: none; -ms-interpolation-mode: bicubic; }
    a { color: #7cc0ff; }
    .dt-bg { background-color: #000000 !important; background-image: linear-gradient(#000000, #000000) !important; }
    .dt-card { background-color: #0b0d12 !important; background-image: linear-gradient(#0b0d12, #0b0d12) !important; }
    .dt-chip { background-color: #111824 !important; background-image: linear-gradient(#111824, #111824) !important; }
    .dt-btn-primary { background-color: #1d70e8 !important; background-image: linear-gradient(#1d70e8, #1d70e8) !important; color: #ffffff !important; }
    .dt-btn-secondary { background-color: #0b0d12 !important; background-image: linear-gradient(#0b0d12, #0b0d12) !important; color: #eef2f7 !important; border: 1px solid #2c3342 !important; }
    u + .body .gmail-blend-screen { background: #000000; mix-blend-mode: screen; display: block; }
    u + .body .gmail-blend-difference { background: #000000; mix-blend-mode: difference; display: block; }
    [data-ogsc] .dt-bg, [data-ogsb] .dt-bg { background-color: #000000 !important; }
    [data-ogsc] .dt-card, [data-ogsb] .dt-card { background-color: #0b0d12 !important; }
    [data-ogsc] .dt-text-light, [data-ogsb] .dt-text-light { color: #f5f7fa !important; }
    [data-ogsc] .dt-text-muted, [data-ogsb] .dt-text-muted { color: #9ba3b2 !important; }
    [data-ogsc] .dt-accent, [data-ogsb] .dt-accent { color: #7cc0ff !important; }
    @media only screen and (max-width: 600px) {
      .dt-outer { padding: 0 !important; }
      .dt-hero-img { border-radius: 0 !important; }
      .dt-px { padding-left: 20px !important; padding-right: 20px !important; }
      .dt-h1 { font-size: 30px !important; line-height: 1.12 !important; }
      .dt-btn-wrap { width: 100% !important; }
      .dt-btn-cell { display: block !important; width: 100% !important; padding: 0 0 10px 0 !important; }
      .dt-btn-primary, .dt-btn-secondary { display: block !important; width: auto !important; text-align: center !important; }
    }
  </style>
</head>
<body class="body dt-bg" bgcolor="#000000" style="margin:0;padding:0;width:100%;background-color:#000000;background-image:linear-gradient(#000000,#000000);color:#f5f7fa;font-family:'Plus Jakarta Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;-webkit-font-smoothing:antialiased;">
  <div style="display:none;font-size:1px;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;mso-hide:all;">
    Your New Year 2027 mixes are live on D'Tunes through 1 Jan — seven curated sets on web, four on Android.&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;
  </div>
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="#000000" class="dt-bg" style="width:100%;background-color:#000000;background-image:linear-gradient(#000000,#000000);">
    <tr>
      <td align="center" class="dt-outer dt-bg" bgcolor="#000000" style="padding:24px 16px 40px 16px;background-color:#000000;background-image:linear-gradient(#000000,#000000);">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="#000000" class="dt-bg" style="width:100%;max-width:600px;background-color:#000000;background-image:linear-gradient(#000000,#000000);">
          <tr>
            <td bgcolor="#000000" class="dt-bg" style="padding:0;background-color:#000000;background-image:linear-gradient(#000000,#000000);line-height:0;font-size:0;">
              <a href="${safeAppUrl}" style="display:block;text-decoration:none;border:0;">
                <img src="${safeHeroUrl}" alt="D'Tunes — New Year 2027" width="600" height="320" class="dt-hero-img" style="display:block;width:100%;max-width:600px;height:320px;object-fit:cover;object-position:center 72%;border:0;border-radius:20px;">
              </a>
            </td>
          </tr>
          <tr>
            <td align="left" class="dt-px dt-bg" bgcolor="#000000" style="padding:30px 28px 26px 28px;background-color:#000000;background-image:linear-gradient(#000000,#000000);">
              <div class="dt-accent" style="font-family:'JetBrains Mono',ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11px;font-weight:500;line-height:1.4;letter-spacing:0.16em;text-transform:uppercase;color:#7cc0ff;margin:0 0 12px 0;">
                New Year 2027 &middot; Live through 1 Jan
              </div>
              <h1 class="dt-h1 dt-text-light" style="margin:0 0 14px 0;font-size:34px;line-height:1.1;font-weight:800;letter-spacing:-0.035em;color:#f5f7fa;">
                <div class="gmail-blend-screen"><div class="gmail-blend-difference">${greeting}</div></div>
              </h1>
              <p class="dt-text-muted" style="margin:0 0 26px 0;font-size:15px;line-height:1.62;color:#9ba3b2;max-width:480px;">
                <div class="gmail-blend-screen"><div class="gmail-blend-difference">Thank you for listening on D'Tunes in 2026. To ring in the new year, a special New Year 2027 shelf is live right now—built around the music and languages you already love, with zero ads.</div></div>
              </p>
              <table role="presentation" cellspacing="0" cellpadding="0" border="0" class="dt-btn-wrap">
                <tr>
                  <td class="dt-btn-cell" align="left" valign="middle" style="padding:0 10px 0 0;">
                    <a href="${safeAppUrl}" class="dt-btn-primary" style="display:inline-block;padding:13px 26px;background-color:#1d70e8;background-image:linear-gradient(#1d70e8,#1d70e8);color:#ffffff;font-size:14px;font-weight:700;line-height:1.2;text-decoration:none;border-radius:999px;letter-spacing:-0.01em;">
                      <div class="gmail-blend-screen"><div class="gmail-blend-difference">Listen to 2027 Mixes</div></div>
                    </a>
                  </td>
                  <td class="dt-btn-cell" align="left" valign="middle" style="padding:0;">
                    <a href="${safeAndroidUrl}" class="dt-btn-secondary" style="display:inline-block;padding:12px 24px;background-color:#0b0d12;background-image:linear-gradient(#0b0d12,#0b0d12);color:#eef2f7;font-size:14px;font-weight:600;line-height:1.2;text-decoration:none;border-radius:999px;border:1px solid #2c3342;letter-spacing:-0.01em;">
                      <div class="gmail-blend-screen"><div class="gmail-blend-difference">Get Android App</div></div>
                    </a>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td class="dt-px dt-bg" bgcolor="#000000" style="padding:0 28px 26px 28px;background-color:#000000;background-image:linear-gradient(#000000,#000000);">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="#0b0d12" class="dt-card" style="width:100%;background-color:#0b0d12;background-image:linear-gradient(#0b0d12,#0b0d12);border:1px solid #1b1f29;border-radius:18px;">
                <tr>
                  <td class="dt-card" bgcolor="#0b0d12" style="padding:18px 22px;border-bottom:1px solid #181c26;background-color:#0b0d12;background-image:linear-gradient(#0b0d12,#0b0d12);border-radius:18px 18px 0 0;">
                    <div class="dt-accent" style="font-family:'JetBrains Mono',ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:10px;letter-spacing:0.15em;text-transform:uppercase;color:#7cc0ff;margin-bottom:4px;">What's waiting inside</div>
                    <div class="dt-text-light" style="font-size:15px;font-weight:700;color:#f5f7fa;letter-spacing:-0.015em;"><div class="gmail-blend-screen"><div class="gmail-blend-difference">7 seasonal mixes on Web &middot; 4 on Android</div></div></div>
                  </td>
                </tr>
                <tr>
                  <td class="dt-card" bgcolor="#0b0d12" style="padding:16px 22px;border-bottom:1px solid #181c26;background-color:#0b0d12;background-image:linear-gradient(#0b0d12,#0b0d12);">
                    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0"><tr>
                      <td width="38" valign="top" style="padding-right:12px;"><div class="dt-chip dt-accent" style="width:26px;height:26px;line-height:26px;text-align:center;border-radius:7px;background-color:#111824;background-image:linear-gradient(#111824,#111824);border:1px solid #1d2a3d;font-family:'JetBrains Mono',monospace;font-size:10px;color:#7cc0ff;">01</div></td>
                      <td valign="top"><div style="font-size:14px;font-weight:600;color:#f5f7fa;margin-bottom:2px;"><div class="gmail-blend-screen"><div class="gmail-blend-difference">New Year 2027 &amp; Midnight Countdown</div></div></div><div style="font-size:12.5px;line-height:1.5;color:#9299a8;"><div class="gmail-blend-screen"><div class="gmail-blend-difference">The last hour, then the first song of 2027—packed with tracks you already love.</div></div></div></td>
                    </tr></table>
                  </td>
                </tr>
                <tr>
                  <td class="dt-card" bgcolor="#0b0d12" style="padding:16px 22px;border-bottom:1px solid #181c26;background-color:#0b0d12;background-image:linear-gradient(#0b0d12,#0b0d12);">
                    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0"><tr>
                      <td width="38" valign="top" style="padding-right:12px;"><div class="dt-chip dt-accent" style="width:26px;height:26px;line-height:26px;text-align:center;border-radius:7px;background-color:#111824;background-image:linear-gradient(#111824,#111824);border:1px solid #1d2a3d;font-family:'JetBrains Mono',monospace;font-size:10px;color:#7cc0ff;">02</div></td>
                      <td valign="top"><div style="font-size:14px;font-weight:600;color:#f5f7fa;margin-bottom:2px;"><div class="gmail-blend-screen"><div class="gmail-blend-difference">Dance Floor 2027 &amp; 2027 Anthems</div></div></div><div style="font-size:12.5px;line-height:1.5;color:#9299a8;"><div class="gmail-blend-screen"><div class="gmail-blend-difference">High-energy party picks for the hour the floor fills up and the anthems that stay with you.</div></div></div></td>
                    </tr></table>
                  </td>
                </tr>
                <tr>
                  <td class="dt-card" bgcolor="#0b0d12" style="padding:16px 22px;border-bottom:1px solid #181c26;background-color:#0b0d12;background-image:linear-gradient(#0b0d12,#0b0d12);">
                    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0"><tr>
                      <td width="38" valign="top" style="padding-right:12px;"><div class="dt-chip dt-accent" style="width:26px;height:26px;line-height:26px;text-align:center;border-radius:7px;background-color:#111824;background-image:linear-gradient(#111824,#111824);border:1px solid #1d2a3d;font-family:'JetBrains Mono',monospace;font-size:10px;color:#7cc0ff;">03</div></td>
                      <td valign="top"><div style="font-size:14px;font-weight:600;color:#f5f7fa;margin-bottom:2px;"><div class="gmail-blend-screen"><div class="gmail-blend-difference">Slow Dance at Midnight &amp; Naya Saal Classics</div></div></div><div style="font-size:12.5px;line-height:1.5;color:#9299a8;"><div class="gmail-blend-screen"><div class="gmail-blend-difference">The quiet one just before the clock turns, plus timeless classics for every new year.</div></div></div></td>
                    </tr></table>
                  </td>
                </tr>
                <tr>
                  <td class="dt-card" bgcolor="#0b0d12" style="padding:16px 22px;background-color:#0b0d12;background-image:linear-gradient(#0b0d12,#0b0d12);border-radius:0 0 18px 18px;">
                    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0"><tr>
                      <td width="38" valign="top" style="padding-right:12px;"><div class="dt-chip dt-accent" style="width:26px;height:26px;line-height:26px;text-align:center;border-radius:7px;background-color:#111824;background-image:linear-gradient(#111824,#111824);border:1px solid #1d2a3d;font-family:'JetBrains Mono',monospace;font-size:10px;color:#7cc0ff;">04</div></td>
                      <td valign="top"><div style="font-size:14px;font-weight:600;color:#f5f7fa;margin-bottom:2px;"><div class="gmail-blend-screen"><div class="gmail-blend-difference">First Light 2027</div></div></div><div style="font-size:12.5px;line-height:1.5;color:#9299a8;"><div class="gmail-blend-screen"><div class="gmail-blend-difference">Slow, warm songs ready for the first morning of the year. Available until 2 Jan midnight IST.</div></div></div></td>
                    </tr></table>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td align="left" class="dt-px dt-bg" bgcolor="#000000" style="padding:0 28px 28px 28px;background-color:#000000;background-image:linear-gradient(#000000,#000000);">
              <p class="dt-text-muted" style="margin:0 0 10px 0;font-size:14px;line-height:1.65;color:#9ba3b2;">
                <div class="gmail-blend-screen"><div class="gmail-blend-difference">Just sign in to unlock your personalized shelf—and hit reply anytime with what you want to see in D'Tunes this year. Wishing you a loud, joyful 2027.</div></div>
              </p>
              <div class="dt-text-light" style="font-size:14px;font-weight:600;color:#f5f7fa;letter-spacing:-0.01em;">
                <div class="gmail-blend-screen"><div class="gmail-blend-difference">&mdash; Dhairya, creator of D'Tunes</div></div>
              </div>
            </td>
          </tr>
          <tr>
            <td class="dt-px dt-bg" bgcolor="#000000" style="padding:20px 28px 16px 28px;background-color:#000000;background-image:linear-gradient(#000000,#000000);border-top:1px solid #171b24;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                <tr>
                  <td align="left" valign="middle" style="padding-bottom:12px;">
                    <table role="presentation" cellspacing="0" cellpadding="0" border="0"><tr>
                      <td valign="middle" style="padding-right:8px;"><img src="${safeLogoUrl}" alt="D'Tunes" width="20" height="20" style="display:block;width:20px;height:20px;border:0;border-radius:4px;"></td>
                      <td valign="middle" style="font-size:13px;font-weight:700;letter-spacing:-0.02em;color:#d6dce6;"><div class="gmail-blend-screen"><div class="gmail-blend-difference">D'Tunes</div></div></td>
                    </tr></table>
                  </td>
                  <td align="right" valign="middle" style="padding-bottom:12px;font-size:12px;color:#7d8699;">
                    <a href="${safeAppUrl}" style="color:#9ba3b2;text-decoration:none;margin-left:10px;">Web</a>
                    <a href="${safeAndroidUrl}" style="color:#9ba3b2;text-decoration:none;margin-left:12px;">Android</a>
                    <a href="${safeWindowsUrl}" style="color:#9ba3b2;text-decoration:none;margin-left:12px;">Windows</a>
                    <a href="${safeAboutUrl}" style="color:#9ba3b2;text-decoration:none;margin-left:12px;">About</a>
                  </td>
                </tr>
              </table>
              <div style="font-size:11px;line-height:1.65;color:#626b7c;">
                Sent to you because you have a D'Tunes account, part of <a href="https://d-verse.in" style="color:#8f99ad;text-decoration:none;">D'Verse</a>.${safeUnsubUrl ? `<br><a href="${safeUnsubUrl}" style="color:#7cc0ff;text-decoration:underline;">Unsubscribe from D'Tunes updates</a>` : ''}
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

function getAdminEmails(env = process.env) {
  const raw = String(env.DTUNES_ADMIN_EMAILS || '').trim();
  if (!raw) return DEFAULT_ADMIN_EMAILS;
  return raw.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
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


function renderNewYearBroadcastControlPage() {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta name="color-scheme" content="dark only">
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
    <h1>Schedule Happy 2027 Email</h1>
    <p>Queues the New Year 2027 email in Resend for <strong>1 Jan 2027, 12:00 AM IST</strong> to all opted-in accounts (idempotent — skips opted-out &amp; already sent).</p>
    <button id="btnSched" class="btn primary">Schedule All for Midnight IST (00:00)</button>
    <button id="btnTest" class="btn secondary">Send Instant Test to Me</button>
    <button id="btnDry" class="btn secondary">Dry Run (Check Count Only)</button>
    <a id="btnAuth" class="btn secondary" href="/auth" style="display:none;">Sign In as Admin First</a>
    <pre id="out"></pre>
  </div>
  <script>
    (function () {
      var out = document.getElementById('out');
      var btnSched = document.getElementById('btnSched');
      var btnTest = document.getElementById('btnTest');
      var btnDry = document.getElementById('btnDry');
      var btnAuth = document.getElementById('btnAuth');

      function readToken() {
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
          show('No active session found on this browser. Tap "Sign In as Admin First", sign in with 9dhairy@gmail.com, then come back to this page.');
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

      btnSched.onclick = function () { run(''); };
      btnTest.onclick = function () { run('?testOnly=1'); };
      btnDry.onclick = function () { run('?dryRun=1'); };

      if (!readToken()) btnAuth.style.display = 'block';
    })();
  </script>
</body>
</html>`;
}

module.exports = {
  renderNewYear2027Email,
  sendNewYear2027Campaign,
  NEW_YEAR_2027_CAMPAIGN_KEY,
  renderNewYearBroadcastControlPage,
};
