import React from 'react';
import Image from 'next/image';
import { useMouseDragScroll } from '../../hooks/useMouseDragScroll';
import { ShelfMenuEdgeShade } from './ShelfMenuEdgeShade';
import { LibraryActions, type useResumeBook } from '../LibraryActions';
import { Library, Search, Compass, UserRound, BookOpen, Play, SlidersHorizontal, FilePlus, CloudLightning, X } from 'lucide-react';
import type { CloudSyncStatus } from './FileUploader';
import type { ShelfDockStyle } from '../../types';

interface ShelfHeaderProps {
  isOfflineMode: boolean;
  isGuest: boolean;
  syncStatus: CloudSyncStatus;
  userEmail: string;
  showSearch: boolean;
  searchKeyword: string;
  filterRow: React.ReactNode;
  dockStyle: ShelfDockStyle;
  onToggleCloud: () => void;
  onLogin: () => void;
  onLogout: () => void;
  setShowSearch: (show: boolean) => void;
  resume?: ReturnType<typeof useResumeBook>;
  onSettings: () => void;
  onManage: () => void;
  setShowImportConfirm: (show: boolean) => void;
  onShowMyPage: (section?: 'records' | 'sharing') => void;
  onShowStatistics: () => void;
  onCancelSync: () => void;
}

export const scrollLibraryToTop = () => window.scrollTo({ top: 0, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });

export function LibraryHeader({ title, icon: Icon, leading, status, children, hidden }: {
  hidden?: boolean;
  title: string;
  icon?: typeof Library;
  leading?: React.ReactNode;
  status?: React.ReactNode;
  children: React.ReactNode;
}) {
  return <>
    {!hidden && <ShelfMenuEdgeShade />}
    <header data-shelf-top-dock="true" style={hidden ? { visibility: 'hidden' } : undefined}
      className="pointer-events-none sticky top-0 z-[80] pt-[calc(env(safe-area-inset-top)+0.5rem)] pb-2 transition-colors duration-300">
      <div className="max-w-7xl mx-auto flex h-[var(--library-header-height)] items-center justify-between gap-2 px-2 md:gap-0 md:px-6">
        <div className="relative flex h-full min-w-0 flex-1 items-center gap-2">
          <div className={`shelf-mobile-header-pill pointer-events-auto flex h-full min-w-0 items-center ${leading ? 'pl-1' : ''}`}>
            {leading}
            <h1 aria-label={title} className="h-full min-w-0 font-semibold tracking-tight">
              <button type="button" aria-label="맨 위로 이동"
                onClick={scrollLibraryToTop}
                className="flex h-full w-full items-center rounded-full">
                {!leading && Icon && <Icon aria-hidden="true" size="var(--library-icon)" className="shrink-0 opacity-80" />}
                <span className="truncate">{title}</span>
              </button>
            </h1>
          </div>
          {status}
        </div>
        {children}
      </div>
    </header>
  </>;
}

export function LibraryFooter({ children }: { children: React.ReactNode }) {
  return <footer className="pointer-events-none fixed inset-x-0 bottom-[calc(env(safe-area-inset-bottom)+0.75rem)] z-[80] mx-auto w-[94%] max-w-sm">
    {children}
  </footer>;
}

export const ShelfHeader: React.FC<ShelfHeaderProps> = ({
  isOfflineMode,
  isGuest,
  syncStatus,
  userEmail,
  showSearch,
  searchKeyword,
  filterRow,
  dockStyle,
  onToggleCloud,
  onLogin,
  onLogout,
  setShowSearch,
  onSettings,
  onManage,
  setShowImportConfirm,
  onShowMyPage,
  resume,
  onShowStatistics,
  onCancelSync
}) => {
  return (
    <>
      <LibraryHeader hidden={showSearch} title="서재" icon={Library}
        status={syncStatus && (
          <div className="pointer-events-auto absolute right-0 top-[calc(100%+0.5rem)] flex shrink-0 items-center gap-1.5 px-3 py-1.5 md:static bg-accent-500/10 border border-accent-500/20 rounded-xl text-accent-500 animate-in fade-in zoom-in duration-300">
            <CloudLightning size={14} className="animate-bounce" />
            <span className="text-[10px] font-black uppercase tracking-[0.1em]">
              {syncStatus.retryCount > 0 ? `재시도 ${syncStatus.retryCount}` : `${syncStatus.progressPercent}%`}
            </span>
            <button
              type="button"
              onClick={onCancelSync}
              className="rounded p-0.5 hover:bg-accent-500/10"
              title="클라우드 업로드 취소"
              aria-label="클라우드 업로드 취소"
            >
              <X size={13} />
            </button>
          </div>
        )}
      >
        <LibraryActions account={{ isOfflineMode, isGuest, userEmail, onLogin, onLogout, onToggleCloud }}
          onManage={onManage} onSettings={onSettings}
          onProfile={() => onShowMyPage('sharing')} onStatistics={onShowStatistics} />
      </LibraryHeader>
      {!showSearch && <LibraryFooter>
        <div className="mb-1.5">{filterRow}</div>
        <ShelfDock dockStyle={dockStyle} resume={resume}
          onExplore={() => onShowMyPage()} onProfile={() => onShowMyPage('records')}
          onSearch={() => setShowSearch(true)} onImport={() => setShowImportConfirm(true)} searching={Boolean(searchKeyword)} />
      </LibraryFooter>}
    </>
  );
};

