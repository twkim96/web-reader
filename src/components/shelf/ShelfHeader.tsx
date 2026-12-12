import React from 'react';
import { ShelfMenuEdgeShade } from './ShelfMenuEdgeShade';
import { LibraryActions } from '../LibraryActions';
import { Library, Search, Compass, UserRound, LayoutGrid, List, SlidersHorizontal, FilePlus, CloudLightning, X } from 'lucide-react';
import type { CloudSyncStatus } from './FileUploader';
import type { ShelfSortMode, ShelfViewMode } from './bookUtils';
import type { ShelfDockStyle } from '../../types';

interface ShelfHeaderProps {
  isOfflineMode: boolean;
  isGuest: boolean;
  syncStatus: CloudSyncStatus;
  userEmail: string;
  showSearch: boolean;
  searchKeyword: string;
  sortMode: ShelfSortMode;
  activeFilterCount: number;
  viewMode: ShelfViewMode;
  dockStyle: ShelfDockStyle;
  onToggleCloud: () => void;
  onLogin: () => void;
  onLogout: () => void;
  setShowSearch: (show: boolean) => void;
  onShowFilters: () => void;
  onToggleViewMode: () => void;
  setShowThemeModal: (show: boolean) => void;
  setShowManage: (show: boolean) => void;
  setShowImportConfirm: (show: boolean) => void;
  onShowMyPage: (section?: 'records' | 'sharing') => void;
  resume: React.ReactNode;
  onShowStatistics: () => void;
  onCancelSync: () => void;
}

