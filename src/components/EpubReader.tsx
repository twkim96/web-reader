// src/components/EpubReader.tsx
'use client';

import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { getReaderVerticalPadding } from '../lib/readerSpacing';
import {
  Book,
  Bookmark,
  RemoteProgressAdoptionResult,
  RemoteProgressUpdate,
  SaveProgressOptions,
  UserProgress,
  ViewerSettings,
} from '../types';
import {
  DEFAULT_LEFT_RIGHT_TAP_PERCENT,
  DEFAULT_TOP_BOTTOM_TAP_PERCENT,
  getEffectiveNavigationMode,
  getReaderKeyboardAction,
  getReaderTapAction,
} from '../lib/readerNavigation';
import { isSelectionRelocateReason } from '../lib/readerTextSelection';
import { isReaderTtsNavigationReason } from '../lib/readerTts';
import { ACCENT_PALETTE } from '../lib/constants';
import { getThemeAccentColor, getThemeClasses, getThemeColors, getThemeCssVariables, getThemeTextureCss } from '../lib/themeUtils';
import { SettingsModal } from './SettingsModal';
import { ThemeModal } from './ThemeModal';
import { BookmarkModal } from './BookmarkModal';
import { TocModal } from './TocModal';
import { EpubSearchModal } from './EpubSearchModal';
import { JumpDialog } from './reader/JumpDialog';
import { ProgressJumpConfirmDialog } from './reader/ProgressJumpConfirmDialog';
import { SyncRecoveryNotice } from './reader/SyncRecoveryNotice';
import { ReaderStatusBar } from './reader/ReaderStatusBar';
import { ReaderToolbar } from './reader/ReaderToolbar';
import { SyncConflictDialog } from './reader/SyncConflictDialog';
import { TextSelectionMenu } from './reader/TextSelectionMenu';
import { HighlightActionMenu } from './reader/HighlightActionMenu';
import { AnnotationNoteDialog } from './reader/AnnotationNoteDialog';
import { TranslationDialog } from './reader/TranslationDialog';
import { ReaderTtsControls } from './reader/ReaderTtsControls';
import { ReaderAutoReadModal } from './reader/ReaderAutoReadModal';
import { createAutoReadContent, type AutoReadContent } from '../lib/readerAutoReadContent';
import { findVisibleReaderTtsAnchor } from '../lib/readerTtsRange';
import { READER_FONT_FAMILIES } from '../lib/readerTypography';
import { useEpubReader } from '../hooks/useEpubReader';
import { useReaderBookSource } from '../hooks/reader/useReaderBookSource';
import { useReaderBookmarks } from '../hooks/reader/useReaderBookmarks';
import { useReaderChrome } from '../hooks/reader/useReaderChrome';
import { useReaderProgressSave } from '../hooks/reader/useReaderProgressSave';
import { ProgressContentPreview } from './reader/ProgressContentPreview';
import { useReaderProgressSlider } from '../hooks/reader/useReaderProgressSlider';
import { useReaderDocumentInput } from '../hooks/reader/useReaderDocumentInput';
import { useReaderTextSelection } from '../hooks/reader/useReaderTextSelection';
import { useReaderLanguageTools } from '../hooks/reader/useReaderLanguageTools';
import { useReaderTts } from '../hooks/reader/useReaderTts';
import { useReaderAnnotations } from '../hooks/reader/useReaderAnnotations';
import { useAnnotationPalette } from '../hooks/useAnnotationPalette';
import { useAnnotationSync } from '../hooks/useAnnotationSync';
import { useRemoteProgressPrompt } from '../hooks/reader/useRemoteProgressPrompt';
import type { FoliateViewElement, RelocateDetail, TocItem } from '../hooks/foliate/types';
import { DEVICE_CONTENT_OWNER_KEY, type OwnerKey } from '../lib/ownerIdentity';
import { getAnnotationPaletteItem } from '../lib/annotationPalette';
import { getSyncSessionId } from '../lib/syncSession';
import type { SyncHealth } from '../lib/syncHealth';
import type {
  RemoteProgressCommandFinalizeResult,
  ResolvedRemoteProgressCommand,
} from '../hooks/useSyncConflictResolution';
import { buildTranslationAnnotationNote } from '../lib/readerLanguageTools';
import { getReaderTtsContentIdentity } from '../lib/readerTtsCursor';
import { isRecentPositionMove, reuseOrStageReaderJump, type PendingReaderJump } from '../lib/readerNavigationCommit';
import { useReadingSessionTracker } from '../hooks/reader/useReadingSessionTracker';
import { useCurrentBookReadingTime } from '../hooks/reader/useCurrentBookReadingTime';
import { usePublicBookCatalog } from '../hooks/usePublicBookCatalog';
import { BookInfoModal } from './shelf/BookInfoModal';
import { loadBookMetadataFromLocalV5 } from '../lib/localDBV5';
import type { ManualBookmarkMutation } from '../lib/bookmarkSyncPolicy';

import { EditionDialog, EditionSearch, type EditionMatch } from './reader/EditionTransfer';
import { editionSources, type EditionSource } from '../lib/editionTransfer';

interface EpubReaderProps {
  libraryBooks: Book[];
  libraryProgress: Record<string, UserProgress>;
  editionRequest?: EditionSource;
  book: Book;
  ownerKey: OwnerKey;
  annotationSyncDeviceId?: string;
  readingStatsDeviceId?: string;
  onAnnotationSyncHealthChange?: (health: SyncHealth) => void;
  googleToken: string;
  isOfflineMode: boolean;
  settings: ViewerSettings;
  onUpdateSettings: (settings: Partial<ViewerSettings>) => void;
  onOpenStatistics: () => void;
  onBack: () => void;
  onSaveProgress: (cfi: string, pct: number, bookmarks?: Bookmark[], options?: SaveProgressOptions) => Promise<boolean>;
  onSaveBookmarkMutation: (bookId: string, mutation: ManualBookmarkMutation) => Promise<boolean>;
  onAdoptRemoteProgress: (
    progress: RemoteProgressUpdate,
    signal?: AbortSignal,
  ) => Promise<RemoteProgressAdoptionResult>;
  initialCfi?: string;
  initialAnchorCfi?: string;
  initialPercent?: number;
  initialTime?: number;
  initialBookmarks?: Bookmark[];
  initialRevision?: number;
  initialPositionToken?: string;
  remoteProgress?: RemoteProgressUpdate;
  resolvedRemoteProgressCommand?: ResolvedRemoteProgressCommand | null;
  onResolvedRemoteProgressConsumed?: (commandId: string) => void;
  onResolvedRemoteProgressFinalize?: (
    commandId: string,
    signal?: AbortSignal,
  ) => Promise<RemoteProgressCommandFinalizeResult>;
  onResolvedRemoteProgressCancelled?: (commandId: string) => void;
  outboxProgressConflictRevision?: number;
  ignoredRemoteRevision?: number;
  onIgnoreRemoteProgress?: (bookId: string, revision: number) => Promise<boolean>;
  onRegisterProgressFlush?: (flush: ((reason?: 'owner-change') => Promise<boolean>) | null) => void;
  onRegisterQuietResumeEligibility?: (check: (() => boolean) | null) => void;
  onRegisterProgressConflictAutoResolveEligibility?: (check: (() => boolean) | null) => void;
  interactionBlocked?: boolean;
}

const KEYBOARD_SCROLL_RATIO = 0.25;
const MIN_KEYBOARD_SCROLL_DISTANCE = 80;
const MAX_KEYBOARD_SCROLL_DISTANCE = 240;
const WHEEL_PAGE_TURN_MIN_DELTA = 8;
const WHEEL_PAGE_TURN_IDLE_MS = 220;
const FIXED_LAYOUT_ZOOM_STEP = 1.15;
const PINCH_MOVE_THRESHOLD_PX = 4;
const PAN_MOVE_THRESHOLD_PX = 6;
const MOUSE_DRAG_ZOOM_DISTANCE_PX = 220;

const isEditableKeyboardTarget = (target: EventTarget | null) => {
  const node = target as {
    nodeType?: number;
    tagName?: string;
    isContentEditable?: boolean;
    parentElement?: HTMLElement | null;
  } | null;
  if (!node) return false;

  const element = node.nodeType === 1 ? node : node.parentElement;
  const tagName = element?.tagName?.toLowerCase();
  return Boolean(element?.isContentEditable) || tagName === 'input' || tagName === 'textarea' || tagName === 'select';
};

const flattenTocItems = (items: TocItem[]): TocItem[] => (
  items.flatMap((item) => [item, ...flattenTocItems(item.subitems || [])])
);

const getChapterForProgress = (items: TocItem[], progressPercent: number) => {
  if (!Number.isFinite(progressPercent)) return undefined;

  const chapters = flattenTocItems(items)
    .filter((item): item is TocItem & { label: string; progress: number } => (
      Boolean(item.label) && Number.isFinite(item.progress)
    ))
    .sort((a, b) => a.progress - b.progress);

  if (chapters.length === 0) return undefined;

  let match: string | undefined;
  for (const chapter of chapters) {
    if (chapter.progress <= progressPercent + 0.05) {
      match = chapter.label;
      continue;
    }
    break;
  }

  return match;
};

const getTouchMetrics = (touches: React.TouchList) => {
  if (touches.length < 2) return null;
  const first = touches[0];
  const second = touches[1];
  const deltaX = second.clientX - first.clientX;
  const deltaY = second.clientY - first.clientY;
  return {
    distance: Math.hypot(deltaX, deltaY),
    focalPoint: {
      x: (first.clientX + second.clientX) / 2,
      y: (first.clientY + second.clientY) / 2,
    },
  };
};

const getSingleTouchPoint = (touches: React.TouchList) => {
  if (touches.length !== 1) return null;
  const touch = touches[0];
  return { x: touch.clientX, y: touch.clientY };
};

const isMacLikePlatform = () => (
  typeof navigator !== 'undefined'
  && /Mac|iPhone|iPad|iPod/.test(navigator.platform)
);

const isFixedLayoutMouseZoomModifier = (event: React.PointerEvent<HTMLDivElement>) => (
  isMacLikePlatform() ? event.metaKey : event.ctrlKey
);

