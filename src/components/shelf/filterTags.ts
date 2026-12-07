import type { PublicBookCatalogSnapshot, PublicBookCatalogTag } from '../../lib/publicBookCatalogSchema.ts';
import { conceptTagKey, EMPTY_TAG_GRAPH, tagKey } from '../../lib/discoveryTagGraph.ts';
import { queryTagSlotMatches } from '../../lib/discoveryTagSlots.ts';
import type { PreparedShelfBook } from './bookUtils.ts';

export const SHELF_TAG_PAGE_SIZE = 15;

export type ShelfPopularTag = PublicBookCatalogTag & {
  shelfTitleCount: number;
};

export type ShelfAiSlotValueCount = {
  id: number;
  label: string;
  slotName: string;
  shelfTitleCount: number;
};

export type ShelfAiSlotGroup = {
  slotIndex: number;
  slotName: string;
  values: ShelfAiSlotValueCount[];
};

type ShelfCatalogAggregation = {
  popularTags: ShelfPopularTag[];
  aiSlotGroups: ShelfAiSlotGroup[];
  aiSlotCountById: Map<number, number>;
  platformTagCountById: Map<number, number>;
};

const aggregationCache = new WeakMap<
  readonly PreparedShelfBook[],
  WeakMap<PublicBookCatalogSnapshot, ShelfCatalogAggregation>
>();

const addBookIndex = <K,>(map: Map<K, Set<number>>, key: K, bookIndex: number) => {
  let set = map.get(key);
  if (!set) {
    set = new Set();
    map.set(key, set);
  }
  set.add(bookIndex);
};

function buildShelfCatalogAggregation(
  books: readonly PreparedShelfBook[],
  catalog: PublicBookCatalogSnapshot,
): ShelfCatalogAggregation {
  const slots = catalog.tagSlots;
  const graph = catalog.tagGraph ?? EMPTY_TAG_GRAPH;
  const hasConcepts = graph.concepts.length > 0;

  const booksByTagId = new Map<number, Set<number>>();
  const booksByRawKey = new Map<string, Set<number>>();
  const booksByConceptKey = new Map<string, Set<number>>();
  const booksByAiSlotId = new Map<number, Set<number>>();

  for (let index = 0; index < books.length; index += 1) {
    const entry = books[index].catalog;
    if (!entry) continue;
    for (const tagId of entry.record.tagIds ?? []) {
      addBookIndex(booksByTagId, tagId, index);
    }
    for (const tag of entry.tags ?? []) {
      const raw = tagKey(tag.label);
      if (raw) addBookIndex(booksByRawKey, raw, index);
      if (hasConcepts) {
        const concept = conceptTagKey(graph, tag.label);
        if (concept) addBookIndex(booksByConceptKey, concept, index);
      }
    }
    if (entry.record.aiSlotIds?.length) {
      for (const slotId of entry.record.aiSlotIds) {
        addBookIndex(booksByAiSlotId, slotId, index);
      }
    }
  }

  const aiSlotCountById = new Map<number, number>();
  const aiSlotGroups: ShelfAiSlotGroup[] = (slots?.searchableGroups ?? []).map((group) => {
    const values = group.values.map((value, order) => {
      const matched = new Set<number>();
      for (const idx of booksByAiSlotId.get(value.id) ?? []) matched.add(idx);
      if (slots && booksByAiSlotId.size > 0) {
        for (const slotId of queryTagSlotMatches(slots, graph, value.label).keys()) {
          for (const idx of booksByAiSlotId.get(slotId) ?? []) matched.add(idx);
        }
      }
      for (const sk of value.searchKeys) {
        for (const idx of booksByRawKey.get(sk) ?? []) matched.add(idx);
        for (const idx of booksByConceptKey.get(sk) ?? []) matched.add(idx);
        if (hasConcepts) {
          const ck = conceptTagKey(graph, sk);
          for (const idx of booksByRawKey.get(ck) ?? []) matched.add(idx);
          for (const idx of booksByConceptKey.get(ck) ?? []) matched.add(idx);
        }
      }
      const shelfTitleCount = matched.size;
      aiSlotCountById.set(value.id, shelfTitleCount);
      return {
        id: value.id,
        label: value.label,
        slotName: group.slotName,
        shelfTitleCount,
        order,
      };
    }).sort((a, b) => (
      Number(b.shelfTitleCount > 0) - Number(a.shelfTitleCount > 0)
      || b.shelfTitleCount - a.shelfTitleCount
      || a.order - b.order
    )).map(({ id, label, slotName, shelfTitleCount }) => ({
      id,
      label,
      slotName,
      shelfTitleCount,
    }));
    return {
      slotIndex: group.slotIndex,
      slotName: group.slotName,
      values,
    };
  });

  // Search offers the entire tag dictionary, including labels also used as genres.
  const platformTagCountById = new Map(
    [...catalog.tags.values()].map((tag) => {
      const pSet = booksByTagId.get(tag.id);
      const cSet = hasConcepts ? booksByConceptKey.get(conceptTagKey(graph, tag.label)) : undefined;
      const slotMatches = slots?.values.length && booksByAiSlotId.size > 0
        ? queryTagSlotMatches(slots, graph, tag.label)
        : undefined;
      let hasActiveSlotMatch = false;
      if (slotMatches?.size) {
        for (const slotId of slotMatches.keys()) {
          if (booksByAiSlotId.has(slotId)) {
            hasActiveSlotMatch = true;
            break;
          }
        }
      }
      let shelfTitleCount: number;
      if (!cSet && !hasActiveSlotMatch) {
        shelfTitleCount = pSet?.size ?? 0;
      } else {
        const union = new Set<number>(pSet);
        if (cSet) {
          for (const idx of cSet) union.add(idx);
        }
        if (slotMatches) {
          for (const slotId of slotMatches.keys()) {
            for (const idx of booksByAiSlotId.get(slotId) ?? []) union.add(idx);
          }
        }
        shelfTitleCount = union.size;
      }
      return [tag.id, shelfTitleCount];
    }),
  );
  const popularTagRank = new Map(catalog.popularTags.map((tag, index) => [tag.id, index]));
  const popularTags: ShelfPopularTag[] = catalog.popularTags
    .map((tag) => ({ ...tag, shelfTitleCount: platformTagCountById.get(tag.id) ?? 0 }))
    .sort((left, right) => (
      Number(right.shelfTitleCount > 0) - Number(left.shelfTitleCount > 0)
      || (
        left.shelfTitleCount > 0 && right.shelfTitleCount > 0
          ? right.shelfTitleCount - left.shelfTitleCount
          : 0
      )
      || (popularTagRank.get(left.id) ?? Number.MAX_SAFE_INTEGER)
        - (popularTagRank.get(right.id) ?? Number.MAX_SAFE_INTEGER)
      || left.label.localeCompare(right.label, 'ko-KR')
    ));

  return { popularTags, aiSlotGroups, aiSlotCountById, platformTagCountById };
}

