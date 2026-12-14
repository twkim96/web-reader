import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';
import { createDiscoveryLoader, getGroupedBookDiscovery, getRelatedDiscoveryBooks, groupDiscoveryBooks, loadBookDiscovery, parseDiscoveryIndex } from '../src/lib/bookDiscovery.ts';
import { recommendDiscoveryBooks, resolveShelfWorks } from '../src/lib/bookRecommendations.ts';
import { parseDiscoveryTagGraph } from '../src/lib/discoveryTagGraph.ts';
import { cacheReadBookMetadata, readCachedReadBookMetadata as readCachedMatches } from '../src/lib/readBookMetadataCache.ts';
import { buildLocalReviewReading, buildPersonalBookReading, getWorkReadingTitles } from '../src/lib/bookDetail.ts';
import { platformWorkKey } from '../src/lib/readBooks.ts';
import { listLocalBookReviews, removeBookReview, saveBookReview } from '../src/lib/localBookReview.ts';
import { fetchCoverSource } from '../src/lib/bookCoverSource.ts';

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/readBookMetadata.ts')
      && ['firebase/firestore', './publicBookMetadata'].includes(specifier)) {
      return {
        url: new URL('./fixtures/readBookMetadataDocuments.cjs', import.meta.url).href,
        format: 'commonjs',
        shortCircuit: true,
      };
    }
    return nextResolve(specifier, context);
  },
});
const { createReadMetadataLoader, loadReadBookMetadata } = await import('../src/lib/readBookMetadata.ts');
const readCachedReadBookMetadata = async (owner, titles) => (
  new Map([...(await readCachedMatches(owner, titles))].map(([title, match]) => [title, match.metadata]))
);
test.after(() => hooks.deregister());

test('overlapping cover proxy readers share one request and cancel independently', async (t) => {
  const cover = 'https://images.example/shared.png';
  const pending = [];
  const fetch = t.mock.method(globalThis, 'fetch', (_url, { signal }) => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    pending.push({ signal, resolve });
  }));
  const response = () => new Response('image', { headers: { 'Content-Type': 'image/png' } });
  const first = new AbortController();
  const one = fetchCoverSource(cover, first.signal);
  const two = fetchCoverSource(cover);
  assert.equal(fetch.mock.callCount(), 1);
  const rejected = assert.rejects(one, { name: 'AbortError' });
  first.abort();
  await rejected;
  assert.equal(pending[0].signal.aborted, false);
  pending[0].resolve(response());
  assert.equal(await (await two).text(), 'image');

  const last = new AbortController();
  const cancelled = assert.rejects(fetchCoverSource(cover, last.signal), { name: 'AbortError' });
  last.abort();
  await cancelled;
  assert.equal(pending[1].signal.aborted, true);
  const retry = fetchCoverSource(cover);
  assert.equal(fetch.mock.callCount(), 3);
  pending[2].resolve(response());
  assert.equal(await (await retry).text(), 'image');
});

const index = {
  schemaVersion: 1,
  generation: 'test-index',
  genres: ['판타지'],
  tags: ['마법', '모험'],
  books: [['stable-title-key', '마법의 책', 'https://images.example/cover', [['series', 'https://books.example/1']], 0, [1, 0], 9490, 12345]],
};

test('discovery decodes saved work IDs, filters and sort fields from the public asset', () => {
  assert.deepEqual(parseDiscoveryIndex(index), [{
    id: 'stable-title-key',
    title: '마법의 책',
    coverUrl: 'https://images.example/cover',
    platforms: [{ id: 'series', label: '네이버 시리즈', url: 'https://books.example/1' }],
    genre: '판타지', tags: ['모험', '마법'], popularity: 9490, sourceCount: 12345,
  }]);
  const [, ...rest] = index.books[0];
  assert.throws(() => parseDiscoveryIndex({ ...index, books: [...index.books, ['stable-title-key', ...rest]] }), /Invalid discovery index/);
  assert.throws(() => parseDiscoveryIndex({ ...index, tags: ['마법'] }), /Invalid discovery index/);
  assert.throws(() => parseDiscoveryIndex({ ...index, schemaVersion: 2 }), /Invalid discovery index/);
  assert.throws(() => parseDiscoveryIndex({ ...index, books: [['key', 'book', null, [['series', 'http://example.com']], null, [], null, null]] }), /Invalid discovery index/);
});

test('a discovery asset is lazy, shared across callers, and retryable after a bad response', async () => {
  const retries = [];
  const load = createDiscoveryLoader(async (retry) => {
    retries.push(retry);
    return retry ? index : { unexpected: 'response' };
  });
  assert.deepEqual(retries, []);
  const first = load();
  assert.equal(load(), first);
  await assert.rejects(first, /Invalid discovery index/);
  const recovered = await load();
  assert.equal(recovered[0].id, 'stable-title-key');
  assert.equal(await load(), recovered);
  assert.deepEqual(retries, [false, true]);
});

test('the protected preview can load its same-origin discovery catalog after sign-in', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, '/catalog/discovery.v1.json');
    return options.credentials === 'same-origin'
      ? Response.json(index)
      : new Response('Vercel Authentication', { status: 401 });
  });
  assert.equal((await loadBookDiscovery())[0].id, 'stable-title-key');
});

