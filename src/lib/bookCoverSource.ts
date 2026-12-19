import { isSerialBookCover } from './serialBookCover.ts';
import { isGeneralBookCover } from './generalBookCover.ts';

export async function requestCoverSource(coverUrl: string, signal: AbortSignal, temporary = false) {
  const response = isGeneralBookCover(coverUrl) || isSerialBookCover(coverUrl)
    ? await fetch(coverUrl, { cache: temporary ? 'no-store' : 'default', signal, credentials: 'omit', referrerPolicy: 'no-referrer' })
    : await fetch('/api/book-cover/source', {
      method: 'POST',
      cache: temporary ? 'no-store' : 'default',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: coverUrl, temporary: temporary || undefined }),
      signal,
    });
  if (!response.ok) throw new Error(`표지 이미지를 가져오지 못했습니다. (${response.status})`);
  const contentType = response.headers.get('content-type')?.split(';', 1)[0]?.trim() ?? '';
  if (!contentType.startsWith('image/')) throw new Error('표지 응답이 이미지가 아닙니다.');
  const source = await response.blob();
  if (source.size === 0) throw new Error('표지 이미지가 비어 있습니다.');
  return source;
}

type PendingCoverSource = { controller: AbortController; promise: Promise<Blob>; readers: number };
const pendingSources = new Map<string, PendingCoverSource>();

export async function fetchCoverSource(coverUrl: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  let request = pendingSources.get(coverUrl);
  if (!request) {
    const controller = new AbortController();
    const promise = requestCoverSource(coverUrl, controller.signal).finally(() => {
      if (pendingSources.get(coverUrl)?.controller === controller) pendingSources.delete(coverUrl);
    });
    request = { controller, promise, readers: 0 };
    pendingSources.set(coverUrl, request);
  }

  const shared = request;
  shared.readers += 1;
  return new Promise<Blob>((resolve, reject) => {
    const release = () => {
      signal?.removeEventListener('abort', abort);
      shared.readers -= 1;
    };
    const abort = () => {
      release();
      if (shared.readers === 0 && pendingSources.get(coverUrl) === shared) {
        pendingSources.delete(coverUrl);
        shared.controller.abort();
      }
      reject(signal?.reason);
    };
    signal?.addEventListener('abort', abort, { once: true });
    shared.promise.then((blob) => {
      if (signal?.aborted) return;
      release();
      resolve(blob);
    }, (error) => {
      if (signal?.aborted) return;
      release();
      reject(error);
    });
  });
}
