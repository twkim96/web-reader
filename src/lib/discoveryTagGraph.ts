// Search-time tag expansion over the file_check tag relation dictionary.
// The dictionary arrives in the discovery index as `tagGraph`; its owner and
// validation live in file_check `backend/tag_graph.py`. Raw tags are never
// rewritten: a query expands to its exact tag, the concept's aliases, and the
// concepts its one-hop relations point to (no chaining).

export const TAG_TIER_EXACT = 0;
export const TAG_TIER_SYNONYM = 1;
export const TAG_TIER_NARROWER = 2;
export const TAG_TIER_RELATED = 3;
export type TagTier = 0 | 1 | 2 | 3;

type Concept = {
  label: string;
  keys: string[];
  relations: Array<{ target: number; tier: 2 | 3; weight: number }>;
};

export type DiscoveryTagGraph = {
  version: string | null;
  synonymWeight: number;
  concepts: Concept[];
  conceptByKey: Map<string, number>;
};

export type TagTerm = { tier: TagTier; weight: number };
export type TagTerms = ReadonlyMap<string, TagTerm>;

export const EMPTY_TAG_GRAPH: DiscoveryTagGraph = {
  version: null, synonymWeight: 0.95, concepts: [], conceptByKey: new Map(),
};

const keyCache = new Map<string, string>();

/**
 * Same key as file_check `tag_key`: NFKC, lower case, no whitespace, no leading `#`.
 * The whitespace set is the union of Python `str.split()` and JS `\s`, so both
 * sides drop the same characters (BOM, U+001C–U+001F, U+0085 included).
 * Python `casefold` and JS `toLowerCase` still differ on a few non-Korean
 * letters (ß, final sigma); platform tags do not use them.
 */
