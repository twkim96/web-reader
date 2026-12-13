import test from 'node:test';
import assert from 'node:assert/strict';
import { getBookDisplayTitle } from '../src/lib/bookDisplayTitle.ts';

import {
  applyShelfCatalog,
  applyShelfProgress,
  EMPTY_SHELF_FILTERS,
  filterAndSortPreparedBooks,
  getActiveShelfFilterCount,
  getShelfFilterKey,
  prepareShelfBooks,
} from '../src/components/shelf/bookUtils.ts';
import {
  getNextShelfVisibleCount,
  SHELF_PAGE_SIZE,
} from '../src/components/shelf/progressiveBooks.ts';
import { getNextShelfTagCount, getShelfAiSlotGroups, getShelfPopularTags, SHELF_TAG_PAGE_SIZE } from '../src/components/shelf/filterTags.ts';
import { searchPublicBookCatalogTags, searchShelfCatalogTags, searchShelfUnifiedTags } from '../src/components/shelf/tagSearch.ts';
import { parseDiscoveryTagGraph } from '../src/lib/discoveryTagGraph.ts';
import { parseDiscoveryTagSlots } from '../src/lib/discoveryTagSlots.ts';

const book = (id, name, source = 'cloud') => ({
  id,
  name,
  source,
  mimeType: 'application/epub+zip',
});

test('summary display reuses readable cover titles, supports opt-out and never blanks or rewrites the source', () => {
  const original = '외신은 온기가 필요해요. 1-631 완.epub';
  assert.equal(getBookDisplayTitle(original), '외신은 온기가 필요해요.');
  assert.equal(getBookDisplayTitle(original, false), '외신은 온기가 필요해요. 1-631 완');
  assert.equal(getBookDisplayTitle('[완결].epub'), '[완결]');
  assert.equal(getBookDisplayTitle('1984.epub'), '1984');
  assert.equal(getBookDisplayTitle('7부 리그에서 시작한 천재.epub'), '7부 리그에서 시작한 천재');
  assert.equal(original, '외신은 온기가 필요해요. 1-631 완.epub');
});

test('summaries clean filename separators while keeping grades, operators and the original title', () => {
  const name = '임기+첫날에+게이트가+열렸다+1-300화+완결.txt';
  assert.equal(getBookDisplayTitle(name), '임기 첫날에 게이트가 열렸다');
  assert.equal(getBookDisplayTitle(name, false), '임기+첫날에+게이트가+열렸다+1-300화+완결');
  assert.equal(getBookDisplayTitle('나혼자+레벨업.epub'), '나혼자 레벨업');
  assert.equal(getBookDisplayTitle('나혼자__레벨업_1-300화.txt'), '나혼자 레벨업');
  assert.equal(getBookDisplayTitle('S+급+헌터.txt'), 'S+급 헌터');
  assert.equal(getBookDisplayTitle('C++_프로그래밍.pdf'), 'C++ 프로그래밍');
  assert.equal(getBookDisplayTitle('1+1+이벤트.txt'), '1+1 이벤트');
  assert.equal(getBookDisplayTitle('너 + 나.txt'), '너 + 나');
});

test('shelf finds original filenames and displayed summaries without merging editions or changing sort titles', () => {
  const books = [book('a', '예시 [작가] 소설 001-215화.txt'), book('b', '예시 [작가] 소설 001-330화.txt')];
  const before = structuredClone(books);
  const prepared = applyShelfProgress(prepareShelfBooks(books), {});
  for (const query of ['예시 소설', '작가', '001-']) {
    assert.deepEqual(filterAndSortPreparedBooks(prepared, query, 'alpha').map(book => book.id), ['a', 'b']);
  }
  assert.deepEqual(filterAndSortPreparedBooks(prepared, '330', 'alpha').map(book => book.id), ['b']);
  assert.equal(prepared[0].displayTitle, '예시 [작가] 소설 001-215화');
  assert.deepEqual(books, before);
});

const timestamp = (time) => ({ toDate: () => new Date(time) });

test('reveals popular tags in fixed groups of fifteen', () => {
  assert.equal(SHELF_TAG_PAGE_SIZE, 15);
  assert.equal(getNextShelfTagCount(15, 41), 30);
  assert.equal(getNextShelfTagCount(30, 41), 41);
  assert.equal(getNextShelfTagCount(41, 41), 41);
});

