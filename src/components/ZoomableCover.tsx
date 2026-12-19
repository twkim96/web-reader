'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { useBodyScrollLock } from '../hooks/useBodyScrollLock';
import { useLibraryPanel } from '../hooks/useLibraryPanel';
import { requestCoverSource } from '../lib/bookCoverSource';

export function originalCover(url: string | null, mirrored: boolean) {
  if (!url) return null;
  if (/^https:\/\/comicthumb-phinf\.pstatic\.net\/.+\?type=(?:m\d+x\d+|w\d+)$/.test(url)) {
    return url.split('?')[0];
  }
  return mirrored ? url : null;
}

type CoverPreview = { src: string; original: string | null; title: string };

export function ZoomableCover({ src, original, title, children }: CoverPreview & { children: React.ReactNode }) {
  const { panel, open, close } = useLibraryPanel<'cover'>();
  return (
    <>
      <button type="button" aria-label={`${title} 표지 확대`} aria-haspopup="dialog"
        className="relative block h-full w-full cursor-zoom-in focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent-500"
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
