import { useLibraryPanel } from '../../hooks/useLibraryPanel';
import { X } from 'lucide-react';
import { useResumeBook } from '../LibraryActions';
import React, { useCallback, useState, useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { Book, UserProgress, ViewerSettings } from '../../types';
import { ManageModal } from '../ManageModal';
import { ShelfSearchModal } from '../ShelfSearchModal';
import { ThemeModal } from '../ThemeModal';
import { ConfirmDialog } from '../ConfirmDialog';
import { getThemeClasses, getThemeColors } from '../../lib/themeUtils';

import { queryTagSlotMatches } from '../../lib/discoveryTagSlots';
import { EMPTY_TAG_GRAPH } from '../../lib/discoveryTagGraph';
import { FilterChipRow, LibraryFilterButton, ResumeSummary, ShelfHeader } from './ShelfHeader';
import { BookCard } from './BookCard';
import { EmptyState } from './EmptyState';
import { CloudSyncStatus, FileUploader, FileUploaderHandle } from './FileUploader';
import { ImportBookModal } from './ImportBookModal';
import { editionSources, type EditionSource } from '../../lib/editionTransfer';
import { BookInfoModal } from './BookInfoModal';
import { formatOptions, sourceOptions, sortOptions, ShelfFilterModal } from './ShelfFilterModal';
import { useFilteredBooks, usePreparedShelfBooks } from './useFilteredBooks';
import { useOfflineBookIds } from './useOfflineBookIds';
import { useShelfPreferences } from './useShelfPreferences';
import { DEFAULT_MAX_IMPORT_FILES } from '../../lib/bookFormats';
import type { OwnerKey } from '../../lib/ownerIdentity';
import { usePublicBookCatalog } from '../../hooks/usePublicBookCatalog';
import {
  EMPTY_SHELF_FILTERS,
  shelfCatalogGeneration,
  clearCatalogIds,
  getActiveShelfFilterCount,
  getShelfFilterKey,
  type ShelfFilters,
  type ShelfSortMode,
} from './bookUtils';
import {
  getNextShelfVisibleCount,
  SHELF_PAGE_SIZE,
} from './progressiveBooks';
import { useShelfBookCovers } from './useShelfBookCovers';
import { restoreListViewport } from '../../lib/myPageListScroll';
import { installSampleBooks } from '../../lib/sampleBook';

const desktopTagLayout = '(min-width: 640px)';
const shouldMeasureListTags = () => !window.matchMedia(desktopTagLayout).matches;
const measureListTagsOnServer = () => false;
const subscribeTagLayout = (onChange: () => void) => {
  const query = window.matchMedia(desktopTagLayout);
  query.addEventListener('change', onChange);
  return () => query.removeEventListener('change', onChange);
};

export type ShelfListReturn = { generation?: string; ownerKey: OwnerKey; y: number; count: number; keyword: string; filters: ShelfFilters };
interface ShelfProps {
  listReturn?: ShelfListReturn;
  books: Book[];
  ownerKey: OwnerKey;
  progress: Record<string, UserProgress>;
  googleToken: string | null;
  driveCacheKey: string | null;
  settings: ViewerSettings;
  onUpdateSettings: (s: Partial<ViewerSettings>) => void;
  onOpen: (book: Book, position?: ShelfListReturn, request?: EditionSource) => void;
  onRefresh: () => void;
  onLogout: () => void;
  onLogin: () => void; 
  userEmail: string;
  isOfflineMode: boolean; 
  isGuest: boolean;
  onToggleCloud: () => void; 
  onDeleteProgress?: (bookId: string) => void; 
  onDeleteBook?: (book: Book) => Promise<void>;
  onOfflineRemoved: (id: string) => void;
  onDeleteLocalBookCopy?: (book: Book) => Promise<void>;
  recentlyImportedBookIds?: string[];
  onBookImported?: (book: Book, savedLocally: boolean) => void;
  isCloudTokenValid?: () => boolean;
  onCloudAuthExpired?: () => void;
  themeStyle?: React.CSSProperties;
  onShowMyPage: (section?: 'records' | 'sharing') => void;
  onShowStatistics: () => void;
}

export const Shelf: React.FC<ShelfProps> = ({ 
  books, 
  ownerKey,
  listReturn,
  progress, 
  googleToken,
  driveCacheKey,
  onOpen, 
  onRefresh,
  onOfflineRemoved,
  onLogout,
  onLogin,
  userEmail,
  isOfflineMode,
  isGuest,
  onToggleCloud,
  onDeleteProgress,
  onDeleteBook,
  onDeleteLocalBookCopy,
  settings,
  onUpdateSettings,
  recentlyImportedBookIds = [],
  onBookImported,
  isCloudTokenValid,
  onCloudAuthExpired,
  themeStyle,
  onShowMyPage,
  onShowStatistics,
}) => {
  const [resume] = useState(() => listReturn?.ownerKey === ownerKey ? listReturn : undefined);
  const { panel, open, close } = useLibraryPanel<'settings' | 'offline'>();
  const [showSearch, setShowSearch] = useState(false);
  const [showFilter, setShowFilter] = useState(false);
  const [searchKeyword, setSearchKeyword] = useState(resume?.keyword ?? "");
  const [filters, setFilters] = useState<ShelfFilters>(() => resume?.filters ?? ({
    formats: [...EMPTY_SHELF_FILTERS.formats],
    sources: [...EMPTY_SHELF_FILTERS.sources],
    genreIds: [...EMPTY_SHELF_FILTERS.genreIds],
    tagIds: [...EMPTY_SHELF_FILTERS.tagIds],
    aiSlotIds: [...(EMPTY_SHELF_FILTERS.aiSlotIds ?? [])],
  }));
  const [pendingDeleteProgressId, setPendingDeleteProgressId] = useState<string | null>(null);
  const [selectedBook, setSelectedBookInfo] = useState<Book | null>(null);
  const selectedBookInfo = selectedBook && (books.find(book => book.id === selectedBook.id) ?? null);
  const [showImportConfirm, setShowImportConfirm] = useState(false);
  const [syncStatus, setSyncStatus] = useState<CloudSyncStatus>(null);
  const [isDeletingBook, setIsDeletingBook] = useState(false);
  const [visibleBookCount, setVisibleBookCount] = useState(resume?.count ?? SHELF_PAGE_SIZE);
  const [needsLoadMoreButton, setNeedsLoadMoreButton] = useState(false);
  const [isAddingSampleBook, setIsAddingSampleBook] = useState(false);
  const [sampleBookFeedback, setSampleBookFeedback] = useState('');

  const fileUploaderRef = useRef<FileUploaderHandle>(null);
  const loadMoreRef = useRef<HTMLDivElement | null>(null);
  const loadMorePendingRef = useRef(false);
  const visibleBookCountRef = useRef(resume?.count ?? SHELF_PAGE_SIZE);

  const theme = useMemo(() => getThemeClasses(settings), [settings]);
  const themeBackgroundColor = getThemeColors(settings).bg;
  const { viewMode, sortMode, setSortMode } = useShelfPreferences();
  const measureListTags = useSyncExternalStore(subscribeTagLayout, shouldMeasureListTags, measureListTagsOnServer);
  const catalog = usePublicBookCatalog(books, books.length > 0 || showSearch || showFilter);
  const generation = shelfCatalogGeneration(catalog.snapshot);
  const [filterGeneration, setFilterGeneration] = useState(resume?.generation);
  if (generation && generation !== filterGeneration) {
    setFilterGeneration(generation);
    if (filterGeneration) {
      setFilters(clearCatalogIds);
    }
  }
  const { offlineIds, refreshOfflineBookIds } = useOfflineBookIds(books);
  const preparedBooks = usePreparedShelfBooks(books, progress, catalog.booksById);
  const matchedSlots = useMemo(() => {
    const snapshot = catalog.snapshot;
    const slots = snapshot?.tagSlots;
    if (!slots) return filters.aiSlotIds;
    const labels = [
      ...(filters.aiSlotIds ?? []).map(id => slots.values[id]?.label),
      ...filters.tagIds.map(id => snapshot.tags.get(id)?.label),
    ];
    return labels.flatMap(label => label
      ? [...queryTagSlotMatches(slots, snapshot.tagGraph ?? EMPTY_TAG_GRAPH, label).keys()] : []);
  }, [catalog.snapshot, filters]);
  const activeFilterCount = getActiveShelfFilterCount(filters);
  const hasActiveShelfQuery = Boolean(searchKeyword) || activeFilterCount > 0;
  const filteredBooks = useFilteredBooks(
    preparedBooks,
    searchKeyword,
    sortMode,
    recentlyImportedBookIds,
    filters,
    catalog.snapshot,
  );
  const filterKey = getShelfFilterKey(filters);
  // An unfiltered title/recent list keeps the same membership and order while metadata loads.
  const catalogGeneration = hasActiveShelfQuery || sortMode === 'popularity'
    ? generation ?? catalog.state : undefined;
  const paginationInputsRef = useRef({
    books,
    isOfflineMode,
    searchKeyword,
    sortMode,
    filterKey,
    catalogGeneration,
    userEmail,
    viewMode,
  });
  const previousPaginationInputs = paginationInputsRef.current;
  const paginationChanged = (
    previousPaginationInputs.books !== books
    || previousPaginationInputs.isOfflineMode !== isOfflineMode
    || previousPaginationInputs.searchKeyword !== searchKeyword
    || previousPaginationInputs.sortMode !== sortMode
    || previousPaginationInputs.filterKey !== filterKey
    || previousPaginationInputs.catalogGeneration !== catalogGeneration
    || previousPaginationInputs.userEmail !== userEmail
    || previousPaginationInputs.viewMode !== viewMode
  );
  // Initial catalog hydration must not briefly collapse a restored, expanded list.
  // A new query, identity, sort or layout still starts from the first page.
  const sameList = previousPaginationInputs.isOfflineMode === isOfflineMode && previousPaginationInputs.viewMode === viewMode
    && previousPaginationInputs.searchKeyword === searchKeyword && previousPaginationInputs.sortMode === sortMode
    && previousPaginationInputs.filterKey === filterKey && previousPaginationInputs.userEmail === userEmail;
  const resumeWindow = useRef(Boolean(resume));
  const resetCount = resumeWindow.current && sameList ? (resume?.count ?? SHELF_PAGE_SIZE) : SHELF_PAGE_SIZE;
  const effectiveVisibleCount = paginationChanged ? resetCount : visibleBookCount;
  const openFromShelf = useCallback((book: Book) => {
    onOpen(book, viewMode === 'list' ? {
      generation: filterGeneration, ownerKey, y: window.scrollY, count: effectiveVisibleCount, keyword: searchKeyword, filters,
    } : undefined);
  }, [effectiveVisibleCount, filterGeneration, filters, onOpen, ownerKey, searchKeyword, viewMode]);
  const resumeBook = useResumeBook(books, progress, openFromShelf);
  const visibleBooks = useMemo(
    () => filteredBooks.slice(0, effectiveVisibleCount),
    [effectiveVisibleCount, filteredBooks],
  );
  const hasMoreBooks = effectiveVisibleCount < filteredBooks.length;
  const coverUrls = useShelfBookCovers(visibleBooks);

  const clearShelfQuery = useCallback(() => {
    setSearchKeyword('');
    setFilters({
      formats: [...EMPTY_SHELF_FILTERS.formats],
      sources: [...EMPTY_SHELF_FILTERS.sources],
      genreIds: [...EMPTY_SHELF_FILTERS.genreIds],
      tagIds: [...EMPTY_SHELF_FILTERS.tagIds],
      aiSlotIds: [...(EMPTY_SHELF_FILTERS.aiSlotIds ?? [])],
    });
  }, []);

  const loadMoreBooks = useCallback(() => {
    if (loadMorePendingRef.current) {
      // A prop-driven pagination reset and an IntersectionObserver callback can
      // be batched into one render. In that case the ref may already contain
      // the next page while React kept the reset count. Re-apply the committed
      // ref instead of leaving the sentinel permanently locked.
      setVisibleBookCount((current) => Math.max(
        current,
        Math.min(visibleBookCountRef.current, filteredBooks.length),
      ));
      return;
    }
    const next = getNextShelfVisibleCount(
      visibleBookCountRef.current,
      filteredBooks.length,
    );
    if (next === visibleBookCountRef.current) return;
    loadMorePendingRef.current = true;
    visibleBookCountRef.current = next;
    setVisibleBookCount(next);
  }, [filteredBooks.length]);

  useLayoutEffect(() => {
    if (!resume || ownerKey !== resume.ownerKey) return;
    return restoreListViewport(() => ({ y: resume.y, ready: true }));
  }, [resume, ownerKey]);

  useEffect(() => {
    if (resetCount === SHELF_PAGE_SIZE) resumeWindow.current = false;
    paginationInputsRef.current = {
      books,
      isOfflineMode,
      searchKeyword,
      sortMode,
      filterKey,
      catalogGeneration,
      userEmail,
      viewMode,
    };
    visibleBookCountRef.current = resetCount;
    loadMorePendingRef.current = false;
    setVisibleBookCount(resetCount);
  }, [books, catalogGeneration, filterKey, isOfflineMode, resetCount, searchKeyword, sortMode, userEmail, viewMode]);

  useEffect(() => {
    visibleBookCountRef.current = visibleBookCount;
    loadMorePendingRef.current = false;
  }, [visibleBookCount]);

  useEffect(() => {
    if (!hasMoreBooks) {
      setNeedsLoadMoreButton(false);
      return;
    }
    const target = loadMoreRef.current;
    if (!target) return;
    const initialVisibleCount = effectiveVisibleCount;
    setNeedsLoadMoreButton(false);

    let frameId = 0;
    const checkLoadBoundary = () => {
      frameId = 0;
      if (target.getBoundingClientRect().top <= window.innerHeight + 300) {
        loadMoreBooks();
      }
    };
    const scheduleBoundaryCheck = () => {
      if (frameId) return;
      frameId = window.requestAnimationFrame(checkLoadBoundary);
    };
    window.addEventListener('scroll', scheduleBoundaryCheck, { passive: true });
    window.addEventListener('resize', scheduleBoundaryCheck);
    scheduleBoundaryCheck();
    const fallbackTimerId = window.setTimeout(() => {
      if (visibleBookCountRef.current <= initialVisibleCount) {
        setNeedsLoadMoreButton(true);
      }
    }, 1_500);

    let observer: IntersectionObserver | null = null;
    if (typeof IntersectionObserver === 'undefined') {
      setNeedsLoadMoreButton(true);
    } else {
      try {
        observer = new IntersectionObserver(([entry]) => {
          if (entry?.isIntersecting) loadMoreBooks();
        }, { rootMargin: '300px 0px' });
        observer.observe(target);
      } catch {
        setNeedsLoadMoreButton(true);
      }
    }

    return () => {
      if (frameId) window.cancelAnimationFrame(frameId);
      window.removeEventListener('scroll', scheduleBoundaryCheck);
      window.removeEventListener('resize', scheduleBoundaryCheck);
      window.clearTimeout(fallbackTimerId);
      observer?.disconnect();
    };
  }, [effectiveVisibleCount, hasMoreBooks, loadMoreBooks]);

  const handleCloudAuthExpired = useCallback(() => {
    onCloudAuthExpired?.();
  }, [onCloudAuthExpired]);

  const handleShowImportConfirm = useCallback((show: boolean) => {
    if (show && !isOfflineMode && isCloudTokenValid?.() === false) {
      handleCloudAuthExpired();
      return;
    }
    setShowImportConfirm(show);
  }, [handleCloudAuthExpired, isCloudTokenValid, isOfflineMode]);

  const handleRequestBookInfo = useCallback((book: Book) => {
    if (!onDeleteBook) return;
    setSelectedBookInfo(book);
  }, [onDeleteBook]);

  const handleConfirmImportFiles = useCallback((files: File[]) => {
    void fileUploaderRef.current?.importFiles(files);
  }, []);

  const handleAddSampleBook = useCallback(async () => {
    if (isAddingSampleBook) return;
    setIsAddingSampleBook(true);
    setSampleBookFeedback('');
    try {
      const books = await installSampleBooks();
      books.forEach((book, index) => {
        onBookImported?.(book, index === books.length - 1);
      });
      await refreshOfflineBookIds();
    } catch (error) {
      console.error('[Shelf] Failed to install sample book:', error);
      setSampleBookFeedback('샘플 도서를 추가하지 못했습니다. 다시 시도해 주세요.');
    } finally {
      setIsAddingSampleBook(false);
    }
  }, [isAddingSampleBook, onBookImported, refreshOfflineBookIds]);

  const handleConfirmDeleteBook = useCallback(async () => {
    if (!selectedBookInfo || !onDeleteBook) return;
    setIsDeletingBook(true);
    try {
      await onDeleteBook(selectedBookInfo);
      setSelectedBookInfo(null);
    } finally {
      setIsDeletingBook(false);
    }
  }, [onDeleteBook, selectedBookInfo]);

  const handleDeleteLocalBookCopy = useCallback(async () => {
    if (!selectedBookInfo || !onDeleteLocalBookCopy) return;
    setIsDeletingBook(true);
    try {
      await onDeleteLocalBookCopy(selectedBookInfo);
      setSelectedBookInfo(null);
      await refreshOfflineBookIds();
    } finally {
      setIsDeletingBook(false);
    }
  }, [onDeleteLocalBookCopy, refreshOfflineBookIds, selectedBookInfo]);

  const stateRef = useRef({ showSearch, showFilter, selectedBookInfo, isDeletingBook });
  useEffect(() => {
    stateRef.current = { showSearch, showFilter, selectedBookInfo, isDeletingBook };
  }, [isDeletingBook, selectedBookInfo, showFilter, showSearch]);

  useEffect(() => {
    // Consume the profile shortcut once, before creating the shelf's Back entry.
    const action = window.history.state?.shelfAction;
    if (action) {
      window.history.replaceState(null, '', window.location.href);
      if (action === 'search') setShowSearch(true);
      if (action === 'import') handleShowImportConfirm(true);
    }
    if (window.history.state?.panel !== 'shelf') {
      window.history.pushState({ panel: 'shelf' }, '', '');
    }
    const handlePopState = (event: PopStateEvent) => {
      // The nested cover owns the same-URL history entry above the book information.
      if (event.state?.panel === 'shelf' && document.querySelector('[data-book-info-modal] dialog[open]')) return;
      const {
        showSearch,
        showFilter,
        selectedBookInfo,
        isDeletingBook,
      } = stateRef.current;
      if (showSearch || showFilter || selectedBookInfo) {
        if (showFilter) setShowFilter(false);
        else if (showSearch) setShowSearch(false);
        if (selectedBookInfo && !isDeletingBook) setSelectedBookInfo(null);
        window.history.pushState({ panel: 'shelf' }, '', '');
      }
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, [handleShowImportConfirm]);

  const snapshot = catalog.snapshot;
  function filterChips<K extends keyof ShelfFilters>(key: K, label: (id: NonNullable<ShelfFilters[K]>[number]) => string) {
    const values = (filters[key] ?? []) as NonNullable<ShelfFilters[K]>[number][];
    return values.map(id => ({
      label: label(id),
      remove: () => setFilters(current => ({
        ...current, [key]: current[key]?.filter(value => value !== id),
      })),
    }));
  }
  const chips = [
    ...filterChips('formats', id => formatOptions.find(option => option.id === id)?.label ?? id),
    ...filterChips('sources', id => sourceOptions.find(option => option.id === id)?.label ?? id),
    ...filterChips('genreIds', id => snapshot?.genres.get(id) ?? '장르'),
    ...filterChips('tagIds', id => '#' + (snapshot?.tags.get(id)?.label ?? '태그')),
    ...filterChips('aiSlotIds', id => '#' + (snapshot?.tagSlots?.values[id]?.label ?? 'AI 태그')),
    ...filterChips('excludedTags', tag => '제외 #' + tag),
  ];
  if (searchKeyword && !showSearch) chips.unshift({ label: searchKeyword, remove: () => setSearchKeyword('') });
  const filterTitle = `책장 정렬·필터: ${sortOptions.find(option => option.id === sortMode)?.label}${activeFilterCount ? ', 필터 ' + activeFilterCount + '개' : ''}`;
  const filterRow = (
    <div className="library-filter-row app-radius-exempt flex shrink-0 items-center justify-end gap-2">
      {!showSearch && !hasActiveShelfQuery && resumeBook && <ResumeSummary resume={resumeBook} />}
      {hasActiveShelfQuery && (
        <FilterChipRow data-shelf-results-summary="true" data-shelf-active-filter-count={activeFilterCount}>
          {chips.map(({ label, remove }, index) => (
            <button type="button" key={index + label} aria-label={label + ' 제거'} onClick={remove}
              className="app-reader-menu-surface relative flex h-9 max-w-full shrink-0 items-center gap-1.5 rounded-full border px-3 text-xs font-semibold shadow-lg">
              <span className="truncate">{label}</span><X size={14} aria-hidden="true" className="shrink-0" />
            </button>
          ))}
          {!showSearch && <button type="button" data-shelf-clear-filter="true" aria-label="검색 및 필터 초기화"
            onClick={clearShelfQuery} className="app-reader-menu-surface relative flex h-9 shrink-0 items-center gap-1 rounded-full border px-3 text-xs font-semibold">
            {filteredBooks.length}권 · 초기화
          </button>}
        </FilterChipRow>
      )}
      <LibraryFilterButton dockStyle={settings.shelfDockStyle} active={sortMode !== 'recent' || activeFilterCount > 0}
        data-shelf-filter-control="true" title={filterTitle} aria-label={filterTitle}
        aria-haspopup="dialog" onClick={() => setShowFilter(true)} />
    </div>
  );

  return (
    <div
      className={`min-h-screen ${theme.bg} ${theme.text} font-sans pb-[calc(9rem+env(safe-area-inset-bottom))] transition-colors duration-300`}
      style={themeStyle}
    >
      <ShelfHeader 
        isOfflineMode={isOfflineMode}
        isGuest={isGuest}
        syncStatus={syncStatus}
        onCancelSync={() => fileUploaderRef.current?.cancelUpload()}
        userEmail={userEmail}
        searchKeyword={searchKeyword}
        filterRow={filterRow}
        dockStyle={settings.shelfDockStyle}
        onToggleCloud={onToggleCloud}
        onLogin={onLogin}
        onLogout={onLogout}
        setShowSearch={setShowSearch}
        onSettings={() => open('settings')}
        onManage={() => open('offline')}
        setShowImportConfirm={handleShowImportConfirm}
        showSearch={showSearch}
        resume={resumeBook}
        onShowMyPage={onShowMyPage}
        onShowStatistics={onShowStatistics}
      />

      <FileUploader 
        ref={fileUploaderRef}
        googleToken={googleToken}
        driveCacheKey={driveCacheKey}
        isOfflineMode={isOfflineMode}
        onRefresh={onRefresh}
        onBookImported={onBookImported}
        setSyncStatus={setSyncStatus}
        isCloudTokenValid={isCloudTokenValid}
        onCloudAuthExpired={handleCloudAuthExpired}
      />

      <main data-shelf-content="true" className={`max-w-7xl mx-auto pt-3 pb-8 ${viewMode === 'list' ? 'px-6' : 'px-4 sm:px-6'}`}>
        {filteredBooks.length > 0 ? (
          <div className={`grid ${
            viewMode === 'simple'
              ? 'grid-cols-3 gap-x-1.5 gap-y-5 sm:gap-x-4 sm:gap-y-6 md:grid-cols-4 lg:grid-cols-5'
              : viewMode === 'grid'
                ? 'grid-cols-3 gap-x-1.5 gap-y-3 sm:gap-4 md:grid-cols-4 lg:grid-cols-5'
                : 'grid-cols-1 gap-0'
          }`}>
            {visibleBooks.map((book) => (
              <BookCard 
                key={book.id}
                book={book}
                progress={progress[book.id]}
                isDownloaded={isOfflineMode || offlineIds.has(book.id)}
                viewMode={viewMode}
                matchedSlots={matchedSlots}
                measureListTags={viewMode === 'list' && measureListTags}
                theme={theme}
                themeBackgroundColor={themeBackgroundColor}
                catalog={catalog.booksById.get(book.id)}
                coverUrl={coverUrls.get(book.id)}
                onOpen={openFromShelf}
                onDeleteProgress={setPendingDeleteProgressId}
                onRequestBookInfo={handleRequestBookInfo}
              />
            ))}
          </div>
        ) : (
          <EmptyState 
            searchKeyword={searchKeyword}
            activeFilterCount={activeFilterCount}
            isOfflineMode={isOfflineMode}
            isGuest={isGuest}
            theme={theme}
            onClearFilters={clearShelfQuery}
            onToggleCloud={onToggleCloud}
            onLogin={onLogin}
            onShowImportConfirm={() => handleShowImportConfirm(true)}
            onAddSampleBook={() => void handleAddSampleBook()}
            isAddingSampleBook={isAddingSampleBook}
            sampleBookFeedback={sampleBookFeedback}
          />
        )}
      </main>

      {hasMoreBooks && (
        <div ref={loadMoreRef} className="max-w-7xl mx-auto px-6 pb-8 text-center">
          {needsLoadMoreButton && (
            <button
              type="button"
              onClick={loadMoreBooks}
              className="app-control-radius-lg bg-accent-500 px-5 py-2 text-sm font-bold text-white"
            >
              더 보기
            </button>
          )}
        </div>
      )}

      {panel === 'offline' && (
        <ManageModal 
          onClose={close}
          onUpdate={id => { onOfflineRemoved(id); void refreshOfflineBookIds(); }}
          theme={theme}
        />
      )}

      {showSearch && (
        <ShelfSearchModal
          filterRow={filterRow}
          filterOpen={showFilter}
          dockStyle={settings.shelfDockStyle}
          themeBackgroundColor={themeBackgroundColor}
          onClose={() => setShowSearch(false)}
          onSearch={(keyword) => setSearchKeyword(keyword)}
          initialKeyword={searchKeyword}
          theme={theme}
          books={preparedBooks}
          filters={filters}
          catalog={catalog.snapshot}
          sortMode={sortMode}
          onSelectTag={(tagId) => {
            setFilters((current) => current.tagIds.includes(tagId) ? current : ({
              ...current,
              tagIds: [...current.tagIds, tagId],
            }));
            setSearchKeyword('');
          }}
          onSelectAiSlot={(slotId) => {
            setFilters((current) => {
              const currentSlots = current.aiSlotIds ?? [];
              return currentSlots.includes(slotId)
                ? current
                : { ...current, aiSlotIds: [...currentSlots, slotId],
                    excludedTags: current.excludedTags?.filter(label => label !== catalog.snapshot?.tagSlots?.values[slotId]?.label) };
            });
            setSearchKeyword('');
          }}
          onOpen={onOpen}
          progress={progress}
          offlineIds={offlineIds}
          isOfflineMode={isOfflineMode}
        />
      )}

      {showFilter && (
        <ShelfFilterModal
          books={preparedBooks}
          filters={filters}
          sortMode={sortMode}
          catalog={catalog.snapshot}
          catalogState={catalog.state}
          theme={theme}
          onRetryCatalog={catalog.retry}
          onApply={(nextSortMode: ShelfSortMode, nextFilters: ShelfFilters) => {
            setSortMode(nextSortMode);
            setFilters({
              formats: [...nextFilters.formats],
              sources: [...nextFilters.sources],
              genreIds: [...nextFilters.genreIds],
              tagIds: [...nextFilters.tagIds],
              excludedTags: nextFilters.excludedTags,
              aiSlotIds: [...(nextFilters.aiSlotIds ?? [])],
            });
            setShowFilter(false);
          }}
          onClose={() => setShowFilter(false)}
        />
      )}

      {panel === 'settings' && (
        <ThemeModal
          settings={settings}
          onUpdateSettings={onUpdateSettings}
          onClose={close}
          theme={theme}
        />
      )}

      {pendingDeleteProgressId && onDeleteProgress && (
        <ConfirmDialog
          message="읽은 내역을 삭제하시겠습니까?"
          subMessage="해당 도서의 진행률이 초기화됩니다."
          confirmLabel="삭제"
          theme={theme}
          onConfirm={() => { onDeleteProgress(pendingDeleteProgressId); setPendingDeleteProgressId(null); }}
          onCancel={() => setPendingDeleteProgressId(null)}
        />
      )}

      {selectedBookInfo && onDeleteBook && (
        <BookInfoModal
          key={`${selectedBookInfo.id}:${selectedBookInfo.source}:${isOfflineMode}`}
          book={selectedBookInfo}
          ownerKey={ownerKey}
          progress={progress[selectedBookInfo.id]}
          editions={editionSources(ownerKey, selectedBookInfo, books, progress, true)}
          onEdition={(source) => {
            setSelectedBookInfo(null);
            onOpen(selectedBookInfo, undefined, source);
          }}
          isDownloaded={isOfflineMode || selectedBookInfo.source === 'local' || offlineIds.has(selectedBookInfo.id)}
          isOfflineMode={isOfflineMode}
          theme={theme}
          themeBackgroundColor={themeBackgroundColor}
          catalog={catalog.booksById.get(selectedBookInfo.id)}
          catalogState={catalog.state}
          onCatalogRefresh={catalog.retry}
          isDeleting={isDeletingBook}
          onOpen={(book) => {
            if (isDeletingBook) return;
            setSelectedBookInfo(null);
            onOpen(book);
          }}
          onDelete={handleConfirmDeleteBook}
          onDeleteLocalCopy={onDeleteLocalBookCopy ? handleDeleteLocalBookCopy : undefined}
          onClose={() => { if (!isDeletingBook) setSelectedBookInfo(null); }}
        />
      )}

      {showImportConfirm && (
        <ImportBookModal
          theme={theme}
          isOfflineMode={isOfflineMode}
          isGuest={isGuest}
          maxFiles={DEFAULT_MAX_IMPORT_FILES}
          onClose={() => setShowImportConfirm(false)}
          onConfirm={handleConfirmImportFiles}
          onLogin={onLogin}
          onToggleCloud={onToggleCloud}
        />
      )}
    </div>
  );
};
