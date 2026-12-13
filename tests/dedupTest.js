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

if (allPassed) {
  console.log('ALL DEDUP TESTS PASSED!');
} else {
  console.error('SOME DEDUP TESTS FAILED!');
  process.exit(1);
}
