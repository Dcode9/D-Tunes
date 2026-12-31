/*
 * New Year 2027 curated seeds.
 *
 * The seasonal mixes used to be dealt straight out of the recommendation
 * engine, which surfaces songs that fit the listener's taste but are often
 * obscure album cuts or library filler ("Indie Pop — DJ izz"). A New Year
 * shelf has to read like songs people know, so each region gets a hand-written
 * list of genuinely well-known tracks, tagged by the moment they suit.
 *
 * Seeds are search queries, not hard-coded ids: the id stays valid across
 * catalogue changes, and a seed that no longer resolves is simply skipped.
 * Resolution is cached per language for a few hours so the cost is paid once.
 */

const TAGS = Object.freeze({
  NY: 'ny', // belongs on a New Year shelf in general
  PARTY: 'party',
  COUNTDOWN: 'countdown',
  MORNING: 'morning',
  CLASSIC: 'classic',
  DANCE: 'dance',
  ROMANTIC: 'romantic',
  ANTHEM: 'anthem',
});

const { NY, PARTY, COUNTDOWN, MORNING, CLASSIC, DANCE, ROMANTIC, ANTHEM } = TAGS;

function seed(query, tags, options = {}) {
  // titleOnly: the catalogue credits this song to artists a search will not
  // echo back (compilations, label uploads), so match on the title alone.
  return { query, tags, titleOnly: Boolean(options.titleOnly) };
}

