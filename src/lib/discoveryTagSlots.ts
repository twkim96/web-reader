// Search, display, filter, and recommendation helpers over file_check's AI slot vocabulary.
// The vocabulary arrives as `tagSlots` (in discovery.v1.json and publicBookCatalogIndexV1 shard 0)
// and per-work indices arrive as `aiSlots` / `a`. Non-searchable slots (such as `줄기`) remain hidden.

import {
  conceptTagKey,
  EMPTY_TAG_GRAPH,
  expandDiscoveryTag,
  TAG_TIER_EXACT,
  TAG_TIER_NARROWER,
  TAG_TIER_SYNONYM,
  tagKey,
  type DiscoveryTagGraph,
  type TagTerm,
  type TagTerms,
  type TagTier,
} from './discoveryTagGraph.ts';
import {
  getHangulInitials,
  isHangulInitialQuery,
  normalizeHangulSearchText,
} from './hangulSearch.ts';

export const SEARCH_GROUP_EXACT = 0;
export const SEARCH_GROUP_AI_EXACT = 1;
export const SEARCH_GROUP_NARROWER_AI = 2;
export const SEARCH_GROUP_NARROWER = 3;
export const SEARCH_GROUP_RELATED = 4;
export const SEARCH_GROUP_DEMOTED = 5;
export type SlotSearchGroup = 0 | 1 | 2 | 3 | 4 | 5;
export type AiSearchState = 'exact' | 'narrower' | 'neutral' | 'different';

export type DiscoveryTagSlotDef = {
  index: number;
  name: string;
  max: number;
  searchable: boolean;
};

export type DiscoveryTagSlotValue = {
  id: number;
  slot: number;
  slotName: string;
  searchable: boolean;
  label: string;
  searchKeys: readonly string[];
  under: readonly string[];
};

export type DiscoveryTagSlotGroup = {
  slotIndex: number;
  slotName: string;
  values: readonly DiscoveryTagSlotValue[];
};

export type DiscoveryTagSlots = {
  version: string | null;
  searchRulesVersion: number;
  slots: readonly DiscoveryTagSlotDef[];
  values: readonly DiscoveryTagSlotValue[];
  searchableValues: readonly DiscoveryTagSlotValue[];
  searchableGroups: readonly DiscoveryTagSlotGroup[];
  valueByKey: ReadonlyMap<string, DiscoveryTagSlotValue>;
  exactByKey: ReadonlyMap<string, readonly DiscoveryTagSlotValue[]>;
  narrowerByKey: ReadonlyMap<string, readonly DiscoveryTagSlotValue[]>;
};

export const EMPTY_TAG_SLOTS: DiscoveryTagSlots = {
  version: null,
  searchRulesVersion: 2,
  slots: [],
  values: [],
  searchableValues: [],
  searchableGroups: [],
  valueByKey: new Map(),
  exactByKey: new Map(),
  narrowerByKey: new Map(),
};

const invalid = (): never => {
  throw new Error('Invalid discovery tag slots');
};

const isLabel = (value: unknown): value is string => (
  typeof value === 'string' && value.trim().length > 0 && value.length <= 100 && tagKey(value).length > 0
);

const isKeyArray = (value: unknown): value is string[] => (
  Array.isArray(value) && value.every(isLabel)
);

