import { getBookTitleFromFileName } from './bookFormats.ts';
import { extractReadableTitle } from '../vendor/fileCheckTitleNormalizer.js';

// Reuse cover lookup's readable cleanup without changing book identity or metadata.
const summarizedTitles = new Map<string, string>();
const CACHE_LIMIT = 1000;

// Only the display layer interprets filename separators, including those left
// behind when the shared parser removes a chapter range or completion marker.
const cleanDisplaySeparators = (title: string) => title
  .replace(/_+/g, ' ')
  .replace(/\++/g, (run, offset: number, text: string) => {
    if (run.length > 1) return run;
    const left = text[offset - 1] ?? '';
    const right = text[offset + 1] ?? '';
    if (/\d/.test(left) && /\d/.test(right)) return run;
    if (/[A-Z]/.test(left) && right === '급') return run;
    if (/[A-Z]/.test(left) && !/[a-zA-Z]/.test(text[offset - 2] ?? '')) {
      if (!right || /\s/.test(right) || (/[A-Z]/.test(right) && !/[a-zA-Z]/.test(text[offset + 2] ?? ''))) return run;
    }
    if (/\s/.test(left) && /\s/.test(right)) return run;
    return ' ';
  })
  .replace(/\s+/g, ' ')
  .trim();

export const getBookDisplayTitle = (name: string, summarize = true): string => {
  const originalTitle = getBookTitleFromFileName(name);
  if (!summarize) return originalTitle;
  const cached = summarizedTitles.get(originalTitle);
  if (cached !== undefined) return cached;
  const title = cleanDisplaySeparators(extractReadableTitle(originalTitle)) || originalTitle;
  if (summarizedTitles.size >= CACHE_LIMIT) {
    summarizedTitles.delete(summarizedTitles.keys().next().value!);
  }
  summarizedTitles.set(originalTitle, title);
  return title;
};
