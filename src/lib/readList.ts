import type { ReadBook } from './readBooks';

export type ReadTarget = Pick<ReadBook, 'id' | 'fileIds' | 'equivalentTitleKeys'>;
export type ReadList = { revision: number; groups: { keys: string[] }[] };
export const emptyReadList: ReadList = { revision: 0, groups: [] };

export function readKeys(book: ReadTarget) {
  return [...new Set([book.id, ...book.equivalentTitleKeys ?? []])].map(id => 'work:' + id)
    .concat((book.fileIds ?? []).map(id => 'file:' + id));
}

// Restore the whole saved group even when the current file list has changed.
export function changeReadList(list: ReadList, hide: boolean, keys: string[]): ReadList {
  const selected = new Set(keys);
  const groups = list.groups.filter(group => !group.keys.some(key => selected.has(key)));
  if (hide) groups.push({ keys: [...selected] });
  return { revision: list.revision + 1, groups };
}
