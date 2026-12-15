import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import React, { act } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createRoot } from 'react-dom/client';
import { parseHTML } from 'linkedom';

import {
  buildDiscoveryCatalogTags,
  buildSlotTagSearch,
  getUnifiedDisplayTags,
  parseDiscoveryTagSlots,
  rankBookSlotTagSearch,
  rankUnifiedDisplayTagsForSearch,
  SEARCH_GROUP_AI_EXACT,
  SEARCH_GROUP_DEMOTED,
  SEARCH_GROUP_EXACT,
  SEARCH_GROUP_NARROWER,
  SEARCH_GROUP_NARROWER_AI,
  SEARCH_GROUP_RELATED,
  slotSearchVisualSection,
} from '../src/lib/discoveryTagSlots.ts';
import { searchPublicBookCatalogTags } from '../src/components/shelf/tagSearch.ts';
import {
  parseDiscoveryTagGraph,
  TAG_TIER_NARROWER,
} from '../src/lib/discoveryTagGraph.ts';
import {
  getDiscoveryTagSlots,
  getGroupedBookDiscovery,
  getMaterialDiscoveryBooks,
  getRelatedDiscoveryBooks,
  parseDiscoveryIndex,
} from '../src/lib/bookDiscovery.ts';
import { recommendDiscoveryBooks } from '../src/lib/bookRecommendations.ts';
import { BookCard } from '../src/components/shelf/BookCard.tsx';
import { canRequestPublicBookMetadata } from '../src/components/shelf/bookUtils.ts';
import { closeLocalDB } from '../src/lib/localDB.ts';
import { setWishlistSaved } from '../src/lib/localWishlist.ts';

const metadataFixtureHook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '../../lib/readBookMetadata' && /\/mypage\/(ReadBooks|BookDetail)\.tsx$/.test(context.parentURL ?? '')) {
      return {
        url: new URL('./fixtures/myPageMetadataLoader.cjs', import.meta.url).href,
        format: 'commonjs',
        shortCircuit: true,
      };
    }
    return nextResolve(specifier, context);
  },
});
const { MyPage } = await import('../src/components/mypage/MyPage.tsx');
test.after(() => metadataFixtureHook.deregister());

const publishedGraph = {
  version: 'v-slots-test',
  synonymWeight: 0.95,
  concepts: [
    ['공포', ['호러'], [[1, 2, 0.8], [2, 3, 0.55], [3, 3, 0.55]]],
    ['괴담', ['괴담물'], []],
    ['퇴마', ['퇴마물'], []],
    ['크툴루', [], []],
    ['코미디', ['개그'], []],
    ['복수', [], []],
  ],
};

// Mirrors scripts/public_book_catalog.compact_tag_slots format:
// slots: [name, max, searchable]
// values: [slotIndex, label, searchKeys, under]
const publishedSlots = {
  version: 's-v1',
  searchRulesVersion: 2,
  slots: [
    ['무대', 1, true],
    ['도입', 1, true],
    ['분위기', 1, true],
    ['줄기', 1, false],
    ['소재', 2, true],
  ],
  values: [
    [0, '정통 판타지', ['정통판타지'], []],          // 0
    [0, '오컬트·괴담물', ['오컬트·괴담물'], ['공포']], // 1 (under 공포)
    [1, '회귀', ['회귀'], []],                        // 2
    [2, '공포', ['공포'], []],                        // 3
    [2, '코믹', ['코믹', '코미디'], []],              // 4 (same_as 코미디)
    [3, '복수', ['복수'], []],                        // 5 (searchable: false)
    [4, '크툴루', ['크툴루'], []],                    // 6
  ],
};

const graph = parseDiscoveryTagGraph(publishedGraph);
const slots = parseDiscoveryTagSlots(publishedSlots);

test('parses valid tag slots and rejects malformed vocabularies', () => {
  assert.equal(slots.searchableValues.length, 6);
  assert.equal(slots.searchableGroups.length, 4);
  assert.equal(slots.values[5].searchable, false);
  const broken = [
    { ...publishedSlots, version: '' },
    { ...publishedSlots, searchRulesVersion: 1 },
    { ...publishedSlots, slots: [] },
    { ...publishedSlots, values: [[9, '범위밖', ['범위밖'], []]] },
    { ...publishedSlots, values: [[0, '공포', ['공포'], []], [2, '공포', ['공포'], []]] },
  ];
  for (const candidate of broken) assert.throws(() => parseDiscoveryTagSlots(candidate), /tag slots/);
});

