'use client';

import type { ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import Link from 'next/link';
import { useMouseDragScroll } from '../../hooks/useMouseDragScroll';
import { MY_PAGE_DASHBOARD_BOOK_LIMIT } from '../../lib/myPageSocial';
import { BookCover, type BookCoverLoading } from './BookCover';
import { BookDetailLink } from './BookDetailLink';

const showAllClass = '-mr-2 flex min-h-11 shrink-0 items-center gap-1 rounded-lg px-2 text-xs opacity-65 hover:text-accent-500 hover:opacity-100';
const showAllContent = <>전체 보기 <ChevronRight size={16} aria-hidden="true" /></>;

export function DashboardBookRow<T extends { id: string; title: string; coverUrl: string | null; coverTitle?: string | null }>({
  title, books, onOpenBook, getDetailId, getBookKey, onShowAll, showAllHref, renderDetail, coverLoading, compact = false, openInReader = false, headerAction, children,
}: {
  title: string;
  books: readonly T[];
  onOpenBook: (book: T) => void;
  getDetailId?: (book: T) => string | null;
  getBookKey?: (book: T) => string;
  onShowAll?: () => void;
  showAllHref?: string;
  renderDetail?: (book: T) => ReactNode;
  coverLoading?: BookCoverLoading;
  compact?: boolean;
  openInReader?: boolean;
  headerAction?: ReactNode;
  children?: ReactNode;
}) {
  const drag = useMouseDragScroll();

  return (
    <section aria-label={title} className="min-w-0">
      <div className="flex items-center justify-between gap-3">
        <h2 className={compact ? 'text-sm font-semibold' : 'text-lg font-semibold tracking-tight sm:text-xl'}>{title}</h2>
        {headerAction && <div className="ml-auto">{headerAction}</div>}
        {showAllHref ? <Link href={showAllHref} prefetch={false} aria-label={`${title} 전체 보기`} className={showAllClass}>{showAllContent}</Link>
          : onShowAll && <button type="button" onClick={onShowAll} aria-label={`${title} 전체 보기`} className={showAllClass}>{showAllContent}</button>}
      </div>
      {children && <div className="mt-2">{children}</div>}
      {books.length > 0 && (
        <ul data-dashboard-book-row tabIndex={0} aria-label={`${title} 가로 목록`} {...drag}
          onDragStart={(event) => event.preventDefault()}
          className="mt-3 flex gap-3 overflow-x-auto overscroll-x-contain pb-1 [scrollbar-width:none] sm:gap-4 [&::-webkit-scrollbar]:hidden data-[mouse-dragging=true]:cursor-grabbing data-[mouse-dragging=true]:select-none">
          {books.slice(0, MY_PAGE_DASHBOARD_BOOK_LIMIT).map((book) => {
            const detailId = getDetailId ? getDetailId(book) : book.id;
            const key = getBookKey?.(book) ?? book.id;
            const className = 'group block w-full rounded-lg text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent-500';
            const content = <>
              <BookCover url={book.coverUrl} identity={detailId ?? key}
                title={book.coverTitle === undefined ? book.title : book.coverTitle} large coverLoading={coverLoading} />
              <span className={`line-clamp-2 break-words font-semibold leading-snug group-hover:text-accent-500 ${compact ? 'mt-1.5 text-xs' : 'mt-2 text-sm'}`}>{book.title}</span>
              {renderDetail?.(book)}
            </>;
            return (
              <li key={key} className={`shrink-0 ${compact ? 'w-16 sm:w-[4.5rem]' : 'w-[var(--mypage-cover-width,clamp(5.5rem,29vw,7.5rem))]'}`}>
                {openInReader ? <button type="button" className={className} onClick={() => onOpenBook(book)}>{content}</button>
                  : <BookDetailLink bookId={detailId} onOpen={() => onOpenBook(book)} label={book.title} className={className}>
                    {content}
                  </BookDetailLink>}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
