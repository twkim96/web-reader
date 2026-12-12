import type { PublicBookCatalogSnapshot, PublicBookCatalogTag } from '../../lib/publicBookCatalogSchema.ts';
import { conceptTagKey, EMPTY_TAG_GRAPH, tagKey } from '../../lib/discoveryTagGraph.ts';
import {
  buildSingleConceptSlotMap,
  type SearchableCatalogTag,
} from '../../lib/discoveryTagSlots.ts';
import { getHangulInitials, isHangulInitialQuery, normalizeHangulSearchText } from '../../lib/hangulSearch.ts';
import type { PreparedShelfBook } from './bookUtils.ts';
import {
  getShelfAiSlotCountsById,
  getShelfPlatformTagCountsById,
  getShelfTagTitleCounts,
  type ShelfPopularTag,
} from './filterTags.ts';

export const normalizeShelfTagQuery = normalizeHangulSearchText;

const rankTag = (label: string, query: string) => {
  if (!query || label === query) return 0;
  if (label.startsWith(query)) return 1;
  return 2;
};

const rankTextMatch = (
  normalizedLabel: string,
  labelInitials: string,
  normalizedAliases: readonly string[],
  aliasInitials: readonly string[],
  query: string,
  isInitialQuery: boolean,
): number | null => {
  if (!query) return 0;
  if (isInitialQuery) {
    if (labelInitials.startsWith(query)) return 0;
    if (aliasInitials.some((initials) => initials.startsWith(query))) return 1;
    return null;
  }
  if (normalizedLabel === query) return 0;
  if (normalizedLabel.startsWith(query) || normalizedAliases.some((alias) => alias === query)) return 1;
  if (normalizedLabel.includes(query) || normalizedAliases.some((alias) => alias.startsWith(query))) return 2;
  if (normalizedAliases.some((alias) => alias.includes(query))) return 3;
  return null;
};

export const searchPublicBookCatalogTags = <T extends SearchableCatalogTag>(
  tags: Iterable<T>,
  rawQuery: string,
  limit = 8,
): T[] => {
  const query = normalizeShelfTagQuery(rawQuery);
  const isInitialQuery = isHangulInitialQuery(query);
  return [...tags]
    .flatMap((tag) => {
      const label = normalizeShelfTagQuery(tag.label);
      const aliases = tag.aliases?.map(normalizeShelfTagQuery) ?? [];
      const rank = rankTextMatch(
        label,
        isInitialQuery ? getHangulInitials(label) : '',
        aliases,
        isInitialQuery ? aliases.map(getHangulInitials) : [],
        query,
        isInitialQuery,
      );
      if (rank === null) return [];
      return [{ tag, rank }];
    })
    .sort((left, right) => (
      left.rank - right.rank
      || right.tag.titleCount - left.tag.titleCount
      || left.tag.label.localeCompare(right.tag.label, 'ko-KR')
      || left.tag.id - right.tag.id
    ))
    .slice(0, Math.max(0, limit))
    .map(({ tag }) => tag);
};

export const searchShelfCatalogTags = (
  books: readonly PreparedShelfBook[],
  tags: Iterable<PublicBookCatalogTag>,
  rawQuery: string,
  limit = 8,
): ShelfPopularTag[] => {
  const query = normalizeShelfTagQuery(rawQuery);
  const shelfCounts = getShelfTagTitleCounts(books);

  return [...tags]
    .filter((tag) => !query || normalizeShelfTagQuery(tag.label).includes(query))
    .map((tag) => ({ ...tag, shelfTitleCount: shelfCounts.get(tag.id) ?? 0 }))
    .sort((left, right) => (
      rankTag(normalizeShelfTagQuery(left.label), query) - rankTag(normalizeShelfTagQuery(right.label), query)
      || Number(right.shelfTitleCount > 0) - Number(left.shelfTitleCount > 0)
      || right.shelfTitleCount - left.shelfTitleCount
      || right.titleCount - left.titleCount
      || left.label.localeCompare(right.label, 'ko-KR')
      || left.id - right.id
    ))
    .slice(0, Math.max(0, limit));
};

