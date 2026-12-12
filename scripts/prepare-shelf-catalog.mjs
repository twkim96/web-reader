import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { parseDiscoveryIndex, getDiscoveryTagSlots } from '../src/lib/bookDiscovery.ts';
import { dirname } from 'node:path';
import {
  parsePublicBookCatalogManifest,
  parsePublicBookCatalogDataShard,
  parsePublicBookCatalogAliasShard,
  stablePublicBookCatalogJson,
} from '../src/lib/publicBookCatalogSchema.ts';

const root = 'public/catalog';
const releaseFile = `${root}/shelf-manifest.v1.json`;
const url = 'https://firestore.googleapis.com/v1/projects/web-novel-viewer/databases/(default)/documents/publicBookCatalogIndexV1/';
const digest = (value) => createHash('sha256').update(value).digest('hex');

function firestoreValue(value) {
  if ('nullValue' in value) return null;
  if ('booleanValue' in value) return value.booleanValue;
  if ('integerValue' in value) {
    const number = Number(value.integerValue);
    if (Number.isSafeInteger(number)) return number;
  }
  if ('doubleValue' in value && Number.isFinite(value.doubleValue)) return value.doubleValue;
  if ('stringValue' in value) return value.stringValue;
  if ('arrayValue' in value) return (value.arrayValue.values ?? []).map(firestoreValue);
  if ('mapValue' in value) return firestoreFields(value.mapValue.fields ?? {});
  throw new Error('Unsupported Firestore catalog field');
}

function firestoreFields(fields) {
  return Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, firestoreValue(value)]));
}

async function prepare() {
  const releaseBytes = await readFile(releaseFile);
  const { discoveryGeneration, manifest: rawManifest } = JSON.parse(releaseBytes);
  const discovery = JSON.parse(await readFile(`${root}/discovery.v1.json`, 'utf8'));
  const { generation, ...content } = discovery;
  if (digest(stablePublicBookCatalogJson(content)) !== generation) {
    throw new Error('Discovery generation checksum mismatch');
  }
  const rows = parseDiscoveryIndex(discovery);
  if (discovery.tagSlots && (!getDiscoveryTagSlots(rows).version ||
      rows.some((row, i) => JSON.stringify(row.aiSlots ?? null) !== JSON.stringify(
        discovery.aiSlots[i] === null ? null : [...discovery.aiSlots[i], ...(discovery.aiSecondary?.[i] ?? [])]
      )))) throw new Error('Discovery AI assignments did not survive parsing');
  const manifest = parsePublicBookCatalogManifest(rawManifest);
  if (!manifest || discovery.generation !== discoveryGeneration || discovery.books?.length !== manifest.titleCount) {
    throw new Error('Shelf and discovery catalog releases do not match');
  }

  const entries = await Promise.all([...manifest.aliasDocuments, ...manifest.catalogDocuments].map(async (id) => {
    const response = await fetch(url + id, { signal: AbortSignal.timeout(20_000) });
    if (!response.ok) throw new Error(`Shelf catalog document ${id}: HTTP ${response.status}`);
    const data = firestoreFields((await response.json()).fields);
    if (digest(stablePublicBookCatalogJson(data)) !== manifest.checksums[id]) {
      throw new Error(`Shelf catalog document ${id}: checksum mismatch`);
    }
    return [id, data];
  }));
  for (const [, shard] of entries) {
    if (shard.kind !== 'catalog') {
      if (!parsePublicBookCatalogAliasShard(shard, manifest)) throw new Error('Invalid shelf alias shard');
      continue;
    }
    if (!parsePublicBookCatalogDataShard(shard, manifest)) throw new Error('Invalid shelf data shard');
    if (shard.shard === 0) {
      for (const field of ['tagGraph', 'tagSlots']) {
        const dictionary = shard[field] === undefined ? undefined : JSON.parse(shard[field]);
        if (stablePublicBookCatalogJson(dictionary) !== stablePublicBookCatalogJson(discovery[field])) {
          throw new Error(`Shelf and discovery ${field} dictionaries differ`);
        }
      }
    }
    for (const [id, record] of Object.entries(shard.records)) {
      if (JSON.stringify(record.a ?? null) !== JSON.stringify(discovery.aiSlots?.[id] ?? null)
        || JSON.stringify(record.b ?? null) !== JSON.stringify(discovery.aiSecondary?.[id] ?? null)) {
        throw new Error('Shelf and discovery AI slot assignments differ');
      }
    }
  }

  const path = `${root}/shelf/${digest(releaseBytes)}.json`;
  const temporary = `${path}.${process.pid}.tmp`;
  await mkdir(dirname(path), { recursive: true });
  try {
    await writeFile(temporary, stablePublicBookCatalogJson({ manifest, documents: Object.fromEntries(entries) }));
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
  console.log(`Prepared shelf catalog ${manifest.generation} (${entries.length} shards)`);
}

await prepare();
