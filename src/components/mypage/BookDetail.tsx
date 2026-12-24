'use client';

import { scrollLibraryToTop } from '../shelf/ShelfHeader';
import { BookTags } from '../BookTags';
import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUpRight, Bookmark as BookmarkIcon, Check, ChevronDown, Heart, Star } from 'lucide-react';
import type { Book, UserProgress } from '../../types';
import { buildLocalReviewReading, buildPersonalBookReading, getWorkReadingTitles } from '../../lib/bookDetail';
import { platformLabels, getDiscoveryAuthorBooks, getDiscoveryTagGraph, getDiscoveryTagSlots, getGroupedBookDiscovery, getMaterialDiscoveryBooks, getRelatedDiscoveryBooks, loadDiscoverySynopsis, type DiscoveryBook } from '../../lib/bookDiscovery';
import { getUnifiedDisplayTags, previewTagsForBook, type UnifiedDisplayTag } from '../../lib/discoveryTagSlots';
import { useLocalReadingReportSessions } from '../../hooks/useLocalReadingReportSessions';
import { isGuestOwner, type OwnerKey } from '../../lib/ownerIdentity';
import type { PublicBookMetadata } from '../../lib/publicBookMetadata';
import { getPublicBookCoverCandidates } from '../../lib/publicBookMetadataSchema';
import { parsePublicBookReview, PUBLIC_BOOK_REVIEW_LIMIT } from '../../lib/publicBookReviews';
import { resolveReviewWork, formatMyPageIdentity, indexReviewWorks, MY_PAGE_CODE, publicReaderHref, type MyPageIdentity, type MyPageReview, type MyPageReviewDeletion, type PublicWorkReviews } from '../../lib/myPageSocial';
import { applyReviewAcknowledgement, useMyPageReadingFiles, useMyPageWorkReview } from '../../hooks/useMyPageList';
import { ownerRuntime } from '../../lib/ownerRuntime';
import { loadReadBookMetadata } from '../../lib/readBookMetadata';
import { readCachedReadBookMetadata } from '../../lib/readBookMetadataCache';
import { getPlatformWorkKeys, platformWorkKey, type ReadBook } from '../../lib/readBooks';
import { formatReadingDuration } from '../../lib/readingStatistics';
import { BookCover } from './BookCover';
import { BookReviewEditor } from './BookReviewEditor';
import { DashboardBookRow } from './DashboardBookRow';
import { useSharedDriveImport, type SharedDriveConnection } from './SharedDriveImport';

const percent = new Intl.NumberFormat('ko', { maximumFractionDigits: 2 });
const formatPercent = (number: number) => `${percent.format(number)}%`;

function BookSynopsis({ reference, platformKeys }: {
  reference: NonNullable<DiscoveryBook['synopsis']>;
  platformKeys: readonly string[];
}) {
  const [text, setText] = useState<string | null>();
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const [long, setLong] = useState(false);
  const body = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    const node = body.current;
    if (!node || typeof ResizeObserver === 'undefined') return;
    const measure = () => setLong(node.scrollHeight > parseFloat(getComputedStyle(node).lineHeight) * 9 + 1);
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [text]);
  const { shard, workId } = reference;
  useEffect(() => {
    const controller = new AbortController();
    void loadDiscoverySynopsis({ shard, workId }, platformKeys, controller.signal).then((value) => {
      if (!controller.signal.aborted) {
        setText(value);
        setFailed(false);
      }
    }).catch(() => {
      if (!controller.signal.aborted) setFailed(true);
    });
    return () => controller.abort();
  }, [retry, shard, workId, platformKeys]);

  if (text === null) return null;
  return (
    <section className="mypage-section" aria-label="작품 소개">
      <h2 className="explore-subheading">작품 소개</h2>
      {failed ? <p role="status" className="mt-2 text-sm opacity-65">소개글을 불러오지 못했습니다. <button type="button" onClick={() => { setFailed(false); setRetry((value) => value + 1); }} className="text-accent-500">다시 시도</button></p>
        : text === undefined ? <p role="status" className="mt-2 text-sm opacity-65">소개글을 불러오는 중…</p>
          : <p ref={body} data-expanded={expanded} className="explore-synopsis mt-2 whitespace-pre-line break-words text-sm leading-relaxed">{text}</p>}
      {long && <button type="button" className="synopsis-toggle hidden text-sm" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        {expanded ? '접기' : '더보기'} <ChevronDown size={16} className={expanded ? 'rotate-180' : ''} />
      </button>}
    </section>
  );
}

