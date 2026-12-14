import { fileBookCover, generalBookCover } from './generalBookCover';
import { normalizePublicBookMetadataAlias, type PublicBookPlatformId } from './publicBookMetadataSchema';
import { groupPublicBookWorks, platformWorkKey } from './readBooks';
import { finishDiscoveryTiming, startDiscoveryTiming } from './myPagePerformance';
import { sampleDiscoveryBooks, weightDiscoveryPlatformMix } from './discoveryCandidateWeights';
import { getHangulInitials, isHangulInitialQuery, normalizeHangulSearchText } from './hangulSearch';
import { EMPTY_TAG_GRAPH, parseDiscoveryTagGraph, type DiscoveryTagGraph } from './discoveryTagGraph';
import {
  EMPTY_TAG_SLOTS,
  getRecommendationBonusFeatures,
  getRecommendationFeatures,
  SECONDARY_FACTOR,
  parseDiscoveryTagSlots,
  validSlotTier,
  type DiscoveryTagSlots,
  type RecommendationFeatureKey,
  type RecommendationTagSource,
} from './discoveryTagSlots';

export type DiscoveryBook = {
  id: string;
  title: string;
  coverUrl: string | null;
  platforms: Array<{ id: PublicBookPlatformId; label: string; url: string }>;
  aiOnly?: boolean;
  coverPlatform?: Exclude<PublicBookPlatformId, 'general'>;
  genre: string | null;
  tags: string[];
  /** Search and filters always see the union, primary first. */
  aiSlots?: number[];
  aiSecondary?: number[];
  popularity: number | null;
  sourceCount: number | null;
  author?: string;
  synopsis?: { workId: string; shard: string };
};

export const DISCOVERY_INDEX_PATH = '/catalog/discovery.v1.json';

export const platformLabels: Record<PublicBookPlatformId, string> = {
  series: '네이버 시리즈',
  kakao: '카카오페이지',
  novelpia: '노벨피아',
  general: '일반도서',
};

const isObject = (value: unknown): value is Record<string, unknown> => (
  value !== null && typeof value === 'object' && !Array.isArray(value)
);
const isText = (value: unknown, max: number): value is string => (
  typeof value === 'string' && value.trim().length > 0 && value.length <= max
);
const isHttps = (value: unknown, max: number): value is string => {
  if (!isText(value, max) || !value.startsWith('https://')) return false;
  try { return Boolean(new URL(value).hostname); } catch { return false; }
};
const isMetric = (value: unknown, max = Number.MAX_SAFE_INTEGER): value is number | null => (
  value === null || (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= max)
);
const isIndex = (value: unknown, total: number): value is number => (
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value < total
);
const isDictionary = (value: unknown, max: number): value is string[] => (
  Array.isArray(value) && value.every((item) => isText(item, max)) && new Set(value).size === value.length
);
const isPlatformId = (value: unknown): value is PublicBookPlatformId => (
  typeof value === 'string' && Object.hasOwn(platformLabels, value)
);
const invalidIndex = (): never => { throw new Error('Invalid discovery index'); };
const synopsisHash = /^[0-9a-f]{64}$/;
/** The tag relation dictionary published with these rows (exact matching only when absent). */
export function getDiscoveryTagGraph(rows: readonly DiscoveryBook[]): DiscoveryTagGraph {
  // Stored on the parsed array itself rather than in a module-level registry,
  // so it follows the rows even when this module is instantiated twice.
  return (rows as { tagGraph?: DiscoveryTagGraph }).tagGraph ?? EMPTY_TAG_GRAPH;
}

/** The AI slot vocabulary published with these rows (empty when absent). */
export function getDiscoveryTagSlots(rows: readonly DiscoveryBook[]): DiscoveryTagSlots {
  return (rows as { tagSlots?: DiscoveryTagSlots }).tagSlots ?? EMPTY_TAG_SLOTS;
}