export function parseDiscoveryTagSlots(value: unknown): DiscoveryTagSlots {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return invalid();
  const { version, searchRulesVersion, slots: rawSlots, values: rawValues } = value as Record<string, unknown>;
  if (
    typeof version !== 'string'
    || !version.trim()
    || version.length > 64
    || searchRulesVersion !== 2
    || !Array.isArray(rawSlots)
    || rawSlots.length === 0
    || !Array.isArray(rawValues)
  ) {
    return invalid();
  }

  const slotNames = new Set<string>();
  const slots: DiscoveryTagSlotDef[] = rawSlots.map((raw, index) => {
    if (!Array.isArray(raw) || raw.length !== 3) return invalid();
    const [name, max, searchable] = raw;
    if (
      !isLabel(name)
      || slotNames.has(name)
      || typeof max !== 'number'
      || !Number.isSafeInteger(max)
      || max < 1
      || max > 3
      || typeof searchable !== 'boolean'
    ) {
      return invalid();
    }
    slotNames.add(name);
    return { index, name, max, searchable };
  });

  const valueByKey = new Map<string, DiscoveryTagSlotValue>();
  const exactByKey = new Map<string, DiscoveryTagSlotValue[]>();
  const narrowerByKey = new Map<string, DiscoveryTagSlotValue[]>();
  const groupedValues = new Map<number, DiscoveryTagSlotValue[]>();

  const values: DiscoveryTagSlotValue[] = rawValues.map((raw, id) => {
    if (!Array.isArray(raw) || raw.length !== 4) return invalid();
    const [slotIndex, label, searchKeysRaw, underRaw] = raw;
    if (
      typeof slotIndex !== 'number'
      || !Number.isSafeInteger(slotIndex)
      || slotIndex < 0
      || slotIndex >= slots.length
      || !isLabel(label)
      || !isKeyArray(searchKeysRaw)
      || !isKeyArray(underRaw)
    ) {
      return invalid();
    }
    const labelKey = tagKey(label);
    if (valueByKey.has(labelKey)) return invalid();
    const slotDef = slots[slotIndex];
    const searchKeys = searchKeysRaw.map(tagKey);
    const under = underRaw.map(tagKey);
    const entry: DiscoveryTagSlotValue = {
      id,
      slot: slotIndex,
      slotName: slotDef.name,
      searchable: slotDef.searchable,
      label,
      searchKeys,
      under,
    };
    valueByKey.set(labelKey, entry);
    if (slotDef.searchable) {
      const list = groupedValues.get(slotIndex);
      if (list) list.push(entry);
      else groupedValues.set(slotIndex, [entry]);
      for (const sk of searchKeys) {
        const bucket = exactByKey.get(sk);
        if (bucket) bucket.push(entry);
        else exactByKey.set(sk, [entry]);
      }
      for (const parentKey of under) {
        const bucket = narrowerByKey.get(parentKey);
        if (bucket) bucket.push(entry);
        else narrowerByKey.set(parentKey, [entry]);
      }
    }
    return entry;
  });

  const searchableValues = values.filter((v) => v.searchable);
  const searchableGroups: DiscoveryTagSlotGroup[] = [];
  for (const slot of slots) {
    if (!slot.searchable) continue;
    const groupItems = groupedValues.get(slot.index);
    if (groupItems?.length) {
      searchableGroups.push({
        slotIndex: slot.index,
        slotName: slot.name,
        values: groupItems,
      });
    }
  }

  return {
    version,
    searchRulesVersion: 2,
    slots,
    values,
    searchableValues,
    searchableGroups,
    valueByKey,
    exactByKey,
    narrowerByKey,
  };
}

// Mirrors file_check `tag_slots._SEARCH_RANK_TABLE` (search_rules_version = 2).
// Keyed by `${platformBucket ?? 'null'}:${aiState}` -> [group, subrank].
const SEARCH_RANK_TABLE = new Map<string, readonly [SlotSearchGroup, number]>([
  ['0:exact', [SEARCH_GROUP_EXACT, 0]],
  ['0:narrower', [SEARCH_GROUP_EXACT, 0]],
  ['0:neutral', [SEARCH_GROUP_EXACT, 1]],
  ['0:different', [SEARCH_GROUP_EXACT, 1]],
  ['2:exact', [SEARCH_GROUP_AI_EXACT, 0]],
  ['2:narrower', [SEARCH_GROUP_NARROWER_AI, 0]],
  ['2:neutral', [SEARCH_GROUP_NARROWER, 0]],
  ['2:different', [SEARCH_GROUP_RELATED, 0]],
  ['3:exact', [SEARCH_GROUP_AI_EXACT, 0]],
  ['3:narrower', [SEARCH_GROUP_NARROWER_AI, 0]],
  ['3:neutral', [SEARCH_GROUP_RELATED, 1]],
  ['3:different', [SEARCH_GROUP_DEMOTED, 0]],
  ['null:exact', [SEARCH_GROUP_AI_EXACT, 1]],
  ['null:narrower', [SEARCH_GROUP_NARROWER_AI, 1]],
]);

export function expandDiscoveryTagWithSlots(
  graph: DiscoveryTagGraph,
  slots: DiscoveryTagSlots,
  query: string,
): TagTerms {
  const base = expandDiscoveryTag(graph, query);
  const queryKey = tagKey(query);
  if (!queryKey) return base;
  const slotValue = slots.valueByKey.get(queryKey);
  if (!slotValue || !slotValue.searchable || slotValue.searchKeys.length === 0) return base;

  const terms = new Map<string, TagTerm>(base);
  const offer = (key: string, term: TagTerm) => {
    const current = terms.get(key);
    if (!current || term.tier < current.tier || (term.tier === current.tier && term.weight > current.weight)) {
      terms.set(key, term);
    }
  };
  for (const sk of slotValue.searchKeys) {
    if (sk === queryKey) continue;
    for (const [key, term] of expandDiscoveryTag(graph, sk)) {
      const tier: TagTier = term.tier < TAG_TIER_SYNONYM ? TAG_TIER_SYNONYM : term.tier;
      const weight = Math.min(graph.synonymWeight, term.weight);
      offer(key, { tier, weight });
    }
  }
  return terms;
}