test('discovery joins transitive catalog aliases and retains distinct links on the same platform', () => {
  const [root, alias, bridge, independent] = parseDiscoveryIndex({
    ...index,
    books: [
      ['a', 'Canonical title', null, [['series', 'https://books.example/1']], null, [], null, null],
      ['c', 'Other edition', null, [['kakao', 'https://books.example/2'], ['series', 'https://books.example/3']], null, [], null, null],
      ['b', 'Bridge', null, [['series', 'https://books.example/1'], ['kakao', 'https://books.example/2']], null, [], null, null],
      ['z', 'Canonical title', null, [['series', 'https://books.example/4']], null, [], null, null],
    ],
  });
  const grouped = groupDiscoveryBooks([alias, root, bridge, independent]);
  assert.deepEqual(grouped.books.map(({ id }) => id), ['a', 'z']);
  const book = grouped.books[0];
  assert.equal(book.title, 'Canonical title');
  assert.equal(grouped.byId.get('b'), book);
  assert.equal(grouped.byId.get('c'), book);
  assert.deepEqual(grouped.equivalents.get('a'), ['a', 'b', 'c']);
  assert.deepEqual(book.platforms.map(({ url }) => url).sort(), [
    'https://books.example/1', 'https://books.example/2', 'https://books.example/3',
  ]);
  assert.equal(root.platforms.length, 1);
});

test('reentering discovery with the same loaded catalog reuses its canonical index', async () => {
  const load = createDiscoveryLoader(async () => index);
  const first = getGroupedBookDiscovery(await load());
  assert.equal(getGroupedBookDiscovery(await load()), first);
  assert.equal(first.byId.get('stable-title-key').title, '마법의 책');
  const next = getGroupedBookDiscovery(parseDiscoveryIndex({
    ...index, books: [[index.books[0][0], '새 제목', ...index.books[0].slice(2)]],
  }));
  assert.notEqual(next, first);
  assert.equal(next.byId.get('stable-title-key').title, '새 제목');
});

test('related books rank distinctive shared tags and skip the current work and its alternate editions', () => {
  const catalogRow = (id, tags, popularity, link = id) => [
    id, id, null, [['series', `https://books.example/${link}`]], 0, tags, popularity, null,
  ];
  const { books, byId } = groupDiscoveryBooks(parseDiscoveryIndex({ ...index, books: [
    catalogRow('a-current', [0, 1], 0),
    catalogRow('z-alias', [0, 1], 100, 'a-current'),
    catalogRow('both', [0, 1], 0),
    catalogRow('rare', [1], 0),
    catalogRow('untagged', [], 100),
    ...Array.from({ length: 12 }, (_, i) => catalogRow(`common-${i}`, [0], 100 - i)),
  ] }));
  assert.deepEqual(getRelatedDiscoveryBooks(books, byId.get('z-alias')).map(({ id }) => id), [
    'both', 'rare', ...Array.from({ length: 10 }, (_, i) => `common-${i}`),
  ]);
  assert.deepEqual(getRelatedDiscoveryBooks(books, byId.get('untagged')), []);
  // The tag index is cached per dictionary: the same rows read with another one merge tags.
  assert.ok(!getRelatedDiscoveryBooks(books, byId.get('rare')).some(({ id }) => id.startsWith('common-')));
  const merged = parseDiscoveryTagGraph(aliasGraph([['마법', '모험']]));
  assert.ok(getRelatedDiscoveryBooks(books, byId.get('rare'), 0, merged).some(({ id }) => id.startsWith('common-')));
});

const aliasGraph = (groups) => ({
  version: 'test', synonymWeight: 0.95, concepts: groups.map(([label, ...aliases]) => [label, aliases, []]),
});

test('general books participate in discovery and recommendations without fabricated metrics', () => {
  const url = 'https://www.aladin.co.kr/shop/wproduct.aspx?ItemId=12';
  const books = parseDiscoveryIndex({ ...index, books: [
    ...index.books,
    ['방주', '방주', null, [['general', url]], null, [0], null, null],
  ] });
  assert.deepEqual(books[1].platforms, [{ id: 'general', label: '일반도서', url }]);
  assert.deepEqual(recommendDiscoveryBooks(books, [books[0]], []), []);
});

test('home recommendations combine both lists across tag spellings and apply the popularity cutoff', () => {
  const row = (id, tags, popularity, link = id) => [
    id, id, null, [['series', `https://books.example/${link}`]], 0, tags, popularity, null,
  ];
  // Spelling variants are merged by the published tag dictionary, not by hardcoded aliases.
  const catalog = parseDiscoveryIndex({ ...index, tagGraph: aliasGraph([['회귀', '회귀물'], ['빙의', '빙의물']]), tags: ['회귀', '회귀물', '빙의물', '빙의', '환생', '전략적 성장', '전략적성장'], books: [
    row('a-saved', [0, 1, 5], 8_000), row('z-saved-edition', [1], 8_000, 'a-saved'),
    row('read', [2], 8_000), row('both', [1, 3], 4_300), row('read-like', [3], 6_000),
    row('space-variant', [6], 6_000), row('low-popularity', [0, 3, 6], 4_299),
    row('other-theme', [4], 9_000), row('unknown-popularity', [1, 3], null),
  ] });
  const wishlist = [catalog[1]];
  const readBooks = [{ id: 'local-title', platformWorkKeys: [platformWorkKey('series', 'https://books.example/read')] }];
  const recommended = recommendDiscoveryBooks(catalog, wishlist, readBooks).map(({ id }) => id);
  assert.deepEqual(recommended, ['both', 'read-like', 'space-variant']);
  assert.deepEqual(recommendDiscoveryBooks(catalog, [], []), []);
});