test('counts and ranks popular tags from only the books in the current shelf', () => {
  const tags = new Map([
    [1, { id: 1, label: '전역인기', titleCount: 900 }],
    [2, { id: 2, label: '현재인기', titleCount: 100 }],
    [3, { id: 3, label: '현재전용', titleCount: 10 }],
  ]);
  const catalog = {
    tags,
    popularTags: [tags.get(1), tags.get(2), tags.get(3)],
  };
  const prepared = [
    { catalog: { record: { tagIds: [2, 3] } } },
    { catalog: { record: { tagIds: [2, 2] } } },
    { catalog: undefined },
  ];

  assert.deepEqual(
    getShelfPopularTags(prepared, catalog).map(({ id, shelfTitleCount }) => (
      [id, shelfTitleCount]
    )),
    [[2, 2], [3, 1], [1, 0]],
  );
  assert.deepEqual(
    getShelfPopularTags([], catalog).map(({ id, shelfTitleCount }) => [id, shelfTitleCount]),
    [[1, 0], [2, 0], [3, 0]],
  );
});

test('ranks exact hashtag matches before prefix and substring matches', () => {
  const tags = [
    { id: 1, label: '하렘물', titleCount: 900 },
    { id: 2, label: '고수위하렘', titleCount: 800 },
    { id: 3, label: '하렘', titleCount: 700 },
  ];
  assert.deepEqual(
    searchPublicBookCatalogTags(tags, ' 하렘 ').map(({ id }) => id),
    [3, 1, 2],
  );
});

test('hashtag suggestions show shelf counts first and use metadata popularity only as fallback', () => {
  const tags = [
    { id: 1, label: '판타지전역', titleCount: 900 },
    { id: 2, label: '판타지책장', titleCount: 20 },
    { id: 3, label: '판타지보조', titleCount: 100 },
  ];
  const prepared = [
    { catalog: { record: { tagIds: [2] } } },
    { catalog: { record: { tagIds: [2] } } },
  ];

  assert.deepEqual(
    searchShelfCatalogTags(prepared, tags, '판타지').map(({ id, shelfTitleCount }) => (
      [id, shelfTitleCount]
    )),
    [[2, 2], [1, 0], [3, 0]],
  );
});

test('merges local and cloud reading books into one recent order', () => {
  const books = [
    book('cloud-unread', 'Cloud Unread'),
    book('local-reading', 'Local Reading', 'local'),
    book('cloud-reading', 'Cloud Reading'),
    book('local-unread', 'Local Unread', 'local'),
  ];
  const prepared = applyShelfProgress(prepareShelfBooks(books), {
    'local-reading': {
      progressPercent: 50,
      lastRead: timestamp('2026-06-14T10:00:00Z'),
    },
    'cloud-reading': {
      progressPercent: 20,
      lastRead: timestamp('2026-06-14T11:00:00Z'),
    },
  });

  assert.deepEqual(
    filterAndSortPreparedBooks(prepared, '', 'recent').map(({ id }) => id),
    ['cloud-reading', 'local-reading', 'cloud-unread', 'local-unread'],
  );
});

test('only progress strictly between zero and one hundred is prioritized', () => {
  const books = [book('zero', 'Zero'), book('reading', 'Reading'), book('done', 'Done')];
  const lastRead = timestamp('2026-06-14T11:00:00Z');
  const prepared = applyShelfProgress(prepareShelfBooks(books), {
    zero: { progressPercent: 0, lastRead },
    reading: { progressPercent: 50, lastRead },
    done: { progressPercent: 100, lastRead },
  });

  assert.deepEqual(
    filterAndSortPreparedBooks(prepared, '', 'recent').map(({ id }) => id),
    ['reading', 'zero', 'done'],
  );
});

test('alpha mode keeps the reading group first and sorts inside each group', () => {
  const books = [
    book('unread-b', '나'),
    book('reading-b', '라'),
    book('unread-a', '가'),
    book('reading-a', '다'),
  ];
  const prepared = applyShelfProgress(prepareShelfBooks(books), {
    'reading-a': { progressPercent: 10 },
    'reading-b': { progressPercent: 10 },
  });

  assert.deepEqual(
    filterAndSortPreparedBooks(prepared, '', 'alpha').map(({ id }) => id),
    ['reading-a', 'reading-b', 'unread-a', 'unread-b'],
  );
});