export function queryTagSlotMatches(
  slots: DiscoveryTagSlots,
  graph: DiscoveryTagGraph,
  query: string,
): Map<number, 0 | 2> {
  const matches = new Map<number, 0 | 2>();
  const qRawKey = tagKey(query);
  if (!qRawKey || !slots.values.length) return matches;
  const qConceptKey = conceptTagKey(graph, query);
  const lookupKeys = qConceptKey !== qRawKey ? [qConceptKey, qRawKey] : [qConceptKey];

  for (const key of lookupKeys) {
    const exactList = slots.exactByKey.get(key);
    if (exactList) {
      for (const value of exactList) matches.set(value.id, TAG_TIER_EXACT);
    }
  }
  for (const key of lookupKeys) {
    const narrowerList = slots.narrowerByKey.get(key);
    if (narrowerList) {
      for (const value of narrowerList) {
        if (!matches.has(value.id)) matches.set(value.id, TAG_TIER_NARROWER);
      }
    }
  }
  return matches;
}

type CompiledSlotCriterion = {
  terms: TagTerms;
  slotMatches: Map<number, 0 | 2>;
  targetSlots: ReadonlySet<number>;
  typedLabels?: ReadonlySet<string>;
  typedLabelTier: TagTier;
  typedSlotIds?: ReadonlySet<number>;
};

export type SlotTagSearch = {
  typed?: CompiledSlotCriterion;
  selected: readonly CompiledSlotCriterion[];
};

export type SlotSearchMatch = {
  group: SlotSearchGroup;
  subrank: number;
  platformTier: TagTier | null;
  aiState: AiSearchState;
  matchedSlotIds: number[];
};

function matchesPrefixQuery(label: string, rawTypedQuery: string): boolean {
  const q = normalizeHangulSearchText(rawTypedQuery);
  if (!q) return true;
  const normalizedLabel = normalizeHangulSearchText(label);
  return isHangulInitialQuery(q)
    ? getHangulInitials(normalizedLabel).startsWith(q)
    : normalizedLabel.includes(q);
}

export function buildSlotTagSearch(
  graph: DiscoveryTagGraph,
  slots: DiscoveryTagSlots,
  options: {
    typedTag?: string;
    typedLabels?: ReadonlySet<string>;
    typedLabelTier?: TagTier;
    selectedTags?: readonly string[];
  },
): SlotTagSearch {
  const compile = (
    query: string,
    typedLabels?: ReadonlySet<string>,
    typedLabelTier: TagTier = TAG_TIER_EXACT,
    typedSlotIds?: ReadonlySet<number>,
  ): CompiledSlotCriterion => {
    const slotMatches = queryTagSlotMatches(slots, graph, query);
    const targetSlots = new Set<number>();
    for (const id of slotMatches.keys()) {
      const val = slots.values[id];
      if (val) targetSlots.add(val.slot);
    }
    return {
      terms: expandDiscoveryTagWithSlots(graph, slots, query),
      slotMatches,
      targetSlots,
      typedLabels,
      typedLabelTier,
      typedSlotIds,
    };
  };

  let typed: CompiledSlotCriterion | undefined;
  const rawTyped = options.typedTag?.trim() ?? '';
  if (rawTyped || options.typedLabels) {
    const typedSlotIds = new Set<number>();
    if (options.typedLabels || rawTyped) {
      for (const value of slots.searchableValues) {
        if (options.typedLabels?.has(value.label) || (rawTyped && matchesPrefixQuery(value.label, rawTyped))) {
          typedSlotIds.add(value.id);
        }
      }
    }
    typed = compile(
      rawTyped,
      options.typedLabels,
      options.typedLabelTier ?? TAG_TIER_EXACT,
      typedSlotIds.size > 0 ? typedSlotIds : undefined,
    );
  }

  const selected = (options.selectedTags ?? []).map((tag) => compile(tag));
  return { typed, selected };
}

