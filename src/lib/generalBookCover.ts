import fileCovers from './fileBookCovers.json' with { type: 'json' };
import covers from './generalBookCovers.json' with { type: 'json' };

const prefix = 'https://ik.imagekit.io/ssxejok8r/web-reader-general/';
const hashes = new Map<string, string>(Object.entries(covers));

const fileEntries = new Map(Object.entries(fileCovers));

export function fileBookCover(id: string) {
  const entry = fileEntries.get(id);
  if (!entry) return null;
  const [hash, source] = entry;
  const platform = source === 'kakao' || source === 'series' || source === 'novelpia' ? source : null;
  return { url: prefix + hash + '.webp', platform } as const;
}

export function generalBookCover(id: string) {
  const hash = hashes.get(id);
  return hash ? prefix + hash + '.webp' : null;
}

export function isGeneralBookCover(url: string | null) {
  return !!url && url.startsWith(prefix) && /^[a-f0-9]{64}\.webp$/.test(url.slice(prefix.length));
}
