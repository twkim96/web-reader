import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import Image from 'next/image';
import { Eraser, MoreVertical } from 'lucide-react';
import { Book, UserProgress } from '../../types';
import {
  formatPublicBookCatalogMetric,
  type PublicBookCatalogBook,
} from '../../lib/publicBookCatalog';
import {
  getBookFormatLabel,
  getProgressTime,
  getShelfDisplayTags,
  type ShelfTheme,
  type ShelfViewMode,
} from './bookUtils';
import { previewTagsForBook } from '../../lib/discoveryTagSlots';
import { GeneratedBookCover } from './GeneratedBookCover';
import { useBookTitleDisplay } from '../../contexts/BookTitleDisplayContext';

interface BookCardProps {
  book: Book;
  progress?: UserProgress;
  isDownloaded: boolean;
  viewMode: ShelfViewMode;
  measureListTags?: boolean;
  matchedSlots?: readonly number[];
  theme: ShelfTheme;
  themeBackgroundColor?: string;
  onOpen: (book: Book) => void;
  onDeleteProgress?: (bookId: string) => void;
  onRequestBookInfo?: (book: Book) => void;
  catalog?: PublicBookCatalogBook;
  coverUrl?: string;
}

interface FittingShelfTagCountInput {
  availableWidth: number;
  localWidth?: number;
  genreWidth: number;
  tagWidths: number[];
  remainderWidths: Map<number, number>;
  gap: number;
  maxTagCount?: number;
}

export const getFittingShelfTagCount = ({
  availableWidth,
  localWidth = 0,
  genreWidth,
  tagWidths,
  remainderWidths,
  gap,
  maxTagCount = tagWidths.length,
}: FittingShelfTagCountInput) => {
  const fixedWidths = [localWidth, genreWidth].filter((width) => width > 0);
  for (let count = Math.min(maxTagCount, tagWidths.length); count >= 0; count -= 1) {
    const remaining = tagWidths.length - count;
    const itemCount = fixedWidths.length + count + (remaining > 0 ? 1 : 0);
    const contentWidth = fixedWidths.reduce((total, width) => total + width, 0)
      + tagWidths.slice(0, count).reduce((total, width) => total + width, 0)
      + (remaining > 0 ? remainderWidths.get(remaining) ?? 0 : 0)
      + Math.max(0, itemCount - 1) * gap;
    if (contentWidth <= availableWidth) return count;
  }
  return 0;
};

const useClientLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

const tagRowMeasurements = new Map<Element, () => () => void>();
const pendingTagRows = new Set<Element>();
let tagRowObserver: ResizeObserver | undefined;
let tagMeasurementFrame = 0;

function scheduleTagRowMeasurements(rows: Iterable<Element>) {
  for (const row of rows) pendingTagRows.add(row);
  if (tagMeasurementFrame) return;
  tagMeasurementFrame = window.requestAnimationFrame(() => {
    tagMeasurementFrame = 0;
    const updates = [...pendingTagRows].flatMap((row) => {
      const measure = tagRowMeasurements.get(row);
      return measure ? [measure()] : [];
    });
    pendingTagRows.clear();
    for (const update of updates) update();
  });
}

const measureAllTagRows = () => scheduleTagRowMeasurements(tagRowMeasurements.keys());

function observeTagRow(row: Element, measure: () => () => void) {
  if (!tagRowMeasurements.size) {
    window.addEventListener('resize', measureAllTagRows);
    if (typeof ResizeObserver !== 'undefined') {
      tagRowObserver = new ResizeObserver((entries) => {
        scheduleTagRowMeasurements(entries.map(({ target }) => target));
      });
    }
  }
  tagRowMeasurements.set(row, measure);
  tagRowObserver?.observe(row);
  scheduleTagRowMeasurements([row]);
  return () => {
    tagRowObserver?.unobserve(row);
    tagRowMeasurements.delete(row);
    pendingTagRows.delete(row);
    if (tagRowMeasurements.size) return;
    window.removeEventListener('resize', measureAllTagRows);
    tagRowObserver?.disconnect();
    tagRowObserver = undefined;
    window.cancelAnimationFrame(tagMeasurementFrame);
    tagMeasurementFrame = 0;
    pendingTagRows.clear();
  };
}

