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
<html lang="en" xmlns="http://www.w3.org/1999/xhtml" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="X-UA-Compatible" content="IE=edge">
  <meta name="x-apple-disable-message-reformatting">
  <meta name="color-scheme" content="dark only">
  <meta name="supported-color-schemes" content="dark only">
  <title>${escapeHtml(subject)}</title>
  <!--[if mso]>
  <noscript>
    <xml>
      <o:OfficeDocumentSettings>
        <o:PixelsPerInch>96</o:PixelsPerInch>
      </o:OfficeDocumentSettings>
    </xml>
  </noscript>
  <![endif]-->
  <style>
    @import url('https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;500;600;700;800&family=JetBrains+Mono:wght@500&display=swap');
    :root {
      color-scheme: dark only;
      supported-color-schemes: dark only;
    }
    html, body {
      margin: 0 !important;
      padding: 0 !important;
      width: 100% !important;
      background-color: #000000 !important;
      color: #f5f7fa !important;
      -webkit-text-size-adjust: 100%;
      -ms-text-size-adjust: 100%;
    }
    table, td {
      border-collapse: collapse !important;
      mso-table-lspace: 0pt !important;
      mso-table-rspace: 0pt !important;
    }
    img {
      border: 0;
      outline: none;
      text-decoration: none;
      -ms-interpolation-mode: bicubic;
    }
    a {
      color: #7cc0ff;
    }
    /* Solid dark-mode background locks */
    .dt-bg {
      background-color: #000000 !important;
      background-image: linear-gradient(#000000, #000000) !important;
    }
    .dt-card {
      background-color: #0b0d12 !important;
      background-image: linear-gradient(#0b0d12, #0b0d12) !important;
    }
    .dt-chip {
      background-color: #111824 !important;
      background-image: linear-gradient(#111824, #111824) !important;
    }
    .dt-btn-primary {
      background-color: #1d70e8 !important;
      background-image: linear-gradient(#1d70e8, #1d70e8) !important;
      color: #ffffff !important;
    }
    .dt-btn-secondary {
      background-color: #0b0d12 !important;
      background-image: linear-gradient(#0b0d12, #0b0d12) !important;
      color: #eef2f7 !important;
      border: 1px solid #2c3342 !important;
    }
    /* Gmail iOS/Android dark-mode white text preservation */
    u + .body .gmail-blend-screen {
      background: #000000;
      mix-blend-mode: screen;
      display: block;
    }
    u + .body .gmail-blend-difference {
      background: #000000;
      mix-blend-mode: difference;
      display: block;
    }
    /* Outlook.com / Outlook App dark-mode locks */
    [data-ogsc] .dt-bg, [data-ogsb] .dt-bg {
      background-color: #000000 !important;
      background-image: linear-gradient(#000000, #000000) !important;
    }
    [data-ogsc] .dt-card, [data-ogsb] .dt-card {
      background-color: #0b0d12 !important;
      background-image: linear-gradient(#0b0d12, #0b0d12) !important;
    }
    [data-ogsc] .dt-text-light, [data-ogsb] .dt-text-light {
      color: #f5f7fa !important;
    }
    [data-ogsc] .dt-text-muted, [data-ogsb] .dt-text-muted {
      color: #9ba3b2 !important;
    }
    [data-ogsc] .dt-accent, [data-ogsb] .dt-accent {
      color: #7cc0ff !important;
    }
    @media only screen and (max-width: 600px) {
      .dt-outer {
        padding: 0 !important;
      }
      .dt-shell {
        border-radius: 0 !important;
        border: 0 !important;
      }
      .dt-hero-img {
        border-radius: 0 !important;
      }
      .dt-px {
        padding-left: 20px !important;
        padding-right: 20px !important;
      }
      .dt-h1 {
        font-size: 28px !important;
        line-height: 1.15 !important;
      }
      .dt-btn-wrap {
        width: 100% !important;
      }
      .dt-btn-cell {
        display: block !important;
        width: 100% !important;
        padding: 0 0 10px 0 !important;
      }
      .dt-btn-primary,
      .dt-btn-secondary {
        display: block !important;
        width: auto !important;
        text-align: center !important;
      }
    }
  </style>
</head>
<body class="body dt-bg" bgcolor="#000000" style="margin:0;padding:0;width:100%;background-color:#000000;background-image:linear-gradient(#000000,#000000);color:#f5f7fa;font-family:'Plus Jakarta Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;-webkit-font-smoothing:antialiased;">
  <!-- Hidden inbox preview text -->
  <div style="display:none;font-size:1px;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;mso-hide:all;">
    Ad-free, high-quality audio with Vibe Mix and synced lyrics across Web, Android, Wear OS, and Windows.&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;
  </div>

  <!-- Full-bleed OLED black wrapper -->
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="#000000" class="dt-bg" style="width:100%;background-color:#000000;background-image:linear-gradient(#000000,#000000);">
    <tr>
      <td align="center" class="dt-outer dt-bg" bgcolor="#000000" style="padding:28px 16px 40px 16px;background-color:#000000;background-image:linear-gradient(#000000,#000000);">

        <!-- Single seamless obsidian container (no double logo bar, no harsh borders) -->
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="#000000" class="dt-shell dt-bg" style="width:100%;max-width:600px;background-color:#000000;background-image:linear-gradient(#000000,#000000);">

          <!-- Hero Artwork (already contains D'Tunes logo + headline + caustic glow on #000000) -->
          <tr>
            <td bgcolor="#000000" class="dt-bg" style="padding:0;background-color:#000000;background-image:linear-gradient(#000000,#000000);line-height:0;font-size:0;">
              <a href="${safeAppUrl}" style="display:block;text-decoration:none;border:0;">
                <img src="${safeHeroUrl}" alt="D'Tunes — Music, ad-free." width="600" class="dt-hero-img" style="display:block;width:100%;max-width:600px;height:auto;border:0;border-radius:20px;">
              </a>
            </td>
          </tr>

          <!-- Editorial Welcome Block -->
          <tr>
            <td align="left" class="dt-px dt-bg" bgcolor="#000000" style="padding:32px 28px 28px 28px;background-color:#000000;background-image:linear-gradient(#000000,#000000);">
              <div class="dt-accent" style="font-family:'JetBrains Mono',ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11px;font-weight:500;line-height:1.4;letter-spacing:0.16em;text-transform:uppercase;color:#7cc0ff;margin:0 0 12px 0;">
                Welcome aboard
              </div>
              <h1 class="dt-h1 dt-text-light" style="margin:0 0 14px 0;font-size:32px;line-height:1.12;font-weight:700;letter-spacing:-0.03em;color:#f5f7fa;">
                <div class="gmail-blend-screen"><div class="gmail-blend-difference">${greeting}</div></div>
              </h1>
              <p class="dt-text-muted" style="margin:0 0 26px 0;font-size:15px;line-height:1.62;font-weight:400;color:#9ba3b2;max-width:480px;">
                <div class="gmail-blend-screen"><div class="gmail-blend-difference">High-quality, ad-free audio with Vibe Mix, synced lyrics, and one library across every screen—built to stay out of the way of your music.</div></div>
              </p>

              <!-- Primary & Secondary Pill CTAs -->
              <table role="presentation" cellspacing="0" cellpadding="0" border="0" class="dt-btn-wrap">
                <tr>
                  <td class="dt-btn-cell" align="left" valign="middle" style="padding:0 10px 0 0;">
                    <a href="${safeAppUrl}" class="dt-btn-primary" style="display:inline-block;padding:13px 26px;background-color:#1d70e8;background-image:linear-gradient(#1d70e8,#1d70e8);color:#ffffff;font-size:14px;font-weight:700;line-height:1.2;text-decoration:none;border-radius:999px;letter-spacing:-0.01em;">
                      <div class="gmail-blend-screen"><div class="gmail-blend-difference">Open D'Tunes</div></div>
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

          <!-- Feature Highlights Card -->
          <tr>
            <td class="dt-px dt-bg" bgcolor="#000000" style="padding:0 28px 28px 28px;background-color:#000000;background-image:linear-gradient(#000000,#000000);">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="#0b0d12" class="dt-card" style="width:100%;background-color:#0b0d12;background-image:linear-gradient(#0b0d12,#0b0d12);border:1px solid #1b1f29;border-radius:18px;">
                <tr>
                  <td class="dt-card" bgcolor="#0b0d12" style="padding:20px 22px;border-bottom:1px solid #181c26;background-color:#0b0d12;background-image:linear-gradient(#0b0d12,#0b0d12);border-radius:18px 18px 0 0;">
                    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                      <tr>
                        <td width="40" valign="top" style="padding:2px 14px 0 0;">
                          <div class="dt-chip dt-accent" style="width:28px;height:28px;line-height:28px;text-align:center;border-radius:8px;background-color:#111824;background-image:linear-gradient(#111824,#111824);border:1px solid #1d2a3d;font-family:'JetBrains Mono',ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;font-weight:500;color:#7cc0ff;">01</div>
                        </td>
                        <td valign="top">
                          <div class="dt-text-light" style="font-size:15px;font-weight:600;line-height:1.35;color:#f5f7fa;letter-spacing:-0.015em;margin:0 0 4px 0;">
                            <div class="gmail-blend-screen"><div class="gmail-blend-difference">Import Spotify &amp; YouTube Music</div></div>
                          </div>
                          <div class="dt-text-muted" style="font-size:13px;line-height:1.55;color:#9299a8;">
                            <div class="gmail-blend-screen"><div class="gmail-blend-difference">Bring over liked songs and playlists in a few taps and keep them synced in your D'Verse cloud library.</div></div>
                          </div>
                        </td>
                      </tr>
                    </table>
                  </td>
                </tr>
                <tr>
                  <td class="dt-card" bgcolor="#0b0d12" style="padding:20px 22px;border-bottom:1px solid #181c26;background-color:#0b0d12;background-image:linear-gradient(#0b0d12,#0b0d12);">
                    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                      <tr>
                        <td width="40" valign="top" style="padding:2px 14px 0 0;">
                          <div class="dt-chip dt-accent" style="width:28px;height:28px;line-height:28px;text-align:center;border-radius:8px;background-color:#111824;background-image:linear-gradient(#111824,#111824);border:1px solid #1d2a3d;font-family:'JetBrains Mono',ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;font-weight:500;color:#7cc0ff;">02</div>
                        </td>
                        <td valign="top">
                          <div class="dt-text-light" style="font-size:15px;font-weight:600;line-height:1.35;color:#f5f7fa;letter-spacing:-0.015em;margin:0 0 4px 0;">
                            <div class="gmail-blend-screen"><div class="gmail-blend-difference">Vibe Mix &amp; synced lyrics</div></div>
                          </div>
                          <div class="dt-text-muted" style="font-size:13px;line-height:1.55;color:#9299a8;">
                            <div class="gmail-blend-screen"><div class="gmail-blend-difference">Daily recommendations tuned to your mood, language, and listening habits—with real-time lyrics built in.</div></div>
                          </div>
                        </td>
                      </tr>
                    </table>
                  </td>
                </tr>
                <tr>
                  <td class="dt-card" bgcolor="#0b0d12" style="padding:20px 22px;background-color:#0b0d12;background-image:linear-gradient(#0b0d12,#0b0d12);border-radius:0 0 18px 18px;">
                    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                      <tr>
                        <td width="40" valign="top" style="padding:2px 14px 0 0;">
                          <div class="dt-chip dt-accent" style="width:28px;height:28px;line-height:28px;text-align:center;border-radius:8px;background-color:#111824;background-image:linear-gradient(#111824,#111824);border:1px solid #1d2a3d;font-family:'JetBrains Mono',ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;font-weight:500;color:#7cc0ff;">03</div>
                        </td>
                        <td valign="top">
                          <div class="dt-text-light" style="font-size:15px;font-weight:600;line-height:1.35;color:#f5f7fa;letter-spacing:-0.015em;margin:0 0 4px 0;">
                            <div class="gmail-blend-screen"><div class="gmail-blend-difference">Web, Android, Wear OS &amp; Windows</div></div>
                          </div>
                          <div class="dt-text-muted" style="font-size:13px;line-height:1.55;color:#9299a8;">
                            <div class="gmail-blend-screen"><div class="gmail-blend-difference">Pick up where you left off across every screen—including Wear OS wrist controls and native Windows downloads.</div></div>
                          </div>
                        </td>
                      </tr>
                    </table>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Personal Founder Note -->
          <tr>
            <td align="left" class="dt-px dt-bg" bgcolor="#000000" style="padding:0 28px 30px 28px;background-color:#000000;background-image:linear-gradient(#000000,#000000);">
              <p class="dt-text-muted" style="margin:0 0 10px 0;font-size:14px;line-height:1.65;color:#9ba3b2;">
                <div class="gmail-blend-screen"><div class="gmail-blend-difference">Hit reply anytime if something feels off or if there's a feature you want next—every reply comes straight to my inbox.</div></div>
              </p>
              <div class="dt-text-light" style="font-size:14px;font-weight:600;color:#f5f7fa;letter-spacing:-0.01em;">
                <div class="gmail-blend-screen"><div class="gmail-blend-difference">&mdash; Dhairya, creator of D'Tunes</div></div>
              </div>
            </td>
          </tr>

          <!-- Clean Minimal Footer -->
          <tr>
            <td class="dt-px dt-bg" bgcolor="#000000" style="padding:22px 28px 16px 28px;background-color:#000000;background-image:linear-gradient(#000000,#000000);border-top:1px solid #171b24;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                <tr>
                  <td align="left" valign="middle" style="padding-bottom:14px;">
                    <table role="presentation" cellspacing="0" cellpadding="0" border="0">
                      <tr>
                        <td valign="middle" style="padding-right:8px;">
                          <img src="${safeLogoUrl}" alt="D'Tunes" width="20" height="20" style="display:block;width:20px;height:20px;border:0;border-radius:4px;">
                        </td>
                        <td valign="middle" class="dt-text-light" style="font-size:13px;font-weight:700;letter-spacing:-0.02em;color:#d6dce6;">
                          <div class="gmail-blend-screen"><div class="gmail-blend-difference">D'Tunes</div></div>
                        </td>
                      </tr>
                    </table>
                  </td>
                  <td align="right" valign="middle" style="padding-bottom:14px;font-size:12px;color:#7d8699;">
                    <a href="${safeAppUrl}" style="color:#9ba3b2;text-decoration:none;margin-left:10px;">Web</a>
                    <a href="${safeAndroidUrl}" style="color:#9ba3b2;text-decoration:none;margin-left:12px;">Android</a>
                    <a href="${safeWindowsUrl}" style="color:#9ba3b2;text-decoration:none;margin-left:12px;">Windows</a>
                    <a href="${safeAboutUrl}" style="color:#9ba3b2;text-decoration:none;margin-left:12px;">About</a>
                  </td>
                </tr>
              </table>
              <div style="font-size:11px;line-height:1.65;color:#626b7c;">
                Sent to you because you signed in to D'Tunes, part of <a href="https://d-verse.in" style="color:#8f99ad;text-decoration:none;">D'Verse</a>.${safeUnsubUrl ? `<br><a href="${safeUnsubUrl}" style="color:#7cc0ff;text-decoration:underline;">Unsubscribe from D'Tunes updates</a>` : ''}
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

const { renderNewYear2027Email, sendNewYear2027Campaign, renderNewYearBroadcastControlPage } = require('./newYearCampaign');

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
};
