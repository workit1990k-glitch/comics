// scripts/build-index.mjs
// Scans DATA_DIR for *.json, dedupes by id, writes:
//   public/data/index-manifest.json   { pages, pageSize, total }
//   public/data/index-0.json, index-1.json, ...   (lightweight filter/sort entries)
//   public/data/shards/N.json         (full items, SHARD_SIZE per shard)
import fs from 'node:fs/promises';
import path from 'node:path';

const DATA_DIR      = process.env.DATA_DIR || 'comics/data';
const OUT_DIR       = 'public/data';
const INDEX_PAGE_SIZE = 2000;   // entries per index page (small, fast to fetch)
const SHARD_SIZE      = 60;     // full items per detail shard

// ---------- discover files ----------
async function listJsonFiles(dir) {
  const out = [];
  async function walk(d) {
    let entries;
    try { entries = await fs.readdir(d, { withFileTypes: true }); }
    catch (e) { console.warn(`skip dir ${d}: ${e.message}`); return; }
    for (const ent of entries) {
      const full = path.join(d, ent.name);
      if (ent.isDirectory()) await walk(full);
      else if (ent.isFile() && ent.name.toLowerCase().endsWith('.json')) out.push(full);
    }
  }
  await walk(dir);
  return out.sort();
}

// guess country from filename; fallback to unknown
function countryFromFilename(name) {
  const n = name.toLowerCase();
  if (/(^|[^a-z])kr([^a-z]|$)/.test(n) || n.includes('korea')) return 'KR';
  if (/(^|[^a-z])jp([^a-z]|$)/.test(n) || n.includes('japan')) return 'JP';
  if (n.includes('cn') || n.includes('china')) return 'CN';
  return 'UNKNOWN';
}

// ---------- main ----------
const files = await listJsonFiles(DATA_DIR);
console.log(`found ${files.length} json files under ${DATA_DIR}`);

const seen = new Set();
const indexEntries = [];     // lightweight entries for filtering/sorting
const shards = [];           // shards[s] = array of full items

let totalRaw = 0;

for (const file of files) {
  const country = countryFromFilename(path.basename(file));
  let raw;
  try {
    raw = await fs.readFile(file, 'utf8');
  } catch (e) {
    console.warn(`read fail ${file}: ${e.message}`);
    continue;
  }

  let arr;
  try {
    arr = JSON.parse(raw);
  } catch (e) {
    console.warn(`parse fail ${file}: ${e.message}`);
    continue;
  }
  if (!Array.isArray(arr)) {
    console.warn(`not an array, skipping ${file}`);
    continue;
  }
  totalRaw += arr.length;

  for (const item of arr) {
    if (!item || typeof item !== 'object') continue;
    if (item.id == null) continue;
    if (seen.has(item.id)) continue;    // skip duplicate by id
    seen.add(item.id);

    // normalize
    const titleObj = item.title || {};
    const title    = titleObj.english || titleObj.romaji || titleObj.native || 'Untitled';
    const native   = titleObj.native || '';
    const year     = item.startDate?.year ?? null;
    const score    = item.averageScore ?? null;
    const pop      = item.popularity ?? 0;
    const type     = item.format ?? 'UNKNOWN';
    const cover    = item.coverImage?.large || item.coverImage?.extraLarge || '';

    // full item for shard
    const full = {
      id: item.id,
      _title:  title,
      _native: native,
      _year:   year,
      _score:  score,
      _pop:    pop,
      _type:   type,
      _country: country,
      _cover:  cover,
      genres:  item.genres || [],
      description: item.description || '',
      status: item.status || null,
      chapters: item.chapters ?? null,
      volumes: item.volumes ?? null,
      episodes: item.episodes ?? null,
      duration: item.duration ?? null,
      synonyms: item.synonyms || [],
      _raw: { title: titleObj, startDate: item.startDate || null, endDate: item.endDate || null },
    };

    // place into shard
    const shardId = Math.floor(indexEntries.length / SHARD_SIZE);
    if (!shards[shardId]) shards[shardId] = [];
    const position = shards[shardId].length;
    shards[shardId].push(full);

    // lightweight index entry
    indexEntries.push({
      i: item.id,           // id
      t: title,             // display title
      n: native,            // native title
      y: year,
      s: score,
      p: pop,
      k: type,              // kind/format
      c: country,
      q: shardId,           // shard id
      o: position,          // offset inside shard
    });
  }
}

// ---------- write ----------
await fs.mkdir(path.join(OUT_DIR, 'shards'), { recursive: true });

// index pages
const pages = [];
for (let start = 0, page = 0; start < indexEntries.length; start += INDEX_PAGE_SIZE, page++) {
  const slice = indexEntries.slice(start, start + INDEX_PAGE_SIZE);
  const file = path.join(OUT_DIR, `index-${page}.json`);
  await fs.writeFile(file, JSON.stringify(slice));
  pages.push({ page, count: slice.length });
}

await fs.writeFile(
  path.join(OUT_DIR, 'index-manifest.json'),
  JSON.stringify({
    total: indexEntries.length,
    pageSize: INDEX_PAGE_SIZE,
    pageCount: pages.length,
    pages,
  })
);

// shards
for (let i = 0; i < shards.length; i++) {
  await fs.writeFile(
    path.join(OUT_DIR, 'shards', `${i}.json`),
    JSON.stringify(shards[i] || [])
  );
}

console.log(
  `raw=${totalRaw} unique=${indexEntries.length} ` +
  `indexPages=${pages.length} shards=${shards.length}`
);