test('searches the full 1100-book set before selecting a visible page', () => {
  const books = Array.from({ length: 1100 }, (_, index) => (
    book(`book-${index}`, `Book ${index}`)
  ));
  const prepared = applyShelfProgress(prepareShelfBooks(books), {});
  const result = filterAndSortPreparedBooks(prepared, 'Book 1099', 'recent');

  assert.deepEqual(result.map(({ id }) => id), ['book-1099']);
  assert.equal(getNextShelfVisibleCount(0, books.length), SHELF_PAGE_SIZE);
  assert.equal(getNextShelfVisibleCount(1050, books.length), 1100);
  assert.equal(getNextShelfVisibleCount(1100, books.length), 1100);
});

test('preserves source order for equal recent-sort groups', () => {
  const books = [book('first', 'Z'), book('second', 'A'), book('third', 'M')];
  const prepared = applyShelfProgress(prepareShelfBooks(books), {});

  assert.deepEqual(
    filterAndSortPreparedBooks(prepared, '', 'recent').map(({ id }) => id),
    ['first', 'second', 'third'],
  );
});

test('keeps books imported during this page lifetime above either saved sort mode', () => {
  const books = [
    book('reading', '다'),
    book('first-import', '라'),
    book('unread', '가'),
    book('second-import', '나'),
  ];
  const prepared = applyShelfProgress(prepareShelfBooks(books), {
    reading: { progressPercent: 50, lastRead: timestamp('2026-07-27T01:00:00Z') },
  });
  const imported = ['first-import', 'second-import'];

  assert.deepEqual(
    filterAndSortPreparedBooks(prepared, '', 'recent', imported).map(({ id }) => id),
    ['first-import', 'second-import', 'reading', 'unread'],
  );
  assert.deepEqual(
    filterAndSortPreparedBooks(prepared, '', 'alpha', imported).map(({ id }) => id),
    ['first-import', 'second-import', 'reading', 'unread'],
  );
});

const catalog = ({
  platformMask = 1,
  genreId = 0,
  tagIds = [],
  score = 0,
  ranks = [score, null, null],
} = {}) => ({
  record: {
    id: score,
    platformMask,
    canonicalGenreId: genreId,
    tagIds,
    popularityScore: score,
    sourceRanks: ranks,
    sourceCounts: [100, null, null],
  },
  genreLabel: genreId === null ? null : `genre-${genreId}`,
  tags: tagIds.map((id) => ({ id, label: `tag-${id}`, titleCount: 1 })),
});

test('combines source OR, genre OR, tag AND, and category AND filters', () => {
  const books = applyShelfCatalog(
    applyShelfProgress(prepareShelfBooks([
      book('series-fantasy', '가'),
      book('kakao-romance', '나'),
      book('unmatched', '다'),
    ]), {}),
    new Map([
      ['series-fantasy', catalog({ platformMask: 1, genreId: 2, tagIds: [7, 8] })],
      ['kakao-romance', catalog({ platformMask: 2, genreId: 3, tagIds: [7] })],
    ]),
  );
  assert.deepEqual(
    filterAndSortPreparedBooks(books, '', 'alpha', [], {
      formats: [],
      sources: ['series', 'none'],
      genreIds: [],
      tagIds: [],
    }).map(({ id }) => id),
    ['series-fantasy', 'unmatched'],
  );
  assert.deepEqual(
    filterAndSortPreparedBooks(books, '', 'alpha', [], {
      formats: [],
      sources: ['series', 'kakao'],
      genreIds: [2, 3],
      tagIds: [7, 8],
    }).map(({ id }) => id),
    ['series-fantasy'],
  );
});

test('sorts by normalized popularity and keeps missing metadata last', () => {
  const books = applyShelfCatalog(
    applyShelfProgress(prepareShelfBooks([
      book('low', '나'),
      book('missing', '가'),
      book('high', '다'),
    ]), {}),
    new Map([
      ['low', catalog({ score: 2500 })],
      ['high', catalog({ platformMask: 3, score: 9000, ranks: [8000, 10000, null] })],
    ]),
  );
  assert.deepEqual(
    filterAndSortPreparedBooks(
      books,
      '',
      'popularity',
      ['missing'],
      EMPTY_SHELF_FILTERS,
    ).map(({ id }) => id),
    ['high', 'low', 'missing'],
  );
});