test('ranks all six integrated platform+AI search groups matching file_check rules', () => {
  const query = buildSlotTagSearch(graph, slots, { selectedTags: ['공포'] });
  const exactBoost = rankBookSlotTagSearch(['공포'], [3], slots, query);
  const exactNeutral = rankBookSlotTagSearch(['호러'], undefined, slots, query);
  assert.equal(exactBoost?.group, SEARCH_GROUP_EXACT);
  assert.equal(exactNeutral?.group, SEARCH_GROUP_EXACT);
  assert.ok(exactBoost.subrank < exactNeutral.subrank);

  const aiFromMissing = rankBookSlotTagSearch(['판타지'], [3], slots, query);
  const aiFromRelated = rankBookSlotTagSearch(['퇴마'], [3], slots, query);
  assert.equal(aiFromMissing?.group, SEARCH_GROUP_AI_EXACT);
  assert.equal(aiFromRelated?.group, SEARCH_GROUP_AI_EXACT);
  assert.ok(aiFromRelated.subrank < aiFromMissing.subrank);

  const narrowerAi = rankBookSlotTagSearch(['괴담'], [1], slots, query);
  const narrowerAiOnly = rankBookSlotTagSearch([], [1], slots, query);
  const narrowerPlatformOnly = rankBookSlotTagSearch(['괴담'], undefined, slots, query);
  assert.equal(narrowerAi?.group, SEARCH_GROUP_NARROWER_AI);
  assert.equal(narrowerAiOnly?.group, SEARCH_GROUP_NARROWER_AI);
  assert.ok(narrowerAi.subrank < narrowerAiOnly.subrank);
  assert.equal(narrowerPlatformOnly?.group, SEARCH_GROUP_NARROWER);

  const narrowerDiff = rankBookSlotTagSearch(['괴담'], [0], slots, query);
  const relatedNeutral = rankBookSlotTagSearch(['퇴마물'], undefined, slots, query);
  assert.equal(narrowerDiff?.group, SEARCH_GROUP_RELATED);
  assert.equal(relatedNeutral?.group, SEARCH_GROUP_RELATED);
  assert.ok(narrowerDiff.subrank < relatedNeutral.subrank);

  const demoted = rankBookSlotTagSearch(['크툴루'], [0], slots, query);
  assert.equal(demoted?.group, SEARCH_GROUP_DEMOTED);

  assert.equal(slotSearchVisualSection(SEARCH_GROUP_EXACT), undefined);
  assert.equal(slotSearchVisualSection(SEARCH_GROUP_AI_EXACT), undefined);
  assert.equal(slotSearchVisualSection(SEARCH_GROUP_NARROWER_AI)?.id, 'narrower');
  assert.equal(slotSearchVisualSection(SEARCH_GROUP_NARROWER)?.id, 'narrower');
  assert.equal(slotSearchVisualSection(SEARCH_GROUP_RELATED)?.id, 'related');
  assert.equal(slotSearchVisualSection(undefined), undefined);

  const stemQuery = buildSlotTagSearch(graph, slots, { selectedTags: ['복수'] });
  assert.equal(rankBookSlotTagSearch([], [5], slots, stemQuery), undefined);
  assert.equal(rankBookSlotTagSearch(['복수'], [5], slots, stemQuery)?.group, SEARCH_GROUP_EXACT);
});

test('multi-query AND uses weakest rank and same_as expands AI label to platform synonyms', () => {
  const multi = buildSlotTagSearch(graph, slots, { selectedTags: ['공포', '크툴루'] });
  const both = rankBookSlotTagSearch(['크툴루'], [1, 6], slots, multi);
  assert.equal(both?.group, SEARCH_GROUP_NARROWER_AI);
  assert.equal(rankBookSlotTagSearch(['크툴루'], [1], slots, multi)?.group, SEARCH_GROUP_NARROWER_AI);
  assert.equal(rankBookSlotTagSearch(['괴담'], [1], slots, multi), undefined);

  const comicSearch = buildSlotTagSearch(graph, slots, { selectedTags: ['코믹'] });
  assert.equal(rankBookSlotTagSearch(['코미디'], undefined, slots, comicSearch)?.group, SEARCH_GROUP_EXACT);
  assert.equal(rankBookSlotTagSearch(['개그'], undefined, slots, comicSearch)?.group, SEARCH_GROUP_EXACT);
  assert.equal(rankBookSlotTagSearch([], [4], slots, comicSearch)?.group, SEARCH_GROUP_AI_EXACT);

  const typingPrefix = buildSlotTagSearch(graph, slots, {
    typedTag: '오컬',
    typedLabels: new Set(['오컬트·괴담물']),
    typedLabelTier: 0,
  });
  assert.equal(rankBookSlotTagSearch([], [1], slots, typingPrefix)?.group, SEARCH_GROUP_AI_EXACT);
  assert.equal(rankBookSlotTagSearch([], [0], slots, typingPrefix), undefined);

  const completed = buildSlotTagSearch(graph, slots, {
    typedTag: '공포',
    typedLabels: new Set(['공포', '공포게임']),
    typedLabelTier: TAG_TIER_NARROWER,
  });
  assert.equal(rankBookSlotTagSearch(['공포게임'], undefined, slots, completed)?.group, SEARCH_GROUP_NARROWER);
});

test('getUnifiedDisplayTags puts searchable AI tags first and removes duplicate platform tags', () => {
  const unified = getUnifiedDisplayTags(
    ['공포', '호러', '코미디', '괴담', '복수'],
    [1, 4, 5, 3],
    slots,
    graph,
  );
  assert.deepEqual(
    unified.map(({ label, isAi }) => ({ label, isAi })),
    [
      { label: '오컬트·괴담물', isAi: true },
      { label: '코믹', isAi: true },
      { label: '공포', isAi: true },
      { label: '괴담', isAi: false },
      { label: '복수', isAi: false },
    ],
  );

  const search = buildSlotTagSearch(graph, slots, { selectedTags: ['괴담'] });
  const ranked = rankUnifiedDisplayTagsForSearch(
    getUnifiedDisplayTags(['복수', '괴담'], [0, 4], slots, graph),
    rankBookSlotTagSearch(['복수', '괴담'], [0, 4], slots, search),
    search,
  );
  assert.deepEqual(ranked.map(({ label }) => label), ['정통 판타지', '코믹', '괴담', '복수']);
});

