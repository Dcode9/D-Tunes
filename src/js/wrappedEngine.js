/*
 * D'Tunes Wrapped aggregation engine.
 * Pure, framework-free module usable in both the browser and Node tests.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.DTunesWrappedEngine = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const MONTH_LABELS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const FULL_MONTH_LABELS = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'
  ];
  const DEFAULT_TRACK_MS = 210000; // 3m 30s fallback when duration metadata is missing
  const MAX_SINGLE_PLAY_MS = 3 * 60 * 60 * 1000; // 3 hours sanity cap

  function safeString(value, fallback = '') {
    if (typeof value !== 'string') return fallback;
    const trimmed = value.trim();
    return trimmed || fallback;
  }

  function safeDurationMs(rawDuration, rawDurationMs) {
    const msCandidate = Number(rawDurationMs);
    if (Number.isFinite(msCandidate) && msCandidate > 1000 && msCandidate <= MAX_SINGLE_PLAY_MS) {
      return Math.round(msCandidate);
    }
    const secCandidate = Number(rawDuration);
    if (Number.isFinite(secCandidate) && secCandidate > 1) {
      const asMs = secCandidate > 20000 ? secCandidate : secCandidate * 1000;
      if (asMs <= MAX_SINGLE_PLAY_MS) return Math.round(asMs);
    }
    return DEFAULT_TRACK_MS;
  }

  function extractArtists(artistString) {
    const raw = safeString(artistString, 'Unknown Artist');
    if (raw === 'Unknown Artist') return [raw];
    const parts = raw
      .split(/\s*(?:,|&|;|\/|\bfeat\.?\b|\bft\.?\b|\bwith\b|\bx\b)\s*/i)
      .map((s) => s.trim())
      .filter((s) => s.length > 0 && s.toLowerCase() !== 'various artists');
    return parts.length > 0 ? parts : [raw];
  }

  function normalizeSongObject(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const track = raw.dtunes_tracks && typeof raw.dtunes_tracks === 'object' ? raw.dtunes_tracks : raw;
    const id = safeString(String(track.id || raw.track_id || raw.id || ''));
    const title = safeString(track.title || track.name || raw.title || raw.name, 'Unknown Track');
    const artist = safeString(
      track.artist || track.artists || track.primaryArtists || raw.artist || raw.artists,
      'Unknown Artist'
    );
    const album = safeString(
      typeof track.album === 'string' ? track.album : (track.album?.name || raw.album || ''),
      ''
    );
    const image = safeString(
      track.artwork_url || track.image || raw.artwork_url || raw.image || '',
      ''
    );
    const durationMs = safeDurationMs(
      track.duration ?? raw.duration,
      track.duration_ms ?? raw.duration_ms
    );
    const key = id || `${title.toLowerCase()}::${artist.toLowerCase()}`;
    return {
      id: id || key,
      key,
      title,
      artist,
      album,
      image,
      duration: Math.round(durationMs / 1000),
      durationMs,
      source: safeString(track.source || raw.source, 'dtunes')
    };
  }

  function parseDate(value) {
    if (!value) return null;
    if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d;
  }

  function toDayKey(date) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function formatDayLabel(dayKey) {
    const parts = String(dayKey || '').split('-').map(Number);
    if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return dayKey || '';
    const [y, m, d] = parts;
    const monthName = FULL_MONTH_LABELS[(m || 1) - 1] || '';
    return `${monthName} ${d}, ${y}`;
  }

  function computeLongestStreak(dayKeys) {
    const uniqueSorted = Array.from(new Set(dayKeys)).sort();
    if (uniqueSorted.length === 0) return 0;
    let best = 1;
    let current = 1;
    for (let i = 1; i < uniqueSorted.length; i++) {
      const prev = new Date(`${uniqueSorted[i - 1]}T00:00:00Z`).getTime();
      const curr = new Date(`${uniqueSorted[i]}T00:00:00Z`).getTime();
      const diffDays = Math.round((curr - prev) / 86400000);
      if (diffDays === 1) {
        current += 1;
        if (current > best) best = current;
      } else if (diffDays > 1) {
        current = 1;
      }
    }
    return best;
  }

  function selectPersona({ peakPeriod, repeatRatio, uniqueArtists, totalPlays, longestStreakDays }) {
    if (peakPeriod === 'night' && totalPlays >= 5) {
      return {
        title: 'Midnight Cruiser',
        badge: 'After-Hours Listener',
        tagline: 'Your best sessions happened when the rest of the world slowed down.',
        accent: '#818cf8',
        traits: ['Late-night focus', 'Atmosphere first', 'Headphones on']
      };
    }
    if (repeatRatio >= 2.8) {
      return {
        title: 'The Deep Diver',
        badge: 'Obsessive Replay',
        tagline: 'When a track clicks, you wear it out until every beat feels like home.',
        accent: '#f59e0b',
        traits: ['High replay loyalty', 'Favorite-first queue', 'Zero skips on hits']
      };
    }
    if (uniqueArtists >= 25 && repeatRatio < 1.8) {
      return {
        title: 'Sonic Explorer',
        badge: 'Genre Hopper',
        tagline: 'You roamed across dozens of artists, always chasing the next fresh sound.',
        accent: '#34d399',
        traits: ['Wide artist range', 'Discovery driven', 'Always curious']
      };
    }
    if (peakPeriod === 'morning') {
      return {
        title: 'Morning Ritualist',
        badge: 'Sunrise Soundtrack',
        tagline: 'Music was your first spark of energy before the day even got going.',
        accent: '#fb923c',
        traits: ['Early momentum', 'Steady rhythm', 'Bright opener']
      };
    }
    if (longestStreakDays >= 7) {
      return {
        title: 'The Everyday Audiophile',
        badge: 'Unstoppable Streak',
        tagline: 'Day after day, music stayed woven into every chapter of your year.',
        accent: '#38bdf8',
        traits: ['Consistent daily plays', 'Dedicated listener', 'Always tuned in']
      };
    }
    return {
      title: 'Golden Hour Dreamer',
      badge: 'Vibe Curator',
      tagline: 'You balanced comfort favorites with fresh discoveries all year long.',
      accent: '#f472b6',
      traits: ['Balanced taste', 'Mood-driven sessions', 'Curated flow']
    };
  }

  function computeWrapped(options = {}) {
    const year = Number(options.year) || 2026;
    const history = Array.isArray(options.history) ? options.history : [];
    const listeningStats = Array.isArray(options.listeningStats) ? options.listeningStats : [];
    const listeningDaily = Array.isArray(options.listeningDaily) ? options.listeningDaily : [];
    const likesCount = Number.isFinite(Number(options.likesCount)) ? Number(options.likesCount) : 0;
    const playlistsCount = Number.isFinite(Number(options.playlistsCount)) ? Number(options.playlistsCount) : 0;
    const userName = safeString(options.userName, '');

    const trackMap = new Map();
    const monthly = MONTH_LABELS.map((label, idx) => ({
      month: idx,
      label,
      fullLabel: FULL_MONTH_LABELS[idx],
      plays: 0,
      durationMs: 0
    }));
    const dailyMap = new Map();
    const clockBuckets = { morning: 0, afternoon: 0, evening: 0, night: 0 };
    const hourCounts = new Array(24).fill(0);

    let historyPlays = 0;
    let historyDurationMs = 0;

    for (const row of history) {
      const song = normalizeSongObject(row);
      if (!song) continue;
      const playedAt = parseDate(row.played_at || row.playedAt || row.timestamp || row.created_at);
      if (playedAt && playedAt.getFullYear() !== year) {
        continue;
      }

      const playMs = safeDurationMs(row.duration ?? song.duration, row.duration_ms ?? song.durationMs);
      historyPlays += 1;
      historyDurationMs += playMs;

      const existing = trackMap.get(song.key) || {
        ...song,
        historyPlays: 0,
        historyDurationMs: 0,
        statsPlays: 0,
        statsDurationMs: 0
      };
      existing.historyPlays += 1;
      existing.historyDurationMs += playMs;
      if (!existing.image && song.image) existing.image = song.image;
      if (!existing.album && song.album) existing.album = song.album;
      trackMap.set(song.key, existing);

      if (playedAt) {
        const mIdx = playedAt.getMonth();
        monthly[mIdx].plays += 1;
        monthly[mIdx].durationMs += playMs;

        const dKey = toDayKey(playedAt);
        const dayEntry = dailyMap.get(dKey) || { date: dKey, plays: 0, durationMs: 0 };
        dayEntry.plays += 1;
        dayEntry.durationMs += playMs;
        dailyMap.set(dKey, dayEntry);

        const hour = playedAt.getHours();
        hourCounts[hour] += 1;
        if (hour >= 5 && hour < 12) clockBuckets.morning += 1;
        else if (hour >= 12 && hour < 17) clockBuckets.afternoon += 1;
        else if (hour >= 17 && hour < 22) clockBuckets.evening += 1;
        else clockBuckets.night += 1;
      }
    }

    // Merge dtunes_listening_daily for target year so Android/cloud daily totals are reflected
    let dailyTotalPlays = 0;
    let dailyTotalDurationMs = 0;
    const dailyMonthly = MONTH_LABELS.map(() => ({ plays: 0, durationMs: 0 }));

    for (const row of listeningDaily) {
      if (!row || !row.day) continue;
      const dayStr = String(row.day).slice(0, 10);
      if (!dayStr.startsWith(`${year}-`)) continue;
      const plays = Math.max(0, Number(row.play_count) || 0);
      const durMs = Math.max(0, Number(row.total_duration_ms) || 0);
      if (plays === 0 && durMs === 0) continue;

      dailyTotalPlays += plays;
      dailyTotalDurationMs += durMs;

      const monthNum = Number(dayStr.slice(5, 7)) - 1;
      if (monthNum >= 0 && monthNum < 12) {
        dailyMonthly[monthNum].plays += plays;
        dailyMonthly[monthNum].durationMs += durMs;
      }

      const existingDay = dailyMap.get(dayStr) || { date: dayStr, plays: 0, durationMs: 0 };
      existingDay.plays = Math.max(existingDay.plays, plays);
      existingDay.durationMs = Math.max(existingDay.durationMs, durMs);
      dailyMap.set(dayStr, existingDay);
    }

    for (let i = 0; i < 12; i++) {
      monthly[i].plays = Math.max(monthly[i].plays, dailyMonthly[i].plays);
      monthly[i].durationMs = Math.max(monthly[i].durationMs, dailyMonthly[i].durationMs);
    }

    // Merge dtunes_listening_stats (filtered to tracks played in target year or when history is empty)
    let statsTotalPlays = 0;
    let statsTotalDurationMs = 0;
    for (const row of listeningStats) {
      const song = normalizeSongObject(row);
      if (!song) continue;
      const lastPlayed = parseDate(row.last_played_at || row.lastPlayedAt);
      if (lastPlayed && lastPlayed.getFullYear() !== year && historyPlays > 0) {
        continue;
      }
      const pCount = Math.max(0, Number(row.play_count) || 0);
      const tMs = Math.max(0, Number(row.total_duration_ms) || (pCount * song.durationMs));
      if (pCount === 0 && tMs === 0) continue;

      statsTotalPlays += pCount;
      statsTotalDurationMs += tMs;

      const existing = trackMap.get(song.key) || {
        ...song,
        historyPlays: 0,
        historyDurationMs: 0,
        statsPlays: 0,
        statsDurationMs: 0
      };
      existing.statsPlays = Math.max(existing.statsPlays, pCount);
      existing.statsDurationMs = Math.max(existing.statsDurationMs, tMs);
      if (!existing.image && song.image) existing.image = song.image;
      if (!existing.album && song.album) existing.album = song.album;
      trackMap.set(song.key, existing);
    }

    // Finalize per-track rankings
    const rankedTracks = Array.from(trackMap.values())
      .map((t) => {
        const playCount = Math.max(t.historyPlays, t.statsPlays);
        const totalDurationMs = Math.max(t.historyDurationMs, t.statsDurationMs, playCount * t.durationMs);
        return {
          id: t.id,
          title: t.title,
          artist: t.artist,
          album: t.album,
          image: t.image,
          duration: t.duration,
          source: t.source,
          playCount,
          totalDurationMs,
          totalMinutes: Math.max(1, Math.round(totalDurationMs / 60000))
        };
      })
      .filter((t) => t.playCount > 0)
      .sort((a, b) => b.playCount - a.playCount || b.totalDurationMs - a.totalDurationMs);

    const trackSumPlays = rankedTracks.reduce((sum, t) => sum + t.playCount, 0);
    const trackSumDurationMs = rankedTracks.reduce((sum, t) => sum + t.totalDurationMs, 0);

    const totalPlays = Math.max(historyPlays, dailyTotalPlays, statsTotalPlays, trackSumPlays);
    const totalDurationMs = Math.max(historyDurationMs, dailyTotalDurationMs, statsTotalDurationMs, trackSumDurationMs);
    const totalMinutes = totalPlays > 0 ? Math.max(1, Math.round(totalDurationMs / 60000)) : 0;
    const totalHours = Number((totalMinutes / 60).toFixed(1));

    // Aggregate artists
    const artistMap = new Map();
    for (const track of rankedTracks) {
      const names = extractArtists(track.artist);
      for (const name of names) {
        const key = name.toLowerCase();
        const entry = artistMap.get(key) || {
          name,
          playCount: 0,
          totalDurationMs: 0,
          image: '',
          topTrackTitle: '',
          topTrackPlays: 0
        };
        entry.playCount += track.playCount;
        entry.totalDurationMs += track.totalDurationMs;
        if (!entry.image && track.image) entry.image = track.image;
        if (track.playCount > entry.topTrackPlays) {
          entry.topTrackPlays = track.playCount;
          entry.topTrackTitle = track.title;
          if (track.image) entry.image = track.image;
        }
        artistMap.set(key, entry);
      }
    }

    const allArtists = Array.from(artistMap.values()).sort(
      (a, b) => b.playCount - a.playCount || b.totalDurationMs - a.totalDurationMs
    );
    const artistTotalPlays = allArtists.reduce((sum, a) => sum + a.playCount, 0) || 1;
    const topArtists = allArtists.slice(0, 5).map((a) => ({
      name: a.name,
      playCount: a.playCount,
      totalMinutes: Math.max(1, Math.round(a.totalDurationMs / 60000)),
      sharePct: Math.min(100, Math.max(1, Math.round((a.playCount / artistTotalPlays) * 100))),
      image: a.image,
      topTrackTitle: a.topTrackTitle
    }));

    // Top album
    const albumMap = new Map();
    for (const track of rankedTracks) {
      if (!track.album) continue;
      const key = track.album.toLowerCase();
      const entry = albumMap.get(key) || {
        name: track.album,
        artist: track.artist,
        image: track.image,
        playCount: 0
      };
      entry.playCount += track.playCount;
      if (!entry.image && track.image) entry.image = track.image;
      albumMap.set(key, entry);
    }
    const topAlbum = Array.from(albumMap.values())
      .sort((a, b) => b.playCount - a.playCount)[0] || null;

    // Monthly & daily peaks
    const peakMonthValue = monthly.reduce((max, m) => Math.max(max, m.durationMs || m.plays), 0);
    const monthlyActivity = monthly.map((m) => ({
      month: m.month,
      label: m.label,
      fullLabel: m.fullLabel,
      plays: m.plays,
      minutes: Math.round(m.durationMs / 60000),
      pctOfPeak: peakMonthValue > 0
        ? Math.max(m.plays > 0 ? 12 : 4, Math.round(((m.durationMs || m.plays) / peakMonthValue) * 100))
        : 4
    }));

    const peakMonth = monthlyActivity
      .slice()
      .sort((a, b) => b.minutes - a.minutes || b.plays - a.plays)[0] || null;

    const dailyList = Array.from(dailyMap.values());
    const peakDayRaw = dailyList
      .slice()
      .sort((a, b) => b.durationMs - a.durationMs || b.plays - a.plays)[0] || null;
    const peakDay = peakDayRaw
      ? {
          date: peakDayRaw.date,
          label: formatDayLabel(peakDayRaw.date),
          plays: peakDayRaw.plays,
          minutes: Math.max(1, Math.round(peakDayRaw.durationMs / 60000))
        }
      : null;

    const activeDays = dailyList.length;
    const longestStreakDays = computeLongestStreak(dailyList.map((d) => d.date));

    // Listening clock
    const periodEntries = Object.entries(clockBuckets).sort((a, b) => b[1] - a[1]);
    const peakPeriod = periodEntries[0] && periodEntries[0][1] > 0 ? periodEntries[0][0] : 'evening';
    let peakHour = 20;
    let peakHourCount = 0;
    for (let h = 0; h < 24; h++) {
      if (hourCounts[h] > peakHourCount) {
        peakHourCount = hourCounts[h];
        peakHour = h;
      }
    }

    const uniqueTracks = rankedTracks.length;
    const uniqueArtists = allArtists.length;
    const repeatRatio = uniqueTracks > 0 ? Number((totalPlays / uniqueTracks).toFixed(2)) : 0;

    const persona = selectPersona({
      peakPeriod,
      repeatRatio,
      uniqueArtists,
      totalPlays,
      longestStreakDays
    });

    const equivalentAlbums = Math.max(1, Math.round(totalMinutes / 42));
    const funFact = totalMinutes >= 1440
      ? `That's ${(totalMinutes / 1440).toFixed(1)} nonstop days of music — about ${equivalentAlbums} full albums.`
      : `That's ${totalHours} hours of music — roughly ${equivalentAlbums} full albums end to end.`;

    return {
      year,
      userName,
      hasData: totalPlays > 0,
      totalMinutes,
      totalHours,
      totalPlays,
      uniqueTracks,
      uniqueArtists,
      activeDays,
      longestStreakDays,
      likesCount,
      playlistsCount,
      repeatRatio,
      funFact,
      topSong: rankedTracks[0] || null,
      topSongs: rankedTracks.slice(0, 25),
      topArtist: topArtists[0] || null,
      topArtists,
      topAlbum,
      monthlyActivity,
      peakMonth: peakMonth && peakMonth.plays > 0 ? peakMonth : null,
      peakDay,
      listeningClock: {
        ...clockBuckets,
        peakPeriod,
        peakHour
      },
      persona
    };
  }

  function buildDemoWrapped(year = 2026) {
    const demoTracks = [
      { id: 'demo-1', title: 'Midnight Reverie', artist: 'Arijit Singh, Pritam', album: 'After Hours Sessions', duration: 242, image: '' },
      { id: 'demo-2', title: 'Velvet Horizon', artist: 'The Weeknd', album: 'Neon Echoes', duration: 218, image: '' },
      { id: 'demo-3', title: 'Chasing Starlight', artist: 'Arctic Monkeys', album: 'Late Drives', duration: 204, image: '' },
      { id: 'demo-4', title: 'Monsoon Static', artist: 'Anuv Jain', album: 'Quiet Rain', duration: 229, image: '' },
      { id: 'demo-5', title: 'Glass Skyline', artist: 'Tame Impala', album: 'Currents Live', duration: 265, image: '' },
      { id: 'demo-6', title: 'Golden Cassette', artist: 'Arijit Singh', album: 'Unplugged 26', duration: 234, image: '' },
      { id: 'demo-7', title: 'City Lights Fade', artist: 'Coldplay', album: 'Moon Music', duration: 211, image: '' },
      { id: 'demo-8', title: 'Paper Planes at Dusk', artist: 'Prateek Kuhad', album: 'Silhouettes', duration: 198, image: '' }
    ];
    const counts = [68, 52, 41, 35, 29, 24, 18, 14];
    const history = [];
    const daily = [];
    const monthWeights = [18, 15, 22, 20, 26, 30, 34, 28, 25, 38, 42, 24];

    for (let m = 0; m < 12; m++) {
      const mStr = String(m + 1).padStart(2, '0');
      for (let d = 1; d <= 12; d++) {
        const dStr = String(d).padStart(2, '0');
        const plays = Math.max(1, Math.round((monthWeights[m] / 12) + (d % 3)));
        daily.push({
          day: `${year}-${mStr}-${dStr}`,
          play_count: plays,
          total_duration_ms: plays * 225000
        });
      }
    }

    demoTracks.forEach((track, idx) => {
      const n = counts[idx];
      for (let i = 0; i < n; i++) {
        const month = String(((idx * 2 + i) % 12) + 1).padStart(2, '0');
        const day = String(((i * 3) % 24) + 1).padStart(2, '0');
        const hour = String((21 + (i % 4)) % 24).padStart(2, '0');
        history.push({
          ...track,
          played_at: `${year}-${month}-${day}T${hour}:15:00.000Z`
        });
      }
    });

    const result = computeWrapped({
      year,
      history,
      listeningDaily: daily,
      likesCount: 47,
      playlistsCount: 9,
      userName: 'Preview Listener'
    });
    result.isDemo = true;
    return result;
  }

  return {
    computeWrapped,
    buildDemoWrapped,
    extractArtists,
    computeLongestStreak,
    formatDayLabel
  };
});