export function parseDiscoveryIndex(value: unknown): DiscoveryBook[] {
  if (!isObject(value) || value.schemaVersion !== 1 || !isText(value.generation, 128)
    || !isDictionary(value.genres, 100) || !isDictionary(value.tags, 100)
    || !Array.isArray(value.books)) return invalidIndex();

  const { genres, tags, books, details, synopsisShards, tagGraph, tagSlots: rawTagSlots, aiSlots: rawAiSlots } = value;
  // The dictionary only widens tag search: a malformed one is dropped (exact
  // matching) instead of taking the whole index, and synopsis recovery, down.
  let graph: DiscoveryTagGraph | undefined;
  if (tagGraph !== undefined) {
    try {
      graph = parseDiscoveryTagGraph(tagGraph);
    } catch (error) {
      console.warn('Ignoring the discovery tag graph', error);
    }
  }
  let slots: DiscoveryTagSlots | undefined;
  let parsedAiSlots: Array<number[] | undefined> | undefined;
  const secondary = value.aiSecondary;
  const parsedSecondary: number[][] = [];
  if (rawTagSlots !== undefined || rawAiSlots !== undefined || secondary !== undefined) {
    try {
      if (rawTagSlots === undefined) throw new Error('Missing tagSlots dictionary');
      const candidateSlots = parseDiscoveryTagSlots(rawTagSlots);
      if (!Array.isArray(rawAiSlots) || rawAiSlots.length !== books.length) {
        throw new Error('Invalid aiSlots alignment');
      }
      if (secondary !== undefined && (!Array.isArray(secondary) || secondary.length !== books.length)) {
        throw new Error('Invalid aiSecondary alignment');
      }
      let rejectedRows = 0;
      parsedAiSlots = rawAiSlots.map((entry, index) => {
        const extra = Array.isArray(secondary) ? secondary[index] ?? [] : [];
        if (!Array.isArray(extra) || extra.length > 16 || (entry === null && extra.length)) {
          rejectedRows++;
          return undefined;
        }
        if (entry === null) return undefined;
        if (
          !Array.isArray(entry)
          || entry.length + extra.length > 16
          || !validSlotTier(entry, candidateSlots) || !validSlotTier(extra, candidateSlots)
          || new Set([...entry, ...extra]).size !== entry.length + extra.length
        ) {
          rejectedRows++;
          return undefined;
        }
        if (extra.length) parsedSecondary[index] = extra;
        return [...entry, ...extra] as number[];
      });
      if (rejectedRows) {
        if (!parsedAiSlots.some(Boolean)) throw new Error('No usable AI assignments');
        console.warn('Ignoring invalid AI assignments', rejectedRows);
      }
      slots = candidateSlots;
    } catch (error) {
      console.warn('Ignoring the discovery tag slots', error);
      slots = undefined;
      parsedAiSlots = undefined;
    }
  }
  if (details !== undefined && (!Array.isArray(details) || details.length !== books.length)) return invalidIndex();
  if (synopsisShards !== undefined && (!isDictionary(synopsisShards, 64)
    || !synopsisShards.every((hash) => synopsisHash.test(hash)))) return invalidIndex();
  const ids = new Set<string>();
  const parsed = books.map((row, index): DiscoveryBook => {
    if (!Array.isArray(row) || row.length !== 8) return invalidIndex();
    const [id, title, coverUrl, rawPlatforms, genre, rawTags, popularity, sourceCount] = row;
    if (!isText(id, 500) || ids.has(id) || !isText(title, 500)
      || (coverUrl !== null && !isHttps(coverUrl, 2000))
      || !Array.isArray(rawPlatforms) || rawPlatforms.length > 3
      || (!rawPlatforms.length && !parsedAiSlots?.[index]?.length)
      || (genre !== null && !isIndex(genre, genres.length))
      || !Array.isArray(rawTags) || rawTags.length > 64
      || !isMetric(popularity, 10_000) || !isMetric(sourceCount)) return invalidIndex();
    ids.add(id);

    const detail: unknown = details?.[index];
    let author: string | undefined;
    let synopsis: DiscoveryBook['synopsis'];
    if (detail !== undefined) {
      if (!Array.isArray(detail) || detail.length !== 2) return invalidIndex();
      const [name, shard] = detail;
      if (name !== null) {
        if (!isText(name, 200)) return invalidIndex();
        author = name;
      }
      if (shard !== null) {
        if (!synopsisShards || !isIndex(shard, synopsisShards.length)) return invalidIndex();
        synopsis = { workId: id, shard: synopsisShards[shard] };
      }
    }

    const platformIds = new Set<PublicBookPlatformId>();
    const platforms = rawPlatforms.map((platform) => {
      if (!Array.isArray(platform) || platform.length !== 2
        || !isPlatformId(platform[0]) || !isHttps(platform[1], 1000)
        || platformIds.has(platform[0])) return invalidIndex();
      const [id, url] = platform;
      platformIds.add(id);
      return { id, label: platformLabels[id], url };
    });
    const managed = platforms.every(p => p.id === 'general') ? generalBookCover(id) : null;
    const fallback = !managed && !coverUrl ? fileBookCover(id) : null;
    const workAiSlots = parsedAiSlots?.[index];
    return {
      id, title, platforms,
      coverUrl: managed ?? coverUrl ?? fallback?.url ?? null,
      ...(!platforms.length && fallback?.platform && { coverPlatform: fallback.platform }),
      ...(!platforms.length && { aiOnly: true }),
      genre: genre === null ? null : genres[genre],
      tags: rawTags.map((index) => isIndex(index, tags.length) ? tags[index] : invalidIndex()),
      ...(workAiSlots !== undefined && { aiSlots: workAiSlots }),
      ...(workAiSlots && parsedSecondary[index] && { aiSecondary: parsedSecondary[index] }),
      popularity, sourceCount,
      ...(author && { author }),
      ...(synopsis && { synopsis }),
    };
  });
  if (graph) attachTagGraph(parsed, graph);
  if (slots) attachTagSlots(parsed, slots);
  return parsed;
}

