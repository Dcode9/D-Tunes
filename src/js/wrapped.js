/*
 * D'Tunes Wrapped 2026 — Interactive Story Controller & Share Card Renderer
 */
(function () {
  const WRAPPED_YEAR = 2026;
  const SLIDE_DURATION_MS = 7000;

  const SLIDE_THEMES = [
    { glow1: 'rgba(129, 140, 248, 0.36)', glow2: 'rgba(244, 114, 182, 0.24)' }, // Intro
    { glow1: 'rgba(56, 189, 248, 0.34)', glow2: 'rgba(99, 102, 241, 0.24)' },  // Minutes
    { glow1: 'rgba(52, 211, 153, 0.32)', glow2: 'rgba(56, 189, 248, 0.22)' },  // Rhythm
    { glow1: 'rgba(251, 191, 36, 0.34)', glow2: 'rgba(244, 63, 94, 0.24)' },   // Top Song
    { glow1: 'rgba(244, 114, 182, 0.32)', glow2: 'rgba(168, 85, 247, 0.24)' }, // Top 5 Songs
    { glow1: 'rgba(168, 85, 247, 0.36)', glow2: 'rgba(56, 189, 248, 0.22)' },  // Top Artist
    { glow1: 'rgba(251, 146, 60, 0.32)', glow2: 'rgba(236, 72, 153, 0.24)' },  // Top 5 Artists
    { glow1: 'rgba(99, 102, 241, 0.38)', glow2: 'rgba(45, 212, 191, 0.24)' },  // Persona
    { glow1: 'rgba(255, 255, 255, 0.22)', glow2: 'rgba(129, 140, 248, 0.28)' } // Finale Card
  ];

  const appState = {
    wrapped: null,
    slides: [],
    currentIndex: 0,
    paused: false,
    progressRaf: null,
    slideStartedAt: 0,
    elapsedBeforePause: 0,
    session: null,
    savedPlaylist: false
  };

  function $(id) {
    return document.getElementById(id);
  }

  function escapeHtml(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatNumber(n) {
    return Number(n || 0).toLocaleString('en-US');
  }

  function initialsOf(text) {
    const clean = String(text || 'D').trim();
    const parts = clean.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
    return clean.slice(0, 2).toUpperCase();
  }

  function showToast(msg) {
    const el = $('wrapped-toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(showToast._timer);
    showToast._timer = setTimeout(() => el.classList.remove('show'), 2800);
  }

  function readLocalHistory() {
    try {
      const raw = localStorage.getItem('playHistory');
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch (_) {
      return [];
    }
  }

  function renderArtwork(image, fallbackText, extraClass = '') {
    if (image) {
      return `<img src="${escapeHtml(image)}" alt="${escapeHtml(fallbackText)}" loading="eager" onerror="this.remove()">`;
    }
    return `<div class="art-fallback ${extraClass}">${escapeHtml(initialsOf(fallbackText))}</div>`;
  }

  function buildSlides(w) {
    const slides = [];

    // 1. Intro
    slides.push({
      themeIdx: 0,
      render: () => `
        <div class="slide-body">
          <span class="kicker">D'Tunes Wrapped • ${w.year}</span>
          <h1 class="slide-title">Your ${w.year},<br>in sound.</h1>
          <p class="slide-sub">
            ${w.userName ? `Ready, ${escapeHtml(w.userName)}? ` : ''}Every late-night replay, favorite artist, and rhythm that defined your year on D'Tunes.
          </p>
          <div class="glass-card" style="margin-top:8px;">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;">
              <div>
                <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;color:rgba(255,255,255,0.55);">Total Plays</div>
                <div style="font-size:28px;font-weight:800;letter-spacing:-0.03em;margin-top:2px;">${formatNumber(w.totalPlays)}</div>
              </div>
              <div style="text-align:right;">
                <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;color:rgba(255,255,255,0.55);">Unique Tracks</div>
                <div style="font-size:28px;font-weight:800;letter-spacing:-0.03em;margin-top:2px;">${formatNumber(w.uniqueTracks)}</div>
              </div>
            </div>
          </div>
        </div>
      `
    });

    // 2. Minutes Listened
    slides.push({
      themeIdx: 1,
      render: () => `
        <div class="slide-body">
          <span class="kicker">Time Together</span>
          <div class="big-stat">${formatNumber(w.totalMinutes)}</div>
          <h2 class="slide-title" style="font-size:clamp(1.6rem,6.5vw,2.1rem);margin-top:-10px;">minutes listened</h2>
          <p class="slide-sub">${escapeHtml(w.funFact)}</p>
          <div class="stat-grid">
            <div class="stat-tile">
              <div class="val">${formatNumber(w.totalHours)}</div>
              <div class="lbl">Hours Played</div>
            </div>
            <div class="stat-tile">
              <div class="val">${formatNumber(w.uniqueArtists)}</div>
              <div class="lbl">Artists Explored</div>
            </div>
          </div>
        </div>
      `
    });

    // 3. Monthly Rhythm & Streak
    slides.push({
      themeIdx: 2,
      render: () => {
        const peakMonthName = w.peakMonth ? w.peakMonth.fullLabel : 'This Year';
        const peakMonthMins = w.peakMonth ? `${formatNumber(w.peakMonth.minutes)} min` : '';
        const barsHtml = (w.monthlyActivity || []).map((m) => {
          const isPeak = w.peakMonth && m.month === w.peakMonth.month;
          return `
            <div class="month-col ${isPeak ? 'peak' : ''}">
              <div class="month-bar" style="height:${m.pctOfPeak}%"></div>
              <span class="month-lbl">${m.label.slice(0, 1)}</span>
            </div>
          `;
        }).join('');
        return `
          <div class="slide-body">
            <span class="kicker">Your Listening Rhythm</span>
            <h2 class="slide-title">${escapeHtml(peakMonthName)} hit hardest.</h2>
            <p class="slide-sub">
              ${w.peakMonth ? `You logged ${peakMonthMins} across ${formatNumber(w.peakMonth.plays)} plays in ${escapeHtml(peakMonthName)}.` : 'Your year had a steady pulse from start to finish.'}
            </p>
            <div class="month-bars" aria-label="Monthly listening chart">${barsHtml}</div>
            <div class="stat-grid">
              <div class="stat-tile">
                <div class="val">${w.longestStreakDays > 0 ? `${w.longestStreakDays}d` : `${w.activeDays}d`}</div>
                <div class="lbl">${w.longestStreakDays > 0 ? 'Longest Streak' : 'Active Days'}</div>
              </div>
              <div class="stat-tile">
                <div class="val" style="font-size:17px;line-height:1.2;">${w.peakDay ? escapeHtml(w.peakDay.label.replace(`, ${w.year}`, '')) : 'All Year'}</div>
                <div class="lbl">${w.peakDay ? `Peak Day (${w.peakDay.minutes}m)` : 'Peak Session'}</div>
              </div>
            </div>
          </div>
        `;
      }
    });

    // 4. Top Song (#1)
    if (w.topSong) {
      slides.push({
        themeIdx: 3,
        render: () => `
          <div class="slide-body" style="text-align:center;">
            <span class="kicker" style="align-self:center;">Your #1 Song</span>
            <div class="hero-art-wrap">
              ${renderArtwork(w.topSong.image, w.topSong.title)}
            </div>
            <div>
              <h2 class="slide-title" style="font-size:clamp(1.65rem,6.8vw,2.2rem);">${escapeHtml(w.topSong.title)}</h2>
              <p class="slide-sub" style="margin-top:6px;">${escapeHtml(w.topSong.artist)}</p>
            </div>
            <div class="glass-card" style="display:flex;justify-content:space-around;gap:12px;">
              <div>
                <div style="font-size:24px;font-weight:800;">${formatNumber(w.topSong.playCount)}</div>
                <div style="font-size:11px;color:rgba(255,255,255,0.6);text-transform:uppercase;letter-spacing:0.06em;">Plays</div>
              </div>
              <div style="width:1px;background:rgba(255,255,255,0.12);"></div>
              <div>
                <div style="font-size:24px;font-weight:800;">${formatNumber(w.topSong.totalMinutes)}</div>
                <div style="font-size:11px;color:rgba(255,255,255,0.6);text-transform:uppercase;letter-spacing:0.06em;">Minutes</div>
              </div>
            </div>
          </div>
        `
      });
    }

    // 5. Top 5 Songs
    if (w.topSongs && w.topSongs.length > 1) {
      slides.push({
        themeIdx: 4,
        render: () => {
          const rows = w.topSongs.slice(0, 5).map((song, idx) => `
            <div class="rank-item ${idx === 0 ? 'top' : ''}">
              <span class="rank-num">${idx + 1}</span>
              <div class="rank-thumb">${renderArtwork(song.image, song.title)}</div>
              <div class="rank-meta">
                <div class="rank-name">${escapeHtml(song.title)}</div>
                <div class="rank-sub">${escapeHtml(song.artist)}</div>
              </div>
              <span class="rank-count">${formatNumber(song.playCount)}×</span>
            </div>
          `).join('');
          return `
            <div class="slide-body">
              <span class="kicker">On Heavy Rotation</span>
              <h2 class="slide-title" style="font-size:clamp(1.7rem,6.5vw,2.2rem);">Your Top Songs</h2>
              <div class="rank-list">${rows}</div>
            </div>
          `;
        }
      });
    }

    // 6. Top Artist (#1)
    if (w.topArtist) {
      slides.push({
        themeIdx: 5,
        render: () => `
          <div class="slide-body" style="text-align:center;">
            <span class="kicker" style="align-self:center;">Your #1 Artist</span>
            <div class="hero-art-wrap round">
              ${renderArtwork(w.topArtist.image, w.topArtist.name)}
            </div>
            <div>
              <h2 class="slide-title" style="font-size:clamp(1.85rem,7.2vw,2.45rem);">${escapeHtml(w.topArtist.name)}</h2>
              <p class="slide-sub" style="margin-top:6px;">
                ${w.topArtist.sharePct}% of your plays${w.topArtist.topTrackTitle ? ` • led by ${escapeHtml(w.topArtist.topTrackTitle)}` : ''}
              </p>
            </div>
            <div class="glass-card" style="display:flex;justify-content:space-around;gap:12px;">
              <div>
                <div style="font-size:24px;font-weight:800;">${formatNumber(w.topArtist.playCount)}</div>
                <div style="font-size:11px;color:rgba(255,255,255,0.6);text-transform:uppercase;letter-spacing:0.06em;">Plays</div>
              </div>
              <div style="width:1px;background:rgba(255,255,255,0.12);"></div>
              <div>
                <div style="font-size:24px;font-weight:800;">${formatNumber(w.topArtist.totalMinutes)}</div>
                <div style="font-size:11px;color:rgba(255,255,255,0.6);text-transform:uppercase;letter-spacing:0.06em;">Minutes</div>
              </div>
            </div>
          </div>
        `
      });
    }

    // 7. Top 5 Artists
    if (w.topArtists && w.topArtists.length > 1) {
      slides.push({
        themeIdx: 6,
        render: () => {
          const maxPlays = Math.max(1, w.topArtists[0]?.playCount || 1);
          const rows = w.topArtists.slice(0, 5).map((artist, idx) => {
            const pct = Math.max(14, Math.round((artist.playCount / maxPlays) * 100));
            return `
              <div class="rank-item ${idx === 0 ? 'top' : ''}">
                <span class="rank-num">${idx + 1}</span>
                <div class="rank-thumb round">${renderArtwork(artist.image, artist.name)}</div>
                <div class="rank-meta">
                  <div class="rank-name">${escapeHtml(artist.name)}</div>
                  <div class="artist-bar-track"><div class="artist-bar-fill" style="width:${pct}%"></div></div>
                </div>
                <span class="rank-count">${formatNumber(artist.playCount)}</span>
              </div>
            `;
          }).join('');
          return `
            <div class="slide-body">
              <span class="kicker">Inner Circle</span>
              <h2 class="slide-title" style="font-size:clamp(1.7rem,6.5vw,2.2rem);">Your Top Artists</h2>
              <div class="rank-list">${rows}</div>
            </div>
          `;
        }
      });
    }

    // 8. Listening Persona
    slides.push({
      themeIdx: 7,
      render: () => {
        const p = w.persona || {};
        const traits = (p.traits || []).map((t) => `<span class="trait-pill">${escapeHtml(t)}</span>`).join('');
        const peakPeriodLabel = {
          morning: 'Morning (5 AM – 12 PM)',
          afternoon: 'Afternoon (12 PM – 5 PM)',
          evening: 'Evening (5 PM – 10 PM)',
          night: 'Late Night (10 PM – 5 AM)'
        }[w.listeningClock?.peakPeriod] || 'All Day';

        return `
          <div class="slide-body">
            <span class="kicker">Your Listening Persona</span>
            <h2 class="slide-title">${escapeHtml(p.title || 'Vibe Curator')}</h2>
            <p class="slide-sub">${escapeHtml(p.tagline || '')}</p>
            <div class="trait-row">${traits}</div>
            <div class="glass-card" style="margin-top:4px;">
              <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;color:rgba(255,255,255,0.55);">Peak Listening Window</div>
              <div style="font-size:18px;font-weight:700;margin-top:4px;">${escapeHtml(peakPeriodLabel)}</div>
              <div style="font-size:12px;color:rgba(255,255,255,0.62);margin-top:4px;">
                Average ${w.repeatRatio || 1} plays per song across ${formatNumber(w.uniqueTracks)} tracks
              </div>
            </div>
          </div>
        `;
      }
    });

    // 9. Shareable Summary Card & Actions
    slides.push({
      themeIdx: 8,
      noAutoAdvance: true,
      render: () => {
        const songItems = (w.topSongs || []).slice(0, 5)
          .map((s, i) => `<li>${i + 1}. ${escapeHtml(s.title)}</li>`).join('');
        const artistItems = (w.topArtists || []).slice(0, 5)
          .map((a, i) => `<li>${i + 1}. ${escapeHtml(a.name)}</li>`).join('');
        const canSavePlaylist = Boolean(appState.session && !w.isDemo && w.topSongs?.length);

        return `
          <div class="slide-body" style="justify-content:space-between;gap:14px;">
            <div>
              <span class="kicker">Share Your Year</span>
              <h2 class="slide-title" style="font-size:clamp(1.6rem,6vw,2rem);margin-top:10px;">Your ${w.year} Wrapped</h2>
            </div>

            <div class="summary-card-preview">
              <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;">
                <div>
                  <div style="font-size:11px;font-weight:800;letter-spacing:0.08em;text-transform:uppercase;color:rgba(255,255,255,0.6);">D'Tunes Wrapped ${w.year}</div>
                  <div style="font-size:20px;font-weight:800;margin-top:2px;">${formatNumber(w.totalMinutes)} mins</div>
                </div>
                <span class="trait-pill" style="font-size:11px;">${escapeHtml(w.persona?.title || 'Listener')}</span>
              </div>

              <div class="summary-cols">
                <div class="summary-col">
                  <h4>Top Songs</h4>
                  <ul>${songItems || '<li>—</li>'}</ul>
                </div>
                <div class="summary-col">
                  <h4>Top Artists</h4>
                  <ul>${artistItems || '<li>—</li>'}</ul>
                </div>
              </div>

              <div style="display:flex;align-items:center;justify-content:space-between;font-size:11px;color:rgba(255,255,255,0.52);border-top:1px solid rgba(255,255,255,0.1);padding-top:10px;">
                <span>${formatNumber(w.totalPlays)} plays • ${formatNumber(w.uniqueArtists)} artists</span>
                <span>tunes.d-verse.in/wrapped</span>
              </div>
            </div>

            <div class="btn-stack" data-interactive="true">
              <div class="btn-row">
                <button type="button" id="btn-download-card" class="btn-primary">Download Card</button>
                <button type="button" id="btn-share-card" class="btn-secondary">Share</button>
              </div>
              ${canSavePlaylist ? `
                <button type="button" id="btn-save-playlist" class="btn-secondary" ${appState.savedPlaylist ? 'disabled' : ''}>
                  ${appState.savedPlaylist ? 'Saved "Your Top Songs 2026"' : 'Save "Your Top Songs 2026" Playlist'}
                </button>
              ` : ''}
              <a href="/" class="btn-secondary">Back to D'Tunes</a>
            </div>
          </div>
        `;
      }
    });

    return slides;
  }

  function renderProgressBars() {
    const container = $('story-progress');
    if (!container) return;
    container.innerHTML = appState.slides
      .map((_, i) => `<div class="progress-seg" data-seg="${i}"><div class="progress-fill"></div></div>`)
      .join('');
  }

  function updateTheme(themeIdx) {
    const theme = SLIDE_THEMES[themeIdx] || SLIDE_THEMES[0];
    document.documentElement.style.setProperty('--slide-glow', theme.glow1);
    document.documentElement.style.setProperty('--slide-glow-2', theme.glow2);
  }

  function stopProgressLoop() {
    if (appState.progressRaf) {
      cancelAnimationFrame(appState.progressRaf);
      appState.progressRaf = null;
    }
  }

  function startProgressLoop() {
    stopProgressLoop();
    const slide = appState.slides[appState.currentIndex];
    const segs = document.querySelectorAll('.progress-seg');
    segs.forEach((seg, idx) => {
      const fill = seg.querySelector('.progress-fill');
      seg.classList.toggle('done', idx < appState.currentIndex);
      if (idx < appState.currentIndex) {
        fill.style.width = '100%';
      } else if (idx > appState.currentIndex) {
        fill.style.width = '0%';
      }
    });

    const activeFill = segs[appState.currentIndex]?.querySelector('.progress-fill');
    if (!activeFill) return;

    if (slide?.noAutoAdvance) {
      activeFill.style.width = '100%';
      return;
    }

    appState.slideStartedAt = performance.now() - appState.elapsedBeforePause;

    const tick = (now) => {
      if (appState.paused) return;
      const elapsed = now - appState.slideStartedAt;
      const pct = Math.min(100, (elapsed / SLIDE_DURATION_MS) * 100);
      activeFill.style.width = `${pct}%`;
      if (elapsed >= SLIDE_DURATION_MS) {
        if (appState.currentIndex < appState.slides.length - 1) {
          goToSlide(appState.currentIndex + 1);
        }
        return;
      }
      appState.progressRaf = requestAnimationFrame(tick);
    };

    appState.progressRaf = requestAnimationFrame(tick);
  }

  function goToSlide(index) {
    if (!appState.slides.length) return;
    const clamped = Math.max(0, Math.min(appState.slides.length - 1, index));
    appState.currentIndex = clamped;
    appState.elapsedBeforePause = 0;

    const slide = appState.slides[clamped];
    updateTheme(slide.themeIdx);

    const viewport = $('story-viewport');
    if (viewport) {
      viewport.innerHTML = `<div class="slide-enter" style="display:flex;flex-direction:column;flex:1;">${slide.render()}</div>`;
      viewport.scrollTop = 0;
    }

    const hint = $('tap-hint-counter');
    if (hint) hint.textContent = `${clamped + 1} / ${appState.slides.length}`;

    bindSlideButtons();
    startProgressLoop();
  }

  function togglePause(forceState) {
    const nextPaused = typeof forceState === 'boolean' ? forceState : !appState.paused;
    if (nextPaused === appState.paused) return;
    appState.paused = nextPaused;
    const btn = $('btn-pause');
    if (btn) {
      btn.setAttribute('aria-label', appState.paused ? 'Resume story' : 'Pause story');
      btn.innerHTML = appState.paused
        ? '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><polygon points="6 4 20 12 6 20 6 4"/></svg>'
        : '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/></svg>';
    }
    if (appState.paused) {
      appState.elapsedBeforePause = performance.now() - appState.slideStartedAt;
      stopProgressLoop();
    } else {
      startProgressLoop();
    }
  }

  async function renderShareCardBlob(w) {
    const canvas = document.createElement('canvas');
    canvas.width = 1080;
    canvas.height = 1920;
    const ctx = canvas.getContext('2d');

    // Pitch-black Mezzotint base
    ctx.fillStyle = '#050506';
    ctx.fillRect(0, 0, 1080, 1920);

    // Ambient radial glows
    const g1 = ctx.createRadialGradient(220, 260, 40, 220, 260, 720);
    g1.addColorStop(0, 'rgba(129, 140, 248, 0.42)');
    g1.addColorStop(1, 'rgba(5, 5, 6, 0)');
    ctx.fillStyle = g1;
    ctx.fillRect(0, 0, 1080, 1920);

    const g2 = ctx.createRadialGradient(880, 1520, 40, 880, 1520, 700);
    g2.addColorStop(0, 'rgba(244, 114, 182, 0.30)');
    g2.addColorStop(1, 'rgba(5, 5, 6, 0)');
    ctx.fillStyle = g2;
    ctx.fillRect(0, 0, 1080, 1920);

    // Subtle rounded inner glass frame
    const drawRoundRect = (x, y, rw, rh, r) => {
      ctx.beginPath();
      ctx.moveTo(x + r, y);
      ctx.arcTo(x + rw, y, x + rw, y + rh, r);
      ctx.arcTo(x + rw, y + rh, x, y + rh, r);
      ctx.arcTo(x, y + rh, x, y, r);
      ctx.arcTo(x, y, x + rw, y, r);
      ctx.closePath();
    };

    drawRoundRect(68, 86, 944, 1748, 56);
    ctx.fillStyle = 'rgba(18, 18, 24, 0.78)';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
    ctx.stroke();

    // Header
    ctx.fillStyle = 'rgba(255, 255, 255, 0.65)';
    ctx.font = '700 28px Inter, -apple-system, sans-serif';
    ctx.fillText(`D'TUNES WRAPPED • ${w.year}`, 128, 184);

    ctx.fillStyle = '#ffffff';
    ctx.font = '800 84px Inter, -apple-system, sans-serif';
    ctx.fillText(`${formatNumber(w.totalMinutes)}`, 128, 300);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.72)';
    ctx.font = '600 36px Inter, -apple-system, sans-serif';
    ctx.fillText('minutes listened', 128, 358);

    // Persona badge
    drawRoundRect(128, 408, 460, 68, 34);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.12)';
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.font = '700 28px Inter, -apple-system, sans-serif';
    ctx.fillText(w.persona?.title || 'Vibe Curator', 162, 452);

    // Divider
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.12)';
    ctx.beginPath();
    ctx.moveTo(128, 536);
    ctx.lineTo(952, 536);
    ctx.stroke();

    const clipText = (str, maxLen) => {
      const s = String(str || '');
      return s.length > maxLen ? `${s.slice(0, maxLen - 1)}…` : s;
    };

    // Top Songs
    ctx.fillStyle = 'rgba(255, 255, 255, 0.55)';
    ctx.font = '800 26px Inter, -apple-system, sans-serif';
    ctx.fillText('TOP SONGS', 128, 604);

    (w.topSongs || []).slice(0, 5).forEach((song, idx) => {
      const y = 674 + idx * 88;
      ctx.fillStyle = idx === 0 ? '#ffffff' : 'rgba(255, 255, 255, 0.88)';
      ctx.font = idx === 0 ? '800 36px Inter, -apple-system, sans-serif' : '600 32px Inter, -apple-system, sans-serif';
      ctx.fillText(`${idx + 1}. ${clipText(song.title, 34)}`, 128, y);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.52)';
      ctx.font = '500 24px Inter, -apple-system, sans-serif';
      ctx.fillText(`${clipText(song.artist, 40)} • ${song.playCount} plays`, 166, y + 32);
    });

    // Top Artists
    ctx.fillStyle = 'rgba(255, 255, 255, 0.55)';
    ctx.font = '800 26px Inter, -apple-system, sans-serif';
    ctx.fillText('TOP ARTISTS', 128, 1180);

    (w.topArtists || []).slice(0, 5).forEach((artist, idx) => {
      const y = 1246 + idx * 72;
      ctx.fillStyle = idx === 0 ? '#ffffff' : 'rgba(255, 255, 255, 0.88)';
      ctx.font = idx === 0 ? '800 36px Inter, -apple-system, sans-serif' : '600 32px Inter, -apple-system, sans-serif';
      ctx.fillText(`${idx + 1}. ${clipText(artist.name, 34)}`, 128, y);
    });

    // Footer
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.12)';
    ctx.beginPath();
    ctx.moveTo(128, 1660);
    ctx.lineTo(952, 1660);
    ctx.stroke();

    ctx.fillStyle = '#ffffff';
    ctx.font = '700 30px Inter, -apple-system, sans-serif';
    ctx.fillText(`${formatNumber(w.totalPlays)} plays  •  ${formatNumber(w.uniqueArtists)} artists`, 128, 1730);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.58)';
    ctx.font = '600 26px Inter, -apple-system, sans-serif';
    ctx.fillText('tunes.d-verse.in/wrapped', 128, 1782);

    return new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  }

  function bindSlideButtons() {
    const dlBtn = $('btn-download-card');
    if (dlBtn) {
      dlBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        try {
          const blob = await renderShareCardBlob(appState.wrapped);
          if (!blob) throw new Error('Could not generate image');
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = `DTunes-Wrapped-${appState.wrapped.year}.png`;
          document.body.appendChild(a);
          a.click();
          a.remove();
          setTimeout(() => URL.revokeObjectURL(url), 1500);
          showToast('Wrapped card saved!');
        } catch (err) {
          console.error('[Wrapped] Download failed:', err);
          showToast('Could not save card image.');
        }
      });
    }

    const shareBtn = $('btn-share-card');
    if (shareBtn) {
      shareBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        try {
          const blob = await renderShareCardBlob(appState.wrapped);
          const file = blob ? new File([blob], `DTunes-Wrapped-${appState.wrapped.year}.png`, { type: 'image/png' }) : null;
          if (file && navigator.canShare && navigator.canShare({ files: [file] })) {
            await navigator.share({
              title: `My D'Tunes Wrapped ${appState.wrapped.year}`,
              text: `I listened to ${formatNumber(appState.wrapped.totalMinutes)} minutes on D'Tunes in ${appState.wrapped.year}!`,
              files: [file]
            });
            return;
          }
          if (navigator.share) {
            await navigator.share({
              title: `My D'Tunes Wrapped ${appState.wrapped.year}`,
              text: `I listened to ${formatNumber(appState.wrapped.totalMinutes)} minutes on D'Tunes in ${appState.wrapped.year}!`,
              url: window.location.origin + '/wrapped'
            });
            return;
          }
          await navigator.clipboard.writeText(window.location.origin + '/wrapped');
          showToast('Wrapped link copied!');
        } catch (_) {
          // User canceled share sheet
        }
      });
    }

    const savePlBtn = $('btn-save-playlist');
    if (savePlBtn) {
      savePlBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        if (appState.savedPlaylist || !window.dverse?.dtunes?.savePlaylist) return;
        savePlBtn.disabled = true;
        savePlBtn.textContent = 'Saving playlist…';
        try {
          const songs = (appState.wrapped.topSongs || []).slice(0, 25);
          await window.dverse.dtunes.savePlaylist(
            `Your Top Songs ${appState.wrapped.year}`,
            songs,
            { color: '#18181b', icon: 'sparkle', shape: 'squircle' }
          );
          appState.savedPlaylist = true;
          savePlBtn.textContent = `Saved "Your Top Songs ${appState.wrapped.year}"`;
          showToast('Playlist synced to Web & Android!');
        } catch (err) {
          console.error('[Wrapped] Playlist save failed:', err);
          savePlBtn.disabled = false;
          savePlBtn.textContent = `Save "Your Top Songs ${appState.wrapped.year}" Playlist`;
          showToast('Could not save playlist right now.');
        }
      });
    }
  }

  function showStory(wrappedData) {
    appState.wrapped = wrappedData;
    appState.slides = buildSlides(wrappedData);
    appState.currentIndex = 0;
    appState.paused = false;

    $('state-screen').classList.add('hidden');
    $('story-progress').classList.remove('hidden');
    $('story-viewport').classList.remove('hidden');
    $('tap-hint').classList.remove('hidden');
    $('btn-pause').classList.remove('hidden');
    $('nav-prev').classList.remove('hidden');
    $('nav-next').classList.remove('hidden');

    const demoTag = $('demo-badge');
    if (demoTag) demoTag.classList.toggle('hidden', !wrappedData.isDemo);

    renderProgressBars();
    goToSlide(0);
  }

  function showGateScreen({ mode, localCount = 0 }) {
    stopProgressLoop();
    $('story-progress').classList.add('hidden');
    $('story-viewport').classList.add('hidden');
    $('tap-hint').classList.add('hidden');
    $('btn-pause').classList.add('hidden');
    $('nav-prev').classList.add('hidden');
    $('nav-next').classList.add('hidden');

    const gate = $('state-screen');
    gate.classList.remove('hidden');

    if (mode === 'loading') {
      gate.innerHTML = `
        <div class="slide-body" style="text-align:center;">
          <span class="kicker" style="align-self:center;">D'Tunes Wrapped ${WRAPPED_YEAR}</span>
          <h1 class="slide-title" style="font-size:2rem;">Unwrapping your year…</h1>
          <p class="slide-sub">Pulling your plays, top artists, and listening rhythm.</p>
        </div>
      `;
      return;
    }

    if (mode === 'signed-out') {
      gate.innerHTML = `
        <div class="slide-body">
          <span class="kicker">D'Tunes Wrapped • ${WRAPPED_YEAR}</span>
          <h1 class="slide-title">Your ${WRAPPED_YEAR}<br>is waiting.</h1>
          <p class="slide-sub">Sign in with your D'Tunes account to unwrap your combined Web, Windows, and Android listening stats.</p>
          <div class="btn-stack" style="margin-top:8px;">
            <button type="button" id="gate-signin" class="btn-primary">Sign in with Google</button>
            ${localCount > 0 ? `<button type="button" id="gate-local" class="btn-secondary">Use This Device's History (${localCount} plays)</button>` : ''}
            <button type="button" id="gate-demo" class="btn-secondary">Preview Demo Wrapped</button>
            <a href="/" class="btn-secondary">Back to D'Tunes</a>
          </div>
        </div>
      `;
    } else {
      gate.innerHTML = `
        <div class="slide-body">
          <span class="kicker">D'Tunes Wrapped • ${WRAPPED_YEAR}</span>
          <h1 class="slide-title">Not enough plays yet.</h1>
          <p class="slide-sub">Listen to a few tracks on D'Tunes while signed in and your personalized ${WRAPPED_YEAR} Wrapped will appear right here.</p>
          <div class="btn-stack" style="margin-top:8px;">
            <a href="/" class="btn-primary">Start Listening</a>
            <button type="button" id="gate-demo" class="btn-secondary">Preview Demo Wrapped</button>
          </div>
        </div>
      `;
    }

    $('gate-signin')?.addEventListener('click', () => {
      if (window.dverse?.signInWithGoogle) {
        window.dverse.signInWithGoogle();
      } else {
        window.location.href = '/auth';
      }
    });

    $('gate-local')?.addEventListener('click', () => {
      const localHistory = readLocalHistory();
      const computed = window.DTunesWrappedEngine.computeWrapped({
        year: WRAPPED_YEAR,
        history: localHistory,
        userName: localStorage.getItem('username') || ''
      });
      if (computed.hasData) showStory(computed);
    });

    $('gate-demo')?.addEventListener('click', () => {
      showStory(window.DTunesWrappedEngine.buildDemoWrapped(WRAPPED_YEAR));
    });
  }

  function wireInteractions() {
    const shell = $('story-shell');
    let touchStartX = 0;
    let touchStartY = 0;
    let holdTimer = null;
    let heldToPause = false;

    shell.addEventListener('click', (e) => {
      if (!$('state-screen').classList.contains('hidden')) return;
      if (e.target.closest('button, a, [data-interactive="true"], .story-hud')) return;
      if (heldToPause) {
        heldToPause = false;
        return;
      }
      const rect = shell.getBoundingClientRect();
      const relX = (e.clientX - rect.left) / rect.width;
      if (relX < 0.32) {
        goToSlide(appState.currentIndex - 1);
      } else {
        goToSlide(appState.currentIndex + 1);
      }
    });

    shell.addEventListener('pointerdown', (e) => {
      if (!$('state-screen').classList.contains('hidden')) return;
      if (e.target.closest('button, a, [data-interactive="true"], .story-hud')) return;
      touchStartX = e.clientX;
      touchStartY = e.clientY;
      heldToPause = false;
      holdTimer = setTimeout(() => {
        heldToPause = true;
        togglePause(true);
      }, 220);
    });

    shell.addEventListener('pointerup', (e) => {
      clearTimeout(holdTimer);
      if (heldToPause) {
        togglePause(false);
        return;
      }
      if (!$('state-screen').classList.contains('hidden')) return;
      const dx = e.clientX - touchStartX;
      const dy = e.clientY - touchStartY;
      if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.3) {
        if (dx < 0) goToSlide(appState.currentIndex + 1);
        else goToSlide(appState.currentIndex - 1);
      }
    });

    shell.addEventListener('pointercancel', () => {
      clearTimeout(holdTimer);
      if (heldToPause) togglePause(false);
    });

    $('btn-pause')?.addEventListener('click', (e) => {
      e.stopPropagation();
      togglePause();
    });

    $('nav-prev')?.addEventListener('click', () => goToSlide(appState.currentIndex - 1));
    $('nav-next')?.addEventListener('click', () => goToSlide(appState.currentIndex + 1));

    document.addEventListener('keydown', (e) => {
      if (!$('state-screen').classList.contains('hidden')) return;
      if (e.key === 'ArrowRight') goToSlide(appState.currentIndex + 1);
      else if (e.key === 'ArrowLeft') goToSlide(appState.currentIndex - 1);
      else if (e.key === ' ') {
        e.preventDefault();
        togglePause();
      } else if (e.key === 'Escape') {
        window.location.href = '/';
      }
    });
  }

  async function init() {
    wireInteractions();

    const params = new URLSearchParams(window.location.search || '');
    if (params.get('demo') === '1' || params.get('preview') === 'demo') {
      showStory(window.DTunesWrappedEngine.buildDemoWrapped(WRAPPED_YEAR));
      return;
    }

    showGateScreen({ mode: 'loading' });

    const localHistory = readLocalHistory();
    let session = null;
    try {
      if (window.dverse?.getSession) {
        session = await window.dverse.getSession();
      }
    } catch (_) {}
    appState.session = session;

    if (!session) {
      showGateScreen({ mode: 'signed-out', localCount: localHistory.length });
      return;
    }

    try {
      const cloudData = window.dverse?.dtunes?.fetchWrappedData
        ? await window.dverse.dtunes.fetchWrappedData(WRAPPED_YEAR)
        : null;

      const computed = window.DTunesWrappedEngine.computeWrapped({
        year: WRAPPED_YEAR,
        history: [...(cloudData?.history || []), ...localHistory],
        listeningStats: cloudData?.listeningStats || [],
        listeningDaily: cloudData?.listeningDaily || [],
        likesCount: cloudData?.likesCount || 0,
        playlistsCount: cloudData?.playlistsCount || 0,
        userName: cloudData?.profile?.display_name || session.user?.user_metadata?.full_name || localStorage.getItem('username') || ''
      });

      if (computed.hasData) {
        showStory(computed);
      } else {
        showGateScreen({ mode: 'empty' });
      }
    } catch (err) {
      console.error('[Wrapped] Cloud fetch error:', err);
      const fallback = window.DTunesWrappedEngine.computeWrapped({
        year: WRAPPED_YEAR,
        history: localHistory,
        userName: localStorage.getItem('username') || ''
      });
      if (fallback.hasData) showStory(fallback);
      else showGateScreen({ mode: 'empty' });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
