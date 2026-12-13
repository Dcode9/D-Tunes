const test = require('node:test');
const assert = require('node:assert/strict');
const { cleanTitle, areDuplicateTracks, deduplicateSongs } = require('../lib/deduplication');

const duplicateCases = [
  [
    { title: 'Tum Hi Ho (Aashiqui 2)', artist: 'Arijit Singh', duration: 262, album: 'Aashiqui 2' },
    { title: 'Tum Hi Ho', artist: 'Arijit Singh', duration: 262, album: 'Arijit Hits' },
    true,
  ],
  [
    { title: 'Kesariya (From "Brahmastra")', artist: 'Pritam, Arijit Singh', duration: 268 },
    { title: 'Kesariya', artist: 'Arijit Singh, Pritam', duration: 268 },
    true,
  ],
  [
    { title: 'Gehra Hua (From "Dhurandhar")', artist: 'Shashwat Sachdev, Arijit Singh, Irshad Kamil', duration: 254 },
    { title: 'Gehra Hua', artist: 'Irshad Kamil, Arijit Singh, Shashwat Sachdev', duration: 254 },
    true,
  ],
  [
    { title: 'Shape of You', artist: 'Ed Sheeran', duration: 233 },
    { title: 'Shape of You (Acoustic)', artist: 'Ed Sheeran', duration: 228 },
    false,
  ],
  [
    { title: 'Starboy', artist: 'The Weeknd', duration: 230 },
    { title: 'Starboy (feat. Daft Punk)', artist: 'The Weeknd, Daft Punk', duration: 230 },
    true,
  ],
  [
    { title: 'Blinding Lights - Single', artist: 'The Weeknd', duration: 200 },
    { title: 'Blinding Lights', artist: 'The Weeknd', duration: 200 },
    true,
  ],
];

test('Deduplication: areDuplicateTracks identifies duplicate and distinct tracks accurately', async (t) => {
  for (const [a, b, expected] of duplicateCases) {
    await t.test(`${a.title} vs ${b.title} => ${expected}`, () => {
      assert.strictEqual(areDuplicateTracks(a, b), expected);
    });
  }
});

test('Deduplication: cleanTitle normalizes film/feat suffixes and deduplicateSongs collapses duplicates', () => {
  assert.strictEqual(cleanTitle('Kesariya (From "Brahmastra")'), 'kesariya');
  assert.strictEqual(cleanTitle('Starboy (feat. Daft Punk)'), 'starboy');

  const deduped = deduplicateSongs([
    { id: '1', title: 'Kesariya (From "Brahmastra")', artist: 'Pritam, Arijit Singh', duration: 268 },
    { id: '2', title: 'Kesariya', artist: 'Arijit Singh, Pritam', duration: 268 },
    { id: '3', title: 'Shape of You', artist: 'Ed Sheeran', duration: 233 },
    { id: '4', title: 'Shape of You (Acoustic)', artist: 'Ed Sheeran', duration: 228 },
  ]);

  assert.strictEqual(deduped.length, 3);
});