function evaluateCriterion(
  platformTags: readonly string[],
  aiSlotIds: readonly number[] | undefined,
  slots: DiscoveryTagSlots,
  criterion: CompiledSlotCriterion,
): SlotSearchMatch | undefined {
  // 1. Platform tier
  let platformTier: TagTier | null = null;
  for (const tag of platformTags) {
    const term = criterion.terms.get(tagKey(tag));
    const candidate = term
      ? term.tier
      : criterion.typedLabels?.has(tag)
        ? criterion.typedLabelTier
        : undefined;
    if (candidate !== undefined && (platformTier === null || candidate < platformTier)) {
      platformTier = candidate;
      if (platformTier === TAG_TIER_EXACT) break;
    }
  }

  // 2. AI slot state
  let aiState: AiSearchState = 'neutral';
  const matchedSlotIds: number[] = [];
  if (aiSlotIds !== undefined && (criterion.slotMatches.size > 0 || criterion.typedSlotIds)) {
    let bestAiTier: 0 | 2 | undefined;
    for (const slotId of aiSlotIds) {
      const value = slots.values[slotId];
      if (!value || !value.searchable) continue;
      let tier: 0 | 2 | undefined = criterion.slotMatches.get(slotId);
      if (tier === undefined && criterion.typedSlotIds?.has(slotId)) {
        tier = criterion.typedLabelTier <= TAG_TIER_SYNONYM ? TAG_TIER_EXACT : TAG_TIER_NARROWER;
      }
      if (tier !== undefined) {
        matchedSlotIds.push(slotId);
        if (bestAiTier === undefined || tier < bestAiTier) bestAiTier = tier;
      }
    }

    if (bestAiTier === TAG_TIER_EXACT) {
      aiState = 'exact';
    } else if (bestAiTier === TAG_TIER_NARROWER) {
      aiState = 'narrower';
    } else if (criterion.slotMatches.size > 0) {
      const hasAnyInTargetSlot = aiSlotIds.some((slotId) => {
        const value = slots.values[slotId];
        return value ? criterion.targetSlots.has(value.slot) : false;
      });
      aiState = hasAnyInTargetSlot ? 'different' : 'neutral';
    }
  }

  const pBucket = platformTier === TAG_TIER_SYNONYM ? TAG_TIER_EXACT : platformTier;
  const rank = SEARCH_RANK_TABLE.get(`${pBucket ?? 'null'}:${aiState}`);
  if (!rank) return undefined;
  return {
    group: rank[0],
    subrank: rank[1],
    platformTier,
    aiState,
    matchedSlotIds,
  };
}

export function rankBookSlotTagSearch(
  platformTags: readonly string[],
  aiSlotIds: readonly number[] | undefined,
  slots: DiscoveryTagSlots,
  search: SlotTagSearch,
): SlotSearchMatch | undefined {
  const criteria: CompiledSlotCriterion[] = [];
  if (search.typed) criteria.push(search.typed);
  criteria.push(...search.selected);
  if (criteria.length === 0) {
    return {
      group: SEARCH_GROUP_EXACT,
      subrank: 0,
      platformTier: TAG_TIER_EXACT,
      aiState: 'neutral',
      matchedSlotIds: [],
    };
  }

  let worst: SlotSearchMatch | undefined;
  const combinedMatchedSlotIds: number[] = [];
  const seenMatched = new Set<number>();

  for (const criterion of criteria) {
    const match = evaluateCriterion(platformTags, aiSlotIds, slots, criterion);
    if (!match) return undefined;
    for (const slotId of match.matchedSlotIds) {
      if (!seenMatched.has(slotId)) {
        seenMatched.add(slotId);
        combinedMatchedSlotIds.push(slotId);
      }
    }
    if (
      !worst
      || match.group > worst.group
      || (match.group === worst.group && (
        match.subrank > worst.subrank
        || (match.subrank === worst.subrank && (match.platformTier ?? -1) > (worst.platformTier ?? -1))
      ))
    ) {
      worst = match;
    }
  }

  return worst
    ? { ...worst, matchedSlotIds: combinedMatchedSlotIds }
    : undefined;
}

export type SlotSearchVisualSection = {
  id: 'narrower' | 'related';
  label: string;
};

export function slotSearchVisualSection(group: SlotSearchGroup | undefined): SlotSearchVisualSection | undefined {
  if (group === SEARCH_GROUP_NARROWER_AI || group === SEARCH_GROUP_NARROWER) {
    return { id: 'narrower', label: '하위 태그로 찾은 책' };
  }
  if (group === SEARCH_GROUP_RELATED) {
    return { id: 'related', label: '관련 태그로 찾은 책' };
  }
  return undefined;
}

export function slotSearchVisualOrder(group: SlotSearchGroup): number {
  if (group <= SEARCH_GROUP_AI_EXACT) return 0;
  if (group <= SEARCH_GROUP_NARROWER) return 1;
  return group === SEARCH_GROUP_RELATED ? 2 : 3;
}

export type UnifiedDisplayTag = {
  key: string;
  label: string;
  isAi: boolean;
  slotValueId?: number;
  secondary?: boolean;
};

/**
 * Display rule: searchable AI slot tags come first (styled in accent color),
 * followed by raw platform tags with any tag duplicating an AI slot omitted.
 */
