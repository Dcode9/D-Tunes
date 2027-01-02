(function () {
  'use strict';
  // The countdown runs on the visitor's own clock: their midnight, not a shared
  // one. After midnight it stops counting to a past event and greets instead.
  (function () {
    var node = document.getElementById('ny-countdown');
    var titleNode = document.querySelector('.hero .title');
    if (!node) return;
    var pad = function (n) { return String(Math.max(0, Math.floor(n))).padStart(2, '0'); };
    var paint = function () {
      var now = Date.now();
      var year = new Date(now).getFullYear();
      var startOfYear = new Date(year, 0, 1).getTime();
      var nextYear = new Date(year + 1, 0, 1).getTime();
      var sinceMidnight = now - startOfYear;
      var toMidnight = nextYear - now;
      var text = '';
      var phase = 'idle';
      if (sinceMidnight >= 0 && sinceMidnight < 86400000) {
        phase = 'after';
        var hrs = Math.floor(sinceMidnight / 3600000);
        var mins = Math.floor((sinceMidnight % 3600000) / 60000);
        text = 'Happy ' + year + ' \u00b7 ' + hrs + 'h ' + pad(mins) + 'm in';
        if (titleNode) titleNode.textContent = 'Happy ' + year + '. The first songs of the year are here.';
      } else if (toMidnight > 0 && toMidnight <= 129600000) {
        phase = 'before';
        text = pad(toMidnight / 3600000) + ':' + pad((toMidnight % 3600000) / 60000) + ':' + pad((toMidnight % 60000) / 1000) + ' until ' + (year + 1);
      }
      node.textContent = text;
      node.classList.toggle('is-hidden', !text);
      node.setAttribute('data-phase', phase);
    };
    paint();
    setInterval(paint, 1000);
  })();

  var audio = document.getElementById('audio');
  var player = document.getElementById('player');
  var pArt = document.getElementById('p-art');
  var pTitle = document.getElementById('p-title');
  var pArtist = document.getElementById('p-artist');
  var pToggle = document.getElementById('p-toggle');
  var list = document.getElementById('list');
  var shelf = document.getElementById('shelf');
  var playlistView = document.getElementById('playlist');
  var currentMix = null;

  function token() {
    var hash = (location.hash || '').replace(/^#/, '');
    var params = new URLSearchParams(hash);
    return params.get('dtunes_handoff_token') || params.get('access_token') || '';
  }

  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function safeImg(value) {
    if (typeof value !== 'string') return '';
    var trimmed = value.trim();
    if (!trimmed) return '';
    if (/^\/dist\/new-year-2027\/[a-z0-9._-]+$/i.test(trimmed)) return trimmed;
    if (/^https?:\/\//i.test(trimmed)) return trimmed.replace(/^http:\/\//i, 'https://');
    return '';
  }

  function play(song, row) {
    if (!song || !song.url) return;
    document.querySelectorAll('.song.playing').forEach(function (el) { el.classList.remove('playing'); });
    if (row) row.classList.add('playing');
    audio.src = song.url;
    pArt.src = safeImg(song.img || '') || '/assets/DTunes_logo.png';
    pTitle.textContent = song.title || 'Track';
    pArtist.textContent = song.artist || '';
    player.classList.add('on');
    pToggle.textContent = '❚❚';
    audio.play().catch(function () { pToggle.textContent = '▶'; });
  }

  pToggle.addEventListener('click', function () {
    if (audio.paused) { audio.play().catch(function () {}); pToggle.textContent = '❚❚'; }
    else { audio.pause(); pToggle.textContent = '▶'; }
  });

  function bindImageErrors(root) {
    root.querySelectorAll('.ny-page-img').forEach(function (img) {
      img.addEventListener('error', function () {
        img.classList.add('img-hidden');
      }, { once: true });
    });
  }

  function showShelf() {
    currentMix = null;
    playlistView.classList.remove('on');
    playlistView.innerHTML = '';
    if (shelf) shelf.classList.remove('is-hidden');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  // A card opens the playlist. Nothing plays until the listener taps a song or
  // Play all, which is how every other playlist in the app behaves.
  function openPlaylist(mix) {
    if (!mix || !Array.isArray(mix.songs)) return;
    currentMix = mix;
    var songs = mix.songs || [];
    var totalSec = songs.reduce(function (acc, song) { return acc + (Number(song.duration) || 0); }, 0);
    var mins = Math.max(1, Math.round(totalSec / 60));
    playlistView.innerHTML =
      '<button class="pl-back" id="pl-back" type="button">← All mixes</button>'
      + '<div class="pl-hero">'
      + '<img class="pl-cover ny-page-img" src="' + esc(safeImg(mix.cover || '')) + '" alt="">'
      + '<div class="pl-body">'
      + '<div class="pl-eyebrow">New Year 2027</div>'
      + '<div class="pl-title">' + esc(mix.title || 'New Year 2027') + '</div>'
      + '<div class="pl-desc">' + esc(mix.description || '') + '</div>'
      + '<div class="pl-meta">' + songs.length + ' songs · ' + mins + ' min</div>'
      + '<div class="pl-actions"><button class="pl-play" id="pl-play" type="button">▶ Play all</button></div>'
      + '</div></div>'
      + '<div class="pl-list">'
      + songs.map(function (song, si) {
          return '<div class="song" data-song="' + si + '">'
            + '<img class="ny-page-img" src="' + esc(safeImg(song.img || '')) + '" alt="" loading="lazy">'
            + '<div><div class="song-title">' + esc(song.title || song.name || '') + '</div>'
            + '<div class="song-artist">' + esc(song.artist || song.primary_artists || '') + '</div></div></div>';
        }).join('')
      + '</div>';

    if (shelf) shelf.classList.add('is-hidden');
    playlistView.classList.add('on');
    window.scrollTo({ top: 0, behavior: 'auto' });

    bindImageErrors(playlistView);
    document.getElementById('pl-back').addEventListener('click', showShelf);
    document.getElementById('pl-play').addEventListener('click', function () {
      var rows = playlistView.querySelectorAll('.song');
      if (rows.length) play(songs[0], rows[0]);
    });
    playlistView.querySelectorAll('.song').forEach(function (row) {
      row.addEventListener('click', function () {
        play(songs[Number(row.getAttribute('data-song'))], row);
      });
    });
  }

  function render(mixes) {
    if (!mixes || !mixes.length) {
      list.innerHTML = '<div class="note">No mixes for this account yet.</div>';
      return;
    }
    list.innerHTML = mixes.map(function (mix, index) {
      return '<div class="mix" data-index="' + index + '">'
        + '<div class="mix-head" role="button" tabindex="0">'
        + '<img class="mix-cover ny-page-img" src="' + esc(safeImg(mix.cover || '')) + '" alt="" loading="lazy">'
        + '<div class="mix-body"><div class="mix-title">' + esc(mix.title || mix.categoryTitle || 'New Year 2027') + '</div>'
        + '<div class="mix-desc">' + esc(mix.description || '') + '</div>'
        + '<div class="mix-meta">' + (mix.songs ? mix.songs.length : 0) + ' songs</div></div></div>'
        + '</div>';
    }).join('');

    bindImageErrors(list);

    list.querySelectorAll('.mix-head').forEach(function (head) {
      var open = function () { openPlaylist(mixes[Number(head.parentElement.getAttribute('data-index'))]); };
      head.addEventListener('click', open);
      head.addEventListener('keydown', function (event) {
        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); open(); }
      });
    });
  }

  var handoff = token();
  if (!handoff) {
    list.innerHTML = '<div class="note">Sign in on D\'Tunes to get your New Year mixes.</div>'
      + '<a class="cta" href="https://tunes.d-verse.in/">Open D\'Tunes</a>';
    return;
  }

  fetch('/api/music/new-year-2027', {
    method: 'POST',
    headers: { 'content-type': 'application/json', Authorization: 'Bearer ' + handoff },
    body: JSON.stringify({ platform: 'android' })
  }).then(function (res) {
    if (!res.ok) throw new Error('http ' + res.status);
    return res.json();
  }).then(function (data) {
    render(data && data.mixes);
  }).catch(function () {
    list.innerHTML = '<div class="note">Could not load your mixes just now. Pull to refresh in a moment.</div>';
  });
})();
