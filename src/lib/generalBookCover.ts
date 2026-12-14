import covers from './generalBookCovers.json' with { type: 'json' };

const prefix = 'https://ik.imagekit.io/ssxejok8r/web-reader-general/';
const hashes = new Map<string, string>(Object.entries(covers));

export function generalBookCover(id: string) {
  const hash = hashes.get(id);
  return hash ? prefix + hash + '.webp' : null;
}

export function isGeneralBookCover(url: string | null) {
  return !!url && url.startsWith(prefix) && /^[a-f0-9]{64}\.webp$/.test(url.slice(prefix.length));
}