test('home recommendations prefer fewer extra tags for equal matches and keep a stronger match with many tags', () => {
  const row = (id, tags, popularity) => [id, id, null, [['series', `https://books.example/${id}`]], 0, tags, popularity, null];
  const extraTags = Array.from({ length: 60 }, (_, i) => i + 2);
  const catalog = parseDiscoveryIndex({ ...index, tags: ['모험', '마법', ...extraTags.map((i) => `소재 ${i}`)], books: [
    row('saved', [0, 1], 8_000),
    row('equal-sparse', [0], 5_000),
    row('equal-many', [0, ...extraTags], 9_000),
    row('strong-many', [0, 1, ...extraTags], 5_000),
    row('unrelated', extraTags, 9_000),
  ] });
  assert.deepEqual(recommendDiscoveryBooks(catalog, [catalog[0]], []).map(({ id }) => id), [
    'strong-many', 'equal-sparse', 'equal-many',
  ]);
});

test('home recommendations prefer two supported tags over an isolated rare match', () => {
  const row = (id, tags, popularity) => [id, id, null, [['series', `https://books.example/${id}`]], 0, tags, popularity, null];
  const catalog = parseDiscoveryIndex({ ...index, tagGraph: aliasGraph([['탑등반', '탑등반물']]), tags: ['탑등반', '생존', '설원 전투', '탑등반물'], books: [
    row('saved', [0, 1, 2], 8_000),
    row('two-matches', [3, 1], 7_000),
    row('only-rare', [2], 8_000),
    ...Array.from({ length: 25 }, (_, i) => row(`tower-${i}`, [0], 4_000)),
    ...Array.from({ length: 140 }, (_, i) => row(`survival-${i}`, [1], 4_000)),
  ] });
  assert.deepEqual(recommendDiscoveryBooks(catalog, [catalog[0]], []).map(({ id }) => id), [
    'two-matches', 'only-rare',
  ]);
});

test('home recommendations keep a sparsely tagged reading interest visible beside a densely tagged wishlist', () => {
  const row = (id, tags, popularity) => [id, id, null, [['series', `https://books.example/${id}`]], 0, tags, popularity, null];
  const extraTags = Array.from({ length: 12 }, (_, i) => `무협 소재 ${i}`);
  const catalog = parseDiscoveryIndex({ ...index, tags: ['무협', '야구', ...extraTags], books: [
    row('wishlist-seed', [0, ...extraTags.map((_, i) => i + 2)], 9_000),
    row('read-seed', [1], 9_000),
    row('martial-arts', [0], 8_000),
    row('baseball', [1], 5_000),
  ] });
  const recommendations = recommendDiscoveryBooks(catalog, [catalog[0]], [{ id: 'read-seed' }]);
  assert.deepEqual(recommendations.map(({ id }) => id), ['baseball', 'martial-arts']);
});

test('recommendations sample every slot by score and exclude distant or already saved works', () => {
  const row = (id, tags, popularity) => [id, id, null, [['series', `https://books.example/${id}`]], 0, tags, popularity, null];
  const catalog = parseDiscoveryIndex({ ...index, tags: ['모험', '마법', '빙의'], books: [
    row('saved', [0, 1, 2], 8_000),
    ...Array.from({ length: 8 }, (_, i) => row(`strong-${i}`, [0, 1, 2], 8_000 - i)),
    ...Array.from({ length: 16 }, (_, i) => row(`similar-${i}`, [0, 1], 7_000 - i)),
    row('too-distant', [0], 10_000), row('below-cutoff', [0, 1, 2], 4_299),
  ] });
  const recommend = (seed, saved = [catalog[0]]) => recommendDiscoveryBooks(catalog, saved, [], seed).map(({ id }) => id);
  const results = Array.from({ length: 256 }, (_, seed) => recommend(seed));
  assert.deepEqual(recommend(11), results[11]);
  assert.ok(results.every((books) => books.length === 24 && new Set(books).size === 24));
  assert.ok(results.every((books) => books.every((id) => /^(strong|similar)-/.test(id))));
  const firstPicks = results.map(([first]) => first);
  assert.ok(firstPicks.some((id) => id.startsWith('similar-')));
  assert.ok(results.some((books) => !books.slice(0, 12).includes('strong-0')));
  assert.ok(firstPicks.filter((id) => id.startsWith('strong-')).length > firstPicks.filter((id) => id.startsWith('similar-')).length / 2);
  assert.ok(!recommend(11, [catalog[0], catalog[1]]).includes('strong-0'));
});

