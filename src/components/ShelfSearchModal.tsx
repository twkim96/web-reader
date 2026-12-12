import React, { useDeferredValue, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Search, Eraser, CheckCircle2, Hash } from 'lucide-react';
import Image from 'next/image';
import { useShelfBookCovers } from './shelf/useShelfBookCovers';
import { GeneratedBookCover } from './shelf/GeneratedBookCover';
import { DockSearch } from './shelf/ShelfHeader';
import { Book, UserProgress, ShelfDockStyle } from '../types';
import type { PublicBookCatalogSnapshot } from '../lib/publicBookCatalog';
import {
  filterAndSortPreparedBooks,
  getProgressTime,
  getShelfDisplayTags,
  matchesShelfFilters,
  type PreparedShelfBook,
  type ShelfFilters,
  type ShelfSortMode,
  type ShelfTheme,
} from './shelf/bookUtils';
import { EMPTY_TAG_GRAPH } from '../lib/discoveryTagGraph';
import { matchesShelfAiSlot, matchesShelfPlatformTag, previewTagsForBook, queryTagSlotMatches } from '../lib/discoveryTagSlots';
import { useBodyScrollLock } from '../hooks/useBodyScrollLock';
import { useBookTitleDisplay } from '../contexts/BookTitleDisplayContext';
import {
  normalizeShelfTagQuery,
  searchShelfUnifiedTags,
  type ShelfUnifiedTagSuggestion,
} from './shelf/tagSearch';

interface ShelfSearchModalProps {
  filterRow: React.ReactNode;
  filterOpen: boolean;
  dockStyle: ShelfDockStyle;
  onClose: () => void;
  onSearch: (keyword: string) => void;
  onSelectTag: (tagId: number) => void;
  onSelectAiSlot?: (slotId: number) => void;
  initialKeyword: string;
  theme: ShelfTheme;
  themeBackgroundColor?: string;
  books: PreparedShelfBook[];
  filters: ShelfFilters;
  catalog: PublicBookCatalogSnapshot | null;
  sortMode: ShelfSortMode;
  onOpen: (book: Book) => void;
  progress: Record<string, UserProgress>;
  offlineIds: Set<string>;
  isOfflineMode: boolean;
}

