const ALLOWED_SPOTIFY_HOSTS = new Set([
  'spotify.link',
  'spotify.app.link',
  'open.spotify.com',
]);

const MAX_REDIRECTS = 5;
const MAX_API_PAGES = 50;
const TOKEN_REFRESH_MARGIN_MS = 30 * 1000;
const SPOTIFY_API_BASE = 'https://api.spotify.com/v1';
const SPOTIFY_TOKEN_URL = 'https://accounts.spotify.com/api/token';

let cachedToken = null;

function createHttpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function clearSpotifyTokenCache() {
  cachedToken = null;
}

function isAllowedSpotifyHostname(hostname) {
  return typeof hostname === 'string' && ALLOWED_SPOTIFY_HOSTS.has(hostname.toLowerCase());
}

function parseSpotifyResource(input) {
  if (typeof input !== 'string') return null;
  const trimmed = input.trim();
  if (!trimmed) return null;

  // Support spotify:playlist:<id>, spotify:user:<user>:playlist:<id>, spotify:album:<id>, spotify:track:<id>
  const uriMatch = trimmed.match(/^spotify:(?:user:[^:\s]+:)?(playlist|album|track):([a-zA-Z0-9]+)(?:\?.*)?$/i);
  if (uriMatch) {
    const type = uriMatch[1].toLowerCase();
    const id = uriMatch[2];
    return {
      type,
      id,
      canonicalUrl: `https://open.spotify.com/${type}/${id}`,
    };
  }

  let parsed;
  try {
    const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    parsed = new URL(withScheme);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  if (parsed.hostname.toLowerCase() !== 'open.spotify.com') return null;

  // Matches /playlist/<id>, /embed/playlist/<id>, /intl-en/playlist/<id>, /user/<user>/playlist/<id>, /intl-es/user/<user>/playlist/<id>
  const pathMatch = parsed.pathname.match(
    /^\/(?:embed\/)?(?:intl-[a-z0-9-]+\/)?(?:user\/[^/]+\/)?(playlist|album|track)\/([a-zA-Z0-9]+)(?:\/|$)/i
  );
  if (!pathMatch) return null;

  const type = pathMatch[1].toLowerCase();
  const id = pathMatch[2];
  return {
    type,
    id,
    canonicalUrl: `https://open.spotify.com/${type}/${id}`,
  };
}

function extractSpotifyResourceFromHtml(html) {
  if (typeof html !== 'string' || !html) return null;
  const match = html.match(
    /https?:\/\/open\.spotify\.com\/(?:embed\/)?(?:intl-[a-z0-9-]+\/)?(?:user\/[^/"'\s<>]+\/)?(playlist|album|track)\/([a-zA-Z0-9]+)/i
  );
  if (!match) return null;
  const type = match[1].toLowerCase();
  const id = match[2];
  return {
    type,
    id,
    canonicalUrl: `https://open.spotify.com/${type}/${id}`,
  };
}

async function resolveSpotifyUrl(rawUrl, options = {}) {
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    throw createHttpError(400, 'url parameter is required');
  }

  const trimmed = rawUrl.trim();
  const direct = parseSpotifyResource(trimmed);
  if (direct) return direct;

  let currentUrl;
  try {
    const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    const parsed = new URL(withScheme);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw createHttpError(400, 'Invalid Spotify URL protocol');
    }
    if (!isAllowedSpotifyHostname(parsed.hostname)) {
      throw createHttpError(400, 'Unsupported Spotify URL host');
    }
    currentUrl = parsed.toString();
  } catch (err) {
    if (err && err.status) throw err;
    throw createHttpError(400, 'Invalid Spotify URL');
  }

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const parsedCurrent = new URL(currentUrl);
    if ((parsedCurrent.protocol !== 'https:' && parsedCurrent.protocol !== 'http:') ||
        !isAllowedSpotifyHostname(parsedCurrent.hostname)) {
      throw createHttpError(400, 'Redirect target is not an allowed Spotify domain');
    }

    const res = await fetchImpl(currentUrl, {
      method: 'GET',
      redirect: 'manual',
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      },
    });

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers && typeof res.headers.get === 'function'
        ? res.headers.get('location')
        : (res.headers && res.headers.location);
      if (!location) {
        throw createHttpError(400, 'Spotify redirect missing Location header');
      }
      if (hop === MAX_REDIRECTS) {
        throw createHttpError(400, 'Too many redirects while resolving Spotify URL');
      }

      let nextUrl;
      try {
        nextUrl = new URL(location, currentUrl);
      } catch {
        throw createHttpError(400, 'Invalid redirect URL from Spotify');
      }

      if ((nextUrl.protocol !== 'https:' && nextUrl.protocol !== 'http:') ||
          !isAllowedSpotifyHostname(nextUrl.hostname)) {
        throw createHttpError(400, 'Redirect target is not an allowed Spotify domain');
      }

      const resolvedFromLocation = parseSpotifyResource(nextUrl.toString());
      if (resolvedFromLocation) return resolvedFromLocation;

      currentUrl = nextUrl.toString();
      continue;
    }

    if (res.ok) {
      if (res.url) {
        const resolvedFromResponseUrl = parseSpotifyResource(res.url);
        if (resolvedFromResponseUrl) return resolvedFromResponseUrl;
      }
      const html = await res.text().catch(() => '');
      const resolvedFromHtml = extractSpotifyResourceFromHtml(html);
      if (resolvedFromHtml) return resolvedFromHtml;
    }

    throw createHttpError(400, 'Could not resolve Spotify URL to a playlist, album, or track');
  }

  throw createHttpError(400, 'Too many redirects while resolving Spotify URL');
}