test('the recommendation limit does not preselect minority platforms or exclude equally relevant works', () => {
  const row = (id, platform, tags, popularity) => [
    id, id, null, [[platform, `https://books.example/${id}`]], 0, tags, popularity, null,
  ];
  const catalog = parseDiscoveryIndex({ ...index, tags: ['모험', '마법', '야구'], books: [
    row('saved', 'novelpia', [0, 1], 8_000),
    ...Array.from({ length: 70 }, (_, i) => row(`novelpia-${i}`, 'novelpia', [0, 1], 8_000 - i)),
    ...Array.from({ length: 20 }, (_, i) => row(`series-${i}`, 'series', [0, 1], 5_000)),
    ...Array.from({ length: 10 }, (_, i) => row(`kakao-${i}`, 'kakao', [0, 1], 5_000)),
    row('unrelated-series', 'series', [2], 9_000),
    row('unpopular-kakao', 'kakao', [0, 1], 4_000),
  ] });
  const results = Array.from({ length: 128 }, (_, seed) => recommendDiscoveryBooks(catalog, [catalog[0]], [], seed)
    .map(({ id }) => id));
  const firstDraws = results.flatMap((books) => books.slice(0, 12));
  const singlePlatform = catalog.map((book) => ({
    ...book, platforms: book.platforms.map((platform) => ({ ...platform, id: 'novelpia' })),
  }));
  const unweighted = results.flatMap((_, seed) => recommendDiscoveryBooks(singlePlatform, [singlePlatform[0]], [], seed)
    .slice(0, 12).map(({ id }) => id));
  for (const idPrefix of ['series-', 'kakao-']) {
    assert.ok(firstDraws.filter((id) => id.startsWith(idPrefix)).length
      > unweighted.filter((id) => id.startsWith(idPrefix)).length);
  }
  assert.ok(firstDraws.filter((id) => id.startsWith('novelpia-')).length > firstDraws.length / 2);
  assert.ok(results.some((books) => books.includes('novelpia-69') && !books.includes('series-0')));
  assert.ok(results.every((books) => books.length === 50 && new Set(books).size === 50
    && books.every((id) => /^(novelpia|series|kakao)-\d+$/.test(id))));
});

test('related books penalize missing covers but a stronger match can still lead', () => {
  const row = (id, tags, cover = null) => [id, id, cover, [['series', 'https://books.example/' + id]], 0, tags, 5000, null];
  const books = parseDiscoveryIndex({ ...index, tags: ['모험', '마법'], books: [
    row('seed', [0, 1]), row('strong', [0, 1]), row('absent', [0]),
    row('broken', [0], 'https://dn-img-page.kakao.com/download/resource?kid=abc%26filename%3Djpg&filename=o1'),
    row('visible', [0], 'https://books.example/cover.jpg'),
  ] });
  assert.deepEqual(getRelatedDiscoveryBooks(books, books[0]).map(b => b.id), ['strong', 'visible', 'absent', 'broken']);
});

test('related books favor the strongest tag match while rotating other eligible works', () => {
  const row = (id, platforms, tags, popularity) => [
    id, id, null, platforms.map((platform) => [platform, `https://books.example/${platform}/${id}`]), 0, tags, popularity, null,
  ];
  const { books, byId } = groupDiscoveryBooks(parseDiscoveryIndex({ ...index, tags: ['모험', '마법', '야구'], books: [
    row('current', ['novelpia'], [0, 1], 8_000),
    row('closer', ['novelpia'], [0, 1], 8_000),
    ...Array.from({ length: 60 }, (_, i) => row(`novelpia-${i}`, ['novelpia'], [0], 8_000 - i)),
    row('series-match', ['series'], [0], 5_000),
    row('kakao-match', ['kakao'], [0], 5_000),
    row('multi-platform', ['novelpia', 'series'], [0], 5_000),
    row('unrelated', ['series', 'kakao'], [2], 9_000),
  ] }));
  const related = (seed) => getRelatedDiscoveryBooks(books, byId.get('current'), seed).map(({ id }) => id);
  const results = Array.from({ length: 64 }, (_, seed) => related(seed));
  assert.deepEqual(related(3), results[3]);
  assert.ok(results.filter((ids) => ids[0] === 'closer').length > results.length / 2);
  assert.ok(results.every((ids) => !ids.includes('unrelated')
    && !ids.includes('current') && ids.length === 12 && new Set(ids).size === 12));
  assert.ok(results.some((ids) => ids.slice(0, 5).includes('series-match')));
  assert.ok(results.some((ids) => ids.slice(0, 5).includes('kakao-match')));
  assert.ok(results.some((ids) => !ids.includes('series-match') && !ids.includes('kakao-match')));
});

test('legacy review export retains recorded platform keys, title-only reviews and local originals', async () => {
  const owner = 'firebase:review-export|library:local';
  const prefix = `reader_book_review_v1:${encodeURIComponent(owner)}:`;
  const original = { rating: 2, comment: 'title-only', totalMs: 100, progressPercent: 5 };
  const initial = JSON.stringify(original);
  const entries = new Map([[prefix + 'old-title', initial], [prefix + 'deleted-title', initial]]);
  const storage = { length: entries.size, key: (index) => [...entries.keys()][index], getItem: (key) => entries.get(key) ?? null };
  const platformWorkKeys = [platformWorkKey('series', 'https://books.example/1'), platformWorkKey('kakao', 'https://books.example/2')];
  const review = await saveBookReview(owner, {
    id: 'maybe-colliding-title', equivalentTitleKeys: ['an-alias'], platformWorkKeys, totalMs: 100, progressPercent: 5,
  }, 4, 'identified', storage);
  await removeBookReview(owner, { id: 'deleted-title' }, storage);
  const expected = [
    { workIds: ['an-alias', 'maybe-colliding-title'], platformWorkKeys: [...platformWorkKeys].sort(), review },
    { workIds: ['old-title'], platformWorkKeys: [], review: original },
  ];
  assert.deepEqual(await listLocalBookReviews(owner, storage), expected);
  assert.deepEqual(await listLocalBookReviews(owner, storage), expected);
  assert.deepEqual([...entries.values()], [initial, initial]);
});