function attachTagGraph(rows: DiscoveryBook[], graph: DiscoveryTagGraph) {
  if (graph !== EMPTY_TAG_GRAPH) Object.defineProperty(rows, 'tagGraph', { value: graph });
}

function attachTagSlots(rows: DiscoveryBook[], slots: DiscoveryTagSlots) {
  if (slots !== EMPTY_TAG_SLOTS) Object.defineProperty(rows, 'tagSlots', { value: slots });
}

export function groupDiscoveryBooks(rows: readonly DiscoveryBook[]) {
  const platformKeys = (book: DiscoveryBook) => book.platforms.map(({ id, url }) => platformWorkKey(id, url));
  const { findTitle } = groupPublicBookWorks(rows.map((book) => ({ titleKey: book.id, platformWorkKeys: platformKeys(book) })));
  const groups = new Map<string, DiscoveryBook[]>();
  for (const book of rows) {
    const root = findTitle(book.id);
    const group = groups.get(root);
    if (group) group.push(book);
    else groups.set(root, [book]);
  }

  const byId = new Map<string, DiscoveryBook>();
  const equivalents = new Map<string, string[]>();
  const platforms = new Map<string, string>();
  const books: DiscoveryBook[] = [];
  for (const [root, group] of groups) {
    const selected = group.find((book) => book.id === root)!;
    const links = new Map<string, DiscoveryBook['platforms'][number]>();
    for (const book of [selected, ...group.filter((book) => book !== selected)]) {
      book.platforms.forEach((platform) => {
        const key = platformWorkKey(platform.id, platform.url);
        links.set(key, platform);
        platforms.set(key, root);
      });
    }
    const conflict = group.length > 1 && new Set(
      group.map(book => JSON.stringify([book.aiSlots, book.aiSecondary ?? []])),
    ).size > 1;
    const canonical = {
      ...selected,
      platforms: [...links.values()],
      ...(conflict && { aiSlots: undefined, aiSecondary: undefined }),
      author: selected.author ?? group.find((book) => book.author)?.author,
      synopsis: selected.synopsis ?? group.find((book) => book.synopsis)?.synopsis,
    };
    books.push(canonical);
    equivalents.set(root, group.map((book) => book.id).sort());
    for (const book of group) byId.set(book.id, canonical);
  }
  // Some unlinked titles include the author's name as a prefix. Require a unique
  // author + full title and preserve the old key for saved links and reviews.
  const authored = new Map<string, DiscoveryBook | null>();
  for (const book of books) {
    if (!book.author || !book.platforms.length) continue;
    const author = normalizePublicBookMetadataAlias(book.author);
    const title = normalizePublicBookMetadataAlias(book.title);
    if (author.length < 2 || title.length < 4) continue;
    const key = author + title;
    authored.set(key, authored.has(key) ? null : book);
  }
  const distinct = books.filter(book => {
    if (!book.aiOnly || book.author) return true;
    const target = authored.get(normalizePublicBookMetadataAlias(book.title));
    if (!target || book.id !== normalizePublicBookMetadataAlias(book.title)) return true;
    byId.set(book.id, target);
    equivalents.get(target.id)!.push(book.id);
    equivalents.delete(book.id);
    return false;
  });
  // The grouped list carries the dictionary too, so any reader of `books` sees it.
  const tagGraph = getDiscoveryTagGraph(rows);
  const tagSlots = getDiscoveryTagSlots(rows);
  attachTagGraph(distinct, tagGraph);
  attachTagSlots(distinct, tagSlots);
  return { books: distinct, byId, equivalents, platforms, tagGraph, tagSlots };
}

