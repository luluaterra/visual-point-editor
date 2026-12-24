const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { performance } = require('node:perf_hooks');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

function extractFunction(name) {
  const start = html.indexOf(`function ${name}(`);
  assert.notEqual(start, -1, `Missing function ${name}`);
  const body = html.indexOf('{', start);
  let depth = 0;
  for (let i = body; i < html.length; i += 1) {
    if (html[i] === '{') depth += 1;
    if (html[i] === '}') depth -= 1;
    if (depth === 0) return html.slice(start, i + 1);
  }
  throw new Error(`Unclosed function ${name}`);
}

const functions = ['closeBitmap', 'tileMemoryKey', 'getMemTile', 'putMemTile', 'enforceTileMemory']
  .map(extractFunction).join('\n');

function createCache(limit = 3, current = 'current') {
  const context = vm.createContext({
    tileMemory: new Map(),
    tileMemoryClock: 0,
    TILE_MEMORY_LIMIT: limit,
    currentImageMeta: current ? { hiresCacheKey: current } : null,
    hiresCacheKeyForMeta: (meta) => meta.fallbackKey,
  });
  vm.runInContext(functions, context);
  return context;
}

function bitmap(name) {
  return { name, closes: 0, close() { this.closes += 1; } };
}

function put(cache, image, tile, value = bitmap(`${image}/${tile}`)) {
  cache.putMemTile({ hiresCacheKey: image }, 0, tile, 0, value);
  return value;
}

function keys(cache) {
  return [...cache.tileMemory.keys()];
}

// The current image stays protected even when its tiles were used less recently.
{
  const cache = createCache();
  const protectedTile = put(cache, 'current', 0);
  const otherOld = put(cache, 'other', 0);
  put(cache, 'other', 1);
  put(cache, 'current', 1);
  assert.deepEqual(keys(cache), ['current|0|0|0', 'other|0|1|0', 'current|0|1|0']);
  assert.equal(otherOld.closes, 1);
  assert.equal(protectedTile.closes, 0);
}

// Hits promote a tile, while replacing a key releases only the replaced bitmap.
for (const current of ['current', null]) {
  const cache = createCache(2, current);
  const old = put(cache, 'current', 0);
  const victim = put(cache, 'current', 1);
  assert.equal(cache.getMemTile({ hiresCacheKey: 'current' }, 0, 0, 0), old);
  put(cache, 'current', 2);
  assert.deepEqual(keys(cache), ['current|0|0|0', 'current|0|2|0']);
  assert.equal(victim.closes, 1);
  const replacement = put(cache, 'current', 0);
  assert.equal(old.closes, 1);
  put(cache, 'current', 0, replacement);
  assert.equal(replacement.closes, 0);
  assert.equal(cache.tileMemory.size, 2);
}

// Batch overflow preserves stable order for equal timestamps and closes each victim once.
{
  const cache = createCache(2);
  const values = ['current|a', 'other|a', 'other|b', 'current|b', 'other|c']
    .map((key) => [key, { bitmap: bitmap(key), last: 1 }]);
  for (const [key, entry] of values) cache.tileMemory.set(key, entry);
  cache.enforceTileMemory();
  cache.enforceTileMemory();
  assert.deepEqual(keys(cache), ['current|a', 'current|b']);
  assert.deepEqual(values.map(([, entry]) => entry.bitmap.closes), [0, 1, 1, 0, 1]);
}

// Reference policy uses full sorting, independent of the optimized candidate scan.
function referenceEvict(entries, limit, protectedImage) {
  const prefix = protectedImage ? `${protectedImage}|` : '';
  const ordered = [...entries].sort((a, b) => {
    const protectedA = prefix && a[0].startsWith(prefix) ? 1 : 0;
    const protectedB = prefix && b[0].startsWith(prefix) ? 1 : 0;
    return protectedA - protectedB || a[1].last - b[1].last;
  });
  const victims = ordered.slice(0, Math.max(0, entries.size - limit));
  for (const [key] of victims) entries.delete(key);
  return victims;
}

for (const limit of [1400, 2200]) {
  const cache = createCache(limit);
  const reference = new Map();
  const bitmaps = [];
  for (let i = 0; i < limit + 350; i += 1) {
    const image = i % 3 ? 'current' : 'other';
    const value = put(cache, image, i);
    bitmaps.push(value);
    const key = `${image}|0|${i}|0`;
    reference.set(key, { last: cache.tileMemoryClock });
    const victims = referenceEvict(reference, limit, 'current');
    for (const [victim] of victims) assert.equal(cache.tileMemory.has(victim), false);
    if (i % 19 === 0) {
      const hit = [...reference.keys()][Math.floor(reference.size / 2)];
      const [hitImage, level, x, y] = hit.split('|');
      cache.getMemTile({ hiresCacheKey: hitImage }, Number(level), Number(x), Number(y));
      reference.get(hit).last = cache.tileMemoryClock;
    }
    assert.deepEqual(keys(cache), [...reference.keys()]);
    assert.ok(cache.tileMemory.size <= limit);
  }
  assert.equal(bitmaps.filter((value) => value.closes === 1).length, 350);
  assert.ok(bitmaps.every((value) => value.closes <= 1));
}

// A single insertion must examine timestamps in linear work, even after many cache hits.
// This catches a regression to sorting the entire cache for each newly decoded tile.
{
  const cache = createCache(2200);
  let reads = 0;
  for (let i = 0; i < 2201; i += 1) {
    const last = (i * 1297) % 2201;
    cache.tileMemory.set(`current|${i}`, {
      bitmap: bitmap(String(i)),
      get last() { reads += 1; return last; },
    });
  }
  cache.enforceTileMemory();
  assert.equal(cache.tileMemory.has('current|0'), false);
  assert.ok(reads <= 2201 * 3, `single eviction read ${reads} timestamps; expected linear work`);
}

// Report timing without machine-dependent pass/fail thresholds.
const cache = createCache(2200);
for (let i = 0; i < 2200; i += 1) put(cache, 'current', i);
const start = performance.now();
for (let i = 2200; i < 3200; i += 1) put(cache, 'current', i);
console.log(`tile memory checks passed; 1000 single-tile evictions: ${(performance.now() - start).toFixed(2)} ms`);
