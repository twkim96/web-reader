'use client';

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, X } from 'lucide-react';
import { useBodyScrollLock } from '../../hooks/useBodyScrollLock';
import { useLibraryPanel } from '../../hooks/useLibraryPanel';
import { serialBookCover } from '../../lib/serialBookCover';
import { isGeneralBookCover } from '../../lib/generalBookCover';
import { fetchCoverSource, requestCoverSource } from '../../lib/bookCoverSource';
import { GeneratedBookCover } from '../shelf/GeneratedBookCover';

export type BookCoverLoading = 'direct' | 'direct-with-proxy-fallback';

type Props = {
  url: string | null;
  identity: string;
  title?: string | null;
  large?: boolean;
  backdrop?: boolean;
  zoomable?: boolean;
  coverLoading?: BookCoverLoading;
};

const directCoverOrigins = new Set(['https://comicthumb-phinf.pstatic.net', 'https://dn-img-page.kakao.com']);

function canLoadCoverDirectly(value: string | null) {
  if (!value) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && directCoverOrigins.has(url.origin)
      && !url.username && !url.password;
  } catch {
    return false;
  }
}

export function BookCover({ coverLoading = 'direct', ...props }: Props) {
  return <BookCoverImage key={JSON.stringify([coverLoading, props.url])} {...props} coverLoading={coverLoading} />;
}

function BookCoverImage({ url, identity, title, large = false, backdrop, zoomable, coverLoading }: Props) {
  const [nearViewport, setNearViewport] = useState(coverLoading === 'direct');
  const [directFailed, setDirectFailed] = useState(false);
  const [proxiedUrl, setProxiedUrl] = useState<string | null>();
  const art = useRef<HTMLCanvasElement>(null);
  const container = useRef<HTMLDivElement>(null);
  const mirror = useMemo(() => serialBookCover(url), [url]);
  const [mirrorFailed, setMirrorFailed] = useState(false);
  const useMirror = !!mirror && !mirrorFailed;
  const managed = isGeneralBookCover(url);
  const tryDirect = managed || coverLoading === 'direct'
    || (coverLoading === 'direct-with-proxy-fallback' && canLoadCoverDirectly(url));
  const loadThroughProxy = !useMirror && !managed && coverLoading !== 'direct' && nearViewport && (!tryDirect || directFailed);

  useEffect(() => {
    if (coverLoading === 'direct' || !url || !container.current) return;
    if (typeof IntersectionObserver === 'undefined') {
      const timer = window.setTimeout(() => setNearViewport(true), 0);
      return () => window.clearTimeout(timer);
    }
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      setNearViewport(true);
    }, { rootMargin: '120px' });
    observer.observe(container.current);
    return () => observer.disconnect();
  }, [coverLoading, url]);

  useEffect(() => {
    if (!loadThroughProxy || !url) return;
    const controller = new AbortController();
    let objectUrl: string | undefined;
    void fetchCoverSource(url, controller.signal).then((image) => {
      if (controller.signal.aborted) return;
      objectUrl = URL.createObjectURL(image);
      setProxiedUrl(objectUrl);
    }).catch(() => {
      if (!controller.signal.aborted) setProxiedUrl(null);
    });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [loadThroughProxy, url]);

  const showingDirect = nearViewport && tryDirect && !directFailed;
  const imageUrl = nearViewport && useMirror ? mirror : showingDirect ? url : proxiedUrl;
  const fallback = !url || ((managed || coverLoading === 'direct') && directFailed) || proxiedUrl === null;
  const image = imageUrl
    // Metadata provides the remote cover URL and its aspect ratio is preserved.
    // eslint-disable-next-line @next/next/no-img-element
    ? <img src={imageUrl} alt="" loading="lazy" referrerPolicy="no-referrer" onLoad={event => {
      // Reuse the decoded cover without a second CSS request carrying a referrer.
      art.current?.getContext('2d')?.drawImage(event.currentTarget, 0, 0, 32, 48);
    }} onError={() => {
      if (useMirror) setMirrorFailed(true);
      else if (showingDirect) setDirectFailed(true);
      else setProxiedUrl(null);
    }} className="h-full w-full object-cover" /> : null;
  return (
    <div ref={container} className={`flex shrink-0 items-center justify-center overflow-hidden rounded-lg bg-[color-mix(in_srgb,currentColor_6%,transparent)] ${large ? 'aspect-[2/3] w-full' : 'h-[72px] w-12'}`}>
      {backdrop && imageUrl && <canvas ref={art} aria-hidden="true" width={32} height={48} className="hidden" />}
      {imageUrl
        ? zoomable && title
          ? <ZoomableCover src={imageUrl} original={originalCover(url, useMirror)} title={title}>{image}</ZoomableCover>
          : image
        : fallback && title
          ? <GeneratedBookCover identity={identity} title={title} variant={large ? 'grid' : 'list'} />
          : <BookOpen size={large ? 28 : 20} className="opacity-20" />}
    </div>
  );
}

