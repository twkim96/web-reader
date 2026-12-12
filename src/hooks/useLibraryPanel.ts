import { useEffect, useRef, useState } from 'react';

// Keep the route and its search/scroll state underneath a same-URL dialog entry.
export function useLibraryPanel<T extends string>() {
  const [panel, setPanel] = useState<T | null>(null);
  const active = useRef<{ url: string; afterClose?: () => void; closing?: boolean } | null>(null);

  useEffect(() => {
    const pop = (event: PopStateEvent) => {
      const entry = active.current;
      if (!entry) return;
      active.current = null;
      setPanel(null);
      // A multi-entry jump must still reach the page's routing handlers.
      if (window.location.href !== entry.url) return;
      event.stopImmediatePropagation();
      entry.afterClose?.();
    };
    window.addEventListener('popstate', pop, true);
    return () => window.removeEventListener('popstate', pop, true);
  }, []);

  const open = (next: T) => {
    if (active.current) return;
    window.history.pushState({ ...window.history.state, libraryPanel: next }, '', '');
    active.current = { url: window.location.href };
    setPanel(next);
  };
  const dismiss = (afterClose?: () => void) => {
    const entry = active.current;
    if (!entry || entry.closing) return;
    entry.closing = true;
    entry.afterClose = afterClose;
    window.history.back();
  };
  return { panel, open, close: () => dismiss(), closeThen: dismiss };
}