const capturePointerSafely = (element: HTMLElement, pointerId: number) => {
  try {
    element.setPointerCapture?.(pointerId);
  } catch {
    // Synthetic pointer events in tests may not be active pointers.
  }
};

const releasePointerCaptureSafely = (element: HTMLElement, pointerId: number) => {
  try {
    if (element.hasPointerCapture?.(pointerId)) {
      element.releasePointerCapture?.(pointerId);
    }
  } catch {
    // The browser may already have released the pointer.
  }
};

const EpubReaderInner: React.FC<EpubReaderProps> = ({
  book,
  libraryBooks,
  libraryProgress,
  editionRequest,
  ownerKey,
  annotationSyncDeviceId,
  readingStatsDeviceId,
  onAnnotationSyncHealthChange,
  googleToken,
  isOfflineMode,
  settings,
  onUpdateSettings,
  onOpenStatistics,
  onBack,
  onSaveProgress,
  onSaveBookmarkMutation,
  onAdoptRemoteProgress,
  initialCfi,
  initialAnchorCfi,
  initialPercent,
  initialTime,
  initialBookmarks,
  initialRevision,
  initialPositionToken,
  remoteProgress,
  resolvedRemoteProgressCommand,
  onResolvedRemoteProgressConsumed,
  onResolvedRemoteProgressFinalize,
  onResolvedRemoteProgressCancelled,
  outboxProgressConflictRevision,
  ignoredRemoteRevision,
  onIgnoreRemoteProgress,
  onRegisterProgressFlush,
  onRegisterQuietResumeEligibility,
  onRegisterProgressConflictAutoResolveEligibility,
  interactionBlocked = false,
}) => {
  const theme = getThemeClasses(settings);
  const readerCatalogBooks = useMemo(() => [book], [book]);
  const themeColors = useMemo(() => getThemeColors(settings), [settings]);
  const themeTexture = useMemo(() => getThemeTextureCss(settings), [settings]);
  const effectiveAccentColor = getThemeAccentColor(settings);
  const accentColorObj = ACCENT_PALETTE[effectiveAccentColor] || ACCENT_PALETTE.rose;
  const readerShellStyle = useMemo(() => ({
    '--accent-400': accentColorObj[400],
    '--accent-500': accentColorObj[500],
    '--accent-600': accentColorObj[600],
    ...getThemeCssVariables(settings),
    backgroundColor: themeColors.bg,
    color: themeColors.text,
  }) as React.CSSProperties, [accentColorObj, settings, themeColors.bg, themeColors.text]);
  const isFixedLayout = book.readerFormat === 'archive' || book.readerFormat === 'pdf';
  const isWebtoonMode = book.readerFormat === 'archive' && settings.archiveWebtoonMode === true;
  const effectiveNavMode = getEffectiveNavigationMode(settings.navMode, isFixedLayout);
  const readerEdgePadding = isFixedLayout ? 0 : getReaderVerticalPadding(settings);
  const suppressLastReaderSessionOnExitRef = useRef(false);
  const keyboardNavigationRef = useRef<(event: KeyboardEvent) => void>(() => undefined);
  const wheelNavigationRef = useRef<(event: WheelEvent | React.WheelEvent) => void>(() => undefined);
  const documentTapRef = useRef<(point: { x: number; y: number }) => boolean>(() => false);
  const annotationMenuCloseRef = useRef<() => void>(() => undefined);
  const ttsStopRef = useRef<() => void>(() => undefined);
  const markReadingActivityRef = useRef<() => void>(() => undefined);
  const recordReadingNavigationRef = useRef<(progress: number, reason?: string) => void>(() => undefined);
  const annotationTapRef = useRef<(
    doc: Document,
    point: { x: number; y: number },
  ) => boolean>(() => false);
  const controlsOverlayRef = useRef<HTMLDivElement | null>(null);
  const wheelNavigationCycleLockedRef = useRef(false);
  const wheelNavigationResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pinchGestureRef = useRef<{
    active: boolean;
    moved: boolean;
    startDistance: number;
    startScale: number;
  } | null>(null);
  const panGestureRef = useRef<{
    active: boolean;
    moved: boolean;
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
  } | null>(null);
  const mousePanGestureRef = useRef<{
    active: boolean;
    moved: boolean;
    pointerId: number;
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
  } | null>(null);
  const mouseZoomGestureRef = useRef<{
    active: boolean;
    moved: boolean;
    pointerId: number;
    startY: number;
    startScale: number;
    focalPoint: { x: number; y: number };
  } | null>(null);
  const pendingFixedLayoutZoomRef = useRef<{
    scale: number;
    focalPoint?: { x: number; y: number };
  } | null>(null);
  const fixedLayoutZoomFrameRef = useRef<number | null>(null);
  const suppressNextInteractionClickRef = useRef(false);
  const annotationSyncContext = useMemo(() => annotationSyncDeviceId ? ({
    deviceId: annotationSyncDeviceId,
    sessionId: getSyncSessionId(),
  }) : undefined, [annotationSyncDeviceId]);
  const {
    palette,
    updatePaletteItem,
    resetPalette,
    applyRemotePalette,
  } = useAnnotationPalette(ownerKey, annotationSyncContext);
  const {
    annotationRevision,
    health: annotationSyncHealth,
  } = useAnnotationSync({
    ownerKey,
    bookId: book.id,
    context: annotationSyncContext,
    palette,
    applyRemotePalette,
  });

  useEffect(() => {
    onAnnotationSyncHealthChange?.(annotationSyncHealth);
    return () => onAnnotationSyncHealthChange?.('healthy');
  }, [annotationSyncHealth, onAnnotationSyncHealthChange]);

  useLayoutEffect(() => {
    if (effectiveNavMode === 'scroll') return;

    const roots = [document.documentElement, document.body];
    roots.forEach((root) => root.classList.add('reader-paged-navigation'));

    return () => {
      roots.forEach((root) => root.classList.remove('reader-paged-navigation'));
    };
  }, [effectiveNavMode]);

  const handleReaderBack = useCallback(() => {
    suppressLastReaderSessionOnExitRef.current = true;
    onBack();
  }, [onBack]);

  const chrome = useReaderChrome({ onBack: handleReaderBack });
  const [autoReadContent, setAutoReadContent] = React.useState<AutoReadContent | null>(null);
  const autoReadSessionRef = useRef<{
    content: AutoReadContent;
    view: FoliateViewElement;
    cfi: string;
    anchorCfi?: string;
  } | null>(null);
  const autoReadCloseRef = useRef<(() => void) | null>(null);
  const registerAutoReadClose = useCallback((close: (() => void) | null) => {
    autoReadCloseRef.current = close;
  }, []);
  const [editionSearch, setEditionSearch] = React.useState(editionRequest);
  const [editionMatch, setEditionMatch] = React.useState<EditionMatch | null>(null);
  const [showBookInfo, setShowBookInfo] = React.useState(false);
  const [bookInfoDownloaded, setBookInfoDownloaded] = React.useState(
    isOfflineMode || book.source === 'local',
  );
  const [bookInfoLastRead, setBookInfoLastRead] = React.useState(initialTime ?? 0);
  const editingAnnotationId = chrome.editingAnnotationId;
  const setEditingAnnotationId = chrome.setEditingAnnotationId;
  const isBaseReaderPanelOpen = chrome.showSettings
    || chrome.showThemeModal
    || chrome.showBookmarks
    || chrome.showToc
    || chrome.showSearchModal
    || chrome.showJumpInput
    || showBookInfo
    || editionMatch !== null
    || autoReadContent !== null
    || editingAnnotationId !== null
    || interactionBlocked;
  const isReaderPanelOpenRef = useRef(false);
  const {
    lastSaveTimeRef,
    updateSaveContext,
    markUserInteraction,
    beginManualNavigation,
    markUserProgressChange,
    setTtsProgressFenceActive,
    handleRelocateForSave,
    saveCurrentProgress,
    flushCurrentProgress,
    isProvisionalNavigationActive,
    beginProvisionalNavigation,
    confirmProvisionalNavigation,
    cancelProvisionalNavigation,
    prepareRemoteJump,
    prepareRemoteRollback,
    cancelRemoteJump,
    finishRemoteJump,
    allowCurrentViewportAfterIgnoringRemote,
    confirmRestoredPosition,
    beginRemoteNavigationAttempt,
    isRemoteNavigationAttemptCurrent,
    finishRemoteNavigationAttempt,
    isQuietResumeEligible,
    isProgressConflictAutoResolveEligible,
    adoptRemoteProgressBeforeNavigation,
    completeRemoteJump,
    completeRemoteReset,
  } = useReaderProgressSave({
    ownerKey,
    bookId: book.id,
    initialCfi,
    initialPercent,
    initialTime,
    initialBookmarks,
    initialRevision,
    initialAnchorCfi,
    initialPositionToken,
    ignoredRemoteRevision,
    onSaveProgress,
    onAdoptRemoteProgress,
  });

  const handleDocumentTap = useCallback((point: { x: number; y: number }) => {
    return documentTapRef.current(point);
  }, []);
  const handleAnnotationTap = useCallback((
    doc: Document,
    point: { x: number; y: number },
  ) => annotationTapRef.current(doc, point), []);
  const {
    selection: selectedText,
    feedback: selectionFeedback,
    canShare: canShareSelection,
    hasSelectionRef,
    bindDocument: bindSelectionDocument,
    clearSelection: clearTextSelection,
    dismissMenu: dismissTextSelectionMenu,
    showFeedback: showSelectionFeedback,
    copySelection,
    shareSelection,
  } = useReaderTextSelection({
    enabled: !isFixedLayout,
    onDocumentTap: handleDocumentTap,
    onHighlightTap: handleAnnotationTap,
  });

  const bindReaderDocumentInput = useReaderDocumentInput({
    scrollMode: effectiveNavMode === 'scroll' || isWebtoonMode,
    controlsVisible: chrome.showControls,
    hasSelectionRef,
    onWheel: (event) => wheelNavigationRef.current(event),
    onKeyDown: (event) => keyboardNavigationRef.current(event),
    markUserInteraction: () => {
      markUserInteraction();
      if (isWebtoonMode) markReadingActivityRef.current();
    },
    markUserProgressChange,
  });

  useEffect(() => {
    onRegisterQuietResumeEligibility?.(isQuietResumeEligible);
    return () => onRegisterQuietResumeEligibility?.(null);
  }, [isQuietResumeEligible, onRegisterQuietResumeEligibility]);

  useEffect(() => {
    onRegisterProgressConflictAutoResolveEligibility?.(isProgressConflictAutoResolveEligible);
    return () => onRegisterProgressConflictAutoResolveEligibility?.(null);
  }, [isProgressConflictAutoResolveEligible, onRegisterProgressConflictAutoResolveEligibility]);

  useEffect(() => {
    onRegisterProgressFlush?.(flushCurrentProgress);
    return () => onRegisterProgressFlush?.(null);
  }, [flushCurrentProgress, onRegisterProgressFlush]);

  const nativeWebtoonDocumentsRef = useRef(new WeakSet<Document>());
  const handleReaderLoad = useCallback((doc?: Document, index?: number) => {
    if (!doc) return;
    bindSelectionDocument(doc, index);
    bindReaderDocumentInput(doc);
    if (book.readerFormat === 'archive' && doc.documentElement.dataset.archiveWebtoon === 'true' && !nativeWebtoonDocumentsRef.current.has(doc)) {
      nativeWebtoonDocumentsRef.current.add(doc);
      doc.addEventListener('click', event => {
        const frame = doc.defaultView?.frameElement?.getBoundingClientRect();
        documentTapRef.current({ x: event.clientX + (frame?.left ?? 0), y: event.clientY + (frame?.top ?? 0) });
      });
      doc.addEventListener('webtoon-user-input', () => {
        markReadingActivityRef.current();
        markUserProgressChange();
      });
    }
  }, [book.readerFormat, bindReaderDocumentInput, bindSelectionDocument, markUserProgressChange]);

  const handleReaderRelocate = useCallback((detail: RelocateDetail) => {
    if (!isSelectionRelocateReason(detail.reason) && !isReaderTtsNavigationReason(detail.reason, detail.navigationSource)) {
      const progress = detail.progressPercent ?? detail.fraction * 100;
      recordReadingNavigationRef.current(progress, detail.reason);
    }
    const autoReadSession = autoReadSessionRef.current;
    if (autoReadSession && (detail.cfi !== autoReadSession.cfi || detail.anchorCfi !== autoReadSession.anchorCfi)) {
      // A newer navigation (including remote adoption) supersedes this snapshot.
      // Dismiss without returning its old word to the progress-save path.
      autoReadSessionRef.current = null;
      setAutoReadContent(null);
    }
    if (
      !isSelectionRelocateReason(detail.reason)
      && !isReaderTtsNavigationReason(detail.reason, detail.navigationSource)
    ) {
      clearTextSelection();
      annotationMenuCloseRef.current();
      ttsStopRef.current();
    }
    handleRelocateForSave(detail);
  }, [clearTextSelection, handleRelocateForSave]);

  const {
    containerRef,
    totalProgress,
    currentCfi,
    currentAnchorCfi,
    currentChapter,
    openBook,
    waitForNavigationReady,
    goTo,
    goToStable,
    goToFraction,
    goToFractionStable,
    prev,
    next,
    viewRef,
    setStyle,
    setLayout,
    searchBook,
    clearSearch,
    toc,
  } = useEpubReader({
    initialPercent,
    onRelocate: handleReaderRelocate,
    onLoad: handleReaderLoad,
  });

  const { isLoaded } = useReaderBookSource({
    book,
    googleToken,
    initialCfi,
    initialAnchorCfi,
    initialPercent,
    initialPositionToken,
    onRestorePosition: confirmRestoredPosition,
    settings,
    themeColors,
    themeTexture,
    containerRef,
    openBook,
    setLayout,
    setStyle,
    onBack,
  });
  const readerCatalog = usePublicBookCatalog(readerCatalogBooks, showBookInfo);

  const {
    annotations,
    activeHighlight,
    feedback: annotationFeedback,
    canUndo: canUndoAnnotation,
    isMutating: isAnnotationMutating,
    createHighlight,
    changeActiveColor,
    deleteActiveHighlight,
    updateAnnotationNote,
    changeAnnotationColors,
    deleteAnnotations,
    flashAnnotation,
    closeActiveHighlight,
    openHighlightAtPoint,
    undoLastMutation,
  } = useReaderAnnotations({
    enabled: !isFixedLayout,
    ownerKey,
    bookId: book.id,
    viewRef,
    isLoaded,
    currentProgress: totalProgress,
    currentChapter,
    clearTextSelection,
    syncContext: annotationSyncContext,
    externalRevision: annotationRevision,
  });

  const {
    translation,
    translateSelection,
    lookupSelection,
    closeTranslation,
    openTranslationFallback,
    copyTranslation,
  } = useReaderLanguageTools({
    settings,
    dismissSelectionMenu: dismissTextSelectionMenu,
    clearSelection: clearTextSelection,
    showFeedback: showSelectionFeedback,
  });
  const tts = useReaderTts({
    ownerKey,
    bookId: book.id,
    contentIdentity: getReaderTtsContentIdentity(book),
    enabled: !isFixedLayout,
    isLoaded,
    viewRef,
    settings,
    clearSelection: clearTextSelection,
    dismissSelectionMenu: dismissTextSelectionMenu,
    onProgressNavigationFenceChange: setTtsProgressFenceActive,
  });
  const stopTts = tts.stop;
  const readerShellRef = useRef<HTMLDivElement>(null);
  const registerTransientPanelCloser = chrome.registerTransientPanelCloser;

  useLayoutEffect(() => {
    registerTransientPanelCloser(
      editionMatch ? () => setEditionMatch(null) : translation
        ? closeTranslation
        : autoReadContent
          ? () => autoReadCloseRef.current?.()
        : showBookInfo
          ? () => setShowBookInfo(false)
        : tts.state.mode
          ? tts.stop
          : null,
    );
    return () => registerTransientPanelCloser(null);
  }, [autoReadContent, closeTranslation, editionMatch, registerTransientPanelCloser, showBookInfo, translation, tts.state.mode, tts.stop]);

  const openAutoRead = useCallback(() => {
    const view = viewRef.current;
    const contents = view?.renderer?.getContents?.() ?? [];
    const anchor = view?.lastLocation?.range;
    const current = contents.find(({ doc }) => doc === anchor?.startContainer.ownerDocument)
      ?? contents.find(({ doc }) => Boolean(doc));
    if (!view || !current?.doc || current.index === undefined || !isLoaded || isFixedLayout) return;
    try {
      const content = createAutoReadContent(current.doc, current.index,
        anchor?.startContainer.ownerDocument === current.doc ? anchor : findVisibleReaderTtsAnchor(current.doc) ?? undefined);
      if (!content.words.length) {
        showSelectionFeedback('현재 장에 자동으로 읽을 텍스트가 없습니다');
        return;
      }
      tts.stop();
      clearTextSelection();
      autoReadSessionRef.current = { content, view, cfi: view.lastLocation?.cfi ?? '', anchorCfi: view.lastLocation?.anchorCfi };
      setAutoReadContent(content);
    } catch {
      showSelectionFeedback('현재 장의 텍스트를 불러오지 못했습니다');
    }
  }, [clearTextSelection, isFixedLayout, isLoaded, showSelectionFeedback, tts, viewRef]);

  const loadNextAutoReadChapter = useCallback(async (sectionIndex: number) => {
    const sections = viewRef.current?.book?.sections ?? [];
    for (let index = sectionIndex + 1; index < sections.length; index += 1) {
      const section = sections[index];
      if (section.linear === 'no') continue;
      if (!section.createDocument) throw new Error('Chapter text is unavailable');
      const doc = await section.createDocument();
      const content = createAutoReadContent(doc, index);
      if (content.words.length) return content;
    }
    return null;
  }, [viewRef]);

  const saveTranslationToAnnotationNote = useCallback(async () => {
    const state = translation;
    if (
      state?.status !== 'success'
      || !state.translatedText
      || !state.sourceLanguage
    ) return false;
    const translatedText = state.translatedText;
    const sourceLanguage = state.sourceLanguage;
    const annotation = await createHighlight(
      state.selection,
      'yellow',
      {
        preserveExistingColor: true,
        updateNote: (existingNote) => buildTranslationAnnotationNote({
          existingNote,
          translatedText,
          sourceLanguage,
          targetLanguage: state.targetLanguage,
        }),
      },
    );
    if (!annotation) return false;
    closeTranslation();
    return true;
  }, [closeTranslation, createHighlight, translation]);

  useEffect(() => {
    if (
      editingAnnotationId
      && !annotations.some(({ id }) => id === editingAnnotationId)
    ) {
      setEditingAnnotationId(null);
    }
  }, [annotations, editingAnnotationId, setEditingAnnotationId]);

  useLayoutEffect(() => {
    annotationMenuCloseRef.current = closeActiveHighlight;
    return () => {
      annotationMenuCloseRef.current = () => undefined;
    };
  }, [closeActiveHighlight]);

  useLayoutEffect(() => {
    ttsStopRef.current = tts.stop;
    return () => {
      ttsStopRef.current = () => undefined;
    };
  }, [tts.stop]);

  useLayoutEffect(() => {
    annotationTapRef.current = openHighlightAtPoint;
    return () => {
      annotationTapRef.current = () => false;
    };
  }, [openHighlightAtPoint]);

  const {
    bookmarks,
    getBookmarks,
    adoptResolvedBookmarks,
    addBookmark,
    deleteBookmark,
    stageAutoBookmark,
    commitBookmarks,
  } = useReaderBookmarks({
    initialBookmarks,
    viewRef,
    currentCfi,
    currentAnchorCfi,
    totalProgress,
    markUserInteraction,
    saveBookmarkMutation: (mutation) => onSaveBookmarkMutation(book.id, mutation),
  });

  const {
    syncConflict,
    syncRecovery,
    syncRecoveryVisible,
    hideSyncRecovery,
    acceptSyncRecovery,
    syncRecoveryFeedback,
    syncConflictFeedback,
    resolvingSyncConflict,
    dismissSyncConflict,
    acceptSyncConflict,
  } = useRemoteProgressPrompt({
    recoveryScope: JSON.stringify([ownerKey, book.id]),
    isLoaded,
    remoteProgress,
    resolvedRemoteProgressCommand,
    onResolvedRemoteProgressConsumed,
    onResolvedRemoteProgressFinalize,
    onResolvedRemoteProgressCancelled,
    outboxConflictRevision: outboxProgressConflictRevision,
    ignoredRemoteRevision,
    onIgnoreRemoteProgress: async (revision, isCurrent, target) => {
      const release = allowCurrentViewportAfterIgnoringRemote(revision, target.acceptedEventId);
      const ignored = await (onIgnoreRemoteProgress?.(book.id, revision) ?? Promise.resolve(false));
      if (!ignored || !isCurrent()) return false;
      return release();
    },
    currentCfi,
    currentAnchorCfi,
    totalProgress,
    localRevision: initialRevision,
    lastSaveTimeRef,
    waitForNavigationReady,
    goToStable,
    goToFractionStable,
    getBookmarks,
    adoptResolvedBookmarks,
    prepareRemoteJump,
    prepareRemoteRollback,
    cancelRemoteJump,
    finishRemoteJump,
    beginRemoteNavigationAttempt,
    isRemoteNavigationAttemptCurrent,
    finishRemoteNavigationAttempt,
    isQuietResumeEligible,
    isProgressConflictAutoResolveEligible,
    adoptRemoteProgressBeforeNavigation,
    completeRemoteJump,
    completeRemoteReset,
    hasLocalProgress: Boolean(initialCfi) || initialPercent !== undefined || initialTime !== undefined,
  });
  const getCurrentReaderPercent = useCallback(() => {
    const location = viewRef.current?.lastLocation;
    return location?.progressPercent ?? (location?.fraction ?? totalProgress / 100) * 100;
  }, [totalProgress, viewRef]);
  const {
    sliderProgress,
    isSliderPreviewing,
    pendingSliderMove,
    isSliderMoveCommitting,
    sliderMoveError,
    beginSliderMove,
    previewSliderMove,
    commitSliderMove,
    cancelSliderPreview,
    cancelSliderMove,
    confirmSliderMove,
    navigateWithinPreview,
  } = useReaderProgressSlider({
    currentCfi: currentAnchorCfi || currentCfi,
    totalProgress,
    stageAutoBookmark,
    commitBookmarks,
    getBookmarks,
    getCurrentPercent: getCurrentReaderPercent,
    goTo: goToStable,
    goToFraction: goToFractionStable,
    beginProvisionalNavigation,
    confirmProvisionalNavigation,
    cancelProvisionalNavigation,
    markReadingActivity: () => markReadingActivityRef.current(),
  });
  const isReaderPanelOpen = isBaseReaderPanelOpen
    || translation !== null
    || syncConflict !== null
    || pendingSliderMove !== null
    || isSliderMoveCommitting;
  const shouldHideReaderChrome = isBaseReaderPanelOpen
    || translation !== null || syncConflict !== null || Boolean(tts.state.mode);
  const {
    flushActiveSession: flushReadingSession,
    getActiveSessionPreview,
    markActivity: markReadingActivity,
    recordNavigation: recordReadingNavigation,
  } = useReadingSessionTracker({
    ownerKey,
    book,
    deviceId: readingStatsDeviceId,
    isLoaded,
    suspended: isReaderPanelOpen || isSliderPreviewing,
    ttsStatus: tts.state.status,
    progressPercent: totalProgress,
    viewRef,
  });
  useEffect(() => {
    recordReadingNavigationRef.current = recordReadingNavigation;
  }, [recordReadingNavigation]);
  const currentBookReadingTime = useCurrentBookReadingTime({
    ownerKey,
    bookId: book.id,
    enabled: isLoaded,
    getActiveSessionPreview,
  });
  const openBookInfo = useCallback(() => {
    setBookInfoLastRead(lastSaveTimeRef.current || initialTime || 0);
    setShowBookInfo(true);
    if (isOfflineMode || book.source === 'local') {
      setBookInfoDownloaded(true);
      return;
    }
    void loadBookMetadataFromLocalV5(DEVICE_CONTENT_OWNER_KEY, book.id)
      .then((metadata) => setBookInfoDownloaded(Boolean(metadata)))
      .catch((error) => {
        console.warn('[BookInfo] local copy lookup failed:', error);
        setBookInfoDownloaded(false);
      });
  }, [book.id, book.source, initialTime, isOfflineMode, lastSaveTimeRef]);
  useLayoutEffect(() => {
    markReadingActivityRef.current = markReadingActivity;
  }, [markReadingActivity]);

  useEffect(() => {
    if (isReaderPanelOpen) stopTts();
  }, [isReaderPanelOpen, stopTts]);

  const sliderTargetChapter = useMemo(
    () => getChapterForProgress(toc, sliderProgress),
    [sliderProgress, toc]
  );
  const pendingSliderTargetChapter = useMemo(
    () => pendingSliderMove ? getChapterForProgress(toc, pendingSliderMove.targetPercent) : undefined,
    [pendingSliderMove, toc]
  );

  useLayoutEffect(() => {
    isReaderPanelOpenRef.current = isReaderPanelOpen;
  }, [isReaderPanelOpen]);

  useEffect(() => {
    if (isReaderPanelOpen) {
      clearTextSelection();
      closeActiveHighlight();
    }
  }, [clearTextSelection, closeActiveHighlight, isReaderPanelOpen]);

  useEffect(() => {
    if (selectedText) closeActiveHighlight();
  }, [closeActiveHighlight, selectedText]);

  useEffect(() => {
    updateSaveContext({
      currentCfi,
      currentAnchorCfi,
      totalProgress,
      bookmarks,
      hasSyncConflict: Boolean(syncConflict),
    });
  }, [bookmarks, currentAnchorCfi, currentCfi, syncConflict, totalProgress, updateSaveContext]);

  useEffect(() => {
    const handleVisibility = () => {
      if (document.visibilityState === 'hidden') {
        saveCurrentProgress();
      }
    };

    window.addEventListener('visibilitychange', handleVisibility);
    return () => {
      window.removeEventListener('visibilitychange', handleVisibility);
      saveCurrentProgress(
        suppressLastReaderSessionOnExitRef.current
          ? { suppressLastReaderSession: true }
          : undefined
      );
    };
  }, [saveCurrentProgress]);

  const handleInteractionAtPoint = useCallback(({ x, y }: { x: number; y: number }) => {
    if (isReaderPanelOpenRef.current) return false;
    if (hasSelectionRef.current) return false;
    if (chrome.showControls) {
      chrome.setShowControls(false);
      return false;
    }
    if (isWebtoonMode) {
      chrome.setShowControls(true);
      return false;
    }
    const action = getReaderTapAction({
      navMode: effectiveNavMode,
      clientX: x,
      clientY: y,
      width: window.innerWidth,
      height: window.innerHeight,
      topBottomPercent: settings.tapTopBottomPercent ?? DEFAULT_TOP_BOTTOM_TAP_PERCENT,
      leftRightPercent: settings.tapLeftRightPercent ?? DEFAULT_LEFT_RIGHT_TAP_PERCENT,
    });

    if (action !== 'controls') {
      markReadingActivity();
      markUserProgressChange();
      if (action === 'prev') prev();
      else next();
      return true;
    }

    chrome.setShowControls((current) => !current);
    return false;
  }, [
    chrome,
    effectiveNavMode,
    isWebtoonMode,
    markUserProgressChange,
    next,
    prev,
    settings.tapLeftRightPercent,
    settings.tapTopBottomPercent,
    hasSelectionRef,
    markReadingActivity,
  ]);

  useLayoutEffect(() => {
    documentTapRef.current = handleInteractionAtPoint;
  }, [handleInteractionAtPoint]);

  const handleInteraction = useCallback((event: React.MouseEvent) => {
    if (suppressNextInteractionClickRef.current) {
      suppressNextInteractionClickRef.current = false;
      event.preventDefault();
      event.stopPropagation();
      return;
    }

    handleInteractionAtPoint({ x: event.clientX, y: event.clientY });
  }, [handleInteractionAtPoint]);

  const getFixedLayoutRenderer = useCallback(() => {
    const renderer = viewRef.current?.renderer;
    if (!isFixedLayout || !renderer?.setUserScale) return null;
    return renderer;
  }, [isFixedLayout, viewRef]);

  const scrollWebtoon = useCallback((distance: number, allowTurn: boolean) => {
    const renderer = getFixedLayoutRenderer();
    if (!renderer?.scrollWebtoon) return Promise.resolve(false);
    markReadingActivity();
    markUserProgressChange();
    return renderer.scrollWebtoon(distance, allowTurn).catch(error => {
      console.warn('[Reader] Webtoon navigation failed:', error);
      return false;
    });
  }, [getFixedLayoutRenderer, markReadingActivity, markUserProgressChange]);
  useEffect(() => {
    if (!isWebtoonMode) return;
    viewRef.current?.renderer?.setAttribute('webtoon-scroll-lock', String(chrome.showControls || isReaderPanelOpen));
  }, [isWebtoonMode, isLoaded, chrome.showControls, isReaderPanelOpen, viewRef]);

  const adjustFixedLayoutZoom = useCallback((
    factor: number,
    focalPoint?: { x: number; y: number },
  ) => {
    const renderer = getFixedLayoutRenderer();
    if (!renderer) return false;
    renderer.adjustUserScale?.(factor, focalPoint);
    markReadingActivity();
    return true;
  }, [getFixedLayoutRenderer, markReadingActivity]);

  const setFixedLayoutZoom = useCallback((
    scale: number,
    focalPoint?: { x: number; y: number },
    options?: { preview?: boolean },
  ) => {
    const renderer = getFixedLayoutRenderer();
    if (!renderer) return false;
    renderer.setUserScale?.(scale, focalPoint, options);
    return true;
  }, [getFixedLayoutRenderer]);

  const commitFixedLayoutZoom = useCallback(() => {
    const renderer = getFixedLayoutRenderer();
    if (!renderer) return false;
    renderer.commitUserScale?.();
    return true;
  }, [getFixedLayoutRenderer]);

  const flushPendingFixedLayoutZoom = useCallback((options?: { preview?: boolean }) => {
    const pendingZoom = pendingFixedLayoutZoomRef.current;
    pendingFixedLayoutZoomRef.current = null;
    if (!pendingZoom) return false;
    setFixedLayoutZoom(pendingZoom.scale, pendingZoom.focalPoint, options);
    return true;
  }, [setFixedLayoutZoom]);

  const scheduleFixedLayoutZoom = useCallback((
    scale: number,
    focalPoint?: { x: number; y: number },
  ) => {
    pendingFixedLayoutZoomRef.current = { scale, focalPoint };
    if (fixedLayoutZoomFrameRef.current !== null) return;
    fixedLayoutZoomFrameRef.current = window.requestAnimationFrame(() => {
      fixedLayoutZoomFrameRef.current = null;
      flushPendingFixedLayoutZoom({ preview: true });
    });
  }, [flushPendingFixedLayoutZoom]);

  const handleFixedLayoutTouchStart = useCallback((event: React.TouchEvent<HTMLDivElement>) => {
    if (!isFixedLayout) return;
    const renderer = getFixedLayoutRenderer();
    if (!renderer) return;

    const metrics = getTouchMetrics(event.touches);
    if (metrics) {
      panGestureRef.current = null;
      event.preventDefault();
      event.stopPropagation();
      pinchGestureRef.current = {
        active: true,
        moved: false,
        startDistance: metrics.distance,
        startScale: renderer.userScale ?? 1,
      };
      return;
    }

    const touchPoint = getSingleTouchPoint(event.touches);
    if (!touchPoint || (renderer.userScale ?? 1) <= 1 || !renderer.panBy) return;

    panGestureRef.current = {
      active: true,
      moved: false,
      startX: touchPoint.x,
      startY: touchPoint.y,
      lastX: touchPoint.x,
      lastY: touchPoint.y,
    };
  }, [getFixedLayoutRenderer, isFixedLayout]);

  const handleFixedLayoutTouchMove = useCallback((event: React.TouchEvent<HTMLDivElement>) => {
    const gesture = pinchGestureRef.current;
    if (gesture?.active) {
      const metrics = getTouchMetrics(event.touches);
      if (!metrics || gesture.startDistance <= 0) return;

      event.preventDefault();
      event.stopPropagation();
      if (Math.abs(metrics.distance - gesture.startDistance) >= PINCH_MOVE_THRESHOLD_PX) {
        gesture.moved = true;
        suppressNextInteractionClickRef.current = true;
      }
      scheduleFixedLayoutZoom(
        gesture.startScale * (metrics.distance / gesture.startDistance),
        metrics.focalPoint,
      );
      return;
    }

    const panGesture = panGestureRef.current;
    if (!panGesture?.active) return;
    const touchPoint = getSingleTouchPoint(event.touches);
    const renderer = getFixedLayoutRenderer();
    if (!touchPoint || !renderer?.panBy || (renderer.userScale ?? 1) <= 1) return;

    const movedDistance = Math.hypot(touchPoint.x - panGesture.startX, touchPoint.y - panGesture.startY);
    if (!panGesture.moved && movedDistance < PAN_MOVE_THRESHOLD_PX) return;

    panGesture.moved = true;
    suppressNextInteractionClickRef.current = true;
    event.preventDefault();
    event.stopPropagation();
    renderer.panBy(panGesture.lastX - touchPoint.x, panGesture.lastY - touchPoint.y);
    panGesture.lastX = touchPoint.x;
    panGesture.lastY = touchPoint.y;
  }, [getFixedLayoutRenderer, scheduleFixedLayoutZoom]);

  const handleFixedLayoutTouchEnd = useCallback((event: React.TouchEvent<HTMLDivElement>) => {
    const gesture = pinchGestureRef.current;
    if (gesture?.active && event.touches.length < 2) {
      if (fixedLayoutZoomFrameRef.current !== null) {
        window.cancelAnimationFrame(fixedLayoutZoomFrameRef.current);
        fixedLayoutZoomFrameRef.current = null;
      }
      const committedPendingZoom = flushPendingFixedLayoutZoom();
      if (!committedPendingZoom) {
        commitFixedLayoutZoom();
      }
      if (gesture.moved) {
        suppressNextInteractionClickRef.current = true;
        markReadingActivity();
      }
      pinchGestureRef.current = null;

      const touchPoint = getSingleTouchPoint(event.touches);
      const renderer = getFixedLayoutRenderer();
      if (touchPoint && renderer?.panBy && (renderer.userScale ?? 1) > 1) {
        panGestureRef.current = {
          active: true,
          moved: false,
          startX: touchPoint.x,
          startY: touchPoint.y,
          lastX: touchPoint.x,
          lastY: touchPoint.y,
        };
        return;
      }
    }

    const panGesture = panGestureRef.current;
    if (panGesture?.active && event.touches.length === 0) {
      if (panGesture.moved) {
        suppressNextInteractionClickRef.current = true;
        markReadingActivity();
      }
      panGestureRef.current = null;
    }
  }, [commitFixedLayoutZoom, flushPendingFixedLayoutZoom, getFixedLayoutRenderer, markReadingActivity]);

  const finishFixedLayoutMouseZoomGesture = useCallback((
    event?: React.PointerEvent<HTMLDivElement>,
  ) => {
    const zoomGesture = mouseZoomGestureRef.current;
    if (!zoomGesture || (event && zoomGesture.pointerId !== event.pointerId)) return false;

    if (fixedLayoutZoomFrameRef.current !== null) {
      window.cancelAnimationFrame(fixedLayoutZoomFrameRef.current);
      fixedLayoutZoomFrameRef.current = null;
    }
    const committedPendingZoom = flushPendingFixedLayoutZoom();
    if (!committedPendingZoom && zoomGesture.moved) {
      commitFixedLayoutZoom();
    }
    suppressNextInteractionClickRef.current = true;
    if (zoomGesture.moved) markReadingActivity();
    mouseZoomGestureRef.current = null;

    if (event) {
      event.preventDefault();
      event.stopPropagation();
      releasePointerCaptureSafely(event.currentTarget, event.pointerId);
    }

    return true;
  }, [commitFixedLayoutZoom, flushPendingFixedLayoutZoom, markReadingActivity]);

  const handleFixedLayoutPointerDown = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (!isFixedLayout || event.pointerType !== 'mouse' || event.button !== 0) return;
    const renderer = getFixedLayoutRenderer();
    if (!renderer) return;

    if (isFixedLayoutMouseZoomModifier(event)) {
      mousePanGestureRef.current = null;
      mouseZoomGestureRef.current = {
        active: true,
        moved: false,
        pointerId: event.pointerId,
        startY: event.clientY,
        startScale: renderer.userScale ?? 1,
        focalPoint: { x: event.clientX, y: event.clientY },
      };
      suppressNextInteractionClickRef.current = true;
      event.preventDefault();
      event.stopPropagation();
      capturePointerSafely(event.currentTarget, event.pointerId);
      return;
    }

    if (!renderer?.panBy || (renderer.userScale ?? 1) <= 1) return;

    mouseZoomGestureRef.current = null;
    mousePanGestureRef.current = {
      active: true,
      moved: false,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      lastX: event.clientX,
      lastY: event.clientY,
    };
    capturePointerSafely(event.currentTarget, event.pointerId);
  }, [getFixedLayoutRenderer, isFixedLayout]);

  const handleFixedLayoutPointerMove = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType !== 'mouse') return;
    const zoomGesture = mouseZoomGestureRef.current;
    if (zoomGesture?.active && zoomGesture.pointerId === event.pointerId) {
      if ((event.buttons & 1) !== 1) {
        finishFixedLayoutMouseZoomGesture(event);
        return;
      }

      const renderer = getFixedLayoutRenderer();
      if (!renderer) {
        finishFixedLayoutMouseZoomGesture(event);
        return;
      }

      const deltaY = zoomGesture.startY - event.clientY;
      if (!zoomGesture.moved && Math.abs(deltaY) < PAN_MOVE_THRESHOLD_PX) return;

      zoomGesture.moved = true;
      suppressNextInteractionClickRef.current = true;
      event.preventDefault();
      event.stopPropagation();
      scheduleFixedLayoutZoom(
        zoomGesture.startScale * Math.exp(deltaY / MOUSE_DRAG_ZOOM_DISTANCE_PX),
        zoomGesture.focalPoint,
      );
      return;
    }

    const gesture = mousePanGestureRef.current;
    if (!gesture?.active || gesture.pointerId !== event.pointerId) return;

    if ((event.buttons & 1) !== 1) {
      mousePanGestureRef.current = null;
      return;
    }

    const renderer = getFixedLayoutRenderer();
    if (!renderer?.panBy || (renderer.userScale ?? 1) <= 1) {
      mousePanGestureRef.current = null;
      return;
    }

    const movedDistance = Math.hypot(event.clientX - gesture.startX, event.clientY - gesture.startY);
    if (!gesture.moved && movedDistance < PAN_MOVE_THRESHOLD_PX) return;

    gesture.moved = true;
    suppressNextInteractionClickRef.current = true;
    event.preventDefault();
    event.stopPropagation();
    renderer.panBy(gesture.lastX - event.clientX, gesture.lastY - event.clientY);
    gesture.lastX = event.clientX;
    gesture.lastY = event.clientY;
  }, [finishFixedLayoutMouseZoomGesture, getFixedLayoutRenderer, scheduleFixedLayoutZoom]);

  const handleFixedLayoutPointerEnd = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType !== 'mouse') return;
    if (finishFixedLayoutMouseZoomGesture(event)) {
      return;
    }

    const gesture = mousePanGestureRef.current;
    if (!gesture?.active || gesture.pointerId !== event.pointerId) return;

    if (gesture.moved) {
      suppressNextInteractionClickRef.current = true;
      markReadingActivity();
      event.preventDefault();
      event.stopPropagation();
    }
    mousePanGestureRef.current = null;
    releasePointerCaptureSafely(event.currentTarget, event.pointerId);
  }, [finishFixedLayoutMouseZoomGesture, markReadingActivity]);

  const handleFixedLayoutLostPointerCapture = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    const panGesture = mousePanGestureRef.current;
    const zoomGesture = mouseZoomGestureRef.current;
    if (event.pointerType === 'mouse' && panGesture?.pointerId === event.pointerId) {
      mousePanGestureRef.current = null;
    }
    if (event.pointerType === 'mouse' && zoomGesture?.pointerId === event.pointerId) {
      finishFixedLayoutMouseZoomGesture(event);
    }
  }, [finishFixedLayoutMouseZoomGesture]);

  const handleControlsOverlayClick = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
    if (suppressNextInteractionClickRef.current) {
      suppressNextInteractionClickRef.current = false;
      event.preventDefault();
      event.stopPropagation();
      return;
    }

    chrome.setShowControls(false);
  }, [chrome]);

  useEffect(() => {
    return () => {
      if (fixedLayoutZoomFrameRef.current !== null) {
        window.cancelAnimationFrame(fixedLayoutZoomFrameRef.current);
      }
    };
  }, []);

  useEffect(() => {
    return () => {
      if (wheelNavigationResetTimerRef.current) {
        clearTimeout(wheelNavigationResetTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!chrome.showControls) return;
    const controlsOverlay = controlsOverlayRef.current;
    if (!controlsOverlay) return;

    const handleControlsOverlayWheel = (event: WheelEvent) => {
      if (event.ctrlKey) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      event.stopPropagation();
    };

    controlsOverlay.addEventListener('wheel', handleControlsOverlayWheel, { passive: false });
    return () => {
      controlsOverlay.removeEventListener('wheel', handleControlsOverlayWheel);
    };
  }, [chrome.showControls]);

  useEffect(() => {
    const unlockWheelNavigationAfterIdle = () => {
      if (wheelNavigationResetTimerRef.current) {
        clearTimeout(wheelNavigationResetTimerRef.current);
      }

      wheelNavigationResetTimerRef.current = setTimeout(() => {
        wheelNavigationCycleLockedRef.current = false;
        wheelNavigationResetTimerRef.current = null;
      }, WHEEL_PAGE_TURN_IDLE_MS);
    };

    const handleWheelNavigation = (event: WheelEvent | React.WheelEvent) => {
      if (isWebtoonMode) {
        if (event.ctrlKey || isReaderPanelOpen || chrome.showControls) return;
        markReadingActivity();
        markUserProgressChange();
        return;
      }

      if (event.ctrlKey) {
        if (effectiveNavMode === 'scroll') return;
        event.preventDefault();
        event.stopPropagation();
        return;
      }

      if (effectiveNavMode === 'scroll') {
        if (hasSelectionRef.current) clearTextSelection();
        markUserProgressChange();
        return;
      }

      if (isEditableKeyboardTarget(event.target)) return;

      if (isReaderPanelOpen) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }

      const absDeltaX = Math.abs(event.deltaX);
      const absDeltaY = Math.abs(event.deltaY);
      if (absDeltaX < WHEEL_PAGE_TURN_MIN_DELTA && absDeltaY < WHEEL_PAGE_TURN_MIN_DELTA) return;

      event.preventDefault();
      event.stopPropagation();
      unlockWheelNavigationAfterIdle();

      if (wheelNavigationCycleLockedRef.current) return;
      wheelNavigationCycleLockedRef.current = true;

      const dominantDelta = absDeltaX > absDeltaY ? event.deltaX : event.deltaY;
      if (hasSelectionRef.current) clearTextSelection();
      markReadingActivity();
      markUserProgressChange();
      if (dominantDelta < 0) prev();
      else next();
    };

    wheelNavigationRef.current = handleWheelNavigation;
    return () => {
      if (wheelNavigationRef.current === handleWheelNavigation) {
        wheelNavigationRef.current = () => undefined;
      }
    };
  }, [
    isReaderPanelOpen,
    markUserProgressChange,
    markReadingActivity,
    next,
    prev,
    effectiveNavMode,
    isWebtoonMode,
    chrome.showControls,
    clearTextSelection,
    hasSelectionRef,
  ]);

  useEffect(() => {
    if (!isLoaded) return;

    const handleKeyboardNavigation = (event: KeyboardEvent) => {
      if (isEditableKeyboardTarget(event.target)) return;

      if (isReaderPanelOpenRef.current) return;

      if (
        isFixedLayout
        && event.ctrlKey
        && !event.altKey
        && !event.metaKey
        && !event.shiftKey
        && (event.key === 'ArrowUp' || event.key === 'ArrowDown')
      ) {
        event.preventDefault();
        markReadingActivity();
        event.stopPropagation();
        adjustFixedLayoutZoom(
          event.key === 'ArrowUp' ? FIXED_LAYOUT_ZOOM_STEP : 1 / FIXED_LAYOUT_ZOOM_STEP,
          { x: window.innerWidth / 2, y: window.innerHeight / 2 },
        );
        return;
      }

      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;

      if (isWebtoonMode && ['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', ' '].includes(event.key)) {
        event.preventDefault();
        const direction = event.key === 'ArrowUp' || event.key === 'PageUp' ? -1 : 1;
        const distance = event.key.startsWith('Arrow') ? 120 : window.innerHeight * 0.8;
        scrollWebtoon(direction * distance, !event.repeat);
        return;
      }

      const keyboardAction = getReaderKeyboardAction(effectiveNavMode, event.key);
      if (!keyboardAction) return;

      if (hasSelectionRef.current) clearTextSelection();

      if (effectiveNavMode === 'scroll') {
        event.preventDefault();
        markReadingActivity();
        const viewportSize = viewRef.current?.renderer?.size ?? window.innerHeight;
        const scrollDistance = Math.min(
          MAX_KEYBOARD_SCROLL_DISTANCE,
          Math.max(MIN_KEYBOARD_SCROLL_DISTANCE, Math.round(viewportSize * KEYBOARD_SCROLL_RATIO))
        );

        markUserProgressChange();
        if (keyboardAction === 'prev') prev(scrollDistance);
        else next(scrollDistance);
        return;
      }

      event.preventDefault();
      if (event.repeat) return;

      markReadingActivity();
      markUserProgressChange();
      if (keyboardAction === 'prev') prev();
      else next();
    };

    keyboardNavigationRef.current = handleKeyboardNavigation;
    window.addEventListener('keydown', handleKeyboardNavigation);
    return () => {
      window.removeEventListener('keydown', handleKeyboardNavigation);
      if (keyboardNavigationRef.current === handleKeyboardNavigation) {
        keyboardNavigationRef.current = () => undefined;
      }
    };
  }, [
    chrome.showBookmarks,
    chrome.showJumpInput,
    chrome.showSearchModal,
    chrome.showSettings,
    chrome.showThemeModal,
    chrome.showToc,
    adjustFixedLayoutZoom,
    isFixedLayout,
    isWebtoonMode,
    scrollWebtoon,
    isLoaded,
    markUserProgressChange,
    markReadingActivity,
    next,
    prev,
    effectiveNavMode,
    clearTextSelection,
    hasSelectionRef,
    viewRef,
  ]);

  const pendingManualJumpRef = useRef<PendingReaderJump | null>(null);

  const performCfiJump = useCallback(async (targetCfi: string, expectedPercent?: number) => {
    if (isProvisionalNavigationActive()) return navigateWithinPreview(() => goToStable(targetCfi));
    const currentLocationCfi = currentAnchorCfi || currentCfi;
    if (!currentCfi) return false;
    const key = `cfi:${targetCfi}`;
    const targetAlreadyCurrent = targetCfi === currentCfi || targetCfi === currentLocationCfi;
    if (!pendingManualJumpRef.current || pendingManualJumpRef.current.key !== key) {
      if (targetAlreadyCurrent) {
        pendingManualJumpRef.current = null;
        return true;
      }
    }
    const startPercent = getCurrentReaderPercent();
    const staged = reuseOrStageReaderJump(
      pendingManualJumpRef.current,
      key,
      startPercent,
      () => stageAutoBookmark(currentLocationCfi, startPercent),
    );
    pendingManualJumpRef.current = staged;

    if (!targetAlreadyCurrent) {
      const finishManualNavigation = beginManualNavigation();
      let committed: boolean;
      try {
        committed = await goTo(targetCfi);
      } finally {
        finishManualNavigation();
      }
      if (!committed) {
        if (pendingManualJumpRef.current?.key === key) pendingManualJumpRef.current = null;
        return false;
      }
    }
    const recentBookmarks = isRecentPositionMove(staged.startPercent, getCurrentReaderPercent())
      ? staged.bookmarks : undefined;
    markReadingActivity();
    markUserProgressChange({
      forceNextRelocateSave: true,
      expectedPercent,
      bookmarks: recentBookmarks,
    });
    const saved = await saveCurrentProgress();
    if (saved) {
      if (recentBookmarks) commitBookmarks(recentBookmarks);
      if (pendingManualJumpRef.current?.key === key) pendingManualJumpRef.current = null;
    }
    return saved;
  }, [isProvisionalNavigationActive, navigateWithinPreview, goToStable, commitBookmarks, currentAnchorCfi, currentCfi, getCurrentReaderPercent, goTo, beginManualNavigation, markReadingActivity, markUserProgressChange, saveCurrentProgress, stageAutoBookmark]);

  const [syncRecoveryBusy, setSyncRecoveryBusy] = React.useState(false);
  const syncRecoveryMoveRef = useRef(false);
  const moveToSyncRecovery = useCallback(async () => {
    if (!syncRecovery || syncRecoveryMoveRef.current || isProvisionalNavigationActive() || syncConflict) return;
    syncRecoveryMoveRef.current = true;
    setSyncRecoveryBusy(true);
    try {
      if (await acceptSyncRecovery()) chrome.setShowBookmarks(false);
    } finally {
      syncRecoveryMoveRef.current = false;
      setSyncRecoveryBusy(false);
    }
  }, [acceptSyncRecovery, chrome, isProvisionalNavigationActive, syncConflict, syncRecovery]);

  const performJump = useCallback(
    (targetCfi: string) => performCfiJump(targetCfi),
    [performCfiJump],
  );

  const performJumpToProgress = useCallback(
    (targetCfi: string, expectedPercent?: number) => performCfiJump(targetCfi, expectedPercent),
    [performCfiJump],
  );

  const performJumpFraction = useCallback(async (fraction: number) => {
    if (isProvisionalNavigationActive()) return navigateWithinPreview(() => goToFractionStable(fraction));
    const targetPct = fraction * 100;
    const key = `fraction:${targetPct.toFixed(6)}`;
    const startPercent = getCurrentReaderPercent();
    const staged = reuseOrStageReaderJump(
      pendingManualJumpRef.current,
      key,
      startPercent,
      () => stageAutoBookmark(currentAnchorCfi || currentCfi, startPercent),
    );
    pendingManualJumpRef.current = staged;

    if (Math.abs(targetPct - totalProgress) >= 0.05) {
      const finishManualNavigation = beginManualNavigation();
      let committed: boolean;
      try {
        committed = await goToFraction(fraction);
      } finally {
        finishManualNavigation();
      }
      if (!committed) {
        if (pendingManualJumpRef.current?.key === key) pendingManualJumpRef.current = null;
        return false;
      }
    }
    const recentBookmarks = isRecentPositionMove(staged.startPercent, getCurrentReaderPercent())
      ? staged.bookmarks : undefined;
    markReadingActivity();
    markUserProgressChange({
      forceNextRelocateSave: true,
      expectedPercent: targetPct,
      bookmarks: recentBookmarks,
    });
    const saved = await saveCurrentProgress();
    if (saved) {
      if (recentBookmarks) commitBookmarks(recentBookmarks);
      if (pendingManualJumpRef.current?.key === key) pendingManualJumpRef.current = null;
    }
    return saved;
  }, [isProvisionalNavigationActive, navigateWithinPreview, goToFractionStable, commitBookmarks, currentAnchorCfi, currentCfi, getCurrentReaderPercent, goToFraction, beginManualNavigation, markReadingActivity, markUserProgressChange, saveCurrentProgress, stageAutoBookmark, totalProgress]);

  const handleJump = useCallback(async () => {
    const trimmed = chrome.jumpInput.trim();
    if (!trimmed) return;

    if (trimmed.startsWith('epubcfi(')) {
      if (!await performJump(trimmed)) return;
    } else {
      const pct = parseFloat(trimmed.replace('%', ''));
      if (!Number.isNaN(pct)) {
        if (!await performJumpFraction(Math.min(100, Math.max(0, pct)) / 100)) return;
      }
    }

    chrome.closeJumpInput();
  }, [chrome, performJump, performJumpFraction]);

  return (
    <div
      ref={readerShellRef}
      data-reader-shell="true"
      tabIndex={-1}
      className={`h-screen w-screen ${theme.bg} ${theme.text} transition-colors duration-300 select-none overflow-hidden`}
      style={readerShellStyle}
    >
      {!isLoaded && (
        <div className={`absolute inset-0 z-[100] flex flex-col items-center justify-center gap-5 ${theme.bg} text-xs font-black uppercase tracking-widest`}>
          <p className="opacity-50" role="status" aria-live="polite">
            {book.readerFormat === 'pdf'
              ? 'PDF 준비 중...'
              : isFixedLayout ? '압축 파일 확인 중...' : 'Loading...'}
          </p>
          <button
            type="button"
            onClick={handleReaderBack}
            className={`rounded-xl border ${theme.border} px-4 py-3 text-xs font-bold normal-case tracking-normal opacity-100`}
          >
            서재로 돌아가기
          </button>
        </div>
      )}

      <div
        ref={containerRef}
        data-reader-content="true"
        inert={autoReadContent ? true : undefined}
        aria-hidden={autoReadContent ? true : undefined}
        className="w-full h-full"
        style={{
          boxSizing: 'border-box',
          paddingBlock: `${readerEdgePadding}px`,
          position: 'relative',
          filter: autoReadContent ? 'blur(6px)' : undefined,
        }}
        onClick={isFixedLayout ? undefined : handleInteraction}
      />

      {isLoaded && isFixedLayout && !isWebtoonMode && effectiveNavMode !== 'scroll' && (
        <div
          data-reader-interaction-overlay="true"
          className="fixed inset-0 z-10"
          style={{
            background: 'transparent',
            touchAction: isFixedLayout ? 'none' : 'auto',
          }}
          onClick={handleInteraction}
          onTouchStart={handleFixedLayoutTouchStart}
          onTouchMove={handleFixedLayoutTouchMove}
          onTouchEnd={handleFixedLayoutTouchEnd}
          onTouchCancel={handleFixedLayoutTouchEnd}
          onPointerDown={handleFixedLayoutPointerDown}
          onPointerMove={handleFixedLayoutPointerMove}
          onPointerUp={handleFixedLayoutPointerEnd}
          onPointerCancel={handleFixedLayoutPointerEnd}
          onLostPointerCapture={handleFixedLayoutLostPointerCapture}
          onWheel={(event) => wheelNavigationRef.current(event)}
        />
      )}

      {chrome.showControls && isFixedLayout && (
        <div
          ref={controlsOverlayRef}
          data-reader-controls-overlay="true"
          className="fixed inset-0 z-40 touch-none"
          style={{ background: 'transparent' }}
          onClick={handleControlsOverlayClick}
          onTouchStart={handleFixedLayoutTouchStart}
          onTouchMove={handleFixedLayoutTouchMove}
          onTouchEnd={handleFixedLayoutTouchEnd}
          onTouchCancel={handleFixedLayoutTouchEnd}
          onPointerDown={handleFixedLayoutPointerDown}
          onPointerMove={handleFixedLayoutPointerMove}
          onPointerUp={handleFixedLayoutPointerEnd}
          onPointerCancel={handleFixedLayoutPointerEnd}
          onLostPointerCapture={handleFixedLayoutLostPointerCapture}
        />
      )}

      {isLoaded && selectedText && !isReaderPanelOpen && !isFixedLayout && (
        <TextSelectionMenu
          selection={selectedText}
          feedback={selectionFeedback}
          canShare={canShareSelection}
          theme={theme}
          palette={palette}
          onCopy={() => void copySelection()}
          onShare={() => void shareSelection()}
          onTranslate={() => {
            tts.stop();
            translateSelection(selectedText);
          }}
          onDictionary={() => {
            tts.stop();
            lookupSelection(selectedText);
          }}
          onSpeak={() => tts.speakSelection(selectedText)}
          onHighlight={(colorId) => void createHighlight(selectedText, colorId)}
        />
      )}

      {isLoaded && activeHighlight && !isReaderPanelOpen && !isFixedLayout && (
        <HighlightActionMenu
          annotation={activeHighlight.annotation}
          theme={theme}
          palette={palette}
          x={activeHighlight.x}
          top={activeHighlight.top}
          bottom={activeHighlight.bottom}
          onChangeColor={(colorId) => void changeActiveColor(colorId)}
          onEditNote={() => {
            setEditingAnnotationId(activeHighlight.annotation.id);
            closeActiveHighlight();
          }}
          onDelete={() => void deleteActiveHighlight()}
          onClose={closeActiveHighlight}
        />
      )}

      {annotationFeedback && (
        <div
          data-reader-annotation-feedback="true"
          role="status"
          aria-live="polite"
          className={`fixed bottom-[calc(env(safe-area-inset-bottom)+3.5rem)] left-1/2 z-[82] flex max-w-[calc(100vw-24px)] -translate-x-1/2 items-center gap-2 rounded-2xl border ${theme.border} ${theme.bg} ${theme.text} px-4 py-2 text-center text-xs font-bold shadow-2xl`}
        >
          <span>{annotationFeedback}</span>
          {canUndoAnnotation && (
            <button
              type="button"
              onClick={() => void undoLastMutation()}
              className="min-h-11 shrink-0 rounded-full px-3 text-accent-500 hover:bg-black/5 active:scale-95 dark:hover:bg-white/10"
            >
              실행 취소
            </button>
          )}
        </div>
      )}

      {tts.feedback && (
        <div
          data-reader-tts-feedback="true"
          role="status"
          aria-live="polite"
          className={`fixed bottom-[calc(env(safe-area-inset-bottom)+3.5rem)] left-1/2 z-[83] max-w-[calc(100vw-24px)] -translate-x-1/2 rounded-2xl border ${theme.border} ${theme.bg} ${theme.text} px-4 py-3 text-center text-xs font-bold shadow-2xl`}
        >
          {tts.feedback}
        </div>
      )}

      {isLoaded && (
        <ReaderStatusBar
          theme={theme}
          currentChapter={currentChapter}
          totalProgress={totalProgress}
          readingTime={currentBookReadingTime}
          onOpenJump={chrome.openJumpInput}
        />
      )}

      {tts.state.mode && (
        <ReaderTtsControls
          state={tts.state}
          voices={tts.voices}
          settings={settings}
          theme={theme}
          onUpdateSettings={onUpdateSettings}
          onTogglePause={tts.togglePause}
          onPrevious={tts.previous}
          onNext={tts.next}
          onStop={tts.stop}
          canPrevious={tts.canPrevious}
          canNext={tts.canNext}
          windowSize={tts.windowSize}
          resumeAvailable={Boolean(tts.resumeCursor)}
          sleepTimerEndsAt={tts.sleepTimerEndsAt}
          sleepTimerMinutes={tts.sleepTimerMinutes}
          onStartChapter={tts.speakChapterFromCurrentPosition}
          onResumeChapter={() => { void tts.resumeChapter(); }}
          onSetSleepTimer={tts.setSleepTimer}
        />
      )}

      {autoReadContent && (
        <ReaderAutoReadModal
          content={autoReadContent}
          chapter={currentChapter}
          theme={theme}
          fontFamily={READER_FONT_FAMILIES[settings.fontFamily]}
          loadNextChapter={loadNextAutoReadChapter}
          registerClose={registerAutoReadClose}
          onClose={(position) => {
            const session = autoReadSessionRef.current;
            autoReadSessionRef.current = null;
            setAutoReadContent(null);
            if (!position || session?.content !== autoReadContent || session.view !== viewRef.current
              || session.cfi !== session.view.lastLocation?.cfi || session.anchorCfi !== session.view.lastLocation?.anchorCfi) return;
            try {
              const range = position.content.getRange(position.index);
              if (!range) return;
              const cfi = session.view.getCFI(position.content.sectionIndex, range);
              void performCfiJump(cfi).then((saved) => {
                if (!saved) showSelectionFeedback('자동읽기 위치 이동 또는 저장을 완료하지 못했습니다');
              }).catch(() => showSelectionFeedback('자동읽기 위치 이동 또는 저장을 완료하지 못했습니다'));
            } catch {
              showSelectionFeedback('자동읽기 위치를 확인하지 못했습니다');
            }
          }}
        />
      )}

      <ReaderToolbar
        theme={theme}
        menuStyle={settings.shelfDockStyle}
        bookName={book.name}
        showControls={(chrome.showControls || pendingSliderMove !== null || isSliderPreviewing) && !shouldHideReaderChrome}
        sliderProgress={sliderProgress}
        isSliderPreviewing={isSliderPreviewing}
        sliderPreviewChapter={sliderTargetChapter}
        bookmarkCount={bookmarks.filter((bookmark) => bookmark.type === 'manual').length}
        annotationCount={annotations.length}
        ttsSupported={tts.supported}
        ttsActive={Boolean(tts.state.mode)}
        isFixedLayout={isFixedLayout}
        webtoonMode={isWebtoonMode}
        onToggleWebtoonMode={book.readerFormat === 'archive' ? () => onUpdateSettings({ archiveWebtoonMode: !isWebtoonMode }) : undefined}
        landscapeTwoPage={effectiveNavMode !== 'scroll' && settings.landscapeTwoPage}
        onBack={chrome.handleUIBack}
        onOpenSearch={() => chrome.setShowSearchModal(true)}
        onOpenSettings={() => chrome.setShowSettings(true)}
        onOpenTheme={() => chrome.setShowThemeModal(true)}
        onOpenBookmarks={() => chrome.setShowBookmarks(true)}
        onOpenToc={() => chrome.setShowToc(true)}
        onOpenTts={() => {
          tts.speakChapterFromCurrentPosition();
        }}
        onOpenAutoRead={openAutoRead}
        onOpenStatistics={() => {
          void flushReadingSession().then(onOpenStatistics).catch((error) => {
            console.error('[ReadingStatistics] active session flush failed:', error);
            onOpenStatistics();
          });
        }}
        onOpenBookInfo={() => {
          void flushReadingSession().catch((error) => {
            console.error('[BookInfo] active session flush failed:', error);
          }).finally(openBookInfo);
        }}
        onProgressSliderStart={beginSliderMove}
        onProgressSliderPreview={previewSliderMove}
        onProgressSliderCommit={commitSliderMove}
        onProgressSliderCancel={cancelSliderPreview}
      />

      {isLoaded && !isFixedLayout && currentCfi && (
        <EditionSearch target={book} books={libraryBooks} progress={libraryProgress} owner={ownerKey}
          request={editionSearch} viewRef={viewRef} notify={showSelectionFeedback}
          onMatch={match => {
            if (isReaderPanelOpen || isProvisionalNavigationActive() || tts.state.mode || syncRecoveryVisible) return;
            if (editionSearch || isQuietResumeEligible()) setEditionMatch(match);
          }} />
      )}
      {editionMatch && !syncConflict && !interactionBlocked && (
        <EditionDialog match={editionMatch} theme={theme} onClose={() => setEditionMatch(null)}
          onWarning={showSelectionFeedback}
          onJump={() => isProvisionalNavigationActive() ? Promise.resolve(false) : performCfiJump(editionMatch.cfi)} />
      )}

      {showBookInfo && (
        <BookInfoModal
          book={book}
          ownerKey={ownerKey}
          progress={{
            bookId: book.id,
            cfi: currentCfi,
            anchorCfi: currentAnchorCfi || undefined,
            progressPercent: totalProgress,
            lastRead: bookInfoLastRead,
            bookmarks,
          }}
          isDownloaded={bookInfoDownloaded}
          isOfflineMode={isOfflineMode}
          theme={theme}
          catalog={readerCatalog.booksById.get(book.id)}
          catalogState={readerCatalog.state}
          onCatalogRefresh={readerCatalog.retry}
          showManagementActions={false}
          editions={editionSources(ownerKey, book, libraryBooks, libraryProgress, true)}
          onEdition={source => {
            setShowBookInfo(false);
            setEditionSearch(source);
          }}
          onClose={() => setShowBookInfo(false)}
        />
      )}

      {chrome.showSettings && (
        <SettingsModal
          settings={settings}
          onUpdateSettings={onUpdateSettings}
          onClose={() => chrome.setShowSettings(false)}
          theme={theme}
          isFixedLayout={isFixedLayout}
          annotationPalette={palette}
          onUpdatePaletteItem={updatePaletteItem}
          onResetPalette={resetPalette}
        />
      )}

      {chrome.showThemeModal && (
        <ThemeModal
          settings={settings}
          onUpdateSettings={onUpdateSettings}
          onClose={() => chrome.setShowThemeModal(false)}
          theme={theme}
        />
      )}

      {chrome.showBookmarks && (
        <BookmarkModal
          syncRecovery={syncRecovery ? { percent: syncRecovery.percent, busy: syncRecoveryBusy || Boolean(pendingSliderMove) || Boolean(syncConflict), onMove: () => { void moveToSyncRecovery(); } } : null}
          bookmarks={bookmarks}
          annotations={annotations}
          annotationPalette={palette}
          annotationsEnabled={!isFixedLayout}
          theme={theme}
          onClose={() => chrome.setShowBookmarks(false)}
          onAdd={addBookmark}
          onDelete={deleteBookmark}
          onJump={(cfi, progressPercent) => {
            void performJumpToProgress(cfi, progressPercent).then((committed) => {
              if (committed) chrome.setShowBookmarks(false);
            });
          }}
          onEditAnnotationNote={(annotation) => setEditingAnnotationId(annotation.id)}
          onChangeAnnotationColors={(ids, colorId) => changeAnnotationColors(ids, colorId)}
          onDeleteAnnotations={(ids) => deleteAnnotations(ids)}
          annotationMutationBusy={isAnnotationMutating}
          annotationFeedback={annotationFeedback}
          canUndoAnnotation={canUndoAnnotation}
          onUndoAnnotation={() => { void undoLastMutation(); }}
          onJumpToAnnotation={(annotation) => {
            void performJumpToProgress(
              annotation.rangeCfi,
              annotation.progressPercent ?? undefined,
            ).then((committed) => {
              if (!committed) return;
              chrome.setShowBookmarks(false);
              window.requestAnimationFrame(() => flashAnnotation(annotation.id));
            });
          }}
        />
      )}

      {editingAnnotationId && (() => {
        const annotation = annotations.find(({ id }) => id === editingAnnotationId);
        return annotation ? (
          <AnnotationNoteDialog
            annotation={annotation}
            paletteItem={getAnnotationPaletteItem(palette, annotation.colorId)}
            theme={theme}
            onClose={() => setEditingAnnotationId(null)}
            onSave={(note) => updateAnnotationNote(annotation.id, note)}
          />
        ) : null;
      })()}

      {translation && (
        <TranslationDialog
          state={translation}
          theme={theme}
          onClose={closeTranslation}
          onCopy={copyTranslation}
          onSaveNote={saveTranslationToAnnotationNote}
          onOpenExternal={openTranslationFallback}
          returnFocusRef={readerShellRef}
        />
      )}

      {chrome.showToc && (
        <TocModal
          toc={toc}
          theme={theme}
          onClose={() => chrome.setShowToc(false)}
          onJump={(href, progressPercent) => {
            void performJumpToProgress(href, progressPercent).then((committed) => {
              if (committed) chrome.setShowToc(false);
            });
          }}
          currentChapter={currentChapter}
        />
      )}

      {!isFixedLayout && chrome.showSearchModal && (
        <EpubSearchModal
          theme={theme}
          onClose={() => chrome.setShowSearchModal(false)}
          onSelect={(cfi, progressPercent) => {
            void performJumpToProgress(cfi, progressPercent).then((committed) => {
              if (committed) chrome.setShowSearchModal(false);
            });
          }}
          onSearch={searchBook}
          onClear={clearSearch}
        />
      )}

      {chrome.showJumpInput && (
        <JumpDialog
          theme={theme}
          value={chrome.jumpInput}
          onChange={chrome.setJumpInput}
          onSubmit={handleJump}
          onClose={chrome.closeJumpInput}
        />
      )}

      <ProgressContentPreview
        viewRef={viewRef}
        percent={sliderProgress}
        visible={isSliderPreviewing}
        chapter={sliderTargetChapter}
        theme={theme}
      />
      {pendingSliderMove && (
        <ProgressJumpConfirmDialog
          theme={theme}
          targetPercent={pendingSliderMove.targetPercent}
          targetChapter={pendingSliderTargetChapter}
          resolving={isSliderMoveCommitting}
          error={sliderMoveError}
          onCancel={cancelSliderMove}
          onConfirm={() => { void confirmSliderMove(); }}
        />
      )}

      <SyncRecoveryNotice
        key={syncRecovery?.identity ?? 'none'}
        visible={syncRecoveryVisible && Boolean(syncRecovery) && !syncConflict && outboxProgressConflictRevision === undefined
          && !isReaderPanelOpen && !pendingSliderMove && !chrome.showControls}
        percent={syncRecovery?.percent}
        feedback={syncRecoveryFeedback}
        busy={syncRecoveryBusy}
        onMove={() => { void moveToSyncRecovery(); }}
        onDismiss={hideSyncRecovery}
      />
      {syncConflict && (
        <SyncConflictDialog
          theme={theme}
          syncConflict={syncConflict}
          feedback={syncConflictFeedback}
          resolving={resolvingSyncConflict}
          onDismiss={dismissSyncConflict}
          onAccept={acceptSyncConflict}
        />
      )}
    </div>
  );
};

export default EpubReaderInner;