export type ShelfUnifiedTagSuggestion = {
  id: number | string;
  label: string;
  titleCount: number;
  shelfTitleCount: number;
  tagId?: number;
  aiSlotId?: number;
  aliases?: readonly string[];
};

type CachedUnifiedTagEntry = {
  suggestion: ShelfUnifiedTagSuggestion;
  normalizedLabel: string;
  initials: string;
  normalizedAliases: readonly string[];
  aliasInitials: readonly string[];
};

const unifiedTagCache = new WeakMap<
  readonly PreparedShelfBook[],
  WeakMap<PublicBookCatalogSnapshot, readonly CachedUnifiedTagEntry[]>
>();

function getUnifiedTagEntries(
  books: readonly PreparedShelfBook[],
  catalog: PublicBookCatalogSnapshot,
): readonly CachedUnifiedTagEntry[] {
  let byCatalog = unifiedTagCache.get(books);
  if (!byCatalog) {
    byCatalog = new WeakMap();
    unifiedTagCache.set(books, byCatalog);
  }
  const existing = byCatalog.get(catalog);
  if (existing) return existing;

  const platformTagCountById = getShelfPlatformTagCountsById(books, catalog);
  const aiSlotCountById = getShelfAiSlotCountsById(books, catalog);
  const graph = catalog.tagGraph ?? EMPTY_TAG_GRAPH;
  const slots = catalog.tagSlots;
  const hasConcepts = graph.concepts.length > 0;
  const singleConceptSlotMap = slots ? buildSingleConceptSlotMap(graph, slots) : new Map();

  type MutableEntry = ShelfUnifiedTagSuggestion & { aliasMap: Map<string, string> };
  const byKey = new Map<string, MutableEntry>();
  const getConcept = (key: string) => {
    const idx = graph.conceptByKey.get(key);
    return idx === undefined ? undefined : graph.concepts[idx];
  };
  const addAlias = (entry: MutableEntry, rawLabel: string, overwrite = false) => {
    const k = tagKey(rawLabel);
    if (!k || k === tagKey(entry.label)) return;
    if (overwrite || !entry.aliasMap.has(k)) entry.aliasMap.set(k, rawLabel);
  };

  if (slots) {
    for (const value of slots.searchableValues) {
      const k = tagKey(value.label);
      const bucketKey = singleConceptSlotMap.has(k) ? `ai:${value.id}` : `key:${k}`;
      const entry: MutableEntry = {
        id: `ai:${value.id}`,
        label: value.label,
        titleCount: 0,
        shelfTitleCount: aiSlotCountById.get(value.id) ?? 0,
        aiSlotId: value.id,
        aliasMap: new Map(),
      };
      if (singleConceptSlotMap.get(k)?.id === value.id) {
        for (const sk of value.searchKeys) {
          addAlias(entry, sk);
          if (hasConcepts) {
            const concept = getConcept(conceptTagKey(graph, sk));
            if (concept) {
              addAlias(entry, concept.label);
              for (const aliasKey of concept.keys) addAlias(entry, aliasKey);
            }
          }
        }
      }
      byKey.set(bucketKey, entry);
    }
  }
  for (const tag of catalog.tags.values()) {
    const k = tagKey(tag.label);
    const ck = hasConcepts ? conceptTagKey(graph, tag.label) : k;
    const singleSlot = singleConceptSlotMap.get(k) ?? singleConceptSlotMap.get(ck);
    if (singleSlot) {
      const entry = byKey.get(`ai:${singleSlot.id}`);
      if (entry) {
        entry.titleCount = Math.max(entry.titleCount, tag.titleCount);
        if (tagKey(tag.label) === tagKey(entry.label) || entry.tagId === undefined) {
          entry.tagId = tag.id;
        }
        addAlias(entry, tag.label, true);
        continue;
      }
    }

    const aiExact = byKey.get(`key:${k}`);
    if (aiExact) {
      aiExact.titleCount = Math.max(aiExact.titleCount, tag.titleCount);
      // Selection applies aiSlotId when present, so keep shelfTitleCount aligned with matchesShelfAiSlot.
      aiExact.tagId = tag.id;
      continue;
    }

    const concept = hasConcepts ? getConcept(k) : undefined;
    const bucketKey = concept ? `concept:${concept.keys[0]}` : `key:${k}`;
    const existingEntry = byKey.get(bucketKey);
    const shelfCount = platformTagCountById.get(tag.id) ?? 0;
    if (existingEntry) {
      existingEntry.titleCount = Math.max(existingEntry.titleCount, tag.titleCount);
      existingEntry.shelfTitleCount = Math.max(existingEntry.shelfTitleCount, shelfCount);
      if (concept && tagKey(tag.label) === concept.keys[0]) {
        addAlias(existingEntry, existingEntry.label, true);
        existingEntry.label = tag.label;
        existingEntry.tagId = tag.id;
        existingEntry.id = tag.id;
      } else {
        addAlias(existingEntry, tag.label, true);
      }
    } else {
      const canonicalLabel = concept?.label ?? tag.label;
      const entry: MutableEntry = {
        id: tag.id,
        label: canonicalLabel,
        titleCount: tag.titleCount,
        shelfTitleCount: shelfCount,
        tagId: tag.id,
        aliasMap: new Map(),
      };
      addAlias(entry, tag.label, true);
      if (concept) {
        for (const aliasKey of concept.keys) addAlias(entry, aliasKey);
      }
      byKey.set(bucketKey, entry);
    }
  }

  const entries: CachedUnifiedTagEntry[] = [...byKey.values()].map(({ aliasMap, ...rest }) => {
    const aliases = [...aliasMap.values()];
    const suggestion: ShelfUnifiedTagSuggestion = aliases.length > 0 ? { ...rest, aliases } : rest;
    const normalizedLabel = normalizeShelfTagQuery(suggestion.label);
    const normalizedAliases = aliases.map(normalizeShelfTagQuery);
    return {
      suggestion,
      normalizedLabel,
      initials: getHangulInitials(normalizedLabel),
      normalizedAliases,
      aliasInitials: normalizedAliases.map(getHangulInitials),
    };
  });
  byCatalog.set(catalog, entries);
  return entries;
}

