'use client';

import React, { useState } from 'react';
import { Trash2 } from 'lucide-react';
import type {
  Annotation,
  AnnotationPaletteItem,
  Bookmark,
  HighlightColorId,
  ThemeClasses,
} from '../types';
import { getRecentAutoBookmarks } from '../lib/readerNavigationCommit';
import { AnnotationPanel } from './AnnotationModal';
import { ReaderModalFrame } from './reader/ReaderModalFrame';
import { MenuSheetHeader } from './MenuSheetHeader';

interface BookmarkModalProps {
  syncRecovery?: { percent: number; busy: boolean; onMove: () => void } | null;
  bookmarks: Bookmark[];
  annotations: Annotation[];
  annotationPalette: AnnotationPaletteItem[];
  annotationsEnabled: boolean;
  theme: ThemeClasses;
  onClose: () => void;
  onAdd: () => void;
  onDelete: (id: string) => void;
  onJump: (cfi: string, progressPercent?: number) => void;
  onJumpToAnnotation: (annotation: Annotation) => void;
  onEditAnnotationNote: (annotation: Annotation) => void;
  onChangeAnnotationColors: (
    annotationIds: string[],
    colorId: HighlightColorId,
  ) => Promise<boolean>;
  onDeleteAnnotations: (annotationIds: string[]) => Promise<boolean>;
  annotationMutationBusy: boolean;
  annotationFeedback: string;
  canUndoAnnotation: boolean;
  onUndoAnnotation: () => void;
}

type RecordsTab = 'bookmarks' | 'recent' | 'annotations';

const LOCAL_MANUAL_BOOKMARK_ADD_LIMIT = 5;

