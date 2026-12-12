'use client';

import { ExcludedTags } from '../BookTags';
import type { SharedDriveConnection } from './SharedDriveImport';

import { useCallback, useDeferredValue, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Archive, AtSign, BookCopy, BookOpen, ChartNoAxesColumn, Check, Compass, Hash, House, Library, UserRound, SlidersHorizontal, Plus, RefreshCw, Search, X } from 'lucide-react';
import type { ShelfAction } from '../../hooks/useMyPageNavigation';
import { DockSearch, LibraryDock, LibraryFooter, LibraryHeader, ShelfDock } from '../shelf/ShelfHeader';
import { getStoredViewMode } from '../shelf/useShelfPreferences';
import { LibraryActions, ResumeBook } from '../LibraryActions';
import { ManageModal } from '../ManageModal';
import { ThemeModal } from '../ThemeModal';
import type { Book, ThemeClasses, UserProgress, ViewerSettings } from '../../types';
import { isGuestOwner, type OwnerKey } from '../../lib/ownerIdentity';
import { getDiscoveryAuthorBooks, getDiscoveryTagGraph, getDiscoveryTagSlots, getGroupedBookDiscovery, loadBookDiscovery, resolveReadBookDiscovery, searchDiscoveryAuthors, type DiscoveryBook } from '../../lib/bookDiscovery';
import { EMPTY_TAG_GRAPH, tagKey, TAG_TIER_EXACT, TAG_TIER_NARROWER } from '../../lib/discoveryTagGraph';
import {
  buildDiscoveryCatalogTags,
  buildSlotTagSearch,
  EMPTY_TAG_SLOTS,
  getUnifiedDisplayTags,
  rankBookSlotTagSearch,
  rankUnifiedDisplayTagsForSearch,
  previewTagsForBook,
  SEARCH_GROUP_DEMOTED,
  slotSearchVisualOrder,
  slotSearchVisualSection,
  type DiscoveryTagSlotGroup,
  type SearchableCatalogTag,
  type SlotSearchMatch,
  type SlotTagSearch,
} from '../../lib/discoveryTagSlots';
import { bookDetailHref, hasBookReviewTarget, readBookDetailId } from '../../lib/bookDetail';
import { finishDiscoveryTiming, startDiscoveryTiming } from '../../lib/myPagePerformance';
import type { ReadBook } from '../../lib/readBooks';
import type { MyPageBrowseSection } from '../../lib/myPageSocial';
import { useAccountWishlist } from '../../hooks/useAccountWishlist';
import { useMouseDragScroll } from '../../hooks/useMouseDragScroll';
import { useMyPageReviews } from '../../hooks/useMyPageReviews';
import { useMyPageSort } from '../../hooks/useMyPageSort';
import { rememberMyPageList, restoreMyPageList } from '../../lib/myPageListScroll';
import { ReadingDashboard } from './ReadingDashboard';
import { AdminSettingsLink } from './AdminSettingsLink';
import { ReadBooks } from './ReadBooks';
import { createRecommendationRanker, RecommendedBooks } from './RecommendedBooks';
import { BookCover } from './BookCover';
import { BookDetail } from './BookDetail';
import { BookDetailLink } from './BookDetailLink';
import { DashboardBookRow } from './DashboardBookRow';
import { MyPageSharingSettings } from './SocialPanels';
import { PublicBrowse } from './PublicBrowse';
import { MyReviews } from './MyReviews';
import { ListSort } from './ListSort';
import { LibraryAnnotations } from '../LibraryAnnotations';
import { LibraryReadingStatisticsModal } from '../LibraryReadingStatisticsModal';
import { normalizeShelfTagQuery, searchPublicBookCatalogTags } from '../shelf/tagSearch';
import type { SyncHealth } from '../../lib/syncHealth';
import { useBookTitleDisplay } from '../../contexts/BookTitleDisplayContext';

const tabLabels = {
  overview: '대시보드',
  recommendations: '추천 도서',
  discover: '도서목록',
  browse: '피드',
  read: '읽은 책',
  wishlist: '위시리스트',
  reviews: '내 평가',
  records: '독서 기록',
  calendar: '캘린더',
  statistics: '통계',
  annotations: '주석',
  sharing: '마이페이지 설정',
} as const;

type Tab = keyof typeof tabLabels;
const primaryMenu = [
  { label: '홈', icon: House, tabs: ['overview'] },
  { label: '피드', icon: Compass, tabs: ['browse'] },
  { label: '도서', icon: BookCopy, tabs: ['discover'] },
  { label: '보관', icon: Archive, tabs: ['read', 'wishlist', 'reviews'] },
  { label: '기록', icon: ChartNoAxesColumn, tabs: ['calendar', 'statistics', 'annotations'] },
] satisfies readonly { label: string; icon: typeof House; tabs: readonly [Tab, ...Tab[]] }[];
const isPersonal = (tab: Tab) => !['overview', 'recommendations', 'discover', 'browse'].includes(tab);
const readShelfOrigin = () => typeof window !== 'undefined' && window.history.state?.fromShelf === true;
const feedTabs = [
  { id: 'reviews', label: '평점을 남긴 도서' },
  { id: 'wishlist', label: '위시리스트' },
] as const;
const catalogSorts = [
  ['popular', '인기순'],
  ['views', '조회·다운로드순'],
  ['title', '가나다순'],
] as const;
const wishlistSorts = [['saved', '최근 담은 순'], ...catalogSorts] as const;
const recommendationSorts = [['recommended', '추천순'], ...catalogSorts] as const;
type CatalogSort = typeof catalogSorts[number][0];
const compareKoreanText = new Intl.Collator('ko').compare;
const bookOrder: Record<CatalogSort, (a: DiscoveryBook, b: DiscoveryBook) => number> = {
  title: (a, b) => compareKoreanText(a.title, b.title),
  popular: (a, b) => (b.popularity ?? -1) - (a.popularity ?? -1) || compareKoreanText(a.title, b.title),
  views: (a, b) => (b.sourceCount ?? -1) - (a.sourceCount ?? -1) || compareKoreanText(a.title, b.title),
};
const sourceCountFormat = new Intl.NumberFormat('ko', { notation: 'compact', maximumFractionDigits: 1 });
type DiscoveryList = {
  searchableTitles: ReadonlyMap<string, readonly string[]>;
  genres: readonly string[];
  tags: readonly string[];
  catalogTags: readonly SearchableCatalogTag[];
  aiTagGroups: readonly DiscoveryTagSlotGroup[];
  books: readonly DiscoveryBook[];
};
const discoveryListCache = new WeakMap<readonly DiscoveryBook[], Map<CatalogSort, DiscoveryList>>();
const SUGGESTION_PAGE_SIZE = 40;

function DiscoverySuggestions({ chipClass, suggestions, tagMode, pending, onSelect }: {
  chipClass: string;
  suggestions: readonly { label: string; titleCount: number }[];
  tagMode: boolean;
  pending: boolean;
  onSelect: (label: string) => void;
}) {
  const [visibleCount, setVisibleCount] = useState(SUGGESTION_PAGE_SIZE);
  const suggestionDrag = useMouseDragScroll();
  const hasMore = visibleCount < suggestions.length;
  const showMore = () => setVisibleCount((count) => Math.min(count + SUGGESTION_PAGE_SIZE, suggestions.length));
  return (
    <div role="group" aria-label={tagMode ? '태그 자동완성' : '작가 자동완성'} aria-busy={pending} {...suggestionDrag}
      onScroll={(event) => {
        const { scrollWidth, scrollLeft, clientWidth } = event.currentTarget;
        if (hasMore && scrollWidth - scrollLeft <= clientWidth * 2) showMore();
      }}
      className="flex max-w-full gap-1.5 overflow-x-auto overscroll-x-contain py-1 [scrollbar-width:none] data-[mouse-dragging=true]:cursor-grabbing data-[mouse-dragging=true]:select-none">
      {suggestions.slice(0, visibleCount).map(({ label, titleCount }) => (
        <button key={label} type="button" disabled={pending} onClick={() => onSelect(label)}
          className={`${chipClass} whitespace-nowrap enabled:hover:text-accent-500 disabled:opacity-60`}>
          <span className="truncate">{tagMode ? '#' : '@'}{label}</span> <span className="shrink-0 opacity-70">{titleCount.toLocaleString('ko-KR')}권</span>
        </button>
      ))}
      {hasMore && (
        <button type="button" disabled={pending} onClick={showMore} aria-label="자동완성 더 보기"
          className={`${chipClass} whitespace-nowrap`}>더 보기</button>
      )}
    </div>
  );
}

