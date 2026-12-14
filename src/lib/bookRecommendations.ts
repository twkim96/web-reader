import { getGroupedBookDiscovery, resolveReadBookDiscovery, type DiscoveryBook } from './bookDiscovery';
import { sampleDiscoveryBooks, weightDiscoveryPlatformMix } from './discoveryCandidateWeights';
import { MY_PAGE_DASHBOARD_BOOK_LIMIT } from './myPageSocial';
import { platformWorkKey, type ReadBook } from './readBooks';
import { getPublicBookMetadataAliasCandidates } from './publicBookMetadataSchema';
import { EMPTY_TAG_GRAPH, parseDiscoveryTagGraph, type DiscoveryTagGraph } from './discoveryTagGraph';
import {
  getRecommendationBonusFeatures,
  getRecommendationFeatures,
  SECONDARY_FACTOR,
  type DiscoveryTagSlots,
  type RecommendationFeatureKey,
  type RecommendationTagSource,
} from './discoveryTagSlots';

const minimumPopularity = 4_300;
// Bookstores have no comparable view/download metric.
const eligibleForRecommendation = (book: DiscoveryBook) => book.popularity === null
  ? book.aiOnly || book.platforms.some(platform => platform.id === 'general')
  : book.popularity >= minimumPopularity;
const maximumRecommendationCandidates = 50;
const minimumRelativeScore = 0.8;
const tagFrequencySmoothing = 30;
const legacyRecommendationTagGraph = parseDiscoveryTagGraph({
  version: 'legacy-recommendations',
  synonymWeight: EMPTY_TAG_GRAPH.synonymWeight,
  concepts: [
    ['성장', ['성장물', '성장판무'], []],
    ['회귀', ['회귀물', '판무회귀물'], []],
    ['빙의', ['빙의물'], []],
    ['환생', ['환생물', '환생판무'], []],
    ['복수', ['복수물', '복수극'], []],
    ['차원이동', ['차원이동물'], []],
    ['전문직', ['전문직물', '전문직판무'], []],
    ['탑등반', ['탑등반물'], []],
    ['귀환', ['귀환물'], []],
    ['재벌', ['재벌물'], []],
    ['영지', ['영지물'], []],
    ['힐링', ['힐링물'], []],
  ],
});

type Candidate = { book: DiscoveryBook; featureWeight: number; tagCountWeight: number };
type TagEntry = { specificity: number; candidates: Candidate[] };
const tagIndexCache = new WeakMap<
  readonly DiscoveryBook[],
  WeakMap<RecommendationTagSource, Map<RecommendationFeatureKey, TagEntry>>
>();
const bonusTagIndexCache = new WeakMap<
  readonly DiscoveryBook[],
  WeakMap<DiscoveryTagSlots, Map<RecommendationFeatureKey, TagEntry>>
>();

function getBonusTagIndex(books: readonly DiscoveryBook[], slots: DiscoveryTagSlots) {
  let bySlots = bonusTagIndexCache.get(books);
  if (!bySlots) bonusTagIndexCache.set(books, bySlots = new WeakMap());
  const cached = bySlots.get(slots);
  if (cached) return cached;

  const counts = new Map<RecommendationFeatureKey, { frequency: number; candidates: Candidate[] }>();
  let taggedBookCount = 0;
  for (const book of books) {
    const coreFeatures = getRecommendationFeatures(book.tags, book.aiSlots, slots, book.aiSecondary);
    if (!coreFeatures.size) continue;
    taggedBookCount += 1;
    const bonusFeatures = getRecommendationBonusFeatures(book.aiSlots, slots, book.aiSecondary);
    if (!bonusFeatures.size) continue;
    const extraFeatures = Math.max(0, coreFeatures.size - 6);
    const eligible = eligibleForRecommendation(book);
    const tagCountWeight = eligible ? Math.max(2 / 3, Math.sqrt(12 / (12 + extraFeatures))) : 0;
    for (const [featureKey, featureWeight] of bonusFeatures) {
      const entry = counts.get(featureKey) ?? { frequency: 0, candidates: [] };
      entry.frequency += 1;
      if (eligible) entry.candidates.push({ book, featureWeight, tagCountWeight });
      counts.set(featureKey, entry);
    }
  }
  const tags = new Map<RecommendationFeatureKey, TagEntry>();
  for (const [featureKey, { frequency, candidates }] of counts) {
    const specificity = 0.5 + Math.log((taggedBookCount + tagFrequencySmoothing) / (frequency + tagFrequencySmoothing));
    tags.set(featureKey, { specificity, candidates });
  }
  bySlots.set(slots, tags);
  return tags;
}