async function getSpotifyAccessToken(options = {}) {
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const env = options.env || process.env;
  const now = typeof options.now === 'function' ? options.now : Date.now;

  const clientId = (env.SPOTIFY_CLIENT_ID || '').trim();
  const clientSecret = (env.SPOTIFY_CLIENT_SECRET || '').trim();
  if (!clientId || !clientSecret) return null;

  if (
    cachedToken &&
    cachedToken.clientId === clientId &&
    cachedToken.accessToken &&
    now() < cachedToken.expiresAt - TOKEN_REFRESH_MARGIN_MS
  ) {
    return cachedToken.accessToken;
  }

  const credentials = Buffer.from(`${clientId}:${clientSecret}`, 'utf8').toString('base64');
  const res = await fetchImpl(SPOTIFY_TOKEN_URL, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${credentials}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: 'grant_type=client_credentials',
  });

  if (!res.ok) {
    throw createHttpError(res.status, `Spotify token request failed with HTTP ${res.status}`);
  }

  const data = await res.json();
  if (!data || !data.access_token) {
    throw createHttpError(502, 'Spotify token response missing access_token');
  }

  const expiresInSec = Number(data.expires_in) || 3600;
  cachedToken = {
    clientId,
    accessToken: data.access_token,
    expiresAt: now() + expiresInSec * 1000,
  };
  return cachedToken.accessToken;
}

function normalizeSpotifyApiTrack(track) {
  if (!track || typeof track !== 'object') return null;
  const title = (track.name || track.title || '').trim();
  if (!title) return null;
  const artist = Array.isArray(track.artists)
    ? track.artists.map((a) => (a && a.name ? String(a.name).trim() : '')).filter(Boolean).join(', ')
    : '';
  const durationMs = Number(track.duration_ms || track.duration || 0) || 0;
  return { title, artist, durationMs };
}

