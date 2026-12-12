import type { DocumentData, DocumentSnapshot } from 'firebase/firestore';
import type { Book } from '../types.ts';
import { getPublicBookMetadataAliasCandidates } from './publicBookMetadataSchema.ts';
import {
  parsePublicBookCatalogAliasShard,
  parsePublicBookCatalogDataShard,
  parsePublicBookCatalogManifest,
  stablePublicBookCatalogJson,
  type PublicBookCatalogBook,
  type PublicBookCatalogRecord,
  type PublicBookCatalogSnapshot,
  type PublicBookCatalogTag,
} from './publicBookCatalogSchema.ts';
import { EMPTY_TAG_GRAPH, type DiscoveryTagGraph } from './discoveryTagGraph.ts';
import { getUnifiedDisplayTags, type DiscoveryTagSlots } from './discoveryTagSlots.ts';
import {
  loadPublicBookCatalogDelta,
  mergePublicBookCatalogDelta,
  PUBLIC_BOOK_CATALOG_DELTA_COLLECTION,
} from './publicBookCatalogDelta.ts';

export type {
  PublicBookCatalogBook,
  PublicBookCatalogManifest,
  PublicBookCatalogPlatformId,
  PublicBookCatalogRecord,
  PublicBookCatalogSnapshot,
  PublicBookCatalogTag,
} from './publicBookCatalogSchema';

export const PUBLIC_BOOK_CATALOG_COLLECTION = 'publicBookCatalogIndexV1';

type CatalogDocumentSnapshot = Pick<DocumentSnapshot<DocumentData>, 'data' | 'exists'>;

export type PublicBookCatalogFirestoreApi = {
  getFromServer: (documentId: string) => Promise<CatalogDocumentSnapshot>;
  getFromCache: (documentId: string) => Promise<CatalogDocumentSnapshot>;
};

let firestoreRuntimePromise: Promise<{
  db: typeof import('./firebase').db;
  firestore: typeof import('firebase/firestore');
}> | null = null;

const getFirestoreRuntime = () => {
  firestoreRuntimePromise ??= Promise.all([
    import('./firebase'),
    import('firebase/firestore'),
  ]).then(([firebase, firestore]) => ({ db: firebase.db, firestore }));
  return firestoreRuntimePromise;
};

const defaultFirestoreApi: PublicBookCatalogFirestoreApi = {
  getFromServer: async (documentId) => {
    const { db, firestore } = await getFirestoreRuntime();
    return firestore.getDocFromServer(firestore.doc(
      db,
      PUBLIC_BOOK_CATALOG_COLLECTION,
      documentId,
    ));
  },
  getFromCache: async (documentId) => {
    const { db, firestore } = await getFirestoreRuntime();
    return firestore.getDocFromCache(firestore.doc(
      db,
      PUBLIC_BOOK_CATALOG_COLLECTION,
      documentId,
    ));
  },
};

const defaultDeltaFirestoreApi = {
  getFromServer: async (documentId: string) => {
    const { db, firestore } = await getFirestoreRuntime();
    return firestore.getDocFromServer(firestore.doc(db, PUBLIC_BOOK_CATALOG_DELTA_COLLECTION, documentId));
  },
  getFromCache: async (documentId: string) => {
    const { db, firestore } = await getFirestoreRuntime();
    return firestore.getDocFromCache(firestore.doc(db, PUBLIC_BOOK_CATALOG_DELTA_COLLECTION, documentId));
  },
};