export function getUnifiedDisplayTags(
  platformTags: readonly string[],
  aiSlotIds: readonly number[] | undefined,
  slots: DiscoveryTagSlots = EMPTY_TAG_SLOTS,
  graph: DiscoveryTagGraph = EMPTY_TAG_GRAPH,
  options: { excludeLabel?: string | null; secondary?: readonly number[] } = {},
): UnifiedDisplayTag[] {
  const excludedKey = options.excludeLabel ? tagKey(options.excludeLabel) : '';
  const result: UnifiedDisplayTag[] = [];
  const coveredKeys = new Set<string>();
  const seenAiIds = new Set<number>();

  if (aiSlotIds?.length && slots.values.length) {
    for (const id of aiSlotIds) {
      if (seenAiIds.has(id)) continue;
      seenAiIds.add(id);
      const value = slots.values[id];
      if (!value || !value.searchable) continue;
      const labelRawKey = tagKey(value.label);
      if (excludedKey && labelRawKey === excludedKey) continue;
      result.push({ key: `ai:${id}`, label: value.label, isAi: true, slotValueId: id, ...(options.secondary?.includes(id) && { secondary: true }) });
      coveredKeys.add(labelRawKey);
      coveredKeys.add(conceptTagKey(graph, value.label));
      for (const sk of value.searchKeys) {
        coveredKeys.add(sk);
        coveredKeys.add(conceptTagKey(graph, sk));
      }
    }
  }

  const seenPlatformKeys = new Set<string>();
  for (const tag of platformTags) {
    const raw = tagKey(tag);
    if (!raw || (excludedKey && raw === excludedKey)) continue;
    const concept = conceptTagKey(graph, tag);
    if (coveredKeys.has(raw) || coveredKeys.has(concept) || seenPlatformKeys.has(raw)) continue;
    seenPlatformKeys.add(raw);
    result.push({ key: `p:${tag}`, label: tag, isAi: false });
  }

  return result;
}

function platformTagSearchTier(tag: string, search: SlotTagSearch): TagTier | undefined {
  const key = tagKey(tag);
  let best: TagTier | undefined;
  const check = (criterion: CompiledSlotCriterion) => {
    const term = criterion.terms.get(key);
    const tier = term
      ? term.tier
      : criterion.typedLabels?.has(tag)
        ? criterion.typedLabelTier
        : undefined;
    if (tier !== undefined && (best === undefined || tier < best)) best = tier;
  };
  if (search.typed && (search.typed.slotMatches.size > 0 || search.typed.terms.size > 0)) check(search.typed);
  for (const criterion of search.selected) check(criterion);
  return best;
}

/** Keeps AI tags first in preview rows while floating search-matched tags to the front of their section. */
export function rankUnifiedDisplayTagsForSearch(
  tags: readonly UnifiedDisplayTag[],
  match: SlotSearchMatch | undefined,
  search: SlotTagSearch | undefined,
): UnifiedDisplayTag[] {
  if (!search) return [...tags];
  const matchedSlotSet = new Set(match?.matchedSlotIds ?? []);
  const rank = (item: UnifiedDisplayTag) => {
    if (item.isAi) {
      return item.slotValueId !== undefined && matchedSlotSet.has(item.slotValueId) ? 0 : 1;
    }
    const tier = platformTagSearchTier(item.label, search);
    return tier !== undefined ? 2 + tier : 10;
  };
  return [...tags].sort((a, b) => rank(a) - rank(b));
}

export function previewTagsForBook(tags: readonly UnifiedDisplayTag[], matched: readonly number[] = []) {
  const primary = tags.filter(tag => tag.isAi && !tag.secondary);
  const defaults = primary.length ? primary : tags.filter(tag => tag.secondary).slice(0, 3);
  if (!defaults.length) return [...tags];
  const selected = tags.filter(tag => tag.slotValueId !== undefined && matched.includes(tag.slotValueId));
  return [...selected, ...defaults.filter(tag => !selected.includes(tag))];
}

export const SECONDARY_FACTOR = 0.45;
const aiSlotRecommendationWeights: Readonly<Record<string, number>> = {
  무대: 1.2,
  분위기: 1.1,
  도입: 0.85,
  소재: 0.95,
};
const SECONDARY_MATERIAL_WEIGHT = 0.65;
const RECOMMENDATION_BONUS_SLOT_WEIGHT = 0.45;

export type RecommendationTagSource = DiscoveryTagSlots | DiscoveryTagGraph;
export type RecommendationFeatureKey = number | string;

export function getRecommendationFeatures(
  platformTags: readonly string[],
  aiSlotIds: readonly number[] | undefined,
  source: RecommendationTagSource,
  secondary?: readonly number[],
) {
  const features = new Map<RecommendationFeatureKey, number>();
  if ('searchableValues' in source) {
    let materialRank = 0;
    for (const id of aiSlotIds ?? []) {
      if (features.has(id)) continue;
      const value = source.values[id];
      if (!value?.searchable) continue;
      if (secondary?.includes(id)) {
        features.set(id, (aiSlotRecommendationWeights[value.slotName] ?? 0.9) * SECONDARY_FACTOR);
      } else if (value.slotName === '소재') {
        features.set(id, materialRank === 0 ? aiSlotRecommendationWeights.소재 : SECONDARY_MATERIAL_WEIGHT);
        materialRank += 1;
      } else {
        features.set(id, aiSlotRecommendationWeights[value.slotName] ?? 0.9);
      }
    }
  } else {
    for (const tag of platformTags) {
      const concept = conceptTagKey(source, tag);
      if (concept) features.set(concept, 1);
    }
  }
  return features;
}