// Hindi: the region this account resolves to, so it carries the deepest list.
const HINDI = [
  seed('Kesariya Arijit Singh', [ANTHEM, ROMANTIC, NY]),
  seed('Tum Hi Ho Arijit Singh', [ANTHEM, ROMANTIC]),
  seed('Channa Mereya Arijit Singh', [ANTHEM, ROMANTIC]),
  seed('Gerua Arijit Singh', [ANTHEM, ROMANTIC]),
  seed('Apna Bana Le Arijit Singh', [ROMANTIC, NY]),
  seed('Saiyaara Faheem Abdullah', [NY, ANTHEM, ROMANTIC]),
  seed('Jhoome Jo Pathaan Arijit Singh', [DANCE, PARTY]),
  seed('Zinda Banda Anirudh Ravichander', [PARTY, COUNTDOWN, DANCE]),
  seed('Chaleya Arijit Singh', [ROMANTIC, NY]),
  seed('Kala Chashma Badshah Neha Kakkar', [DANCE, PARTY]),
  seed('Kar Gayi Chull Badshah', [DANCE, PARTY]),
  seed('Aankh Marey Mika Singh Neha Kakkar', [DANCE, PARTY]),
  seed('Chammak Challo Akon Hamsika Iyer', [DANCE, PARTY]),
  seed('Desi Girl Shankar Mahadevan Sunidhi Chauhan', [DANCE, PARTY]),
  seed('Jai Ho A R Rahman Sukhwinder Singh', [ANTHEM, COUNTDOWN]),
  seed('Chaiyya Chaiyya Sukhwinder Singh', [ANTHEM, PARTY]),
  seed('Kabira Tochi Raina Rekha Bhardwaj', [MORNING, CLASSIC]),
  seed('Tum Se Hi Mohit Chauhan', [MORNING, ROMANTIC]),
  seed('Kun Faya Kun A R Rahman', [MORNING, CLASSIC]),
  seed('Kal Ho Naa Ho Sonu Nigam', [CLASSIC, MORNING]),
  seed('Tujhe Dekha Toh Kumar Sanu Lata Mangeshkar', [CLASSIC, ROMANTIC]),
  seed('Pehla Nasha Udit Narayan Sadhana Sargam', [CLASSIC, ROMANTIC]),
  seed('Kuch Kuch Hota Hai Udit Narayan Alka Yagnik', [CLASSIC, NY]),
  seed('Lag Ja Gale Lata Mangeshkar', [CLASSIC, ROMANTIC]),
  seed('Yeh Shaam Mastani Kishore Kumar', [CLASSIC, ROMANTIC]),
  seed('Raataan Lambiyan Jubin Nautiyal Asees Kaur', [ROMANTIC, NY]),
  seed('Lut Gaye Jubin Nautiyal', [ROMANTIC]),
  seed('Ranjha B Praak', [ROMANTIC, MORNING]),
  seed('Agar Tum Saath Ho Arijit Singh Alka Yagnik', [ROMANTIC, CLASSIC]),
  seed('Pehli Nazar Mein', [ROMANTIC], { titleOnly: true }),
  seed('Tera Ban Jaunga Akhil Sachdeva Tulsi Kumar', [ROMANTIC, NY]),
  seed('Shayad Arijit Singh', [ROMANTIC, MORNING]),
  seed('Hawayein Arijit Singh', [ROMANTIC]),
  seed('Ilahi Arijit Singh', [MORNING]),
  seed('Iktara Kavita Seth', [MORNING, CLASSIC]),
  seed('Saibo Shreya Ghoshal Tochi Raina', [ROMANTIC, MORNING]),
  seed('Tujh Mein Rab Dikhta Hai Roop Kumar Rathod', [ROMANTIC, CLASSIC]),
  seed('Main Agar Kahoon Sonu Nigam Shreya Ghoshal', [ROMANTIC, CLASSIC]),
  seed('Yeh Dil Deewana Sonu Nigam', [CLASSIC]),
  seed('Pyar Diwana Hota Hai Kishore Kumar', [CLASSIC]),
  seed('Roop Tera Mastana Kishore Kumar', [CLASSIC]),
  seed('Mere Sapno Ki Rani Kishore Kumar', [CLASSIC, MORNING]),
  seed('Dum Maro Dum Asha Bhosle', [PARTY, CLASSIC]),
  seed('Chura Liya Hai Tumne Asha Bhosle Kishore Kumar', [CLASSIC, ROMANTIC]),
  seed('Swag Se Swagat Vishal Dadlani Neha Bhasin', [DANCE, PARTY]),
  seed('Tamma Tamma Again Bappi Lahiri Anuradha Paudwal', [DANCE, PARTY]),
  seed('London Thumakda Labh Janjua', [PARTY, DANCE]),
  seed('Gallan Goodiyaan Farhan Akhtar', [PARTY, NY]),
  seed('Nachde Ne Saare Jasleen Royal', [PARTY, NY]),
  seed('Apna Time Aayega Ranveer Singh', [ANTHEM, COUNTDOWN]),
  seed('Zinda Siddharth Mahadevan', [ANTHEM, COUNTDOWN]),
  seed('Chak De India Sukhwinder Singh', [ANTHEM, COUNTDOWN]),
  seed('Bole Chudiyan Amit Kumar Sonu Nigam', [PARTY, CLASSIC]),
  seed('Suraj Hua Maddham Sonu Nigam Alka Yagnik', [ROMANTIC, CLASSIC]),
  seed('Dil To Pagal Hai Lata Mangeshkar Udit Narayan', [CLASSIC, ROMANTIC]),
  seed('Jo Tum Mere Ho Anuv Jain', [NY, ROMANTIC]),
  seed('Husn Anuv Jain', [ROMANTIC, MORNING]),
];