async function getStaticBaseApi(reload: boolean): Promise<PublicBookCatalogFirestoreApi | undefined> {
  const path = process.env.NEXT_PUBLIC_SHELF_CATALOG_PATH;
  if (!path) return;
  try {
    const response = await fetch(path, {
      cache: reload ? 'reload' : 'default',
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) throw new Error(`Static shelf catalog unavailable: ${response.status}`);
    const { manifest, documents } = await response.json();
    if (!parsePublicBookCatalogManifest(manifest) || !documents || typeof documents !== 'object') {
      throw new Error('Invalid static shelf catalog');
    }
    const read = async (id: string) => {
      const value = id === 'manifest' ? manifest : documents[id];
      return { exists: () => value !== undefined, data: () => value } as CatalogDocumentSnapshot;
    };
    return { getFromServer: read, getFromCache: read };
  } catch {
    return undefined;
  }
}

const toHex = (bytes: ArrayBuffer) => [...new Uint8Array(bytes)]
  .map((byte) => byte.toString(16).padStart(2, '0'))
  .join('');

const getPublicBookCatalogAliasIds = async (fileName: string) => {
  const aliases = getPublicBookMetadataAliasCandidates(fileName);
  if (aliases.length === 0) return [];
  if (!globalThis.crypto?.subtle) throw new Error('Catalog alias hashing is unavailable');
  return Promise.all(aliases.map(async (alias) => toHex(await globalThis.crypto.subtle.digest(
    'SHA-256', new TextEncoder().encode(alias),
  ))));
};

const checksum = async (value: unknown) => {
  if (!globalThis.crypto?.subtle) throw new Error('Catalog checksum is unavailable');
  return toHex(await globalThis.crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(stablePublicBookCatalogJson(value)),
  ));
};

const loadManifest = async (api: PublicBookCatalogFirestoreApi, onCacheFallback: () => void) => {
  let snapshot: CatalogDocumentSnapshot;
  try {
    snapshot = await api.getFromServer('manifest');
  } catch {
    onCacheFallback();
    snapshot = await api.getFromCache('manifest');
  }
  if (!snapshot.exists()) throw new Error('Public catalog manifest is missing');
  const manifest = parsePublicBookCatalogManifest(snapshot.data());
  if (!manifest) throw new Error('Public catalog manifest is invalid');
  return manifest;
};

const loadGenerationDocument = async (
  api: PublicBookCatalogFirestoreApi,
  documentId: string,
  expectedChecksum: string,
) => {
  let cached: CatalogDocumentSnapshot | null = null;
  try {
    cached = await api.getFromCache(documentId);
  } catch {
    // A generation document is fetched from the server only on cache miss.
  }
  if (cached?.exists()) {
    const data = cached.data();
    if (await checksum(data) === expectedChecksum) return data;
  }
  const server = await api.getFromServer(documentId);
  if (!server.exists()) throw new Error(`Public catalog document is missing: ${documentId}`);
  const data = server.data();
  if (await checksum(data) !== expectedChecksum) {
    throw new Error(`Public catalog checksum mismatch: ${documentId}`);
  }
  return data;
};

let memorySnapshot: PublicBookCatalogSnapshot | null = null;
let baseMemorySnapshot: PublicBookCatalogSnapshot | null = null;
let baseIsStatic = false;
let reloadStaticCatalog = false;
let loadPromise: Promise<PublicBookCatalogSnapshot> | null = null;
let verifiedAt = 0;
let revision = 0;
let snapshotApi: PublicBookCatalogFirestoreApi | null = null;
let previousDelta: Awaited<ReturnType<typeof loadPublicBookCatalogDelta>> = null;
const FRESHNESS_MS = 60_000;

export const getPublicBookCatalogSnapshot = () => memorySnapshot;

export const invalidatePublicBookCatalog = () => {
  revision += 1;
  verifiedAt = 0;
};

export const resetPublicBookCatalogMemoryForTests = () => {
  invalidatePublicBookCatalog();
  memorySnapshot = null;
  baseMemorySnapshot = null;
  snapshotApi = null;
  previousDelta = null;
  loadPromise = null;
  baseIsStatic = false;
  reloadStaticCatalog = false;
};