export function getRecommendationBonusFeatures(
  aiSlotIds: readonly number[] | undefined,
  slots: DiscoveryTagSlots,
  secondary?: readonly number[],
) {
  const features = new Map<RecommendationFeatureKey, number>();
  for (const id of aiSlotIds ?? []) {
    if (features.has(id)) continue;
    const value = slots.values[id];
    if (value && !value.searchable) {
      features.set(id, RECOMMENDATION_BONUS_SLOT_WEIGHT * (secondary?.includes(id) ? SECONDARY_FACTOR : 1));
    }
  }
  return features;
}

export type SearchableCatalogTag = {
  id: number;
  label: string;
  titleCount: number;
  aliases?: readonly string[];
};

export function buildSingleConceptSlotMap(
  graph: DiscoveryTagGraph,
  slots: DiscoveryTagSlots,
): Map<string, DiscoveryTagSlotValue> {
  const map = new Map<string, DiscoveryTagSlotValue>();
  const collisions = new Set<string>();
  const offer = (key: string, value: DiscoveryTagSlotValue) => {
    if (!key || collisions.has(key)) return;
    const existing = map.get(key);
    if (existing && existing.id !== value.id) {
      map.delete(key);
      collisions.add(key);
      return;
    }
    map.set(key, value);
  };

  const conceptOf = (raw: string) => (graph.concepts.length ? conceptTagKey(graph, raw) : tagKey(raw));
  for (const value of slots.searchableValues) {
    const labelKey = tagKey(value.label);
    const labelConcept = conceptOf(value.label);
    const nonLabelConcepts = new Set<string>();
    for (const sk of value.searchKeys) {
      const ck = conceptOf(sk);
      if (ck && ck !== labelConcept) nonLabelConcepts.add(ck);
    }
    if (nonLabelConcepts.size === 0) {
      offer(labelConcept, value);
      if (labelKey !== labelConcept) offer(labelKey, value);
    } else if (nonLabelConcepts.size === 1 && !graph.conceptByKey.has(labelKey)) {
      const [singleConcept] = nonLabelConcepts;
      offer(labelKey, value);
      offer(singleConcept, value);
    }
  }
  return map;
}

const addBookIndex = <K,>(map: Map<K, Set<number>>, key: K, bookIndex: number) => {
  let set = map.get(key);
  if (!set) {
    set = new Set();
    map.set(key, set);
  }
  set.add(bookIndex);
};

const getGraphConcept = (graph: DiscoveryTagGraph, key: string) => {
  const index = graph.conceptByKey.get(key);
  return index === undefined ? undefined : graph.concepts[index];
};