const GLOBAL = [
  seed('Blinding Lights The Weeknd', [DANCE, PARTY, ANTHEM]),
  seed('Levitating Dua Lipa', [DANCE, PARTY]),
  seed('Uptown Funk Mark Ronson Bruno Mars', [DANCE, PARTY]),
  seed('Shape of You Ed Sheeran', [NY, PARTY]),
  seed('Perfect Ed Sheeran', [ROMANTIC]),
  seed('Rolling in the Deep Adele', [ANTHEM]),
  seed('Someone Like You Adele', [ROMANTIC, MORNING]),
  seed('Counting Stars OneRepublic', [ANTHEM, COUNTDOWN]),
  seed('Wake Me Up Avicii', [PARTY, COUNTDOWN, DANCE]),
  seed("Don't Start Now Dua Lipa", [DANCE, PARTY]),
  seed('As It Was Harry Styles', [NY, MORNING]),
  seed('Flowers Miley Cyrus', [NY, ANTHEM]),
  seed('Espresso Sabrina Carpenter', [PARTY]),
  seed('Mr. Brightside The Killers', [ANTHEM, PARTY]),
  seed('Viva La Vida Coldplay', [ANTHEM]),
  seed('A Sky Full of Stars Coldplay', [COUNTDOWN, ANTHEM]),
  seed('Clocks Coldplay', [MORNING]),
  seed('Stay The Kid Laroi Justin Bieber', [NY, ROMANTIC]),
  seed('Golden Hour JVKE', [ROMANTIC, MORNING]),
  seed('Die With A Smile Lady Gaga Bruno Mars', [ROMANTIC]),
  seed('Birds of a Feather Billie Eilish', [NY, MORNING]),
  seed('Cruel Summer Taylor Swift', [PARTY, DANCE]),
  seed('Shake It Off Taylor Swift', [PARTY, DANCE]),
  seed('Happy Pharrell Williams', [PARTY, NY]),
  seed('Watermelon Sugar Harry Styles', [NY, PARTY]),
  seed('Adore You Harry Styles', [ROMANTIC, NY]),
  seed('Heat Waves Glass Animals', [NY, MORNING]),
  seed('Stay The Kid LAROI Justin Bieber', [NY]),
  seed('Peaches Justin Bieber', [NY]),
  seed('Save Your Tears The Weeknd', [NY]),
  seed('Starboy The Weeknd Daft Punk', [PARTY, DANCE]),
  seed('Photograph Ed Sheeran', [ROMANTIC, MORNING]),
  seed('Bad Habits Ed Sheeran', [DANCE, PARTY]),
  seed('Memories Maroon 5', [MORNING, NY]),
  seed('Sugar Maroon 5', [ROMANTIC, NY]),
  seed("Can't Stop the Feeling Justin Timberlake", [PARTY, DANCE]),
  seed('Just the Way You Are Bruno Mars', [ROMANTIC]),
  seed('Locked Out of Heaven Bruno Mars', [PARTY, DANCE]),
  seed('Night Changes One Direction', [ROMANTIC, MORNING]),
  seed('Story of My Life One Direction', [ANTHEM, NY]),
];

const PUNJABI = [
  seed('Lover Diljit Dosanjh', [ROMANTIC, NY]),
  seed('Proper Patola Diljit Dosanjh', [DANCE, PARTY]),
  seed('Born to Shine Diljit Dosanjh', [ANTHEM, PARTY]),
  seed('G.O.A.T. Diljit Dosanjh', [ANTHEM]),
  seed('Brown Munde AP Dhillon', [PARTY, DANCE]),
  seed('Excuses AP Dhillon', [PARTY, NY]),
  seed('Insane AP Dhillon', [NY, PARTY]),
  seed('Tauba Tauba Karan Aujla', [DANCE, PARTY]),
  seed('Softly Karan Aujla', [NY, ROMANTIC]),
  seed('295 Sidhu Moose Wala', [ANTHEM]),
  seed('Legend Sidhu Moose Wala', [ANTHEM]),
  seed('Bambiha Bole Sidhu Moose Wala', [PARTY, DANCE]),
  seed('Lahore Guru Randhawa', [PARTY, DANCE]),
  seed('High Rated Gabru Guru Randhawa', [PARTY, DANCE]),
  seed('Pasoori', [ROMANTIC, NY], { titleOnly: true }),
];