test('metadata publishes successful titles despite failures and retries only failed titles', async () => {
  const calls = [];
  const load = createReadMetadataLoader(async (title) => {
    calls.push(title);
    if (title === 'bad' && calls.filter((name) => name === title).length === 1) throw Error('offline');
    return { titleKey: title };
  });
  const updates = [];
  const result = await load(['good', 'bad', 'other'], { onProgress: ({ metadata, failed }) => updates.push([metadata.size, failed.size]) });
  assert.deepEqual([...result.metadata.keys()].sort(), ['good', 'other']);
  assert.deepEqual([...result.failed], ['bad']);
  assert.ok(updates.some(([count]) => count > 0));
  const retry = await load([...result.failed]);
  assert.equal(retry.metadata.get('bad').titleKey, 'bad');
  assert.deepEqual(calls.sort(), ['bad', 'bad', 'good', 'other']);
});

test('persisted metadata isolates accounts, expires misses, and keeps a newer match over a late lookup', async (t) => {
  const start = Date.UTC(2026, 10, 21, 1);
  t.mock.timers.enable({ apis: ['Date'], now: start });
  const owner = 'firebase:metadata-cache|library:local';
  const other = 'firebase:metadata-other|library:local';
  const title = '로컬 파일 이름.txt';
  const miss = '미게시 도서';
  const metadata = {
    schemaVersion: 1, titleKey: 'published-book', displayTitle: '게시된 도서',
    normalizerVersion: '1.3.3', publishedAt: new Date(start).toISOString(), platforms: [],
  };
  const lookups = [title, miss, '조회 실패'];
  const read = () => readCachedReadBookMetadata(owner, lookups);
  const roundTrip = new Map([[title, { metadata, observedAt: start }], [miss, { metadata: null, observedAt: start }]]);
  await cacheReadBookMetadata(owner, roundTrip);
  const earlier = { ...metadata, titleKey: 'old-book' };
  await cacheReadBookMetadata(owner, new Map([[title, { metadata: earlier, observedAt: start - 1 }]]));
  assert.deepEqual(await read(), new Map([[title, metadata], [miss, null]]));
  assert.deepEqual(await readCachedReadBookMetadata(other, lookups), new Map());
  await cacheReadBookMetadata(other, new Map([[title, { metadata: earlier, observedAt: start }]]));
  assert.deepEqual(await readCachedReadBookMetadata(other, lookups), new Map([[title, earlier]]));

  t.mock.timers.tick(5 * 60 * 1000);
  assert.deepEqual(await read(), new Map([[title, metadata]]));
  t.mock.timers.tick(55 * 60 * 1000);
  assert.deepEqual(await read(), new Map());
});

test('a large read history only fetches cache records with matching unexpired keys', async (t) => {
  const now = Date.UTC(2026, 10, 21, 1);
  t.mock.timers.enable({ apis: ['Date'], now });
  const owner = 'firebase:large-reads-cache|library:local';
  const other = 'firebase:other-large-reads-cache|library:local';
  const metadata = {
    schemaVersion: 1, titleKey: 'large-history-hit', displayTitle: '캐시된 도서',
    normalizerVersion: '1.3.3', publishedAt: new Date(now).toISOString(), platforms: [],
  };
  await cacheReadBookMetadata(owner, new Map([
    ['found', { metadata, observedAt: now }],
    ['miss', { metadata: null, observedAt: now }],
    ['expired', { metadata: null, observedAt: now - 4 * 60 * 1000 }],
  ]));
  await cacheReadBookMetadata(other, new Map([['elsewhere', { metadata, observedAt: now }]]));
  t.mock.timers.tick(60 * 1000);

  const get = t.mock.method(IDBObjectStore.prototype, 'get');
  const scan = t.mock.method(IDBIndex.prototype, 'getAllKeys');
  const titles = ['found', 'miss', 'expired', 'elsewhere', ...Array.from({ length: 600 }, (_, i) => `never-cached-${i}`)];
  assert.deepEqual(await readCachedReadBookMetadata(owner, titles), new Map([['found', metadata], ['miss', null]]));
  assert.equal(scan.mock.callCount(), 1);
  assert.equal(get.mock.callCount(), 2);
});

