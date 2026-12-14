'use client';

import { useEffect, useMemo, useState } from 'react';
import { isGuestOwner, type OwnerKey } from '../lib/ownerIdentity';
import { myPageRequest } from '../lib/myPageSocialClient';
import { changeReadList, emptyReadList, readKeys, type ReadList, type ReadTarget } from '../lib/readList';

const cacheKey = (owner: OwnerKey) => 'read-list:' + owner;
function cached(owner: OwnerKey): ReadList {
  try {
    const data = JSON.parse(window.localStorage.getItem(cacheKey(owner)) ?? 'null');
    if (Number.isSafeInteger(data?.revision) && Array.isArray(data.groups)
      && data.groups.every((group: { keys: string[] }) => Array.isArray(group?.keys))) return data;
  } catch { /* A private list may still be available online. */ }
  return emptyReadList;
}

type Notice = { text: string; undo?: ReadTarget };

export function useReadList(owner: OwnerKey) {
  const [state, setState] = useState(() => ({ owner, list: cached(owner) }));
  const list = state.owner === owner ? state.list : emptyReadList;
  const hidden = useMemo(() => new Set(list.groups.flatMap(group => group.keys)), [list]);
  const [message, setMessage] = useState<{ owner: OwnerKey; notice: Notice }>();
  const [pending, setPending] = useState(false);
  useEffect(() => {
    if (pending) return;
    const controller = new AbortController();
    const refresh = async () => {
      try {
        const next = isGuestOwner(owner) ? cached(owner)
          : await myPageRequest<ReadList>({ view: 'read-list' }, { owner, signal: controller.signal });
        if (controller.signal.aborted || !Array.isArray(next.groups)) return;
        setState(old => old.owner === owner && old.list.revision >= next.revision ? old : { owner, list: next });
        if (next.revision > cached(owner).revision) window.localStorage.setItem(cacheKey(owner), JSON.stringify(next));
      } catch { /* Keep the last acknowledged offline state. */ }
    };
    void refresh();
    window.addEventListener('focus', refresh);
    window.addEventListener('online', refresh);
    return () => {
      controller.abort();
      window.removeEventListener('focus', refresh);
      window.removeEventListener('online', refresh);
    };
  }, [owner, pending]);
  useEffect(() => {
    if (!message) return;
    const timer = window.setTimeout(() => setMessage(undefined), 5500);
    return () => window.clearTimeout(timer);
  }, [message]);

  async function change(book: ReadTarget, hide: boolean) {
    if (pending) return;
    setPending(true);
    const keys = readKeys(book);
    const previous = isGuestOwner(owner) ? cached(owner) : list;
    const optimistic = changeReadList(previous, hide, keys);
    setState({ owner, list: optimistic });
    try {
      const next = isGuestOwner(owner) ? optimistic
        : await myPageRequest<ReadList>({ action: 'read-list' }, { owner, body: { hide, keys, revision: previous.revision } });
      try { window.localStorage.setItem(cacheKey(owner), JSON.stringify(next)); }
      catch { if (isGuestOwner(owner)) throw Error('기기에 저장하지 못했습니다.'); }
      setState({ owner, list: next });
      setMessage({ owner, notice: hide ? { text: '목록과 추천에서 숨겼습니다.', undo: book } : { text: '숨김을 해제했습니다.' } });
    } catch {
      setState({ owner, list: previous });
      setMessage({ owner, notice: { text: '저장하지 못했습니다. 다시 시도해 주세요.' } });
    } finally {
      setPending(false);
    }
  }
  return { hidden, pending, change, notice: message?.owner === owner ? message.notice : undefined };
}