const groupedDiscoveryCache = new WeakMap<readonly DiscoveryBook[], ReturnType<typeof groupDiscoveryBooks>>();

export function getGroupedBookDiscovery(rows: readonly DiscoveryBook[]) {
  const cached = groupedDiscoveryCache.get(rows);
  if (cached) return cached;
  const started = startDiscoveryTiming();
  const grouped = groupDiscoveryBooks(rows);
  finishDiscoveryTiming('grouping', started);
  groupedDiscoveryCache.set(rows, grouped);
  return grouped;
}

type DiscoveryAuthor = { label: string; searchName: string; initials: string; books: Set<DiscoveryBook> };
const discoveryAuthors = new WeakMap<readonly DiscoveryBook[], Map<string, DiscoveryAuthor>>();
const normalizeAuthor = (name: string) => name.trim().normalize('NFC').toLowerCase();

function getDiscoveryAuthors(rows: readonly DiscoveryBook[]) {
  let index = discoveryAuthors.get(rows);
  if (!index) {
    index = new Map();
    const { byId } = getGroupedBookDiscovery(rows);
    for (const row of rows) {
      const book = byId.get(row.id);
      if (!row.author || !book) continue;
      const name = normalizeAuthor(row.author);
      let entry = index.get(name);
      if (!entry) {
        const searchName = normalizeHangulSearchText(row.author);
        entry = { label: row.author, searchName, initials: getHangulInitials(searchName), books: new Set() };
        index.set(name, entry);
      }
      entry.books.add(book);
    }
    discoveryAuthors.set(rows, index);
  }
  return index;
}

export function getDiscoveryAuthorBooks(rows: readonly DiscoveryBook[], author: string): ReadonlySet<DiscoveryBook> | undefined {
  return getDiscoveryAuthors(rows).get(normalizeAuthor(author))?.books;
}

export function searchDiscoveryAuthors(rows: readonly DiscoveryBook[], rawQuery: string) {
  const query = normalizeHangulSearchText(rawQuery);
  if (!query) return [];
  const initials = isHangulInitialQuery(query);
  const matches = [...getDiscoveryAuthors(rows).values()].filter((entry) => (
    initials ? entry.initials.startsWith(query) : entry.searchName.includes(query)
  ));
  const rank = ({ searchName }: DiscoveryAuthor) => searchName === query ? 0 : searchName.startsWith(query) ? 1 : 2;
  return matches.sort((a, b) => (initials ? 0 : rank(a) - rank(b))
    || b.books.size - a.books.size || a.label.localeCompare(b.label, 'ko'));
}

type RelatedFeatureHit = { book: DiscoveryBook; weight: number };
type RelatedFeatureIndex = Map<RecommendationFeatureKey, RelatedFeatureHit[]>;
const discoveryBooksByTag = new WeakMap<
  readonly DiscoveryBook[],
  WeakMap<RecommendationTagSource, RelatedFeatureIndex>
>();
const discoveryBooksByBonusFeature = new WeakMap<
  readonly DiscoveryBook[],
  WeakMap<DiscoveryTagSlots, RelatedFeatureIndex>