test('recommendations and related books match exact searchable AI values and fall back for untagged seeds', () => {
  const index = {
    schemaVersion: 1,
    generation: 'rec-ai',
    genres: ['판타지'],
    tags: ['정통판타지', '복수', '공포'],
    tagGraph: publishedGraph,
    tagSlots: publishedSlots,
    books: [
      ['seed-ai', 'AI 태그가 있는 책', null, [['series', 'https://books.example/seed']], 0, [2], 9000, 100],
      ['match-ai', 'AI 일치작', null, [['series', 'https://books.example/match-ai']], 0, [], 8000, 100],
      ['match-plat', '플랫폼 공포작', null, [['kakao', 'https://books.example/match-plat']], 0, [1, 2], 8000, 100],
      ['stem-only', '줄기만 겹침', null, [['series', 'https://books.example/stem']], 0, [1], 9000, 100],
    ],
    aiSlots: [
      [1, 3, 5],
      [1, 3],
      null,
      [0, 5],
    ],
  };

  const rows = parseDiscoveryIndex(index);
  assert.equal(getDiscoveryTagSlots(rows).version, 's-v1');
  const grouped = getGroupedBookDiscovery(rows);
  assert.equal(getDiscoveryTagSlots(grouped.books).version, 's-v1');

  const seed = grouped.byId.get('seed-ai');
  const platformOnly = grouped.byId.get('match-plat');
  assert.deepEqual(recommendDiscoveryBooks(rows, [seed], []).map(({ id }) => id), ['match-ai']);
  assert.deepEqual(recommendDiscoveryBooks(rows, [seed, platformOnly], []).map(({ id }) => id), ['match-ai']);
  assert.deepEqual(recommendDiscoveryBooks(rows, [platformOnly], []).map(({ id }) => id), ['seed-ai', 'stem-only']);

  assert.deepEqual(getRelatedDiscoveryBooks(grouped.books, seed).map(({ id }) => id), ['match-ai']);
  assert.deepEqual(getRelatedDiscoveryBooks(grouped.books, platformOnly).map(({ id }) => id), ['seed-ai', 'stem-only']);

  const warn = console.warn;
  const warnings = [];
  console.warn = (...args) => warnings.push(args);
  try {
    const fallback = parseDiscoveryIndex({ ...index, aiSlots: [[999], null, null, null] });
    assert.equal(fallback.length, 4);
    assert.equal(getDiscoveryTagSlots(fallback).version, null);
    assert.equal(fallback[0].aiSlots, undefined);
  } finally {
    console.warn = warn;
  }
  assert.equal(warnings.length, 1);
});

test('related rank favors setting and mood, then materials require an exact shared AI value', () => {
  const vocabulary = parseDiscoveryTagSlots({
    ...publishedSlots,
    values: [...publishedSlots.values, [4, '시스템', ['시스템'], []]],
  });
  const book = (id, aiSlots, tags = []) => ({ id, aiSlots, tags, title: id, platforms: [], genre: null, popularity: 8000 });
  const current = book('current', [1, 2, 3, 6, 7]);
  const setting = book('setting', [1]);
  const mood = book('mood', [3]);
  const intro = book('intro', [2]);
  const material = book('material', [6]);
  const books = [current, setting, mood, intro, material];
  assert.deepEqual(getRelatedDiscoveryBooks(books, current, 0, graph, vocabulary), [setting, mood, material, intro]);

  const both = book('both', [6, 7]);
  const commonWithMood = book('common-with-mood', [3, 7]);
  const common = book('common', [7]);
  const candidates = [current, setting, mood, intro, both, material, commonWithMood, common,
    book('platform-material-only', [1, 2, 3], ['크툴루', '시스템'])];
  const second = getMaterialDiscoveryBooks(candidates, current, [both], 0, vocabulary);
  assert.deepEqual(second.labels, ['크툴루', '시스템']);
  assert.deepEqual(second.books, [commonWithMood, material, common]);
  assert.deepEqual(getMaterialDiscoveryBooks(candidates, mood, [], 0, vocabulary), { labels: [], books: [] });
  assert.deepEqual(getMaterialDiscoveryBooks(candidates, current, [both, material, commonWithMood, common], 0, vocabulary).books, []);
});