export const loadPublicBookCatalog = async (
  api?: PublicBookCatalogFirestoreApi,
  options: { force?: boolean; deltaApi?: PublicBookCatalogFirestoreApi } = {},
): Promise<PublicBookCatalogSnapshot> => {
  if (options.force) invalidatePublicBookCatalog();
  if (loadPromise) {
    const pending = loadPromise;
    if (!options.force) return pending;
    try { await pending; } catch { /* Retry after the older request settles. */ }
    return loadPublicBookCatalog(api, { ...options, force: false });
  }
  if (snapshotApi !== (api ?? null)) {
    memorySnapshot = null;
    baseMemorySnapshot = null;
    baseIsStatic = false;
    previousDelta = null;
    verifiedAt = 0;
    snapshotApi = api ?? null;
  }
  if (memorySnapshot && verifiedAt && Date.now() >= verifiedAt && Date.now() - verifiedAt < FRESHNESS_MS) return memorySnapshot;
  const startedRevision = revision;
  const startedAt = Date.now();
  let online = true;
  let complete = true;
  const deltaApi = options.deltaApi ?? (api ? null : defaultDeltaFirestoreApi);
  const refreshDelta = async (base: PublicBookCatalogSnapshot) => {
    if (!deltaApi) return base;
    try {
      const delta = await loadPublicBookCatalogDelta(deltaApi, previousDelta, () => { online = false; });
      if (!online && memorySnapshot) { complete = false; return memorySnapshot; }
      const merged = base === baseMemorySnapshot && delta === previousDelta
        && memorySnapshot?.manifest.generation === base.manifest.generation
        ? memorySnapshot : mergePublicBookCatalogDelta(base, delta);
      previousDelta = delta;
      return merged;
    } catch (error) {
      complete = false;
      console.warn('[PublicBookCatalog] delta refresh failed; retaining current snapshot', error);
      return memorySnapshot ?? base;
    }
  };
  const task = (async () => {
    if (!api && baseIsStatic && baseMemorySnapshot) {
      memorySnapshot = await refreshDelta(baseMemorySnapshot);
      return memorySnapshot;
    }
    const staticApi = api ? undefined : await getStaticBaseApi(reloadStaticCatalog);
    const baseApi = api ?? staticApi ?? defaultFirestoreApi;
    // The static body can be discarded once the generation has been parsed.
    reloadStaticCatalog = Boolean(staticApi);
    const manifest = await loadManifest(baseApi, () => { online = false; });
    if (baseMemorySnapshot?.manifest.generation === manifest.generation) {
      if (staticApi) baseIsStatic = true;
      memorySnapshot = await refreshDelta(baseMemorySnapshot);
      return memorySnapshot;
    }
    const documentIds = [
      ...manifest.aliasDocuments,
      ...manifest.catalogDocuments,
    ];
    const rawDocuments = await Promise.all(documentIds.map(async (documentId) => {
      const data = await loadGenerationDocument(
        baseApi,
        documentId,
        manifest.checksums[documentId],
      );
      return [documentId, data] as const;
    }));
    const rawById = new Map(rawDocuments);
    const aliases = new Map<string, number>();
    for (const documentId of manifest.aliasDocuments) {
      const shard = parsePublicBookCatalogAliasShard(rawById.get(documentId), manifest);
      if (!shard) throw new Error(`Public catalog alias shard is invalid: ${documentId}`);
      for (const [alias, titleId] of Object.entries(shard.entries)) {
        if (aliases.has(alias)) throw new Error(`Duplicate public catalog alias: ${alias}`);
        aliases.set(alias, titleId);
      }
    }
    const records = new Map<number, PublicBookCatalogRecord>();
    const tags = new Map<number, PublicBookCatalogTag>();
    const genres = new Map<number, string>();
    let tagGraph: DiscoveryTagGraph | undefined;
    let tagSlots: DiscoveryTagSlots | undefined;
    for (const documentId of manifest.catalogDocuments) {
      const shard = parsePublicBookCatalogDataShard(rawById.get(documentId), manifest);
      if (!shard) throw new Error(`Public catalog data shard is invalid: ${documentId}`);
      for (const record of shard.records) {
        if (records.has(record.id)) throw new Error(`Duplicate public catalog title: ${record.id}`);
        records.set(record.id, record);
      }
      for (const tag of shard.tags) {
        if (tags.has(tag.id)) throw new Error(`Duplicate public catalog tag: ${tag.id}`);
        tags.set(tag.id, tag);
      }
      for (const [genreId, label] of shard.genres) {
        if (genres.has(genreId)) throw new Error(`Duplicate public catalog genre: ${genreId}`);
        genres.set(genreId, label);
      }
      if (shard.tagGraph) tagGraph = shard.tagGraph;
      if (shard.tagSlots) tagSlots = shard.tagSlots;
    }
    if (
      aliases.size !== manifest.aliasCount
      || records.size !== manifest.titleCount
      || tags.size !== manifest.tagCount
      || genres.size !== manifest.genreCount
    ) throw new Error('Public catalog manifest counts do not match generation data');
    for (const titleId of aliases.values()) {
      if (!records.has(titleId)) throw new Error(`Public catalog alias target is missing: ${titleId}`);
    }
    for (const record of records.values()) {
      if (
        record.canonicalGenreId !== null
        && !genres.has(record.canonicalGenreId)
      ) throw new Error(`Public catalog genre target is missing: ${record.canonicalGenreId}`);
      for (const tagId of record.tagIds) {
        if (!tags.has(tagId)) throw new Error(`Public catalog tag target is missing: ${tagId}`);
      }
      if (record.aiSlotIds !== undefined) {
        if (!tagSlots) throw new Error('Public catalog AI slot dictionary is missing');
        for (const slotId of record.aiSlotIds) {
          if (slotId >= tagSlots.values.length) {
            throw new Error(`Public catalog AI slot target is missing: ${slotId}`);
          }
        }
      }
    }
    const genreLabels = new Set(genres.values());
    const popularTags = [...tags.values()]
      .filter((tag) => !genreLabels.has(tag.label))
      .sort((left, right) => (
        right.titleCount - left.titleCount
        || left.label.localeCompare(right.label, 'ko-KR')
        || left.id - right.id
      ));
    const baseSnapshot: PublicBookCatalogSnapshot = {
      manifest,
      aliases,
      records,
      tags,
      genres,
      popularTags,
      ...(tagGraph ? { tagGraph } : {}),
      ...(tagSlots ? { tagSlots } : {}),
    };
    const merged = await refreshDelta(baseSnapshot);
    if (staticApi) {
      baseMemorySnapshot = baseSnapshot;
      baseIsStatic = true;
    }
    if (complete) {
      baseMemorySnapshot = baseSnapshot;
      memorySnapshot = merged;
    } else if (!memorySnapshot) {
      // The validated base remains usable offline, but is not a complete fresh snapshot.
      memorySnapshot = baseSnapshot;
    }
    return memorySnapshot!;
  })();
  loadPromise = task;
  try {
    const result = await task;
    if (online && complete && startedRevision === revision) verifiedAt = startedAt;
    return result;
  } finally {
    if (loadPromise === task) loadPromise = null;
  }
};