>();

function getRelatedFeatureIndex(books: readonly DiscoveryBook[], source: RecommendationTagSource) {
  let bySource = discoveryBooksByTag.get(books);
  if (!bySource) discoveryBooksByTag.set(books, bySource = new WeakMap());
  const cached = bySource.get(source);
  if (cached) return cached;

  const booksByFeature: RelatedFeatureIndex = new Map();
  for (const book of books) {
    for (const [featureKey, weight] of getRecommendationFeatures(book.tags, book.aiSlots, source, book.aiSecondary)) {
      const matches = booksByFeature.get(featureKey);
      const hit = { book, weight };
      if (matches) matches.push(hit);
      else booksByFeature.set(featureKey, [hit]);
    }
  }
  bySource.set(source, booksByFeature);
  return booksByFeature;
}

function getRelatedBonusFeatureIndex(books: readonly DiscoveryBook[], slots: DiscoveryTagSlots) {
  let bySlots = discoveryBooksByBonusFeature.get(books);
  if (!bySlots) discoveryBooksByBonusFeature.set(books, bySlots = new WeakMap());
  const cached = bySlots.get(slots);
  if (cached) return cached;

  const booksByFeature: RelatedFeatureIndex = new Map();
  for (const book of books) {
    for (const [featureKey, weight] of getRecommendationBonusFeatures(book.aiSlots, slots, book.aiSecondary)) {
      const matches = booksByFeature.get(featureKey);
      const hit = { book, weight };
      if (matches) matches.push(hit);
      else booksByFeature.set(featureKey, [hit]);
    }
  }
  bySlots.set(slots, booksByFeature);
  return booksByFeature;
}

function addRelatedFeatureScores(
  booksByFeature: RelatedFeatureIndex,
  currentFeatures: ReadonlyMap<RecommendationFeatureKey, number>,
  currentId: string,
  scores: Map<DiscoveryBook, number>,
  onlyEligible = false,
  currentSecondary?: readonly number[],
) {
  const eligible = new Set<DiscoveryBook>();
  for (const [featureKey, currentWeight] of currentFeatures) {
    const matches = booksByFeature.get(featureKey);
    if (!matches) continue;
    const baseWeight = 1 / Math.log2(matches.length + 1);
    for (const { book, weight: candidateWeight } of matches) {
      if (book.id !== currentId && (!onlyEligible || scores.has(book))) {
        if (currentSecondary && (typeof featureKey !== 'number' || !currentSecondary.includes(featureKey)
          || !book.aiSecondary?.includes(featureKey))) eligible.add(book);
        scores.set(book, (scores.get(book) ?? 0) + baseWeight * currentWeight * candidateWeight);
      }
    }
  }
  if (currentSecondary) {
    for (const book of scores.keys()) if (!eligible.has(book)) scores.delete(book);
  }
}

function drawRelatedDiscoveryBooks(
  scores: ReadonlyMap<DiscoveryBook, number>,
  current: DiscoveryBook,
  rotationSeed: number,
  rotateWithoutPlatformBonus: boolean,
) {
  const sameGenre = (book: DiscoveryBook) => Number(current.genre !== null && book.genre === current.genre);
  // Some Kakao URLs have the filename parameter encoded into the asset key and return 404.
  const missingCoverFactor = 0.8;
  const ranked = Array.from(scores, ([book, score]): [DiscoveryBook, number] => {
    const covered = book.coverUrl && !/^https:\/\/dn-img-page\.kakao\.com\/download\/resource\?kid=[^&]+%26filename%3D/i.test(book.coverUrl);
    return [book, covered ? score : score * missingCoverFactor];
  }).sort(([a, scoreA], [b, scoreB]) => (
    scoreB - scoreA || sameGenre(b) - sameGenre(a) || (b.popularity ?? -1) - (a.popularity ?? -1)
    || a.id.localeCompare(b.id)
  ));
  const shown = 12;
  const cutoff = (ranked[Math.min(shown, ranked.length) - 1]?.[1] ?? 0) * 0.8;
  // Give strong tag matches more influence here than in personalized recommendations.
  const eligible = ranked.filter(([, score]) => score >= cutoff)
    .map(([book, score]): [DiscoveryBook, number] => [book, score ** 4]);
  const weighted = weightDiscoveryPlatformMix(eligible);
  return weighted || (rotateWithoutPlatformBonus && eligible.length > shown)
    ? sampleDiscoveryBooks(weighted ?? eligible, rotationSeed, shown)
    : ranked.slice(0, shown).map(([book]) => book);
}