test('an older bucket reused after a title waits in the queue cannot overwrite a newer saved match', async (t) => {
  const started = Date.UTC(2026, 10, 21, 1);
  t.mock.timers.enable({ apis: ['Date'], now: started });
  const owner = 'firebase:bucket-cache-race|library:local';
  const record = (titleKey) => ({
    schemaVersion: 1, titleKey, displayTitle: titleKey, normalizerVersion: '1.3.3',
    publishedAt: new Date(started).toISOString(), platforms: [],
  });
  const older = record('old-work');
  const current = record('new-work');
  const snapshot = (metadata, fromCache = false) => ({
    exists: () => true, metadata: { fromCache }, data: () => metadata,
  });
  let bucketReads = 0;
  let waiting = 0;
  let resume;
  const gate = new Promise((resolve) => { resume = resolve; });
  globalThis.readBookTestDocument = async ({ path }) => {
    if (path === 'shared-bucket') {
      bucketReads++;
      return snapshot(older);
    }
    if (path === 'offline') return snapshot(record('offline-work'), true);
    if (path === 'error') throw new Error('offline with no snapshot');
    waiting++;
    await gate;
    return snapshot(record(path));
  };
  globalThis.readBookTestTitle = async (title, read) => {
    const path = ['warm-bucket', 'queued-title'].includes(title) ? 'shared-bucket' : title;
    return (await read({ path })).data();
  };
  try {
    await loadReadBookMetadata(['warm-bucket']);
    t.mock.timers.tick(1000);
    const titles = ['first', 'second', 'third', 'fourth', 'queued-title', 'offline', 'error'];
    const pending = loadReadBookMetadata(titles, { cacheOwnerKey: owner });
    for (let attempt = 0; attempt < 30 && waiting < 4; attempt++) await delay(2);
    assert.equal(waiting, 4, 'the target title is queued behind four active reads');
    await cacheReadBookMetadata(owner, new Map([['queued-title', { metadata: current, observedAt: Date.now() }]]));
    t.mock.timers.tick(1000);
    resume();
    const result = await pending;
    assert.deepEqual(result.metadata.get('queued-title'), older);
    assert.equal(bucketReads, 1);
    assert.ok(result.failed.has('error'));

    let persisted;
    for (let attempt = 0; attempt < 30; attempt++) {
      persisted = await readCachedReadBookMetadata(owner, titles);
      if (persisted.has('fourth')) break;
      await delay(2);
    }
    assert.ok(persisted.has('fourth'), 'the delayed batch committed to the device cache');
    assert.deepEqual(persisted.get('queued-title'), current);
    assert.equal(persisted.has('offline'), false);
    assert.equal(persisted.has('error'), false);
  } finally {
    resume();
    delete globalThis.readBookTestTitle;
    delete globalThis.readBookTestDocument;
  }
});

test('cleanup cancels unstarted titles and suppresses late updates', async () => {
  const started = [];
  const releases = [];
  const load = createReadMetadataLoader((title) => new Promise((resolve) => { started.push(title); releases.push(resolve); }));
  const controller = new AbortController();
  let updates = 0;
  const pending = load(Array.from({ length: 20 }, (_, i) => String(i)), { signal: controller.signal, onProgress: () => updates++ });
  assert.equal(started.length, 4);
  controller.abort();
  releases.forEach((resolve) => resolve(null));
  await pending;
  assert.equal(started.length, 4);
  assert.equal(updates, 0);
});

test('a direct detail lookup resolves transitive published aliases and keeps local bookmarks with a newer position', async () => {
  const ownerKey = 'firebase:detail-alias|library:local';
  const start = Date.UTC(2026, 10, 20, 5);
  const series = { platform: 'series', url: 'https://books.example/book' };
  const kakao = { platform: 'kakao', url: 'https://example.net/book' };
  const bookTitle = '완전히 다른 이름.epub';
  const bridgeName = '다른 판본.txt';
  const bookmark = { id: 'saved-bookmark', name: '보존할 책갈피', type: 'manual', createdAt: start };
  const lookup = createReadMetadataLoader(async (title) => ({
    [bookTitle]: { titleKey: 'other-key', platforms: [kakao] },
    [bridgeName]: { titleKey: 'bridge-key', platforms: [series, kakao] },
  }[title] ?? null));
  const makeSession = (bookId, title, first) => ({
    schemaVersion: 1, ownerKey, sessionId: bookId, bookId, bookTitle: title, deviceId: 'device',
    startedAtClient: first, endedAtClient: first + 60_000, durationMs: 60_000, localDate: '2026-11-20',
    timezoneOffsetMinutes: 0, mode: 'screen', completed: false, startProgressPercent: 4, endProgressPercent: 9,
  });
  const reading = {
    ownerKey, books: [],
    sessions: [makeSession('private-id', bookTitle, start), makeSession('bridge-id', bridgeName, start + 120_000)],
    progress: { 'private-id': { syncRevision: 2, progressPercent: 50 } },
    bookmarkProgress: { 'private-id': { syncRevision: 1, progressPercent: 9, bookmarks: [bookmark] } },
    titleKeys: ['published-title'], platformWorkKeys: [platformWorkKey(series.platform, series.url)],
  };
  const { metadata } = await lookup(getWorkReadingTitles(reading));
  const direct = buildPersonalBookReading({ ...reading, metadataByTitle: metadata, knownFileIds: [] });
  assert.deepEqual(direct, {
    totalMs: 120_000, progressPercent: 9, fileIds: ['private-id', 'bridge-id'],
    reviewFileIds: ['private-id', 'bridge-id'], reviewHistoryPartial: false, bookmarks: [bookmark], hasRead: true,
  });
  assert.deepEqual(direct, buildPersonalBookReading({ ...reading, metadataByTitle: metadata, knownFileIds: ['private-id', 'bridge-id'] }));
});