const TAMIL = [
  seed('Rowdy Baby Dhee Dhanush', [DANCE, PARTY]),
  seed('Vaathi Coming Anirudh Ravichander', [PARTY, DANCE]),
  seed('Arabic Kuthu Anirudh Ravichander', [PARTY, DANCE]),
  seed('Naa Ready Anirudh Ravichander', [PARTY, ANTHEM]),
  seed('Kaavaalaa Anirudh Ravichander', [DANCE, PARTY]),
  seed('Why This Kolaveri Di Dhanush', [ANTHEM, NY]),
  seed('Enjoy Enjaami Arivu', [ANTHEM, PARTY]),
  seed('Munbe Vaa A R Rahman', [ROMANTIC, MORNING]),
  seed('Vaseegara Bombay Jayashri', [ROMANTIC, MORNING]),
  seed('Nenjukkul Peidhidum Harris Jayaraj', [ROMANTIC]),
  seed('Kannana Kanne', [ROMANTIC, MORNING], { titleOnly: true }),
  seed('Halamithi Habibo Anirudh Ravichander', [PARTY, DANCE]),
];

const TELUGU = [
  seed('Naatu Naatu', [ANTHEM, PARTY, DANCE], { titleOnly: true }),
  seed('Butta Bomma Armaan Malik', [ROMANTIC, DANCE]),
  seed('Samajavaragamana Sid Sriram', [ROMANTIC, MORNING]),
  seed('Ramuloo Ramulaa Anurag Kulkarni', [DANCE, PARTY]),
  seed('Oo Antava Indravathi Chauhan', [DANCE, PARTY]),
  seed('Kalaavathi Sid Sriram', [ROMANTIC]),
  seed('Srivalli Sid Sriram', [ROMANTIC, NY]),
  seed('Kurchi Madathapetti', [PARTY, DANCE], { titleOnly: true }),
  seed('Fear Song Anirudh Ravichander', [ANTHEM, COUNTDOWN]),
  seed('Dabidi Dibidi', [DANCE, PARTY], { titleOnly: true }),
];

const BENGALI = [
  seed('Amake Amar Moto Thakte Dao Anupam Roy', [CLASSIC, MORNING]),
  seed('Bojhena Shey Bojhena Arijit Singh', [ROMANTIC]),
  seed('Mon Majhi Re Arijit Singh', [ROMANTIC, MORNING]),
  seed('Piya Re', [ROMANTIC, MORNING], { titleOnly: true }),
  seed('Benche Thakar Gaan Anupam Roy', [ANTHEM, MORNING]),
  seed('Kolkata Anupam Roy', [CLASSIC, NY]),
  seed('Tomake Chai Arijit Singh', [ROMANTIC, NY]),
  seed('Ei Bhalobasha Emon Hoy', [ROMANTIC, MORNING], { titleOnly: true }),
];

const MARATHI = [
  seed('Zingaat Ajay Atul', [PARTY, DANCE]),
  seed('Deva Shree Ganesha Ajay Atul', [ANTHEM, COUNTDOWN]),
  seed('Apsara Aali Ajay Atul', [DANCE, PARTY]),
  seed('Kombdi Palali', [PARTY, DANCE], { titleOnly: true }),
  seed('Sairat Zaala Ji Ajay Atul', [ROMANTIC]),
  seed('Yad Lagla Ajay Atul', [ROMANTIC, MORNING]),
  seed('Wajle Ki Bara', [ROMANTIC, CLASSIC], { titleOnly: true }),
];

const GUJARATI = [
  seed('Chogada Darshan Raval', [DANCE, PARTY]),
  seed('Kamariya Mitron Darshan Raval', [DANCE, PARTY]),
  seed('Dholida', [DANCE, PARTY], { titleOnly: true }),
  seed('Vhalam Aavo Ne Sachin Jigar', [ROMANTIC, MORNING]),
  seed('Kesariyo Rang', [PARTY, NY], { titleOnly: true }),
  seed('Tara Vina Shyam', [MORNING, CLASSIC], { titleOnly: true }),
];

