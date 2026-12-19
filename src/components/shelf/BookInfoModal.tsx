'use client';

import { originalCover, ZoomableCover } from '../ZoomableCover';
import { getPublicBookCoverCandidates } from '../../lib/publicBookMetadataSchema';
import { BookTags } from '../BookTags';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import Image from 'next/image';
import { toCanvas } from 'html-to-image';
import { BookOpen, Clipboard, ExternalLink, ImageDown, RefreshCw, Trash2 } from 'lucide-react';
import type { Book, UserProgress } from '../../types';
import type { OwnerKey } from '../../lib/ownerIdentity';
import { useBodyScrollLock } from '../../hooks/useBodyScrollLock';
import { getLocalReadingSessionsForFileTotals } from '../../lib/localReadingStatistics';
import { getReadingFileTime } from '../../lib/readingStatisticsRollup';
import { useMyPageReadingFiles } from '../../hooks/useMyPageList';
import { subscribeReadingStatisticsChanges } from '../../lib/readingStatisticsWake';
import {
  getBookFormatLabel,
  canRequestPublicBookMetadata,
  getDisplayBookTitle,
  getProgressTime,
  getShelfDisplayTags,
  getVisibleBookInfoCatalogTags,
  type ShelfTheme,
} from './bookUtils';
import {
  loadPublicBookMetadata,
  requestPublicBookMetadataRefresh,
  type PublicBookMetadata,
  type PublicBookPlatformMetadata,
} from '../../lib/publicBookMetadata';
import type { PublicBookCatalogBook } from '../../lib/publicBookCatalog';
import type { PublicBookCatalogLoadState } from '../../hooks/usePublicBookCatalog';
import { useShelfBookCover } from './useShelfBookCovers';
import { GeneratedBookCover } from './GeneratedBookCover';
import { MenuSheetHeader } from '../MenuSheetHeader';

import type { EditionSource } from '../../lib/editionTransfer';

type Props = {
  editions?: EditionSource[];
  onEdition?: (source: EditionSource) => void;
  book: Book;
  ownerKey: OwnerKey;
  progress?: UserProgress;
  isDownloaded: boolean;
  isOfflineMode: boolean;
  theme: ShelfTheme;
  themeBackgroundColor?: string;
  catalog?: PublicBookCatalogBook;
  catalogState?: PublicBookCatalogLoadState;
  isDeleting?: boolean;
  showManagementActions?: boolean;
  onOpen?: (book: Book) => void;
  onDelete?: () => Promise<void>;
  onDeleteLocalCopy?: () => Promise<void>;
  onCatalogRefresh?: () => void;
  onClose: () => void;
};

