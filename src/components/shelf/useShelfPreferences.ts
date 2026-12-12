import { useState, useSyncExternalStore } from 'react';
import { ShelfSortMode, ShelfViewMode } from './bookUtils';

const VIEW_MODE_KEY = 'shelf_viewMode_v2';
const SORT_MODE_KEY = 'shelf_sortMode';

export const getStoredViewMode = (): ShelfViewMode => {
  if (typeof window === 'undefined') return 'simple';
  const saved = localStorage.getItem(VIEW_MODE_KEY);
  return saved === 'simple' || saved === 'grid' || saved === 'list' ? saved : 'simple';
};

const getStoredSortMode = (): ShelfSortMode => {
  if (typeof window === 'undefined') return 'recent';
  const saved = localStorage.getItem(SORT_MODE_KEY);
  return saved === 'alpha' || saved === 'recent' || saved === 'popularity'
    ? saved
    : 'recent';
};

const viewChanged = 'shelf-view-mode-changed';
const subscribeView = (notify: () => void) => {
  window.addEventListener(viewChanged, notify);
  window.addEventListener('storage', notify);
  return () => {
    window.removeEventListener(viewChanged, notify);
    window.removeEventListener('storage', notify);
  };
};

export const useShelfViewMode = () => useSyncExternalStore(subscribeView, getStoredViewMode, () => 'simple' as const);

export const setShelfViewMode = (mode: ShelfViewMode) => {
  localStorage.setItem(VIEW_MODE_KEY, mode);
  window.dispatchEvent(new Event(viewChanged));
};

export const useShelfPreferences = () => {
  const viewMode = useShelfViewMode();
  const [sortMode, setSortMode] = useState<ShelfSortMode>(getStoredSortMode);

  const updateSortMode = (next: ShelfSortMode) => {
    localStorage.setItem(SORT_MODE_KEY, next);
    setSortMode(next);
  };

  return {
    viewMode,
    sortMode,
    setSortMode: updateSortMode,
  };
};