test('recommendations and related books give 줄기 a secondary tie-break bonus and weight 1st vs 2nd 소재', () => {
  const index = {
    schemaVersion: 1,
    generation: 'rec-stem-priority',
    genres: ['판타지'],
    tags: [],
    tagGraph: publishedGraph,
    tagSlots: {
      ...publishedSlots,
      values: [...publishedSlots.values, [4, '시스템', ['시스템'], []]], // 7
    },
    books: [
      ['seed', '씨드', null, [['series', 'https://books.example/seed']], 0, [], 9000, 100],
      ['with-stem', '줄기까지 겹침', null, [['series', 'https://books.example/with-stem']], 0, [], 8000, 100],
      ['core-only', '핵심만 겹침', null, [['series', 'https://books.example/core-only']], 0, [], 8000, 100],
      ['stem-only', '줄기만 겹침', null, [['series', 'https://books.example/stem-only']], 0, [], 9500, 100],
      ['mat-primary', '1순위 소재 일치', null, [['series', 'https://books.example/mat1']], 0, [], 8000, 100],
      ['mat-secondary', '2순위 소재 일치', null, [['series', 'https://books.example/mat2']], 0, [], 8000, 100],
      ['mat-plus-stem', '소재+줄기 일치', null, [['series', 'https://books.example/mat-stem']], 0, [], 8000, 100],
    ],
    aiSlots: [
      [0, 5, 6, 7], // 정통 판타지, 복수(줄기), 크툴루(1순위), 시스템(2순위)
      [0, 5],       // 정통 판타지 + 복수
      [0],          // 정통 판타지
      [5],          // 복수(줄기)만 -> must be excluded from core recommendations & related!
      [6],          // 1순위 소재(크툴루)
      [7],          // 2순위 소재(시스템)
      [6, 5],       // 크툴루 + 복수
    ],
  };

  const rows = parseDiscoveryIndex(index);
  const grouped = getGroupedBookDiscovery(rows);
  const seed = grouped.byId.get('seed');

  const recs = recommendDiscoveryBooks(rows, [seed], []).map(({ id }) => id);
  assert.equal(recs.includes('stem-only'), false);
  assert.ok(recs.indexOf('with-stem') < recs.indexOf('core-only'));
  assert.ok(recs.indexOf('mat-primary') < recs.indexOf('mat-secondary'));

  const related = getRelatedDiscoveryBooks(grouped.books, seed).map(({ id }) => id);
  assert.equal(related.includes('stem-only'), false);
  assert.ok(related.indexOf('with-stem') < related.indexOf('core-only'));
  assert.ok(related.indexOf('mat-primary') < related.indexOf('mat-secondary'));

  const materialRow = getMaterialDiscoveryBooks(grouped.books, seed, [], 0).books.map(({ id }) => id);
  assert.ok(materialRow.indexOf('mat-plus-stem') < materialRow.indexOf('mat-primary'));
});

test('multi-same_as links compound AI tags bidirectionally with platform tags and deduplicates display', () => {
  const compoundGraph = parseDiscoveryTagGraph({
    version: 'v-compound',
    synonymWeight: 0.95,
    concepts: [
      ['헌터', ['헌터물'], []],
      ['재벌', ['재벌물'], []],
      ['경영/기업', [], []],
    ],
  });
  const compoundSlots = parseDiscoveryTagSlots({
    version: 's-compound',
    searchRulesVersion: 2,
    slots: [['무대', 1, true]],
    values: [
      [0, '헌터물', ['헌터'], []],
      [0, '기업·재벌물', ['기업·재벌물', '경영/기업', '재벌'], []],
    ],
  });

  const corpSearch = buildSlotTagSearch(compoundGraph, compoundSlots, { selectedTags: ['기업·재벌물'] });
  assert.equal(rankBookSlotTagSearch(['재벌'], undefined, compoundSlots, corpSearch)?.group, SEARCH_GROUP_EXACT);
  assert.equal(rankBookSlotTagSearch(['경영/기업'], undefined, compoundSlots, corpSearch)?.group, SEARCH_GROUP_EXACT);
  assert.equal(rankBookSlotTagSearch([], [1], compoundSlots, corpSearch)?.group, SEARCH_GROUP_AI_EXACT);

  const chaebolSearch = buildSlotTagSearch(compoundGraph, compoundSlots, { selectedTags: ['재벌'] });
  assert.equal(rankBookSlotTagSearch([], [1], compoundSlots, chaebolSearch)?.group, SEARCH_GROUP_AI_EXACT);

  const unified = getUnifiedDisplayTags(['재벌', '경영/기업', '먼치킨'], [1], compoundSlots, compoundGraph);
  assert.deepEqual(unified.map(({ label, isAi }) => ({ label, isAi })), [
    { label: '기업·재벌물', isAi: true },
    { label: '먼치킨', isAi: false },
  ]);

  const catalogBooks = [
    { tags: ['헌터', '재벌'], aiSlots: [] },
    { tags: [], aiSlots: [0, 1] },
  ];
  const catalogTags = buildDiscoveryCatalogTags(catalogBooks, compoundGraph, compoundSlots);
  // Single-concept 헌터 + 헌터물 merges into ONE #헌터물, while compound #기업·재벌물 stays distinct from #재벌
  assert.equal(catalogTags.filter((t) => t.label === '헌터' || t.label === '헌터물').length, 1);
  const hunterEntry = catalogTags.find((t) => t.label === '헌터물');
  assert.equal(hunterEntry?.titleCount, 2);
  assert.equal(searchPublicBookCatalogTags(catalogTags, '헌터', 8)[0]?.label, '헌터물');
  assert.equal(catalogTags.some((t) => t.label === '기업·재벌물'), true);
  assert.equal(catalogTags.some((t) => t.label === '재벌'), true);
});

