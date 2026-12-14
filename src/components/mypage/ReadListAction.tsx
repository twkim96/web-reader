import { Eye, EyeOff } from 'lucide-react';
import type { ReadTarget } from '../../lib/readList';

export type ReadListControls = {
  hiddenTab: boolean;
  pending: boolean;
  change: (book: ReadTarget, hide: boolean) => void;
};

export function ReadListAction({ book, controls }: { book: ReadTarget & { title: string }; controls: ReadListControls }) {
  const label = controls.hiddenTab ? '숨김 해제' : '숨기기';
  return (
    <button type="button" aria-label={book.title + ' ' + label} title={label} disabled={controls.pending}
      className="relative z-10 flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-1.5 self-center rounded-full text-xs font-medium opacity-65 transition-colors hover:bg-current/5 hover:text-accent-500 hover:opacity-100 disabled:opacity-40"
      onClick={() => controls.change(book, !controls.hiddenTab)}>
      {controls.hiddenTab ? <><Eye size={17} />해제</> : <EyeOff size={18} />}
    </button>
  );
}
