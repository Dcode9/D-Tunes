/*
 * D'Tunes Wrapped 2026 — Kinetic Editorial Story Controller & Poster Exporter
 */
(function () {
  const WRAPPED_YEAR = 2026;
  const SLIDE_DURATION_MS = 7500;

  const appState = {
    wrapped: null,
    slides: [],
    currentIndex: 0,
    paused: false,
    progressRaf: null,
    countRaf: null,
    slideStartedAt: 0,
    elapsedBeforePause: 0,
    session: null,
    savedPlaylist: false,
    personaPromise: null,
    personaLoading: false
  };

  function $(id) {
    return document.getElementById(id);
  }

  function isFromAndroidApp() {
    if (typeof window === 'undefined') return false;
    if (window.__DTUNES_FROM_ANDROID__) return true;
    try {
      if (sessionStorage.getItem('dtunes_src_android') === '1') return true;
    } catch (_) {}
    const hash = window.location.hash || '';
    const search = window.location.search || '';
    if (hash.includes('src=android') || search.includes('src=android')) {
      window.__DTUNES_FROM_ANDROID__ = true;
      try { sessionStorage.setItem('dtunes_src_android', '1'); } catch (_) {}
      return true;
    }
    return false;
  }

  function returnToAndroidApp() {
    try {
      window.location.href = 'dtunes://track';
    } catch (_) {}
    setTimeout(() => {
      try { window.close(); } catch (_) {}
    }, 350);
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

  function renderArt(image, fallbackText) {
    if (image) {
      return `<img src="${escapeHtml(image)}" alt="${escapeHtml(fallbackText)}" loading="eager" data-remove-on-error="1">`;
    }
    return `<div class="art-monogram">${escapeHtml(initialsOf(fallbackText))}</div>`;
  }

  function animateCountUp(el, targetValue, durationMs = 950) {
    if (!el) return;
    if (appState.countRaf) cancelAnimationFrame(appState.countRaf);
    const target = Number(targetValue) || 0;
    const start = performance.now();
    const step = (now) => {
      const t = Math.min(1, (now - start) / durationMs);
      const eased = 1 - Math.pow(1 - t, 3);
      el.textContent = formatNumber(Math.round(target * eased));
      if (t < 1) {
        appState.countRaf = requestAnimationFrame(step);
      } else {
        el.textContent = formatNumber(target);
      }
    };
    appState.countRaf = requestAnimationFrame(step);
  }

  function buildSlides(w) {
    const slides = [];

    // 1. Intro Poster
    slides.push({
      theme: 'intro',
      backdrop: `
        <div class="bg-ribbon r1"></div>
        <div class="bg-ribbon r2"></div>
        <div class="bg-watermark">2026</div>
      `,
      render: () => `
        <div class="slide-layout">
          <div class="mono-tag anim-up d1">D'TUNES WRAPPED // ${w.year}</div>
          <h1 class="display-xl anim-up d2">
            Your ${w.year},<br><span class="serif-italic">in sound.</span>
          </h1>
          <p class="editorial-sub anim-up d3">
            ${w.userName ? `${escapeHtml(w.userName)}, here is ` : 'Here is '}every obsession, late-night replay, and artist that soundtracked your year.
          </p>
          <div class="intro-metrics anim-up d4">
            <div class="intro-metric">
              <div class="num">${formatNumber(w.totalPlays)}</div>
              <div class="cap">Total Plays</div>
            </div>
            <div class="intro-metric">
              <div class="num">${formatNumber(w.uniqueTracks)}</div>
              <div class="cap">Unique Tracks</div>
            </div>
          </div>
        </div>
      `
    });

    // 2. Minutes Listened
    slides.push({
      theme: 'minutes',
      backdrop: `
        <div class="bg-rings"></div>
        <div class="bg-spotlight"></div>
      `,
      onEnter: () => {
        animateCountUp($('count-minutes'), w.totalMinutes, 1000);
      },
      render: () => `
        <div class="slide-layout">
          <div class="mono-tag anim-up d1">01 // TIME TOGETHER</div>
          <div class="colossal-num anim-pop d2" id="count-minutes">${formatNumber(w.totalMinutes)}</div>
          <h2 class="display-lg anim-up d3 w-mt-neg-12">
            minutes <span class="serif-italic">listened.</span>
          </h2>
          <p class="editorial-sub anim-up d4">${escapeHtml(w.funFact)}</p>
          <div class="metric-strip anim-up d5">
            <div class="accent-chip"><strong>${formatNumber(w.totalHours)}</strong><span>Hours</span></div>
            <div class="accent-chip"><strong>${formatNumber(w.uniqueArtists)}</strong><span>Artists</span></div>
          </div>
        </div>
      `
    });

    // 3. Monthly Rhythm & Streak
    slides.push({
      theme: 'rhythm',
      backdrop: `
        <div class="bg-grid-lines"></div>
        <div class="bg-ribbon r1"></div>
      `,
      render: () => {
        const peakMonthName = w.peakMonth ? w.peakMonth.fullLabel : 'This Year';
        const barsHtml = (w.monthlyActivity || []).map((m, idx) => {
          const isPeak = w.peakMonth && m.month === w.peakMonth.month;
          return `
            <div class="eq-col ${isPeak ? 'peak' : ''}">
              <div class="eq-bar" data-eq-height="${m.pctOfPeak}%" data-anim-delay="${(idx * 0.045).toFixed(2)}s"></div>
              <span class="eq-lbl">${m.label.slice(0, 1)}</span>
            </div>
          `;
        }).join('');
        return `
          <div class="slide-layout">
            <div class="mono-tag anim-up d1">02 // YOUR RHYTHM</div>
            <h2 class="display-lg anim-up d2">
              ${escapeHtml(peakMonthName)} <span class="serif-italic">hit hardest.</span>
            </h2>
            <p class="editorial-sub anim-up d3">
              ${w.peakMonth ? `${formatNumber(w.peakMonth.minutes)} minutes across ${formatNumber(w.peakMonth.plays)} plays in ${escapeHtml(peakMonthName)} alone.` : 'A steady soundtrack all twelve months.'}
            </p>
            <div class="eq-chart anim-up d3" aria-label="Monthly listening chart">${barsHtml}</div>
            <div class="stamp-row anim-up d4">
              <div class="streak-stamp">
                ${w.longestStreakDays > 0 ? `${w.longestStreakDays} DAY STREAK` : `${w.activeDays} ACTIVE DAYS`}
              </div>
              <div class="w-text-right">
                <div class="mono-tag w-tag-peak">PEAK DAY</div>
                <div class="w-peak-val">
                  ${w.peakDay ? `${escapeHtml(w.peakDay.label.replace(`, ${w.year}`, ''))} • ${w.peakDay.minutes}m` : 'All Year'}
                </div>
              </div>
            </div>
          </div>
        `;
      }
    });

    // 4. Top Song (#1) — Spinning Vinyl + Sleeve
    if (w.topSong) {
      slides.push({
        theme: 'top-song',
        backdrop: `
          <div class="bg-spotlight"></div>
          <div class="bg-watermark">#1</div>
        `,
        render: () => `
          <div class="slide-layout w-text-center">
            <div class="mono-tag anim-up d1">03 // YOUR #1 ANTHEM</div>
            <div class="vinyl-stage anim-pop d2">
              <div class="vinyl-disc" aria-hidden="true"></div>
              <div class="sleeve-cover">${renderArt(w.topSong.image, w.topSong.title)}</div>
            </div>
            <div class="anim-up d3">
              <h2 class="display-lg w-title-song">${escapeHtml(w.topSong.title)}</h2>
              <p class="editorial-sub w-sub-center">${escapeHtml(w.topSong.artist)}</p>
            </div>
            <div class="big-inline-stats anim-up d4">
              <div class="pair">
                <div class="n">${formatNumber(w.topSong.playCount)}</div>
                <div class="l">Plays</div>
              </div>
              <div class="pair">
                <div class="n">${formatNumber(w.topSong.totalMinutes)}</div>
                <div class="l">Minutes</div>
              </div>
            </div>
          </div>
        `
      });
    }

    // 5. Top 5 Songs — Editorial Magazine Chart
    if (w.topSongs && w.topSongs.length > 1) {
      slides.push({
        theme: 'top-songs',
        backdrop: `
          <div class="bg-grid-lines"></div>
          <div class="bg-ribbon r2"></div>
        `,
        render: () => {
          const rows = w.topSongs.slice(0, 5).map((song, idx) => `
            <div class="chart-row ${idx === 0 ? 'first' : ''} anim-up" data-anim-delay="${(0.12 + idx * 0.07).toFixed(2)}s">
              <span class="chart-num">0${idx + 1}</span>
              <div class="chart-thumb">${renderArt(song.image, song.title)}</div>
              <div class="chart-meta">
                <div class="chart-title">${escapeHtml(song.title)}</div>
                <div class="chart-artist">${escapeHtml(song.artist)}</div>
              </div>
              <span class="chart-plays">${formatNumber(song.playCount)}×</span>
            </div>
          `).join('');
          return `
            <div class="slide-layout w-gap-14">
              <div class="mono-tag anim-up d1">04 // HEAVY ROTATION</div>
              <h2 class="display-lg anim-up d2">
                Your Top <span class="serif-italic">Songs.</span>
              </h2>
              <div class="chart-list">${rows}</div>
            </div>
          `;
        }
      });
    }

    // 6. Top Artist (#1)
    if (w.topArtist) {
      slides.push({
        theme: 'top-artist',
        backdrop: `
          <div class="bg-rings"></div>
          <div class="bg-spotlight"></div>
        `,
        render: () => `
          <div class="slide-layout w-text-center">
            <div class="mono-tag anim-up d1">05 // YOUR #1 ARTIST</div>
            <div class="artist-halo-wrap anim-pop d2">
              <div class="artist-halo-ring" aria-hidden="true"></div>
              <div class="artist-portrait">${renderArt(w.topArtist.image, w.topArtist.name)}</div>
            </div>
            <div class="anim-up d3">
              <h2 class="display-lg">${escapeHtml(w.topArtist.name)}</h2>
              <p class="editorial-sub w-sub-center">
                ${w.topArtist.sharePct}% of your plays${w.topArtist.topTrackTitle ? ` • led by ${escapeHtml(w.topArtist.topTrackTitle)}` : ''}
              </p>
            </div>
            <div class="big-inline-stats anim-up d4">
              <div class="pair">
                <div class="n">${formatNumber(w.topArtist.playCount)}</div>
                <div class="l">Plays</div>
              </div>
              <div class="pair">
                <div class="n">${formatNumber(w.topArtist.totalMinutes)}</div>
                <div class="l">Minutes</div>
              </div>
            </div>
          </div>
        `
      });
    }

    // 7. Top 5 Artists — Kinetic Sweeping Bars
    if (w.topArtists && w.topArtists.length > 1) {
      slides.push({
        theme: 'top-artists',
        backdrop: `
          <div class="bg-ribbon r1"></div>
          <div class="bg-watermark">TOP 5</div>
        `,
        render: () => {
          const maxPlays = Math.max(1, w.topArtists[0]?.playCount || 1);
          const rows = w.topArtists.slice(0, 5).map((artist, idx) => {
            const pct = Math.max(24, Math.round((artist.playCount / maxPlays) * 100));
            return `
              <div class="artist-bar-row ${idx === 0 ? 'first' : ''} anim-up" data-anim-delay="${(0.1 + idx * 0.08).toFixed(2)}s">
                <div class="artist-bar-bg" data-bar-width="${pct}%" data-anim-delay="${(0.18 + idx * 0.08).toFixed(2)}s"></div>
                <div class="artist-bar-content">
                  <div class="w-artist-info">
                    <span class="artist-bar-count w-opacity-75">0${idx + 1}</span>
                    <span class="artist-bar-name">${escapeHtml(artist.name)}</span>
                  </div>
                  <span class="artist-bar-count">${formatNumber(artist.playCount)} plays</span>
                </div>
              </div>
            `;
          }).join('');
          return `
            <div class="slide-layout w-gap-16">
              <div class="mono-tag anim-up d1">06 // INNER CIRCLE</div>
              <h2 class="display-lg anim-up d2">
                Your Top <span class="serif-italic">Artists.</span>
              </h2>
              <div class="artist-bars">${rows}</div>
            </div>
          `;
        }
      });
    }

    // 8. Listening Persona — Collectible Archetype Card
    slides.push({
      theme: 'persona',
      backdrop: `
        <div class="bg-grid-lines"></div>
        <div class="bg-spotlight"></div>
      `,
      render: () => {
        const p = w.persona || {};
        const traits = (p.traits || []).map((t) => `<span class="trait-pill">${escapeHtml(t)}</span>`).join('');
        const peakPeriodLabel = {
          morning: 'Morning • 5 AM – 12 PM',
          afternoon: 'Afternoon • 12 PM – 5 PM',
          evening: 'Evening • 5 PM – 10 PM',
          night: 'Late Night • 10 PM – 5 AM'
        }[w.listeningClock?.peakPeriod] || 'All Day';

        return `
          <div class="slide-layout">
            <div class="mono-tag anim-up d1">07 // SOUND ARCHETYPE</div>
            <div class="persona-card anim-pop d2">
              <div class="w-row-between">
                <div class="persona-emblem" aria-hidden="true">
                  <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>
                </div>
                <span class="mono-tag w-tag-10">${escapeHtml(p.badge || '2026 EDITION')}</span>
              </div>
              <div>
                <h2 class="display-lg w-title-persona">${escapeHtml(p.title || 'Vibe Curator')}</h2>
                <p class="editorial-sub w-mt-8">${escapeHtml(p.tagline || '')}</p>
              </div>
              <div class="trait-pills">${traits}</div>
              <div class="w-persona-footer">
                <span>${escapeHtml(peakPeriodLabel)}</span>
                <span>${w.repeatRatio || 1}× AVG REPLAY</span>
              </div>
            </div>
          </div>
        `;
      }
    });

    // 9. Finale Poster & Actions
    slides.push({
      theme: 'finale',
      noAutoAdvance: true,
      backdrop: `
        <div class="bg-ribbon r1"></div>
        <div class="bg-watermark">26</div>
      `,
      render: () => {
        const songItems = (w.topSongs || []).slice(0, 5)
          .map((s, i) => `<li><span class="w-poster-idx-song">0${i + 1}</span>${escapeHtml(s.title)}</li>`).join('');
        const artistItems = (w.topArtists || []).slice(0, 5)
          .map((a, i) => `<li><span class="w-poster-idx-artist">0${i + 1}</span>${escapeHtml(a.name)}</li>`).join('');
        const canSavePlaylist = Boolean(appState.session && !w.isDemo && w.topSongs?.length);

        return `
          <div class="slide-layout w-poster-layout">
            <div class="anim-up d1">
              <div class="mono-tag">08 // COLLECTOR POSTER</div>
              <h2 class="display-lg w-poster-title">
                Share Your <span class="serif-italic">2026.</span>
              </h2>
            </div>

            <div class="poster-preview anim-pop d2">
              <div class="poster-head">
                <div>
                  <div class="mono-tag w-poster-year-tag">D'TUNES WRAPPED ${w.year}</div>
                  <div class="poster-mins w-mt-4">${formatNumber(w.totalMinutes)} <span class="w-poster-min-unit">min</span></div>
                </div>
                <span class="trait-pill w-poster-pill">${escapeHtml(w.persona?.title || 'Listener')}</span>
              </div>

              <div class="poster-cols">
                <div class="poster-col">
                  <h4>Top Songs</h4>
                  <ul>${songItems || '<li>—</li>'}</ul>
                </div>
                <div class="poster-col">
                  <h4>Top Artists</h4>
                  <ul>${artistItems || '<li>—</li>'}</ul>
                </div>
              </div>

              <div class="poster-foot">
                <span>${formatNumber(w.totalPlays)} PLAYS • ${formatNumber(w.uniqueArtists)} ARTISTS</span>
                <span>tunes.d-verse.in/wrapped</span>
              </div>
            </div>

            <div class="btn-stack anim-up d3" data-interactive="true">
              <div class="btn-row">
                <button type="button" id="btn-download-card" class="btn-primary">Download Poster</button>
                <button type="button" id="btn-share-card" class="btn-secondary">Share</button>
              </div>
              ${canSavePlaylist ? `
                <button type="button" id="btn-save-playlist" class="btn-secondary" ${appState.savedPlaylist ? 'disabled' : ''}>
                  ${appState.savedPlaylist ? 'Saved "Your Top Songs 2026"' : 'Save "Your Top Songs 2026" Playlist'}
                </button>
              ` : ''}
              ${isFromAndroidApp()
                ? `<button type="button" class="btn-secondary js-return-app">Return to App</button>`
                : `<a href="/" class="btn-secondary">Back to D'Tunes</a>`}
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

  function applyTheme(themeName, backdropHtml) {
    const stage = document.querySelector('.wrapped-stage');
    const shell = $('story-shell');
    if (stage) stage.setAttribute('data-theme', themeName);
    if (shell) shell.setAttribute('data-theme', themeName);
    const bd = $('slide-backdrop');
    if (bd) bd.innerHTML = backdropHtml || '';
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
      if (idx < appState.currentIndex) fill.style.width = '100%';
      else if (idx > appState.currentIndex) fill.style.width = '0%';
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
    applyTheme(slide.theme, slide.backdrop);

    const viewport = $('story-viewport');
    if (viewport) {
      viewport.innerHTML = `<div class="slide-enter">${slide.render()}</div>`;
      hydrateWrappedStyles(viewport);
      viewport.scrollTop = 0;
    }

    const hint = $('tap-hint-counter');
    if (hint) {
      const cur = String(clamped + 1).padStart(2, '0');
      const tot = String(appState.slides.length).padStart(2, '0');
      hint.textContent = `${cur} / ${tot}`;
    }

    if (typeof slide.onEnter === 'function') slide.onEnter();
    bindSlideButtons();
    startProgressLoop();
  }

  function togglePause(forceState) {
    const nextPaused = typeof forceState === 'boolean' ? forceState : !appState.paused;
    if (nextPaused === appState.paused) return;
    appState.paused = nextPaused;
    const shell = $('story-shell');
    if (shell) shell.classList.toggle('is-paused', appState.paused);
    const btn = $('btn-pause');
    if (btn) {
      btn.setAttribute('aria-label', appState.paused ? 'Resume story' : 'Pause story');
      btn.setAttribute('aria-pressed', String(appState.paused));
      btn.innerHTML = appState.paused
        ? '<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><polygon points="6 4 20 12 6 20 6 4"/></svg>'
        : '<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/></svg>';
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

    ctx.fillStyle = '#070709';
    ctx.fillRect(0, 0, 1080, 1920);

    // Acid-lime + cyan + coral top accent bar
    const topGrad = ctx.createLinearGradient(0, 0, 1080, 0);
    topGrad.addColorStop(0, '#d4ff00');
    topGrad.addColorStop(0.5, '#00e5ff');
    topGrad.addColorStop(1, '#ff4d6d');
    ctx.fillStyle = topGrad;
    ctx.fillRect(0, 0, 1080, 16);

    // Subtle radial ambient glow
    const g1 = ctx.createRadialGradient(180, 300, 30, 180, 300, 760);
    g1.addColorStop(0, 'rgba(212, 255, 0, 0.16)');
    g1.addColorStop(1, 'rgba(7, 7, 9, 0)');
    ctx.fillStyle = g1;
    ctx.fillRect(0, 0, 1080, 1920);

    const g2 = ctx.createRadialGradient(900, 1520, 30, 900, 1520, 720);
    g2.addColorStop(0, 'rgba(255, 77, 109, 0.18)');
    g2.addColorStop(1, 'rgba(7, 7, 9, 0)');
    ctx.fillStyle = g2;
    ctx.fillRect(0, 0, 1080, 1920);

    // Oversized watermark 26
    ctx.save();
    ctx.font = '800 520px Syne, -apple-system, sans-serif';
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.05)';
    ctx.lineWidth = 4;
    ctx.strokeText('26', 440, 620);
    ctx.restore();

    const drawRoundRect = (x, y, rw, rh, r) => {
      ctx.beginPath();
      ctx.moveTo(x + r, y);
      ctx.arcTo(x + rw, y, x + rw, y + rh, r);
      ctx.arcTo(x + rw, y + rh, x, y + rh, r);
      ctx.arcTo(x, y + rh, x, y, r);
      ctx.arcTo(x, y, x + rw, y, r);
      ctx.closePath();
    };

    ctx.fillStyle = '#d4ff00';
    ctx.font = '700 28px "JetBrains Mono", monospace';
    ctx.fillText(`D'TUNES WRAPPED // ${w.year}`, 92, 148);

    ctx.fillStyle = '#ffffff';
    ctx.font = '800 132px Syne, -apple-system, sans-serif';
    ctx.fillText(`${formatNumber(w.totalMinutes)}`, 86, 306);

    ctx.fillStyle = 'rgba(255, 255, 255, 0.72)';
    ctx.font = '600 40px "Plus Jakarta Sans", sans-serif';
    ctx.fillText('minutes listened', 92, 368);

    // Acid-lime Persona Pill
    const personaLabel = (w.persona?.title || 'Vibe Curator').toUpperCase();
    ctx.font = '700 26px "JetBrains Mono", monospace';
    const pillW = Math.min(860, ctx.measureText(personaLabel).width + 72);
    drawRoundRect(92, 418, pillW, 66, 33);
    ctx.fillStyle = '#d4ff00';
    ctx.fill();
    ctx.fillStyle = '#070709';
    ctx.fillText(personaLabel, 128, 460);

    // Divider
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(92, 548);
    ctx.lineTo(988, 548);
    ctx.stroke();

    const clip = (str, n) => {
      const s = String(str || '');
      return s.length > n ? `${s.slice(0, n - 1)}…` : s;
    };

    // Top Songs
    ctx.fillStyle = 'rgba(255, 255, 255, 0.5)';
    ctx.font = '700 24px "JetBrains Mono", monospace';
    ctx.fillText('TOP SONGS', 92, 616);

    (w.topSongs || []).slice(0, 5).forEach((song, idx) => {
      const y = 692 + idx * 92;
      ctx.fillStyle = idx === 0 ? '#d4ff00' : 'rgba(255, 255, 255, 0.55)';
      ctx.font = '700 30px "JetBrains Mono", monospace';
      ctx.fillText(`0${idx + 1}`, 92, y);

      ctx.fillStyle = '#ffffff';
      ctx.font = idx === 0 ? '800 38px "Plus Jakarta Sans", sans-serif' : '700 34px "Plus Jakarta Sans", sans-serif';
      ctx.fillText(clip(song.title, 30), 164, y);

      ctx.fillStyle = 'rgba(255, 255, 255, 0.54)';
      ctx.font = '500 24px "Plus Jakarta Sans", sans-serif';
      ctx.fillText(`${clip(song.artist, 36)} • ${song.playCount} plays`, 164, y + 32);
    });

    // Top Artists
    ctx.fillStyle = 'rgba(255, 255, 255, 0.5)';
    ctx.font = '700 24px "JetBrains Mono", monospace';
    ctx.fillText('TOP ARTISTS', 92, 1218);

    (w.topArtists || []).slice(0, 5).forEach((artist, idx) => {
      const y = 1290 + idx * 72;
      ctx.fillStyle = idx === 0 ? '#00e5ff' : 'rgba(255, 255, 255, 0.55)';
      ctx.font = '700 28px "JetBrains Mono", monospace';
      ctx.fillText(`0${idx + 1}`, 92, y);

      ctx.fillStyle = '#ffffff';
      ctx.font = idx === 0 ? '800 38px "Plus Jakarta Sans", sans-serif' : '700 34px "Plus Jakarta Sans", sans-serif';
      ctx.fillText(clip(artist.name, 30), 164, y);
    });

    // Footer
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
    ctx.beginPath();
    ctx.moveTo(92, 1700);
    ctx.lineTo(988, 1700);
    ctx.stroke();

    ctx.fillStyle = '#ffffff';
    ctx.font = '700 28px "JetBrains Mono", monospace';
    ctx.fillText(`${formatNumber(w.totalPlays)} PLAYS • ${formatNumber(w.uniqueArtists)} ARTISTS`, 92, 1766);

    ctx.fillStyle = '#d4ff00';
    ctx.font = '700 26px "JetBrains Mono", monospace';
    ctx.fillText('tunes.d-verse.in/wrapped', 92, 1818);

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
          showToast('Wrapped poster saved!');
        } catch (err) {
          console.error('[Wrapped] Download failed:', err);
          showToast('Could not save poster image.');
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
        } catch (_) {}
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
            { color: '#111116', icon: 'sparkle', shape: 'squircle' }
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

  function buildPersonaFingerprint(w) {
    const topS = (w.topSongs || []).slice(0, 3).map((s) => s.title).join('|');
    const topA = (w.topArtists || []).slice(0, 3).map((a) => a.name).join('|');
    return `${w.year}:${w.totalPlays}:${topS}:${topA}`;
  }

  function applyUpdatedPersonaIfVisible() {
    const slide = appState.slides[appState.currentIndex];
    if (!slide) return;
    if (slide.theme === 'persona' || slide.theme === 'finale') {
      const viewport = $('story-viewport');
      if (viewport) {
        viewport.innerHTML = `<div class="slide-enter">${slide.render()}</div>`;
      hydrateWrappedStyles(viewport);
        bindSlideButtons();
      }
    }
  }

  function prefetchAiPersona(w) {
    if (!w || !w.hasData) return;
    const fp = buildPersonaFingerprint(w);
    const cacheKey = `dtunes_wrapped_persona_v1:${fp}`;
    try {
      const cachedRaw = localStorage.getItem(cacheKey);
      if (cachedRaw) {
        const cached = JSON.parse(cachedRaw);
        if (cached && cached.title && cached.tagline) {
          w.persona = { ...w.persona, ...cached, aiGenerated: true };
          return;
        }
      }
    } catch (_) {}

    appState.personaLoading = true;
    const payload = {
      year: w.year,
      totalMinutes: w.totalMinutes,
      totalPlays: w.totalPlays,
      uniqueTracks: w.uniqueTracks,
      uniqueArtists: w.uniqueArtists,
      repeatRatio: w.repeatRatio,
      longestStreakDays: w.longestStreakDays,
      peakMonth: w.peakMonth ? w.peakMonth.fullLabel : '',
      peakPeriod: w.listeningClock?.peakPeriod || 'evening',
      topSongs: (w.topSongs || []).slice(0, 5).map((s) => ({
        title: s.title,
        artist: s.artist,
        playCount: s.playCount
      })),
      topArtists: (w.topArtists || []).slice(0, 5).map((a) => ({
        name: a.name,
        playCount: a.playCount,
        sharePct: a.sharePct
      }))
    };

    const personaHeaders = (typeof window !== 'undefined' && window.musicAuth && typeof window.musicAuth.withAuth === 'function')
      ? window.musicAuth.withAuth({ 'Content-Type': 'application/json' })
      : { 'Content-Type': 'application/json' };

    appState.personaPromise = fetch('/api/music/wrapped-persona', {
      method: 'POST',
      headers: personaHeaders,
      body: JSON.stringify(payload)
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data && data.persona && data.source === 'ai' && data.persona.title) {
          w.persona = { ...w.persona, ...data.persona, aiGenerated: true };
          try { localStorage.setItem(cacheKey, JSON.stringify(data.persona)); } catch (_) {}
          applyUpdatedPersonaIfVisible();
        }
      })
      .catch(() => {})
      .finally(() => {
        appState.personaLoading = false;
      });
  }

  function showStory(wrappedData, startSlideIndex = 0) {
    appState.wrapped = wrappedData;
    prefetchAiPersona(wrappedData);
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
    goToSlide(startSlideIndex);
  }

  function showGateScreen({ mode, localCount = 0 }) {
    stopProgressLoop();
    applyTheme('intro', '<div class="bg-ribbon r1"></div><div class="bg-ribbon r2"></div><div class="bg-watermark">2026</div>');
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
        <div class="slide-layout w-text-center">
          <div class="mono-tag">D'TUNES WRAPPED // ${WRAPPED_YEAR}</div>
          <h1 class="display-lg">Unwrapping <span class="serif-italic">your year…</span></h1>
          <p class="editorial-sub w-mx-auto">Pulling your plays, top artists, and monthly rhythm.</p>
        </div>
      `;
      return;
    }

    if (mode === 'signed-out') {
      gate.innerHTML = `
        <div class="slide-layout">
          <div class="mono-tag anim-up d1">D'TUNES WRAPPED // ${WRAPPED_YEAR}</div>
          <h1 class="display-xl anim-up d2">Your ${WRAPPED_YEAR}<br><span class="serif-italic">is ready.</span></h1>
          <p class="editorial-sub anim-up d3">Sign in with your D'Tunes account to unwrap your combined Web, Windows, and Android listening stats.</p>
          <div class="btn-stack anim-up d4 w-mt-10">
            <button type="button" id="gate-signin" class="btn-primary">Sign in with Google</button>
            ${localCount > 0 ? `<button type="button" id="gate-local" class="btn-secondary">Use This Device (${localCount} plays)</button>` : ''}
            <button type="button" id="gate-demo" class="btn-secondary">Preview Demo Wrapped</button>
            ${isFromAndroidApp()
              ? `<button type="button" class="btn-secondary js-return-app">Return to App</button>`
              : `<a href="/" class="btn-secondary">Back to D'Tunes</a>`}
          </div>
        </div>
      `;
    } else {
      gate.innerHTML = `
        <div class="slide-layout">
          <div class="mono-tag anim-up d1">D'TUNES WRAPPED // ${WRAPPED_YEAR}</div>
          <h1 class="display-lg anim-up d2">Not enough <span class="serif-italic">plays yet.</span></h1>
          <p class="editorial-sub anim-up d3">Play a few songs on D'Tunes while signed in and your personalized ${WRAPPED_YEAR} Wrapped will unlock right here.</p>
          <div class="btn-stack anim-up d4 w-mt-10">
            ${isFromAndroidApp()
              ? `<button type="button" class="btn-primary js-return-app">Return to App</button>`
              : `<a href="/" class="btn-primary">Start Listening</a>`}
            <button type="button" id="gate-demo" class="btn-secondary">Preview Demo Wrapped</button>
          </div>
        </div>
      `;
    }

    $('gate-signin')?.addEventListener('click', () => {
      if (window.dverse?.signInWithGoogle) window.dverse.signInWithGoogle();
      else window.location.href = '/auth';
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
      if (relX < 0.32) goToSlide(appState.currentIndex - 1);
      else goToSlide(appState.currentIndex + 1);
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

    if (isFromAndroidApp()) {
      const returnBtn = $('btn-return-app');
      if (returnBtn) {
        returnBtn.classList.remove('hidden');
        returnBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          returnToAndroidApp();
        });
      }
      $('btn-close-wrapped')?.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        returnToAndroidApp();
      });
      $('brand-home-link')?.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        returnToAndroidApp();
      });
    }

    document.addEventListener('click', (e) => {
      if (e.target && e.target.closest && e.target.closest('.js-return-app')) {
        e.preventDefault();
        e.stopPropagation();
        returnToAndroidApp();
      }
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

  function applyReducedMotionPreference() {
    try {
      let pref = 'system';
      try {
        const raw = localStorage.getItem('dtunesReducedMotion');
        if (raw === 'reduce' || raw === 'no-preference' || raw === 'system') pref = raw;
      } catch (_) {}
      const mql = typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
      const osReduce = !!(mql && mql.matches);
      if (pref === 'reduce' || (pref === 'system' && osReduce)) {
        document.documentElement.setAttribute('data-reduced-motion', 'true');
      } else if (pref === 'no-preference') {
        document.documentElement.setAttribute('data-reduced-motion', 'false');
      } else {
        document.documentElement.removeAttribute('data-reduced-motion');
      }
      if (mql && !applyReducedMotionPreference._bound) {
        applyReducedMotionPreference._bound = true;
        const onChange = () => applyReducedMotionPreference();
        if (typeof mql.addEventListener === 'function') mql.addEventListener('change', onChange);
        else if (typeof mql.addListener === 'function') mql.addListener(onChange);
      }
    } catch (_) {}
  }

  applyReducedMotionPreference();

  async function init() {
    applyReducedMotionPreference();
    wireInteractions();

    const params = new URLSearchParams(window.location.search || '');
    const startSlide = Math.max(0, Number(params.get('slide') || 0) || 0);

    if (params.get('demo') === '1' || params.get('preview') === 'demo') {
      showStory(window.DTunesWrappedEngine.buildDemoWrapped(WRAPPED_YEAR), startSlide);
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

      if (computed.hasData) showStory(computed, startSlide);
      else showGateScreen({ mode: 'empty' });
    } catch (err) {
      console.error('[Wrapped] Cloud fetch error:', err);
      const fallback = window.DTunesWrappedEngine.computeWrapped({
        year: WRAPPED_YEAR,
        history: localHistory,
        userName: localStorage.getItem('username') || ''
      });
      if (fallback.hasData) showStory(fallback, startSlide);
      else showGateScreen({ mode: 'empty' });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
