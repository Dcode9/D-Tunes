'use strict';

const { buildTrendingCacheControl } = require('./trendingService');

const PUBLIC_CACHEABLE_API_PATHS = new Set([
  '/api/music/lyrics',
  '/api/music/similar',
  '/api/music/artist-radio',
  '/api/music/spotify-playlist',
  '/api/catalog/search/songs',
  '/api/catalog/search/albums',
  '/api/catalog/search/artists',
  '/api/catalog/albums',
  '/api/catalog/artists',
  '/api/catalog/playlists',
  '/api/catalog/trending',
]);

const PUBLIC_API_CACHE_CONTROL = 'public, s-maxage=86400, stale-while-revalidate=604800';
const STREAM_URL_PUBLIC_CACHE_CONTROL = 'public, s-maxage=300, stale-while-revalidate=600';
const PRIVATE_API_CACHE_CONTROL = 'no-store, private';

const CATALOG_SONG_PATH_RE = /^\/api\/catalog\/songs\/[^/]+$/;

function isRefreshableCatalogSongPath(pathname) {
  return typeof pathname === 'string' && CATALOG_SONG_PATH_RE.test(pathname);
}

function isRefreshRequested(searchParams) {
  if (!searchParams || typeof searchParams.get !== 'function') return false;
  const val = searchParams.get('refresh');
  return val === '1' || val === 'true';
}

function resolveSearchParams(req, url) {
  if (url && typeof url.get === 'function') return url;
  if (url && url.searchParams && typeof url.searchParams.get === 'function') return url.searchParams;
  if (req && typeof req.get === 'function') return req;
  if (req && typeof req.url === 'string') {
    try {
      return new URL(req.url, 'http://localhost').searchParams;
    } catch (_) {}
  }
  return null;
}

function isPersonalizedRequest(req, url) {
  const auth = req && req.headers && (req.headers.authorization || req.headers.Authorization);
  if (typeof auth === 'string' && auth.trim().length > 0) return true;
  const searchParams = resolveSearchParams(req, url);
  const rawUserId = searchParams && searchParams.get('userId');
  if (typeof rawUserId === 'string') {
    const trimmed = rawUserId.trim();
    if (trimmed.length > 0 && trimmed.toLowerCase() !== 'anonymous') {
      return true;
    }
  }
  return false;
}

function isPublicCacheableCatalogPath(pathname, searchParams) {
  if (typeof pathname !== 'string' || !pathname.startsWith('/api/catalog/')) return false;
  if (pathname === '/api/catalog/stream-proxy') return false;
  if (isRefreshableCatalogSongPath(pathname) && isRefreshRequested(searchParams)) return false;
  if (PUBLIC_CACHEABLE_API_PATHS.has(pathname)) return true;
  if (/^\/api\/catalog\/songs\/[^/]+(?:\/suggestions)?$/.test(pathname)) return true;
  if (/^\/api\/catalog\/(?:albums|artists|playlists)\/[^/]+$/.test(pathname)) return true;
  return false;
}

function resolveApiCacheControl(method, pathname, statusCode = 200, req = null, url = null) {
  const searchParams = resolveSearchParams(req, url);
  if (
    method === 'GET' &&
    statusCode >= 200 &&
    statusCode < 300 &&
    (PUBLIC_CACHEABLE_API_PATHS.has(pathname) || isPublicCacheableCatalogPath(pathname, searchParams))
  ) {
    if (isRefreshableCatalogSongPath(pathname) && isRefreshRequested(searchParams)) return PRIVATE_API_CACHE_CONTROL;
    if ((pathname === '/api/music/similar' || pathname === '/api/music/artist-radio') && isPersonalizedRequest(req, url)) {
      return PRIVATE_API_CACHE_CONTROL;
    }
    if (pathname === '/api/catalog/trending') {
      return buildTrendingCacheControl();
    }
    if (
      pathname === '/api/music/similar' ||
      pathname === '/api/music/artist-radio' ||
      isPublicCacheableCatalogPath(pathname, searchParams)
    ) {
      return STREAM_URL_PUBLIC_CACHE_CONTROL;
    }
    return PUBLIC_API_CACHE_CONTROL;
  }
  return PRIVATE_API_CACHE_CONTROL;
}

function apiCacheControl(req, pathname, status, urlOrSearchParams) {
  return resolveApiCacheControl(req && req.method, pathname, status, req, urlOrSearchParams);
}

module.exports = {
  PUBLIC_CACHEABLE_API_PATHS,
  PUBLIC_API_CACHE_CONTROL,
  STREAM_URL_PUBLIC_CACHE_CONTROL,
  PRIVATE_API_CACHE_CONTROL,
  CATALOG_SONG_PATH_RE,
  isRefreshableCatalogSongPath,
  isRefreshRequested,
  resolveSearchParams,
  isPersonalizedRequest,
  isPublicCacheableCatalogPath,
  resolveApiCacheControl,
  apiCacheControl,
};