export const ShelfSearchModal: React.FC<ShelfSearchModalProps> = ({
  dockStyle,
  filterRow,
  filterOpen,
  onClose,
  onSearch,
  onSelectTag,
  onSelectAiSlot,
  initialKeyword,
  theme,
  themeBackgroundColor,
  books,
  filters,
  catalog,
  onOpen,
  progress,
  offlineIds,
  isOfflineMode,
  sortMode,
}) => {
  useBodyScrollLock();
  const formatBookTitle = useBookTitleDisplay();
  const [keyword, setKeyword] = useState(initialKeyword);
  const backdrop = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const viewport = window.visualViewport;
    const layer = backdrop.current;
    if (!viewport || !layer) return;
    const position = () => {
      layer.style.setProperty('--search-height', viewport.height + 'px');
      layer.style.top = viewport.offsetTop + 'px';
      layer.style.height = viewport.height + 'px';
    };
    position();
    viewport.addEventListener('resize', position);
    viewport.addEventListener('scroll', position);
    return () => {
      viewport.removeEventListener('resize', position);
      viewport.removeEventListener('scroll', position);
    };
  }, []);
  const composingRef = useRef(false);
  const deferredKeyword = useDeferredValue(keyword);
  const trimmed = deferredKeyword.trim();
  const tagMode = trimmed.startsWith('#');
  const tagQuery = tagMode ? normalizeShelfTagQuery(trimmed.slice(1)) : '';

  const preparedById = useMemo(() => new Map(
    books.map((prepared) => [prepared.book.id, prepared]),
  ), [books]);
  const matchingTags = useMemo(() => {
    if (!tagMode || !catalog) return [];
    return searchShelfUnifiedTags(books, catalog, tagQuery, 8);
  }, [books, catalog, tagMode, tagQuery]);
  const matchedSlots = useMemo(() => {
    const slots = catalog?.tagSlots;
    if (!slots) return [];
    return matchingTags.flatMap(({ label }) =>
      [...queryTagSlotMatches(slots, catalog.tagGraph ?? EMPTY_TAG_GRAPH, label).keys()]);
  }, [catalog, matchingTags]);
  const filteredBooks = useMemo(() => {
    if (!trimmed) return [];
    if (!tagMode) {
      return filterAndSortPreparedBooks(books, trimmed, sortMode, [], filters, catalog).slice(0, 5);
    }
    if (matchingTags.length === 0) return [];
    const graph = catalog?.tagGraph ?? EMPTY_TAG_GRAPH;
    const slots = catalog?.tagSlots;
    const candidates = books.filter((prepared) => {
      if (!matchesShelfFilters(prepared, filters, catalog)) return false;
      const record = prepared.catalog?.record;
      if (!record) return false;
      const labels = prepared.catalog?.tags.map((tag) => tag.label) ?? [];
      return matchingTags.some((suggestion) => {
        if (suggestion.aiSlotId !== undefined && onSelectAiSlot && slots) {
          return matchesShelfAiSlot(labels, record.aiSlotIds, suggestion.aiSlotId, slots, graph);
        }
        if (suggestion.tagId !== undefined) {
          return matchesShelfPlatformTag(record.tagIds, record.aiSlotIds, suggestion.tagId, suggestion.label, slots, graph, labels);
        }
        return false;
      });
    });
    return filterAndSortPreparedBooks(candidates, '', sortMode).slice(0, 5);
  }, [books, catalog, filters, matchingTags, onSelectAiSlot, sortMode, tagMode, trimmed]);
  const coverUrls = useShelfBookCovers(filteredBooks);

  const selectTagSuggestion = (suggestion: ShelfUnifiedTagSuggestion) => {
    if (suggestion.aiSlotId !== undefined && onSelectAiSlot) {
      onSelectAiSlot(suggestion.aiSlotId);
    } else if (suggestion.tagId !== undefined) {
      onSelectTag(suggestion.tagId);
    }
    onSearch('');
    onClose();
  };
  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    if (composingRef.current) return;
    if (tagMode) {
      if (matchingTags[0]) selectTagSuggestion(matchingTags[0]);
      return;
    }
    onSearch(keyword);
    onClose();
  };
  const formatDate = (timestamp: unknown) => {
    const time = getProgressTime(timestamp);
    if (!time) return null;
    return new Date(time).toLocaleDateString('ko-KR', { month: 'numeric', day: 'numeric' });
  };

  return (
    <div ref={backdrop} inert={filterOpen} className="fixed inset-0 z-[110] flex items-end justify-center pb-[calc(0.75rem+env(safe-area-inset-bottom))]" onClick={onClose}>
      <div
        data-shelf-search-modal="true" role="dialog" aria-modal="true" aria-label="서재 검색"
        onKeyDown={event => {
          if (event.defaultPrevented || event.nativeEvent.isComposing) return;
          if (event.key === 'Escape') {
            event.preventDefault();
            onClose();
          }
          if (event.key !== 'Tab') return;
          const controls = [...event.currentTarget.querySelectorAll<HTMLElement>('input:enabled, button:enabled, a[href]')]
            .filter(element => element.tabIndex >= 0 && element.getClientRects().length);
          event.preventDefault();
          const index = controls.indexOf(event.target as HTMLElement);
          const next = index + (event.shiftKey ? -1 : 1);
          controls[(next + controls.length) % controls.length]?.focus();
        }}
        className="flex max-h-full w-[94%] max-w-sm flex-col-reverse gap-1.5"
        onClick={(event) => event.stopPropagation()}
      >
        <DockSearch dockStyle={dockStyle} onClose={onClose} onSubmit={handleSubmit}>
          <span className="ml-3 shrink-0 opacity-80">
            {tagMode ? <Hash size={21} className="text-accent-500" /> : <Search size={21} />}
          </span>
          <input
            data-shelf-search-input="true" aria-label="서재 검색"
            autoFocus
            type="text"
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
            onCompositionStart={() => { composingRef.current = true; }}
            onCompositionEnd={() => { composingRef.current = false; }}
            placeholder="도서 이름 또는 #태그 검색..."
            className="h-full bg-transparent text-base font-medium placeholder:text-current placeholder:opacity-85"
          />
          {keyword && (
            <button
              type="button"
              onClick={() => { setKeyword(''); onSearch(''); }}
              aria-label="도서 검색어 지우기"
              className="mr-0.5 flex size-11 shrink-0 items-center justify-center rounded-full opacity-50 transition-all hover:bg-black/10 hover:opacity-100 sm:mr-1"
            >
              <Eraser size={18} />
            </button>
          )}
        </DockSearch>
        {filterRow}

        {trimmed && (
          <div className={`app-panel-radius app-search-modal-radius app-search-surface app-radius-exempt flex min-h-0 flex-col overflow-hidden border ${theme.border} ${theme.bg} ${theme.text} shadow-2xl`}>
            <div className="min-h-0 overflow-y-auto overscroll-contain">
              {filteredBooks.length > 0 ? (
                <div className="py-2">
                  <div className="px-6 py-2 text-[10px] font-black uppercase tracking-widest text-accent-500">
                    {tagMode ? '이 태그를 사용하는 도서' : 'Books'}
                  </div>
                  {filteredBooks.map((book) => {
                    const bookProgress = progress[book.id];
                    const isDownloaded = isOfflineMode || offlineIds.has(book.id);
                    const lastDate = formatDate(bookProgress?.lastRead);
                    const percent = bookProgress?.progressPercent;
                    const prepared = preparedById.get(book.id);
                    const tagPreview = previewTagsForBook(getShelfDisplayTags(prepared?.catalog), matchedSlots).slice(0, 2);
                    return (
                      <button
                        key={book.id}
                        type="button"
                        onClick={() => { onClose(); onOpen(book); }}
                        className="group flex w-full items-center gap-2 px-4 py-3 text-left transition-colors hover:bg-accent-500/10 sm:gap-4 sm:px-6"
                      >
                        <div className="relative shrink-0">
                          <div className="relative h-[60px] w-10 overflow-hidden rounded-sm sm:h-[66px] sm:w-11">
                            {coverUrls.get(book.id) ? (
                              <Image src={coverUrls.get(book.id)!} alt="" fill sizes="44px" unoptimized className="object-cover" />
                            ) : (
                              <GeneratedBookCover identity={book.id} title={formatBookTitle(book.name)} variant="list" surroundingBackgroundColor={themeBackgroundColor} />
                            )}
                          </div>
                          {isDownloaded && (
                            <div className="absolute -right-1.5 -top-1.5 rounded-full border-2 border-white bg-green-500 p-0.5 text-white shadow-sm dark:border-slate-900">
                              <CheckCircle2 size={10} strokeWidth={4} />
                            </div>
                          )}
                        </div>
                        <div className="min-w-0 flex-1">
                          <span className="line-clamp-2 break-words text-sm font-normal leading-snug transition-colors group-hover:text-accent-500">{formatBookTitle(book.name)}</span>
                          <div className="mt-1.5 flex min-w-0 items-center gap-2">
                            {(prepared?.catalog?.genreLabel || tagPreview.length > 0) && (
                              <div className="flex min-w-0 flex-1 gap-1 overflow-hidden text-[9px] font-medium">
                                {prepared?.catalog?.genreLabel && (
                                  <span className="app-tag-radius app-tag-material shrink-0 px-1.5 py-0.5 [--app-tag-color:var(--accent-500)]">{prepared.catalog.genreLabel}</span>
                                )}
                                {tagPreview.map((tag) => (
                                  <span
                                    key={tag.key}
                                    data-ai-tag={tag.isAi ? 'true' : undefined}
                                    className={`app-tag-radius app-tag-material shrink-0 px-1.5 py-0.5 ${
                                      tag.isAi ? '[--app-tag-color:var(--accent-500)]' : ''
                                    }`}
                                  >
                                    #{tag.label}
                                  </span>
                                ))}
                              </div>
                            )}
                            {(lastDate || percent !== undefined) && (
                              <div className="ml-auto flex shrink-0 items-center gap-1.5 whitespace-nowrap sm:gap-2">
                                {lastDate && <span className="text-xs font-bold app-menu-secondary">{lastDate}</span>}
                                {percent !== undefined && percent > 0 && (
                                  <span className="rounded-md bg-accent-500/10 px-1.5 py-0.5 text-[10px] font-medium text-accent-500">{percent.toFixed(1)}%</span>
                                )}
                              </div>
                            )}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              ) : (
                <div className="py-12 text-center text-sm font-bold app-menu-secondary">검색 결과가 없습니다.</div>
              )}

              {!tagMode && filteredBooks.length > 0 && (
                <div
                  data-shelf-search-results-footer="true"
                  className={`app-search-results-footer flex justify-center border-t p-4 ${theme.border}`}
                >
                  <button
                    type="button"
                    data-shelf-search-results-action="true"
                    onClick={handleSubmit}
                    className={`app-search-results-action relative z-[1] flex items-center gap-2 rounded-full border px-4 py-2 text-[10px] font-black uppercase tracking-widest transition-[filter] hover:brightness-110 ${theme.border}`}
                  >
                    <Search size={14} /> 전체 검색 결과 화면 보기
                  </button>
                </div>
              )}
            </div>
            {tagMode && matchingTags.length > 0 && (
              <section data-shelf-tag-search-results="true" className={`max-h-[min(13rem,calc((var(--search-height,100dvh)-9rem)*0.5))] shrink-0 overflow-y-auto overscroll-contain border-t ${theme.border} px-4 py-3 sm:px-6`}>
                <h3 className="text-[10px] font-black uppercase tracking-widest text-accent-500">태그</h3>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {matchingTags.map((tag) => (
                    <button
                      key={tag.id}
                      type="button"
                      data-shelf-tag-search-result={tag.id}
                      onClick={() => selectTagSuggestion(tag)}
                      className={`app-tag-radius app-tag-material app-filter-tag-material border ${theme.border} px-3 py-1.5 text-xs font-black transition-colors hover:border-accent-500/50 ${
                        tag.aiSlotId !== undefined ? '[--app-tag-color:var(--accent-500)]' : ''
                      }`}
                    >
                      #{tag.label}
                      {tag.shelfTitleCount > 0 && (
                        <> <span className="app-menu-secondary">{tag.shelfTitleCount.toLocaleString('ko-KR')}권</span></>
                      )}
                    </button>
                  ))}
                </div>
              </section>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