test('a file that loses its metadata cannot give list and direct detail different review evidence', async () => {
  const ownerKey = 'firebase:missing-metadata|library:local';
  const start = Date.UTC(2026, 10, 20, 5);
  const platform = { platform: 'series', url: 'https://books.example/book' };
  const metadata = { titleKey: 'published', platforms: [platform] };
  const makeSession = (bookId, bookTitle, offset, durationMs, endProgressPercent) => ({
    schemaVersion: 1, ownerKey, sessionId: bookId, bookId, bookTitle, deviceId: 'device',
    startedAtClient: start + offset, endedAtClient: start + offset + durationMs, durationMs,
    localDate: '2026-11-20', timezoneOffsetMinutes: 0, mode: 'screen', completed: false,
    startProgressPercent: 0, endProgressPercent, syncState: 'synced',
  });
  const primary = makeSession('primary', '첫 번째 파일.epub', 0, 60_000, 20);
  const edition = makeSession('edition', '다른 판본.txt', 120_000, 120_000, 80);
  const sessions = [primary, edition];
  const input = {
    ownerKey, sessions, books: [], progress: {}, titleKeys: ['published'],
    platformWorkKeys: [platformWorkKey(platform.platform, platform.url)],
  };
  const load = createReadMetadataLoader(async (title) => title === primary.bookTitle ? metadata : null);
  const missing = await load(sessions.map(({ bookTitle }) => bookTitle));
  assert.equal(missing.failed.size, 0);
  const fromList = buildPersonalBookReading({ ...input, metadataByTitle: missing.metadata, knownFileIds: ['primary', 'edition'] });
  const direct = buildPersonalBookReading({ ...input, metadataByTitle: missing.metadata, knownFileIds: [] });
  assert.equal(fromList.totalMs, 180_000);
  assert.equal(direct.totalMs, 60_000);
  assert.deepEqual(fromList.reviewFileIds, ['primary']);
  assert.deepEqual(direct.reviewFileIds, ['primary']);
  assert.equal(fromList.reviewHistoryPartial, true);
  assert.equal(direct.reviewHistoryPartial, true);
  assert.deepEqual(buildLocalReviewReading(sessions, ownerKey, direct.reviewFileIds), {
    totalMs: 60_000, progressPercent: 20,
  });

  const resolved = new Map(missing.metadata).set(edition.bookTitle, metadata);
  const recovered = buildPersonalBookReading({ ...input, metadataByTitle: resolved, knownFileIds: [] });
  assert.deepEqual(buildLocalReviewReading(sessions, ownerKey, recovered.reviewFileIds), {
    totalMs: 180_000, progressPercent: 80,
  });

  // A missing old name poses no problem when both records are for the
  // same file and its other name still identifies the work.
  const otherName = makeSession(edition.bookId, '다른 작품으로 연결된 이름.txt', 300_000, 60_000, 10);
  const conflict = new Map(resolved).set(otherName.bookTitle, {
    titleKey: 'another-work', platforms: [{ ...platform, url: 'https://books.example/other' }],
  });
  const ambiguous = buildPersonalBookReading({
    ...input, sessions: [...sessions, otherName], metadataByTitle: conflict, knownFileIds: ['primary', 'edition'],
  });
  assert.deepEqual(ambiguous.fileIds, ['primary']);
  assert.equal(ambiguous.reviewFileIds, null);
  const platformlessConflict = buildPersonalBookReading({
    ...input, sessions: [...sessions, otherName],
    metadataByTitle: new Map(conflict).set(otherName.bookTitle, { titleKey: 'another-work', platforms: [] }),
    knownFileIds: [],
  });
  assert.equal(platformlessConflict.reviewFileIds, null);

  const sameFile = [primary, { ...edition, bookId: primary.bookId }];
  const renamed = buildPersonalBookReading({ ...input, sessions: sameFile, metadataByTitle: missing.metadata, knownFileIds: [] });
  assert.deepEqual(buildLocalReviewReading(sameFile, ownerKey, renamed.reviewFileIds), {
    totalMs: 180_000, progressPercent: 80,
  });
  const uncertain = buildPersonalBookReading({
    ...input, sessions: sameFile, metadataByTitle: missing.metadata, knownFileIds: [],
    uncertainTitles: new Set([edition.bookTitle]),
  });
  assert.equal(uncertain.reviewFileIds, null);
});

test('review evidence uses the highest synced progress even below the detail display threshold', () => {
  const ownerKey = 'firebase:review-progress|library:local';
  const start = Date.UTC(2026, 10, 20, 5);
  const session = {
    schemaVersion: 1, ownerKey, sessionId: '1', bookId: 'edition', bookTitle: 'title', deviceId: 'device',
    startedAtClient: start, endedAtClient: start + 60_000, durationMs: 60_000, localDate: '2026-11-20',
    timezoneOffsetMinutes: 0, mode: 'screen', completed: false, startProgressPercent: 79, endProgressPercent: 80,
    syncState: 'synced',
  };
  const sessions = [session, { ...session, sessionId: '2', syncState: 'pending', endProgressPercent: 99 }];
  const direct = buildPersonalBookReading({
    ownerKey, books: [], sessions: [session], progress: {}, knownFileIds: [], titleKeys: ['title'],
  });
  assert.equal(direct.progressPercent, 0);
  assert.deepEqual(buildLocalReviewReading(sessions, ownerKey, direct.reviewFileIds), { totalMs: 60_000, progressPercent: 80 });
});