export function tagKey(tag: string) {
  let key = keyCache.get(tag);
  if (key === undefined) {
    key = tag.normalize('NFKC').toLowerCase().replace(/[\s\x1c-\x1f\x85]+/gu, '').replace(/^#+/u, '');
    if (keyCache.size < 20_000) keyCache.set(tag, key);
  }
  return key;
}

const invalid = (): never => { throw new Error('Invalid discovery tag graph'); };
const isLabel = (value: unknown): value is string => (
  typeof value === 'string' && value.length <= 100 && tagKey(value).length > 0
);
const isWeight = (value: unknown): value is number => (
  typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 1
);

export function parseDiscoveryTagGraph(value: unknown): DiscoveryTagGraph {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return invalid();
  const { version, synonymWeight, concepts } = value as Record<string, unknown>;
  if (typeof version !== 'string' || !version.trim() || version.length > 64 || !isWeight(synonymWeight)
    || !Array.isArray(concepts)) return invalid();
  const conceptByKey = new Map<string, number>();
  const parsed = concepts.map((row, index): Concept => {
    if (!Array.isArray(row) || row.length !== 3) return invalid();
    const [label, aliases, relations] = row;
    if (!isLabel(label) || !Array.isArray(aliases) || !aliases.every(isLabel) || !Array.isArray(relations)) return invalid();
    const keys = [label, ...aliases].map(tagKey);
    for (const key of keys) {
      if (conceptByKey.has(key)) return invalid();
      conceptByKey.set(key, index);
    }
    const targets = new Set<number>();
    return {
      label, keys,
      relations: relations.map((relation) => {
        if (!Array.isArray(relation) || relation.length !== 3) return invalid();
        const [target, tier, weight] = relation;
        if (typeof target !== 'number' || !Number.isSafeInteger(target) || target < 0 || target >= concepts.length
          || target === index || targets.has(target) || (tier !== TAG_TIER_NARROWER && tier !== TAG_TIER_RELATED)
          || !isWeight(weight) || weight === 1) return invalid();
        targets.add(target);
        return { target, tier, weight };
      }),
    };
  });
  return { version, synonymWeight, concepts: parsed, conceptByKey };
}

/** Matching key of a tag's concept, so alias spellings count as one tag. */
export function conceptTagKey(graph: DiscoveryTagGraph, tag: string) {
  const key = tagKey(tag);
  const concept = graph.conceptByKey.get(key);
  return concept === undefined ? key : graph.concepts[concept].keys[0];
}

export function expandDiscoveryTag(graph: DiscoveryTagGraph, query: string): TagTerms {
  const queryKey = tagKey(query);
  const terms = new Map<string, TagTerm>();
  if (!queryKey) return terms;
  terms.set(queryKey, { tier: TAG_TIER_EXACT, weight: 1 });
  const offer = (key: string, term: TagTerm) => {
    const current = terms.get(key);
    if (!current || term.tier < current.tier || (term.tier === current.tier && term.weight > current.weight)) {
      terms.set(key, term);
    }
  };
  const index = graph.conceptByKey.get(queryKey);
  if (index === undefined) return terms;
  const concept = graph.concepts[index];
  for (const key of concept.keys) offer(key, { tier: TAG_TIER_SYNONYM, weight: graph.synonymWeight });
  for (const { target, tier, weight } of concept.relations) {
    for (const key of graph.concepts[target].keys) offer(key, { tier, weight });
  }
  return terms;
}

/** Best tier among a book's tags for one expanded query, or undefined when none match. */
export function bestTagTier(tags: readonly string[], terms: TagTerms): TagTier | undefined {
  let best: TagTier | undefined;
  for (const tag of tags) {
    const term = terms.get(tagKey(tag));
    if (term && (best === undefined || term.tier < best)) {
      best = term.tier;
      if (best === TAG_TIER_EXACT) break;
    }
  }
  return best;
}

export type TagSearch = {
  /** Tags whose label contains the typed `#query` (the autocomplete set). */
  typedLabels?: ReadonlySet<string>;
  /**
   * Tier of a substring-only match from `typedLabels`. Exact while the query is
   * still being typed; narrower once the query is a complete tag or concept, so
   * `#공포` and the `공포` chip rank the same books the same way.
   */
  typedLabelTier?: TagTier;
  /** Expansion of the typed `#query` itself. */
  typed?: TagTerms;
  /** One expansion per selected tag chip; a book must match every chip. */
  selected: readonly TagTerms[];
};

/** Tier of one tag for the typed `#query`: the dictionary tier wins over a substring match. */
function typedTagTier(tag: string, search: TagSearch): TagTier | undefined {
  const term = search.typed?.get(tagKey(tag));
  if (term) return term.tier;
  return search.typedLabels?.has(tag) ? search.typedLabelTier ?? TAG_TIER_EXACT : undefined;
}

/**
 * Tier of a book for the active tag search, or undefined when it does not
 * qualify. With several criteria the weakest one decides (the book is only as
 * relevant as its loosest match); without tag criteria every book is exact.
 */
export function tagSearchTier(tags: readonly string[], search: TagSearch): TagTier | undefined {
  let tier: TagTier = TAG_TIER_EXACT;
  if (search.typedLabels || search.typed) {
    let typed: TagTier | undefined;
    for (const tag of tags) {
      const candidate = typedTagTier(tag, search);
      if (candidate !== undefined && (typed === undefined || candidate < typed)) typed = candidate;
      if (typed === TAG_TIER_EXACT) break;
    }
    if (typed === undefined) return undefined;
    tier = typed;
  }
  for (const terms of search.selected) {
    const selected = bestTagTier(tags, terms);
    if (selected === undefined) return undefined;
    if (selected > tier) tier = selected;
  }
  return tier;
}

/**
 * Result group of a tier: exact and same-meaning matches form one group (the
 * list shows them together), narrower and related matches get their own.
 */
export const tagTierGroup = (tier: TagTier) => (tier <= TAG_TIER_SYNONYM ? TAG_TIER_EXACT : tier);

/**
 * Best tier at which one tag answers the active search, or undefined when it is
 * not part of it; result rows show tags in this order. A bare `#` (no typed
 * query yet) highlights nothing, since every tag would match it.
 */
export function searchedTagTier(tag: string, search: TagSearch): TagTier | undefined {
  const key = tagKey(tag);
  let best = search.typed ? typedTagTier(tag, search) : undefined;
  for (const terms of search.selected) {
    const term = terms.get(key);
    if (term && (best === undefined || term.tier < best)) best = term.tier;
  }
  return best;
}
