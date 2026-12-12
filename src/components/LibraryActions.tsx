import { useMemo, useRef } from 'react';
import { ArrowRight, BookOpen, Cloud, HardDrive, Settings, Smartphone, UserRound, X } from 'lucide-react';
import type { Book, UserProgress } from '../types';
import { useBookTitleDisplay } from '../contexts/BookTitleDisplayContext';

export interface AccountActions {
  isGuest: boolean;
  isOfflineMode: boolean;
  userEmail: string;
  onLogin: () => void;
  onLogout: () => void;
  onToggleCloud: () => void;
}

export function LibraryActions({ account, onManage, onSettings, onProfile, onStatistics }: {
  account: AccountActions;
  onManage: () => void;
  onSettings: () => void;
  onProfile?: () => void;
  onStatistics?: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const { isGuest, isOfflineMode, userEmail, onLogin, onLogout, onToggleCloud } = account;
  const status = isGuest ? '게스트' : isOfflineMode ? '로그인 · 로컬 서재' : '로그인 · Drive 연결됨';
  const Badge = isOfflineMode ? Smartphone : Cloud;
  const action = (label: string, run: () => void) => (
    <button type="button" className="min-h-11 w-full rounded-xl bg-current/5 px-4 text-sm font-semibold hover:bg-current/10"
      aria-label={label} onClick={() => { dialog.current?.close(); run(); }}>{label}</button>
  );
  return <>
    <div role="group" aria-label="서재 바로가기" data-shelf-mobile-layout-controls="true"
      className="shelf-mobile-header-pill pointer-events-auto flex h-12 shrink-0 items-center gap-0.5 px-1 md:h-14 md:gap-1 md:px-2 md:[&>button]:size-11 md:[&>button>svg:first-child]:size-[26px] [&>button]:relative [&>button]:grid [&>button]:size-10 [&>button]:place-items-center [&>button]:rounded-full [&>button]:opacity-75 [&>button:hover]:bg-current/10 [&>button:hover]:opacity-100 [&>button:focus-visible]:opacity-100">
      <button type="button" data-shelf-auth-control="true" aria-label="계정 정보" title={status}
        onClick={() => dialog.current?.showModal()}>
        <UserRound size={23} className={isGuest ? '' : 'text-accent-500'} />
        {!isGuest && <Badge size={14} className="absolute right-0.5 bottom-1 rounded bg-[var(--viewer-theme-bg)] text-accent-500" />}
      </button>
      <button type="button" aria-label="오프라인 도서" title="Manage Offline Books" onClick={onManage}><HardDrive size={23} /></button>
      <button type="button" aria-label="사이트 설정" title="Change Theme" onClick={onSettings}><Settings size={23} /></button>
    </div>
    <dialog ref={dialog} aria-label="계정 정보" className="pointer-events-auto m-auto w-[min(90vw,22rem)] rounded-3xl bg-[var(--viewer-theme-bg)] p-5 text-[var(--viewer-theme-text)] shadow-xl backdrop:bg-black/50"
      onClick={event => { if (event.target === event.currentTarget) dialog.current?.close(); }}>
      <div className="space-y-2">
        <div className="flex items-center justify-between"><h2 className="text-lg font-semibold">계정 정보</h2>
          <button type="button" aria-label="계정 정보 닫기" className="grid size-10 place-items-center" onClick={() => dialog.current?.close()}><X size={20} /></button>
        </div>
        <div className="pb-3 text-sm"><p className="text-accent-500">{status}</p>
          {!isGuest && <p className="mt-1 break-all opacity-70">{userEmail}</p>}
        </div>
        {!isGuest && action(isOfflineMode ? 'Google Drive 연결' : 'Google Drive 연결 해제', onToggleCloud)}
        {onProfile && action('마이페이지 설정', onProfile)}
        {onStatistics && action('독서 통계', onStatistics)}
        {isGuest ? action('Google 계정으로 로그인', onLogin) : action('로그아웃', onLogout)}
      </div>
    </dialog>
  </>;
}

export function ResumeBook({ books, progress, onOpen }: {
  books: Book[];
  progress: Record<string, UserProgress>;
  onOpen: (book: Book) => void;
}) {
  const format = useBookTitleDisplay();
  const latest = useMemo(() => books.reduce<Book | undefined>((last, book) => {
    const position = progress[book.id];
    if (!position?.lastRead || (!position.cfi && !position.anchorCfi && !(position.progressPercent > 0))) return last;
    return !last || position.lastRead > progress[last.id].lastRead ? book : last;
  }, undefined), [books, progress]);
  if (!latest) return null;
  const percent = Math.min(100, Math.max(0, progress[latest.id].progressPercent || 0));
  return <button type="button" onClick={() => onOpen(latest)}
    className="app-menu-dock pointer-events-auto mb-2 flex min-h-14 w-full items-center gap-3 rounded-3xl px-4 text-left text-sm">
    <BookOpen size={19} className="shrink-0" />
    <span className="min-w-0 flex-1">
      <span className="flex items-center gap-2"><b className="truncate">{format(latest.name)}</b><small>{percent.toFixed(1)}%</small></span>
      <span className="mt-1.5 block h-1 overflow-hidden rounded-full bg-current/15"><span className="block h-full bg-accent-500" style={{ width: percent + '%' }} /></span>
    </span>
    <span className="flex shrink-0 items-center gap-1 font-semibold text-accent-500">이어 읽기 <ArrowRight size={16} /></span>
  </button>;
}