export const BookCard = React.memo(function BookCard({
  book,
  progress,
  isDownloaded,
  viewMode,
  measureListTags = false,
  matchedSlots,
  theme,
  themeBackgroundColor,
  onOpen,
  onDeleteProgress,
  onRequestBookInfo,
  catalog,
  coverUrl,
}: BookCardProps) {
  const longPressTimerRef = useRef<number | null>(null);
  const longPressTriggeredRef = useRef(false);
  const longPressStartRef = useRef<{ pointerId: number; x: number; y: number } | null>(null);
  const tagRowRef = useRef<HTMLDivElement | null>(null);
  const tagMeasureRef = useRef<HTMLDivElement | null>(null);
  const [listTagLimit, setListTagLimit] = useState(2);

  const formatDate = (timestamp: unknown) => {
    const time = getProgressTime(timestamp);
    if (!time) return 'Ready to Start';
    const date = new Date(time);
    return date.toLocaleString('ko-KR', {
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false
    });
  };

  const percent = progress?.progressPercent || 0;
  const formatBookTitle = useBookTitleDisplay();
  const displayBookTitle = formatBookTitle(book.name);
  const simpleFormatLabel = getBookFormatLabel(book).split(' ')[0];
  const allTags = getShelfDisplayTags(catalog);
  const displayTags = previewTagsForBook(allTags, matchedSlots);
  const measuredTags = [...displayTags, ...allTags.filter(tag => !displayTags.includes(tag))];
  const fixedListTagCount = (isDownloaded ? 1 : 0) + (catalog?.genreLabel ? 1 : 0);
  const maxListRawTagCount = Math.min(displayTags.length, Math.max(0, 10 - fixedListTagCount));
  const needsTagMeasurement = viewMode === 'list' && measureListTags && displayTags.length > 0;
  const tagLayoutKey = `${allTags.length}:${isDownloaded ? 'local' : ''}\u0000${catalog?.genreLabel ?? ''}\u0000${displayTags.map((tag) => `${tag.key}:${tag.label}`).join('\u0000')}`;
  const visibleTags = viewMode === 'grid'
    ? displayTags
    : displayTags.slice(0, needsTagMeasurement ? Math.min(listTagLimit, maxListRawTagCount) : maxListRawTagCount);
  const remainingTagCount = allTags.length - visibleTags.length;
  const hasCatalogTags = Boolean(isDownloaded || (catalog && (catalog.genreLabel || displayTags.length > 0)));
  const sourceMetrics = catalog ? [
    { bit: 1, value: catalog.record.sourceCounts[0] },
    { bit: 2, value: catalog.record.sourceCounts[1] },
    { bit: 4, value: catalog.record.sourceCounts[2] },
  ].filter(({ bit }) => Boolean(catalog.record.platformMask & bit)) : [];
  const combinedSourceCount = sourceMetrics.reduce<number | null>((total, { value }) => {
    if (value === null) return total;
    return Math.min(Number.MAX_SAFE_INTEGER, (total ?? 0) + value);
  }, null);

  useClientLayoutEffect(() => {
    if (!needsTagMeasurement) return;
    const row = tagRowRef.current;
    const measure = tagMeasureRef.current;
    if (!row || !measure) return;

    return observeTagRow(row, () => {
      const localWidth = measure.querySelector<HTMLElement>(
        '[data-shelf-tag-measure-local="true"]',
      )?.offsetWidth ?? 0;
      const genreWidth = measure.querySelector<HTMLElement>(
        '[data-shelf-tag-measure-genre="true"]',
      )?.offsetWidth ?? 0;
      const tagWidths = [...measure.querySelectorAll<HTMLElement>(
        '[data-shelf-tag-measure-tag="true"]',
      )].map((element) => element.offsetWidth);
      const remainderWidths = new Map(
        [...measure.querySelectorAll<HTMLElement>('[data-shelf-tag-measure-remaining]')]
          .map((element) => [
            Number(element.dataset.shelfTagMeasureRemaining),
            element.offsetWidth,
          ]),
      );
      const parsedGap = Number.parseFloat(window.getComputedStyle(row).columnGap);
      const nextLimit = getFittingShelfTagCount({
        availableWidth: row.clientWidth,
        localWidth,
        genreWidth,
        tagWidths,
        remainderWidths,
        gap: Number.isFinite(parsedGap) ? parsedGap : 4,
        maxTagCount: maxListRawTagCount,
      });
      return () => setListTagLimit((current) => current === nextLimit ? current : nextLimit);
    });
  }, [maxListRawTagCount, needsTagMeasurement, tagLayoutKey]);

  const localChipClass = 'app-tag-radius app-tag-material shrink-0 px-1.5 py-0.5 text-[9px] font-black [--app-tag-color:var(--color-green-500)]';
  const genreChipClass = 'app-tag-radius app-tag-material shrink-0 px-1.5 py-0.5 text-[9px] font-black [--app-tag-color:var(--accent-500)]';
  const tagChipClass = 'app-tag-radius app-tag-material max-w-24 shrink-0 truncate px-1.5 py-0.5 text-[9px] font-bold';
  const aiTagChipClass = 'app-tag-radius app-tag-material max-w-24 shrink-0 truncate px-1.5 py-0.5 text-[9px] font-bold [--app-tag-color:var(--accent-500)]';
  const renderCatalogTags = () => (
    hasCatalogTags ? (
      <div className="relative min-w-0">
        <div
          ref={viewMode === 'list' ? tagRowRef : undefined}
          data-shelf-book-tags="true"
          className={`flex min-w-0 items-center gap-x-1 gap-y-0.5 ${
            viewMode === 'list'
              ? 'flex-nowrap overflow-hidden sm:flex-wrap sm:overflow-visible'
              : 'flex-wrap'
          }`}
        >
          {isDownloaded && (
            <span data-shelf-local-tag="true" className={localChipClass}>
              로컬
            </span>
          )}
          {catalog?.genreLabel && (
            <span className={genreChipClass}>
              {catalog.genreLabel}
            </span>
          )}
          {visibleTags.map((tag) => (
            <span
              key={tag.key}
              data-ai-tag={tag.isAi ? 'true' : undefined}
              title={tag.isAi ? 'AI 분류 태그' : undefined}
              className={tag.isAi ? aiTagChipClass : tagChipClass}
            >
              #{tag.label}
            </span>
          ))}
          {remainingTagCount > 0 && (
            <span className="shrink-0 text-[9px] font-bold opacity-40">+{remainingTagCount}</span>
          )}
        </div>
        {needsTagMeasurement && (
          <div
            ref={tagMeasureRef}
            aria-hidden="true"
            className="invisible absolute left-0 top-0 flex items-center gap-x-1 whitespace-nowrap"
          >
            {isDownloaded && (
              <span data-shelf-tag-measure-local="true" className={localChipClass}>
                로컬
              </span>
            )}
            {catalog?.genreLabel && (
              <span data-shelf-tag-measure-genre="true" className={genreChipClass}>
                {catalog.genreLabel}
              </span>
            )}
            {measuredTags.map((tag) => (
              <span key={tag.key} data-shelf-tag-measure-tag="true" className={tag.isAi ? aiTagChipClass : tagChipClass}>
                #{tag.label}
              </span>
            ))}
            {allTags.map((_, index) => {
              const remaining = allTags.length - index;
              return (
                <span
                  key={remaining}
                  data-shelf-tag-measure-remaining={remaining}
                  className="shrink-0 text-[9px] font-bold"
                >
                  +{remaining}
                </span>
              );
            })}
          </div>
        )}
      </div>
    ) : null
  );
  const renderCatalogSources = (placement: 'card' | 'list-progress' = 'card') => combinedSourceCount !== null ? (
    <div
      data-shelf-book-sources="true"
      className={placement === 'list-progress'
        ? 'flex min-w-0 max-w-full flex-wrap items-center justify-end gap-x-1 gap-y-0 text-right text-[8px] font-bold leading-tight opacity-50 sm:text-[9px]'
        : 'flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-[9px] font-bold opacity-50'}
    >
      <span
        className={placement === 'list-progress'
          ? 'max-w-full shrink-0 truncate whitespace-nowrap'
          : 'max-w-full truncate whitespace-nowrap'}
      >
        {formatPublicBookCatalogMetric(combinedSourceCount)} 조회
      </span>
    </div>
  ) : null;
  const clearLongPressTimer = useCallback(() => {
    if (longPressTimerRef.current === null) return;
    window.clearTimeout(longPressTimerRef.current);
    longPressTimerRef.current = null;
    longPressStartRef.current = null;
  }, []);

  useEffect(() => clearLongPressTimer, [clearLongPressTimer]);

  const startLongPress = useCallback((event: React.PointerEvent) => {
    if (!onRequestBookInfo || (event.pointerType === 'mouse' && event.button !== 0)) return;
    clearLongPressTimer();
    longPressTriggeredRef.current = false;
    longPressStartRef.current = {
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
    };
    longPressTimerRef.current = window.setTimeout(() => {
      longPressTimerRef.current = null;
      longPressStartRef.current = null;
      longPressTriggeredRef.current = true;
      onRequestBookInfo(book);
    }, 650);
  }, [book, clearLongPressTimer, onRequestBookInfo]);

  const handlePointerMove = useCallback((event: React.PointerEvent) => {
    const start = longPressStartRef.current;
    if (!start || start.pointerId !== event.pointerId) return;
    if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > 12) {
      clearLongPressTimer();
    }
  }, [clearLongPressTimer]);

  const handleCardClick = useCallback(() => {
    if (longPressTriggeredRef.current) {
      longPressTriggeredRef.current = false;
      return;
    }
    onOpen(book);
  }, [book, onOpen]);

  const handleCardKeyDown = useCallback((event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return;
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    handleCardClick();
  }, [handleCardClick]);

  const handleContextMenu = useCallback((event: React.MouseEvent) => {
    if (!onRequestBookInfo) return;
    event.preventDefault();
    onRequestBookInfo(book);
  }, [book, onRequestBookInfo]);

  const renderMoreButton = (onCover: boolean) => onRequestBookInfo && (
    <button
      type="button"
      data-shelf-book-more="true"
      aria-label={`${displayBookTitle} 도서 정보`}
      title="도서 정보"
      onPointerDown={(event) => { event.stopPropagation(); clearLongPressTimer(); }}
      onContextMenu={(event) => { event.preventDefault(); event.stopPropagation(); }}
      onClick={(event) => {
        event.stopPropagation();
        clearLongPressTimer();
        longPressTriggeredRef.current = false;
        onRequestBookInfo(book);
      }}
      className={`flex shrink-0 items-center justify-center rounded-full transition-colors ${onCover
        ? 'cover-glass-action z-20 size-10'
        : 'size-8 hover:bg-current/10'}`}
    >
      <MoreVertical size={onCover ? 15 : 18} strokeWidth={onCover ? 1.65 : 2} />
    </button>
  );

  if (viewMode === 'simple') {
    return (
      <div
        data-shelf-book-card="true"
        data-shelf-book-id={book.id}
        data-shelf-simple-card="true"
        role="button"
        tabIndex={0}
        aria-label={`${displayBookTitle} 열기`}
        onClick={handleCardClick}
        onKeyDown={handleCardKeyDown}
        onContextMenu={handleContextMenu}
        onPointerDown={startLongPress}
        onPointerMove={handlePointerMove}
        onPointerUp={clearLongPressTimer}
        onPointerLeave={clearLongPressTimer}
        onPointerCancel={clearLongPressTimer}
        className="group min-w-0 select-none cursor-pointer [-webkit-touch-callout:none] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-500"
      >
        <div
          data-shelf-book-cover-frame="true"
          data-shelf-simple-cover="true"
          className="app-tag-radius relative aspect-[2/3] w-full overflow-hidden transition-transform duration-300 group-hover:scale-[1.015]"
        >
          {coverUrl ? (
            <Image
              data-shelf-book-cover="true"
              src={coverUrl}
              alt=""
              fill
              sizes="(min-width: 1024px) 224px, (min-width: 768px) 25vw, 33vw"
              unoptimized
              className="object-cover"
            />
          ) : (
            <GeneratedBookCover
              identity={book.id}
              title={displayBookTitle}
              variant="simple"
              surroundingBackgroundColor={themeBackgroundColor}
            />
          )}
          {renderMoreButton(true)}
        </div>

        <div data-shelf-simple-meta="true" className="mt-2 flex h-5 min-w-0 max-sm:[&>span]:px-1 flex-nowrap items-center gap-1 overflow-hidden whitespace-nowrap">
          {isDownloaded && (
            <span data-shelf-local-tag="true" className={localChipClass}>
              로컬
            </span>
          )}
          {catalog?.genreLabel && (
            <span data-shelf-simple-genre="true" className={`${genreChipClass} max-w-[40%] truncate`}>
              {catalog.genreLabel}
            </span>
          )}
          <span
            data-shelf-simple-format="true"
            className="app-tag-radius app-tag-material min-w-0 shrink truncate px-1.5 py-0.5 text-[9px] font-bold"
          >
            {simpleFormatLabel}
          </span>
          {combinedSourceCount !== null && (
            <span data-shelf-simple-source-count="true" className="max-sm:hidden min-w-0 flex-1 truncate text-[9px] font-bold opacity-50">
              {formatPublicBookCatalogMetric(combinedSourceCount)} 조회
            </span>
          )}
        </div>

        <h3
          data-shelf-simple-title="true"
          className="mt-1 sm:mt-2 min-h-10 line-clamp-2 text-[13px] sm:text-sm font-medium leading-5 transition-colors group-hover:text-accent-500"
        >
          {displayBookTitle}
        </h3>

        <div data-shelf-simple-progress="true" className="mt-1.5 flex min-w-0 flex-nowrap items-center gap-1 overflow-hidden whitespace-nowrap text-[9px] font-normal leading-none text-slate-500 sm:text-[10px]">
          {percent > 0 && onDeleteProgress && (
            <button
              type="button"
              data-shelf-simple-progress-delete="true"
              onClick={(event) => {
                event.stopPropagation();
                onDeleteProgress(book.id);
              }}
              onPointerDown={(event) => event.stopPropagation()}
              className="flex size-5 shrink-0 items-center justify-center p-0 transition-colors hover:text-red-400"
              title="Delete Progress"
              aria-label={`${displayBookTitle} 읽기 진행률 삭제`}
            >
              <Eraser size={13} strokeWidth={2.25} />
            </button>
          )}
          <span data-shelf-simple-progress-percent="true" className="shrink-0 text-accent-400">
            {percent.toFixed(1)}%
          </span>
          <span aria-hidden="true" className="opacity-35">|</span>
          <span data-shelf-simple-read-date="true" className="min-w-0 truncate">
            {progress?.lastRead && percent > 0 ? formatDate(progress.lastRead) : 'Ready to Start'}
          </span>
        </div>
      </div>
    );
  }

  if (viewMode === 'list') {
    return (
      <div 
        data-shelf-book-card="true"
        data-shelf-book-id={book.id}
        role="button"
        tabIndex={0}
        aria-label={`${displayBookTitle} 열기`}
        onClick={handleCardClick}
        onKeyDown={handleCardKeyDown}
        onContextMenu={handleContextMenu}
        onPointerDown={startLongPress}
        onPointerMove={handlePointerMove}
        onPointerUp={clearLongPressTimer}
        onPointerLeave={clearLongPressTimer}
        onPointerCancel={clearLongPressTimer}
        className={`group grid select-none grid-cols-[2.75rem_minmax(0,1fr)_7.25rem] items-center gap-3 border-b ${theme.border} px-1 py-2.5 cursor-pointer transition-colors duration-200 [-webkit-touch-callout:none] hover:bg-white/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent-500 sm:grid-cols-[3rem_minmax(0,1fr)_8rem] sm:gap-4 sm:px-3 sm:py-3`}
      >
        <div
          data-shelf-book-cover-frame="true"
          className="relative h-16 w-11 overflow-hidden transition-transform duration-200 group-hover:scale-105 sm:-my-1 sm:h-[4.25rem] sm:w-12"
        >
          {coverUrl ? (
            <Image
              data-shelf-book-cover="true"
              src={coverUrl}
              alt=""
              fill
              sizes="48px"
              unoptimized
              className="object-cover"
            />
          ) : (
            <GeneratedBookCover
              identity={book.id}
              title={displayBookTitle}
              variant="list"
              surroundingBackgroundColor={themeBackgroundColor}
            />
          )}
        </div>
        
        <div className="min-w-0">
          <div data-shelf-title-tag-group="true" className="flex min-h-10 flex-col justify-center">
            <div className="flex min-w-0 items-center gap-2">
              <h3 className="min-w-0 flex-1 truncate text-sm font-bold leading-tight group-hover:text-accent-500 transition-colors sm:text-base">
                {displayBookTitle}
              </h3>
            </div>
            <div
              data-shelf-tag-transition="true"
              aria-hidden={!hasCatalogTags}
              className={`grid transition-[grid-template-rows,opacity,margin-top] duration-300 ease-out motion-reduce:transition-none ${
                hasCatalogTags
                  ? 'mt-1 grid-rows-[1fr] opacity-100'
                  : 'mt-0 grid-rows-[0fr] opacity-0'
              }`}
            >
              <div className="min-h-0 overflow-hidden">{renderCatalogTags()}</div>
            </div>
          </div>
          <div data-shelf-book-time="true" className="mt-0.5 truncate text-[10px] font-bold uppercase tracking-widest text-slate-500 sm:text-[11px]">
            {progress?.lastRead && percent > 0 ? formatDate(progress.lastRead) : 'Ready to Start'}
          </div>
        </div>


        <div data-shelf-list-progress="true" className="grid min-w-0 grid-cols-[minmax(0,1fr)_2rem] items-start gap-x-1 self-start pt-0.5">
          <div className="min-w-0">
            <div data-shelf-list-source-slot="true" className="flex min-w-0 items-center justify-end gap-x-0.5 overflow-hidden whitespace-nowrap text-[8px] font-bold leading-tight sm:text-[9px]">
              <span data-shelf-list-format="true" className="shrink-0 text-slate-500 opacity-50">
                {simpleFormatLabel.toLowerCase()}{combinedSourceCount !== null ? ',' : ''}
              </span>
              {renderCatalogSources('list-progress')}
            </div>
            <div className="mt-0.5 flex items-center justify-end gap-1.5">
              {percent > 0 && onDeleteProgress && (
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    onDeleteProgress(book.id);
                  }}
                  onPointerDown={(e) => e.stopPropagation()}
                  className="text-slate-500 hover:text-red-400 hover:bg-white/5 rounded-full p-1.5 transition-colors"
                  title="Delete Progress"
                >
                  <Eraser size={16} strokeWidth={2.5} />
                </button>
              )}
              <span className="text-xs font-black text-accent-400 sm:text-sm">
                {percent.toFixed(1)}%
              </span>
            </div>
            <div className="mt-1 h-1.5 w-full bg-black/30 rounded-full overflow-hidden">
              <div
                className="h-full bg-accent-500 rounded-full transition-all duration-1000 ease-out"
                style={{ width: `${percent}%` }}
              />
            </div>
          </div>
          <div data-shelf-list-more="true" className="flex justify-end">
            {renderMoreButton(false)}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div 
      data-shelf-book-card="true"
      data-shelf-book-id={book.id}
      role="button"
      tabIndex={0}
      aria-label={`${displayBookTitle} 열기`}
      onClick={handleCardClick}
      onKeyDown={handleCardKeyDown}
      onContextMenu={handleContextMenu}
      onPointerDown={startLongPress}
      onPointerMove={handlePointerMove}
      onPointerUp={clearLongPressTimer}
      onPointerLeave={clearLongPressTimer}
      onPointerCancel={clearLongPressTimer}
      className={`app-panel-radius group relative aspect-[2/3] select-none border ${theme.border} bg-black text-white cursor-pointer transition-transform duration-200 [-webkit-touch-callout:none] hover:scale-[1.01] overflow-hidden focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-500`}
    >
      <div
        data-shelf-grid-cover-layout="true"
        className="absolute inset-0"
      >
        <div
          data-shelf-book-cover-frame="true"
          className="absolute inset-0 overflow-hidden"
        >
          {coverUrl ? (
            <Image
              data-shelf-book-cover="true"
              src={coverUrl}
              alt=""
              fill
              sizes="(min-width: 1024px) 224px, (min-width: 768px) 25vw, 33vw"
              unoptimized
              className="object-cover"
            />
          ) : (
            <GeneratedBookCover
              identity={book.id}
              title={displayBookTitle}
              variant="grid"
              surroundingBackgroundColor={themeBackgroundColor}
            />
          )}
        </div>

        {renderMoreButton(true)}
        <div data-shelf-grid-cover-content="true" className="absolute inset-x-0 bottom-0 shelf-compact-glass-caption flex min-w-0 flex-col px-2 pb-2 pt-6 sm:px-4 sm:pb-3 sm:pt-12">
          <div data-shelf-grid-meta="true" className="flex min-w-0 items-center justify-between gap-2">
            <span className="shrink-0 text-[10px] font-bold uppercase tracking-[0.14em] text-white/70 sm:text-[11px]">
              {getBookFormatLabel(book)}
            </span>
            {combinedSourceCount !== null && (
              <div data-shelf-grid-cover-source-slot="true" className="min-w-0 max-[400px]:hidden">
                {renderCatalogSources()}
              </div>
            )}
          </div>

          <h3
            data-shelf-grid-cover-title="true"
            className="mt-1 sm:mt-2 min-w-0 text-xs font-bold leading-snug line-clamp-2 transition-colors group-hover:text-accent-500 sm:text-base"
          >
            {displayBookTitle}
          </h3>

          <div data-shelf-grid-cover-tag-slot="true" className="mt-1 max-[360px]:hidden">
            {hasCatalogTags && (
              <div
                data-shelf-grid-cover-tags="true"
                className="max-h-5 w-full overflow-hidden"
              >
                {renderCatalogTags()}
              </div>
            )}
          </div>

          <div data-shelf-grid-progress-block="true" className="mt-2 space-y-1">
            <div className="flex items-center justify-between gap-2">
              <span data-shelf-grid-progress-date="true" className="truncate text-[9px] font-normal uppercase leading-none tracking-tight text-white/70 sm:text-[10px]">
                {progress?.lastRead && percent > 0 ? formatDate(progress.lastRead) : 'Ready to Start'}
              </span>
              <div className="flex shrink-0 items-center gap-1.5">
                {percent > 0 && onDeleteProgress && (
                  <button
                    data-shelf-grid-progress-delete="true"
                    onClick={(e) => {
                      e.stopPropagation();
                      onDeleteProgress(book.id);
                    }}
                    onPointerDown={(e) => e.stopPropagation()}
                    className="flex h-5 w-5 items-center justify-center rounded-full p-0 text-white/70 transition-colors hover:bg-white/5 hover:text-red-400"
                    title="Delete Progress"
                  >
                    <Eraser
                      data-shelf-grid-progress-delete-icon="true"
                      size={14}
                      strokeWidth={2.5}
                    />
                  </button>
                )}
                <span data-shelf-grid-progress-percent="true" className="text-xs font-bold leading-none text-accent-400">{percent.toFixed(1)}%</span>
              </div>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-black/30">
              <div
                className="h-full rounded-full bg-accent-500 transition-all duration-1000 ease-out"
                style={{ width: `${percent}%` }}
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
});
