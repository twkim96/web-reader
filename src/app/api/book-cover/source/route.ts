import {
  BOOK_COVER_PROXY_MAX_BYTES,
  parseBookCoverSourceUrl,
  sniffBookCoverContentType,
} from '../../../../server/bookCoverProxy';
import { fetchAllowedRedirects, readBoundedBody, ResponseSizeError } from '../../../../server/boundedFetch';

export const runtime = 'nodejs';
export const maxDuration = 20;

const REQUEST_MAX_BYTES = 4_096;
const FETCH_TIMEOUT_MS = 12_000;
const USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/120 Safari/537.36';

const errorResponse = (status: number, message: string) => Response.json(
  { status: 'error', message },
  { status, headers: { 'Cache-Control': 'no-store' } },
);

export async function POST(request: Request) {
  if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) {
    return errorResponse(415, 'invalid content type');
  }
  const declaredRequestBytes = Number(request.headers.get('content-length'));
  if (Number.isFinite(declaredRequestBytes) && declaredRequestBytes > REQUEST_MAX_BYTES) {
    return errorResponse(413, 'request too large');
  }

  let body: unknown;
  try {
    const text = await request.text();
    if (new TextEncoder().encode(text).byteLength > REQUEST_MAX_BYTES) {
      return errorResponse(413, 'request too large');
    }
    body = JSON.parse(text);
  } catch {
    return errorResponse(400, 'invalid request');
  }
  const rawUrl = body && typeof body === 'object' && !Array.isArray(body)
    ? (body as Record<string, unknown>).url
    : null;
  const temporary = (body as { temporary?: unknown } | null)?.temporary === true;
  const sourceUrl = parseBookCoverSourceUrl(rawUrl);
  if (!sourceUrl) return errorResponse(400, 'cover URL is not allowed');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const response = await fetchAllowedRedirects(sourceUrl, {
      signal: controller.signal,
      cache: 'no-store',
      headers: {
        Accept: 'image/avif,image/webp,image/png,image/jpeg,image/gif,*/*;q=0.5',
        'User-Agent': USER_AGENT,
      },
    }, (url) => Boolean(parseBookCoverSourceUrl(url.href)));
    if (!response.ok) return errorResponse(502, `cover HTTP ${response.status}`);
    if (!parseBookCoverSourceUrl(response.url)) {
      return errorResponse(502, 'cover redirect is not allowed');
    }
    const buffer = await readBoundedBody(response, BOOK_COVER_PROXY_MAX_BYTES);
    if (buffer.byteLength === 0 || buffer.byteLength > BOOK_COVER_PROXY_MAX_BYTES) {
      return errorResponse(buffer.byteLength === 0 ? 502 : 413, 'cover size is invalid');
    }
    const contentType = sniffBookCoverContentType(new Uint8Array(buffer));
    if (!contentType) return errorResponse(415, 'cover payload is not a supported image');
    return new Response(buffer, {
      status: 200,
      headers: {
        'Content-Type': contentType,
        'Content-Length': String(buffer.byteLength),
        'Cache-Control': temporary ? 'private, no-store' : 'private, max-age=300',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch (error) {
    if (error instanceof ResponseSizeError) return errorResponse(413, 'cover is too large');
    if (controller.signal.aborted) return errorResponse(504, 'cover fetch timed out');
    console.warn('[BookCoverProxy] cover fetch failed:', error);
    return errorResponse(502, 'cover fetch failed');
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}