function getSeedBonusInterests(seeds: ReadonlySet<DiscoveryBook>, slots: DiscoveryTagSlots) {
  const interests = new Map<RecommendationFeatureKey, number>();
  for (const book of seeds) {
    const coreFeatures = getRecommendationFeatures(book.tags, book.aiSlots, slots, book.aiSecondary);
    if (!coreFeatures.size) continue;
    const bonusFeatures = getRecommendationBonusFeatures(book.aiSlots, slots, book.aiSecondary);
    if (!bonusFeatures.size) continue;
    const contribution = 1 / Math.sqrt(coreFeatures.size);
    for (const [featureKey, featureWeight] of bonusFeatures) {
      interests.set(featureKey, (interests.get(featureKey) ?? 0) + contribution * featureWeight);
    }
  }
  return interests;
}

function getTagIndex(books: readonly DiscoveryBook[], source: RecommendationTagSource) {
  let bySource = tagIndexCache.get(books);
  if (!bySource) tagIndexCache.set(books, bySource = new WeakMap());
  const cached = bySource.get(source);
  if (cached) return cached;

  const counts = new Map<RecommendationFeatureKey, { frequency: number; candidates: Candidate[] }>();
  let taggedBookCount = 0;
  for (const book of books) {
    const features = getRecommendationFeatures(book.tags, book.aiSlots, source, book.aiSecondary);
    if (!features.size) continue;
    taggedBookCount += 1;
    const extraFeatures = Math.max(0, features.size - 6);
    // Discount extra matching opportunities without rewarding sparsely tagged books.
    const eligible = eligibleForRecommendation(book);
    const tagCountWeight = eligible ? Math.max(2 / 3, Math.sqrt(12 / (12 + extraFeatures))) : 0;
    for (const [featureKey, featureWeight] of features) {
      const entry = counts.get(featureKey) ?? { frequency: 0, candidates: [] };
      entry.frequency += 1;
      if (eligible) entry.candidates.push({ book, featureWeight, tagCountWeight });
      counts.set(featureKey, entry);
    }
  }
  const tags = new Map<RecommendationFeatureKey, TagEntry>();
  for (const [featureKey, { frequency, candidates }] of counts) {
    // Smoothing caps the advantage of tags with very few examples.
    const specificity = 0.5 + Math.log((taggedBookCount + tagFrequencySmoothing) / (frequency + tagFrequencySmoothing));
    tags.set(featureKey, { specificity, candidates });
  }
  bySource.set(source, tags);
  return tags;
}

function getSeedInterests(seeds: ReadonlySet<DiscoveryBook>, source: RecommendationTagSource, primary = new Set<RecommendationFeatureKey>()) {
  const interests = new Map<RecommendationFeatureKey, number>();
  for (const book of seeds) {
    const features = getRecommendationFeatures(book.tags, book.aiSlots, source, book.aiSecondary);
    if (!features.size) continue;
    // A book with more labels should have less influence per feature.
    const contribution = 1 / Math.sqrt(features.size);
    for (const [featureKey, featureWeight] of features) {
      const secondary = typeof featureKey === 'number' && book.aiSecondary?.includes(featureKey);
      if (!secondary) primary.add(featureKey);
      // Account for the square root used when aggregating reader interests.
      interests.set(featureKey, (interests.get(featureKey) ?? 0) + contribution * featureWeight * (secondary ? SECONDARY_FACTOR : 1));
    }
  }
  return interests;
}

const general = (book: DiscoveryBook) => (!!book.aiOnly && !book.coverPlatform) || book.platforms.some(p => p.id === 'general');
const pools = new WeakMap<readonly DiscoveryBook[], { general: DiscoveryBook[]; serial: DiscoveryBook[] }>();

export function resolveShelfWorks(catalog: readonly DiscoveryBook[], files: readonly { name: string }[]) {
  const { byId } = getGroupedBookDiscovery(catalog);
  const shelf = new Set<DiscoveryBook>();
  for (const file of files) {
    const matches = new Set(getPublicBookMetadataAliasCandidates(file.name).flatMap(key => byId.get(key) ?? []));
    if (matches.size === 1) shelf.add([...matches][0]);
  }
  return [...shelf];
}

