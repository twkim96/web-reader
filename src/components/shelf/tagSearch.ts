import type { PublicBookCatalogSnapshot, PublicBookCatalogTag } from '../../lib/publicBookCatalogSchema.ts';
import { tagKey } from '../../lib/discoveryTagGraph.ts';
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

export const searchPublicBookCatalogTags = (
  tags: Iterable<PublicBookCatalogTag>,
  rawQuery: string,
  limit = 8,
) => {
  const query = normalizeShelfTagQuery(rawQuery);
  const isInitialQuery = isHangulInitialQuery(query);
  return [...tags]
    .flatMap((tag) => {
      const label = normalizeShelfTagQuery(tag.label);
      const matches = isInitialQuery ? getHangulInitials(label).startsWith(query) : label.includes(query);
      if (!matches) return [];
      return [{ tag, rank: isInitialQuery ? 0 : rankTag(label, query) }];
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
};

type CachedUnifiedTagEntry = {
  suggestion: ShelfUnifiedTagSuggestion;
  normalizedLabel: string;
  initials: string;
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

  const byKey = new Map<string, ShelfUnifiedTagSuggestion>();
  if (catalog.tagSlots) {
    for (const value of catalog.tagSlots.searchableValues) {
      const k = tagKey(value.label);
      byKey.set(k, {
        id: `ai:${value.id}`,
        label: value.label,
        titleCount: 0,
        shelfTitleCount: aiSlotCountById.get(value.id) ?? 0,
        aiSlotId: value.id,
      });
    }
  }
  for (const tag of catalog.tags.values()) {
    const shelfCount = platformTagCountById.get(tag.id) ?? 0;
    const k = tagKey(tag.label);
    const item = byKey.get(k);
    if (item) {
      item.titleCount = Math.max(item.titleCount, tag.titleCount);
      // Selection applies aiSlotId when present, so keep shelfTitleCount aligned with matchesShelfAiSlot.
      item.tagId = tag.id;
    } else {
      byKey.set(k, {
        id: tag.id,
        label: tag.label,
        titleCount: tag.titleCount,
        shelfTitleCount: shelfCount,
        tagId: tag.id,
      });
    }
  }

  const entries: CachedUnifiedTagEntry[] = [...byKey.values()].map((suggestion) => {
    const normalizedLabel = normalizeShelfTagQuery(suggestion.label);
    return {
      suggestion,
      normalizedLabel,
      initials: getHangulInitials(normalizedLabel),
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
    if (query) {
      const isMatch = isInitialQuery
        ? entry.initials.startsWith(query)
        : entry.normalizedLabel.includes(query);
      if (!isMatch) continue;
    }
    matched.push({
      entry,
      rank: isInitialQuery ? 0 : rankTag(entry.normalizedLabel, query),
    });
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
