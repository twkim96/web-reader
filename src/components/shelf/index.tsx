import { ResumeBook } from '../LibraryActions';
import React, { useCallback, useState, useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { Book, UserProgress, ViewerSettings } from '../../types';
import { ManageModal } from '../ManageModal';
import { ShelfSearchModal } from '../ShelfSearchModal';
import { ThemeModal } from '../ThemeModal';
import { ConfirmDialog } from '../ConfirmDialog';
import { getThemeClasses, getThemeColors } from '../../lib/themeUtils';

import { queryTagSlotMatches } from '../../lib/discoveryTagSlots';
import { EMPTY_TAG_GRAPH } from '../../lib/discoveryTagGraph';
import { ShelfHeader } from './ShelfHeader';
import { ShelfMenuEdgeShade } from './ShelfMenuEdgeShade';
import { BookCard } from './BookCard';
import { EmptyState } from './EmptyState';
import { CloudSyncStatus, FileUploader, FileUploaderHandle } from './FileUploader';
import { ImportBookModal } from './ImportBookModal';
import { BookInfoModal } from './BookInfoModal';
import { ShelfFilterModal } from './ShelfFilterModal';
import { useFilteredBooks, usePreparedShelfBooks } from './useFilteredBooks';
import { useOfflineBookIds } from './useOfflineBookIds';
import { useShelfPreferences } from './useShelfPreferences';
import { DEFAULT_MAX_IMPORT_FILES } from '../../lib/bookFormats';
import type { OwnerKey } from '../../lib/ownerIdentity';
import { usePublicBookCatalog } from '../../hooks/usePublicBookCatalog';
import {
  EMPTY_SHELF_FILTERS,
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

export type ShelfListReturn = { ownerKey: OwnerKey; y: number; count: number; keyword: string; filters: ShelfFilters };
interface ShelfProps {
  listReturn?: ShelfListReturn;
  books: Book[];
  ownerKey: OwnerKey;
  progress: Record<string, UserProgress>;
  googleToken: string | null;
  driveCacheKey: string | null;
  settings: ViewerSettings;
  onUpdateSettings: (s: Partial<ViewerSettings>) => void;
  onOpen: (book: Book, position?: ShelfListReturn) => void;
  onRefresh: () => void;
  onLogout: () => void;
  onLogin: () => void; 
  userEmail: string;
  isOfflineMode: boolean; 
  isGuest: boolean;
  onToggleCloud: () => void; 
  onDeleteProgress?: (bookId: string) => void; 
  onDeleteBook?: (book: Book) => Promise<void>;
  onDeleteLocalBookCopy?: (book: Book) => Promise<void>;
  recentlyImportedBookIds?: string[];
  onBookImported?: (book: Book, savedLocally: boolean) => void;
  isCloudTokenValid?: () => boolean;
  onCloudAuthExpired?: () => void;
  themeStyle?: React.CSSProperties;
  onShowMyPage: (section?: 'calendar' | 'sharing') => void;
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
  const [showManage, setShowManage] = useState(false);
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
  const [showThemeModal, setShowThemeModal] = useState(false);
  const [pendingDeleteProgressId, setPendingDeleteProgressId] = useState<string | null>(null);
  const [selectedBookInfo, setSelectedBookInfo] = useState<Book | null>(null);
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
  const { viewMode, sortMode, toggleViewMode, setSortMode } = useShelfPreferences();
  const measureListTags = useSyncExternalStore(subscribeTagLayout, shouldMeasureListTags, measureListTagsOnServer);
  const catalog = usePublicBookCatalog(books, books.length > 0 || showSearch || showFilter);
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
  const catalogGeneration = catalog.snapshot
    ? `${catalog.snapshot.manifest.generation}:${catalog.snapshot.deltaGeneration ?? 'base'}`
    : catalog.state;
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
      ownerKey, y: window.scrollY, count: effectiveVisibleCount, keyword: searchKeyword, filters,
    } : undefined);
  }, [effectiveVisibleCount, filters, onOpen, ownerKey, searchKeyword, viewMode]);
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
      await refreshOfflineBookIds();
    } finally {
      setIsDeletingBook(false);
    }
  }, [onDeleteLocalBookCopy, refreshOfflineBookIds, selectedBookInfo]);

  const stateRef = useRef({ showManage, showSearch, showFilter, selectedBookInfo, isDeletingBook });
  useEffect(() => {
    stateRef.current = { showManage, showSearch, showFilter, selectedBookInfo, isDeletingBook };
  }, [isDeletingBook, selectedBookInfo, showFilter, showManage, showSearch]);

  useEffect(() => {
    // Consume the profile shortcut once, before creating the shelf's Back entry.
    const action = window.history.state?.shelfAction;
    if (action) {
      window.history.replaceState(null, '', window.location.href);
      if (action === 'search') setShowSearch(true);
      if (action === 'import') handleShowImportConfirm(true);
      if (action === 'view') toggleViewMode();
    }
    if (window.history.state?.panel !== 'shelf') {
      window.history.pushState({ panel: 'shelf' }, '', '');
    }
    const handlePopState = () => {
      const {
        showManage,
        showSearch,
        showFilter,
        selectedBookInfo,
        isDeletingBook,
      } = stateRef.current;
      if (showManage || showSearch || showFilter || selectedBookInfo) {
        if (showManage) setShowManage(false);
        if (showSearch) setShowSearch(false);
        if (showFilter) setShowFilter(false);
        if (selectedBookInfo && !isDeletingBook) setSelectedBookInfo(null);
        window.history.pushState({ panel: 'shelf' }, '', '');
      }
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, [handleShowImportConfirm, toggleViewMode]);

  return (
    <div
      className={`min-h-screen ${theme.bg} ${theme.text} font-sans pb-[calc(10rem+env(safe-area-inset-bottom))] transition-colors duration-300`}
      style={themeStyle}
    >
      <ShelfMenuEdgeShade />
      <ShelfHeader 
        isOfflineMode={isOfflineMode}
        isGuest={isGuest}
        syncStatus={syncStatus}
        onCancelSync={() => fileUploaderRef.current?.cancelUpload()}
        userEmail={userEmail}
        searchKeyword={searchKeyword}
        sortMode={sortMode}
        activeFilterCount={activeFilterCount}
        viewMode={viewMode}
        dockStyle={settings.shelfDockStyle}
        onToggleCloud={onToggleCloud}
        onLogin={onLogin}
        onLogout={onLogout}
        setShowSearch={setShowSearch}
        onShowFilters={() => setShowFilter(true)}
        onToggleViewMode={toggleViewMode}
        setShowThemeModal={setShowThemeModal}
        setShowManage={setShowManage}
        setShowImportConfirm={handleShowImportConfirm}
        resume={!showSearch && <ResumeBook books={books} progress={progress} onOpen={openFromShelf} />}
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

      {hasActiveShelfQuery && (
        <div
          data-shelf-results-summary="true"
          data-shelf-active-filter-count={activeFilterCount}
          className="max-w-7xl mx-auto px-6 pt-4 pb-0"
        >
          <div className="flex flex-wrap items-center gap-2 text-sm text-slate-400">
            {searchKeyword ? (
              <>
                <span className="text-accent-400 font-bold">&quot;{searchKeyword}&quot;</span>
                <span>검색 결과</span>
              </>
            ) : (
              <span className="text-accent-400 font-bold">필터 결과</span>
            )}
            {activeFilterCount > 0 && (
              <span
                data-shelf-active-filters="true"
                className="rounded-md bg-accent-500/10 px-2 py-0.5 text-xs font-bold text-accent-400"
              >
                필터 {activeFilterCount}개
              </span>
            )}
            <span className="bg-white/10 px-2 py-0.5 rounded-md text-xs font-bold text-white">
              {filteredBooks.length}
            </span>
            <span className="text-xs">
              {visibleBooks.length}개 표시
            </span>
            <button
              type="button"
              data-shelf-clear-filter="true"
              aria-label="검색 및 필터 초기화"
              onClick={clearShelfQuery}
              className="ml-auto whitespace-nowrap text-xs font-bold text-slate-500 hover:text-white uppercase tracking-wider"
            >
              Clear Filter
            </button>
          </div>
        </div>
      )}

      <main data-shelf-content="true" className="max-w-7xl mx-auto px-6 pt-3 pb-8">
        {filteredBooks.length > 0 ? (
          <div className={`grid ${
            viewMode === 'simple'
              ? 'grid-cols-2 gap-x-3 gap-y-6 sm:grid-cols-3 sm:gap-x-4 md:grid-cols-4 lg:grid-cols-5'
              : viewMode === 'grid'
                ? 'grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 md:grid-cols-4 lg:grid-cols-5'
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

      {showManage && (
        <ManageModal 
          onClose={() => setShowManage(false)} 
          onUpdate={refreshOfflineBookIds}
          theme={theme}
        />
      )}

      {showSearch && (
        <ShelfSearchModal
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

      {showThemeModal && (
        <ThemeModal
          settings={settings}
          onUpdateSettings={onUpdateSettings}
          onClose={() => setShowThemeModal(false)}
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
          key={selectedBookInfo.id}
          book={selectedBookInfo}
          ownerKey={ownerKey}
          progress={progress[selectedBookInfo.id]}
          isDownloaded={isOfflineMode || offlineIds.has(selectedBookInfo.id)}
          isOfflineMode={isOfflineMode}
          canDeleteLocalCopy={
            !isOfflineMode
            && selectedBookInfo.source !== 'local'
            && offlineIds.has(selectedBookInfo.id)
          }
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
          onDeleteLocalCopy={handleDeleteLocalBookCopy}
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
