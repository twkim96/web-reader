'use client';

import { useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { previewTagsForBook, type UnifiedDisplayTag } from '../lib/discoveryTagSlots';

export function BookTags({ tags, onSearch }: {
  tags: readonly UnifiedDisplayTag[];
  onSearch?: (query: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const primary = tags.filter(tag => tag.isAi && !tag.secondary);
  const preview = previewTagsForBook(tags);
  const hidden = tags.length - preview.length;
  const groups: [string, readonly UnifiedDisplayTag[]][] = onSearch ? [['', open ? tags : preview]] : open ? [
    ['핵심 태그', primary],
    ['추가 요소', tags.filter(tag => tag.secondary)],
    ['플랫폼 태그', tags.filter(tag => !tag.isAi)],
  ] : [['', preview]];
  return <div className="min-w-0 space-y-1.5 text-xs leading-relaxed">
    {groups.map(([heading, items]) => items.length > 0 && <div key={heading}>
      {heading && <div className="mb-0.5 text-[11px] font-semibold opacity-60">{heading}</div>}
      <ul className="flex flex-wrap gap-x-2.5 gap-y-1">
        {items.map(tag => {
          const props = {
            'data-book-catalog-tag': 'true',
            'data-ai-tag': tag.isAi ? 'true' : undefined,
            title: !onSearch && tag.isAi ? (tag.secondary ? 'AI 추가 요소' : 'AI 핵심 태그') : undefined,
            className: 'break-all hover:underline ' + (onSearch ? 'font-medium text-accent-500' : tag.isAi
              ? 'font-medium text-accent-500' + (tag.secondary ? ' opacity-80' : '')
              : 'opacity-65 hover:opacity-100'),
          };
          return <li key={tag.key} className="min-w-0">
            {onSearch
              ? <button type="button" {...props} onClick={() => onSearch(`#${tag.label}`)}>#{tag.label}</button>
              : <span {...props}>#{tag.label}</span>}
          </li>;
        })}
      </ul>
    </div>)}
    {hidden > 0 && <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}
      className="inline-flex min-h-8 items-center gap-1 rounded-md font-medium opacity-70 hover:opacity-100">
      {open ? '태그 접기' : `태그 ${hidden}개 더보기`}
      <ChevronDown size={14} aria-hidden className={open ? 'rotate-180' : ''} />
    </button>}
  </div>;
}

export function ExcludedTags({ groups, selected, onChange, showSelected = true }: {
  showSelected?: boolean;
  groups: readonly { slotName: string; values: readonly { label: string }[] }[];
  selected: string[];
  onChange: (labels: string[]) => void;
}) {
  return <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
    <select aria-label="AI 태그 제외" className="min-h-9 rounded-lg px-2 ring-1 ring-inset ring-current/15" value=""
      onChange={event => { if (event.target.value) onChange([...selected, event.target.value]); }}>
      <option value="">AI 태그 제외</option>
      {groups.map(group => <optgroup key={group.slotName} label={group.slotName}>
        {group.values.filter(value => !selected.includes(value.label)).map(({ label }) =>
          <option key={label} value={label}>{label}</option>)}
      </optgroup>)}
    </select>
    {showSelected && selected.map(label => <button key={label} type="button" aria-label={`#${label} 제외 해제`}
      className="min-h-9 rounded-lg bg-current/5 px-2 font-medium"
      onClick={() => onChange(selected.filter(item => item !== label))}>
      제외 #{label} ×
    </button>)}
  </div>;
}