function originalCover(url: string | null, mirrored: boolean) {
  if (!url) return null;
  if (/^https:\/\/comicthumb-phinf\.pstatic\.net\/.+\?type=(?:m\d+x\d+|w\d+)$/.test(url)) {
    return url.split('?')[0];
  }
  return mirrored ? url : null;
}

type CoverPreview = { src: string; original: string | null; title: string };

function ZoomableCover({ src, original, title, children }: CoverPreview & { children: React.ReactNode }) {
  const { panel, open, close } = useLibraryPanel<'cover'>();
  return (
    <>
      <button type="button" aria-label={`${title} 표지 확대`} aria-haspopup="dialog"
        className="h-full w-full cursor-zoom-in focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent-500"
        onClick={() => open('cover')}>
        {children}
      </button>
      {panel && <CoverDialog src={src} original={original} title={title} close={close} />}
    </>
  );
}

function CoverDialog({ src, original, title, close }: CoverPreview & { close: () => void }) {
  const preview = useRef<HTMLImageElement>(null);
  const [large, setLarge] = useState<string>();
  useEffect(() => {
    if (!original) return;
    const controller = new AbortController();
    let objectUrl: string | undefined;
    const load = async () => {
      if (controller.signal.aborted) return;
      const blob = await requestCoverSource(original, controller.signal, true);
      if (controller.signal.aborted) return;
      const candidate = new Image();
      objectUrl = URL.createObjectURL(blob);
      candidate.src = objectUrl;
      await candidate.decode();
      if (!controller.signal.aborted && preview.current && candidate.naturalWidth > preview.current.naturalWidth) {
        setLarge(objectUrl);
      }
    };
    // Skip requests for effects already cleaned up during the same turn.
    queueMicrotask(() => void load().catch(() => { /* Keep the visible cover on failure. */ }));
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [original]);

  const ref = useRef<HTMLDialogElement>(null);
  useBodyScrollLock();
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  return (
    <dialog ref={ref} aria-label={`${title} 표지 크게 보기`}
      className="fixed inset-0 m-auto max-h-none max-w-none overflow-visible bg-transparent p-0 text-white backdrop:bg-black/80 backdrop:backdrop-blur-sm"
      onCancel={event => { event.preventDefault(); close(); }}
      onClick={close}>
      <button type="button" aria-label="표지 닫기"
        className="absolute bottom-full right-0 mb-2 grid size-11 place-items-center rounded-full bg-white/15 hover:bg-white/25">
        <X size={22} aria-hidden />
      </button>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img ref={preview} src={large ?? src} alt={`${title} 표지`} referrerPolicy="no-referrer"
        className="block w-auto max-w-[calc(100vw-2rem)] rounded-lg object-contain"
        style={{ height: 'min(80rem, 100dvh - 8rem - 2 * max(env(safe-area-inset-top), env(safe-area-inset-bottom)))' }} />
    </dialog>
  );
}