export const joinBooksToPublicCatalog = async (
  books: readonly Book[],
  snapshot: PublicBookCatalogSnapshot,
) => {
  const joined = new Map<string, PublicBookCatalogBook>();
  const normalizedNames = new Map<string, Promise<string[]>>();
  await Promise.all(books.map(async (book) => {
    let aliasPromise = normalizedNames.get(book.name);
    if (!aliasPromise) {
      aliasPromise = getPublicBookCatalogAliasIds(book.name);
      normalizedNames.set(book.name, aliasPromise);
    }
    const aliasIds = await aliasPromise;
    const titleId = aliasIds.reduce<number | undefined>(
      (matched, aliasId) => matched ?? snapshot.aliases.get(aliasId),
      undefined,
    );
    if (titleId === undefined) return;
    const record = snapshot.records.get(titleId);
    if (!record) return;
    const genreLabel = record.canonicalGenreId === null
      ? null
      : snapshot.genres.get(record.canonicalGenreId) ?? null;
    const tags = record.tagIds.flatMap((tagId) => {
      const tag = snapshot.tags.get(tagId);
      return tag ? [tag] : [];
    }).sort((left, right) => (
      right.titleCount - left.titleCount
      || left.label.localeCompare(right.label, 'ko-KR')
      || left.id - right.id
    ));
    const displayTags = snapshot.tagSlots
      ? getUnifiedDisplayTags(
          tags.map((tag) => tag.label),
          record.aiSlotIds,
          snapshot.tagSlots,
          snapshot.tagGraph ?? EMPTY_TAG_GRAPH,
          { excludeLabel: genreLabel, secondary: record.aiSecondary },
        )
      : undefined;
    joined.set(book.id, { record, genreLabel, tags, ...(displayTags ? { displayTags } : {}) });
  }));
  return joined;
};

export const formatPublicBookCatalogMetric = (value: number | null) => (
  value === null
    ? null
    : new Intl.NumberFormat('ko-KR', {
      notation: 'compact',
      maximumFractionDigits: 1,
    }).format(value)
);