function getShelfCatalogAggregation(
  books: readonly PreparedShelfBook[],
  catalog: PublicBookCatalogSnapshot,
): ShelfCatalogAggregation {
  let byCatalog = aggregationCache.get(books);
  if (!byCatalog) {
    byCatalog = new WeakMap();
    aggregationCache.set(books, byCatalog);
  }
  let cached = byCatalog.get(catalog);
  if (!cached) {
    cached = buildShelfCatalogAggregation(books, catalog);
    byCatalog.set(catalog, cached);
  }
  return cached;
}

export const getShelfTagTitleCounts = (
  books: readonly PreparedShelfBook[],
) => {
  const shelfCounts = new Map<number, number>();
  for (const prepared of books) {
    const tagIds = new Set(prepared.catalog?.record.tagIds ?? []);
    for (const tagId of tagIds) {
      shelfCounts.set(tagId, (shelfCounts.get(tagId) ?? 0) + 1);
    }
  }
  return shelfCounts;
};

export const getShelfPopularTags = (
  books: readonly PreparedShelfBook[],
  catalog: PublicBookCatalogSnapshot | null,
): ShelfPopularTag[] => (
  catalog ? getShelfCatalogAggregation(books, catalog).popularTags : []
);

export const getShelfAiSlotGroups = (
  books: readonly PreparedShelfBook[],
  catalog: PublicBookCatalogSnapshot | null,
): ShelfAiSlotGroup[] => (
  catalog ? getShelfCatalogAggregation(books, catalog).aiSlotGroups : []
);

export const getShelfAiSlotCountsById = (
  books: readonly PreparedShelfBook[],
  catalog: PublicBookCatalogSnapshot | null,
): ReadonlyMap<number, number> => (
  catalog ? getShelfCatalogAggregation(books, catalog).aiSlotCountById : new Map()
);

export const getShelfPlatformTagCountsById = (
  books: readonly PreparedShelfBook[],
  catalog: PublicBookCatalogSnapshot,
): ReadonlyMap<number, number> => (
  getShelfCatalogAggregation(books, catalog).platformTagCountById
);

export const getNextShelfTagCount = (current: number, total: number) => (
  Math.min(total, Math.max(SHELF_TAG_PAGE_SIZE, current + SHELF_TAG_PAGE_SIZE))
);
