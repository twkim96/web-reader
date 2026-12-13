import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

import {
  loadPublicBookCatalogDelta,
  mergePublicBookCatalogDelta,
  parsePublicBookCatalogDeltaManifest,
  parsePublicBookCatalogDeltaShard,
} from '../src/lib/publicBookCatalogDelta.ts';
import { stablePublicBookCatalogJson } from '../src/lib/publicBookCatalogSchema.ts';

const generation = 'abcdef0123456789abcd';
const documents = Array.from({ length: 16 }, (_, shard) => `${generation}_delta_${shard.toString(16)}`);
const alias = `a${'0'.repeat(63)}`;
const shard = { schemaVersion: 1, generation, kind: 'delta', shard: 10, entries: {
  [alias]: { k: 'b'.repeat(64), q: '새 작품', p: 6, g: '현대판타지', t: ['성장', '회귀'], c: [null, 300, 100] },
} };
const emptyShard = (index) => ({ schemaVersion: 1, generation, kind: 'delta', shard: index, entries: {} });
const checksum = (value) => createHash('sha256').update(stablePublicBookCatalogJson(value)).digest('hex');
const manifest = {
  schemaVersion: 1, generation, publishedAt: '2026-08-17T00:00:00Z', documents, recordCount: 1,
  checksums: Object.fromEntries(documents.map((id, index) => [id, checksum(index === 10 ? shard : emptyShard(index))])),
};

test('validates immutable delta manifest and alias shard', () => {
  const parsed = parsePublicBookCatalogDeltaManifest(manifest);
  assert.ok(parsed);
  assert.equal(parsePublicBookCatalogDeltaShard(shard, parsed, 10)?.get(alias)?.genre, '현대판타지');
  assert.equal(parsePublicBookCatalogDeltaManifest({ ...manifest, recordCount: -1 }), null);
});

test('delta fills an incomplete base alias, augments dictionaries, and recomputes popularity', () => {
  const base = {
    manifest: { generation: 'base' },
    aliases: new Map([[alias, 0], ['c'.repeat(64), 1]]),
    records: new Map([
      [0, { id: 0, platformMask: 1, canonicalGenreId: null, tagIds: [], popularityScore: null, sourceRanks: [null, null, null], sourceCounts: [null, null, null] }],
      [1, { id: 1, platformMask: 2, canonicalGenreId: 0, tagIds: [1], popularityScore: 5000, sourceRanks: [null, 5000, null], sourceCounts: [null, 200, null] }],
    ]),
    tags: new Map([[0, { id: 0, label: '옛태그', titleCount: 0 }], [1, { id: 1, label: '성장', titleCount: 1 }]]),
    genres: new Map([[0, '판타지']]),
    popularTags: [],
  };
  const merged = mergePublicBookCatalogDelta(base, { manifest: { generation }, entries: new Map([[alias, {
    canonicalKey: 'b'.repeat(64), queryTitle: '새 작품', platformMask: 6, genre: '현대판타지', tags: ['성장', '회귀'], sourceCounts: [null, 300, 100],
  }]]) });
  const nextId = merged.aliases.get(alias);
  assert.notEqual(nextId, 0);
  assert.deepEqual(merged.records.get(nextId).sourceCounts, [null, 300, 100]);
  assert.equal([...merged.tags.values()].find(({ label }) => label === '옛태그').titleCount, 0);
  assert.equal([...merged.tags.values()].find(({ label }) => label === '성장').titleCount, 2);
  assert.deepEqual(merged.popularTags.map(({ label }) => label), ['성장', '회귀']);
  assert.equal(merged.deltaGeneration, generation);
});

test('a refreshed base record wins over a stale request delta for the same alias', () => {
  const baseRecord = { id: 0, platformMask: 3, canonicalGenreId: 0, tagIds: [0], popularityScore: 5000, sourceRanks: [5000, 5000, null], sourceCounts: [500, 600, null] };
  const base = {
    manifest: { generation: 'refreshed-base' },
    aliases: new Map([[alias, 0]]),
    records: new Map([[0, baseRecord]]),
    tags: new Map([[0, { id: 0, label: '정기갱신', titleCount: 1 }]]),
    genres: new Map([[0, '판타지']]),
    popularTags: [{ id: 0, label: '정기갱신', titleCount: 1 }],
  };
  const merged = mergePublicBookCatalogDelta(base, { manifest: { generation }, entries: new Map([[alias, {
    canonicalKey: 'b'.repeat(64), queryTitle: '이전 요청', platformMask: 2, genre: null, tags: [], sourceCounts: [null, 300, null],
  }]]) });
  assert.equal(merged.aliases.get(alias), 0);
  assert.deepEqual(merged.records.get(0), baseRecord);
  assert.deepEqual(merged.popularTags.map(({ label }) => label), ['정기갱신']);
  assert.equal(merged.deltaGeneration, generation);
});


test('a bookstore match with no view metrics survives a web novel request for the same alias', () => {
  const general = { id: 0, platformMask: 8, canonicalGenreId: null, tagIds: [], aiSlotIds: [1], sourceCounts: [null, null, null] };
  const base = { aliases: new Map([[alias, 0]]), records: new Map([[0, general]]), tags: new Map(), genres: new Map() };
  const delta = { canonicalKey: 'b'.repeat(64), platformMask: 2, genre: null, tags: [], sourceCounts: [null, 30, null] };
  const merged = mergePublicBookCatalogDelta(base, { manifest: { generation }, entries: new Map([[alias, delta]]) });
  assert.deepEqual(merged.records.get(merged.aliases.get(alias)), general);
});

test('unchanged verified delta manifest reuses parsed shards; changed checksum does not', async () => {
  const shards = new Map(documents.map((id, index) => [id, index === 10 ? shard : emptyShard(index)]));
  let reads = 0;
  let current = manifest;
  const snap = (data) => ({ exists: () => data !== undefined, data: () => data });
  const api = {
    getFromServer: async (id) => snap(id === 'manifest' ? current : shards.get(id)),
    getFromCache: async (id) => { reads++; return snap(shards.get(id)); },
  };
  const first = await loadPublicBookCatalogDelta(api);
  assert.equal(reads, 16);
  assert.equal(await loadPublicBookCatalogDelta(api, first), first);
  assert.equal(reads, 16);
  current = { ...manifest, recordCount: 2 };
  await assert.rejects(loadPublicBookCatalogDelta(api, first), /record count mismatch/);
  assert.equal(reads, 32);
});

test('delta preserves base aiSlotIds when augmenting missing platform metadata', () => {
  const base = {
    manifest: { generation: 'base' },
    aliases: new Map([[alias, 0]]),
    records: new Map([
      [0, { id: 0, platformMask: 1, canonicalGenreId: null, tagIds: [], aiSlotIds: [2, 3], aiSecondary: [3], popularityScore: null, sourceRanks: [null, null, null], sourceCounts: [null, null, null] }],
    ]),
    tags: new Map(),
    genres: new Map(),
    popularTags: [],
  };
  const merged = mergePublicBookCatalogDelta(base, {
    manifest: { generation },
    entries: new Map([[alias, {
      canonicalKey: 'b'.repeat(64), queryTitle: '새 작품', platformMask: 6, genre: '현대판타지', tags: ['성장'], sourceCounts: [null, 300, 100],
    }]]),
  });
  const nextId = merged.aliases.get(alias);
  assert.deepEqual(merged.records.get(nextId)?.aiSlotIds, [2, 3]);
  assert.deepEqual(merged.records.get(nextId)?.aiSecondary, [3]);
});