export const BookmarkModal: React.FC<BookmarkModalProps> = ({
  syncRecovery,
  bookmarks,
  annotations,
  annotationPalette,
  annotationsEnabled,
  theme,
  onClose,
  onAdd,
  onDelete,
  onJump,
  onJumpToAnnotation,
  onEditAnnotationNote,
  onChangeAnnotationColors,
  onDeleteAnnotations,
  annotationMutationBusy,
  annotationFeedback,
  canUndoAnnotation,
  onUndoAnnotation,
}) => {
  const [activeTab, setActiveTab] = useState<RecordsTab>('bookmarks');
  const manualBookmarks = bookmarks
    .filter((bookmark) => bookmark.type === 'manual')
    .sort((a, b) => b.createdAt - a.createdAt);
  const autoBookmarks = getRecentAutoBookmarks(bookmarks);
  const tabs: { id: RecordsTab; label: string; count: number }[] = [
    { id: 'bookmarks', label: '책갈피', count: manualBookmarks.length },
    { id: 'recent', label: '최근', count: autoBookmarks.length },
  ];
  if (annotationsEnabled) tabs.push({ id: 'annotations', label: '주석', count: annotations.length });
  const localAddLimitReached = manualBookmarks.length >= LOCAL_MANUAL_BOOKMARK_ADD_LIMIT;

  return (
    <ReaderModalFrame
      ariaLabel={annotationsEnabled ? "책갈피, 최근 이동 기록, 주석" : "책갈피와 최근 이동 기록"}
      menuSheet
      theme={theme}
      onClose={onClose}
      size="content"
      placement="center"
      className="flex h-[34rem] max-h-[85vh] flex-col"
    >
      <MenuSheetHeader kind="bookmarks" title="책갈피" onClose={onClose} borderClass={theme.border} secondaryClass={theme.secondary} />

      <div
        role="tablist"
        aria-label="읽기 기록"
        className={`grid shrink-0 ${annotationsEnabled ? 'grid-cols-3' : 'grid-cols-2'} gap-1 px-2.5 pb-1`}
      >
        {tabs.map(({ id, label, count }) => (
          <button
            type="button"
            role="tab"
            key={id}
            aria-selected={activeTab === id}
            data-reader-records-tab={id}
            onClick={() => setActiveTab(id)}
            className="reader-choice flex min-h-11 items-center justify-center gap-1 rounded-full px-1 text-sm font-semibold"
          >
            {label}
            {count > 0 && <span className="text-[10px] tabular-nums">{count}</span>}
          </button>
        ))}
      </div>

      {activeTab === 'annotations' && annotationsEnabled ? (
        <AnnotationPanel
          annotations={annotations}
          palette={annotationPalette}
          theme={theme}
          onEditNote={onEditAnnotationNote}
          onChangeColors={onChangeAnnotationColors}
          onDelete={onDeleteAnnotations}
          mutationBusy={annotationMutationBusy}
          feedback={annotationFeedback}
          canUndo={canUndoAnnotation}
          onUndo={onUndoAnnotation}
          onJump={onJumpToAnnotation}
        />
      ) : activeTab === 'bookmarks' ? (
        <div data-reader-bookmark-panel="true" className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
          <section className="space-y-2">
            {manualBookmarks.length >= LOCAL_MANUAL_BOOKMARK_ADD_LIMIT - 1 && (
              <p className="text-right text-xs app-menu-secondary">이 기기 추가 한도 {manualBookmarks.length}/{LOCAL_MANUAL_BOOKMARK_ADD_LIMIT}</p>
            )}
            <button
              type="button"
              onClick={onAdd}
              disabled={localAddLimitReached}
              className="reader-group flex min-h-11 w-full items-center justify-center text-sm font-semibold hover:bg-current/10 disabled:opacity-50"
            >
              {localAddLimitReached ? '이 기기에서 더 추가할 수 없습니다' : '+ 현재 위치 추가하기'}
            </button>

            <div className="mt-2 divide-y divide-current/10">
              {manualBookmarks.map((bookmark) => (
                <div key={bookmark.id} className="group relative">
                  <button
                    type="button"
                    onClick={() => onJump(bookmark.cfi, bookmark.progressPercent)}
                    className="app-menu-sheet-section flex w-full gap-2.5 overflow-hidden rounded-xl border border-white/5 p-2.5 pr-12 text-left transition-transform hover:brightness-110 active:scale-95"
                  >
                    <div className={`w-1.5 self-stretch rounded-full ${bookmark.color}`} />
                    <div className="min-w-0 flex-1">
                      <p className="line-clamp-2 font-serif text-xs leading-snug opacity-90">&ldquo;{bookmark.name}&rdquo;</p>
                      <p className="mt-1 flex items-center gap-1.5 font-sans text-[9px]">
                        <span className="app-menu-secondary">{new Date(bookmark.createdAt).toLocaleString()}</span>
                        <span className="size-1 rounded-full bg-current opacity-20" />
                        <span className="rounded bg-accent-500/10 px-1.5 py-0.5 text-[10px] font-bold text-accent-500">
                          {bookmark.progressPercent !== undefined ? `${bookmark.progressPercent.toFixed(1)}%` : 'CFI'}
                        </span>
                      </p>
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={(event) => {
                      event.stopPropagation();
                      onDelete(bookmark.id);
                    }}
                    aria-label="책갈피 삭제"
                    className="absolute right-1.5 top-1/2 flex size-10 -translate-y-1/2 items-center justify-center rounded-full bg-black/20 text-red-400 opacity-60 hover:opacity-100"
                  >
                    <Trash2 size={16} />
                  </button>
                </div>
              ))}
              {manualBookmarks.length === 0 && (
                <p className="py-2 text-center text-[11px] app-menu-secondary">저장된 책갈피가 없습니다.</p>
              )}
            </div>
          </section>
        </div>
      ) : (
        <div data-reader-recent-panel="true" className="min-h-0 flex-1 space-y-2 overflow-y-auto p-3">
          {syncRecovery && (
            <button type="button" disabled={syncRecovery.busy} onClick={syncRecovery.onMove}
              className="app-menu-sheet-section flex min-h-11 w-full items-center justify-between rounded-xl border border-white/5 p-2.5 text-xs font-bold disabled:opacity-50">
              <span>동기화 지점으로 이동</span><span className="text-accent-500">{syncRecovery.percent.toFixed(1)}%</span>
            </button>
          )}
          {autoBookmarks.length > 0 ? autoBookmarks.map((bookmark) => (
            <button
              type="button"
              key={bookmark.id}
              onClick={() => onJump(bookmark.cfi, bookmark.progressPercent)}
              className="app-menu-sheet-section flex w-full gap-2.5 rounded-xl border border-white/5 p-2.5 text-left transition-transform hover:brightness-110 active:scale-95"
            >
              <div className="w-1.5 self-stretch rounded-full bg-slate-500" />
              <div className="min-w-0 flex-1">
                <p className="line-clamp-2 font-serif text-xs leading-snug opacity-90">&ldquo;{bookmark.name}&rdquo;</p>
                <p className="mt-1 flex items-center gap-1.5 font-sans text-[9px]">
                  <span className="app-menu-secondary">{new Date(bookmark.createdAt).toLocaleString()}</span>
                  <span className="size-1 rounded-full bg-current opacity-20" />
                  <span className="rounded bg-accent-500/10 px-1.5 py-0.5 text-[10px] font-bold text-accent-500">
                    {bookmark.progressPercent !== undefined ? `${bookmark.progressPercent.toFixed(1)}%` : 'CFI'}
                  </span>
                </p>
              </div>
            </button>
          )) : (
            <p className={`app-menu-sheet-section rounded-xl border ${theme.border} py-2.5 text-center text-[11px] app-menu-secondary`}>최근 이동 기록이 없습니다.</p>
          )}
        </div>
      )}
    </ReaderModalFrame>
  );
};
