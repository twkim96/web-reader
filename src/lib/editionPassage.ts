import type { FoliateViewElement, FoliateSection } from '../hooks/foliate/types';
import { compactText, passageAt, passageHits, type EditionSource, type Passage } from './editionTransfer';
import { FOLIATE_ENTRY_URL } from './foliateRuntimeCache';
import { loadBookFromLocalV5, loadBookMetadataFromLocalV5 } from './localDBV5';
import { DEVICE_CONTENT_OWNER_KEY } from './ownerIdentity';
import { isCachedBookCurrent } from './bookFingerprint';
import { ensureEpubBook } from './bookContent';

type SourceBook = {
  sections: FoliateSection[];
  resolveCFI: (cfi: string) => { index: number; anchor: (doc: Document) => Range };
  destroy: () => void;
};

function textNodes(doc: Document) {
  if (!doc.body || doc.querySelector('parsererror')) throw new Error('Unreadable section');
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.parentElement?.closest('script,style,template,rt,[hidden],[aria-hidden="true"]')) nodes.push(node as Text);
  }
  return nodes;
}

function sourcePassage(doc: Document, range: Range) {
  const nodes = textNodes(doc);
  let raw = '';
  let offset = -1;
  for (const node of nodes) {
    if (range.startContainer === node) offset = raw.length + range.startOffset;
    else if (offset < 0 && range.comparePoint(node, 0) >= 0) offset = raw.length;
    raw += node.data;
    if (!node.nextSibling && node.parentElement?.matches('p,div,li,h1,h2,h3')) raw += '\n';
    if (offset >= 0 && raw.length > offset + 320) break;
  }
  return offset < 0 ? null : passageAt(raw, offset);
}

async function readPassage({ book, position }: EditionSource, signal: AbortSignal) {
  const [metadata, content] = await Promise.all([
    loadBookMetadataFromLocalV5(DEVICE_CONTENT_OWNER_KEY, book.id),
    loadBookFromLocalV5(DEVICE_CONTENT_OWNER_KEY, book.id),
  ]);
  signal.throwIfAborted();
  if (!content || !metadata || !isCachedBookCurrent(book, metadata)) return null;
  // A legacy TXT blob can still have the reader's refreshed .epub metadata.
  const original = metadata.sourceFormat === 'txt' && content instanceof Blob && content.type === 'text/plain'
    ? { ...book, name: book.name.replace(/\.epub$/i, '.txt'), mimeType: content.type } : book;
  const epub = await ensureEpubBook(original, content instanceof Blob ? await content.arrayBuffer() : content);
  // Reuse the already registered, versioned runtime. Never mount the old book.
  const runtime = await import(/* webpackIgnore: true */ FOLIATE_ENTRY_URL);
  signal.throwIfAborted();
  const source: SourceBook = await runtime.makeBook(new File([epub.content], 'source.epub', { type: 'application/epub+zip' }));
  try {
    for (const cfi of new Set([position.anchorCfi, position.cfi])) {
      if (!cfi) continue;
      signal.throwIfAborted();
      try {
        const { index, anchor } = source.resolveCFI(cfi);
        const doc = await source.sections[index]?.createDocument?.();
        if (!doc) continue;
        const passage = sourcePassage(doc, anchor(doc));
        if (passage) return passage;
      } catch { /* Try the other stored anchor before treating this as unavailable. */ }
    }
    return null;
  } finally { source.destroy(); }
}

function rangeAt(doc: Document, offset: number) {
  for (const node of textNodes(doc)) {
    const length = compactText(node.data).length;
    if (offset >= length) { offset -= length; continue; }
    for (const match of node.data.matchAll(/[\p{L}\p{N}]/gu)) {
      offset -= match[0].toLowerCase().length;
      if (offset < 0) {
        const range = doc.createRange();
        range.setStart(node, match.index!);
        range.setEnd(node, match.index! + match[0].length);
        return range;
      }
    }
  }
  throw new Error('Missing text anchor');
}

type Location = { index: number; offset: number; score: number };

// Start at the estimated section. Expand outwards, retaining only short edges
// for a sentence that straddles a different chapter split in the new edition.
async function locate(sections: FoliateSection[], passage: Passage, percent: number, signal: AbortSignal) {
  const sizes = sections.map(section => section.size || 1);
  const expected = sizes.reduce((a, b) => a + b, 0) * percent / 100;
  let start = 0;
  const order = sizes.map((size, index) => {
    const distance = Math.max(0, start - expected, expected - start - size);
    start += size;
    return { index, distance };
  }).sort((a, b) => a.distance - b.distance);
  const edges = new Map<number, { head: string; tail: string; length: number }>();
  const hits: Location[] = [];
  const width = passage.text.length;
  let readable = false;
  let yielded = performance.now();
  for (const { index } of order) {
    signal.throwIfAborted();
    const doc = await sections[index].createDocument?.();
    if (!doc) throw new Error('Missing section');
    const text = compactText(textNodes(doc).map(node => node.data).join(''));
    if (text) readable = true;
    for (const hit of passageHits(text, passage)) hits.push({ index, ...hit });
    edges.set(index, { head: text.slice(0, width), tail: text.slice(-width), length: text.length });
    for (const i of [index - 1, index]) {
      const a = edges.get(i), b = edges.get(i + 1);
      if (!a || !b) continue;
      for (const hit of passageHits(a.tail + b.head, passage)) {
        const delta = hit.offset - a.tail.length;
        if (delta >= passage.offset || delta + width <= passage.offset) continue;
        hits.push({ index: delta < 0 ? i : i + 1, offset: delta < 0 ? a.length + delta : delta, score: hit.score });
      }
    }
    if (hits.length > 1 && hits.filter(hit => hit.score === 1).length > 1) return null;
    if (performance.now() - yielded > 16) {
      await new Promise(resolve => setTimeout(resolve, 0));
      yielded = performance.now();
    }
  }
  if (!readable) throw new Error('No text available');
  const [best] = hits.sort((a, b) => b.score - a.score);
  const second = hits.find(hit => hit.index !== best.index || hit.offset !== best.offset);
  if (second && best.score - second.score < 0.12) return null;
  return best ?? null;
}

export async function findEditionPosition(source: EditionSource, view: FoliateViewElement, signal: AbortSignal) {
  const sections = view.book?.sections;
  if (!sections?.length) return;
  const passage = await readPassage(source, signal);
  if (!passage) return;
  const hit = await locate(sections, passage, source.position.progressPercent, signal);
  signal.throwIfAborted();
  if (!hit) return null;
  const doc = await sections[hit.index].createDocument?.();
  if (!doc) return;
  return { cfi: view.getCFI(hit.index, rangeAt(doc, hit.offset)), excerpt: passage.excerpt };
}
