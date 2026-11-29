// An imported SW script participates in update detection even if sw.js is unchanged.
// Source changes also produce a new build ID for same-version app refreshes.
export const dynamic = 'force-static';

export function GET() {
  return new Response([
    `self.PC_READER_BUILD_ID = ${JSON.stringify(process.env.NEXT_PUBLIC_APP_BUILD_ID ?? 'development')};`,
    `self.PC_READER_HAS_OFFLINE_ASSETS = ${process.env.NODE_ENV === 'production'};`,
    `self.PC_READER_FONT_REVISION = ${JSON.stringify(process.env.NEXT_PUBLIC_READER_FONT_REVISION ?? '')};`,
  ].join('\n'), {
    headers: { 'Content-Type': 'application/javascript', 'Cache-Control': 'no-cache' },
  });
}
