// Scope a return position to one account and one browser-history entry. The
// stored link is an anchor on the list, not a new navigation or a document read.
type ListPosition = { owner: string; hash: string; y: number; href?: string; offset?: number };

const findLink = (href: string) => {
  const matches = document.querySelectorAll<HTMLAnchorElement>(`[data-my-page] a[href="${CSS.escape(href)}"]`);
  return [...matches].find(el => el.getClientRects().length > 0);
};

export function rememberMyPageList(owner: string, href?: string) {
  if (!Number.isFinite(window.scrollY)) return;
  const target = href ? findLink(href) : undefined;
  const entry: ListPosition = { owner, hash: window.location.hash, y: window.scrollY,
    ...(target ? { href, offset: target.getBoundingClientRect().top } : {}) };
  window.history.replaceState({ ...window.history.state, myPageListScroll: entry }, '', window.location.href);
}

export function restoreMyPageList(owner: string) {
  const entry = window.history.state?.myPageListScroll as ListPosition | undefined;
  if (!entry || entry.owner !== owner || entry.hash !== window.location.hash || !Number.isFinite(entry.y)) return;
  return restoreListViewport(() => {
    if (window.location.hash !== entry.hash) return null;
    const link = entry.href && findLink(entry.href);
    const y = link && Number.isFinite(entry.offset)
      ? window.scrollY + link.getBoundingClientRect().top - entry.offset! : entry.y;
    return { y, ready: !entry.href || Boolean(link) };
  });
}

// Keep waiting only while an asynchronous/progressive list regains its height.
// Stop immediately for a real user gesture rather than fight manual scrolling.
export function restoreListViewport(target: () => { y: number; ready: boolean } | null) {
  let frame = 0;
  let stopped = false;
  let stable = 0;
  const stop = () => {
    stopped = true;
    cancelAnimationFrame(frame);
    observer?.disconnect();
    mutations?.disconnect();
    clearTimeout(expiry);
    for (const event of inputs) window.removeEventListener(event, stop, true);
  };
  const align = () => {
    if (stopped) return;
    const next = target();
    if (!next) return stop();
    const { y, ready } = next;
    window.scrollTo({ top: Math.max(0, y), behavior: 'instant' });
    // Wait a frame beyond native Back restoration. If data is not ready, the
    // resize observer retries when the paged/async list regains its height.
    if (ready && Math.abs(window.scrollY - Math.max(0, y)) < 2) {
      if (++stable >= 2) return stop();
      schedule();
    } else stable = 0;
  };
  const schedule = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(align);
  };
  const inputs = ['wheel', 'touchstart', 'pointerdown', 'keydown'];
  const observer = window.ResizeObserver ? new window.ResizeObserver(schedule) : undefined;
  observer?.observe(document.body);
  const mutations = window.MutationObserver ? new window.MutationObserver(schedule) : undefined;
  mutations?.observe(document.body, { childList: true, subtree: true });
  const expiry = setTimeout(stop, 5000);
  for (const event of inputs) window.addEventListener(event, stop, { capture: true, passive: true });
  schedule();
  return stop;
}