function getDiscoveryList(rows: readonly DiscoveryBook[], sort: CatalogSort): DiscoveryList {
  let sorts = discoveryListCache.get(rows);
  if (!sorts) {
    sorts = new Map();
    discoveryListCache.set(rows, sorts);
  }
  const cached = sorts.get(sort);
  if (cached) return cached;

  const grouped = getGroupedBookDiscovery(rows);
  const { tagSlots } = grouped;
  const base = sorts.values().next().value ?? (() => {
    const started = startDiscoveryTiming();
    const searchableTitles = new Map<string, string[]>();
    for (const item of rows) {
      const id = grouped.byId.get(item.id)?.id ?? item.id;
      const titles = searchableTitles.get(id) ?? [];
      titles.push(item.title.normalize('NFC').toLocaleLowerCase());
      if (item.author) titles.push(item.author.normalize('NFC').toLocaleLowerCase());
      searchableTitles.set(id, titles);
    }
    const genres = new Set<string>();
    const platformCounts = new Map<string, number>();
    const aiSlotCounts = new Map<number, number>();
    for (const book of grouped.books) {
      if (book.genre) genres.add(book.genre);
      if (book.aiSlots?.length && tagSlots.values.length) {
        for (const slotId of book.aiSlots) {
          const val = tagSlots.values[slotId];
          if (!val || !val.searchable) continue;
          aiSlotCounts.set(slotId, (aiSlotCounts.get(slotId) ?? 0) + 1);
        }
      }
      for (const name of book.tags) {
        platformCounts.set(name, (platformCounts.get(name) ?? 0) + 1);
      }
    }
    const tags = [...platformCounts].sort((a, b) => b[1] - a[1]).slice(0, 120)
      .map(([name]) => name).sort(compareKoreanText);
    const catalogTags = buildDiscoveryCatalogTags(grouped.books, grouped.tagGraph, tagSlots);
    const filteredGroups = tagSlots.searchableGroups
      .map((group) => ({
        ...group,
        values: group.values.filter((value) => (aiSlotCounts.get(value.id) ?? 0) > 0),
      }))
      .filter((group) => group.values.length > 0);
    const aiTagGroups = filteredGroups.length > 0 ? filteredGroups : tagSlots.searchableGroups;
    finishDiscoveryTiming('search', started);
    return { searchableTitles, genres: [...genres].sort(), tags, catalogTags, aiTagGroups };
  })();
  const started = startDiscoveryTiming();
  const list = { ...base, books: [...grouped.books].sort(bookOrder[sort]) };
  finishDiscoveryTiming('sort', started);
  sorts.set(sort, list);
  return list;
}

const desktopQuery = '(min-width: 640px)';
function SectionNavigation({ label, personal, background, children }: {
  label: string;
  personal: boolean;
  background: string;
  children: React.ReactNode;
}) {
  const [hidden, setHidden] = useState(false);
  useEffect(() => {
    if (!personal) return;
    const wide = window.matchMedia?.(desktopQuery);
    let previous = window.scrollY;
    const update = () => {
      if (wide?.matches) return;
      const y = Math.max(0, Math.min(window.scrollY, document.documentElement.scrollHeight - window.innerHeight));
      if (y > 8 && Math.abs(y - previous) < 6) return;
      setHidden(y > 8 && y > previous);
      previous = y;
    };
    window.addEventListener('scroll', update, { passive: true });
    return () => window.removeEventListener('scroll', update);
  }, [personal]);

  return (
    <nav aria-label={label} onFocus={() => setHidden(false)}
      className={`sticky top-[calc(4rem+env(safe-area-inset-top))] z-[75] mb-6 flex flex-wrap gap-x-5 ${background} sm:z-20 sm:top-14 md:top-16 sm:mb-8 sm:gap-x-7 motion-safe:transition-[translate,opacity] motion-safe:duration-150 ${hidden ? 'max-sm:pointer-events-none max-sm:-translate-y-full max-sm:opacity-0' : ''}`}>
      {children}
    </nav>
  );
}

const readTab = (): Tab => {
  if (typeof window === 'undefined') return 'overview';
  const candidate = readBookDetailId(window.location.hash)
    ? window.history.state?.myPageBookFrom ?? 'discover'
    : window.location.hash.split('?')[0].split('/')[1];
  if (candidate === 'people') return 'browse';
  return typeof candidate === 'string' && Object.hasOwn(tabLabels, candidate) ? candidate as Tab : 'overview';
};
const readDetailId = () => typeof window === 'undefined' ? null : readBookDetailId(window.location.hash);
const readDiscoveryPreset = () => {
  if (typeof window === 'undefined') return '';
  if (readDetailId()) {
    const preset = window.history.state?.myPageDiscoveryPreset;
    return typeof preset === 'string' ? preset : '';
  }
  const [path, params] = window.location.hash.split('?');
  return path === '#mypage/discover' ? new URLSearchParams(params).get('q') ?? '' : '';
};
type DiscoverySearch = { query: string; exactAuthor: boolean; source: string; genre: string; selectedTags: string[]; excludedTags?: string[]; visibleCount: number };
const emptyDiscoverySearch = (query: string): DiscoverySearch => ({
  query, exactAuthor: query.startsWith('@'), source: '', genre: '', selectedTags: [], visibleCount: 60,
});
const readSavedDiscoverySearch = (ownerKey: OwnerKey): DiscoverySearch | undefined => {
  if (typeof window === 'undefined') return;
  const entry = window.history.state?.myPageDiscoverySearch;
  if (entry?.ownerKey === ownerKey) return entry.search;
};
const inputClass = 'min-h-11 min-w-0 rounded-lg px-3 ring-1 ring-inset ring-current/15 text-sm focus-visible:outline-2 focus-visible:outline-accent-500';
const titleMiddleY = (header: HTMLElement) => {
  const { top, height } = header.getBoundingClientRect();
  return top + height / 2;
};

type Props = {
  ownerKey: OwnerKey;
  driveConnected: boolean;
  userEmail: string;
  onLogout: () => void;
  onDisconnect: () => void;
  settings: ViewerSettings;
  onUpdateSettings: (settings: Partial<ViewerSettings>) => void;
  onConnect: () => void;
  sharedDrive?: SharedDriveConnection;
  onSharedDriveReconnect?: () => void;
  books: Book[];
  progress: Record<string, UserProgress>;
  bookmarkProgress: Record<string, UserProgress>;
  onOpenDeviceBook: (book: Book) => void;
  theme: ThemeClasses;
  themeVariables: React.CSSProperties;
  accentColor: string;
  syncHealth: SyncHealth;
  quarantinedDocumentCount: number;
  canRefresh: boolean;
  refreshing: boolean;
  lastServerCheckedAt: number | null;
  showRecommendedBooks: boolean;
  onShowRecommendedBooksChange: (visible: boolean) => void;
  onRefresh: () => void;
  onBack: (action?: ShelfAction) => void;
};

