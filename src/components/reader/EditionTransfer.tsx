import { useEffect, useEffectEvent, useState, type RefObject } from 'react';
import type { FoliateViewElement } from '../../hooks/foliate/types';
import { ownerRuntime } from '../../lib/ownerRuntime';
import { editionSources, rememberTransfer, type EditionSource } from '../../lib/editionTransfer';
import type { Book, ThemeClasses, UserProgress } from '../../types';
import { ReaderModalFrame } from './ReaderModalFrame';

export type EditionMatch = { source: EditionSource; cfi: string; excerpt: string };

export function EditionSearch({ target, owner, books, progress, request, viewRef, onMatch, notify }: {
  target: Book;
  owner: string;
  books: Book[];
  progress: Record<string, UserProgress>;
  request?: EditionSource;
  viewRef: RefObject<FoliateViewElement | null>;
  onMatch: (match: EditionMatch) => void;
  notify: (message: string) => void;
}) {
  // Snapshot the library only at open or on explicit retry, not on each save.
  const deliver = useEffectEvent(onMatch);
  const run = useEffectEvent(async (signal: AbortSignal) => {
    const view = viewRef.current;
    const account = ownerRuntime.capture();
    const current = () => !signal.aborted && ownerRuntime.isCurrent(account) && view === viewRef.current;
    if (!view || account?.ownerKey !== owner) return;
    const candidates = editionSources(owner, target, books, progress, Boolean(request));
    if (request && !candidates.some(item => item.key === request.key)) {
      notify('가져올 수 있는 읽기 위치가 없습니다.');
      return;
    }
    for (const source of candidates) {
      if (request && request.key !== source.key) continue;
      if (!current()) return;
      try {
        const { findEditionPosition } = await import('../../lib/editionPassage');
        const result = await findEditionPosition(source, view, signal);
        if (!current()) return;
        if (result) {
          deliver({ source, ...result });
          return;
        }
        if (result === null) {
          rememberTransfer(source.key, 'unmatched');
          if (request) notify('일치하는 위치를 하나로 확인할 수 없습니다.');
          continue;
        }
      } catch {
        // An unavailable file or interrupted read is not a negative match.
      }
      if (request && current()) notify('원본을 이 기기에 저장하고 읽기 위치를 확인한 뒤 다시 시도해 주세요.');
    }
  });
  useEffect(() => {
    const controller = new AbortController();
    const unregister = ownerRuntime.registerDisposer(() => controller.abort());
    const timer = window.setTimeout(() => void run(controller.signal), 0);
    return () => {
      clearTimeout(timer);
      controller.abort();
      unregister();
    };
  }, [request]);
  return null;
}

export function EditionDialog({ match, theme, onClose, onJump, onWarning }: {
  match: EditionMatch;
  theme: ThemeClasses;
  onClose: () => void;
  onJump: () => Promise<boolean>;
  onWarning: (message: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const { source, excerpt } = match;
  const finish = (decision: 'imported' | 'declined') => {
    if (!rememberTransfer(source.key, decision)) onWarning('이 기기에 선택을 저장하지 못했습니다.');
    onClose();
  };
  const accept = async () => {
    setBusy(true);
    try {
      if (await onJump()) { finish('imported'); return; }
    } catch { /* Keep the prompt available for retry. */ }
    setBusy(false);
    setError(true);
  };
  return (
    <ReaderModalFrame theme={theme} ariaLabel="읽기 위치 가져오기" placement="center"
      onClose={onClose} dismissible={!busy} className="max-h-[85dvh] overflow-y-auto p-5">
      <h2 className="text-lg font-bold">다른 파일에서 읽던 곳이 있어요</h2>
      <p className="mt-3 break-all text-sm font-semibold">{source.book.name}</p>
      <p className="mt-1 text-xs opacity-70">{source.position.progressPercent.toFixed(1)}% · {new Date(source.position.lastRead).toLocaleDateString('ko-KR')}</p>
      <blockquote className="my-4 line-clamp-4 rounded-xl bg-current/5 p-3 text-sm leading-relaxed">{excerpt}</blockquote>
      <p className="text-sm">이 책의 읽기 위치만 한 번 바꿉니다. 이후 두 파일의 기록은 따로 저장됩니다.</p>
      {error && <p role="alert" className="mt-2 text-sm">이동 또는 저장을 완료하지 못했습니다.</p>}
      <div className="mt-5 flex flex-wrap items-center justify-end gap-2 text-sm font-semibold">
        <button disabled={busy} className="mr-auto min-h-11 opacity-75" onClick={() => finish('declined')}>다시 보지 않음</button>
        <button disabled={busy} className="min-h-11 px-2" onClick={onClose}>나중에</button>
        <button disabled={busy} className="min-h-11 rounded-full bg-accent-500/15 px-4 text-accent-500" onClick={accept}>
          {busy ? '이동 중…' : '이어 읽기'}
        </button>
      </div>
    </ReaderModalFrame>
  );
}