export function getRelatedDiscoveryBooks(
  books: readonly DiscoveryBook[],
  current: DiscoveryBook,
  rotationSeed = 0,
  graph = getDiscoveryTagGraph(books),
  slots = getDiscoveryTagSlots(books),
) {
  const aiFeatures = getRecommendationFeatures(current.tags, current.aiSlots, slots, current.aiSecondary);
  const source = aiFeatures.size ? slots : graph;
  const features = aiFeatures.size ? aiFeatures : getRecommendationFeatures(current.tags, current.aiSlots, source, current.aiSecondary);
  if (!features.size) return [];

  const scores = new Map<DiscoveryBook, number>();
  addRelatedFeatureScores(getRelatedFeatureIndex(books, source), features, current.id, scores, false, aiFeatures.size ? current.aiSecondary : undefined);
  if (aiFeatures.size > 0) {
    const bonusFeatures = getRecommendationBonusFeatures(current.aiSlots, slots, current.aiSecondary);
    if (bonusFeatures.size > 0) {
      addRelatedFeatureScores(getRelatedBonusFeatureIndex(books, slots), bonusFeatures, current.id, scores, true);
    }
  }
  return drawRelatedDiscoveryBooks(scores, current, rotationSeed, aiFeatures.size > 0);
}

export function getMaterialDiscoveryBooks(
  books: readonly DiscoveryBook[],
  current: DiscoveryBook,
  related: readonly DiscoveryBook[],
  rotationSeed = 0,
  slots = getDiscoveryTagSlots(books),
) {
  const materials = [...new Set(current.aiSlots)].map((id) => slots.values[id])
    .filter((value) => value?.searchable && value.slotName === '소재');
  if (!materials.length) return { labels: [], books: [] };

  const booksByFeature = getRelatedFeatureIndex(books, slots);
  const excluded = new Set([current.id, ...related.map(({ id }) => id)]);
  const materialHits = materials.map(({ id }) => ({ id, hits: booksByFeature.get(id) ?? [] }))
    .sort((a, b) => b.hits.length - a.hits.length);
  const largestCount = materialHits[0].hits.length;
  const scores = new Map<DiscoveryBook, number>();
  // Score the rarest shared material, with a small bonus for each additional match.
  for (const { id, hits } of materialHits) {
    if (!hits.length) continue;
    const rarity = (1 + 0.25 * Math.log(largestCount / hits.length)) * (current.aiSecondary?.includes(id) ? SECONDARY_FACTOR : 1);
    for (const { book } of hits) {
      if (excluded.has(book.id)) continue;
      const materialScore = rarity * (book.aiSecondary?.includes(id) ? SECONDARY_FACTOR : 1);
      const previous = scores.get(book);
      scores.set(book, previous === undefined ? materialScore : Math.max(previous, materialScore) + 0.15);
    }
  }

  const otherFeatures = getRecommendationFeatures(current.tags, current.aiSlots, slots, current.aiSecondary);
  for (const { id } of materials) otherFeatures.delete(id);
  addRelatedFeatureScores(booksByFeature, otherFeatures, current.id, scores, true);
  const bonusFeatures = getRecommendationBonusFeatures(current.aiSlots, slots, current.aiSecondary);
  if (bonusFeatures.size > 0) {
    addRelatedFeatureScores(getRelatedBonusFeatureIndex(books, slots), bonusFeatures, current.id, scores, true);
  }
  return {
    labels: materials.map(({ label }) => label),
    books: drawRelatedDiscoveryBooks(scores, current, rotationSeed, true),
  };
}