export const searchShelfUnifiedTags = (
  books: readonly PreparedShelfBook[],
  catalog: PublicBookCatalogSnapshot | null,
  rawQuery: string,
  limit = 8,
): ShelfUnifiedTagSuggestion[] => {
  if (!catalog) return [];
  const query = normalizeShelfTagQuery(rawQuery);
  const isInitialQuery = isHangulInitialQuery(query);
  const entries = getUnifiedTagEntries(books, catalog);

  const matched: Array<{ entry: CachedUnifiedTagEntry; rank: number }> = [];
  for (const entry of entries) {
    const rank = rankTextMatch(
      entry.normalizedLabel,
      entry.initials,
      entry.normalizedAliases,
      entry.aliasInitials,
      query,
      isInitialQuery,
    );
    if (rank === null) continue;
    matched.push({ entry, rank });
  }

  matched.sort((left, right) => (
    left.rank - right.rank
    || Number(right.entry.suggestion.shelfTitleCount > 0) - Number(left.entry.suggestion.shelfTitleCount > 0)
    || right.entry.suggestion.shelfTitleCount - left.entry.suggestion.shelfTitleCount
    || Number(right.entry.suggestion.aiSlotId !== undefined) - Number(left.entry.suggestion.aiSlotId !== undefined)
    || right.entry.suggestion.titleCount - left.entry.suggestion.titleCount
    || left.entry.suggestion.label.localeCompare(right.entry.suggestion.label, 'ko-KR')
  ));

  return matched.slice(0, Math.max(0, limit)).map(({ entry }) => entry.suggestion);
};