export function FilterChipRow(props: React.HTMLAttributes<HTMLDivElement>) {
  const drag = useMouseDragScroll();
  return <div role="group" aria-label="선택한 필터" {...props} {...drag}
    className="pointer-events-auto flex min-w-0 flex-1 select-none items-center gap-1.5 overflow-x-auto overscroll-x-contain py-1 [scrollbar-width:none] data-[mouse-dragging]:cursor-grabbing data-[mouse-dragging]:[&_*]:cursor-grabbing" />;
}

type ResumeBook = NonNullable<ReturnType<typeof useResumeBook>>;

export function ResumeSummary({ resume }: { resume: ResumeBook }) {
  return (
    <button type="button" onClick={resume.open} title={resume.title}
      aria-label={`${resume.title} ${resume.percent}% 계속 읽기`}
      className="app-reader-menu-surface pointer-events-auto relative mr-auto flex h-11 min-w-0 items-center gap-2 rounded-full border px-4 text-sm font-semibold shadow-lg hover:brightness-105">
      <ResumePlay key={resume.coverUrl} url={resume.coverUrl} />
      <span className="truncate">{resume.title}</span>
      <span className="shrink-0 text-xs tabular-nums opacity-80">{resume.percent}%</span>
    </button>
  );
}

function ResumePlay({ url }: { url?: string }) {
  const [color, setColor] = React.useState<string>();
  React.useEffect(() => {
    if (!url) return;
    const image = new window.Image();
    let cancelled = false;
    image.src = url;
    void image.decode().then(() => {
      if (cancelled) return;
      const canvas = document.createElement('canvas');
      const context = canvas.getContext('2d');
      if (!context || !image.naturalWidth || !image.naturalHeight) return;
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      context.drawImage(image, 0, 0);
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
      let red = 0, green = 0, blue = 0, weight = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        const alpha = pixels[i + 3];
        red += pixels[i] * alpha;
        green += pixels[i + 1] * alpha;
        blue += pixels[i + 2] * alpha;
        weight += alpha;
      }
      if (weight) {
        const rgb = [red, green, blue].map(value => Math.round(value / weight));
        setColor(`rgb(${rgb.join(', ')})`);
      }
    }).catch(() => {
      // A missing or undecodable cover keeps the theme accent.
    });
    return () => { cancelled = true; };
  }, [url]);
  return <Play size={14} aria-hidden="true" style={{ color }} className="shrink-0 fill-current text-accent-500" />;
}

type LibraryActionProps = React.ButtonHTMLAttributes<HTMLButtonElement> & { dockStyle: ShelfDockStyle };

export function LibraryActionButton({ dockStyle, children, ...props }: LibraryActionProps) {
  return (
    <button type="button" {...props}
      className={`library-filter-button app-radius-exempt app-reader-menu-surface relative pointer-events-auto flex h-11 shrink-0 items-center gap-1.5 rounded-full border px-4 text-sm font-semibold shadow-lg disabled:opacity-40 ${dockStyle === 'glass' ? 'viewer-cime-glass' : ''}`}>
      {children}
    </button>
  );
}

export function LibraryFilterButton({ active, ...props }: LibraryActionProps & { active: boolean }) {
  return (
    <LibraryActionButton {...props}>
      <SlidersHorizontal size={18} className={active ? 'text-accent-500' : ''} />필터
    </LibraryActionButton>
  );
}

export type DockItem = {
  label: string;
  icon: typeof Library;
  customIcon?: React.ReactNode;
  onClick: () => void;
  selected?: boolean;
  accent?: boolean;
  title?: string;
  accessibleName?: string;
  disabled?: boolean;
};