function CommunityReviews({ workId }: { workId: string }) {
  type Entry = { rating: number; comment: string; totalMs: number | null; progressPercent: number | null; author?: MyPageIdentity };
  const [result, setResult] = useState<{ reviews: Entry[]; average: number | null; ratingCount: number } | null>(null);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const load = async () => {
      try {
        const response = await fetch(`/api/book-reviews?workId=${encodeURIComponent(workId)}`, {
          signal: controller.signal, cache: 'no-store',
        });
        if (!response.ok) throw new Error('Reviews unavailable');
        const payload = await response.json() as Partial<PublicWorkReviews> | null;
        const entries = payload?.reviews;
        if (!Array.isArray(entries) || entries.length > PUBLIC_BOOK_REVIEW_LIMIT) throw new Error('Invalid reviews');
        const parsed = entries.map((entry): Entry | null => {
          if (!entry || typeof entry !== 'object') return null;
          const review = parsePublicBookReview({
            ...entry, totalMs: entry.totalMs === null ? 0 : entry.totalMs,
            progressPercent: entry.progressPercent === null ? 0 : entry.progressPercent,
          });
          if (!review || (entry.author && (typeof entry.author.nickname !== 'string' || !MY_PAGE_CODE.test(entry.author.code)))) return null;
          return { ...review, totalMs: entry.totalMs, progressPercent: entry.progressPercent, author: entry.author };
        });
        if (parsed.some((review) => review === null)) throw new Error('Invalid review');
        if (!controller.signal.aborted) setResult({
          reviews: parsed.filter((review) => review !== null),
          ratingCount: Number.isSafeInteger(payload?.ratingCount) ? payload!.ratingCount! : entries.length,
          average: typeof payload?.average === 'number' && Number.isFinite(payload.average) ? payload.average : null,
        });
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      }
    };
    void load();
    return () => controller.abort();
  }, [retry, workId]);

  return (
    <section className="mypage-section" aria-label="다른 독자의 평가">
      <h2 className="explore-subheading">다른 독자의 평가</h2>
      {failed ? <p role="alert" className="mt-3 text-sm opacity-75">평가를 불러오지 못했습니다. <button type="button" onClick={() => { setFailed(false); setRetry((value) => value + 1); }} className="text-accent-500">다시 시도</button></p>
        : result === null ? <p role="status" className="mt-3 text-sm opacity-60">평가를 불러오는 중…</p>
        : result.reviews.length === 0 ? <p className="mt-3 text-sm opacity-60">공개된 평가가 없습니다.</p>
        : <>
          {result.average !== null && <p className="mt-2 text-sm"><strong className="text-accent-500">{result.average.toFixed(2)} / 5</strong> <span className="opacity-65">공개 평가 {result.ratingCount.toLocaleString()}개</span></p>}
          {result.ratingCount > result.reviews.length && <p className="mt-1 text-xs opacity-60">최근 {result.reviews.length}개의 평가</p>}
          <ul className="mypage-divided-list mt-4">
            {result.reviews.map((review, index) => (
              <li key={review.author?.code ?? index} className="min-w-0 space-y-1.5">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                  {review.author
                    ? <a href={publicReaderHref(review.author.code)} className="font-semibold hover:text-accent-500">{formatMyPageIdentity(review.author)}</a>
                    : <span className="font-semibold">익명 독자</span>}
                  <span className="flex items-center gap-1 font-semibold text-accent-500" aria-label={`별점 ${review.rating}점, 5점 만점`}><Star size={14} fill="currentColor" aria-hidden="true" />{review.rating}/5</span>
                </div>
                {review.comment && <p className="break-words text-sm leading-relaxed">{review.comment}</p>}
                {review.totalMs !== null && review.progressPercent !== null && <p className="text-xs tabular-nums opacity-65">{formatReadingDuration(review.totalMs)} 읽음 · 진행률 {formatPercent(review.progressPercent)}</p>}
              </li>
            ))}
          </ul>
        </>}
    </section>
  );
}

