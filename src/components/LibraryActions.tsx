import { useMemo, useState } from 'react';
import { ArrowRight, BookOpen, Cloud, HardDrive, Settings, Smartphone, UserRound, ChartNoAxesColumn, CloudOff, LogIn, LogOut, ChevronRight } from 'lucide-react';
import { createPortal } from 'react-dom';
import { ReaderModalFrame } from './reader/ReaderModalFrame';
import { MenuSheetHeader } from './MenuSheetHeader';
import { getCustomThemeClasses } from '../lib/themeUtils';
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
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  const theme = getCustomThemeClasses();
  const { isGuest, isOfflineMode, userEmail, onLogin, onLogout, onToggleCloud } = account;
  const status = isGuest ? '게스트' : isOfflineMode ? '로그인 · 로컬 서재' : '로그인 · Drive 연결됨';
  const Badge = isOfflineMode ? Smartphone : Cloud;
  const StatusIcon = isGuest ? UserRound : Badge;
  const action = (label: string, Icon: typeof Settings, run: () => void) => (
    <button type="button" aria-label={label} onClick={() => { close(); run(); }}
      className={`app-menu-sheet-action flex min-h-12 w-full items-center gap-3 rounded-xl border ${theme.border} px-4 py-2 text-left text-sm font-semibold hover:text-accent-500`}>
      <Icon size={18} aria-hidden="true" />
      <span className="flex-1">{label}</span>
      <ChevronRight size={16} className="opacity-50" aria-hidden="true" />
    </button>
  );
  return <>
    <div role="group" aria-label="서재 바로가기" data-shelf-mobile-layout-controls="true"
      className="shelf-mobile-header-pill pointer-events-auto flex h-12 shrink-0 items-center gap-0.5 px-1 md:h-14 md:gap-1 md:px-2 md:[&>button]:size-11 md:[&>button>svg:first-child]:size-[26px] [&>button]:relative [&>button]:grid [&>button]:size-10 [&>button]:place-items-center [&>button]:rounded-full [&>button]:opacity-75 [&>button:hover]:bg-current/10 [&>button:hover]:opacity-100 [&>button:focus-visible]:opacity-100">
      <button type="button" data-shelf-auth-control="true" aria-label="계정 정보" title={status}
        aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <UserRound size={23} className={isGuest ? '' : 'text-accent-500'} />
        {!isGuest && <Badge size={14} className="absolute right-0.5 bottom-1 rounded bg-[var(--viewer-theme-bg)] text-accent-500" />}
      </button>
      <button type="button" aria-label="오프라인 도서" title="Manage Offline Books" onClick={onManage}><HardDrive size={23} /></button>
      <button type="button" aria-label="사이트 설정" title="Change Theme" onClick={onSettings}><Settings size={23} /></button>
    </div>
    {open && createPortal(
      <ReaderModalFrame menuSheet theme={theme} onClose={close} ariaLabel="계정 정보"
        className="flex max-h-[80dvh] flex-col">
        <MenuSheetHeader kind="account" title="계정 정보" onClose={close} borderClass={theme.border} secondaryClass={theme.secondary} />
        <div className="min-h-0 space-y-2 overflow-y-auto overscroll-contain px-4 pb-4">
          <div className="flex items-center gap-3 px-1 py-3">
            <StatusIcon size={24} className="shrink-0 text-accent-500" aria-hidden="true" />
            <div className="min-w-0 text-sm">
              <p className="font-bold">{status}</p>
              {!isGuest && <p className="app-menu-secondary mt-1 break-all text-xs">{userEmail}</p>}
            </div>
          </div>
          {!isGuest && action(isOfflineMode ? 'Google Drive 연결' : 'Google Drive 연결 해제', isOfflineMode ? Cloud : CloudOff, onToggleCloud)}
          {onProfile && action('마이페이지 설정', Settings, onProfile)}
          {onStatistics && action('독서 통계', ChartNoAxesColumn, onStatistics)}
          <button type="button" aria-label={isGuest ? 'Google 계정으로 로그인' : '로그아웃'}
            onClick={() => { close(); if (isGuest) onLogin(); else onLogout(); }}
            className={`app-menu-sheet-action ${isGuest ? 'app-menu-sheet-accent-action' : ''} flex min-h-12 w-full items-center justify-center gap-2 rounded-xl border ${theme.border} text-sm font-bold`}>
            {isGuest ? <LogIn size={18} /> : <LogOut size={18} />}
            {isGuest ? 'Google 계정으로 로그인' : '로그아웃'}
          </button>
        </div>
      </ReaderModalFrame>, document.body)}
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