export function buildDiscoveryCatalogTags(
  books: readonly { readonly tags: readonly string[]; readonly aiSlots?: readonly number[] }[],
  graph: DiscoveryTagGraph,
  slots: DiscoveryTagSlots,
): SearchableCatalogTag[] {
  const hasConcepts = graph.concepts.length > 0;
  const conceptOf = (raw: string) => (hasConcepts ? conceptTagKey(graph, raw) : tagKey(raw));
  const booksByRawKey = new Map<string, Set<number>>();
  const booksByConceptKey = new Map<string, Set<number>>();
  const booksByAiSlotId = new Map<number, Set<number>>();
  const rawSpellings = new Map<string, Map<string, number>>();
  const aiSlotBooksPresent = new Set<number>();

  for (let index = 0; index < books.length; index += 1) {
    const book = books[index];
    if (book.aiSlots?.length && slots.values.length) {
      for (const slotId of book.aiSlots) {
        const value = slots.values[slotId];
        if (!value || !value.searchable) continue;
        addBookIndex(booksByAiSlotId, slotId, index);
        aiSlotBooksPresent.add(slotId);
      }
    }
    for (const name of book.tags) {
      const raw = tagKey(name);
      if (!raw) continue;
      addBookIndex(booksByRawKey, raw, index);
      let spellingCounts = rawSpellings.get(raw);
      if (!spellingCounts) {
        spellingCounts = new Map();
        rawSpellings.set(raw, spellingCounts);
      }
      spellingCounts.set(name, (spellingCounts.get(name) ?? 0) + 1);
      if (hasConcepts) {
        const ck = conceptTagKey(graph, name);
        if (ck) addBookIndex(booksByConceptKey, ck, index);
      }
    }
  }

  const singleConceptSlotMap = buildSingleConceptSlotMap(graph, slots);
  type CanonicalBucket = {
    label: string;
    aliasMap: Map<string, string>;
  };
  const buckets = new Map<string, CanonicalBucket>();
  const addAlias = (bucket: CanonicalBucket, candidate: string, overwrite = false) => {
    const k = tagKey(candidate);
    if (!k || k === tagKey(bucket.label)) return;
    if (overwrite || !bucket.aliasMap.has(k)) bucket.aliasMap.set(k, candidate);
  };

  for (const value of slots.searchableValues) {
    let appears = aiSlotBooksPresent.has(value.id);
    if (!appears) {
      for (const sk of value.searchKeys) {
        const ck = conceptOf(sk);
        if (booksByRawKey.has(sk) || (hasConcepts && booksByConceptKey.has(ck))) {
          appears = true;
          break;
        }
      }
    }
    if (!appears) continue;
    const labelConcept = conceptOf(value.label);
    const isSingle = singleConceptSlotMap.get(tagKey(value.label))?.id === value.id
      || singleConceptSlotMap.get(labelConcept)?.id === value.id;
    const bucketKey = isSingle ? `ai:${value.id}` : `ai-compound:${tagKey(value.label)}`;
    let bucket = buckets.get(bucketKey);
    if (!bucket) {
      bucket = { label: value.label, aliasMap: new Map() };
      buckets.set(bucketKey, bucket);
    }
    if (isSingle) {
      for (const sk of value.searchKeys) {
        addAlias(bucket, sk);
        if (hasConcepts) {
          const concept = getGraphConcept(graph, conceptTagKey(graph, sk));
          if (concept) {
            addAlias(bucket, concept.label);
            for (const aliasKey of concept.keys) addAlias(bucket, aliasKey);
          }
        }
      }
    }
  }

  for (const [raw, spellingCounts] of rawSpellings) {
    let bestSpelling = '';
    let bestCount = -1;
    for (const [spelling, count] of spellingCounts) {
      if (count > bestCount || (count === bestCount && spelling.localeCompare(bestSpelling, 'ko') < 0)) {
        bestSpelling = spelling;
        bestCount = count;
      }
    }
    const ck = conceptOf(bestSpelling);
    const singleSlot = singleConceptSlotMap.get(raw) ?? singleConceptSlotMap.get(ck);
    if (singleSlot) {
      const bucketKey = `ai:${singleSlot.id}`;
      let bucket = buckets.get(bucketKey);
      if (!bucket) {
        bucket = { label: singleSlot.label, aliasMap: new Map() };
        buckets.set(bucketKey, bucket);
      }
      for (const spelling of spellingCounts.keys()) addAlias(bucket, spelling, true);
      continue;
    }

    const aiByRaw = slots.valueByKey.get(raw);
    if (aiByRaw?.searchable) {
      const bucketKey = `ai-compound:${raw}`;
      let bucket = buckets.get(bucketKey);
      if (!bucket) {
        bucket = { label: aiByRaw.label, aliasMap: new Map() };
        buckets.set(bucketKey, bucket);
      }
      for (const spelling of spellingCounts.keys()) addAlias(bucket, spelling, true);
      continue;
    }

    const concept = hasConcepts ? getGraphConcept(graph, raw) : undefined;
    if (concept) {
      const bucketKey = `concept:${concept.keys[0]}`;
      let bucket = buckets.get(bucketKey);
      if (!bucket) {
        bucket = { label: concept.label, aliasMap: new Map() };
        buckets.set(bucketKey, bucket);
      }
      for (const spelling of spellingCounts.keys()) addAlias(bucket, spelling, true);
      addAlias(bucket, concept.label);
      for (const aliasKey of concept.keys) addAlias(bucket, aliasKey);
    } else {
      const bucketKey = `raw:${raw}`;
      let bucket = buckets.get(bucketKey);
      if (!bucket) {
        bucket = { label: bestSpelling, aliasMap: new Map() };
        buckets.set(bucketKey, bucket);
      }
      for (const spelling of spellingCounts.keys()) addAlias(bucket, spelling, true);
    }
  }

  // A compound slot and a platform concept can share a display name. Count
  // that search once, retaining the spellings from both sources.
  const byLabel = new Map<string, CanonicalBucket>();
  for (const bucket of buckets.values()) {
    const key = tagKey(bucket.label);
    const existing = byLabel.get(key);
    if (!existing) byLabel.set(key, bucket);
    else for (const alias of bucket.aliasMap.values()) addAlias(existing, alias);
  }
  const results: SearchableCatalogTag[] = [];
  for (const bucket of byLabel.values()) {
    const labelKey = tagKey(bucket.label);
    const concept = hasConcepts ? getGraphConcept(graph, labelKey) : undefined;
    const labelConceptKey = concept ? concept.keys[0] : labelKey;
    const hasRelations = (concept?.relations.length ?? 0) > 0;
    const mayHitSlot = slots.values.length > 0 && (
      slots.exactByKey.has(labelKey)
      || slots.exactByKey.has(labelConceptKey)
      || slots.narrowerByKey.has(labelKey)
      || slots.narrowerByKey.has(labelConceptKey)
    );
    const isAiValue = Boolean(slots.valueByKey.get(labelKey)?.searchable);

    let titleCount = 0;
    if (!hasRelations && !mayHitSlot && !isAiValue) {
      const directSet = hasConcepts
        ? (concept ? booksByConceptKey.get(concept.keys[0]) : booksByRawKey.get(labelKey))
        : booksByRawKey.get(labelKey);
      titleCount = directSet?.size ?? 0;
    } else {
      const compiled = buildSlotTagSearch(graph, slots, { selectedTags: [bucket.label] });
      const criterion = compiled.selected[0];
      if (criterion) {
        const union = new Set<number>();
        let hasRelatedTerm = false;
        for (const [termKey, term] of criterion.terms) {
          if (term.tier === 3) hasRelatedTerm = true;
          const rSet = booksByRawKey.get(termKey);
          if (rSet) for (const idx of rSet) union.add(idx);
          if (hasConcepts) {
            const cSet = booksByConceptKey.get(termKey);
            if (cSet) for (const idx of cSet) union.add(idx);
          }
        }
        for (const slotId of criterion.slotMatches.keys()) {
          const sSet = booksByAiSlotId.get(slotId);
          if (sSet) for (const idx of sSet) union.add(idx);
        }
        if (!hasRelatedTerm) {
          titleCount = union.size;
        } else {
          for (const idx of union) {
            const match = rankBookSlotTagSearch(books[idx].tags, books[idx].aiSlots, slots, compiled);
            if (match && match.group !== SEARCH_GROUP_DEMOTED) {
              titleCount += 1;
            }
          }
        }
      }
    }

    if (titleCount === 0) continue;
    const aliases = [...bucket.aliasMap.values()];
    results.push({
      id: results.length,
      label: bucket.label,
      titleCount,
      ...(aliases.length > 0 && { aliases }),
    });
  }
  return results;
}