test('general covers follow public work IDs and yield to a serialized platform', async () => {
  const { getPublicBookCoverCandidates } = await import('../src/lib/publicBookMetadataSchema.ts');
  const { isGeneralBookCover } = await import('../src/lib/generalBookCover.ts');
  const original = 'https://image.aladin.co.kr/a.jpg';
  const row = platform => ['방주', '방주', original, [[platform, 'https://example.org/book']], null, [], null, null];
  const [book] = parseDiscoveryIndex({ ...index, books: [row('general')] });
  assert.ok(isGeneralBookCover(book.coverUrl));
  assert.equal(isGeneralBookCover(book.coverUrl + '?tr=w-300'), false);
  const metadata = {titleKey: book.id, platforms: [{platform: 'general', coverUrl: original}]};
  assert.deepEqual(getPublicBookCoverCandidates(metadata).map(c => c.coverUrl), [book.coverUrl, original]);
  assert.equal(getPublicBookCoverCandidates({...metadata, platforms: []})[0].coverUrl, book.coverUrl);
  assert.equal(parseDiscoveryIndex({...index, books: [row('series')]})[0].coverUrl, original);
  metadata.platforms[0].platform = 'series';
  assert.deepEqual(getPublicBookCoverCandidates(metadata), metadata.platforms);
});

test('home ranks kinds independently and mixes by distinct owned works across the preview and full list', () => {
  const row = (id, general, tag) => [id, id, null, [[general ? 'general' : 'series', 'https://example.org/' + id]], null, [tag], general ? null : 5000, null];
  const catalog = parseDiscoveryIndex({ ...index, books: [
    ...Array.from({ length: 60 }, (_, i) => row('일반'+i, true, 0)),
    ...Array.from({ length: 60 }, (_, i) => row('연재'+i, false, 1)),
    row('다른일반', true, 1), row('다른연재', false, 0),
  ] });
  const shelf = resolveShelfWorks(catalog, ['일반0.txt', '일반0.epub', '연재0', '연재1', '연재2', '미등록'].map(name => ({ name })));
  assert.equal(shelf.length, 4);
  const draw = owned => recommendDiscoveryBooks(catalog, [], [], 123, owned);
  const hidden = new Set([shelf[0].id, '연재3']);
  const visible = recommendDiscoveryBooks(catalog, [shelf[0]], [], 123, shelf, hidden);
  assert.equal(visible.length, 50);
  assert.ok(visible.every(book => book.id.startsWith('연재') && !hidden.has(book.id)));
  const mixed = draw(shelf);
  assert.equal(new Set(mixed).size, 50);
  assert.ok(mixed.every(book => !shelf.includes(book) && !book.id.startsWith('다른')));
  assert.equal(mixed.slice(0, 12).filter(book => book.id.startsWith('일반')).length, 3);
  assert.equal(mixed.filter(book => book.id.startsWith('일반')).length, 13);
  assert.ok(draw(shelf.slice(1)).every(book => book.id.startsWith('연재')));
  assert.ok(draw(shelf.slice(0, 1)).every(book => book.id.startsWith('일반')));
});

test('author-prefixed unlinked duplicates resolve to one platform work unless ambiguous', () => {
  const linked = { id: '작품제목', title: '작품 제목', author: '글쓴이', platforms: [{ id: 'series', url: 'https://example.org/1' }], coverUrl: 'https://example.org/cover' };
  const old = { id: '글쓴이작품제목', title: '글쓴이 -작품-제목', aiOnly: true, platforms: [] };
  const grouped = groupDiscoveryBooks([old, linked]);
  assert.equal(grouped.books.length, 1);
  assert.equal(grouped.byId.get(old.id).coverUrl, linked.coverUrl);
  assert.equal(groupDiscoveryBooks([old, linked, { ...linked, id: 'second', platforms: [{id: 'kakao', url: 'https://example.org/2'}] }]).books.length, 3);
});

test('a verified platform cover is fetched directly and a replaced source does not use its stale mirror', async t => {
  const { serialBookCover } = await import('../src/lib/serialBookCover.ts');
  const source = 'https://comicthumb-phinf.pstatic.net/20260701_279/pocket_1782895175449HIU2p_JPEG/481016_1.jpg?type=m600x314';
  const mirror = serialBookCover(source);
  assert.match(mirror, /^https:\/\/ik\.imagekit\.io\/[^/]+\/web-reader-serial\/[a-f0-9]{64}\.webp$/);
  assert.equal(serialBookCover(source + '&new=1'), null);
  const request = t.mock.method(globalThis, 'fetch', async () => new Response('image', { headers: { 'Content-Type': 'image/webp' } }));
  await fetchCoverSource(mirror);
  assert.equal(request.mock.calls[0].arguments[0], mirror);
  assert.equal(request.mock.calls[0].arguments[1].credentials, 'omit');
});