const formatBookSize = (size: Book['size']) => {
  const bytes = typeof size === 'string' ? Number(size) : size;
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) return '알 수 없음';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024)).toLocaleString('ko-KR')}KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)}MB`;
};

const formatLastRead = (lastRead: UserProgress['lastRead'] | undefined) => {
  const time = getProgressTime(lastRead);
  if (!time) return '아직 읽지 않음';
  return new Intl.DateTimeFormat('ko-KR', {
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(time);
};

const formatBookReadingTime = (durationMs: number | null) => {
  if (durationMs === null || durationMs <= 0) return '';
  const totalMinutes = Math.max(0, Math.floor(durationMs / 60_000));
  return `${Math.floor(totalMinutes / 60)}시간 ${totalMinutes % 60}분`;
};

const getBookProofFileName = (name: string) => {
  const title = getDisplayBookTitle(name)
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80) || '도서';
  const date = new Date().toISOString().slice(0, 10);
  return `독서인증_${title}_${date}.png`;
};

export const BookInfoModal: React.FC<Props> = ({
  book,
  ownerKey,
  progress,
  isDownloaded,
  isOfflineMode,
  theme,
  themeBackgroundColor,
  catalog,
  catalogState = 'ready',
  isDeleting = false,
  showManagementActions = true,
  onOpen,
  editions,
  onEdition,
  onDelete,
  onDeleteLocalCopy,
  onCatalogRefresh,
  onClose,
}) => {
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const [captureFeedback, setCaptureFeedback] = useState('');
  const [deleteFeedback, setDeleteFeedback] = useState('');
  const [metadata, setMetadata] = useState<PublicBookMetadata | null>(null);
  const [metadataState, setMetadataState] = useState<'loading' | 'ready' | 'missing' | 'error'>('loading');
  const [requestState, setRequestState] = useState<'idle' | 'requesting' | 'ready' | 'not-found' | 'ambiguous' | 'busy' | 'quota' | 'offline' | 'login-required' | 'error'>('idle');
  const [readingTimeMs, setReadingTimeMs] = useState<number | null>(null);
  const { data: published } = useMyPageReadingFiles(ownerKey, true);
  const archived = published?.history;
  const coverUrl = useShelfBookCover(book);
  const dialogRef = useRef<HTMLElement>(null);
  const captureRef = useRef<HTMLDivElement>(null);
  const metadataRequestSequenceRef = useRef(0);
  useBodyScrollLock();

  useEffect(() => {
    let active = true;
    void loadPublicBookMetadata(book.name).then((value) => {
      if (!active) return;
      setMetadata(value);
      setMetadataState(value ? 'ready' : 'missing');
    }).catch((error) => {
      if (!active) return;
      console.warn('[BookInfo] metadata lookup failed:', error);
      setMetadataState('error');
    });
    return () => { active = false; };
  }, [book.name]);

  useEffect(() => {
    let active = true;
    const reload = async () => {
      try {
        const sessions = await getLocalReadingSessionsForFileTotals(ownerKey, archived);
        if (!active) return;
        const totalMs = getReadingFileTime(sessions, book.id, archived);
        setReadingTimeMs(totalMs > 0 ? totalMs : null);
      } catch (error) {
        if (!active) return;
        console.warn('[BookInfo] reading statistics lookup failed:', error);
        setReadingTimeMs(null);
      }
    };
    void reload();
    const unsubscribe = subscribeReadingStatisticsChanges(ownerKey, () => {
      void reload();
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [archived, book.id, ownerKey]);

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const frame = window.requestAnimationFrame(() => dialogRef.current?.focus());
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || isDeleting || dialogRef.current?.querySelector('dialog[open]')) return;
      event.preventDefault();
      if (confirmingDelete) setConfirmingDelete(false);
      else onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener('keydown', handleKeyDown);
      previous?.focus();
    };
  }, [confirmingDelete, isDeleting, onClose]);

  const localOnly = book.source === 'local' && !book.detachedDriveCopy;
  const canDeleteLocalCopy = isDownloaded && !!onDeleteLocalCopy;
  const canDeleteAll = localOnly || (!isOfflineMode && !book.detachedDriveCopy);
  const deleteDescription = localOnly
    ? '다시 읽으려면 원본 파일이 필요합니다. 로컬 삭제는 진행률·책갈피·주석을 남기고, 영구 삭제는 이 기록도 지웁니다.'
    : !canDeleteAll
      ? '이 기기에 저장된 파일만 삭제합니다. Drive 원본과 진행률·책갈피·주석은 지우지 않습니다. 다시 읽으려면 원본이 필요합니다.'
      : canDeleteLocalCopy
        ? '로컬 삭제는 기기 파일만 지웁니다. 전체 삭제는 Google Drive 원본과 기기 파일, 진행률·책갈피·주석을 함께 지웁니다.'
        : 'Google Drive 원본과 진행률·책갈피·주석을 삭제합니다.';
  const progressPercent = Math.min(100, Math.max(0, progress?.progressPercent ?? 0));
  const readingTime = formatBookReadingTime(readingTimeMs);
  const displayTags = getShelfDisplayTags(catalog);
  const visibleCatalogTags = getVisibleBookInfoCatalogTags(catalog);
  const hasRawCatalogTags = visibleCatalogTags.length > 0;
  const canRequestMetadata = canRequestPublicBookMetadata(
    catalog,
    catalogState,
    metadata,
    metadataState,
  );
  const requestMetadata = useCallback(async () => {
    const sequence = ++metadataRequestSequenceRef.current;
    if (!navigator.onLine) {
      setRequestState('offline');
      return;
    }
    setRequestState('requesting');
    try {
      const result = await requestPublicBookMetadataRefresh(book.name);
      if (sequence !== metadataRequestSequenceRef.current) return;
      if (result.metadata) {
        setMetadata(result.metadata);
        setMetadataState('ready');
      }
      if (result.status === 'ready') {
        setRequestState('ready');
        onCatalogRefresh?.();
      } else if (result.status === 'ambiguous') setRequestState('ambiguous');
      else if (result.status === 'not-found') setRequestState('not-found');
      else if (result.status === 'busy') setRequestState('busy');
      else if (result.status === 'quota' || result.status === 'cooldown') setRequestState('quota');
      else setRequestState('error');
    } catch (error) {
      if (sequence !== metadataRequestSequenceRef.current) return;
      setRequestState(error instanceof Error && error.message === 'login-required' ? 'login-required' : 'error');
    }
  }, [book.name, onCatalogRefresh]);

  useEffect(() => () => {
    metadataRequestSequenceRef.current += 1;
  }, [book.name]);
  const formatMetric = (value: number | null) => value === null
    ? null
    : new Intl.NumberFormat('ko-KR', { notation: 'compact', maximumFractionDigits: 1 }).format(value);
  const platformMetrics = (platform: PublicBookPlatformMetadata) => [
    platform.viewCount !== null && `조회 ${formatMetric(platform.viewCount)}`,
    platform.downloadCount !== null && `다운로드 ${formatMetric(platform.downloadCount)}`,
    platform.interestCount !== null && `관심 ${formatMetric(platform.interestCount)}`,
    platform.recommendCount !== null && `추천 ${formatMetric(platform.recommendCount)}`,
    platform.rating !== null && `평점 ${platform.rating.toFixed(1)}`,
    platform.ratingCount !== null && `평가 ${formatMetric(platform.ratingCount)}`,
  ].filter(Boolean).slice(0, 2).join(' · ');

  const createReadingProofBlob = useCallback(async () => {
    const source = captureRef.current;
    if (!source) throw new Error('Reading proof source is unavailable');
    let captureNode: HTMLElement | null = null;
    try {
      await document.fonts?.ready;
      captureNode = source.cloneNode(true) as HTMLElement;
      // Header controls are UI, not part of the reading proof image.
      captureNode.querySelector('[data-book-info-actions]')?.remove();
      captureNode.querySelector('[data-edition-actions]')?.remove();
      const cover = source.querySelector<HTMLImageElement>('[data-book-info-cover]');
      const coverFrame = captureNode.querySelector<HTMLElement>('[data-book-info-cover-frame]');
      if (cover && coverFrame) {
        await cover.decode();
        // WebKit can drop an image from a foreignObject snapshot even when the
        // live image decoded. Draw the cached cover directly after rasterizing.
        coverFrame.querySelector('[data-book-info-cover]')?.remove();
      }
      const sourceStyle = getComputedStyle(source);
      const dialogStyle = dialogRef.current ? getComputedStyle(dialogRef.current) : sourceStyle;
      const captureBackgroundColor = sourceStyle.getPropertyValue('--viewer-theme-bg').trim()
        || dialogStyle.backgroundColor;
      for (let index = 0; index < sourceStyle.length; index += 1) {
        const property = sourceStyle.item(index);
        if (property.startsWith('--')) {
          captureNode.style.setProperty(property, sourceStyle.getPropertyValue(property));
        }
      }
      Object.assign(captureNode.style, {
        position: 'fixed',
        left: '0',
        top: '0',
        width: `${Math.ceil(source.getBoundingClientRect().width)}px`,
        maxHeight: 'none',
        height: 'auto',
        overflow: 'hidden',
        flex: 'none',
        pointerEvents: 'none',
        zIndex: '-2147483647',
        border: dialogStyle.border,
        borderRadius: dialogStyle.borderRadius,
        boxShadow: dialogStyle.boxShadow,
        backgroundColor: captureBackgroundColor,
      });
      const scrollBody = captureNode.querySelector<HTMLElement>('[data-book-info-scroll-body="true"]');
      if (scrollBody) Object.assign(scrollBody.style, {
        maxHeight: 'none',
        height: 'auto',
        overflow: 'visible',
      });
      document.body.appendChild(captureNode);
      await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));
      const captureRect = captureNode.getBoundingClientRect();
      if (captureRect.width < 1 || captureRect.height < 1) {
        throw new Error('Reading proof capture has no renderable area');
      }
      const canvas = await toCanvas(captureNode, {
        cacheBust: false,
        pixelRatio: Math.min(2, Math.max(1, window.devicePixelRatio || 1)),
        backgroundColor: captureBackgroundColor,
      });
      if (cover && coverFrame) {
        const frame = coverFrame.getBoundingClientRect();
        const context = canvas.getContext('2d')!;
        const scaleX = canvas.width / captureNode.offsetWidth;
        const scaleY = canvas.height / captureNode.offsetHeight;
        const cropScale = Math.max(frame.width / cover.naturalWidth, frame.height / cover.naturalHeight);
        const cropWidth = frame.width / cropScale;
        const cropHeight = frame.height / cropScale;
        context.drawImage(cover,
          (cover.naturalWidth - cropWidth) / 2, (cover.naturalHeight - cropHeight) / 2, cropWidth, cropHeight,
          (frame.left - captureRect.left) * scaleX, (frame.top - captureRect.top) * scaleY,
          frame.width * scaleX, frame.height * scaleY);
      }
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
      if (!blob || blob.size === 0) throw new Error('Reading proof PNG is empty');
      return blob;
    } finally {
      captureNode?.remove();
    }
  }, []);

  const downloadReadingProof = useCallback(async () => {
    if (capturing) return;
    setCapturing(true);
    setCaptureFeedback('이미지 생성 중…');
    try {
      const blob = await createReadingProofBlob();
      const objectUrl = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = objectUrl;
      link.download = getBookProofFileName(book.name);
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
      setCaptureFeedback('독서 인증 이미지를 다운로드했습니다.');
    } catch (error) {
      console.error('[BookInfo] reading proof download failed:', error);
      setCaptureFeedback('이미지를 만들지 못했습니다. 다시 시도해 주세요.');
    } finally {
      setCapturing(false);
    }
  }, [book.name, capturing, createReadingProofBlob]);

  const copyReadingProof = useCallback(async () => {
    if (capturing) return;
    if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') {
      setCaptureFeedback('이 브라우저는 이미지 클립보드 저장을 지원하지 않습니다.');
      return;
    }
    setCapturing(true);
    setCaptureFeedback('이미지 생성 중…');
    try {
      // Pass the pending PNG to ClipboardItem immediately so browsers that
      // enforce transient user activation keep the clipboard write authorized.
      const blobPromise = createReadingProofBlob();
      await navigator.clipboard.write([
        new ClipboardItem({ 'image/png': blobPromise }),
      ]);
      setCaptureFeedback('독서 인증 이미지를 클립보드에 저장했습니다.');
    } catch (error) {
      console.error('[BookInfo] reading proof clipboard copy failed:', error);
      setCaptureFeedback('이미지를 클립보드에 저장하지 못했습니다.');
    } finally {
      setCapturing(false);
    }
  }, [capturing, createReadingProofBlob]);

  const deleteLocalCopy = useCallback(async () => {
    if (!onDeleteLocalCopy || isDeleting) return;
    setDeleteFeedback('');
    try {
      await onDeleteLocalCopy();
      setConfirmingDelete(false);
    } catch (error) {
      console.error('[BookInfo] local copy deletion failed:', error);
      setDeleteFeedback('로컬 사본을 삭제하지 못했습니다. 다시 시도해 주세요.');
    }
  }, [isDeleting, onDeleteLocalCopy]);

  return (
    <div
      data-menu-sheet-backdrop="true"
      className="app-menu-sheet-backdrop fixed inset-0 z-[180] flex items-center justify-center bg-black/65 p-2 backdrop-blur-sm sm:p-5"
      onClick={() => { if (!isDeleting) onClose(); }}
    >
      <section
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="book-info-title"
        tabIndex={-1}
        data-book-info-modal="true"
        data-menu-sheet="true"
        data-book-info-id={book.id}
        onClick={(event) => event.stopPropagation()}
        className={`app-panel-radius app-menu-sheet flex max-h-[78dvh] w-[90vw] app-dialog-content min-w-0 select-text flex-col overflow-hidden border ${theme.border} ${theme.bg} ${theme.text} shadow-2xl outline-none focus:outline-none sm:max-h-[82dvh]`}
      >
        <div
          ref={captureRef}
          data-book-info-capture-root="true"
          className={`app-menu-sheet-content flex min-h-0 flex-1 flex-col overflow-hidden ${theme.text}`}
        >
          <MenuSheetHeader kind="book-info" title="도서 정보" titleId="book-info-title" onClose={onClose} closeDisabled={isDeleting} borderClass={theme.border} secondaryClass={theme.secondary}
            trailing={(
          <div data-book-info-actions="true" className="flex items-center gap-1">
            {showManagementActions && (
              <button
                type="button"
                data-book-info-open="true"
                onClick={() => onOpen?.(book)}
                disabled={isDeleting}
                aria-label="읽기"
                title="읽기"
                className="app-menu-header-action"
              >
                <BookOpen size={16} />
              </button>
            )}
            <button
              type="button"
              data-book-info-copy-image="true"
              onClick={() => void copyReadingProof()}
              disabled={capturing || isDeleting}
              aria-label={capturing ? '독서 인증 이미지 생성 중' : '독서 인증 이미지 클립보드에 저장'}
              title="독서 인증 이미지 클립보드에 저장"
              className="app-menu-header-action"
            >
              <Clipboard size={16} className={capturing ? 'animate-pulse' : undefined} />
            </button>
            <button
              type="button"
              data-book-info-capture="true"
              onClick={() => void downloadReadingProof()}
              disabled={capturing || isDeleting}
              aria-label={capturing ? '독서 인증 이미지 생성 중' : '독서 인증 이미지 다운로드'}
              title="독서 인증 이미지 다운로드"
              className="app-menu-header-action"
            >
              <ImageDown size={16} className={capturing ? 'animate-pulse' : undefined} />
            </button>
            {showManagementActions && (
              <button
                type="button"
                data-book-info-request-delete="true"
                onClick={() => setConfirmingDelete(true)}
                aria-label={`${getDisplayBookTitle(book.name)} 삭제`}
                title="도서 삭제"
                disabled={isDeleting}
                className="app-menu-header-action text-red-400"
              >
                <Trash2 size={16} />
              </button>
            )}
          </div>
            )} />

          <div data-book-info-scroll-body="true" className="min-h-0 overflow-y-auto overscroll-contain px-4 pb-5 pt-3 sm:px-6 sm:pb-6">
            <div data-book-info-title-layout="true" className="flex min-w-0 items-start gap-4">
              <div
                data-book-info-cover-frame="true"
                className="relative h-28 w-[4.5rem] shrink-0 overflow-hidden sm:h-32 sm:w-[5.25rem]"
              >
                {coverUrl ? (
                  <ZoomableCover src={coverUrl} title={getDisplayBookTitle(book.name)}
                    original={originalCover(getPublicBookCoverCandidates(metadata)[0]?.coverUrl ?? null, true)}>
                    <Image
                      data-book-info-cover="true"
                      src={coverUrl}
                      alt=""
                      fill
                      sizes="(min-width: 640px) 84px, 72px"
                      unoptimized
                      className="object-cover"
                    />
                  </ZoomableCover>
                ) : (
                  <GeneratedBookCover
                    identity={book.id}
                    title={getDisplayBookTitle(book.name)}
                    variant="info"
                    surroundingBackgroundColor={themeBackgroundColor}
                  />
                )}
              </div>
              <div
                data-book-info-title-meta-column="true"
                className="flex min-h-28 min-w-0 flex-1 flex-col pt-0.5 sm:min-h-32"
              >
                <h3 className="break-words text-lg font-black leading-snug sm:text-xl">
                  {getDisplayBookTitle(book.name)}
                </h3>
                <p className="app-menu-secondary mt-1 break-all text-xs leading-relaxed">{book.name}</p>

                <div className="mt-auto pt-3">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-2 text-xs">
                    <span className="app-menu-secondary">읽기 진행률</span>
                    <strong className="text-base font-bold tabular-nums">{progressPercent.toFixed(1)}%</strong>
                  </div>
                  <div aria-hidden="true" className="mt-1 h-1 overflow-hidden rounded-full bg-current/15">
                    <div className="h-full rounded-full bg-accent-500" style={{ width: `${progressPercent}%` }} />
                  </div>
                  {readingTime && (
                    <p className="mt-2 flex flex-wrap gap-x-2 text-xs">
                      <span className="app-menu-secondary">읽은 시간</span>
                      <span data-book-info-value="reading-time" className="font-semibold">{readingTime}</span>
                    </p>
                  )}
                </div>
              </div>
            </div>

            {!!editions?.length && onEdition && (
              <section data-edition-actions className="mt-4 space-y-2">
                <h4 className="text-sm font-bold">읽기 위치 가져오기</h4>
                {editions.map(source => (
                  <button key={source.key} type="button" disabled={isDeleting || capturing}
                    className="flex min-h-11 w-full items-center justify-between gap-2 rounded-xl bg-current/5 px-3 py-2 text-left text-xs hover:bg-current/10"
                    onClick={() => onEdition(source)}>
                    <span className="break-all">{source.book.name}</span>
                    <span className="shrink-0 font-semibold text-accent-500">{source.position.progressPercent.toFixed(1)}% 가져오기</span>
                  </button>
                ))}
              </section>
            )}
            <div className="mt-5 space-y-1 text-xs leading-relaxed">
              <p className="flex flex-wrap items-baseline gap-x-2 font-medium">
                <span><span className="sr-only">파일 형식 </span>{getBookFormatLabel(book)}</span>
                <span aria-hidden="true">·</span>
                <span><span className="sr-only">파일 크기 </span>{formatBookSize(book.size)}</span>
                <span aria-hidden="true">·</span>
                <span>{isDownloaded ? '기기 저장됨' : '클라우드 전용'}</span>
              </p>
              <p className="flex flex-wrap gap-x-2">
                <span className="app-menu-secondary">최근 독서</span>
                <span>{formatLastRead(progress?.lastRead)}</span>
              </p>
            </div>

            <section
              data-book-metadata-summary="true"
              className={`mt-4 border-t ${theme.border} pt-4`}
              aria-labelledby="book-platform-metadata-title"
            >
              <div className="flex items-center justify-between gap-2">
                <h4 id="book-platform-metadata-title" className="text-sm font-bold sm:text-base">작품 정보</h4>
                {metadata && (
                  <span className="app-menu-secondary text-xs">
                    {new Date(metadata.publishedAt).toLocaleDateString('ko-KR')} 갱신
                  </span>
                )}
              </div>
              {metadataState === 'loading' ? (
                <p role="status" className="app-menu-secondary py-2 text-xs">플랫폼 정보를 확인하는 중…</p>
              ) : metadataState === 'ready' && metadata ? (
                <div data-book-platform-metadata="true" className="mt-2 grid gap-1.5">
                  {!metadata.platforms.length && <span className="text-sm">일반도서</span>}
                  {metadata.platforms.map((platform) => (
                    <a
                      key={platform.platform}
                      href={platform.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex min-w-0 items-center gap-3 rounded-lg bg-current/5 px-3 py-2.5 hover:bg-current/10"
                    >
                      <span className="min-w-0 flex-1">
                        <strong className="block break-words text-sm font-bold">
                          {platform.label}
                        </strong>
                        <small data-book-info-platform-title={platform.platform} className="app-menu-secondary mt-0.5 block break-words text-xs">
                          {platform.title}
                        </small>
                        <span data-book-info-platform-metrics={platform.platform} className="mt-1 block text-xs font-semibold empty:hidden">
                          {platformMetrics(platform)}
                        </span>
                      </span>
                      <ExternalLink size={16} className="shrink-0" />
                    </a>
                  ))}
                </div>
              ) : (
                <p className="app-menu-secondary py-2 text-xs">
                  {metadataState === 'error' ? '플랫폼 정보를 불러오지 못했습니다.' : '연결된 플랫폼 정보가 없습니다.'}
                </p>
              )}

              <div
                data-book-catalog-tags="true"
                className="mt-3"
                aria-label="장르 및 태그"
              >
                {catalogState === 'loading' && !catalog ? (
                  <p role="status" className="app-menu-secondary py-2 text-xs">장르·태그를 불러오는 중…</p>
                ) : (
                  <>
                    {catalog && (catalog.genreLabel || displayTags.length > 0) && (
                    <div className="flex flex-wrap gap-x-2.5 gap-y-1 text-xs leading-relaxed">
                      {catalog.genreLabel && (
                        <span className="app-menu-secondary font-semibold">
                          {catalog.genreLabel}
                        </span>
                      )}
                      <BookTags key={book.id} tags={displayTags} />
                    </div>
                    )}
                    {!hasRawCatalogTags && (displayTags.length === 0 || canRequestMetadata || (requestState !== 'idle' && requestState !== 'ready')) && (
                    <div className="flex items-center justify-between gap-3">
                      <p role="status" className="app-menu-secondary text-xs">
                        {requestState === 'requesting' && '플랫폼에서 메타데이터를 확인하는 중…'}
                        {requestState === 'ready' && '메타데이터를 반영했습니다.'}
                        {requestState === 'not-found' && '공개 검색에서 찾지 못함 · 성인 인증 작품일 수 있음'}
                        {requestState === 'ambiguous' && '동일 제목 작품이 여러 개라 자동 반영하지 않았습니다.'}
                        {requestState === 'busy' && '같은 작품을 확인 중입니다. 잠시 뒤 다시 시도해 주세요.'}
                        {requestState === 'quota' && '요청 간격 또는 오늘의 요청 한도에 도달했습니다.'}
                        {requestState === 'offline' && '온라인 상태에서 요청할 수 있습니다.'}
                        {requestState === 'login-required' && '로그인 후 요청할 수 있습니다.'}
                        {requestState === 'error' && '요청하지 못했습니다. 잠시 뒤 다시 시도해 주세요.'}
                        {requestState === 'idle' && (displayTags.length > 0 ? '등록된 플랫폼 태그가 없습니다.' : '등록된 태그가 없습니다.')}
                      </p>
                      {canRequestMetadata && (
                        <button
                          type="button"
                          data-book-metadata-request="true"
                          disabled={requestState === 'requesting'}
                          onClick={() => void requestMetadata()}
                          className="inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-xl bg-accent-500/12 px-3 text-xs font-semibold disabled:opacity-45"
                        >
                          <RefreshCw size={12} className={requestState === 'requesting' ? 'animate-spin' : ''} />
                          {requestState === 'requesting' ? '확인 중' : '메타데이터 요청'}
                        </button>
                      )}
                    </div>
                    )}
                  </>
                )}
              </div>
            </section>
          </div>
        </div>

        {captureFeedback && (
          <footer data-book-info-feedback="true" className={`app-menu-sheet-footer shrink-0 border-t ${theme.border} px-3 py-2 sm:px-4`}>
            <p data-book-info-capture-status="true" role="status" className="mb-1.5 text-center text-xs font-semibold">
              {captureFeedback}
            </p>
          </footer>
        )}
      </section>

      {confirmingDelete && showManagementActions && (
        <div
          data-menu-sheet-backdrop="true"
          className="app-menu-sheet-backdrop fixed inset-0 z-[190] flex items-center justify-center bg-black/65 p-4 backdrop-blur-sm"
          onClick={(event) => {
            event.stopPropagation();
            if (!isDeleting) setConfirmingDelete(false);
          }}
        >
          <section
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="book-info-delete-title"
            data-book-info-delete-confirmation="true"
            data-menu-sheet="true"
            onClick={(event) => event.stopPropagation()}
            className={`app-panel-radius app-menu-sheet w-full app-dialog-compact border ${theme.border} ${theme.bg} ${theme.text} p-4 shadow-2xl outline-none`}
          >
            <div className={`app-menu-sheet-section rounded-2xl border ${theme.border} p-4`}>
              <h3 id="book-info-delete-title" className="text-base font-black">이 도서를 삭제하시겠습니까?</h3>
              <p className="mt-2 text-xs leading-5 opacity-65">
                {deleteDescription}
              </p>
              {deleteFeedback && (
                <p role="status" className="mt-2 text-xs font-bold text-red-400">{deleteFeedback}</p>
              )}
            </div>
            <div className="mt-4 grid gap-1.5">
              {canDeleteLocalCopy && (
                <button
                  type="button"
                  data-book-info-delete-local="true"
                  onClick={() => void deleteLocalCopy()}
                  disabled={isDeleting}
                  className={`app-menu-sheet-action min-h-11 rounded-xl border ${theme.border} text-xs font-bold disabled:opacity-40`}
                >
                  {isDeleting ? '삭제 중…' : '로컬 삭제'}
                </button>
              )}
              {canDeleteAll && <button
                type="button"
                data-book-info-confirm-delete="true"
                onClick={() => void onDelete?.()}
                disabled={isDeleting}
                className="app-menu-sheet-action app-menu-dialog-danger min-h-11 rounded-xl border px-4 text-xs font-bold disabled:opacity-50"
              >
                {isDeleting ? '삭제 중…' : localOnly ? '영구 삭제' : '전체 삭제'}
              </button>}
              <button
                type="button"
                onClick={() => setConfirmingDelete(false)}
                disabled={isDeleting}
                className={`app-menu-sheet-action min-h-11 rounded-xl border ${theme.border} text-xs font-bold disabled:opacity-35`}
              >
                취소
              </button>
            </div>
          </section>
        </div>
      )}
    </div>
  );
};