test('BookCard displays AI tags first in accent color while keeping metadata request active when platform tags are absent', () => {
  const catalogWithAiOnly = {
    record: {
      id: 0,
      platformMask: 1,
      canonicalGenreId: null,
      tagIds: [],
      aiSlotIds: [3, 0],
      popularityScore: null,
      sourceRanks: [null, null, null],
      sourceCounts: [null, null, null],
    },
    genreLabel: null,
    tags: [],
    displayTags: getUnifiedDisplayTags([], [3, 0], slots, graph),
  };
  assert.equal(canRequestPublicBookMetadata(catalogWithAiOnly, 'ready', null, 'missing'), true);

  const cardHtml = renderToStaticMarkup(React.createElement(BookCard, {
    book: { id: 'ai-book', name: '오프라인 책.epub', mimeType: 'application/epub+zip', source: 'local' },
    isDownloaded: true,
    viewMode: 'grid',
    theme: { bg: 'bg-black', text: 'text-white', border: 'border-white/10', secondary: 'bg-white/5' },
    onOpen: () => undefined,
    catalog: catalogWithAiOnly,
  }));
  const doc = parseHTML(cardHtml).document;
  const renderedTags = [...doc.querySelectorAll('[data-shelf-book-tags="true"] [data-ai-tag="true"]')].map((el) => el.textContent);
  assert.deepEqual(renderedTags, ['#공포', '#정통 판타지']);
});

const sharedDiscoveryPayload = {
  schemaVersion: 1,
  generation: 'mypage-ai-ui',
  genres: ['판타지'],
  tags: ['공포', '호러', '크툴루', '괴담'],
  tagGraph: publishedGraph,
  tagSlots: publishedSlots,
  books: [
    ['exact-ai', '완전 일치 공포작', null, [['series', 'https://books.example/1']], 0, [0, 1, 3], 9000, 100],
    ['related-diff', '크툴루 탑등반작', null, [['series', 'https://books.example/2']], 0, [2], 8000, 100],
    ['legacy-seed', '예전 무태그 위시작', null, [['series', 'https://series.naver.com/novel/detail.series?productNo=1']], 0, [], 7000, 100],
    ['ai-recommended', 'AI 슬롯 추천작', null, [['series', 'https://series.naver.com/novel/detail.series?productNo=2']], 0, [], 6500, 100],
    ['ai-direct', 'AI 단독 공포작', null, [['series', 'https://books.example/5']], 0, [], 8800, 400],
    ['platform-direct', '플랫폼 단독 공포작', null, [['series', 'https://books.example/6']], 0, [0], 8600, 200],
  ],
  aiSlots: [
    [3, 1], // 분위기: 공포, 무대: 오컬트·괴담물
    [0],    // 무대: 정통 판타지 (AI 분류 다름 -> Group 5 for #공포)
    [4],    // 분위기: 코믹 (무태그 위시리스트 씨드)
    [4],    // 분위기: 코믹 (AI 슬롯 추천 후보)
    [2],
    null,
  ],
  aiSecondary: [[6], null, null, null, [3], null],
};

test('AI-only books are discoverable and recommendable without a synthetic provider link', () => {
  const books = parseDiscoveryIndex({
    ...sharedDiscoveryPayload,
    books: [['seed', '시작', null, [['series', 'https://books.example/1']], null, [], 9000, 10],
      ['개미', '개미', null, [], null, [], null, null],
      ['일반', '일반', null, [], null, [], null, null]],
    aiSlots: [[4], [4], [4]], aiSecondary: [null, null, null],
  });
  assert.equal(books[1].aiOnly, true);
  assert.deepEqual(books[1].platforms, []);
  assert.deepEqual(recommendDiscoveryBooks(books, [books[0]], []), []);
  assert.deepEqual(recommendDiscoveryBooks(books, [books[0]], [], 1, [books[2]]).map(book => book.id), ['개미']);
});

test('reviewed serial cover enables serial recommendations without inventing a product link', async () => {
  const { getPublicBookCoverCandidates } = await import('../src/lib/publicBookMetadataSchema.ts');
  const id = '괴담학교에서살아남기';
  const payload = {
    ...sharedDiscoveryPayload,
    books: [['seed', '시작', null, [['series', 'https://books.example/1']], null, [], 9000, 10],
      [id, '괴담학교에서 살아남기', null, [], null, [], null, null]],
    aiSlots: [[4], [4]], aiSecondary: [null, null],
  };
  const books = parseDiscoveryIndex(payload);
  const book = books[1];
  assert.deepEqual(book.platforms, []);
  assert.equal(book.coverPlatform, 'kakao');
  assert.match(book.coverUrl, /web-reader-general\/[a-f0-9]{64}\.webp$/);
  assert.deepEqual(recommendDiscoveryBooks(books, [books[0]], []).map(b => b.id), [id]);
  const metadata = { titleKey: id, platforms: [{ platform: 'novelpia', coverUrl: null }] };
  assert.equal(getPublicBookCoverCandidates(metadata)[0].coverUrl, book.coverUrl);
  payload.books[1][2] = metadata.platforms[0].coverUrl = 'https://example.org/new.jpg';
  payload.books[1][3] = [['novelpia', 'https://example.org/product']];
  const updated = parseDiscoveryIndex(payload)[1];
  assert.equal(updated.coverUrl, 'https://example.org/new.jpg');
  assert.equal(updated.coverPlatform, undefined);
  assert.deepEqual(getPublicBookCoverCandidates(metadata), metadata.platforms);
});