const BHOJPURI = [
  seed('Lollipop Lagelu Pawan Singh', [PARTY, DANCE]),
  seed('Chhalakata Hamro Jawaniya Khesari Lal Yadav', [PARTY, DANCE]),
  seed('Nathuniya Khesari Lal Yadav', [PARTY]),
  seed('Saiyan Ji', [PARTY], { titleOnly: true }),
];

const KANNADA = [
  seed('Belageddu Vijay Prakash', [ROMANTIC, MORNING]),
  seed('Kunidu Kunidu Baare', [PARTY, NY], { titleOnly: true }),
  seed('Ninnindale Sonu Nigam', [ROMANTIC]),
  seed('Yaare Koogadali', [ANTHEM, PARTY], { titleOnly: true }),
];

const MALAYALAM = [
  seed('Manikya Malaraya Poovi Vineeth Sreenivasan', [NY, PARTY]),
  seed('Malare Vijay Yesudas', [ROMANTIC, MORNING]),
  seed('Jeevamshamayi Kailas', [ROMANTIC, MORNING]),
  seed('Pavizha Mazhaye K S Harisankar', [ROMANTIC]),
];

const URDU = [
  seed('Pasoori', [ROMANTIC, NY], { titleOnly: true }),
  seed('Afreen Afreen', [CLASSIC, MORNING], { titleOnly: true }),
  seed('Tera Woh Pyar', [ROMANTIC, MORNING], { titleOnly: true }),
  seed('Tu Jhoom', [ANTHEM, MORNING], { titleOnly: true }),
  seed('Kana Yaari', [NY, PARTY], { titleOnly: true }),
];

const SPANISH = [
  seed('Despacito Luis Fonsi Daddy Yankee', [DANCE, PARTY]),
  seed('Bailando Enrique Iglesias', [DANCE, PARTY]),
  seed('Vivir Mi Vida Marc Anthony', [PARTY, ANTHEM]),
  seed('La Camisa Negra Juanes', [PARTY, NY]),
  seed('Tusa Karol G Nicki Minaj', [PARTY, DANCE]),
  seed('Pepas Farruko', [PARTY, COUNTDOWN]),
  seed('Danza Kuduro', [DANCE, PARTY], { titleOnly: true }),
  seed('Titi Me Pregunto', [PARTY, NY], { titleOnly: true }),
];

const KOREAN = [
  seed('Dynamite BTS', [DANCE, PARTY, NY]),
  seed('Butter BTS', [DANCE, PARTY]),
  seed('How You Like That BLACKPINK', [ANTHEM, PARTY]),
  seed('APT Rose Bruno Mars', [PARTY, DANCE]),
  seed('Gangnam Style PSY', [PARTY, NY]),
  seed('Super Shy NewJeans', [NY, DANCE]),
  seed('Cupid FIFTY FIFTY', [NY, MORNING]),
];

const JAPANESE = [
  seed('Yoru ni Kakeru', [ANTHEM, NY], { titleOnly: true }),
  seed('Idol YOASOBI', [ANTHEM, PARTY]),
  seed('Lemon Kenshi Yonezu', [ANTHEM, MORNING]),
  seed('Pretender', [ROMANTIC, MORNING], { titleOnly: true }),
  seed('Dry Flower', [ROMANTIC, MORNING], { titleOnly: true }),
  seed('Gurenge LiSA', [ANTHEM, PARTY]),
];

const NEW_YEAR_CURATED = Object.freeze({
  hindi: HINDI,
  english: GLOBAL,
  punjabi: PUNJABI,
  tamil: TAMIL,
  telugu: TELUGU,
  bengali: BENGALI,
  marathi: MARATHI,
  gujarati: GUJARATI,
  bhojpuri: BHOJPURI,
  kannada: KANNADA,
  malayalam: MALAYALAM,
  urdu: URDU,
  spanish: SPANISH,
  korean: KOREAN,
  japanese: JAPANESE,
});