export function MyPage(props: Props) {
  const { ownerKey, books, progress, bookmarkProgress, theme, themeVariables, onBack } = props;
  const [tab, setTab] = useState<Tab>(readTab);
  const [fromShelf, setFromShelf] = useState(readShelfOrigin);
  const [shelfViewMode] = useState(getStoredViewMode);
  const [feedSection, setFeedSection] = useState<MyPageBrowseSection>('reviews');
  const [bookId, setBookId] = useState(readDetailId);
  const [focusReview, setFocusReview] = useState(() => typeof window !== 'undefined' && hasBookReviewTarget(window.location.hash));
  const [compactMenu, setCompactMenu] = useState(false);
  const titleRow = useRef<HTMLElement>(null);
  const [openedBook, setOpenedBook] = useState<{ id: string; book: DiscoveryBook | ReadBook }>();
  const discoveryStarted = useRef<number | undefined>(undefined);
  const [catalog, setCatalog] = useState<DiscoveryBook[] | null>(null);
  const [recommendationSeed] = useState(() => Math.floor(Math.random() * 0x1_0000_0000));
  const [draw, setDraw] = useState(0);
  const [recommended, setRecommended] = useState<{ ownerKey: OwnerKey; draw: number; catalog: readonly DiscoveryBook[]; books: readonly DiscoveryBook[] }>();
  const [catalogError, setCatalogError] = useState(false);
  const [retry, setRetry] = useState(0);
  const [initialSearch] = useState(() => readSavedDiscoverySearch(ownerKey) ?? emptyDiscoverySearch(readDiscoveryPreset()));
  const [query, setQuery] = useState(initialSearch.query);
  const discoveryPreset = useRef(readDiscoveryPreset());
  const [exactAuthor, setExactAuthor] = useState(initialSearch.exactAuthor);
  const [source, setSource] = useState(initialSearch.source);
  const [genre, setGenre] = useState(initialSearch.genre);
  const [excludedTags, setExcludedTags] = useState(initialSearch.excludedTags ?? []);
  const [selectedTags, setSelectedTags] = useState(initialSearch.selectedTags);
  const [openDemotedKey, setOpenDemotedKey] = useState<string | null>(null);
  const discoverySearchRef = useRef<HTMLInputElement>(null);
  const searchPanel = useRef<HTMLElement>(null);
  const [wishlistSort, setWishlistSort] = useMyPageSort(ownerKey, 'wishlist', wishlistSorts, 'saved');
  const [discoverySort, setDiscoverySort] = useMyPageSort(ownerKey, 'discover', catalogSorts, 'popular');
  const [recommendationSort, setRecommendationSort] = useMyPageSort(ownerKey, 'recommendations', recommendationSorts, 'recommended');
  const [visibleCount, setVisibleCount] = useState(initialSearch.visibleCount);
  const signedIn = !isGuestOwner(ownerKey);
  const [panel, setPanel] = useState<'settings' | 'offline' | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const discovering = tab === 'discover';
  const closeSearch = () => {
    setSearchOpen(false);
    discoverySearchRef.current?.blur();
  };
  useLayoutEffect(() => {
    if (searchOpen) discoverySearchRef.current?.focus({ preventScroll: true });
  }, [searchOpen]);
  useLayoutEffect(() => {
    const panel = searchPanel.current;
    const viewport = window.visualViewport;
    if (!panel || !viewport) return;
    const position = () => {
      const inset = Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop);
      panel.style.setProperty('--keyboard-inset', inset + 'px');
      panel.style.setProperty('--visible-height', viewport.height + 'px');
    };
    position();
    viewport.addEventListener('resize', position);
    viewport.addEventListener('scroll', position);
    return () => {
      viewport.removeEventListener('resize', position);
      viewport.removeEventListener('scroll', position);
    };
  }, [discovering, bookId]);
  const showOverview = tab === 'overview';
  const showRecommendationList = tab === 'recommendations';
  const needsWishlist = Boolean(bookId) || showOverview || discovering || tab === 'wishlist'
    || (showRecommendationList && props.showRecommendedBooks);
  const showDeviceReadBooks = !signedIn && !bookId && (showOverview || tab === 'read');
  const formatBookTitle = useBookTitleDisplay();
  const deviceReadBooks = useMemo(() => {
    if (!showDeviceReadBooks) return [];
    return books.flatMap((book) => {
      const position = bookmarkProgress[book.id];
      if (!position?.lastRead || (!position.cfi && !position.anchorCfi && position.progressPercent <= 0)) return [];
      return [{ id: book.id, book, title: formatBookTitle(book.name), coverUrl: null, position }];
    }).sort((a, b) => b.position.lastRead - a.position.lastRead);
  }, [books, bookmarkProgress, formatBookTitle, showDeviceReadBooks]);
  const wishlist = useAccountWishlist(ownerKey, needsWishlist);
  const { entries: wishlistEntries, loading: wishlistLoading } = wishlist;
  const dashboardWishlist = useMemo(() => wishlistLoading ? undefined : wishlistEntries.map(({ book }) => book), [wishlistEntries, wishlistLoading]);
  const groupedCatalog = catalog ? getGroupedBookDiscovery(catalog) : null;
  const recommendationRanker = useMemo(() => catalog ? { ownerKey, rank: createRecommendationRanker(catalog, (recommendationSeed + Math.imul(draw, 0x9e3779b1)) >>> 0) } : null,
    [catalog, ownerKey, recommendationSeed, draw]);
  // A redraw is deferred on slower devices. Keep the last row visible until its
  // replacement is ready, but never let that old draw freeze the new ranker.
  const matchingRecommendations = recommended?.ownerKey === ownerKey && recommended.catalog === catalog ? recommended : undefined;
  const redrawing = Boolean(matchingRecommendations && matchingRecommendations.draw !== draw);
  const previousRecommendations = redrawing ? undefined : matchingRecommendations?.books;
  const keepRecommendations = !bookId && (previousRecommendations?.some(({ id }) => wishlist.savedIds.has(id)
    || groupedCatalog?.equivalents.get(id)?.some((alias) => wishlist.savedIds.has(alias))) ?? false);
  const rememberRecommendations = useCallback((books: readonly DiscoveryBook[]) => {
    if (catalog) setRecommended({ ownerKey, draw, catalog, books });
  }, [catalog, ownerKey, draw]);
  const readBookDetailId = (book: ReadBook) =>
    groupedCatalog && book.platformWorkKeys?.length ? resolveReadBookDiscovery(groupedCatalog, book).book?.id ?? null : null;
  const reviews = useMyPageReviews(ownerKey, signedIn && tab === 'read' && !bookId);
  useLayoutEffect(() => {
    const header = titleRow.current;
    if (!header) return;
    const desktop = window.matchMedia?.(desktopQuery);
    let compact = false;
    const update = () => {
      const wide = desktop?.matches ?? true;
      const next = wide && titleMiddleY(header) <= 0;
      if (compact !== next) {
        compact = next;
        setCompactMenu(next);
      }
    };
    update();
    window.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    return () => {
      window.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
    };
  }, []);
  const applyDiscoverySearch = useCallback((search: DiscoverySearch) => {
    setQuery(search.query);
    setExactAuthor(search.exactAuthor);
    setSource(search.source);
    setGenre(search.genre);
    setSelectedTags(search.selectedTags);
    setExcludedTags(search.excludedTags ?? []);
    setVisibleCount(search.visibleCount);
  }, []);
  const currentDiscoverySearch = { query, exactAuthor, source, genre, selectedTags, excludedTags, visibleCount };
  const saveDiscoverySearch = () => {
    if (tab !== 'discover') return;
    window.history.replaceState({
      ...window.history.state, myPageDiscoverySearch: { ownerKey, search: currentDiscoverySearch },
    }, '', window.location.href);
  };
  const navigate = (next: Tab, preset = '', nextSearch?: DiscoverySearch) => {
    if (next === tab && !bookId && preset === discoveryPreset.current) {
      if (nextSearch) {
        window.history.replaceState({
          ...window.history.state, myPageDiscoverySearch: { ownerKey, search: nextSearch },
        }, '', window.location.href);
      }
      return;
    }
    saveDiscoverySearch();
    if (next === 'discover') discoveryStarted.current = startDiscoveryTiming();
    discoveryPreset.current = preset;
    const keepShelf = fromShelf && isPersonal(next);
    // Keep sibling tabs in one history entry so Back returns to the personal menu.
    const mobile = window.matchMedia?.(desktopQuery).matches === false;
    const fromRecords = !bookId && isPersonal(next) && next !== 'records'
      && (tab === 'records' || window.history.state?.fromRecords === true);
    const replaceSection = mobile && fromRecords && tab !== 'records';
    window.history[replaceSection ? 'replaceState' : 'pushState'](
      nextSearch ? { myPageDiscoverySearch: { ownerKey, search: nextSearch } }
        : next === 'recommendations' && tab === 'overview' ? { myPageRecommendationsFromHome: true } : { fromShelf: keepShelf, fromRecords: mobile && fromRecords },
      '', `#mypage/${next}${preset ? `?q=${encodeURIComponent(preset)}` : ''}`,
    );
    if (next !== 'discover') setSearchOpen(false);
    setFromShelf(keepShelf);
    setTab(next);
    if (next !== 'browse') setFeedSection('reviews');
    setBookId(null);
    setFocusReview(false);
    if (mobile) {
      window.scrollTo({ top: 0, behavior: 'instant' });
      return;
    }
    const titleMiddle = titleRow.current ? titleMiddleY(titleRow.current) : undefined;
    if (titleMiddle !== undefined && titleMiddle < 0) {
      window.scrollTo({ top: Math.ceil(window.scrollY + titleMiddle), behavior: 'instant' });
    }
  };
  const openBookById = (id: string, book?: DiscoveryBook | ReadBook, reviewTarget = false) => {
    if (!bookId) rememberMyPageList(ownerKey, bookDetailHref(id, reviewTarget));
    saveDiscoverySearch();
    window.history.pushState({
      ...window.history.state, myPageBookFrom: tab, myPageDiscoveryPreset: discoveryPreset.current,
    }, '', bookDetailHref(id, reviewTarget));
    setOpenedBook(book ? { id, book } : undefined);
    setBookId(id);
    setFocusReview(reviewTarget);
    window.scrollTo({ top: 0, behavior: 'instant' });
  };
  const openBook = (book: DiscoveryBook | ReadBook, reviewTarget = false) => {
    const id = 'platforms' in book ? book.id : readBookDetailId(book);
    if (id !== null) openBookById(id, book, reviewTarget);
  };
  const closeBook = () => {
    if (window.history.state?.myPageBookFrom) window.history.back();
    else navigate('discover');
  };
  useEffect(() => {
    const update = () => {
      const nextTab = readTab();
      const nextBook = readDetailId();
      const preset = readDiscoveryPreset();
      if (nextTab === 'discover' || discoveryPreset.current !== preset) {
        applyDiscoverySearch(readSavedDiscoverySearch(ownerKey) ?? emptyDiscoverySearch(preset));
      }
      discoveryPreset.current = preset;
      if (nextTab !== 'discover') setSearchOpen(false);
      setFromShelf(readShelfOrigin());
      setTab(nextTab);
      if (nextTab !== 'browse') setFeedSection('reviews');
      setBookId(nextBook);
      setFocusReview(hasBookReviewTarget(window.location.hash));
    };
    window.addEventListener('popstate', update);
    window.addEventListener('hashchange', update);
    return () => {
      window.removeEventListener('popstate', update);
      window.removeEventListener('hashchange', update);
    };
  }, [applyDiscoverySearch, ownerKey]);
  useLayoutEffect(() => {
    if (!bookId) return restoreMyPageList(ownerKey);
  }, [bookId, ownerKey, tab]);
  const openDeviceBook = (book: Book) => {
    rememberMyPageList(ownerKey);
    props.onOpenDeviceBook(book);
  };
  const matchingSource = openedBook?.id === bookId ? openedBook?.book : undefined;
  const readSource = matchingSource && !('platforms' in matchingSource) ? matchingSource : undefined;
  const discoverySource = matchingSource && 'platforms' in matchingSource ? matchingSource : undefined;
  const browse = discovering || tab === 'wishlist';
  const readMatch = readSource && groupedCatalog ? resolveReadBookDiscovery(groupedCatalog, readSource) : undefined;
  const detailBook = !bookId ? undefined : readSource ? readMatch?.book : groupedCatalog?.byId.get(bookId)
    ?? discoverySource ?? wishlist.entries.find(({ book }) => book.id === bookId)?.book;
  const detailSaved = bookId !== null && !readMatch?.blocked
    && (wishlist.savedIds.has(bookId) || (detailBook !== undefined && wishlist.savedIds.has(detailBook.id)));
  const catalogLoading = !catalog && !catalogError;
  const hasWishlistForRecommendations = props.showRecommendedBooks && wishlistEntries.length > 0;
  const needsCatalog = Boolean(bookId) || tab === 'discover' || (signedIn && tab === 'read')
    || (showOverview && (signedIn || hasWishlistForRecommendations)) || (showRecommendationList && props.showRecommendedBooks);
  useEffect(() => {
    if (!needsCatalog || catalog) return;
    let active = true;
    void loadBookDiscovery().then((result) => {
      if (active) { setCatalog(result); setCatalogError(false); }
    }).catch(() => { if (active) setCatalogError(true); });
    return () => { active = false; };
  }, [catalog, needsCatalog, retry]);
  const retryCatalog = () => { setCatalogError(false); setRetry((value) => value + 1); };
  const discoveryList = discovering && !bookId && catalog ? getDiscoveryList(catalog, discoverySort) : null;
  const discoveryBooks = discoveryList?.books;
  const genres = discoveryList?.genres ?? [];
  const tags = discoveryList?.tags ?? [];
  const aiTagGroups = discoveryList?.aiTagGroups ?? [];
  const tagMode = query.trim().startsWith('#');
  const authorMode = query.trim().startsWith('@');
  const searchInput = useMemo(() => ({ query, exactAuthor, source, genre, selectedTags, excludedTags }), [query, exactAuthor, source, genre, selectedTags, excludedTags]);
  const deferredSearch = useDeferredValue(searchInput);
  const searchPending = deferredSearch !== searchInput;
  const canShowSearchResults = deferredSearch.exactAuthor === exactAuthor
    && deferredSearch.source === source && deferredSearch.genre === genre
    && deferredSearch.selectedTags === selectedTags && deferredSearch.excludedTags === excludedTags;
  const deferredQuery = deferredSearch.query.trim();
  const searchByTag = deferredQuery.startsWith('#');
  const searchByAuthor = deferredQuery.startsWith('@');
  const tagQuery = searchByTag ? normalizeShelfTagQuery(deferredQuery.slice(1)) : '';
  const authorQuery = searchByAuthor ? deferredQuery.slice(1).trim() : '';
  const tagMatches = useMemo(() => {
    if (!searchByTag || !discovering || bookId || !catalog) return [];
    return searchPublicBookCatalogTags(getDiscoveryList(catalog, discoverySort).catalogTags, tagQuery, Infinity);
  }, [bookId, catalog, discovering, discoverySort, searchByTag, tagQuery]);
  const authorMatches = useMemo(() => {
    if (deferredSearch.exactAuthor || !authorQuery || !discovering || bookId || !catalog) return [];
    return searchDiscoveryAuthors(catalog, authorQuery);
  }, [authorQuery, bookId, catalog, deferredSearch.exactAuthor, discovering]);
  const suggestions = useMemo(() => {
    if (!searchByTag) {
      return authorMatches.slice(0, 24).map(({ label, books }) => ({ label, titleCount: books.size }));
    }
    const available = tagMatches.filter(({ label }) => !deferredSearch.selectedTags.includes(label));
    return tagQuery ? available : available.slice(0, 8);
  }, [authorMatches, deferredSearch.selectedTags, searchByTag, tagMatches, tagQuery]);
  const showSuggestions = canShowSearchResults && tagMode === searchByTag && authorMode === searchByAuthor
    && suggestions.length > 0;
  const reserveSuggestionRow = searchPending && (tagMode || (authorMode && !exactAuthor && query.trim().length > 1));
  const discoverySearch = useMemo((): {
    books: readonly DiscoveryBook[];
    demotedBooks: readonly DiscoveryBook[];
    slotSearch?: SlotTagSearch;
    matches?: Map<DiscoveryBook, SlotSearchMatch>;
  } => {
    if (!discovering || bookId || !catalog || !canShowSearchResults) return { books: [], demotedBooks: [] };
    const { source, genre, selectedTags, excludedTags } = deferredSearch;
    const { books, searchableTitles } = getDiscoveryList(catalog, discoverySort);
    const normalized = searchByAuthor ? authorQuery : deferredQuery.normalize('NFC').toLocaleLowerCase();
    if (!normalized && !source && !genre && !selectedTags.length && !excludedTags.length) return { books, demotedBooks: [] };
    const started = startDiscoveryTiming();
    const graph = getDiscoveryTagGraph(catalog);
    const slots = getDiscoveryTagSlots(catalog);
    const excluded = new Set(slots.searchableValues.filter(value => excludedTags.includes(value.label)).map(value => value.id));
    const typedTag = searchByTag ? deferredQuery.slice(1).trim() : '';
    const typedKey = tagKey(typedTag);
    const typedComplete = Boolean(typedKey) && (
      graph.conceptByKey.has(typedKey)
      || slots.valueByKey.has(typedKey)
      || slots.exactByKey.has(typedKey)
      || tagMatches.some(({ label, aliases }) => (
        tagKey(label) === typedKey || Boolean(aliases?.some((alias) => tagKey(alias) === typedKey))
      ))
    );
    const slotSearch: SlotTagSearch | undefined = searchByTag || selectedTags.length
      ? buildSlotTagSearch(graph, slots, {
          typedTag: typedTag || undefined,
          typedLabels: searchByTag
            ? new Set(tagMatches.flatMap(({ label, aliases }) => [label, ...(aliases ?? [])]))
            : undefined,
          typedLabelTier: typedComplete ? TAG_TIER_NARROWER : TAG_TIER_EXACT,
          selectedTags,
        })
      : undefined;
    const matches = new Map<DiscoveryBook, SlotSearchMatch>();
    const authorBooks = searchByAuthor && (deferredSearch.exactAuthor
      ? getDiscoveryAuthorBooks(catalog, authorQuery)
      : new Set(authorMatches.flatMap((entry) => [...entry.books])));
    const matchesQuery = (book: DiscoveryBook) => {
      if (!normalized) return true;
      if (searchByAuthor) return Boolean(authorBooks && authorBooks.has(book));
      if (searchByTag) return true;
      return (searchableTitles.get(book.id) ?? [book.title.normalize('NFC').toLocaleLowerCase()])
        .some((title) => title.includes(normalized));
    };
    const filtered: DiscoveryBook[] = [];
    const demoted: DiscoveryBook[] = [];
    for (const book of books) {
      if (excluded.size && book.aiSlots?.some(id => excluded.has(id))) continue;
      if (!matchesQuery(book) || (source && !book.platforms.some((platform) => platform.id === source))
        || (genre && book.genre !== genre)) continue;
      if (!slotSearch) {
        filtered.push(book);
        continue;
      }
      const match = rankBookSlotTagSearch(book.tags, book.aiSlots, slots, slotSearch);
      if (!match) continue;
      matches.set(book, match);
      if (match.group === SEARCH_GROUP_DEMOTED) demoted.push(book);
      else filtered.push(book);
    }
    if (slotSearch) {
      // Sort the visible sections stably so each section keeps the selected book order.
      filtered.sort((a, b) => (
        slotSearchVisualOrder(matches.get(a)!.group) - slotSearchVisualOrder(matches.get(b)!.group)
      ));
    }
    finishDiscoveryTiming('filter', started);
    return {
      books: filtered,
      demotedBooks: demoted,
      slotSearch,
      matches: slotSearch ? matches : undefined,
    };
  }, [authorMatches, authorQuery, bookId, canShowSearchResults, catalog, deferredQuery, deferredSearch, discovering, discoverySort, searchByAuthor, searchByTag, tagMatches]);
  const discoveryResults = discoverySearch.books;
  const discoveryDemotedResults = discovering ? discoverySearch.demotedBooks : [];
  const demotedSearchKey = JSON.stringify([deferredQuery, source, genre, selectedTags, excludedTags]);
  const demotedOpen = openDemotedKey === demotedSearchKey;
  useLayoutEffect(() => {
    if (!discovering || bookId) {
      discoveryStarted.current = undefined;
    } else if (discoveryResults.length && discoveryStarted.current !== undefined) {
      finishDiscoveryTiming('first-rows', discoveryStarted.current);
      discoveryStarted.current = undefined;
    } else if (!catalog && discoveryStarted.current === undefined) {
      discoveryStarted.current = startDiscoveryTiming();
    }
  }, [bookId, catalog, discovering, discoveryResults.length]);
  const wishlistResults = useMemo(() => {
    if (tab !== 'wishlist' || bookId) return [];
    if (wishlistSort === 'saved') return [...wishlist.entries].sort((a, b) => b.addedAt - a.addedAt).map(({ book }) => book);
    return wishlist.entries.map(({ book }) => book).sort(bookOrder[wishlistSort]);
  }, [bookId, tab, wishlist.entries, wishlistSort]);
  const results = discovering ? discoveryResults : wishlistResults;
  const addTag = (name: string, clearQuery = tagMode, focus = true) => {
    if (!name) return;
    setExcludedTags(current => current.filter(label => label !== name));
    setSelectedTags((current) => current.includes(name) ? current : [...current, name]);
    if (clearQuery) setQuery('');
    setVisibleCount(60);
    if (focus) discoverySearchRef.current?.focus();
  };
  const removeTag = (name: string) => {
    setSelectedTags((current) => current.filter((tag) => tag !== name));
    setVisibleCount(60);
  };
  const openTab = (next: Tab) => {
    const search = emptyDiscoverySearch('');
    applyDiscoverySearch(search);
    navigate(next, '', next === 'discover' ? search : undefined);
  };
  const openDiscoverySearch = (preset: string) => {
    applyDiscoverySearch(emptyDiscoverySearch(preset));
    navigate('discover', preset);
  };
  const selectSuggestion = (label: string) => {
    if (tagMode) {
      addTag(label);
      return;
    }
    const preset = `@${label}`;
    const search = { ...currentDiscoverySearch, query: preset, exactAuthor: true, visibleCount: 60 };
    applyDiscoverySearch(search);
    navigate('discover', preset, search);
    discoverySearchRef.current?.focus();
  };
  const firstSuggestion = (input = query) => {
    if (input === query && !searchPending) return suggestions[0]?.label;
    const trimmed = input.trim();
    const value = trimmed.slice(1);
    if (trimmed.startsWith('#') && discoveryList) {
      return searchPublicBookCatalogTags(discoveryList.catalogTags, normalizeShelfTagQuery(value), Infinity)
        .find(({ label }) => !selectedTags.includes(label))?.label;
    }
    if (trimmed.startsWith('@') && catalog && !exactAuthor) return searchDiscoveryAuthors(catalog, value)[0]?.label;
  };
  const selectTagAtInputEnd = (input: HTMLInputElement) => {
    const { value, selectionStart, selectionEnd } = input;
    if (selectionStart !== value.length || selectionEnd !== value.length || !/^#\s*\S/.test(value.trim())) return false;
    const label = firstSuggestion(value);
    if (!label) return false;
    addTag(label, true);
    return true;
  };
  const removePreviousTag = (input: HTMLInputElement) => {
    const previous = selectedTags.at(-1);
    if (!previous || input.selectionStart !== 0 || input.selectionEnd !== 0) return false;
    removeTag(previous);
    return true;
  };
  const handleSearchBeforeInput = useEffectEvent((event: InputEvent) => {
    if (event.isComposing || !event.cancelable) return;
    const input = event.currentTarget as HTMLInputElement;
    // Some mobile keyboards send beforeinput without a usable keydown.
    if ((event.inputType === 'insertText' && event.data === ' ' && selectTagAtInputEnd(input))
      || (event.inputType === 'deleteContentBackward' && removePreviousTag(input))) {
      event.preventDefault();
    }
  });
  useEffect(() => {
    const input = discoverySearchRef.current;
    if (!input) return;
    const beforeInput = (event: InputEvent) => handleSearchBeforeInput(event);
    input.addEventListener('beforeinput', beforeInput);
    return () => input.removeEventListener('beforeinput', beforeInput);
  }, [discovering, bookId]);
  const detailLabel = tabLabels[tab];
  const activeGroup = primaryMenu.find(({ tabs }) => tabs.some((id) => id === (showRecommendationList ? 'overview' : tab === 'records' ? 'calendar' : tab)));
  const sectionTabs = tab === 'browse'
    ? feedTabs.map(({ id, label }) => ({ id, label, selected: feedSection === id, select: () => setFeedSection(id) }))
    : activeGroup && activeGroup.tabs.length > 1
      ? activeGroup.tabs.map((id) => ({ id, label: tabLabels[id], selected: tab === id, select: () => openTab(id) }))
      : [];
  const showSectionTabs = !bookId && tab !== 'records' && sectionTabs.length > 0;
  const loading = tab === 'discover' ? !catalog && !catalogError : wishlist.loading;
  const headerActionPosition = compactMenu ? '' : 'translate-y-[calc(-1.625rem_-_var(--mypage-title-height)/2)]';
  const headerActionMotion = 'motion-safe:transition-[translate,background-color] motion-safe:duration-200';
  const headerButton = 'flex shrink-0 size-10 opacity-75 hover:opacity-100 sm:h-12 sm:w-11 sm:opacity-100 md:h-14 items-center justify-center rounded-full hover:bg-current/10';
  const title = bookId ? '상세정보' : showRecommendationList ? tabLabels.recommendations : '마이페이지';
  const closeRecommendations = () => {
    if (window.history.state?.myPageRecommendationsFromHome) window.history.back();
    else openTab('overview');
  };
  const personal = isPersonal(tab);
  const personalSection = personal && tab !== 'records' && !bookId;
  const backToRecords = () => {
    if (window.history.state?.fromRecords) window.history.back();
    else navigate('records');
  };
  const backButton = (
    <button type="button" onClick={bookId ? closeBook : showRecommendationList ? closeRecommendations : () => onBack()}
      aria-label={bookId ? '도서 목록으로 돌아가기' : showRecommendationList ? '홈으로 돌아가기' : '서재로 돌아가기'}
      className={`${headerButton} transition-colors`}><ArrowLeft size={19} /></button>
  );
  const shortcuts = (
    <LibraryActions account={{ isGuest: !signedIn, isOfflineMode: !props.driveConnected, userEmail: props.userEmail,
      onLogin: props.onConnect, onLogout: props.onLogout, onToggleCloud: props.driveConnected ? props.onDisconnect : props.onConnect }}
      onProfile={() => navigate('sharing')} onManage={() => setPanel('offline')} onSettings={() => setPanel('settings')} />
  );
  const mobileTitle = bookId ? title : tab === 'records' ? '내 정보' : tab === 'sharing' ? '내 설정'
    : personal ? (activeGroup?.label === '보관' ? '보관' : '독서 기록')
    : showOverview ? '홈' : discovering ? '도서' : detailLabel;
  const mobileBack = personalSection
    ? <button type="button" aria-label="내 정보로 돌아가기" onClick={backToRecords} className={headerButton}><ArrowLeft size={19} /></button>
    : (bookId || showRecommendationList) && backButton;
  const showCatalog = () => navigate('discover', '', currentDiscoverySearch);
  const dockStyle = props.settings?.shelfDockStyle ?? 'glass';
  const searchSurface = `app-reader-menu-surface relative rounded-full border shadow-lg ${theme.border} ${dockStyle === 'glass' ? 'viewer-cime-glass' : ''}`;
  const chipClass = `${searchSurface} flex h-9 max-w-full shrink-0 items-center gap-1.5 px-3 text-xs font-semibold`;
  const platformName = { series: '네이버 시리즈', kakao: '카카오페이지', novelpia: '노벨피아' }[source];
  const chips: { label: string; clear: () => void; accessibleName?: string }[] = [
    ...(platformName ? [{ label: platformName, clear: () => setSource('') }] : []),
    ...(genre ? [{ label: genre, clear: () => setGenre('') }] : []),
    ...selectedTags.map(name => ({ label: '#' + name, clear: () => removeTag(name) })),
    ...excludedTags.map(name => ({
      label: '제외 #' + name, clear: () => setExcludedTags(tags => tags.filter(tag => tag !== name)),
      accessibleName: '#' + name + ' 제외 해제',
    })),
  ];
  const mainItems = primaryMenu.map((group) => {
    const selected = group === activeGroup;
    const { icon: Icon, label, tabs: [firstTab] } = group;
    return (
      <button key={firstTab} type="button" aria-current={selected ? 'page' : undefined}
        onClick={() => firstTab === 'discover' ? showCatalog() : navigate(selected && !showRecommendationList && tab !== 'records' ? tab : firstTab)}
        className={`flex min-h-14 min-w-0 flex-col items-center justify-center gap-0.5 whitespace-nowrap px-1 text-[11px] transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent-500 sm:min-h-12 md:min-h-14 sm:flex-row sm:gap-1.5 sm:rounded-xl sm:px-2.5 sm:text-sm ${selected ? 'font-semibold text-accent-500 sm:bg-accent-500/10' : 'font-medium opacity-65 hover:bg-current/5 hover:opacity-100'}`}>
        <Icon size={19} aria-hidden="true" className="shrink-0" />
        <span>{label}</span>
      </button>
    );
  });

  const renderBookRow = (
    book: DiscoveryBook,
    deferCover = false,
    slotSearch?: SlotTagSearch,
    match?: SlotSearchMatch,
  ) => {
    const saved = wishlist.savedIds.has(book.id);
    const unifiedTags = getUnifiedDisplayTags(
      book.tags,
      book.aiSlots,
      groupedCatalog?.tagSlots ?? EMPTY_TAG_SLOTS,
      groupedCatalog?.tagGraph ?? EMPTY_TAG_GRAPH,
      { secondary: book.aiSecondary },
    );
    const rankedTags = slotSearch
      ? rankUnifiedDisplayTagsForSearch(unifiedTags, match, slotSearch)
      : unifiedTags;
    const previewTags = previewTagsForBook(rankedTags, match?.matchedSlotIds).slice(0, 5);
    const hidden = unifiedTags.length - previewTags.length;
    return <article key={book.id} className="mypage-book-list-item flex items-center">
      <BookDetailLink bookId={book.id} onOpen={() => openBook(book)} label={book.title} className="group flex min-w-0 flex-1 items-center gap-3 rounded-lg pr-3 sm:gap-4 sm:pr-4">
        <BookCover url={book.coverUrl} identity={book.id} title={book.title} coverLoading={deferCover ? 'direct-with-proxy-fallback' : undefined} />
        <div className="min-w-0 flex-1">
          <h3 className="line-clamp-2 text-sm font-semibold leading-6 group-hover:text-accent-500">{book.title}</h3>
          <div className="mt-1 flex flex-wrap gap-x-2 text-[11px] leading-5 opacity-50">{book.author && <span>{book.author}</span>}{book.genre && <span>{book.genre}</span>}{[...new Set(book.platforms.map(({ label }) => label))].map((label) => <span key={label}>{label}</span>)}{book.sourceCount !== null && <span>{sourceCountFormat.format(book.sourceCount)} 조회·다운로드</span>}</div>
          {previewTags.length > 0 && (
            <div className="mt-1 flex items-center gap-1 text-[11px]">
            <p className="truncate">
              {previewTags.map((item, idx) => (
                <span
                  key={item.key}
                  data-ai-tag={item.isAi ? 'true' : undefined}
                  title={item.isAi ? 'AI 분류 태그' : undefined}
                  className={item.isAi ? 'font-medium text-accent-500' : 'opacity-40'}
                >
                  {idx > 0 ? ' ' : ''}#{item.label}
                </span>
              ))}
            </p>
            {hidden > 0 && <small className="shrink-0 opacity-60">+{hidden}</small>}
            </div>
          )}
        </div>
      </BookDetailLink>
      <button type="button" aria-label={`${book.title} 위시리스트 ${saved ? '제거' : '추가'}`} aria-pressed={saved} disabled={wishlist.loading || wishlist.saving} onClick={() => void wishlist.setSaved(book, !saved)} className={`flex size-10 shrink-0 items-center justify-center rounded-full transition-colors disabled:opacity-40 ${saved ? 'text-accent-500' : 'opacity-65 hover:opacity-100'}`}>{saved ? <Check size={18} /> : <Plus size={18} />}</button>
    </article>;
  };

  const redrawButton = (books: readonly DiscoveryBook[] | undefined) => (
    <button type="button" aria-label="추천 도서 다시 뽑기" title="추천 도서 다시 뽑기"
      disabled={redrawing || !books?.length || (books.length === 1 && !keepRecommendations)}
      onClick={() => setDraw(value => value + 1)}
      className="inline-flex min-h-10 items-center gap-1 rounded-lg px-2 text-xs opacity-70 hover:text-accent-500 disabled:opacity-35">
      <RefreshCw size={15} aria-hidden="true" />다시 뽑기
    </button>
  );
  const renderRecommendationList = (books: readonly DiscoveryBook[] | undefined) => {
    if (!books && wishlist.error) return null;
    if (!books) return <p role="status" className="py-10 text-center text-sm opacity-65">추천 도서를 불러오는 중…</p>;
    if (!books.length) return <p className="py-8 text-center text-sm opacity-65">추천 도서가 아직 없습니다.</p>;
    const sorted = recommendationSort === 'recommended' ? books : [...books].sort(bookOrder[recommendationSort]);
    return <section aria-label="추천 도서 목록" className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <p className="text-xs opacity-55">{books.length.toLocaleString()}권</p>
        <div className="ml-auto">{redrawButton(books)}</div>
        <ListSort label="추천 도서 정렬" value={recommendationSort} options={recommendationSorts} onChange={setRecommendationSort} />
      </div>
      <div className="mypage-divided-list">{sorted.map((book) => renderBookRow(book, true))}</div>
    </section>;
  };

  return (
    <div data-my-page="true" className={`min-h-dvh ${theme.bg} ${theme.text} font-sans transition-colors duration-300 [--mypage-title-height:4.8rem] [--mypage-title-half:calc(var(--mypage-title-height)/2)] [--mypage-actions-space:9.5rem] md:[--mypage-actions-space:12rem]`} style={themeVariables}>
      <header ref={titleRow} className="hidden sm:block">
        <div className="mx-auto flex h-[var(--mypage-title-height)] max-w-5xl items-center pl-[5.25rem] pr-[var(--mypage-actions-space)]">
          <h1 className="text-[1.4375rem] leading-8 font-semibold tracking-tight">{title}</h1>
        </div>
      </header>
      <div className="pointer-events-none sticky top-0 z-30 -mt-[var(--mypage-title-half)] hidden pt-[var(--mypage-title-half)] sm:block">
        <div data-mypage-menu={compactMenu ? 'compact' : 'expanded'}
          className={`relative pointer-events-auto ${theme.bg} motion-safe:transition-[translate] motion-safe:duration-200 ${compactMenu ? '-translate-y-[var(--mypage-title-half)]' : ''}`}>
          <div className="relative mx-auto max-w-5xl px-5 py-1 sm:px-8">
            <div className={`absolute left-8 top-1 ${headerActionMotion} ${headerActionPosition}`}>{backButton}</div>
            {compactMenu && (
              <span aria-hidden="true" data-mypage-header-divider className="pointer-events-none absolute right-[var(--mypage-actions-space)] top-5 md:top-6 h-4 w-px bg-current/25" />
            )}
            <nav aria-label="마이페이지 메뉴" className={`flex gap-1 motion-safe:transition-[margin] motion-safe:duration-200 ${compactMenu ? 'ml-[3.25rem] mr-[calc(var(--mypage-actions-space)-1.5rem)]' : ''}`}>
              {mainItems}
            </nav>
          </div>
          <div className={`pointer-events-none absolute inset-x-0 top-1 z-10 mx-auto flex max-w-7xl justify-end px-2 md:px-6 ${headerActionMotion} ${compactMenu ? '' : 'translate-y-[calc(0.25rem_-_var(--mypage-title-height))]'}`}>
            {shortcuts}
          </div>
        </div>
      </div>
      <LibraryHeader mobileOnly title={mobileTitle} icon={personal ? UserRound : activeGroup?.icon}
        leading={mobileBack}>
        {shortcuts}
      </LibraryHeader>
      {panel === 'settings' && <ThemeModal settings={props.settings} onUpdateSettings={props.onUpdateSettings} onClose={() => setPanel(null)} theme={theme} />}
      {panel === 'offline' && <ManageModal onClose={() => setPanel(null)} onUpdate={() => setPanel(null)} theme={theme} />}
      <div className="sm:hidden">
        {!(discovering && !bookId && searchOpen) && <LibraryFooter>
          {!bookId && !discovering && <ResumeBook books={books} progress={progress} onOpen={openDeviceBook} />}
          {personal && fromShelf
            ? <ShelfDock dockStyle={dockStyle} viewMode={shelfViewMode} personal
                onExplore={() => navigate('overview')} onToggleViewMode={() => onBack('view')}
                onImport={() => onBack('import')} onSearch={() => onBack('search')} onProfile={() => onBack()} />
            : <LibraryDock dockStyle={dockStyle} label="마이페이지 하단 메뉴" items={[
                { label: '서재', icon: Library, onClick: () => onBack() },
                { label: '홈', icon: House, onClick: () => navigate('overview'), selected: showOverview || showRecommendationList },
                { label: '피드', icon: Compass, onClick: () => navigate('browse'), selected: tab === 'browse' },
                discovering && !bookId
                  ? { label: '검색', icon: Search, onClick: () => setSearchOpen(true), selected: true }
                  : { label: '도서', icon: BookCopy, onClick: showCatalog, selected: discovering },
                { label: '내 정보', icon: UserRound, onClick: personalSection ? backToRecords : () => navigate('records'), selected: personal },
              ]} />}
        </LibraryFooter>}
      </div>
      <div className={`mx-auto max-w-5xl px-6 pt-3 ${discovering && !bookId ? 'pb-[calc(45dvh+5rem+env(safe-area-inset-bottom))]' : 'pb-[calc(10rem+env(safe-area-inset-bottom))]'} sm:px-8 sm:pb-14 ${showSectionTabs ? 'sm:pt-[1.4rem]' : 'sm:pt-8'}`}>
        {showSectionTabs && (
          <SectionNavigation key={tab} label={`${activeGroup?.label} 메뉴`} personal={personal} background={theme.bg}>
            {sectionTabs.map(({ id, label, selected, select }) => (
              <button key={id} type="button" onClick={select} aria-current={selected ? (tab === 'browse' ? 'true' : 'page') : undefined}
                className={`min-h-11 whitespace-nowrap border-b-2 px-1 text-sm transition-colors focus-visible:outline-2 focus-visible:outline-accent-500 ${selected ? 'border-accent-500 font-semibold text-accent-500' : 'border-transparent opacity-65 hover:opacity-100'}`}>
                {label}
              </button>
            ))}
          </SectionNavigation>
        )}
        <main className="min-w-0 space-y-4 sm:space-y-6" aria-label={bookId ? '도서 상세정보' : detailLabel}>
          {tab === 'read' && <div hidden={Boolean(bookId)}>
            {signedIn ? <ReadBooks key={ownerKey} ownerKey={ownerKey} active={!bookId} onOpenBook={openBook} getDetailId={readBookDetailId} onRetryCatalog={catalogError ? retryCatalog : undefined} reviews={reviews.data?.reviews} reviewError={reviews.error} onRetryReviews={reviews.refresh} />
              : <section aria-label="이 기기에서 읽은 책">
                <h2 className="mb-3 text-lg font-semibold tracking-tight">이 기기에서 읽은 책</h2>
                {deviceReadBooks.length ? <ul className="mypage-divided-list">
                  {deviceReadBooks.map(({ id, book, title, position }) => (
                    <li key={id} className="mypage-book-list-item">
                      <button type="button" onClick={() => openDeviceBook(book)}
                        className="flex min-h-11 w-full items-center gap-3 px-1 text-left hover:text-accent-500">
                        <span className="min-w-0 grow break-words text-sm font-semibold">{title}</span>
                        <span className="shrink-0 text-xs opacity-65">{position.progressPercent.toFixed(1)}%</span>
                      </button>
                    </li>
                  ))}
                </ul> : <p className="text-sm opacity-60">이 기기에 저장된 읽기 위치가 없습니다.</p>}
              </section>}
          </div>}
          {tab === 'browse' && <div hidden={Boolean(bookId)}><PublicBrowse key={`${ownerKey}:${feedSection}`} section={feedSection} owner={ownerKey} onOpenBook={openBookById} /></div>}
          {(showOverview || showRecommendationList || tab === 'records' || tab === 'calendar') && <div hidden={Boolean(bookId)} className="space-y-8 [--mypage-cover-width:clamp(3.85rem,20.3vw,5.25rem)] sm:space-y-10">
            {showOverview && (
              <DashboardBookRow title="위시리스트" books={dashboardWishlist ?? []}
                onOpenBook={openBook} onShowAll={() => openTab('wishlist')}>
                {!wishlist.error && dashboardWishlist === undefined ? <p role="status" className="text-sm opacity-60">위시리스트를 불러오는 중…</p>
                  : !wishlist.error && dashboardWishlist?.length === 0 && <div className="flex flex-wrap items-center gap-x-4">
                    <p className="text-sm opacity-60">담아둔 책이 없습니다.</p>
                    <button type="button" onClick={() => openTab('discover')} className="flex min-h-10 items-center gap-1.5 text-xs font-semibold text-accent-500"><Plus size={16} />도서 찾아보기</button>
                  </div>}
              </DashboardBookRow>
            )}
            {(showOverview || (showRecommendationList && props.showRecommendedBooks && catalog)) && (
              <ReadBooks key={`read:${ownerKey}`} ownerKey={ownerKey} onShowAll={() => openTab('read')} onOpenBook={openBook} getDetailId={readBookDetailId} onRetryCatalog={catalogError ? retryCatalog : undefined}
                hidePreview={showRecommendationList || !signedIn} active={!bookId}
                renderBeforePreview={(readBooks) => <>
                  {!bookId && props.showRecommendedBooks && recommendationRanker && <RecommendedBooks rank={recommendationRanker.rank} wishlist={dashboardWishlist} readBooks={readBooks}
                    previousBooks={matchingRecommendations?.books} keepPrevious={keepRecommendations}
                    headerAction={redrawButton(previousRecommendations)} onRemember={rememberRecommendations} onOpenBook={openBook} onShowAll={() => openTab('recommendations')}
                    renderList={showRecommendationList ? renderRecommendationList : undefined} />}
                  {showOverview && <MyReviews key={ownerKey} owner={ownerKey} paused={Boolean(bookId)} onShowAll={() => openTab('reviews')} onOpenBook={openBookById} />}
                </>} />
            )}
            {showOverview && !signedIn && <DashboardBookRow title="이 기기에서 읽은 책" books={deviceReadBooks}
              onShowAll={() => openTab('read')} onOpenBook={({ book }) => openDeviceBook(book)} openInReader>
              {!deviceReadBooks.length && <p className="text-sm opacity-60">이 기기에 저장된 읽기 위치가 없습니다.</p>}
            </DashboardBookRow>}
            {showRecommendationList && (!props.showRecommendedBooks
              ? <p className="text-sm opacity-65">마이페이지 설정에서 추천 도서 보기를 켤 수 있습니다.</p>
              : !catalog && (catalogError
                ? <p role="alert" className="text-sm opacity-65">도서 정보를 불러오지 못했습니다. <button type="button" onClick={retryCatalog} className="text-accent-500">다시 시도</button></p>
                : renderRecommendationList(undefined)))}
            {!showRecommendationList && <ReadingDashboard
              ownerKey={ownerKey}
              active={!bookId}
              onRefresh={props.canRefresh && !bookId ? props.onRefresh : undefined}
              records={tab === 'records' ? openTab : undefined}
              onOpenStatistics={() => openTab('statistics')}
              onOpenAnnotations={() => openTab('annotations')}
            />}
          </div>}
          {bookId ? (
            <BookDetail key={`${ownerKey}:${bookId}`} bookId={bookId} discovery={detailBook} readBook={readSource} ownerKey={ownerKey} sharedDrive={props.sharedDrive} onSharedDriveReconnect={props.onSharedDriveReconnect} books={books} progress={progress} bookmarkProgress={bookmarkProgress} catalogLoading={catalogLoading && !detailBook} identityBlocked={Boolean(readMatch?.blocked || (catalogError && readSource?.platformWorkKeys?.length))} saved={detailSaved} focusReview={focusReview} catalog={catalog} rotationSeed={recommendationSeed} onOpenRelatedBook={openBook} onSearchCatalog={openDiscoverySearch} />
          ) : <>
          {wishlist.error && <p role="alert" className="text-sm text-accent-500">{wishlist.error} {signedIn && <button type="button" onClick={() => void wishlist.refresh()} className="underline">위시리스트 다시 불러오기</button>}</p>}
          {tab === 'reviews' && (signedIn ? <MyReviews key={ownerKey} owner={ownerKey} onOpenBook={openBookById} />
            : <p className="mypage-section text-sm">내 평가는 로그인 후 이용할 수 있습니다.</p>)}
          {tab === 'sharing' && <>
            <section className="mypage-section max-w-md space-y-2" aria-label="화면 설정">
              <h2 className="text-xl font-semibold">화면 설정</h2>
              <label className="flex min-h-10 items-center justify-between gap-4 text-sm">
                추천 도서 보기
                <input type="checkbox" checked={props.showRecommendedBooks} className="size-4 accent-[var(--accent-500)]"
                  onChange={(event) => props.onShowRecommendedBooksChange(event.target.checked)} />
              </label>
              {signedIn && <AdminSettingsLink ownerKey={ownerKey} />}
            </section>
            {signedIn
              ? <MyPageSharingSettings key={ownerKey} owner={ownerKey} />
              : <p className="mypage-section text-sm">공개 설정은 로그인 후 이용할 수 있습니다.</p>}
          </>}
          {browse && <>
            <div>
              <div className="flex items-center justify-between gap-3">
                <h2 className="text-xl font-semibold">{detailLabel}</h2>
                {discovering
                  ? <ListSort label="도서 정렬" value={discoverySort} options={catalogSorts} onChange={(sort) => { setDiscoverySort(sort); setVisibleCount(60); }} />
                  : <ListSort label="위시리스트 정렬" value={wishlistSort} options={wishlistSorts} onChange={(sort) => { setWishlistSort(sort); setVisibleCount(60); }} />}
              </div>
              <div className="flex items-center justify-between gap-3">
                <p className="text-xs opacity-45">{tab === 'wishlist' ? `담아둔 책 ${wishlist.entries.length.toLocaleString()}권` : groupedCatalog ? `공개 메타데이터 ${groupedCatalog.books.length.toLocaleString()}권` : '공개 메타데이터에서 읽고 싶은 책을 찾아보세요.'}</p>
                {tab === 'wishlist' && <button type="button" onClick={() => openTab('discover')} className="flex min-h-9 shrink-0 items-center gap-1 px-1 text-xs font-semibold text-accent-500"><Plus size={15} aria-hidden="true" />추가</button>}
              </div>
            </div>
            {discovering && <section ref={searchPanel} data-search-open={searchOpen} aria-label="도서 검색 및 필터"
              className="catalog-search app-radius-exempt pointer-events-none fixed inset-x-0 z-[81] mx-auto flex w-[94%] max-w-sm flex-col gap-1.5 sm:static sm:w-full sm:max-w-none sm:gap-2.5">
              <div className={`catalog-filters ${filtersOpen ? 'block' : 'hidden'} pointer-events-auto space-y-2 sm:block max-sm:max-h-[min(40dvh,calc(var(--visible-height,100dvh)-12rem))] max-sm:overflow-y-auto max-sm:overscroll-contain max-sm:rounded-3xl max-sm:border max-sm:border-current/10 max-sm:bg-[var(--viewer-theme-bg)]/95 max-sm:p-3 max-sm:shadow-lg max-sm:backdrop-blur-lg`}>
                <div className={`grid grid-cols-2 gap-2 ${aiTagGroups.length ? 'sm:grid-cols-4' : 'sm:grid-cols-3'}`}>
                  <select aria-label="도서 플랫폼 필터" value={source} onChange={(event) => { setSource(event.target.value); setVisibleCount(60); }} className={inputClass}><option value="">모든 플랫폼</option><option value="series">네이버 시리즈</option><option value="kakao">카카오페이지</option><option value="novelpia">노벨피아</option></select>
                  <select aria-label="도서 장르 필터" value={genre} onChange={(event) => { setGenre(event.target.value); setVisibleCount(60); }} className={inputClass}><option value="">모든 장르</option>{genres.map((name) => <option key={name}>{name}</option>)}</select>
                  <select aria-label="도서 태그 필터" value="" onChange={(event) => addTag(event.target.value, tagMode, false)} className={inputClass}><option value="">태그 추가</option>{tags.filter((name) => !selectedTags.includes(name)).map((name) => <option key={name}>{name}</option>)}</select>
                  {aiTagGroups.length > 0 && (
                    <select aria-label="AI 태그 필터" value="" onChange={(event) => addTag(event.target.value, tagMode, false)} className={inputClass}>
                      <option value="">AI 태그</option>
                      {aiTagGroups.map((group) => (
                        <optgroup key={group.slotName} label={group.slotName}>
                          {group.values
                            .filter((value) => !selectedTags.includes(value.label))
                            .map((value) => <option key={value.id} value={value.label}>{value.label}</option>)}
                        </optgroup>
                      ))}
                    </select>
                  )}
                </div>
                {aiTagGroups.length > 0 && <ExcludedTags showSelected={false} groups={aiTagGroups} selected={excludedTags}
                  onChange={labels => {
                    setExcludedTags(labels);
                    setSelectedTags(current => current.filter(label => !labels.includes(label)));
                    setVisibleCount(60);
                  }} />}
              </div>
              <div className={`flex min-w-0 items-center justify-end gap-2 ${chips.length ? '' : 'sm:hidden'}`}>
                {(chips.length > 0 || (!searchOpen && query)) && <div role="group" aria-label="선택한 필터"
                  className="pointer-events-auto flex min-w-0 flex-1 gap-1.5 overflow-x-auto overscroll-x-contain py-1 [scrollbar-width:none] sm:flex-wrap">
                  {!searchOpen && query && (
                    <button type="button" aria-label="검색어 지우기" className={`${chipClass} sm:hidden`}
                      onClick={() => { setQuery(''); setExactAuthor(false); setVisibleCount(60); }}>
                      <span className="truncate">{query}</span><X size={14} className="shrink-0" />
                    </button>
                  )}
                  {chips.map(chip => (
                    <button key={chip.label} type="button"
                      aria-label={chip.accessibleName ?? chip.label + ' 제거'}
                      onClick={() => { chip.clear(); setVisibleCount(60); }}
                      className={chipClass}>
                      <span className="truncate">{chip.label}</span><X size={14} aria-hidden="true" className="shrink-0" />
                    </button>
                  ))}
                </div>}
                <button type="button" aria-label="필터" aria-expanded={filtersOpen}
                  onClick={() => setFiltersOpen(!filtersOpen)}
                  className={`${searchSurface} pointer-events-auto flex h-11 shrink-0 items-center gap-1.5 px-4 text-sm font-semibold sm:hidden`}>
                  <SlidersHorizontal size={18} className={filtersOpen ? 'text-accent-500' : ''} />필터
                </button>
              </div>
              {(showSuggestions || reserveSuggestionRow) && (
                <div className="catalog-suggestions pointer-events-auto min-h-11">
                  {showSuggestions && (
                    <DiscoverySuggestions chipClass={chipClass} key={searchByTag ? `#${tagQuery}` : deferredSearch.query} suggestions={suggestions}
                      tagMode={tagMode} pending={searchPending} onSelect={selectSuggestion} />
                  )}
                </div>
              )}
              <DockSearch dockStyle={dockStyle} onClose={closeSearch} catalog>
                <span className="ml-3 shrink-0 opacity-80">
                  {tagMode ? <Hash size={21} className="text-accent-500" />
                    : authorMode ? <AtSign size={21} className="text-accent-500" />
                    : <Search size={21} />}
                </span>
                <input ref={discoverySearchRef} aria-label="도서 제목, 작가 또는 태그 검색" value={query}
                  onFocus={() => setFiltersOpen(false)}
                  onChange={(event) => {
                    const input = event.target;
                    const edit = event.nativeEvent as InputEvent;
                    if (!edit?.isComposing && edit?.inputType === 'insertText' && edit.data?.endsWith(' ')
                      && input.value.endsWith(' ') && selectTagAtInputEnd(input)) return;
                    setQuery(input.value);
                    setExactAuthor(false);
                    setVisibleCount(60);
                  }}
                  onCompositionEnd={(event) => {
                    if (event.data.endsWith(' ') && event.currentTarget.value.endsWith(' ')) {
                      selectTagAtInputEnd(event.currentTarget);
                    }
                  }}
                  onKeyDown={(event) => {
                    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                    if (event.key === ' ' && !event.altKey && !event.ctrlKey && !event.metaKey
                      && selectTagAtInputEnd(event.currentTarget)) {
                      event.preventDefault();
                    } else if (event.key === 'Backspace' && !event.altKey && !event.ctrlKey && !event.metaKey
                      && removePreviousTag(event.currentTarget)) {
                      event.preventDefault();
                    } else if (event.key === 'Enter') {
                      const label = firstSuggestion();
                      if (!label) return;
                      event.preventDefault();
                      selectSuggestion(label);
                    }
                  }}
                  placeholder="제목, @작가명 또는 #태그 검색" className="h-full min-w-0 flex-1 bg-transparent text-base font-medium outline-none placeholder:text-current placeholder:opacity-85 sm:text-sm" />
              </DockSearch>
            </section>}
            <section aria-label="도서 목록" aria-busy={discovering && searchPending}>
              {loading ? <div role="status" className="py-10 text-center text-sm opacity-65">{tab === 'discover' ? '도서 정보를 불러오는 중…' : '위시리스트를 불러오는 중…'}</div>
              : tab === 'discover' && catalogError ? <div role="alert" className="py-8 text-center"><p className="text-sm opacity-70">도서 정보를 불러오지 못했습니다.</p><button type="button" onClick={retryCatalog} className="mt-3 min-h-10 px-3 text-sm font-medium text-accent-500">다시 시도</button></div>
              : discovering && !canShowSearchResults ? <div role="status" className="py-10 text-center text-sm opacity-65">검색 중…</div>
              : results.length === 0 && discoveryDemotedResults.length === 0 ? <div className="py-8 text-center"><BookOpen size={28} className="mx-auto mb-3 opacity-40" /><p className="text-sm opacity-70">{tab === 'wishlist' ? '담아둔 책이 없습니다.' : discoveryBooks?.length ? '조건에 맞는 책이 없습니다.' : '공개된 도서 정보가 없습니다.'}</p>{Boolean(discoveryBooks?.length) && <button type="button" onClick={() => openTab('discover')} className="mt-3 text-sm text-accent-500">필터 초기화</button>}</div>
              : <>
                {results.length > 0 && (
                  <div className="mypage-divided-list">
                    {results.slice(0, visibleCount).flatMap((book, index, shown) => {
                      const { matches, slotSearch } = discovering ? discoverySearch : {};
                      const match = matches?.get(book);
                      const row = renderBookRow(book, false, slotSearch, match);
                      const group = slotSearchVisualSection(match?.group);
                      if (!group || (index > 0 && slotSearchVisualSection(matches?.get(shown[index - 1])?.group)?.id === group.id)) return [row];
                      return [<h3 key={`tag-group-${group.id}`} className="mypage-divided-heading pt-3 text-xs font-semibold opacity-60">{group.label}</h3>, row];
                    })}
                  </div>
                )}
                {results.length > visibleCount && <button type="button" onClick={() => setVisibleCount((count) => count + 60)} className="mt-3 min-h-11 w-full text-sm font-medium text-accent-500">더 보기 ({(results.length - visibleCount).toLocaleString()}권)</button>}
                {discoveryDemotedResults.length > 0 && (
                  <div className="pt-3">
                    {results.length === 0 && <p className="mb-2 text-xs opacity-60">주요 분류가 일치하는 책은 없지만 관련 태그가 붙은 책이 있습니다.</p>}
                    <button
                      type="button"
                      data-demoted-results-toggle="true"
                      aria-expanded={demotedOpen}
                      onClick={() => setOpenDemotedKey((current) => (current === demotedSearchKey ? null : demotedSearchKey))}
                      className="flex min-h-10 items-center gap-1.5 text-xs font-semibold text-accent-500 hover:underline"
                    >
                      관련 태그 (AI 분류 다름) {discoveryDemotedResults.length.toLocaleString('ko-KR')}권 {demotedOpen ? '접기' : '보기'}
                    </button>
                    {demotedOpen && (
                      <div className="mypage-divided-list mt-2">
                        {discoveryDemotedResults.map((book) => renderBookRow(
                          book,
                          false,
                          discoverySearch.slotSearch,
                          discoverySearch.matches?.get(book),
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </>}
            </section>
          </>}
          {tab === 'annotations' && <div className="space-y-4"><h2 className="text-xl font-semibold">내 주석</h2><LibraryAnnotations ownerKey={ownerKey} books={books} themeVariables={themeVariables} /></div>}
          {tab === 'statistics' && <LibraryReadingStatisticsModal embedded open visible ownerKey={ownerKey} theme={theme} themeVariables={themeVariables} accentColor={props.accentColor} syncHealth={props.syncHealth} quarantinedDocumentCount={props.quarantinedDocumentCount} canRefresh={props.canRefresh} refreshing={props.refreshing} lastServerCheckedAt={props.lastServerCheckedAt} onRefresh={props.onRefresh} onClose={() => navigate('overview')} />}
          </>}
        </main>
      </div>
    </div>
  );
}