export function LibraryHeader({ title, icon: Icon, leading, status, children }: {
  title: string;
  icon?: typeof Library;
  leading?: React.ReactNode;
  status?: React.ReactNode;
  children: React.ReactNode;
}) {
  return <>
    <ShelfMenuEdgeShade />
    <header data-shelf-top-dock="true"
      className="pointer-events-none sticky top-0 z-[80] pt-[calc(env(safe-area-inset-top)+0.5rem)] pb-2 transition-colors duration-300">
      <div className="max-w-7xl mx-auto flex h-12 md:h-14 items-center justify-between gap-2 px-2 md:gap-0 md:px-6">
        <div className="relative flex h-full min-w-0 flex-1 items-center gap-2">
          <div className={`shelf-mobile-header-pill pointer-events-auto flex h-full min-w-0 items-center ${leading ? 'pl-1' : ''}`}>
            {leading}
            <h1 aria-label={title} className="h-full min-w-0 text-lg font-semibold tracking-tight">
              <button type="button" aria-label="맨 위로 이동"
                onClick={() => window.scrollTo({ top: 0, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' })}
                className={`flex h-full w-full items-center gap-1 rounded-full pr-4 md:gap-2 md:pr-5 ${leading ? 'pl-1 md:pl-2' : 'pl-4 md:pl-5'}`}>
                {!leading && Icon && <Icon aria-hidden="true" size={23} className="mr-0.5 shrink-0 opacity-80 md:size-[26px]" />}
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
  sortMode,
  activeFilterCount,
  viewMode,
  dockStyle,
  onToggleCloud,
  onLogin,
  onLogout,
  setShowSearch,
  onShowFilters,
  onToggleViewMode,
  setShowThemeModal,
  setShowManage,
  setShowImportConfirm,
  onShowMyPage,
  resume,
  onShowStatistics,
  onCancelSync
}) => {
  const sortLabel = sortMode === 'alpha'
    ? '가나다순'
    : sortMode === 'popularity'
      ? '통합 인기순'
      : '최근에 읽은 순';
  const filterActive = sortMode !== 'recent' || activeFilterCount > 0;
  const filterTitle = `책장 정렬·필터: ${sortLabel}${
    activeFilterCount > 0 ? `, 필터 ${activeFilterCount}개` : ''
  }`;

  return (
    <>
      <LibraryHeader title="서재" icon={Library}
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
          onManage={() => setShowManage(true)} onSettings={() => setShowThemeModal(true)}
          onProfile={() => onShowMyPage('sharing')} onStatistics={onShowStatistics} />
      </LibraryHeader>
      {!showSearch && <LibraryFooter>
        <div className="mb-1.5 flex justify-end">
          <LibraryFilterButton dockStyle={dockStyle} active={filterActive} count={activeFilterCount}
            data-shelf-filter-control="true" title={filterTitle} aria-label={filterTitle}
            aria-haspopup="dialog" onClick={onShowFilters} />
        </div>
        {resume}
        <ShelfDock dockStyle={dockStyle} viewMode={viewMode} onToggleViewMode={onToggleViewMode}
          onExplore={() => onShowMyPage()} onProfile={() => onShowMyPage('records')}
          onSearch={() => setShowSearch(true)} onImport={() => setShowImportConfirm(true)} searching={Boolean(searchKeyword)} />
      </LibraryFooter>}
    </>
  );
};

export function LibraryFilterButton({ dockStyle, active, count = 0, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  dockStyle: ShelfDockStyle;
  active: boolean;
  count?: number;
}) {
  return (
    <button type="button" {...props}
      className={`library-filter-button app-radius-exempt app-reader-menu-surface relative pointer-events-auto flex h-11 shrink-0 items-center gap-1.5 rounded-full border px-4 text-sm font-semibold shadow-lg ${dockStyle === 'glass' ? 'viewer-cime-glass' : ''}`}>
      <SlidersHorizontal size={18} className={active ? 'text-accent-500' : ''} />필터
      {count > 0 && <span className="text-xs text-accent-500">{count}</span>}
    </button>
  );
}

export type DockItem = {
  label: string;
  icon: typeof Library;
  onClick: () => void;
  selected?: boolean;
  accent?: boolean;
  title?: string;
  accessibleName?: string;
  viewControl?: boolean;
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
  const bottomDockButtonBaseClass = "flex h-12 min-w-0 flex-1 flex-col gap-1 text-[11px] font-medium items-center justify-center rounded-full opacity-[0.84] transition-[transform,opacity,background-color] duration-150 hover:bg-current/10 hover:opacity-100 active:scale-90";
  const bottomDockButtonClass = `${bottomDockButtonBaseClass} shelf-glass-contrast-icon`;

  const accentBottomDockButtonClass = `${bottomDockButtonBaseClass} text-accent-500`;
  return (
    <nav aria-label={label} data-shelf-bottom-dock="true" data-shelf-dock-style={dockStyle} className={`${dockClass(dockStyle)} pointer-events-auto`}>
      {items.map(({ icon: Icon, label, onClick, title, accessibleName, selected, accent, viewControl }) => (
        <button key={label} type="button" onClick={onClick} title={title} aria-label={accessibleName}
          aria-current={selected ? 'page' : undefined} data-shelf-view-control={viewControl || undefined}
          className={selected || accent ? accentBottomDockButtonClass : bottomDockButtonClass}>
          <Icon size={20} />{label}
        </button>
      ))}
    </nav>
  );
}

export function ShelfDock({ dockStyle, viewMode, onToggleViewMode, onExplore, onSearch, onImport, onProfile, personal, searching }: {
  dockStyle: ShelfDockStyle;
  viewMode: ShelfViewMode;
  onToggleViewMode: () => void;
  onExplore: () => void;
  onSearch: () => void;
  onImport: () => void;
  onProfile: () => void;
  personal?: boolean;
  searching?: boolean;
}) {
  const nextView = {
    simple: { icon: LayoutGrid, title: 'Switch to Compact Cover View', accessibleName: '압축 표지 보기' },
    grid: { icon: List, title: 'Switch to List View', accessibleName: '목록 보기' },
    list: { icon: Library, title: 'Switch to Simple View', accessibleName: '표지 보기' },
  }[viewMode];
  return <LibraryDock dockStyle={dockStyle} label="서재 하단 메뉴" items={[
    { label: '탐색', icon: Compass, onClick: onExplore },
    { label: '보기', ...nextView, viewControl: true, onClick: onToggleViewMode },
    { label: '책 추가', icon: FilePlus, title: 'Add Local Book', accent: true, onClick: onImport },
    { label: '검색', icon: Search, title: 'Search Books', accessibleName: 'Search Books', accent: searching, onClick: onSearch },
    { label: '내 정보', icon: UserRound, selected: personal, onClick: onProfile },
  ]} />;
}
