'use client';

import { Check, ChevronLeft, Search } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { SearchableCatalogTag } from '../../lib/discoveryTagSlots';
import { searchPublicBookCatalogTags } from '../shelf/tagSearch';

const platforms = [
  { value: '', label: '모든 플랫폼' },
  { value: 'series', label: '네이버 시리즈' },
  { value: 'kakao', label: '카카오페이지' },
  { value: 'novelpia', label: '노벨피아' },
  { value: 'general', label: '일반도서' },
];
const fields = ['플랫폼', '장르', '소재'] as const;
type Field = typeof fields[number];
type Props = {
  source: string;
  genres: readonly SearchableCatalogTag[];
  tags: readonly SearchableCatalogTag[];
  selected: readonly string[];
  onSource: (value: string) => void;
  onTag: (label: string) => void;
};

export function CatalogFilters(props: Props) {
  const [field, setField] = useState<Field | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const id = useId();
  const current = platforms.find(option => option.value === props.source) ?? platforms[0];
  useEffect(() => {
    if (!field) return;
    const dismiss = (event: Event) => {
      if (!root.current?.contains(event.target as Node)) setField(null);
    };
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('focusin', dismiss);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('focusin', dismiss);
    };
  }, [field]);
  const close = () => {
    setField(null);
    trigger.current?.focus({ preventScroll: true });
  };
  return (
    <div ref={root} className="catalog-filter-stack flex min-h-0 items-end justify-end gap-1.5"
      onKeyDown={event => {
        if (!field || event.key !== 'Escape' || event.nativeEvent.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        close();
      }}>
      {field && <FilterOptions key={field} {...props} id={id} field={field} close={close} />}
      <div className="catalog-filters pointer-events-auto grid grid-cols-1 overflow-y-auto overscroll-contain rounded-3xl px-2 py-1">
        {fields.map(name => (
          <button key={name} type="button" aria-label={`도서 ${name} 필터`} aria-haspopup="listbox"
            aria-expanded={field === name} aria-controls={field === name ? id : undefined}
            aria-description={name === '플랫폼' ? current.label : undefined}
            className="flex min-h-11 items-center justify-between gap-1 px-1 font-medium aria-expanded:text-accent-500 focus-visible:outline-accent-500"
            onClick={event => {
              trigger.current = event.currentTarget;
              setField(field === name ? null : name);
            }}>
            <span className="truncate">{name === '플랫폼' ? current.label : name + ' 추가'}</span>
            <ChevronLeft size={14} aria-hidden className={`shrink-0 ${field === name ? 'rotate-180' : ''}`} />
          </button>
        ))}
      </div>
    </div>
  );
}

const batch = 60;
const minimumTitles = 51;
function FilterOptions({ field, id, close, source, selected, tags, genres, onTag, onSource }:
  Props & { field: Field; id: string; close: () => void }) {
  const platform = field === '플랫폼';
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(batch);
  const [index, setIndex] = useState(() => platform ? Math.max(0, platforms.findIndex(p => p.value === source)) : 0);
  const list = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const keyboardMove = useRef(false);
  const term = query.trim().replace(/^#/, '').trim();
  const options = useMemo(() => {
    if (platform) return platforms;
    const pool = field === '장르' ? genres : tags;
    const matches = term
      ? searchPublicBookCatalogTags(pool, term, Infinity)
      : pool.filter(tag => tag.titleCount >= minimumTitles);
    return matches.filter(tag => !selected.includes(tag.label)).map(({ label }) => ({ label, value: label }));
  }, [field, platform, genres, tags, term, selected]);
  const active = options[index] ? id + '-' + index : undefined;
  useLayoutEffect(() => {
    (input.current ?? list.current)?.focus({ preventScroll: true });
  }, []);
  useLayoutEffect(() => {
    if (keyboardMove.current) {
      list.current?.children[index]?.scrollIntoView?.({ block: 'nearest' });
      keyboardMove.current = false;
    }
  }, [index]);
  const choose = (value: string) => {
    if (platform) onSource(value);
    else onTag(value);
    close();
  };
  return (
    <div className={`catalog-filter-options pointer-events-auto flex min-w-0 flex-col rounded-3xl p-1 text-sm ${platform ? 'w-40' : 'flex-1'}`}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
        if (event.key === 'Enter' || (platform && event.key === ' ')) {
          event.preventDefault();
          if (options[index]) choose(options[index].value);
        } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          const next = Math.max(0, Math.min(options.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)));
          if (next >= limit) setLimit(limit + batch);
          keyboardMove.current = next !== index;
          setIndex(next);
        }
      }}>
      <div ref={list} id={id} role="listbox" aria-label={field + ' 선택'} tabIndex={platform ? 0 : -1}
        aria-activedescendant={platform ? active : undefined} className="overflow-y-auto overscroll-contain outline-none"
        onScroll={event => {
          const node = event.currentTarget;
          if (limit < options.length && node.scrollHeight - node.scrollTop - node.clientHeight < 160) setLimit(limit + batch);
        }}>
        {options.slice(0, limit).map(({ value, label }, i) => (
          <div key={value} id={id + '-' + i} role="option" aria-selected={platform && source === value}
            aria-setsize={options.length} aria-posinset={i + 1} data-active={i === index}
            className="flex min-h-11 cursor-pointer items-center justify-between gap-2 rounded-xl px-3 py-1 break-all hover:bg-current/10 aria-selected:font-semibold"
            onPointerMove={event => { if (event.pointerType === 'mouse') setIndex(i); }}
            onClick={() => choose(value)}>
            {label}{platform && source === value && <Check size={16} aria-hidden />}
          </div>
        ))}
      </div>
      {!options.length && <p role="status" className="px-3 py-2 opacity-70">
        {term ? '검색 결과가 없습니다.' : '검색으로 태그를 찾아보세요.'}
      </p>}
      {!platform && <label className="flex min-h-11 shrink-0 items-center gap-2 border-t border-current/15 px-2">
        <Search size={16} aria-hidden />
        <input ref={input} role="combobox" aria-expanded="true" aria-controls={id} aria-autocomplete="list"
          aria-activedescendant={active} aria-label={field + ' 검색'} placeholder={field + ' 검색'}
          className="min-w-0 flex-1 bg-transparent text-base outline-none"
          value={query} onChange={event => {
            setQuery(event.target.value);
            setIndex(0);
            setLimit(batch);
            if (list.current) list.current.scrollTop = 0;
          }} />
      </label>}
    </div>
  );
}