async function fetchViaSpotifyApi(resource, options = {}) {
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const token = options.token || (await getSpotifyAccessToken(options));
  if (!token) return null;

  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/json',
  };

  if (resource.type === 'track') {
    const res = await fetchImpl(`${SPOTIFY_API_BASE}/tracks/${encodeURIComponent(resource.id)}`, { headers });
    if (!res.ok) throw createHttpError(res.status, `Spotify API track request failed with HTTP ${res.status}`);
    const data = await res.json();
    const track = normalizeSpotifyApiTrack(data);
    return {
      title: (data && data.name) || 'Spotify track',
      tracks: track ? [track] : [],
      totalCount: track ? 1 : 0,
      truncated: false,
      source: 'api',
    };
  }

  if (resource.type === 'album') {
    const res = await fetchImpl(`${SPOTIFY_API_BASE}/albums/${encodeURIComponent(resource.id)}`, { headers });
    if (!res.ok) throw createHttpError(res.status, `Spotify API album request failed with HTTP ${res.status}`);
    const data = await res.json();
    const title = (data && data.name) || 'Spotify album';
    const tracks = [];
    const firstPage = data && data.tracks ? data.tracks : {};
    for (const item of Array.isArray(firstPage.items) ? firstPage.items : []) {
      const normalized = normalizeSpotifyApiTrack(item);
      if (normalized) tracks.push(normalized);
    }

    let nextUrl = firstPage.next || null;
    let pages = 1;
    while (nextUrl && pages < MAX_API_PAGES) {
      if (!String(nextUrl).startsWith(`${SPOTIFY_API_BASE}/`)) break;
      const pageRes = await fetchImpl(nextUrl, { headers });
      if (!pageRes.ok) break;
      const pageData = await pageRes.json();
      for (const item of Array.isArray(pageData.items) ? pageData.items : []) {
        const normalized = normalizeSpotifyApiTrack(item);
        if (normalized) tracks.push(normalized);
      }
      nextUrl = pageData.next || null;
      pages++;
    }

    const declaredTotal = Number(firstPage.total) || tracks.length;
    return {
      title,
      tracks,
      totalCount: Math.max(declaredTotal, tracks.length),
      truncated: Boolean(nextUrl),
      source: 'api',
    };
  }

  // Playlist pagination: fetch metadata + first 100 tracks, then follow tracks.next
  const fields = encodeURIComponent('name,tracks(items(is_local,track(name,duration_ms,artists(name))),next,total,limit)');
  const firstRes = await fetchImpl(
    `${SPOTIFY_API_BASE}/playlists/${encodeURIComponent(resource.id)}?fields=${fields}`,
    { headers }
  );
  if (!firstRes.ok) {
    throw createHttpError(firstRes.status, `Spotify API playlist request failed with HTTP ${firstRes.status}`);
  }
  const firstData = await firstRes.json();
  const title = (firstData && firstData.name) || 'Spotify playlist';
  const tracksPage = (firstData && firstData.tracks) || {};
  const tracks = [];

  const collectPlaylistItems = (items) => {
    for (const entry of Array.isArray(items) ? items : []) {
      if (!entry || entry.is_local || !entry.track) continue;
      const normalized = normalizeSpotifyApiTrack(entry.track);
      if (normalized) tracks.push(normalized);
    }
  };

  collectPlaylistItems(tracksPage.items);

  let nextUrl = tracksPage.next || null;
  let pages = 1;
  while (nextUrl && pages < MAX_API_PAGES) {
    if (!String(nextUrl).startsWith(`${SPOTIFY_API_BASE}/`)) break;
    const pageRes = await fetchImpl(nextUrl, { headers });
    if (!pageRes.ok) break;
    const pageData = await pageRes.json();
    collectPlaylistItems(pageData.items);
    nextUrl = pageData.next || null;
    pages++;
  }

  const declaredTotal = Number(tracksPage.total) || tracks.length;
  return {
    title,
    tracks,
    totalCount: Math.max(declaredTotal, tracks.length),
    truncated: Boolean(nextUrl),
    source: 'api',
  };
}

function parseSpotifyEmbedHtml(html, type) {
  let title = `Spotify ${type}`;
  let tracks = [];
  let declaredTotal = 0;

  const scriptMatch = String(html || '').match(/<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/);
  if (scriptMatch && scriptMatch[1]) {
    const json = JSON.parse(scriptMatch[1]);
    const pageProps = json.props?.pageProps;
    const stateData = pageProps?.state?.data;
    const entity = stateData?.entity || pageProps?.entity || stateData?.[type];
    if (entity) {
      title = entity.name || entity.title || title;
      const rawTotal =
        entity.trackCount ??
        entity.totalTracks ??
        entity.tracks?.total ??
        stateData?.playlist?.trackCount ??
        stateData?.album?.trackCount ??
        0;
      declaredTotal = Number(rawTotal) || 0;

      const trackList = entity.trackList || stateData?.playlist?.trackList || stateData?.album?.trackList;
      if (Array.isArray(trackList)) {
        tracks = trackList
          .map((t) => {
            const songTitle = (t.title || t.name || '').trim();
            const subtitle =
              t.subtitle ||
              (Array.isArray(t.artists) ? t.artists.map((a) => a.name).join(', ') : '');
            const durationMs = Number(t.duration || t.duration_ms || 0) || 0;
            return { title: songTitle, artist: subtitle, durationMs };
          })
          .filter((t) => t.title);
      } else if (type === 'track') {
        const songTitle = (entity.name || entity.title || '').trim();
        if (songTitle) {
          tracks = [
            {
              title: songTitle,
              artist:
                entity.subtitle ||
                (Array.isArray(entity.artists) ? entity.artists.map((a) => a.name).join(', ') : ''),
              durationMs: Number(entity.duration || entity.duration_ms || 0) || 0,
            },
          ];
        }
      }
    }
  }

  const totalCount = Math.max(declaredTotal, tracks.length);
  const truncated = Boolean(
    (declaredTotal > tracks.length) ||
    (type === 'playlist' && tracks.length >= 100)
  );

  return {
    title,
    tracks,
    totalCount,
    truncated,
    source: 'embed',
  };
}

module.exports = {
  ALLOWED_SPOTIFY_HOSTS,
  MAX_REDIRECTS,
  isAllowedSpotifyHostname,
  parseSpotifyResource,
  resolveSpotifyUrl,
  getSpotifyAccessToken,
  clearSpotifyTokenCache,
  fetchViaSpotifyApi,
  parseSpotifyEmbedHtml,
};
