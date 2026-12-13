import type { Book, UserProgress } from '../types';
import { extractCoreTitle } from '../vendor/fileCheckTitleNormalizer.js';
import { getBookFingerprint } from './bookFingerprint.ts';
import { getSourceBookFormat } from './bookFormats.ts';

export type EditionSource = {
  book: Book;
  position: UserProgress;
  key: string;
  targetKey: string;
  exact: boolean;
};

const textBook = (book: Book) => {
  const format = book.sourceFormat ?? getSourceBookFormat(book.name, book.mimeType);
  return format === 'txt' || format === 'epub';
};

// Allow one inserted, missing or changed character in a non-short title.
// A changed number is more likely to identify a different volume.
function nearTitle(a: string, b: string) {
  if (Math.min(a.length, b.length) < 6 || Math.abs(a.length - b.length) > 1
    || a.replace(/\D/g, '') !== b.replace(/\D/g, '')) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return a.slice(i + Number(a.length >= b.length)) === b.slice(i + Number(b.length >= a.length));
}

const identity = (book: Book) => [book.id, getBookFingerprint(book) ?? [book.size, book.modifiedTime]];
export type TransferDecision = 'imported' | 'declined' | 'unmatched';

function readDecision(key: string) {
  try { return localStorage.getItem(key); } catch { return null; }
}

export function rememberTransfer(source: EditionSource, decision: TransferDecision) {
  const key = decision === 'unmatched' ? source.key : source.targetKey;
  try {
    localStorage.setItem(key, decision);
    return true;
  } catch { return false; }
}

export function editionSources(owner: string, target: Book, books: readonly Book[],
  progress: Record<string, UserProgress>, manual: boolean) {
  if (!textBook(target)) return [];
  const targetId = identity(target);
  const targetKey = 'reader_edition_v1:' + JSON.stringify([owner, targetId]);
  if (!manual && readDecision(targetKey)) return [];
  const title = extractCoreTitle(target.name);
  if (!title) return [];
  const results: EditionSource[] = [];
  for (const book of books) {
    const position = progress[book.id];
    if (book.id === target.id || !position?.lastRead || !(position.anchorCfi || position.cfi) || !textBook(book)) continue;
    const other = extractCoreTitle(book.name);
    if (other !== title && !nearTitle(title, other)) continue;
    const key = 'reader_edition_v1:' + JSON.stringify([owner, identity(book), targetId]);
    const decision = readDecision(key);
    if (decision === 'unmatched') continue;
    // Earlier releases stored consent per pair. Honor it for the entire target.
    if (!manual && (decision === 'imported' || decision === 'declined')) return [];
    results.push({ book, position, key, targetKey, exact: other === title });
  }
  return results.sort((a, b) => b.position.lastRead - a.position.lastRead || Number(b.exact) - Number(a.exact));
}

export const compactText = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

export type Passage = { text: string; offset: number; excerpt: string };

export function passageAt(raw: string, offset: number): Passage | null {
  // Bound work even for TXT without sentence endings.
  const start = Math.max(0, offset - 320);
  const window = raw.slice(start, offset + 320);
  const at = offset - start;
  const ends = [0, ...Array.from(window.matchAll(/[.!?。！？…\n]+[”’"']*\s*/gu), m => m.index! + m[0].length), window.length];
  const current = ends.findIndex(end => end > at);
  if (current < 0) return null;
  let left = Math.max(0, current - 2);
  let right = Math.min(ends.length - 1, left + 3);
  left = Math.max(0, right - 3);
  while (compactText(window.slice(ends[left], ends[right])).length < 60 && (left || right < ends.length - 1)) {
    if (left) left--;
    if (right < ends.length - 1) right++;
  }
  const from = Math.max(ends[left], at - 120);
  const excerpt = window.slice(from, Math.min(ends[right], at + 160));
  const text = compactText(excerpt);
  const anchor = compactText(window.slice(from, at)).length;
  if (text.length < 32 || anchor >= text.length) return null;
  return { text, offset: anchor, excerpt: excerpt.trim().replace(/\s+/g, ' ') };
}

export type PassageHit = { offset: number; score: number };

// Vote for the alignment of the saved character, not the start of the excerpt.
// Only accept an edited passage with substantial agreement near that character.
export function passageHits(text: string, passage: Passage): PassageHit[] {
  const { text: query, offset } = passage;
  const first = text.indexOf(query);
  if (first >= 0) {
    const next = text.indexOf(query, first + 1);
    return [first, next].filter(i => i >= 0).map(i => ({ offset: i + offset, score: 1 }));
  }
  const votes = new Map<number, number>();
  const width = 8;
  const count = Math.floor((query.length - width) / 4) + 1;
  for (let i = 0; i <= query.length - width; i += 4) {
    const token = query.slice(i, i + width);
    let at = text.indexOf(token);
    for (let n = 0; at >= 0 && n < 24; n++, at = text.indexOf(token, at + 1)) {
      const pos = at - i + offset;
      if (pos >= 0 && pos < text.length) votes.set(pos, (votes.get(pos) ?? 0) + 1);
    }
  }
  const hits: PassageHit[] = [];
  for (const [pos, matches] of votes) {
    if (matches < Math.ceil(count * 0.6)) continue;
    const before = Math.min(10, offset);
    const after = Math.min(10, query.length - offset);
    let same = 0;
    for (let i = -before; i < after; i++) if (query[offset + i] === text[pos + i]) same++;
    if (same >= (before + after) * 0.85) hits.push({ offset: pos, score: matches / count });
  }
  return hits;
}
