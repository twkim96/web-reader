import React from 'react';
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
  onShowMyPage: (section?: 'calendar' | 'sharing') => void;
  resume: React.ReactNode;
  onShowStatistics: () => void;
  onCancelSync: () => void;
}

export const ShelfHeader: React.FC<ShelfHeaderProps> = ({
  isOfflineMode,
  isGuest,
  syncStatus,
  userEmail,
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

  const bottomDockIconSize = 20;
  const mobileHeaderIconSize = 23;
  const modernDock = dockStyle === 'modern';
  const standardDock = dockStyle === 'standard';
  const dockSurfaceClass = modernDock
    ? "shelf-muzio-dock text-[color:var(--viewer-theme-text)]"
    : standardDock
      ? "text-[color:var(--viewer-theme-text)]"
      : "viewer-cime-glass text-[color:var(--viewer-shelf-glass-ink)]";
  const bottomDockClass = `app-menu-dock relative flex h-[3.6125rem] w-full items-center justify-center rounded-[34px] ${dockSurfaceClass} px-1 md:h-16`;
  const bottomDockButtonBaseClass = "flex h-12 min-w-0 flex-1 flex-col gap-1 text-[11px] font-medium items-center justify-center rounded-full opacity-[0.84] transition-[transform,opacity,background-color] duration-150 hover:bg-current/10 hover:opacity-100 active:scale-90";
  const bottomDockButtonClass = `${bottomDockButtonBaseClass} shelf-glass-contrast-icon`;

  const accentBottomDockButtonClass = `${bottomDockButtonBaseClass} text-accent-500`;
  const mobileHeaderButtonClass = "flex size-10 md:size-11 md:[&>svg]:size-[26px] shrink-0 items-center justify-center rounded-full bg-transparent p-0 opacity-75 transition-all hover:bg-current/10 hover:opacity-100 active:scale-90";
  const renderLayoutControls = ({
    iconSize,
    buttonClass,
    control,
  }: {
    iconSize: number;
    buttonClass: string;
    control: 'filter' | 'view';
  }) => {
    const nextViewTitle = viewMode === 'simple'
      ? 'Switch to Compact Cover View'
      : viewMode === 'grid'
        ? 'Switch to List View'
        : 'Switch to Simple View';
    const nextViewLabel = viewMode === 'simple'
      ? '압축 표지 보기'
      : viewMode === 'grid'
        ? '목록 보기'
        : '표지 보기';

    return (
      <>
      {control === 'filter' && <button
        type="button"
        data-shelf-filter-control="true"
        onClick={onShowFilters}
        className={`${buttonClass} ${filterActive ? 'text-accent-500 opacity-100' : ''}`}
        title={filterTitle}
        aria-label={filterTitle}
      >
        <div className="relative flex items-center justify-center">
          <SlidersHorizontal size={iconSize} />
          {activeFilterCount > 0 && (
            <span className="pointer-events-none absolute -bottom-1.5 -right-2 min-w-3.5 rounded-full bg-accent-500 px-1 text-center text-[8px] font-bold leading-3.5 text-white">
              {activeFilterCount > 9 ? '9+' : activeFilterCount}
            </span>
          )}
        </div>
      </button>}

      {control === 'view' && <button
        type="button"
        data-shelf-view-control="true"
        onClick={onToggleViewMode}
        className={buttonClass}
        title={nextViewTitle}
        aria-label={nextViewLabel}
      >
        {viewMode === 'simple'
          ? <LayoutGrid size={iconSize} />
          : viewMode === 'grid'
            ? <List size={iconSize} />
            : <Library size={iconSize} />}
        보기
      </button>}
      </>
    );
  };

  const bottomDock = (
    <div className="pointer-events-none fixed inset-x-0 bottom-[calc(env(safe-area-inset-bottom)+0.75rem)] z-[80] mx-auto w-[94%] max-w-sm">
      {resume}
      <nav aria-label="서재 하단 메뉴" data-shelf-bottom-dock="true" data-shelf-dock-style={dockStyle} className={`${bottomDockClass} pointer-events-auto`}>
        <button type="button" onClick={() => onShowMyPage()} className={bottomDockButtonClass}><Compass size={20} />탐색</button>
        {renderLayoutControls({ control: 'view', iconSize: bottomDockIconSize, buttonClass: bottomDockButtonClass })}
        <button type="button" onClick={() => setShowImportConfirm(true)} className={accentBottomDockButtonClass} title="Add Local Book"><FilePlus size={20} />책 추가</button>
        <button type="button" onClick={() => setShowSearch(true)} className={`${bottomDockButtonClass} ${searchKeyword ? 'text-accent-500' : ''}`} title="Search Books" aria-label="Search Books"><Search size={20} />검색</button>
        <button type="button" onClick={() => onShowMyPage('calendar')} className={bottomDockButtonClass}><UserRound size={20} />내 정보</button>
      </nav>
    </div>
  );

  return (
    <>
      <header data-shelf-top-dock="true" className="pointer-events-none sticky top-0 z-[80] pt-[calc(env(safe-area-inset-top)+0.5rem)] pb-2 transition-colors duration-300">
        <div className="max-w-7xl mx-auto flex h-12 md:h-14 items-center justify-between gap-2 px-2 md:gap-0 md:px-6">
          <div className="pointer-events-auto relative flex h-full min-w-0 flex-1 items-center gap-2">
            <h1 className="pl-2 text-lg font-semibold tracking-tight">서재</h1>
            {renderLayoutControls({ control: 'filter', iconSize: mobileHeaderIconSize, buttonClass: mobileHeaderButtonClass })}
            {syncStatus && (
              <div className="absolute right-0 top-[calc(100%+0.5rem)] flex shrink-0 items-center gap-1.5 px-3 py-1.5 md:static bg-accent-500/10 border border-accent-500/20 rounded-xl text-accent-500 animate-in fade-in zoom-in duration-300">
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
          </div>

          <LibraryActions account={{ isOfflineMode, isGuest, userEmail, onLogin, onLogout, onToggleCloud }}
            onManage={() => setShowManage(true)} onSettings={() => setShowThemeModal(true)}
            onProfile={() => onShowMyPage('sharing')} onStatistics={onShowStatistics} />
        </div>
      </header>
      {bottomDock}
    </>
  );
};