function PinnedBookSummary({ title, heading, author, cover, identity, platforms, tags }: {
  author?: string | null;
  cover: string | null;
  identity: string;
  platforms: string;
  tags: readonly UnifiedDisplayTag[];
  title: string;
  heading: React.RefObject<HTMLHeadingElement | null>;
}) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const node = heading.current;
    if (!node || typeof IntersectionObserver === 'undefined') return;
    const profile = node.closest('.explore-profile');
    const update = () => {
      const top = Math.max(0, profile?.getBoundingClientRect().top ?? 0);
      setVisible(node.getBoundingClientRect().bottom <= top);
    };
    const observer = new IntersectionObserver(update);
    observer.observe(node);
    // A fast scroll in a short desktop panel can skip the visible state entirely.
    profile?.addEventListener('scroll', update, { passive: true });
    return () => {
      observer.disconnect();
      profile?.removeEventListener('scroll', update);
    };
  }, [heading]);

  if (!visible) return null;
  const keywords = previewTagsForBook(tags).map(tag => '#' + tag.label).join(' ');
  return (
    <div className="pointer-events-none fixed inset-x-0 top-[calc(env(safe-area-inset-top)+10px+var(--library-header-height)+6px)] z-[79] mx-auto max-w-7xl px-5">
      <button type="button" title={title} aria-label={`${title} 맨 위로 이동`}
        className="app-menu-dock pointer-events-auto flex w-full max-w-lg items-center gap-3 rounded-[var(--app-radius-group)] py-2 pl-2.5 pr-4 text-left"
        onClick={() => {
          const profile = heading.current?.closest('.explore-profile');
          if (profile?.scrollTop) profile.scrollTop = 0;
          scrollLibraryToTop();
        }}>
        <span className="w-8 shrink-0 [&_img]:object-contain">
          <BookCover url={cover} identity={identity} title={title} large coverLoading="direct-with-proxy-fallback" />
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="grid grid-flow-col auto-cols-[minmax(0,max-content)] items-baseline justify-start gap-2">
            <span className="truncate text-sm font-semibold">{title}</span>
            {author && <span title={author} className="truncate text-xs opacity-75">{author}</span>}
          </span>
          {(platforms || keywords) && <span className="flex items-center gap-2 text-xs">
            {platforms && <span className="max-w-[55%] shrink-0 truncate font-medium">{platforms}</span>}
            {keywords && <span className="truncate opacity-75">{keywords}</span>}
          </span>}
        </span>
      </button>
    </div>
  );
}