const RESOLVE_TTL_MS = 6 * 60 * 60 * 1000;
const resolveCache = new Map(); // language -> { at, songs: [{ song, tags }] }

function normalizeText(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/\(from[^)]*\)/g, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// A search can answer with a cover, a lofi flip, a remix, or an unrelated song
// that happens to share a word. Score the candidates instead of trusting rank:
// the title has to start with what we asked for, the credited artist has to
// include the artist we asked for, and derivative versions are pushed down.
const DERIVATIVE_RE = /(lofi|lo-fi|slowed|reverb|cover|karaoke|instrumental|remix|mashup|teaser|reprise|flip|8d audio|sped up|nightcore|dance mix|unplugged|arabic version|english version|tamil version|telugu version)/i;

function scoreCandidate(song, query, titleOnly = false) {
  const queryTokens = normalizeText(query).split(' ').filter(Boolean);
  if (queryTokens.length === 0) return -1;
  const title = normalizeText(song && (song.title || song.name));
  const artist = normalizeText(song && (song.artist || song.primary_artists));
  if (!title) return -1;
  const titleTokens = title.split(' ');
  const lead = queryTokens[0];
  if (titleTokens[0] !== lead && !title.includes(lead)) return -1;
  let score = titleTokens[0] === lead ? 3 : 1;
  const rest = queryTokens.slice(1);
  const artistHits = rest.filter((word) => word.length > 2 && artist.includes(word)).length;
  const titleHits = rest.filter((word) => word.length > 2 && title.includes(word)).length;
  score += artistHits * 2 + titleHits;
  // A seed that names an artist must be answered by that artist, otherwise it
  // is a cover by someone we did not ask for.
  if (artistHits === 0 && !titleOnly) return -1;
  // A lofi flip or a karaoke track is not the song anybody means.
  if (DERIVATIVE_RE.test(song.title || '')) return -1;
  return score;
}

function pickSeedMatch(results, query, titleOnly = false) {
  const list = Array.isArray(results) ? results : [];
  let best = null;
  let bestScore = 0;
  for (const song of list) {
    if (!song || !song.url) continue;
    const score = scoreCandidate(song, query, titleOnly);
    if (score > bestScore) {
      best = song;
      bestScore = score;
    }
  }
  return bestScore > 0 ? best : null;
}

async function resolveLanguage(language, saavnClient, options = {}) {
  const key = String(language || 'hindi').toLowerCase();
  const seeds = NEW_YEAR_CURATED[key] || [];
  if (seeds.length === 0) return [];
  if (!saavnClient || typeof saavnClient.searchSongs !== 'function') return [];

  const cached = resolveCache.get(key);
  if (cached && Date.now() - cached.at < RESOLVE_TTL_MS) return cached.songs;

  const { signal = null } = options;
  const results = await Promise.all(seeds.map(async (entry) => {
    if (!entry.query) return null;
    try {
      const found = await saavnClient.searchSongs(entry.query, 6, { signal });
      const match = pickSeedMatch(found, entry.query, entry.titleOnly);
      if (!match || !match.url) return null;
      return { song: match, tags: entry.tags || [] };
    } catch (_) {
      return null;
    }
  }));

  const songs = results.filter(Boolean);
  if (songs.length > 0) resolveCache.set(key, { at: Date.now(), songs });
  return songs;
}

function clearCuratedCache() {
  resolveCache.clear();
}

function curatedForLanguage(language) {
  return NEW_YEAR_CURATED[String(language || 'hindi').toLowerCase()] || [];
}

module.exports = {
  TAGS,
  NEW_YEAR_CURATED,
  curatedForLanguage,
  resolveLanguage,
  clearCuratedCache,
  pickSeedMatch,
  scoreCandidate,
};
