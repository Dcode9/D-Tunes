const assert = require('node:assert/strict');
const { cleanTitle, areDuplicateTracks, deduplicateSongs } = require('../lib/deduplication');

const tests = [
  [{ title: 'Tum Hi Ho (Aashiqui 2)', artist: 'Arijit Singh', duration: 262, album: 'Aashiqui 2' }, { title: 'Tum Hi Ho', artist: 'Arijit Singh', duration: 262, album: 'Arijit Hits' }, true],
  [{ title: 'Kesariya (From "Brahmastra")', artist: 'Pritam, Arijit Singh', duration: 268 }, { title: 'Kesariya', artist: 'Arijit Singh, Pritam', duration: 268 }, true],
  [{ title: 'Gehra Hua (From "Dhurandhar")', artist: 'Shashwat Sachdev, Arijit Singh, Irshad Kamil', duration: 254 }, { title: 'Gehra Hua', artist: 'Irshad Kamil, Arijit Singh, Shashwat Sachdev', duration: 254 }, true],
  [{ title: 'Shape of You', artist: 'Ed Sheeran', duration: 233 }, { title: 'Shape of You (Acoustic)', artist: 'Ed Sheeran', duration: 228 }, false],
  [{ title: 'Starboy', artist: 'The Weeknd', duration: 230 }, { title: 'Starboy (feat. Daft Punk)', artist: 'The Weeknd, Daft Punk', duration: 230 }, true],
  [{ title: 'Blinding Lights - Single', artist: 'The Weeknd', duration: 200 }, { title: 'Blinding Lights', artist: 'The Weeknd', duration: 200 }, true],
  [{ title: 'Nadaan Parinde (Rockstar [2011])', artist: 'A.R. Rahman', duration: 384, album: 'Rockstar [2011]' }, { title: 'Nadaan Parinde', artist: 'A.R. Rahman', duration: 384, album: 'Best of Rahman' }, true],
  [{ title: 'Night Drive', artist: 'Synth Wave', duration: 210 }, { title: 'Night Drive (Slowed & Reverb)', artist: 'Synth Wave', duration: 210 }, false]
];

console.log('Running deduplication tests...');
let allPassed = true;
tests.forEach(([a, b, expected], idx) => {
  const res = areDuplicateTracks(a, b);
  const pass = res === expected;
  if (!pass) allPassed = false;
  console.log(`Test ${idx + 1}: ${a.title} vs ${b.title} => ${res} (${pass ? 'PASS' : 'FAIL'})`);
});

// Album stripping with special characters and HTML entities
assert.equal(cleanTitle('Kun Faya Kun (From &quot;Rockstar&quot;)', 'Rockstar'), 'kun faya kun');
assert.equal(cleanTitle('Tum Hi Ho (Aashiqui 2)', '[Aashiqui 2]!*?'), 'tum hi ho');
assert.equal(cleanTitle('Jai Ho - Slumdog Millionaire Edition', 'Slumdog Millionaire?+*'), 'jai ho');
assert.equal(cleanTitle('Simple Title Without Brackets', 'Some (Special) [Album] + * ?'), 'simple title without brackets');

// Exact ID short-circuiting and missing-URL metadata upgrade
const upgraded = deduplicateSongs([
  { id: 'first', title: 'Opening Track', artist: 'Artist A', duration: 200, url: 'https://cdn.example.com/first.mp3' },
  { id: 'target', title: 'Missing Stream', artist: 'Artist B', album: 'Album B', duration: 215, url: '' },
  { id: 'target', title: 'Missing Stream (Official Audio)', artist: 'Artist B', duration: 215, url: 'https://cdn.example.com/target.mp3' },
]);
assert.equal(upgraded.length, 2);
assert.equal(upgraded[1].url, 'https://cdn.example.com/target.mp3');
assert.equal(upgraded[1].album, 'Album B');

// Alternate-version separation in deduplicateSongs
const versions = deduplicateSongs([
  { id: 'v1', title: 'Midnight Rain', artist: 'Nova', duration: 190, url: 'https://cdn.example.com/v1.mp3' },
  { id: 'v2', title: 'Midnight Rain (Remix)', artist: 'Nova', duration: 190, url: 'https://cdn.example.com/v2.mp3' },
  { id: 'v3', title: 'Midnight Rain (Sped-Up)', artist: 'Nova', duration: 150, url: 'https://cdn.example.com/v3.mp3' },
]);
assert.equal(versions.length, 3);

// Same-reference ID short-circuit preserves exact object identity
const sameRef = Object.freeze({ id: 'same-1', title: 'Starlight', artist: 'Muse', album: 'Black Holes', duration: 240, url: 'https://cdn.example.com/s.mp3', img: 'https://cdn.example.com/s-500x500.jpg' });
const sameRefRes = deduplicateSongs([sameRef, sameRef]);
assert.equal(sameRefRes.length, 1);
assert.equal(sameRefRes[0], sameRef);

// Unicode dashes, HTML entities in artist/title, and feat./with tags
assert.equal(cleanTitle('Blinding Lights \u2013 Single'), 'blinding lights');
assert.equal(cleanTitle('Stay (with Justin Bieber)'), 'stay');
assert.equal(areDuplicateTracks(
  { title: 'Tum Hi Ho \u2014 From &quot;Aashiqui 2&quot;', artist: 'Arijit Singh &amp; Mithoon', duration: 262 },
  { title: 'Tum Hi Ho', artist: 'Mithoon, Arijit Singh', duration: 262 },
), true);

// Root-prefix match with shared artist and missing artist
const rootPrefixShared = deduplicateSongs([
  { id: 'rp-1', title: 'Kesariya (From "Brahmastra")', artist: 'Arijit Singh', album: 'Brahmastra', duration: 268, url: 'https://cdn.example.com/1.mp3', img: 'https://cdn.example.com/1-500x500.jpg' },
  { id: 'rp-2', title: 'Kesariya - Film Version', artist: 'Arijit Singh', album: '2026 Hits', duration: 268, url: 'https://cdn.example.com/2.mp3', img: 'https://cdn.example.com/2-500x500.jpg' },
]);
assert.equal(rootPrefixShared.length, 1);
assert.equal(rootPrefixShared[0].id, 'rp-1');

const missingArtistMatch = deduplicateSongs([
  { id: 'ma-1', title: 'Blinding Lights', artist: '', album: 'After Hours', duration: 200, url: 'https://cdn.example.com/a.mp3', img: 'https://cdn.example.com/a-500x500.jpg' },
  { id: 'ma-2', title: 'Blinding Lights (Bonus Track)', artist: 'The Weeknd', album: 'After Hours', duration: 200, url: 'https://cdn.example.com/b.mp3', img: 'https://cdn.example.com/b-500x500.jpg' },
]);
assert.equal(missingArtistMatch.length, 1);
assert.equal(missingArtistMatch[0].artist, 'The Weeknd');

// Non-ASCII Unicode titles preserve full Unicode normalization
assert.equal(cleanTitle('Caf\u00e9 del Mar (Official Audio)'), 'caf\u00e9 del mar');

if (allPassed) {
  console.log('ALL DEDUP TESTS PASSED!');
} else {
  console.error('SOME DEDUP TESTS FAILED!');
  process.exit(1);
}
