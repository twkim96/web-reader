import { getGroupedBookDiscovery, resolveReadBookDiscovery, type DiscoveryBook } from './bookDiscovery';
import { sampleDiscoveryBooks, weightDiscoveryPlatformMix } from './discoveryCandidateWeights';
import { MY_PAGE_DASHBOARD_BOOK_LIMIT } from './myPageSocial';
import { platformWorkKey, type ReadBook } from './readBooks';
import { EMPTY_TAG_GRAPH, parseDiscoveryTagGraph } from './discoveryTagGraph';
import { getRecommendationFeatures, type RecommendationFeatureKey, type RecommendationTagSource } from './discoveryTagSlots';

const minimumPopularity = 4_300;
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

function getTagIndex(books: readonly DiscoveryBook[], source: RecommendationTagSource) {
  let bySource = tagIndexCache.get(books);
  if (!bySource) tagIndexCache.set(books, bySource = new WeakMap());
  const cached = bySource.get(source);
  if (cached) return cached;

  const counts = new Map<RecommendationFeatureKey, { frequency: number; candidates: Candidate[] }>();
  let taggedBookCount = 0;
  for (const book of books) {
    const features = getRecommendationFeatures(book.tags, book.aiSlots, source);
    if (!features.size) continue;
    taggedBookCount += 1;
    const extraFeatures = Math.max(0, features.size - 6);
    // Discount extra matching opportunities without rewarding sparsely tagged books.
    const eligible = book.popularity !== null && book.popularity >= minimumPopularity;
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

function getSeedInterests(seeds: ReadonlySet<DiscoveryBook>, source: RecommendationTagSource) {
  const interests = new Map<RecommendationFeatureKey, number>();
  for (const book of seeds) {
    const features = getRecommendationFeatures(book.tags, book.aiSlots, source);
    if (!features.size) continue;
    // A book with more labels should have less influence per feature.
    const contribution = 1 / Math.sqrt(features.size);
    for (const [featureKey, featureWeight] of features) {
      interests.set(featureKey, (interests.get(featureKey) ?? 0) + contribution * featureWeight);
    }
  }
  return interests;
}

export function recommendDiscoveryBooks(
  catalog: readonly DiscoveryBook[], wishlist: readonly DiscoveryBook[], readBooks: readonly ReadBook[], rotationSeed?: number,
) {
  if (!wishlist.length && !readBooks.length) return [];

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
  const excluded = new Set([...saved, ...read]);
  const seeds = new Set([
    ...[...new Set(saved)].slice(0, MY_PAGE_DASHBOARD_BOOK_LIMIT),
    ...[...new Set(read)].slice(0, MY_PAGE_DASHBOARD_BOOK_LIMIT),
  ]);
  const aiInterests = getSeedInterests(seeds, tagSlots);
  const source = aiInterests.size ? tagSlots : tagGraph;
  const interests = aiInterests.size ? aiInterests : getSeedInterests(seeds, source);
  if (!interests.size) return [];

  const tags = getTagIndex(grouped.books, source);
  const scores = new Map<DiscoveryBook, number>();
  for (const [featureKey, count] of interests) {
    const entry = tags.get(featureKey);
    if (!entry) continue;
    const weight = Math.sqrt(count) * entry.specificity;
    for (const { book, featureWeight, tagCountWeight } of entry.candidates) {
      if (!excluded.has(book)) {
        scores.set(book, (scores.get(book) ?? 0) + weight * featureWeight * tagCountWeight);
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