export function BookDetail({ hiddenWorks, bookId, discovery, readBook, ownerKey, sharedDrive, onSharedDriveReconnect, books, progress, bookmarkProgress, catalogLoading, identityBlocked, saved, onToggleSaved, focusReview, catalog, rotationSeed, onOpenRelatedBook, onSearchCatalog }: {
  hiddenWorks?: ReadonlySet<string>;
  bookId: string;
  discovery?: DiscoveryBook;
  readBook?: ReadBook;
  ownerKey: OwnerKey;
  sharedDrive?: SharedDriveConnection;
  onSharedDriveReconnect?: () => void;
  books: Book[];
  progress: Record<string, UserProgress>;
  bookmarkProgress: Record<string, UserProgress>;
  catalogLoading: boolean;
  identityBlocked: boolean;
  saved: boolean;
  onToggleSaved?: () => void;
  focusReview: boolean;
  catalog: readonly DiscoveryBook[] | null;
  rotationSeed: number;
  onOpenRelatedBook: (book: DiscoveryBook) => void;
  onSearchCatalog: (query: string) => void;
}) {
  const relatedBookId = discovery?.id;
  const author = discovery?.author;
  const relatedCatalog = useDeferredValue(catalog, null);
  const groupedRelated = useMemo(
    () => (relatedCatalog ? getGroupedBookDiscovery(relatedCatalog) : null),
    [relatedCatalog],
  );
  const relatedRows = useMemo(() => {
    if (!groupedRelated || !relatedBookId) return null;
    const { books: groupedBooks, byId } = groupedRelated;
    const current = byId.get(relatedBookId);
    if (!current) return null;
    const related = getRelatedDiscoveryBooks(groupedBooks, current, rotationSeed);
    const material = getMaterialDiscoveryBooks(groupedBooks, current, related, rotationSeed);
    const visible = (book: DiscoveryBook) => !hiddenWorks?.has(book.id);
    return { related: related.filter(visible), material: { ...material, books: material.books.filter(visible) } };
  }, [groupedRelated, relatedBookId, rotationSeed, hiddenWorks]);
  const authorBooks = useMemo(() => {
    if (!relatedCatalog || !author) return [];
    return [...(getDiscoveryAuthorBooks(relatedCatalog, author) ?? [])].filter((book) => book.id !== relatedBookId)
      .sort((a, b) => (b.popularity ?? -1) - (a.popularity ?? -1) || a.title.localeCompare(b.title, 'ko'));
  }, [author, relatedCatalog, relatedBookId]);
  const detailTags = useMemo(() => {
    if (!discovery) return [];
    const tagSlots = groupedRelated?.tagSlots ?? (catalog ? getDiscoveryTagSlots(catalog) : undefined);
    const tagGraph = groupedRelated?.tagGraph ?? (catalog ? getDiscoveryTagGraph(catalog) : undefined);
    return getUnifiedDisplayTags(discovery.tags, discovery.aiSlots, tagSlots, tagGraph, { secondary: discovery.aiSecondary });
  }, [catalog, discovery, groupedRelated]);
  const lookupId = discovery?.id ?? bookId;
  const reviews = useMyPageWorkReview(ownerKey, !isGuestOwner(ownerKey) && Boolean(discovery) && !identityBlocked, lookupId);
  const [reviewChangeVersion, setReviewChangeVersion] = useState(0);
  const reviewSession = ownerRuntime.capture();
  const reviewActive = useRef(false);
  useEffect(() => {
    reviewActive.current = true;
    return () => { reviewActive.current = false; };
  }, []);
  const changeReview = (entry: MyPageReview | MyPageReviewDeletion) => {
    if (!reviewActive.current || reviewSession?.ownerKey !== ownerKey || !ownerRuntime.isCurrent(reviewSession)) return;
    // Cancel a pre-save response before replacing its data with the server ACK.
    const finish = reviews.cache.beginWrite(ownerKey);
    reviews.cache.update(reviewSession, (current) => applyReviewAcknowledgement(current, entry));
    finish?.();
    setReviewChangeVersion((value) => value + 1);
    void reviews.refresh();
  };
  const [lookup, setLookup] = useState<{ id: string; value: PublicBookMetadata | null }>();
  const [loading, setLoading] = useState(true);
  const [metadataFailed, setMetadataFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const history = useLocalReadingReportSessions(ownerKey, true, !isGuestOwner(ownerKey));
  const historyFailed = history?.error === true;
  const { data: published } = useMyPageReadingFiles(ownerKey, Boolean(history && !historyFailed));
  const archived = published?.history ?? null;
  const [historyLookup, setHistoryLookup] = useState<{
    titles: string;
    metadata: ReadonlyMap<string, PublicBookMetadata | null>;
    failed: ReadonlySet<string>;
    uncertainTitles?: ReadonlySet<string>;
  }>();
  const [historyRetry, retryHistoryMetadata] = useState(0);
  const reviewEditor = useRef<HTMLElement>(null);
  const reviewIndex = useMemo(() => indexReviewWorks(reviews.data?.reviews ?? []), [reviews.data]);
  const deletionIndex = useMemo(() => indexReviewWorks(reviews.data?.deletions ?? []), [reviews.data]);
  const readingInput = useMemo(() => ({
    ownerKey, books, progress, bookmarkProgress, archived,
    sessions: history?.sessions ?? [],
  }), [ownerKey, books, progress, bookmarkProgress, history, archived]);
  const historyTitles = useMemo(() => JSON.stringify(getWorkReadingTitles(readingInput).sort()), [readingInput]);

  const historyResult = historyLookup?.titles === historyTitles ? historyLookup : undefined;
  const historyMetadata = historyResult?.metadata;
  const platformKeys = useMemo(() => discovery
    ? discovery.platforms.map(({ id, url }) => platformWorkKey(id, url)) : readBook?.platformWorkKeys ?? [], [discovery, readBook]);
  const candidate = lookup?.id === lookupId ? lookup.value : null;
  const metadata = candidate && (platformKeys.length && candidate.platforms.length
    ? getPlatformWorkKeys(candidate).some((key) => platformKeys.includes(key))
    : candidate.titleKey === lookupId || readBook?.equivalentTitleKeys?.includes(candidate.titleKey)) ? candidate : null;

  const historyReady = history !== null || historyFailed;
  useEffect(() => {
    const titles: string[] = JSON.parse(historyTitles);
    if (!historyReady || !titles.length) return;
    const controller = new AbortController();
    const load = async () => {
      const cached = await readCachedReadBookMetadata(ownerKey, titles);
      if (controller.signal.aborted) return;
      const missing = titles.filter((title) => !cached.has(title));
      const { metadata, failed, uncertainTitles } = missing.length
        ? await loadReadBookMetadata(missing, { signal: controller.signal, cacheOwnerKey: ownerKey })
        : { metadata: new Map<string, PublicBookMetadata | null>(), failed: new Set<string>(), uncertainTitles: undefined };
      if (controller.signal.aborted) return;
      for (const [title, match] of cached) metadata.set(title, match.metadata);
      setHistoryLookup({ titles: historyTitles, metadata, failed, uncertainTitles });
    };
    void load();
    return () => controller.abort();
  }, [historyReady, historyTitles, historyRetry, ownerKey]);

  useEffect(() => {
    const controller = new AbortController();
    void loadReadBookMetadata([lookupId], { signal: controller.signal }).then(({ metadata: result, failed }) => {
      if (controller.signal.aborted) return;
      setLookup({ id: lookupId, value: result.get(lookupId) ?? null });
      setMetadataFailed(failed.has(lookupId));
      setLoading(false);
    });
    return () => controller.abort();
  }, [lookupId, retry]);

  const work = useMemo(() => ({
    id: lookupId,
    equivalentTitleKeys: discovery ? [] : [bookId, ...(readBook?.equivalentTitleKeys ?? []), ...(metadata ? [metadata.titleKey] : [])],
    platformWorkKeys: discovery ? platformKeys : [...new Set([...platformKeys, ...(metadata ? getPlatformWorkKeys(metadata) : [])])],
  }), [bookId, discovery, lookupId, metadata, platformKeys, readBook]);
  const review = resolveReviewWork(reviewIndex, work);
  const deletion = resolveReviewWork(deletionIndex, work);
  const reviewBlocked = identityBlocked || (!catalogLoading && !discovery) || review.blocked || (!review.entry && deletion.blocked);
  const personal = useMemo(() => buildPersonalBookReading({
    ...readingInput,
    titleKeys: [work.id, bookId, ...work.equivalentTitleKeys],
    platformWorkKeys: work.platformWorkKeys,
    metadataByTitle: historyMetadata,
    uncertainTitles: historyResult?.uncertainTitles,
    knownFileIds: readBook?.fileIds ?? [],
  }), [work, bookId, historyMetadata, historyResult, readingInput, readBook]);
  const completeHistory = history && !historyFailed && (historyTitles === '[]' || historyResult?.failed.size === 0);
  const reviewFileIds = completeHistory ? personal.reviewFileIds : null;
  const confirmedReading = useMemo(() => history?.rawHistoryComplete && reviewFileIds
    ? buildLocalReviewReading(history.sessions, ownerKey, reviewFileIds)
    : null, [history, ownerKey, reviewFileIds]);
  // A missing edition cannot make a comment edit overwrite a previously
  // confirmed reading total with the lower bound visible on this device.
  const previous = review.entry;
  const losesEvidence = personal.reviewHistoryPartial && confirmedReading && previous
    && (confirmedReading.totalMs < (previous.totalMs ?? 0)
      || confirmedReading.progressPercent < (previous.progressPercent ?? 0));
  const readingSnapshot = losesEvidence ? null : confirmedReading;
  const reviewPlatformKeys = [...new Set([...work.platformWorkKeys, ...(readBook?.platformWorkKeys ?? [])])];
  const titleHeading = useRef<HTMLHeadingElement>(null);
  const title = discovery?.title ?? metadata?.displayTitle ?? readBook?.title;
  const driveImport = useSharedDriveImport({ owner: ownerKey, drive: isGuestOwner(ownerKey) ? undefined : sharedDrive, title, onReconnect: onSharedDriveReconnect });
  useEffect(() => {
    const editor = reviewEditor.current;
    if (!focusReview || !title || !editor) return;
    editor.focus({ preventScroll: true });
    editor.scrollIntoView?.({ block: 'start', behavior: 'instant' });
  }, [focusReview, title]);
  const cover = discovery?.coverUrl ?? getPublicBookCoverCandidates(metadata)[0]?.coverUrl ?? readBook?.coverUrl ?? null;
  const platforms = new Map((discovery?.platforms ?? []).map(({ id, label, url }) => [
    platformWorkKey(id, url), { label, url, metrics: null as PublicBookMetadata['platforms'][number] | null },
  ]));
  for (const metrics of metadata?.platforms ?? []) {
    const { platform, label, url } = metrics;
    platforms.set(platformWorkKey(platform, url), { label, url, metrics });
  }
  const hasPersonal = personal.bookmarks.length > 0 || personal.hasRead;

  if (!title && (catalogLoading || loading)) return <p role="status" className="mypage-section text-sm opacity-70">도서 정보를 불러오는 중…</p>;
  if (!title) return (
    <section className="mypage-section space-y-3">
      <h2 className="text-lg font-semibold">도서 정보를 찾을 수 없습니다.</h2>
      {metadataFailed && <button type="button" onClick={() => { setLoading(true); setRetry((value) => value + 1); }} className="text-sm text-accent-500">다시 시도</button>}
    </section>
  );

  return (
    <div className="explore-detail">
      <PinnedBookSummary title={title} heading={titleHeading} cover={cover} identity={lookupId} author={author}
        platforms={[...new Set([...platforms.values()].map(item => item.label))].join(' · ')
          || (discovery?.aiOnly ? platformLabels[discovery.coverPlatform ?? 'general'] : '')}
        tags={detailTags} />
      <section className="mypage-section explore-profile" aria-label="도서 기본정보">
        <div className="flex items-start gap-4 sm:gap-6">
          <div className="profile-art w-20 shrink-0 sm:w-28"><BookCover backdrop zoomable url={cover} identity={lookupId} title={title} large coverLoading="direct-with-proxy-fallback" /></div>
          <div className="min-w-0 flex-1">
            <div className="profile-summary">
              <div className="profile-genre min-w-0 break-words text-xs font-semibold text-accent-500">{discovery?.aiOnly ? platformLabels[discovery.coverPlatform ?? 'general'] : discovery?.genre}</div>
              <h2 ref={titleHeading} className="break-words text-xl font-semibold leading-snug tracking-tight">{title}</h2>
              {author && <button type="button" onClick={() => onSearchCatalog(`@${author}`)}
                className="mt-1 block text-left break-words text-xs opacity-70 hover:text-accent-500 hover:underline hover:opacity-100">{author}</button>}
              <div className="profile-actions flex shrink-0 items-center gap-2.5">
                {personal.hasRead && <span role="img" aria-label="읽은 기록 있음" title="읽은 기록 있음" className="text-accent-500"><Check size={18} aria-hidden="true" /></span>}
                {driveImport.button}
                <button type="button" aria-label={`${title} 위시리스트 ${saved ? '제거' : '추가'}`} aria-pressed={saved}
                  disabled={!onToggleSaved || identityBlocked} onClick={onToggleSaved}
                  className={`flex size-10 items-center justify-center rounded-full transition-colors disabled:opacity-40 ${saved ? 'text-accent-500' : 'opacity-55 hover:opacity-100'}`}>
                  <Heart size={19} fill={saved ? 'currentColor' : 'none'} aria-hidden="true" />
                </button>
              </div>
            </div>
            {detailTags.length > 0 ? (
              <div className="profile-tags mt-3"><BookTags key={lookupId} tags={detailTags} onSearch={onSearchCatalog} /></div>
            ) : null}
            {discovery?.sourceCount != null && !metadata && <p className="mt-3 text-xs opacity-65">조회·다운로드 {discovery.sourceCount.toLocaleString('ko')}</p>}
          </div>
        </div>
        {platforms.size > 0 && (
          <ul aria-label="플랫폼 출처" className="mt-4 flex max-w-full items-stretch gap-3 overflow-x-auto overscroll-x-contain pb-1 sm:gap-4">
            {[...platforms].map(([key, { label, url, metrics }]) => (
              <li key={key} className="shrink-0 border-s border-current/15 ps-3 whitespace-nowrap first:border-s-0 first:ps-0 sm:ps-4">
                <a href={url} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-8 items-center gap-1 text-sm font-semibold text-accent-500">{label}<ArrowUpRight aria-hidden="true" size={13} /></a>
                {metrics && <div className="flex gap-x-1.5 text-xs leading-snug opacity-65">
                  {metrics.viewCount !== null && <span>{metrics.viewCount.toLocaleString('ko')} 조회</span>}
                  {metrics.downloadCount !== null && <span>{metrics.downloadCount.toLocaleString('ko')} 다운로드</span>}
                  {metrics.rating !== null && <span>평점 {metrics.rating.toLocaleString('ko')}</span>}
                </div>}
              </li>
            ))}
          </ul>
        )}
        <BookReviewEditor key={work.id} ownerKey={ownerKey} workId={work.id} platformWorkKeys={reviewPlatformKeys} fileIds={losesEvidence ? [] : reviewFileIds ?? []}
          readingSnapshot={readingSnapshot} readingHistoryPartial={personal.reviewHistoryPartial} review={review.entry} deletion={deletion.entry} blocked={reviewBlocked}
          ready={reviews.ready} loadingHistory={catalogLoading || (!history && !historyFailed)}
          error={reviews.error} refresh={reviews.refresh} change={changeReview} editorRef={reviewEditor} />
        {driveImport.panel}
      </section>
      <div className="explore-content explore-sections min-w-0">
      {discovery?.synopsis && <BookSynopsis key={`${discovery.synopsis.workId}:${discovery.synopsis.shard}`} reference={discovery.synopsis} platformKeys={platformKeys} />}
      {hasPersonal && (
        <section className="mypage-section summary-panel" aria-label="내 독서 기록">
          <h2 className="explore-subheading">내 독서 기록</h2>
          {personal.hasRead && (
            <dl className="mt-3 flex items-start gap-8 text-sm sm:gap-10">
              <div><dt className="text-xs opacity-65">{history?.recentOnly && !archived ? '확인된 독서 시간' : '읽은 시간'}</dt><dd className="mt-1 font-medium">{formatReadingDuration(personal.totalMs)}</dd></div>
              <div className="text-right"><dt className="text-xs opacity-65">진행도</dt><dd className="mt-1 font-medium tabular-nums">{formatPercent(personal.progressPercent)}</dd></div>
            </dl>
          )}
          {personal.bookmarks.length > 0 && (
            <details className="group/bookmarks mt-2">
              <summary className="flex min-h-10 cursor-pointer list-none items-center gap-1 rounded-sm text-xs opacity-65 hover:opacity-100 focus-visible:outline-2 focus-visible:outline-accent-500 [&::-webkit-details-marker]:hidden">
                책갈피 <ChevronDown size={14} aria-hidden="true" className="group-open/bookmarks:rotate-180" />
              </summary>
              <ul className="mypage-divided-list">
                {personal.bookmarks.map(({ id, name, progressPercent }) => <li key={id} className="flex items-start gap-2 text-sm"><BookmarkIcon size={14} className="mt-0.5 shrink-0 text-accent-500" /><span className="min-w-0 flex-1 break-words">{name || '책갈피'}</span>{progressPercent !== undefined && <span className="shrink-0 text-xs tabular-nums opacity-65">{formatPercent(progressPercent)}</span>}</li>)}
              </ul>
            </details>
          )}
        </section>
      )}
      {Boolean(historyResult?.failed.size) && <p role="status" className="text-sm opacity-65">일부 독서 기록을 연결하지 못했습니다. <button type="button" className="text-accent-500" onClick={() => retryHistoryMetadata((value) => value + 1)}>기록 다시 연결</button></p>}
      {historyFailed && <p role="status" className="text-sm opacity-65">내 독서 기록을 불러오지 못했습니다.</p>}
      {author && authorBooks.length > 0 && <DashboardBookRow title={`${author} 작가의 도서`} books={authorBooks} onOpenBook={onOpenRelatedBook}
        coverLoading="direct-with-proxy-fallback" />}
      {relatedRows && relatedRows.related.length > 0 && <DashboardBookRow title="연관 도서" books={relatedRows.related} onOpenBook={onOpenRelatedBook}
        coverLoading="direct-with-proxy-fallback" />}
      {relatedRows && relatedRows.material.books.length > 0 && <DashboardBookRow
        title={`${relatedRows.material.labels.join(', ')} 소재 작품`} books={relatedRows.material.books} onOpenBook={onOpenRelatedBook}
        coverLoading="direct-with-proxy-fallback" />}
      <CommunityReviews key={`${lookupId}:${reviewChangeVersion}`} workId={lookupId} />
      </div>
    </div>
  );
}
