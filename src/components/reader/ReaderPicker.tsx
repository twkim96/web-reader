'use client';

import { useId, useLayoutEffect, useRef, useState } from 'react';
import { Check, ChevronDown, Search } from 'lucide-react';
import { READER_FONT_FAMILIES } from '../../lib/readerTypography';

type Choice<T extends string> = { value: T; label: string; disabled?: boolean };

export function ReaderPicker<T extends string>({ label, options, value, onSelect, searchable, fontOptions }: {
  label: string;
  options: readonly Choice<T>[];
  value: string;
  onSelect: (value: T) => void;
  searchable?: boolean;
  fontOptions?: boolean;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDialogElement>(null);
  const id = useId();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const current = options.find(item => item.value === value) ?? options[0];
  const visible = options.filter(item => item.label.toLowerCase().includes(query.trim().toLowerCase()));

  useLayoutEffect(() => {
    const panel = popup.current;
    const anchor = trigger.current;
    if (!open || !panel || !anchor) return;
    const viewport = window.visualViewport;
    // A top-layer dialog avoids clipping by the sheet's scroll container.
    const place = () => {
      const box = anchor.getBoundingClientRect();
      const x = (viewport?.offsetLeft ?? 0) + 10;
      const y = (viewport?.offsetTop ?? 0) + 10;
      const width = (viewport?.width ?? window.innerWidth) - 20;
      const height = (viewport?.height ?? window.innerHeight) - 20;
      const above = box.top - y - 6;
      const below = y + height - box.bottom - 6;
      const up = below < Math.min(panel.scrollHeight, 320) && above > below;
      panel.style.maxWidth = width + 'px';
      panel.style.maxHeight = Math.min(320, height, Math.max(156, above, below)) + 'px';
      panel.style.left = Math.max(x, Math.min(box.right, x + width) - panel.offsetWidth) + 'px';
      const top = up ? box.top - panel.offsetHeight - 6 : box.bottom + 6;
      panel.style.top = Math.max(y, Math.min(top, y + height - panel.offsetHeight)) + 'px';
    };
    const selected = panel.querySelector<HTMLButtonElement>('[aria-pressed=true]');
    const initial = selected ?? panel.querySelector<HTMLButtonElement>('button:enabled');
    if (initial) initial.autofocus = true;
    panel.showModal();
    place();
    selected?.scrollIntoView({ block: 'nearest' });
    const observer = new ResizeObserver(place);
    observer.observe(panel);
    window.addEventListener('resize', place);
    viewport?.addEventListener('resize', place);
    viewport?.addEventListener('scroll', place);
    return () => {
      observer.disconnect();
      viewport?.removeEventListener('resize', place);
      viewport?.removeEventListener('scroll', place);
      window.removeEventListener('resize', place);
      panel.close();
      anchor.focus({ preventScroll: true });
    };
  }, [open]);

  return <>
    <button ref={trigger} type="button" aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id : undefined}
      data-reader-picker={label} onClick={() => { setQuery(''); setOpen(true); }}
      className="flex min-h-12 w-full min-w-0 items-center justify-between gap-2 text-sm">
      <span className="shrink-0">{label}</span>
      <span className="flex min-w-0 items-center gap-1 font-semibold">
        <span className="truncate">{current?.label}</span><ChevronDown size={15} className="shrink-0 opacity-70" />
      </span>
    </button>
    {open && <dialog ref={popup} id={id} aria-label={label}
      className="reader-picker app-picker-surface app-menu-dock fixed m-0 flex flex-col overflow-hidden rounded-3xl p-1 text-sm backdrop:bg-black/10"
      onCancel={event => { event.preventDefault(); setOpen(false); }}
      onClick={event => {
        event.stopPropagation();
        if (event.target === event.currentTarget) setOpen(false);
      }}
      onKeyDown={event => {
        event.stopPropagation();
        if (event.nativeEvent.isComposing) return;
        if (event.key === 'Escape') { event.preventDefault(); setOpen(false); return; }
        const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
        if (!step) return;
        event.preventDefault();
        const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled'));
        const index = items.findIndex(item => item === document.activeElement);
        items[index < 0 ? 0 : (index + step + items.length) % items.length]?.focus();
      }}>
      {searchable && <label className="flex shrink-0 items-center gap-2 border-b border-current/10 px-3">
        <Search size={16} /><input type="search" aria-label={label + ' 검색'} placeholder={label + ' 검색'}
          className="min-h-11 min-w-0 flex-1 bg-transparent text-base" value={query} onChange={e => setQuery(e.target.value)} />
      </label>}
      <div role="group" aria-label={label + ' 선택'} data-reader-font-options={fontOptions}
        className="min-h-0 overflow-y-auto overscroll-contain">
        {visible.map(item => <button key={item.value} type="button" disabled={item.disabled}
          data-picker-value={item.value} aria-pressed={item.value === current.value}
          className="flex min-h-11 w-full items-center justify-between gap-3 rounded-xl px-3 py-2 text-left break-words hover:bg-current/5 focus-visible:-outline-offset-2 disabled:opacity-45 aria-pressed:font-semibold"
          onClick={() => { setOpen(false); onSelect(item.value); }}>
          <span className="min-w-0" style={fontOptions ? { fontFamily: READER_FONT_FAMILIES[item.value], fontSize: '1rem' } : undefined}>{item.label}</span>
          {item.value === current.value && <Check size={17} className="shrink-0 text-accent-500" aria-hidden="true" />}
        </button>)}
        {!visible.length && <p role="status" className="p-3 opacity-70">검색 결과가 없습니다.</p>}
      </div>
    </dialog>}
  </>;
}