const discoveryUiPayload = {
  ...sharedDiscoveryPayload,
  genres: ['판타지', '공포'],
  books: [...sharedDiscoveryPayload.books,
    ['genre-only', '장르 단독 공포작', null, [['series', 'https://books.example/7']], 1, [], 7000, 50]],
  aiSlots: [...sharedDiscoveryPayload.aiSlots, null],
  aiSecondary: [...sharedDiscoveryPayload.aiSecondary, null],
};

test('guest overview loads discovery index for legacy tagless wishlist books and recommends by AI slots', async () => {
  const { window } = parseHTML('<html><body><div id="root"></div></body></html>');
  const values = new Map();
  const storage = {
    get length() { return values.size; },
    key: (idx) => [...values.keys()][idx] ?? null,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, val) => values.set(key, val),
    removeItem: (key) => values.delete(key),
  };
  window.localStorage = storage;
  window.location = { hash: '#mypage/overview', pathname: '/', search: '' };
  window.history = { state: null, replaceState() {}, pushState() {}, back() {} };
  window.requestAnimationFrame = (cb) => window.setTimeout(cb, 0);
  window.cancelAnimationFrame = window.clearTimeout;
  window.scrollTo = () => {};
  const prevGlobals = {
    window: globalThis.window,
    document: globalThis.document,
    localStorage: globalThis.localStorage,
    fetch: globalThis.fetch,
    IS_REACT_ACT_ENVIRONMENT: globalThis.IS_REACT_ACT_ENVIRONMENT,
  };
  Object.assign(globalThis, {
    window,
    document: window.document,
    localStorage: storage,
    HTMLElement: window.HTMLElement,
    Element: window.Element,
    Node: window.Node,
    Event: window.Event,
    CustomEvent: window.CustomEvent,
    BroadcastChannel: undefined,
    IS_REACT_ACT_ENVIRONMENT: true,
  });

  const owner = 'guest:legacy-wishlist|library:local';
  setWishlistSaved(owner, {
    id: 'legacy-seed',
    title: '예전 무태그 위시작',
    coverUrl: null,
    platforms: [{ id: 'series', label: '네이버 시리즈', url: 'https://series.naver.com/novel/detail.series?productNo=1' }],
    genre: '판타지',
    tags: [],
    popularity: 7000,
    sourceCount: 100,
  }, true, storage);

  let catalogFetched = 0;
  globalThis.fetch = async (url) => {
    if (String(url).startsWith('/catalog/discovery.v1.json')) {
      catalogFetched += 1;
      return Response.json(discoveryUiPayload);
    }
    return Response.json([]);
  };

  const root = createRoot(window.document.querySelector('#root'));
  try {
    await act(async () => root.render(React.createElement(MyPage, {
      ownerKey: owner,
      books: [],
      progress: {},
      bookmarkProgress: {},
      theme: { bg: '', text: '', border: '', secondary: '' },
      themeVariables: {},
      accentColor: 'rose',
      syncHealth: 'healthy',
      quarantinedDocumentCount: 0,
      canRefresh: false,
      refreshing: false,
      lastServerCheckedAt: null,
      showRecommendedBooks: true,
      onShowRecommendedBooksChange() {},
      driveConnected: false,
      onConnect() {},
      onRefresh() {},
      onBack() {},
      onOpenDeviceBook() {},
    })));
    for (let attempt = 0; attempt < 25 && !window.document.querySelector('[aria-label="추천 도서 가로 목록"]'); attempt += 1) {
      await act(async () => { await new Promise((r) => setTimeout(r, 15)); });
    }
    assert.equal(catalogFetched, 1);
    const recRow = window.document.querySelector('[aria-label="추천 도서 가로 목록"]');
    assert.ok(recRow);
    assert.match(recRow.textContent, /AI 슬롯 추천작/);
  } finally {
    await act(async () => root.unmount());
    await closeLocalDB();
    Object.assign(globalThis, prevGlobals);
  }
});