test('preserves original order inside the missing-popularity tail', () => {
  const books = applyShelfProgress(prepareShelfBooks([
    book('missing-z', '하'),
    book('ranked', '가'),
    book('missing-a', '나'),
  ]), {});
  const withCatalog = applyShelfCatalog(books, new Map([
    ['ranked', catalog({ score: 5000 })],
  ]));
  assert.deepEqual(
    filterAndSortPreparedBooks(
      withCatalog,
      '',
      'popularity',
      ['missing-a'],
      EMPTY_SHELF_FILTERS,
    ).map(({ id }) => id),
    ['ranked', 'missing-z', 'missing-a'],
  );
});

test('recent import priority never bypasses an active metadata filter', () => {
  const books = applyShelfCatalog(
    applyShelfProgress(prepareShelfBooks([
      book('matched', '가'),
      book('imported-unmatched', '나'),
    ]), {}),
    new Map([['matched', catalog({ platformMask: 2 })]]),
  );
  assert.deepEqual(
    filterAndSortPreparedBooks(books, '', 'recent', ['imported-unmatched'], {
      formats: [],
      sources: ['kakao'],
      genreIds: [],
      tagIds: [],
    }).map(({ id }) => id),
    ['matched'],
  );
});


test('format filters preserve original TXT, resolve legacy files, and combine with metadata', () => {
  const books = applyShelfCatalog(applyShelfProgress(prepareShelfBooks([
    { ...book('txt', 'converted.epub'), sourceFormat: 'txt' },
    book('epub', 'original.epub'),
    book('pdf', 'legacy.PDF'),
    { ...book('mime-pdf', 'extensionless'), mimeType: 'application/pdf' },
    book('zip', 'images.zip'),
    book('cbz', 'images.cbz'),
    book('7z', 'images.7z'),
  ]), {}), new Map([['txt', catalog({ platformMask: 1 })]]));
  const select = (formats, extra = {}) => filterAndSortPreparedBooks(
    books, '', 'recent', [], { ...EMPTY_SHELF_FILTERS, formats, ...extra },
  ).map(({ id }) => id);
  assert.deepEqual(select(['txt']), ['txt']);
  assert.deepEqual(select(['epub']), ['epub']);
  assert.deepEqual(select(['pdf']), ['pdf', 'mime-pdf']);
  assert.deepEqual(select(['zip']), ['zip', 'cbz', '7z']);
  assert.deepEqual(select(['txt', 'epub']), ['txt', 'epub']);
  assert.deepEqual(select(['txt', 'epub'], { sources: ['series'] }), ['txt']);
  assert.equal(select([]).length, 7, 'clearing formats restores all books without catalog metadata');
  const filters = { ...EMPTY_SHELF_FILTERS, formats: ['txt', 'pdf'] };
  assert.equal(getActiveShelfFilterCount(filters), 2);
  assert.notEqual(getShelfFilterKey(filters), getShelfFilterKey(EMPTY_SHELF_FILTERS));
  assert.equal(getShelfFilterKey(filters), getShelfFilterKey({ ...filters, formats: ['pdf', 'txt'] }));
});

