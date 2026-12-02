import type { Bookmark } from '../types';

export type PendingReaderJump = {
  key: string;
  bookmarks?: Bookmark[];
  startPercent: number;
};

export type PendingSliderMoveSnapshot = {
  targetPercent: number;
  startPercent: number;
  startCfi: string;
  stagedBookmarks?: Bookmark[];
};

export const RECENT_POSITION_LIMIT = 7;
const RECENT_MOVE_THRESHOLD_PERCENT = 1;

export const isRecentPositionMove = (from: number, to: number) =>
  Number.isFinite(from) && Number.isFinite(to)
  && Math.abs(to - from) > RECENT_MOVE_THRESHOLD_PERCENT;

export const getRecentAutoBookmarks = (bookmarks: readonly Bookmark[]) => {
  const sorted = bookmarks
    .filter((bookmark) => bookmark.type === 'auto')
    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  const ids = new Set<string>();
  const positions = new Set<string>();
  const recent: Bookmark[] = [];
  for (const bookmark of sorted) {
    if (ids.has(bookmark.id) || positions.has(bookmark.cfi)) continue;
    recent.push(bookmark);
    if (recent.length === RECENT_POSITION_LIMIT) break;
    ids.add(bookmark.id);
    positions.add(bookmark.cfi);
  }
  return recent;
};

export const addRecentAutoBookmark = (bookmarks: readonly Bookmark[], bookmark: Bookmark) => [
  ...bookmarks.filter((item) => item.type === 'manual'),
  ...getRecentAutoBookmarks([bookmark, ...bookmarks]),
];

type ReadingPosition = {
  cfi: string;
  anchorCfi?: string | null;
  progressPercent: number;
};

export const rememberProgressBeforeRemoteMove = (
  before: ReadingPosition | undefined,
  after: ReadingPosition,
  bookmarks: Bookmark[],
  id: string,
  name: string,
  now: number,
) => {
  if (!before?.cfi
    || (before.anchorCfi || before.cfi) === (after.anchorCfi || after.cfi)
    || !isRecentPositionMove(before.progressPercent, after.progressPercent)) return bookmarks;
  return addRecentAutoBookmark(bookmarks, {
    id,
    type: 'auto',
    name,
    cfi: before.cfi,
    progressPercent: before.progressPercent,
    createdAt: now,
    color: '#64748b',
  });
};

export const createPendingSliderMove = ({
  targetPercent,
  startPercent,
  startCfi,
  stageAutoBookmark,
}: {
  targetPercent: number;
  startPercent: number;
  startCfi: string;
  stageAutoBookmark: (prevCfi: string, prevPct: number) => Bookmark[];
}): PendingSliderMoveSnapshot => ({
  targetPercent,
  startPercent,
  startCfi,
  stagedBookmarks: isRecentPositionMove(startPercent, targetPercent)
    ? stageAutoBookmark(startCfi, startPercent)
    : undefined,
});

export const reuseOrStageReaderJump = (
  current: PendingReaderJump | null,
  key: string,
  startPercent: number,
  stageBookmarks: () => Bookmark[] | undefined,
): PendingReaderJump => current?.key === key
  ? current
  : { key, bookmarks: stageBookmarks(), startPercent };