function dockClass(dockStyle: ShelfDockStyle) {
  const modernDock = dockStyle === 'modern';
  const standardDock = dockStyle === 'standard';
  const dockSurfaceClass = modernDock
    ? "shelf-muzio-dock text-[color:var(--viewer-theme-text)]"
    : standardDock
      ? "text-[color:var(--viewer-theme-text)]"
      : "viewer-cime-glass text-[color:var(--viewer-shelf-glass-ink)]";
  const bottomDockClass = `app-menu-dock relative flex h-[3.6125rem] w-full items-center justify-center rounded-[34px] ${dockSurfaceClass} px-1 md:h-16`;
  return bottomDockClass;
}

export function DockSearch({ dockStyle, onClose, children, catalog = false, onSubmit }: {
  dockStyle: ShelfDockStyle;
  onClose: () => void;
  children: React.ReactNode;
  catalog?: boolean;
  onSubmit?: React.FormEventHandler<HTMLFormElement>;
}) {
  return (
    <form role="search" data-shelf-search-input-row={catalog ? undefined : true}
      className={`${dockClass(dockStyle)} pointer-events-auto shrink-0 gap-2 [&>input]:min-w-0 [&>input]:flex-1 [&>input]:outline-none`}
      onSubmit={event => { event.preventDefault(); onSubmit?.(event); }}
      onKeyDown={event => {
        if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
          event.preventDefault();
          onClose();
        }
      }}>
      {children}
      <button type="button" aria-label="검색 닫기" onClick={onClose}
        className="shelf-glass-contrast-icon grid size-11 shrink-0 place-items-center border-0 bg-transparent">
        <X size={21} />
      </button>
    </form>
  );
}

export function LibraryDock({ dockStyle, items, label }: {
  dockStyle: ShelfDockStyle;
  items: DockItem[];
  label: string;
}) {
  const bottomDockButtonBaseClass = "flex h-12 min-w-0 flex-1 flex-col gap-1 text-[11px] font-medium items-center justify-center rounded-full opacity-[0.84] transition-[transform,opacity,background-color] duration-150 hover:bg-current/10 hover:opacity-100 active:scale-90 disabled:opacity-40 disabled:pointer-events-none";
  const bottomDockButtonClass = `${bottomDockButtonBaseClass} shelf-glass-contrast-icon`;

  const accentBottomDockButtonClass = `${bottomDockButtonBaseClass} text-accent-500`;
  return (
    <nav aria-label={label} data-shelf-bottom-dock="true" data-shelf-dock-style={dockStyle} className={`${dockClass(dockStyle)} pointer-events-auto`}>
      {items.map(({ icon: Icon, customIcon, label, onClick, title, accessibleName, selected, accent, disabled }) => (
        <button key={label} type="button" onClick={onClick} title={title} aria-label={accessibleName}
          aria-current={selected ? 'page' : undefined} disabled={disabled}
          className={selected || accent ? accentBottomDockButtonClass : bottomDockButtonClass}>
          {customIcon ?? <Icon size={20} />}{label}
        </button>
      ))}
    </nav>
  );
}

export function ShelfDock({ dockStyle, resume, onExplore, onSearch, onImport, onProfile, personal, searching }: {
  dockStyle: ShelfDockStyle;
  resume?: ReturnType<typeof useResumeBook>;
  onExplore: () => void;
  onSearch: () => void;
  onImport: () => void;
  onProfile: () => void;
  personal?: boolean;
  searching?: boolean;
}) {
  return <LibraryDock dockStyle={dockStyle} label="서재 하단 메뉴" items={[
    { label: '탐색', icon: Compass, onClick: onExplore },
    { label: '이어 읽기', icon: BookOpen, disabled: !resume, onClick: () => resume?.open(),
      customIcon: resume?.coverUrl && <Image src={resume.coverUrl} alt="" unoptimized width={18} height={24}
        className="h-6 w-[18px] rounded-sm object-cover shadow-sm" />,
      title: resume?.title ?? '이어서 읽을 책이 없습니다' },
    { label: '책 추가', icon: FilePlus, title: 'Add Local Book', accent: true, onClick: onImport },
    { label: '검색', icon: Search, title: 'Search Books', accessibleName: 'Search Books', accent: searching, onClick: onSearch },
    { label: '내 정보', icon: UserRound, selected: personal, onClick: onProfile },
  ]} />;
}