test('MyPage renders unified genre and material filters, deduplicated #공포 autocomplete, accent AI tags first, and collapsible Group 5 results', async () => {
  const { window } = parseHTML('<html><body><div id="root"></div></body></html>');
  const values = new Map();
  const storage = {
    get length() { return values.size; },
    key: (idx) => [...values.keys()][idx] ?? null,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, val) => values.set(key, val),
    removeItem: (key) => values.delete(key),
  };
  window.localStorage = storage;
  window.location = { hash: '#mypage/discover', pathname: '/', search: '' };
  window.history = {
    state: null,
    replaceState() {},
    pushState(_state, _title, url) { window.location.hash = url || ''; },
    back() {},
  };
  window.requestAnimationFrame = (cb) => window.setTimeout(cb, 0);
  window.cancelAnimationFrame = window.clearTimeout;
  window.scrollTo = () => {};
  const prevGlobals = {
    window: globalThis.window,
    document: globalThis.document,
    localStorage: globalThis.localStorage,
    fetch: globalThis.fetch,
    IS_REACT_ACT_ENVIRONMENT: globalThis.IS_REACT_ACT_ENVIRONMENT,
  };
  Object.assign(globalThis, {
    window,
    document: window.document,
    localStorage: storage,
    HTMLElement: window.HTMLElement,
    Element: window.Element,
    Node: window.Node,
    Event: window.Event,
    CustomEvent: window.CustomEvent,
    BroadcastChannel: undefined,
    IS_REACT_ACT_ENVIRONMENT: true,
  });

  globalThis.fetch = async (url) => {
    if (String(url).startsWith('/catalog/discovery.v1.json')) {
      return Response.json(discoveryUiPayload);
    }
    return Response.json([]);
  };

  const root = createRoot(window.document.querySelector('#root'));
  try {
    await act(async () => root.render(React.createElement(MyPage, {
      ownerKey: 'guest:ai-ui-test|library:local',
      books: [],
      progress: {},
      bookmarkProgress: {},
      theme: { bg: '', text: '', border: '', secondary: '' },
      themeVariables: {},
      accentColor: 'rose',
      syncHealth: 'healthy',
      quarantinedDocumentCount: 0,
      canRefresh: false,
      refreshing: false,
      lastServerCheckedAt: null,
      showRecommendedBooks: false,
      onShowRecommendedBooksChange() {},
      driveConnected: false,
      onConnect() {},
      onRefresh() {},
      onBack() {},
      onOpenDeviceBook() {},
    })));
    for (let attempt = 0; attempt < 20 && !window.document.querySelector('article'); attempt += 1) {
      await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    }

    const toggleFilters = () => [...window.document.querySelectorAll('button')].find(b => b.textContent === '필터').click();
    await act(async () => toggleFilters());
    const genre = window.document.querySelector('button[aria-label="도서 장르 필터"]');
    const materials = window.document.querySelector('button[aria-label="도서 소재 필터"]');
    const options = () => [...window.document.querySelectorAll('[role="option"]')];
    const searchFilter = async value => {
      const field = window.document.querySelector('input[role="combobox"]');
      const props = Object.keys(field).find(k => k.startsWith('__reactProps$'));
      await act(async () => field[props].onChange({ target: { value } }));
    };
    await act(async () => genre.click());
    assert.equal(options().length, 0);
    await searchFilter('호러');
    assert.equal(options().filter(o => o.textContent === '공포').length, 1);
    assert.ok(!options().some(o => o.textContent === '복수'));
    await act(async () => materials.click());
    await searchFilter('회귀');
    assert.ok(options().some(o => o.textContent === '회귀'));
    assert.ok(!options().some(o => o.textContent === '복수'));
    await act(async () => materials.click());

    // Show only primary tags until the user searches or expands.
    const firstRow = window.document.querySelector('article');
    const rowTags = [...firstRow.querySelectorAll('p span')].map((el) => ({
      text: el.textContent.trim(),
      isAi: el.getAttribute('data-ai-tag') === 'true',
      accent: el.className.includes('text-accent-500'),
    }));
    assert.deepEqual(rowTags, [
      { text: '#공포', isAi: true, accent: true },
      { text: '#오컬트·괴담물', isAi: true, accent: true },
    ]);

    // Typing #공 before selecting shows single #공포 suggestion (never #공포(ai)) with visible integrated count (4, excluding Group 5)
    // and typing alias #호러 also surfaces #공포 without a duplicate #호러 suggestion.
    const input = window.document.querySelector('input[aria-label="도서 제목, 작가 또는 태그 검색"]');
    const setSearchInput = async (value) => {
      await act(async () => {
        const propsKey = Object.keys(input).find((k) => k.startsWith('__reactProps$'));
        input[propsKey].onChange({ target: { value } });
      });
    };
    const resultTitles = () => [...window.document.querySelectorAll('article h3')].map((title) => title.textContent);
    await setSearchInput('#공포');
    const typedTitles = resultTitles();
    await setSearchInput('#호러');
    assert.deepEqual(resultTitles(), typedTitles);
    for (let attempt = 0; attempt < 20 && !window.document.querySelector('[aria-label="태그 자동완성"]'); attempt += 1) {
      await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    }
    const aliasButtons = [...window.document.querySelectorAll('[aria-label="태그 자동완성"] button')]
      .map((btn) => btn.textContent.trim());
    assert.deepEqual(aliasButtons, ['#공포 4권']);

    await setSearchInput('#공');
    for (let attempt = 0; attempt < 20 && !window.document.querySelector('[aria-label="태그 자동완성"]'); attempt += 1) {
      await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    }
    const suggestionButtons = [...window.document.querySelectorAll('[aria-label="태그 자동완성"] button')]
      .map((btn) => btn.textContent.trim());
    assert.deepEqual(suggestionButtons.filter((t) => t.startsWith('#공포 ')), ['#공포 4권']);
    assert.equal(suggestionButtons.some((t) => t.includes('(ai)')), false);

    await setSearchInput('');
    await act(async () => { await new Promise((r) => setTimeout(r, 15)); });

    // Selecting #공포 from the genre filter triggers unified search and collapses Group 5 demoted book
    await act(async () => genre.click());
    await searchFilter('공포');
    await act(async () => options().find(o => o.textContent === '공포').click());
    for (let attempt = 0; attempt < 20 && !window.document.querySelector('[data-demoted-results-toggle="true"]'); attempt += 1) {
      await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    }

    assert.deepEqual(resultTitles(), typedTitles);
    assert.deepEqual(resultTitles(), ['완전 일치 공포작', 'AI 단독 공포작', '플랫폼 단독 공포작', '장르 단독 공포작']);
    const sort = window.document.querySelector('select[aria-label="도서 정렬"]');
    await act(async () => {
      const selectPropsKey = Object.keys(sort).find((k) => k.startsWith('__reactProps$'));
      sort[selectPropsKey].onChange({ currentTarget: { value: 'views' } });
    });
    assert.deepEqual(resultTitles(), ['AI 단독 공포작', '플랫폼 단독 공포작', '완전 일치 공포작', '장르 단독 공포작']);
    assert.equal(window.document.querySelector('article p span').textContent.trim(), '#공포');
    const toggle = window.document.querySelector('[data-demoted-results-toggle="true"]');
    assert.ok(toggle);
    assert.equal(toggle.getAttribute('aria-expanded'), 'false');
    assert.match(toggle.textContent, /1권 보기/);

    await act(async () => toggle.dispatchEvent(new window.Event('click', { bubbles: true })));
    assert.equal(toggle.getAttribute('aria-expanded'), 'true');
    assert.equal(window.document.querySelectorAll('article').length, 5);

    assert.equal(window.document.querySelector('[aria-label="태그 제외 모드"]'), null);
    await act(async () => window.document.querySelector('button[aria-label="#공포 제거"]').click());
    assert.equal(resultTitles().length, discoveryUiPayload.books.length);

    // Changing search collapses Group 5 again
    await setSearchInput('완전');
    await act(async () => { await new Promise((r) => setTimeout(r, 15)); });
    assert.equal(window.document.querySelector('[data-demoted-results-toggle="true"]'), null);

    // Clicking into BookDetail shows unified AI-first accent tags with #호러 deduplicated
    const detailLink = window.document.querySelector('article a');
    await act(async () => detailLink.dispatchEvent(new window.Event('click', { bubbles: true, cancelable: true })));
    await act(async () => { await new Promise((r) => setTimeout(r, 15)); });
    const expand = [...window.document.querySelectorAll('button')].find(button => button.textContent.includes('태그 2개 더보기'));
    assert.ok(expand);
    assert.equal(expand.getAttribute('aria-expanded'), 'false');
    await act(async () => expand.click());
    assert.equal(expand.getAttribute('aria-expanded'), 'true');
    const detailTagButtons = [...window.document.querySelectorAll('main ul li button')].map((btn) => ({
      text: btn.textContent.trim(),
      isAi: btn.getAttribute('data-ai-tag') === 'true',
      accent: btn.className.split(/\s+/).includes('text-accent-500'),
    }));
    assert.deepEqual(detailTagButtons, [
      { text: '#공포', isAi: true, accent: true },
      { text: '#오컬트·괴담물', isAi: true, accent: true },
      { text: '#크툴루', isAi: true, accent: true },
      { text: '#괴담', isAi: false, accent: true },
    ]);
  } finally {
    await act(async () => root.unmount());
    await closeLocalDB();
    Object.assign(globalThis, prevGlobals);
  }
});

