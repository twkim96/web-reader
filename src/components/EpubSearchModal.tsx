// src/components/EpubSearchModal.tsx
import React, { useState, useEffect, useRef } from 'react';
import { Search, X, ArrowRight, Loader2 } from 'lucide-react';
import { SearchResultPayload } from '../hooks/foliate/types';
import { ThemeClasses } from '../types';
import { useBodyScrollLock } from '../hooks/useBodyScrollLock';

interface EpubSearchModalProps {
  theme: ThemeClasses;
  onClose: () => void;
  onSelect: (cfi: string, progressPercent?: number) => void;
  onSearch: (query: string, onResult: (res: SearchResultPayload) => void, onProgress: (p: number) => void, signal?: AbortSignal) => Promise<void>;
  onClear: () => void;
}

export const EpubSearchModal: React.FC<EpubSearchModalProps> = ({ theme, onClose, onSelect, onSearch, onClear }) => {
  useBodyScrollLock();

  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SearchResultPayload[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [progress, setProgress] = useState(0);

  const activeSearch = useRef<AbortController | null>(null);

  const updateQuery = (value: string) => {
    activeSearch.current?.abort();
    setQuery(value);
    setResults([]);
    setIsSearching(false);
    setProgress(0);
    onClear();
  };
  const close = () => {
    activeSearch.current?.abort();
    onClose();
  };

  useEffect(() => {
    const controller = new AbortController();
    activeSearch.current = controller;
    if (query.trim().length < 2) onClear();
    const isCurrent = () => !controller.signal.aborted;
    const timer = query.trim().length < 2 ? undefined : setTimeout(async () => {
      if (!isCurrent()) return;
      setResults([]);
      setIsSearching(true);
      setProgress(0);
      onClear();
      try {
        await onSearch(
          query,
          (res) => {
            if (isCurrent()) setResults(prev => isCurrent() ? [...prev, res] : prev);
          },
          (p) => { if (isCurrent()) setProgress(p); },
          controller.signal,
        );
      } catch (error) {
        if (isCurrent()) console.error('[Search] failed:', error);
      } finally {
        if (isCurrent()) setIsSearching(false);
      }
    }, 500);

    return () => {
      controller.abort();
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [query, onSearch, onClear]);



  return (
    <div className="app-dialog-backdrop fixed inset-0 z-[110] flex items-start justify-center bg-black/40 p-4 pt-[15vh] backdrop-blur-sm" onClick={close}>
      <div
        data-epub-search-modal="true"
        className={`app-panel-radius app-search-modal-radius app-search-surface app-radius-exempt flex max-h-[72dvh] w-full app-dialog-search flex-col overflow-hidden border ${theme.border} ${theme.bg} ${theme.text} shadow-2xl`}
        onClick={e => e.stopPropagation()}
      >
        <div
          data-epub-search-input-row="true"
          className="relative flex h-[3.75rem] shrink-0 items-center px-1 sm:h-[4.25rem] sm:px-2"
        >
          <div className="pl-3 pr-1.5 sm:pl-5 sm:pr-2">
            {isSearching
              ? <Loader2 className="size-5 animate-spin text-accent-500 sm:size-6" />
              : <Search className="size-5 opacity-50 sm:size-6" />}
          </div>
          <input
            autoFocus
            type="text"
            value={query}
            onChange={(e) => updateQuery(e.target.value)}
            placeholder="본문에서 검색어 입력..."
            className="h-full min-w-0 w-full bg-transparent pr-2 text-base font-bold focus:outline-none placeholder:opacity-30 sm:pr-4 sm:text-lg"
          />
          {query && (
            <button 
              type="button"
              onClick={() => updateQuery('')}
              aria-label="본문 검색어 지우기"
              className="mr-0.5 flex size-11 shrink-0 items-center justify-center rounded-full opacity-50 transition-all hover:bg-black/10 hover:opacity-100 sm:mr-1"
            >
              <X size={20} />
            </button>
          )}
        </div>

        {isSearching && (
          <div className="h-1 w-full bg-black/10 dark:bg-white/10">
            <div 
              className="h-full bg-accent-500 transition-all duration-300" 
              style={{ width: `${progress * 100}%` }}
            />
          </div>
        )}

        {query.trim().length >= 2 && (
           <div className={`border-t ${theme.border} flex-1 overflow-y-auto`}>
             {results.length > 0 ? (
               <div className="py-2">
                 <div className="px-6 py-2 flex items-center justify-between">
                   <div className="text-[10px] font-black uppercase tracking-widest text-accent-500">Search Results</div>
                   <div className="text-xs font-black uppercase tracking-widest app-menu-secondary">
                     {results.reduce((acc, r) => acc + r.subitems.length, 0)} found
                   </div>
                 </div>
                 {results.map((section, si) => (
                   <div key={si}>
                     {section.label && (
                       <div className="px-6 py-2 bg-black/5 dark:bg-white/5 text-xs font-bold app-menu-secondary uppercase tracking-tighter sticky top-0 z-10 backdrop-blur-md border-y border-black/5 dark:border-white/5">
                         {section.label}
                       </div>
                     )}
                     {section.subitems.map((res, i) => (
                       <button
                         key={`${si}-${i}`}
                         onClick={() => { close(); onSelect(res.cfi, section.progress * 100); }}
                         className="reader-search-hit w-full rounded-xl text-left px-6 py-4 hover:bg-accent-500/10 transition-colors group flex flex-col gap-1.5 border-b border-black/5 dark:border-white/5 last:border-none"
                       >
                         <div className="flex items-center justify-between">
                           <div className="flex items-center gap-2">
                             <span className="text-[9px] font-bold uppercase tracking-widest opacity-20 group-hover:opacity-40 transition-opacity">MATCH {i + 1}</span>
                             <span className="text-[9px] font-bold text-accent-500/40 group-hover:text-accent-500/60 transition-colors">{(section.progress * 100).toFixed(1)}%</span>
                           </div>
                           <ArrowRight size={12} className="opacity-0 group-hover:opacity-100 transition-opacity text-accent-500" />
                         </div>
                         <p className="text-sm leading-snug group-hover:text-accent-500 transition-colors break-words">
                            {typeof res.excerpt === 'string' ? (
                              res.excerpt
                            ) : (
                              <>
                                <span className="app-menu-secondary">{res.excerpt.pre}</span>
                                <span className="font-bold text-accent-600 dark:text-accent-400 bg-accent-500/10 px-0.5 rounded mx-0.5">{res.excerpt.match}</span>
                                <span className="app-menu-secondary">{res.excerpt.post}</span>
                              </>
                            )}
                         </p>
                       </button>
                     ))}
                   </div>
                 ))}
               </div>
             ) : !isSearching && (
                <div className="py-16 text-center app-menu-secondary font-bold text-sm">
                  검색 결과가 없습니다.
                </div>
             )}
             {isSearching && results.length === 0 && (
                <div className="py-16 text-center app-menu-secondary font-bold text-sm flex flex-col items-center gap-4">
                  <Loader2 className="animate-spin text-accent-500" size={32} />
                  검색 중... ({(progress * 100).toFixed(0)}%)
                </div>
             )}
           </div>
        )}
      </div>
    </div>
  );
};
