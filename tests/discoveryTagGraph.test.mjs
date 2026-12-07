import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EMPTY_TAG_GRAPH, conceptTagKey, expandDiscoveryTag, parseDiscoveryTagGraph, searchedTagTier, tagKey,
  tagSearchTier, tagTierGroup,
} from '../src/lib/discoveryTagGraph.ts';
import { getDiscoveryTagGraph, getGroupedBookDiscovery, parseDiscoveryIndex } from '../src/lib/bookDiscovery.ts';

// Compact form written by scripts/public_book_discovery.py (tier 2 narrower, 3 related).
const published = {
  version: 'v1',
  synonymWeight: 0.95,
  concepts: [
    ['공포', ['호러'], [[1, 2, 0.8], [2, 3, 0.55]]],
    ['괴담', ['괴담물'], [[3, 3, 0.6]]],
    ['퇴마', ['퇴마물'], []],
    ['도시전설', [], []],
  ],
};
const graph = parseDiscoveryTagGraph(published);
const search = (selected, extra = {}) => ({ selected: selected.map((tag) => expandDiscoveryTag(graph, tag)), ...extra });

test('tag keys match file_check: NFKC, case, spacing and a leading # are ignored', () => {
  assert.equal(tagKey(' #E 스포츠 '), 'e스포츠');
  assert.equal(conceptTagKey(graph, '괴담물'), '괴담');
  assert.equal(conceptTagKey(graph, '먼치킨'), '먼치킨');
  // A byte-order mark and the information separators JS counts as spaces are ignored too.
  assert.equal(tagKey('\ufeff공\u001f포'), '공포');
});

test('a tag expands to synonyms and one-hop relations but never chains', () => {
  const terms = expandDiscoveryTag(graph, '#공포');
  assert.deepEqual(terms.get('공포'), { tier: 0, weight: 1 });
  assert.deepEqual(terms.get('호러'), { tier: 1, weight: 0.95 });
  assert.deepEqual(terms.get('괴담물'), { tier: 2, weight: 0.8 });
  assert.deepEqual(terms.get('퇴마물'), { tier: 3, weight: 0.55 });
  assert.equal(terms.has('도시전설'), false);
  // An alias query is exact for itself and reaches its concept as a synonym.
  assert.equal(expandDiscoveryTag(graph, '호러').get('공포').tier, 1);
  // Without a dictionary only the exact tag matches.
  assert.deepEqual([...expandDiscoveryTag(EMPTY_TAG_GRAPH, '공포').keys()], ['공포']);
});

test('the loosest selected chip decides a book tier and unmatched books drop out', () => {
  assert.equal(tagSearchTier(['호러'], search(['공포'])), 1);
  assert.equal(tagSearchTier(['괴담', '퇴마'], search(['공포'])), 2);
  assert.equal(tagSearchTier(['공포', '퇴마'], search(['공포', '퇴마'])), 0);
  assert.equal(tagSearchTier(['괴담', '퇴마'], search(['공포', '퇴마'])), 2);
  assert.equal(tagSearchTier(['괴담'], search(['공포', '퇴마'])), undefined);
  assert.equal(tagSearchTier(['판타지'], search(['공포'])), undefined);
  assert.equal(tagSearchTier(['판타지'], search([])), 0);
});

test('a typed #query ranks dictionary matches by their tier and substring matches by its completeness', () => {
  // While the query is still a prefix, substring matches are what the user is typing toward.
  const prefix = { typedLabels: new Set(['공포게임']), typed: expandDiscoveryTag(graph, '공포') };
  assert.equal(tagSearchTier(['공포게임'], search([], prefix)), 0);
  assert.equal(tagSearchTier(['퇴마물'], search([], prefix)), 3);
  assert.equal(tagSearchTier(['판타지'], search([], prefix)), undefined);
  // A complete query ranks like its chip: substring-only tags fall to the narrower group,
  // and a tag the dictionary knows keeps its dictionary tier even when it also contains the text.
  const complete = { ...prefix, typedLabels: new Set(['공포게임', '공포', '호러']), typedLabelTier: 2 };
  assert.equal(tagSearchTier(['공포게임'], search([], complete)), 2);
  assert.equal(tagSearchTier(['공포'], search([], complete)), 0);
  assert.equal(tagSearchTier(['호러'], search([], complete)), 1);
  assert.equal(tagSearchTier(['공포게임', '호러'], search([], complete)), 1);
});

test('exact and synonym matches sort as one group, as the list shows them', () => {
  assert.deepEqual([0, 1, 2, 3].map(tagTierGroup), [0, 0, 2, 3]);
});

test('preview tags rank by the tier they matched, and a bare # highlights nothing', () => {
  const typed = { typed: expandDiscoveryTag(graph, '공포') };
  assert.equal(searchedTagTier('호러', search([], typed)), 1);
  assert.equal(searchedTagTier('퇴마물', search([], typed)), 3);
  assert.equal(searchedTagTier('판타지', search([], typed)), undefined);
  assert.equal(searchedTagTier('판타지', search([], { typedLabels: new Set(['판타지']) })), undefined);
  assert.equal(searchedTagTier('괴담', search(['퇴마'], typed)), 2);
  assert.equal(searchedTagTier('퇴마', search(['퇴마'], typed)), 0);
});

test('malformed dictionaries are refused', () => {
  const broken = [
    { ...published, version: '' },
    { ...published, version: '  ' },
    { ...published, synonymWeight: 0 },
    { ...published, concepts: [['공포', ['호러'], []], ['호러', [], []]] },
    { ...published, concepts: [['공포', [], [[0, 2, 0.5]]]] },
    { ...published, concepts: [['공포', [], [[5, 2, 0.5]]]] },
    { ...published, concepts: [['공포', [], []], ['괴담', [], [[0, 1, 0.5]]]] },
    { ...published, concepts: [['공포', [], []], ['괴담', [], [[0, 2, 1]]]] },
    { ...published, concepts: [['공포', [], [[1, 2, 0.5], [1, 3, 0.4]]], ['괴담', [], []]] },
  ];
  for (const value of broken) assert.throws(() => parseDiscoveryTagGraph(value), /tag graph/);
});

test('the discovery index carries its dictionary to grouping, and a missing or broken one falls back', () => {
  const index = {
    schemaVersion: 1, generation: 'g', genres: ['판타지'], tags: ['호러'],
    books: [['a', 'A', null, [['series', 'https://books.example/a']], 0, [0], 9000, null]],
  };
  const rows = parseDiscoveryIndex({ ...index, tagGraph: published });
  assert.equal(getDiscoveryTagGraph(rows).version, 'v1');
  const grouped = getGroupedBookDiscovery(rows);
  assert.equal(grouped.tagGraph.version, 'v1');
  // A reader that only gets the grouped list still finds the dictionary on it.
  assert.equal(getDiscoveryTagGraph(grouped.books).version, 'v1');
  const plain = getDiscoveryTagGraph(parseDiscoveryIndex(index));
  assert.equal(plain.version, null);
  assert.equal(plain.concepts.length, 0);
  // A malformed dictionary only costs the expansion, not the index.
  const warn = console.warn;
  const warnings = [];
  console.warn = (...args) => warnings.push(args);
  try {
    const broken = parseDiscoveryIndex({ ...index, tagGraph: { ...published, version: '' } });
    assert.equal(broken.length, 1);
    assert.equal(getDiscoveryTagGraph(broken).concepts.length, 0);
  } finally {
    console.warn = warn;
  }
  assert.equal(warnings.length, 1);
});
