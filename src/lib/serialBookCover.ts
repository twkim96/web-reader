import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import keys from './serialCoverKeys.json' with { type: 'json' };

// Only the lookup index is shortened. The full source URL digest identifies
// the object, so a changed provider URL cannot serve an older work's cover.
const mirrored = new Set(keys);
const prefix = 'https://ik.imagekit.io/ssxejok8r/web-reader-serial/';

export function serialBookCover(source: string | null) {
  if (!source || !/^https:\/\/(?:comicthumb-phinf\.pstatic\.net|dn-img-page\.kakao\.com|(?:images\.)?novelpia\.com)\//.test(source)) return null;
  const hash = bytesToHex(sha256(new TextEncoder().encode(source)));
  return mirrored.has(hash.slice(0, 12)) ? prefix + hash + '.webp' : null;
}

export function isSerialBookCover(url: string) {
  return url.startsWith(prefix) && /^[a-f0-9]{64}\.webp$/.test(url.slice(prefix.length));
}