export function matchesShelfAiSlot(
  platformTagLabels: readonly string[],
  aiSlotIds: readonly number[] | undefined,
  slotValueId: number,
  slots: DiscoveryTagSlots,
  graph: DiscoveryTagGraph = EMPTY_TAG_GRAPH,
): boolean {
  const slotValue = slots.values[slotValueId];
  if (!slotValue || !slotValue.searchable) return false;
  if (aiSlotIds?.length) {
    if (aiSlotIds.includes(slotValueId)) return true;
    const slotMatches = queryTagSlotMatches(slots, graph, slotValue.label);
    if (aiSlotIds.some((slotId) => slotMatches.has(slotId))) return true;
  }
  if (!platformTagLabels.length) return false;
  const searchSet = new Set<string>();
  for (const sk of slotValue.searchKeys) {
    searchSet.add(sk);
    searchSet.add(conceptTagKey(graph, sk));
  }
  return platformTagLabels.some((label) => {
    const raw = tagKey(label);
    return searchSet.has(raw) || searchSet.has(conceptTagKey(graph, label));
  });
}

export function matchesShelfPlatformTag(
  recordTagIds: readonly number[],
  aiSlotIds: readonly number[] | undefined,
  tagId: number,
  tagLabel: string | undefined,
  slots: DiscoveryTagSlots | undefined,
  graph: DiscoveryTagGraph = EMPTY_TAG_GRAPH,
  platformTagLabels?: readonly string[],
): boolean {
  if (recordTagIds.includes(tagId)) return true;
  if (!tagLabel) return false;
  if (graph.concepts.length > 0 && platformTagLabels?.length) {
    const targetConcept = conceptTagKey(graph, tagLabel);
    if (platformTagLabels.some((label) => conceptTagKey(graph, label) === targetConcept)) {
      return true;
    }
  }
  if (!aiSlotIds?.length || !slots?.values.length) return false;
  const slotMatches = queryTagSlotMatches(slots, graph, tagLabel);
  if (slotMatches.size === 0) return false;
  return aiSlotIds.some((slotId) => slotMatches.has(slotId));
}

export function validSlotTier(ids: readonly number[], dictionary: DiscoveryTagSlots) {
  const counts = new Map<number, number>();
  for (const id of ids) {
    if (!Number.isInteger(id) || id < 0 || id >= dictionary.values.length) return false;
    const value = dictionary.values[id];
    const count = (counts.get(value.slot) ?? 0) + 1;
    if (count > dictionary.slots[value.slot].max) return false;
    counts.set(value.slot, count);
  }
  return true;
}
