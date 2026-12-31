(function () {
  'use strict';
  var audio = document.getElementById('audio');
  var player = document.getElementById('player');
  var pArt = document.getElementById('p-art');
  var pTitle = document.getElementById('p-title');
  var pArtist = document.getElementById('p-artist');
  var pToggle = document.getElementById('p-toggle');
  var list = document.getElementById('list');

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
    pArt.src = safeImg(song.img || '');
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

  function render(mixes) {
    if (!mixes || !mixes.length) {
      list.innerHTML = '<div class="note">No mixes for this account yet.</div>';
      return;
    }
    list.innerHTML = mixes.map(function (mix, index) {
      var songs = (mix.songs || []).map(function (song, si) {
        return '<div class="song" data-mix="' + index + '" data-song="' + si + '">'
          + '<img class="ny-page-img" src="' + esc(safeImg(song.img || '')) + '" alt="" loading="lazy">'
          + '<div><div class="song-title">' + esc(song.title || song.name || '') + '</div>'
          + '<div class="song-artist">' + esc(song.artist || song.primary_artists || '') + '</div></div></div>';
      }).join('');
      return '<div class="mix" data-index="' + index + '">'
        + '<div class="mix-head">'
        + '<img class="mix-cover ny-page-img" src="' + esc(safeImg(mix.cover || '')) + '" alt="" loading="lazy">'
        + '<div><div class="mix-title">' + esc(mix.title || mix.categoryTitle || 'New Year 2027') + '</div>'
        + '<div class="mix-desc">' + esc(mix.description || '') + '</div>'
        + '<div class="mix-meta">' + (mix.songs ? mix.songs.length : 0) + ' songs</div></div></div>'
        + '<div class="songs">' + songs + '</div></div>';
    }).join('');

    list.querySelectorAll('.ny-page-img').forEach(function (img) {
      img.addEventListener('error', function () {
        img.classList.add('img-hidden');
      }, { once: true });
    });

    list.querySelectorAll('.mix-head').forEach(function (head) {
      head.addEventListener('click', function () {
        var card = head.parentElement;
        var wasOpen = card.classList.contains('open');
        list.querySelectorAll('.mix.open').forEach(function (el) { el.classList.remove('open'); });
        if (!wasOpen) card.classList.add('open');
      });
    });

    list.querySelectorAll('.song').forEach(function (row) {
      row.addEventListener('click', function () {
        var mix = mixes[Number(row.getAttribute('data-mix'))];
        var song = mix && mix.songs ? mix.songs[Number(row.getAttribute('data-song'))] : null;
        play(song, row);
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