test('shelf filters, counts, and tag search unify AI slots with platform tags without duplicates', () => {
  const tagGraph = parseDiscoveryTagGraph({
    version: 'v1', synonymWeight: 0.95,
    concepts: [['공포', ['호러'], []]],
  });
  const tagSlots = parseDiscoveryTagSlots({
    version: 's1', searchRulesVersion: 2,
    slots: [['무대', 1, true], ['분위기', 1, true]],
    values: [
      [0, '오컬트·괴담물', ['오컬트·괴담물'], ['공포']],
      [1, '공포', ['공포'], []],
    ],
  });
  const tags = new Map([
    [1, { id: 1, label: '공포', titleCount: 5 }],
    [2, { id: 2, label: '호러', titleCount: 3 }],
    [3, { id: 3, label: '판타지', titleCount: 2 }],
  ]);
  const snapshot = {
    tags,
    popularTags: [tags.get(1), tags.get(2)],
    tagGraph,
    tagSlots,
  };
  const prepared = [
    {
      book: book('plat-horror', '플랫폼 공포', 'local'),
      displayTitle: '플랫폼 공포',
      isReading: false,
      lastReadTime: 0,
      normalizedTitle: '플랫폼공포',
      originalIndex: 0,
      catalog: { record: { id: 0, platformMask: 1, canonicalGenreId: 0, tagIds: [2, 3], popularityScore: null, sourceRanks: [null, null, null], sourceCounts: [null, null, null] }, genreLabel: '판타지', tags: [tags.get(2), tags.get(3)] },
    },
    {
      book: book('ai-occult', 'AI 괴담', 'local'),
      displayTitle: 'AI 괴담',
      isReading: false,
      lastReadTime: 0,
      normalizedTitle: 'ai괴담',
      originalIndex: 1,
      catalog: { record: { id: 1, platformMask: 1, canonicalGenreId: null, tagIds: [], aiSlotIds: [0], popularityScore: null, sourceRanks: [null, null, null], sourceCounts: [null, null, null] }, genreLabel: null, tags: [] },
    },
    {
      book: book('ai-horror', 'AI 공포', 'local'),
      displayTitle: 'AI 공포',
      isReading: false,
      lastReadTime: 0,
      normalizedTitle: 'ai공포',
      originalIndex: 2,
      catalog: { record: { id: 2, platformMask: 1, canonicalGenreId: null, tagIds: [], aiSlotIds: [1], aiSecondary: [1], popularityScore: null, sourceRanks: [null, null, null], sourceCounts: [null, null, null] }, genreLabel: null, tags: [] },
    },
  ];

  assert.deepEqual(
    filterAndSortPreparedBooks(prepared, '', 'recent', [], { ...EMPTY_SHELF_FILTERS, excludedTags: ['공포'] }, snapshot).map(({ id }) => id),
    ['plat-horror', 'ai-occult'],
  );

  // Both AI slot '공포'(1) and platform tag '공포'(1) match the same unified set (platform #호러 + AI 공포 + AI 오컬트·괴담물)
  assert.deepEqual(
    filterAndSortPreparedBooks(prepared, '', 'recent', [], { ...EMPTY_SHELF_FILTERS, aiSlotIds: [1] }, snapshot).map(({ id }) => id),
    ['plat-horror', 'ai-occult', 'ai-horror'],
  );
  assert.deepEqual(
    filterAndSortPreparedBooks(prepared, '', 'recent', [], { ...EMPTY_SHELF_FILTERS, tagIds: [1] }, snapshot).map(({ id }) => id),
    ['plat-horror', 'ai-occult', 'ai-horror'],
  );

  // Unified tag search merges platform '공포' and AI '공포' into a single entry whose count === filtered result count,
  // and merges single-concept synonyms (#호러 -> #공포) so typing '호러' surfaces #공포 without duplicates.
  const suggestions = searchShelfUnifiedTags(prepared, snapshot, '공포', 8);
  assert.equal(suggestions.filter((s) => s.label === '공포').length, 1);
  const horrorSuggestion = suggestions.find((s) => s.label === '공포');
  assert.equal(horrorSuggestion?.shelfTitleCount, 3);
  assert.equal(
    filterAndSortPreparedBooks(prepared, '', 'recent', [], { ...EMPTY_SHELF_FILTERS, aiSlotIds: [horrorSuggestion.aiSlotId] }, snapshot).length,
    horrorSuggestion?.shelfTitleCount,
  );
  const aliasSuggestions = searchShelfUnifiedTags(prepared, snapshot, '호러', 8);
  assert.equal(aliasSuggestions.some((s) => s.label === '호러'), false);
  assert.equal(aliasSuggestions[0]?.label, '공포');
  assert.equal(aliasSuggestions[0]?.shelfTitleCount, 3);

  // AI slot groups expose accurate shelf counts (공포 includes AI 공포, narrower AI 오컬트·괴담물, and platform #호러)
  const groups = getShelfAiSlotGroups(prepared, snapshot);
  assert.equal(groups.find((g) => g.slotName === '무대')?.values[0].shelfTitleCount, 1);
  assert.equal(groups.find((g) => g.slotName === '분위기')?.values[0].shelfTitleCount, 3);

  // Caching reuses unchanged (books, catalog) aggregation and refreshes cleanly when books array changes
  const refreshedBooks = prepared.slice(0, 2);
  const refreshedSuggestions = searchShelfUnifiedTags(refreshedBooks, snapshot, '공포', 8);
  assert.equal(refreshedSuggestions.find((s) => s.label === '공포')?.shelfTitleCount, 2);

  const genreSuggestion = searchShelfUnifiedTags(prepared, snapshot, '판타지')[0];
  const booksWithGenreTag = filterAndSortPreparedBooks(
    prepared, '', 'recent', [], { ...EMPTY_SHELF_FILTERS, tagIds: [genreSuggestion.tagId] }, snapshot,
  );
  assert.deepEqual(booksWithGenreTag.map(({ id }) => id), ['plat-horror']);
  assert.equal(genreSuggestion.shelfTitleCount, booksWithGenreTag.length);
  assert.equal(getShelfPopularTags(prepared, snapshot).some(({ label }) => label === '판타지'), false);
});