export function resolveReadBookDiscovery(
  catalog: ReturnType<typeof groupDiscoveryBooks>,
  book: { id: string; equivalentTitleKeys?: string[]; platformWorkKeys?: string[] },
) {
  const links = book.platformWorkKeys ?? [];
  const platformIds = new Set(links.flatMap((key) => {
    const id = catalog.platforms.get(key);
    return id === undefined ? [] : [id];
  }));
  if (platformIds.size === 1) return { book: catalog.byId.get([...platformIds][0]), blocked: false };
  if (links.length) return { blocked: true };
  const titles = new Set([book.id, ...(book.equivalentTitleKeys ?? [])].flatMap((id) => {
    const entry = catalog.byId.get(id);
    return entry ? [entry] : [];
  }));
  if (titles.size > 1) return { blocked: true };
  return { book: [...titles][0], blocked: false };
}

export function createDiscoveryLoader(fetchIndex: (retry: boolean) => Promise<unknown>) {
  let pending: Promise<DiscoveryBook[]> | undefined;
  let retry = false;
  return () => {
    pending ??= Promise.resolve().then(() => fetchIndex(retry)).then((value) => {
      const started = startDiscoveryTiming();
      const result = parseDiscoveryIndex(value);
      finishDiscoveryTiming('validation', started);
      return result;
    }).catch((error) => {
      retry = true;
      pending = undefined;
      throw error;
    });
    return pending;
  };
}

async function fetchDiscoveryIndex(retry: boolean) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20_000);
  try {
    const response = await fetch(DISCOVERY_INDEX_PATH, {
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
      cache: retry ? 'reload' : 'default',
    });
    if (!response.ok) throw new Error(`Discovery index unavailable: ${response.status}`);
    const started = startDiscoveryTiming();
    const result = await response.json();
    finishDiscoveryTiming('json', started);
    return result;
  } finally {
    clearTimeout(timer);
  }
}

export const loadBookDiscovery = createDiscoveryLoader(fetchDiscoveryIndex);

const pendingSynopsisShards = new Map<string, Promise<Record<string, unknown> | undefined>>();

function readSynopsisShard(shard: string) {
  const pending = pendingSynopsisShards.get(shard);
  if (pending) return pending;
  const request = (async () => {
    const response = await fetch(`/catalog/synopses/${shard}.json`, { signal: AbortSignal.timeout(10_000) });
    if (response.status === 404) return undefined;
    if (!response.ok) throw new Error('Synopsis unavailable');
    const payload: unknown = await response.json();
    if (!isObject(payload)) throw new Error('Invalid synopsis shard');
    return payload;
  })().finally(() => pendingSynopsisShards.delete(shard));
  pendingSynopsisShards.set(shard, request);
  return request;
}

export async function loadDiscoverySynopsis(
  reference: NonNullable<DiscoveryBook['synopsis']>,
  platformKeys: readonly string[],
  signal: AbortSignal,
): Promise<string | null> {
  const read = async ({ shard, workId }: typeof reference) => {
    if (!synopsisHash.test(shard)) throw new Error('Invalid synopsis shard');
    const payload = await readSynopsisShard(shard);
    signal.throwIfAborted();
    if (payload === undefined) return undefined;
    if (!Object.hasOwn(payload, workId) || !isText(payload[workId], 20_000)) {
      throw new Error('Invalid synopsis');
    }
    return payload[workId];
  };
  const result = await read(reference);
  if (result !== undefined) return result;
  if (!platformKeys.length) return null;
  // A deploy may replace a shard referenced by an already-open app.
  const refreshedIndex = parseDiscoveryIndex(await fetchDiscoveryIndex(true));
  signal.throwIfAborted();
  const grouped = getGroupedBookDiscovery(refreshedIndex);
  const matches = new Set(platformKeys.flatMap((key) => {
    const id = grouped.platforms.get(key);
    return id === undefined ? [] : [id];
  }));
  if (matches.size !== 1) return null;
  const [currentId] = matches;
  const current = grouped.byId.get(currentId)?.synopsis;
  if (!current) return null;
  if (current.shard === reference.shard) throw new Error('Synopsis unavailable');
  const refreshed = await read(current);
  if (refreshed === undefined) throw new Error('Synopsis unavailable');
  return refreshed;
}