export function recommendDiscoveryBooks(
  catalog: readonly DiscoveryBook[], wishlist: readonly DiscoveryBook[], readBooks: readonly ReadBook[], rotationSeed?: number,
  shelf: readonly DiscoveryBook[] = [], hidden?: ReadonlySet<string>,
) {
  if (!wishlist.length && !readBooks.length && !shelf.length) return [];

  const grouped = getGroupedBookDiscovery(catalog);
  const { tagSlots } = grouped;
  const tagGraph = grouped.tagGraph === EMPTY_TAG_GRAPH ? legacyRecommendationTagGraph : grouped.tagGraph;
  const saved = wishlist.flatMap((book) => {
    const canonical = grouped.byId.get(book.id) ?? resolveReadBookDiscovery(grouped, {
      id: book.id, platformWorkKeys: book.platforms.map(({ id, url }) => platformWorkKey(id, url)),
    }).book;
    return canonical ? [canonical] : [];
  });
  const read = readBooks.flatMap((book) => {
    const canonical = resolveReadBookDiscovery(grouped, book).book;
    return canonical ? [canonical] : [];
  });
  const blocked = new Set<DiscoveryBook>();
  for (const id of hidden ?? []) {
    const book = grouped.byId.get(id);
    if (book) blocked.add(book);
  }
  const owned = [...new Set(shelf.flatMap(book => grouped.byId.get(book.id) ?? []))].filter(book => !blocked.has(book));
  const excluded = new Set([...saved, ...read, ...owned, ...blocked]);
  let pool = pools.get(grouped.books);
  if (!pool) {
    pool = { general: grouped.books.filter(general), serial: grouped.books.filter(book => !general(book)) };
    pools.set(grouped.books, pool);
  }
  const generalCount = owned.filter(general).length;
  const rank = (isGeneral: boolean, candidates: DiscoveryBook[]) => {
    const matches = (book: DiscoveryBook) => !blocked.has(book) && general(book) === isGeneral;
    const recent = (list: DiscoveryBook[]) => [...new Set(list.filter(matches))].slice(0, MY_PAGE_DASHBOARD_BOOK_LIMIT);
    const seeds = new Set([...recent(saved), ...recent(read), ...owned.filter(matches)]);
    return rankPool(candidates, seeds, excluded, tagSlots, tagGraph, rotationSeed);
  };
  if (!generalCount) return rank(false, pool.serial);
  if (generalCount === owned.length) return rank(true, pool.general);
  const regular = rank(true, pool.general);
  const serial = rank(false, pool.serial);
  const mixed: DiscoveryBook[] = [];
  let i = 0, j = 0;
  // Round the desired count for every prefix so the preview and full list agree.
  while (mixed.length < maximumRecommendationCandidates && (i < regular.length || j < serial.length)) {
    const target = Math.round((mixed.length + 1) * generalCount / owned.length);
    mixed.push(j >= serial.length || (i < regular.length && i < target) ? regular[i++] : serial[j++]);
  }
  return mixed;
}

function rankPool(
  books: readonly DiscoveryBook[], seeds: Set<DiscoveryBook>, excluded: Set<DiscoveryBook>,
  tagSlots: DiscoveryTagSlots, tagGraph: DiscoveryTagGraph, rotationSeed?: number,
) {
  const primary = new Set<RecommendationFeatureKey>();
  const eligibleMatches = new Set<DiscoveryBook>();
  const aiInterests = getSeedInterests(seeds, tagSlots, primary);
  const source = aiInterests.size ? tagSlots : tagGraph;
  const interests = aiInterests.size ? aiInterests : getSeedInterests(seeds, source);
  if (!interests.size) return [];

  const tags = getTagIndex(books, source);
  const scores = new Map<DiscoveryBook, number>();
  for (const [featureKey, count] of interests) {
    const entry = tags.get(featureKey);
    if (!entry) continue;
    const weight = Math.sqrt(count) * entry.specificity;
    for (const { book, featureWeight, tagCountWeight } of entry.candidates) {
      if (!excluded.has(book)) {
        if (primary.has(featureKey) || typeof featureKey !== 'number' || !book.aiSecondary?.includes(featureKey)) {
          eligibleMatches.add(book);
        }
        scores.set(book, (scores.get(book) ?? 0) + weight * featureWeight * tagCountWeight);
      }
    }
  }
  if (source === tagSlots) {
    for (const book of scores.keys()) if (!eligibleMatches.has(book)) scores.delete(book);
    const bonusInterests = getSeedBonusInterests(seeds, tagSlots);
    if (bonusInterests.size > 0) {
      const bonusIndex = getBonusTagIndex(books, tagSlots);
      for (const [featureKey, count] of bonusInterests) {
        const entry = bonusIndex.get(featureKey);
        if (!entry) continue;
        const weight = Math.sqrt(count) * entry.specificity;
        for (const { book, featureWeight, tagCountWeight } of entry.candidates) {
          const baseScore = scores.get(book);
          if (baseScore !== undefined) {
            scores.set(book, baseScore + weight * featureWeight * tagCountWeight);
          }
        }
      }
    }
  }
  const ranked = [...scores].sort(([a, scoreA], [b, scoreB]) => (
    scoreB - scoreA || (b.popularity ?? 0) - (a.popularity ?? 0) || a.id.localeCompare(b.id)
  ));
  const count = Math.min(ranked.length, MY_PAGE_DASHBOARD_BOOK_LIMIT);
  if (!count) return [];
  const cutoffScore = ranked[count - 1][1] * minimumRelativeScore;
  const eligible = ranked.filter(([, score]) => score >= cutoffScore);
  if (rotationSeed === undefined) return eligible.slice(0, maximumRecommendationCandidates).map(([book]) => book);
  return sampleDiscoveryBooks(weightDiscoveryPlatformMix(eligible) ?? eligible, rotationSeed, maximumRecommendationCandidates);
}