test('both tiers satisfy AND search, while general recommendations require a non-secondary pair', () => {
  const books = parseDiscoveryIndex({
    ...sharedDiscoveryPayload,
    aiSlots: [[3], [3], [4], [6], [2], []],
    aiSecondary: [[6], null, [3], null, [6], [6]],
  });
  const [seed, direct, partial, material, bothSecondary, onlySecondary] = books;
  const criteria = buildSlotTagSearch(graph, slots, { selectedTags: ['공포', '크툴루'] });
  assert.ok(rankBookSlotTagSearch([], seed.aiSlots, slots, criteria));
  assert.equal(rankBookSlotTagSearch([], direct.aiSlots, slots, criteria), undefined);
  for (const recommendations of [
    recommendDiscoveryBooks(books, [seed], []),
    getRelatedDiscoveryBooks(books, seed),
  ]) {
    const ids = recommendations.map(book => book.id);
    assert.ok(ids.includes(material.id));
    assert.ok(ids.includes(partial.id) && ids.indexOf(direct.id) < ids.indexOf(partial.id));
    assert.ok(!ids.includes(bothSecondary.id) && !ids.includes(onlySecondary.id));
  }
  const materials = getMaterialDiscoveryBooks(books, seed, []).books;
  assert.ok(materials.includes(onlySecondary));
  assert.ok(materials.indexOf(material) < materials.indexOf(onlySecondary));
});


test('isolates invalid rows and withholds conflicting tags on a shared URL', () => {
  const rows = parseDiscoveryIndex({
    schemaVersion: 1, generation: 'mixed', genres: [], tags: [], tagSlots: publishedSlots,
    books: ['a', 'b', 'c', 'd', 'e', 'f'].map(id => [
      id, id, null, [['series', 'https://books.example/' + (id === 'b' ? 'a' : id)]], null, [], null, null,
    ]),
    aiSlots: [[0], [1], [0, 1], [3], [3], ['length']], aiSecondary: [null, null, null, [3], [4], null],
  });
  assert.equal(rows[2].aiSlots, undefined);
  assert.equal(rows[3].aiSlots, undefined);
  assert.deepEqual(rows[4].aiSlots, [3, 4]);
  assert.equal(rows[5].aiSlots, undefined);
  const grouped = getGroupedBookDiscovery(rows);
  assert.equal(grouped.byId.get('a').aiSlots, undefined);
  assert.equal(grouped.byId.get('b').aiSlots, undefined);
  assert.deepEqual(grouped.byId.get('e').aiSecondary, [4]);
});