test('edition candidates use parsed titles and isolate decisions by owner, direction and file revision', async t => {
  const { editionSources, rememberTransfer } = await import('../src/lib/editionTransfer.ts');
  const storage = new Map();
  const previous = globalThis.localStorage;
  globalThis.localStorage = { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) };
  t.after(() => { if (previous) globalThis.localStorage = previous; else delete globalThis.localStorage; });
  const original = book('a', '외신이 필요해요 1-478.txt');
  const later = { ...book('b', '외신이 필요해요 1-499 외전 완.epub'), md5Checksum: 'first' };
  const library = [original, later, book('c', '외신은 필요해요.txt'), book('d', '다른 책.txt')];
  const progress = Object.fromEntries(library.map(({ id }) => [id, { lastRead: 1, cfi: 'old-position' }]));
  const sources = (target = later, manual = false, owner = 'local') => editionSources(owner, target, library, progress, manual);
  assert.deepEqual(sources().map(item => item.book.id), ['a', 'c']);
  progress.c.lastRead = 2;
  assert.deepEqual(sources().map(item => item.book.id), ['c', 'a']);
  const recent = sources()[0];
  rememberTransfer(recent, 'unmatched');
  assert.deepEqual(sources().map(item => item.book.id), ['a']);
  assert.deepEqual(sources(later, true).map(item => item.book.id), ['a']);
  for (const decision of ['declined', 'imported']) {
    storage.clear();
    storage.set(recent.key, decision); // legacy per-pair choice
    assert.deepEqual(sources(), []);
    storage.clear();
    rememberTransfer(recent, decision);
    assert.deepEqual(sources(), []);
    assert.deepEqual(sources(later, true).map(item => item.book.id), ['c', 'a']);
    assert.equal(sources({ ...later, md5Checksum: 'second' }).length, 2);
    assert.equal(sources(later, false, 'other').length, 2);
    assert.ok(sources(original).some(item => item.book.id === 'b'));
    assert.deepEqual(editionSources('local', later, [original], progress, false), []);
  }
});

test('edition matching aligns a sentence inside edited text and detects repeated passages', async () => {
  const { compactText, passageAt, passageHits } = await import('../src/lib/editionTransfer.ts');
  const story = '오랜 여행이 끝나자 일행은 모두 고향으로 돌아왔다. 붉은 지붕 아래에 앉아 있던 소년이 일어섰다. 달빛이 창문에 비치자 잊었던 기억들이 밀려왔다.';
  const passage = passageAt(story, story.indexOf('소년'));
  const edited = compactText('새 서문. ' + story.replace('기억들이', '기억이').replace('붉은 지붕', '붉은지붕'));
  assert.equal(passageHits(edited, passage)[0].offset, edited.indexOf('소년'));
  assert.equal(passageHits(compactText(story.repeat(2)), passage).length, 2);
  assert.deepEqual(passageHits(compactText('전혀 다른 이야기입니다.'.repeat(20)), passage), []);
  assert.equal(passageAt('짧은 제목', 1), null);
});
