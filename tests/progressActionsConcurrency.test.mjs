import 'fake-indexeddb/auto';

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import React, { act, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { parseHTML } from 'linkedom';

import { useProgressActions } from '../src/hooks/useProgressActions.ts';
import { closeLocalDB } from '../src/lib/localDB.ts';
import { LOCAL_DB_NAME } from '../src/lib/localDBSchema.ts';
import {
  loadProgressFromLocalV5,
  saveProgressToLocalV5,
} from '../src/lib/localDBV5.ts';
import {
  makeFirebaseOwnerKey,
  makeGuestOwnerKey,
  makeOwnerKey,
} from '../src/lib/ownerIdentity.ts';
import { decideProgressTransaction } from '../src/lib/progressSyncTransaction.ts';
import { ProgressSyncWorker } from '../src/lib/progressSyncWorker.ts';
import { decideBookmarkTransaction } from '../src/lib/bookmarkSyncTransaction.ts';
import { enqueueProgressEventV5, getOutboxEventsV5, storeRemoteProgressHeadV5 } from '../src/lib/syncOutboxV5.ts';
import { setSyncSessionIdForTests } from '../src/lib/syncSession.ts';

const require = createRequire(import.meta.url);
// Source .ts files are CommonJS under the current package boundary. Requiring
// the singleton matches the instance captured inside useProgressActions.
const { ownerRuntime } = require('../src/lib/ownerRuntime.ts');
const sessionId = 'session-progress-actions';

const resetDatabase = async () => {
  await closeLocalDB();
  await new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(LOCAL_DB_NAME);
    request.onsuccess = resolve;
    request.onerror = () => reject(request.error);
  });
};

const bookmark = (id, createdAt) => ({
  id,
  type: 'manual',
  name: id,
  cfi: `cfi-${id}`,
  progressPercent: 20,
  createdAt,
  color: '#f59e0b',
});

const progress = (bookmarks, overrides = {}) => ({
  bookId: 'book-1',
  cfi: 'local-cfi',
  anchorCfi: 'local-cfi',
  progressPercent: 20,
  lastRead: 10,
  bookmarks,
  ...overrides,
});

test.beforeEach(async () => {
  await resetDatabase();
  ownerRuntime.clear();
  setSyncSessionIdForTests(sessionId);
});

test.after(async () => {
  ownerRuntime.clear();
  setSyncSessionIdForTests(undefined);
  await resetDatabase();
});

test('explicit local bookmark mutation converges React to transaction-current X+Y after a remote render wins the optimistic race', async () => {
  const previousWindow = globalThis.window;
  const previousDocument = globalThis.document;
  const previousActEnvironment = globalThis.IS_REACT_ACT_ENVIRONMENT;
  const previousCustomEvent = globalThis.CustomEvent;
  const previousBroadcastChannel = globalThis.BroadcastChannel;
  const { window } = parseHTML('<html><body><div id="app"></div></body></html>');
  globalThis.window = window;
  globalThis.document = window.document;
  globalThis.CustomEvent = window.CustomEvent;
  globalThis.BroadcastChannel = undefined;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;

  const ownerKey = makeOwnerKey(makeFirebaseOwnerKey('progress-actions-race'), 'library:local');
  ownerRuntime.activate(ownerKey);

  const remoteY = bookmark('remote-y', 20);
  const localX = bookmark('local-x', 30);
  const remoteDisplay = progress([remoteY], {
    syncRevision: 1,
    acceptedEventId: 'remote-y-event',
  });
  const initialDisplay = progress([]);
  await saveProgressToLocalV5(ownerKey, remoteDisplay);

  let controls;
  let renderedProgress = { 'book-1': initialDisplay };
  const Harness = () => {
    const [progressState, setProgress] = useState({ 'book-1': initialDisplay });
    const progressRef = useRef({ 'book-1': initialDisplay });
    const deviceId = useRef('device-local');
    const actions = useProgressActions({
      activeBook: { id: 'book-1' },
      user: { uid: 'progress-actions-race' },
      deviceId,
      progressRef,
      setProgress,
    });
    useEffect(() => {
      renderedProgress = progressState;
      controls = { actions, progressRef, setProgress };
    }, [actions, progressState]);
    return null;
  };

  const root = createRoot(window.document.getElementById('app'));
  try {
    await act(async () => {
      root.render(React.createElement(Harness));
    });

    let commit;
    await act(async () => {
      commit = controls.actions.saveBookmarkMutation('book-1', {
        kind: 'upsert',
        bookmark: localX,
      });

      controls.progressRef.current = {
        ...controls.progressRef.current,
        'book-1': remoteDisplay,
      };
      controls.setProgress((prev) => ({ ...prev, 'book-1': remoteDisplay }));
      assert.equal(await commit, true);
    });

    const stored = await loadProgressFromLocalV5(ownerKey, 'book-1');
    assert.deepEqual(stored.bookmarks.map(({ id }) => id), ['local-x', 'remote-y']);
    assert.deepEqual(renderedProgress['book-1'].bookmarks.map(({ id }) => id), ['local-x', 'remote-y']);

    const bookmarkEvents = (await getOutboxEventsV5(ownerKey))
      .filter((event) => event.target.kind === 'bookmark');
    assert.equal(bookmarkEvents.length, 1);
    assert.equal(bookmarkEvents[0].operation, 'bookmark.upsert');
    assert.equal(bookmarkEvents[0].target.bookmarkId, 'local-x');
  } finally {
    await act(async () => {
      root.unmount();
    });
    ownerRuntime.clear();
    globalThis.window = previousWindow;
    globalThis.document = previousDocument;
    globalThis.CustomEvent = previousCustomEvent;
    globalThis.BroadcastChannel = previousBroadcastChannel;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousActEnvironment;
  }
});

test('guest position and bookmark writes preserve changes owned by another tab and converge the display', async () => {
  const previousWindow = globalThis.window;
  const previousDocument = globalThis.document;
  const previousActEnvironment = globalThis.IS_REACT_ACT_ENVIRONMENT;
  const previousCustomEvent = globalThis.CustomEvent;
  const previousBroadcastChannel = globalThis.BroadcastChannel;
  const { window } = parseHTML('<html><body><div id="app"></div></body></html>');
  globalThis.window = window;
  globalThis.document = window.document;
  globalThis.CustomEvent = window.CustomEvent;
  globalThis.BroadcastChannel = undefined;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;

  const ownerKey = makeOwnerKey(makeGuestOwnerKey('progress-actions-guest'), 'library:local');
  ownerRuntime.activate(ownerKey);

  const initialDisplay = progress([]);
  const staleRelocateBookmarks = initialDisplay.bookmarks;
  const localX = bookmark('local-x', 30);
  const localY = bookmark('local-y', 40);
  const otherTabMark = bookmark('other-tab', 20);
  const otherTabAuto = { ...bookmark('other-tab-auto', 25), type: 'auto' };
  const newerPosition = progress([otherTabMark, otherTabAuto], {
    cfi: 'other-tab-position', anchorCfi: 'other-tab-anchor', progressPercent: 65, lastRead: 100,
  });
  await saveProgressToLocalV5(ownerKey, initialDisplay);

  let controls;
  let renderedProgress = { 'book-1': initialDisplay };
  const Harness = () => {
    const [progressState, setProgress] = useState({ 'book-1': initialDisplay });
    const progressRef = useRef({ 'book-1': initialDisplay });
    const deviceId = useRef('device-guest');
    const actions = useProgressActions({
      activeBook: { id: 'book-1' },
      user: null,
      deviceId,
      progressRef,
      setProgress,
    });
    useEffect(() => {
      renderedProgress = progressState;
      controls = { actions, progressRef };
    }, [actions, progressState]);
    return null;
  };

  const root = createRoot(window.document.getElementById('app'));
  try {
    await act(async () => {
      root.render(React.createElement(Harness));
    });
    await saveProgressToLocalV5(ownerKey, newerPosition);

    await act(async () => {
      assert.equal(await controls.actions.saveBookmarkMutation('book-1', {
        kind: 'upsert',
        bookmark: localX,
      }), true);
    });
    const afterManual = await loadProgressFromLocalV5(ownerKey, 'book-1');
    assert.equal(afterManual.cfi, newerPosition.cfi);
    assert.equal(afterManual.anchorCfi, newerPosition.anchorCfi);
    assert.equal(afterManual.progressPercent, newerPosition.progressPercent);
    assert.equal(afterManual.lastRead, newerPosition.lastRead);
    assert.deepEqual(afterManual.bookmarks.map(({ id }) => id), ['local-x', 'other-tab', 'other-tab-auto']);
    assert.deepEqual(renderedProgress['book-1'], afterManual);

    const auto = { ...bookmark('local-auto', 45), type: 'auto' };
    const laterPosition = progress(afterManual.bookmarks, {
      cfi: 'later-tab-position', anchorCfi: 'later-tab-anchor', progressPercent: 80, lastRead: 150,
    });
    await saveProgressToLocalV5(ownerKey, laterPosition);
    await act(async () => assert.equal(await controls.actions.saveProgress(
      afterManual.cfi, afterManual.progressPercent, [auto, ...afterManual.bookmarks],
      { anchorCfi: afterManual.anchorCfi },
    ), true));
    const afterAuto = await loadProgressFromLocalV5(ownerKey, 'book-1');
    assert.deepEqual(afterAuto, { ...afterManual, ...laterPosition, bookmarks: [localX, otherTabMark, auto, otherTabAuto] });
    assert.deepEqual(renderedProgress['book-1'], afterAuto);

    await act(async () => {
      assert.equal(await controls.actions.saveBookmarkMutation('book-1', {
        kind: 'upsert',
        bookmark: localY,
      }), true);
      assert.equal(await controls.actions.saveProgress(
        'stale-relocate-cfi',
        35,
        staleRelocateBookmarks,
        { force: true },
      ), true);
    });

    const stored = await loadProgressFromLocalV5(ownerKey, 'book-1');
    assert.equal(stored.cfi, 'stale-relocate-cfi');
    assert.deepEqual(stored.bookmarks.filter(({ type }) => type === 'auto').map(({ id }) => id), ['local-auto', 'other-tab-auto']);
    assert.deepEqual(stored.bookmarks.filter(({ type }) => type === 'manual').map(({ id }) => id), ['local-y', 'local-x', 'other-tab']);
    assert.deepEqual(renderedProgress['book-1'], stored);
    assert.deepEqual(await getOutboxEventsV5(ownerKey), []);

    await act(async () => assert.equal(await controls.actions.deleteProgress('book-1'), true));
    const reset = await loadProgressFromLocalV5(ownerKey, 'book-1');
    assert.equal(reset.progressPercent, 0);
    assert.deepEqual(reset.bookmarks.map(({ id }) => id), ['local-y', 'local-x', 'other-tab']);
    assert.deepEqual(await getOutboxEventsV5(ownerKey), []);
  } finally {
    await act(async () => {
      root.unmount();
    });
    ownerRuntime.clear();
    globalThis.window = previousWindow;
    globalThis.document = previousDocument;
    globalThis.CustomEvent = previousCustomEvent;
    globalThis.BroadcastChannel = previousBroadcastChannel;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousActEnvironment;
  }
});

test('durable bookmark commit stays successful when the first convergence read fails and later reconciles', async () => {
  const previousWindow = globalThis.window;
  const previousDocument = globalThis.document;
  const previousActEnvironment = globalThis.IS_REACT_ACT_ENVIRONMENT;
  const previousCustomEvent = globalThis.CustomEvent;
  const previousBroadcastChannel = globalThis.BroadcastChannel;
  const previousWarn = console.warn;
  const { window } = parseHTML('<html><body><div id="app"></div></body></html>');
  globalThis.window = window;
  globalThis.document = window.document;
  globalThis.CustomEvent = window.CustomEvent;
  globalThis.BroadcastChannel = undefined;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;

  const warnings = [];
  console.warn = (...args) => { warnings.push(args); };

  const ownerKey = makeOwnerKey(makeFirebaseOwnerKey('progress-actions-deferred'), 'library:local');
  ownerRuntime.activate(ownerKey);

  const remoteY = bookmark('remote-y', 20);
  const localX = bookmark('local-x', 30);
  const remoteDisplay = progress([remoteY], {
    syncRevision: 1,
    acceptedEventId: 'remote-y-event',
  });
  const initialDisplay = progress([]);
  await saveProgressToLocalV5(ownerKey, remoteDisplay);

  let convergenceReads = 0;
  const loadProgressForConvergence = async (targetOwnerKey, bookId) => {
    convergenceReads += 1;
    if (convergenceReads === 1) throw new Error('forced convergence read failure');
    return loadProgressFromLocalV5(targetOwnerKey, bookId);
  };

  let controls;
  let renderedProgress = { 'book-1': initialDisplay };
  const Harness = () => {
    const [progressState, setProgress] = useState({ 'book-1': initialDisplay });
    const progressRef = useRef({ 'book-1': initialDisplay });
    const deviceId = useRef('device-local');
    const actions = useProgressActions({
      activeBook: { id: 'book-1' },
      user: { uid: 'progress-actions-deferred' },
      deviceId,
      progressRef,
      setProgress,
      loadProgressForConvergence,
      convergenceRetryDelaysMs: [5],
    });
    useEffect(() => {
      renderedProgress = progressState;
      controls = { actions, progressRef, setProgress };
    }, [actions, progressState]);
    return null;
  };

  const root = createRoot(window.document.getElementById('app'));
  try {
    await act(async () => {
      root.render(React.createElement(Harness));
    });

    let commit;
    let committed;
    await act(async () => {
      commit = controls.actions.saveBookmarkMutation('book-1', {
        kind: 'upsert',
        bookmark: localX,
      });

      controls.progressRef.current = {
        ...controls.progressRef.current,
        'book-1': remoteDisplay,
      };
      controls.setProgress((prev) => ({ ...prev, 'book-1': remoteDisplay }));
      committed = await commit;
    });

    assert.equal(committed, true);
    assert.equal(convergenceReads, 1);
    assert.deepEqual(renderedProgress['book-1'].bookmarks.map(({ id }) => id), ['remote-y']);

    const storedAfterCommit = await loadProgressFromLocalV5(ownerKey, 'book-1');
    assert.deepEqual(storedAfterCommit.bookmarks.map(({ id }) => id), ['local-x', 'remote-y']);
    const bookmarkEvents = (await getOutboxEventsV5(ownerKey))
      .filter((event) => event.target.kind === 'bookmark');
    assert.equal(bookmarkEvents.length, 1);
    assert.equal(bookmarkEvents[0].target.bookmarkId, 'local-x');

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
    });

    assert.equal(convergenceReads, 2);
    assert.deepEqual(renderedProgress['book-1'].bookmarks.map(({ id }) => id), ['local-x', 'remote-y']);
    assert.ok(warnings.some(([message]) => String(message).includes('canonical reload deferred')));
  } finally {
    await act(async () => {
      root.unmount();
    });
    ownerRuntime.clear();
    console.warn = previousWarn;
    globalThis.window = previousWindow;
    globalThis.document = previousDocument;
    globalThis.CustomEvent = previousCustomEvent;
    globalThis.BroadcastChannel = previousBroadcastChannel;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousActEnvironment;
  }
});

for (const action of ['deleteProgress', 'deleteBookProgress']) {
  test(`${action} handles a bookmark queued behind an in-flight progress save`, async () => {
    const keys = ['window', 'document', 'CustomEvent', 'BroadcastChannel', 'IS_REACT_ACT_ENVIRONMENT'];
    const previous = Object.fromEntries(keys.map(key => [key, globalThis[key]]));
    const { window } = parseHTML('<html><body><div id="app"></div></body></html>');
    Object.assign(globalThis, { window, document: window.document, CustomEvent: window.CustomEvent,
      BroadcastChannel: undefined, IS_REACT_ACT_ENVIRONMENT: true });
    const uid = `queued-bookmark-${action}`;
    const ownerKey = makeOwnerKey(makeFirebaseOwnerKey(uid), 'library:local');
    ownerRuntime.activate(ownerKey);
    const owner = ownerRuntime.capture();
    const initial = progress([], { syncRevision: 7, acceptedEventId: 'event-7' });
    await saveProgressToLocalV5(ownerKey, initial);
    let actions;
    function Harness() {
      const [, setProgress] = useState({ 'book-1': initial });
      const progressRef = useRef({ 'book-1': initial });
      const current = useProgressActions({ activeBook: { id: 'book-1' }, user: { uid },
        deviceId: { current: 'device' }, progressRef, setProgress });
      useEffect(() => { actions = current; }, [current]);
      return null;
    }
    const root = createRoot(document.getElementById('app'));
    const originalPut = IDBObjectStore.prototype.put;
    let queued;
    try {
      await act(async () => root.render(React.createElement(Harness)));
      IDBObjectStore.prototype.put = function(value, ...args) {
        const request = originalPut.call(this, value, ...args);
        if (!queued && value.ownerKey === ownerKey && value.cfi === 'next-cfi') {
          const savingBookmark = actions.saveBookmarkMutation('book-1', {
            kind: 'upsert', bookmark: bookmark('queued', 30),
          });
          const deleting = action === 'deleteBookProgress'
            ? actions.deleteBookProgress('book-1', owner)
            : actions.deleteProgress('book-1');
          queued = [savingBookmark, deleting];
        }
        return request;
      };
      await act(async () => {
        const saving = actions.saveProgress('next-cfi', 35, undefined, { force: true });
        assert.equal(await saving, true);
        assert.ok(queued);
        assert.deepEqual(await Promise.all(queued), [true, true]);
      });
      const events = await getOutboxEventsV5(ownerKey);
      const reset = events.find(event => event.operation === 'progress.reset');
      // The reset follows this hook's pending position event from revision 7.
      assert.equal(reset.baseRevision, 8);
      assert.deepEqual(events.filter(event => event.target.kind === 'bookmark')
        .map(event => [event.operation, event.target.bookmarkId]),
      action === 'deleteBookProgress'
        ? [['bookmark.delete', 'queued']]
        : [['bookmark.upsert', 'queued']]);
      const stored = await loadProgressFromLocalV5(ownerKey, 'book-1');
      if (action === 'deleteBookProgress') assert.equal(stored, undefined);
      else {
        assert.equal(stored.cfi, '');
        assert.deepEqual(stored.bookmarks.map(({ id }) => id), ['queued']);
      }
    } finally {
      IDBObjectStore.prototype.put = originalPut;
      await act(async () => root.unmount());
      Object.assign(globalThis, previous);
    }
  });
}

for (const scenario of ['owner-switch', 'newer-write', 'deferred-updater']) {
  test(`delete completion preserves the current display during ${scenario}`, async () => {
    const keys = ['window', 'document', 'CustomEvent', 'BroadcastChannel', 'IS_REACT_ACT_ENVIRONMENT'];
    const previous = Object.fromEntries(keys.map(key => [key, globalThis[key]]));
    const { window } = parseHTML('<html><body><div id="app"></div></body></html>');
    Object.assign(globalThis, { window, document: window.document, CustomEvent: window.CustomEvent,
      BroadcastChannel: undefined, IS_REACT_ACT_ENVIRONMENT: true });
    const ownerA = makeOwnerKey(makeGuestOwnerKey(`delete-A-${scenario}`), 'library:local');
    const ownerB = makeOwnerKey(makeGuestOwnerKey(`delete-B-${scenario}`), 'library:local');
    const initial = progress([]);
    const next = progress([], { cfi: 'new-position', anchorCfi: 'new-position', progressPercent: 70 });
    await saveProgressToLocalV5(ownerA, initial);
    await saveProgressToLocalV5(ownerB, next);
    ownerRuntime.activate(ownerA);
    const progressRef = { current: { 'book-1': initial } };
    let display = progressRef.current, actions, nextWrite;
    const deferredUpdaters = [];
    let deferUpdater = false;
    const setProgress = update => {
      if (deferUpdater) deferredUpdaters.push(update);
      else display = typeof update === 'function' ? update(display) : update;
    };
    const switchOwner = () => {
      ownerRuntime.activate(ownerB);
      display = { 'book-1': next };
      progressRef.current = display;
    };
    function Harness() {
      const currentActions = useProgressActions({ activeBook: { id: 'book-1' }, user: null,
        deviceId: { current: 'device' }, progressRef, setProgress });
      useEffect(() => { actions = currentActions; }, [currentActions]);
      return null;
    }
    const root = createRoot(document.getElementById('app'));
    const originalPut = IDBObjectStore.prototype.put;
    try {
      await act(async () => root.render(React.createElement(Harness)));
      IDBObjectStore.prototype.put = function(value, ...args) {
        const request = originalPut.call(this, value, ...args);
        if (value.ownerKey === ownerA && value.cfi === '') {
          if (scenario === 'owner-switch') switchOwner();
          if (scenario === 'newer-write') nextWrite = actions.saveProgress('new-position', 70, [], { force: true });
        }
        return request;
      };
      if (scenario === 'deferred-updater') deferUpdater = true;
      await act(async () => assert.equal(await actions.deleteProgress('book-1'), true));
      if (scenario === 'deferred-updater') {
        assert.equal(deferredUpdaters.length, 1);
        switchOwner();
        for (const update of deferredUpdaters) display = update(display);
      }
      assert.equal(display['book-1'].progressPercent, 70);
      assert.equal(progressRef.current['book-1'].progressPercent, 70);
      if (nextWrite) await act(async () => assert.equal(await nextWrite, true));
      const storedB = await loadProgressFromLocalV5(ownerB, 'book-1');
      assert.equal(storedB.progressPercent, 70);
      const storedA = await loadProgressFromLocalV5(ownerA, 'book-1');
      assert.equal(storedA.progressPercent, scenario === 'newer-write' ? 70 : 0);
    } finally {
      IDBObjectStore.prototype.put = originalPut;
      await act(async () => root.unmount());
      Object.assign(globalThis, previous);
    }
  });
}

for (const action of ['deleteProgress', 'deleteBookProgress']) {
  const scenarios = [
    { name: 'adopted R7', headRevision: 7, baseRevision: 7, status: 'apply' },
    { name: 'unadopted R8', headRevision: 8, baseRevision: 7, status: 'conflict' },
    { name: 'R8 adopted while already queued', headRevision: 8, baseRevision: 7, status: 'conflict', adoptWhileQueued: true },
    { name: 'explicitly ignored R8', headRevision: 8, baseRevision: 8, status: 'apply', ignore: true },
    { name: 'same-tab position ACK', baseRevision: 8, status: 'apply', ack: 'own' },
    { name: 'same-tab position awaiting ACK', baseRevision: 8, status: 'apply', ack: 'pending' },
    { name: 'same-tab position still committing', baseRevision: 8, status: 'apply', ack: 'overlap' },
    { name: 'same-tab receipt replay with newer unadopted head', baseRevision: 8, status: 'conflict', ack: 'replay' },
    { name: 'other device position ACK', baseRevision: 7, status: 'conflict', ack: 'other-device' },
    { name: 'independent same-tab viewport ACK', baseRevision: 7, status: 'conflict', ack: 'other-viewport' },
  ];
  for (const { name, headRevision, baseRevision, status, ignore, ack, adoptWhileQueued } of scenarios) {
    test(`${action} uses the shelf reset baseline with ${name}`, async () => {
      const keys = ['window', 'document', 'CustomEvent', 'BroadcastChannel', 'IS_REACT_ACT_ENVIRONMENT'];
      const previous = Object.fromEntries(keys.map(key => [key, globalThis[key]]));
      const { window } = parseHTML('<html><body><div id="app"></div></body></html>');
      Object.assign(globalThis, {
        window, document: window.document, CustomEvent: window.CustomEvent,
        BroadcastChannel: undefined, IS_REACT_ACT_ENVIRONMENT: true,
      });
      const uid = `shelf-reset-${action}-${name}`;
      const ownerKey = makeOwnerKey(makeFirebaseOwnerKey(uid), 'library:local');
      ownerRuntime.activate(ownerKey);
      const owner = ownerRuntime.capture();
      const initial = progress([bookmark('manual-1', 10)]);
      const adoptedHead = {
        schemaVersion: 2,
        bookId: initial.bookId,
        revision: 7,
        acceptedEventId: 'event-7',
        operation: 'set',
        position: { cfi: initial.cfi, anchorCfi: initial.anchorCfi, progressPercent: 20 },
        acceptedDeviceId: 'device-local',
        occurredAtClient: 10,
        updatedAtServer: {},
        deletedAtServer: null,
      };
      const remoteHead = {
        ...adoptedHead,
        revision: 8,
        acceptedEventId: 'event-8',
        acceptedDeviceId: 'device-other',
        position: { cfi: 'remote-cfi', anchorCfi: 'remote-cfi', progressPercent: 40 },
      };
      const user = { uid };
      let actions;
      let displayRef;
      function Harness({ reading }) {
        const [, setProgress] = useState({ [initial.bookId]: initial });
        const progressRef = useRef({ [initial.bookId]: initial });
        const deviceId = useRef('device-local');
        const currentActions = useProgressActions({
          activeBook: reading ? { id: initial.bookId } : null, user, deviceId, progressRef, setProgress,
        });
        useEffect(() => {
          actions = currentActions;
          displayRef = progressRef;
        }, [currentActions]);
        return null;
      }
      const root = createRoot(window.document.getElementById('app'));
      try {
        await saveProgressToLocalV5(ownerKey, initial);
        await storeRemoteProgressHeadV5(ownerKey, adoptedHead);
        await act(async () => root.render(React.createElement(Harness, { reading: Boolean(ack) })));
        await act(async () => {
          const result = await actions.adoptRemoteProgress({
            ...initial,
            operation: 'set',
            syncRevision: 7,
            acceptedEventId: adoptedHead.acceptedEventId,
          });
          assert.equal(result.status, 'adopted');
        });
        let storedHead = headRevision === 7 ? adoptedHead : remoteHead;
        let baselineEventId = adoptedHead.acceptedEventId;
        let baselineRevision = adoptedHead.revision;
        if (ack) {
          const save = () => actions.saveProgress('next-cfi', 35, undefined, {
            anchorCfi: 'next-cfi',
            causalRevision: 7,
            causalAcceptedEventId: adoptedHead.acceptedEventId,
            causalViewportId: 'reading-viewport',
          });
          if (ack !== 'overlap') await act(async () => assert.equal(await save(), true));
          storedHead = adoptedHead;
          const worker = new ProgressSyncWorker(owner, 'sync-leader', async (event) => {
            if (event.target.kind === 'bookmark') return decideBookmarkTransaction({ event, serverTime: {} });
            const request = { event, storedHead, storedReceipt: undefined, serverTime: {} };
            const applied = decideProgressTransaction(request);
            if (applied.status !== 'apply') return applied;
            storedHead = ack === 'replay' ? { ...remoteHead, revision: 9 } : applied.head;
            return ack === 'replay'
              ? decideProgressTransaction({ ...request, storedHead, storedReceipt: applied.receipt })
              : applied;
          });
          let acknowledgedRevision = 8;
          try {
            if (ack === 'pending' || ack === 'overlap') {
              if (ack === 'overlap') {
                await act(async () => {
                  const saving = save();
                  const resetting = actions[action](initial.bookId, owner);
                  assert.deepEqual(await Promise.all([saving, resetting]), [true, true]);
                });
              } else {
                await act(async () => root.render(React.createElement(Harness, { reading: false })));
                await act(async () => assert.equal(await actions[action](initial.bookId, owner), true));
              }
              assert.equal(await worker.flushOne(), 'apply');
              for (let attempt = 0; attempt <= initial.bookmarks.length && storedHead.operation !== 'reset'; attempt += 1) {
                assert.equal(await worker.flushOne(), 'apply');
              }
              assert.equal(storedHead.revision, 9);
              assert.equal(storedHead.operation, 'reset');
              return;
            }
            assert.equal(await worker.flushOne(), ack === 'replay' ? 'already_applied' : 'apply');
            const ownProgress = await loadProgressFromLocalV5(ownerKey, initial.bookId);
            assert.equal(ownProgress.syncRevision, 8);
            if (ack === 'other-device' || ack === 'other-viewport') {
              await enqueueProgressEventV5(ownerKey, {
                bookId: initial.bookId,
                operation: 'progress.set',
                position: { cfi: 'independent-cfi', anchorCfi: 'independent-cfi', progressPercent: 45 },
                deviceId: ack === 'other-device' ? 'device-other' : 'device-local',
                sessionId: ack === 'other-device' ? 'other-session' : sessionId,
                causalViewportId: 'independent-viewport',
                causalRevision: 8,
                causalAcceptedEventId: ownProgress.acceptedEventId,
              });
              assert.equal(await worker.flushOne(), 'apply');
              acknowledgedRevision = 9;
            } else {
              baselineEventId = ownProgress.acceptedEventId;
              baselineRevision = 8;
            }
          } finally {
            await worker.dispose();
          }
          const persisted = await loadProgressFromLocalV5(ownerKey, initial.bookId);
          assert.equal(persisted.syncRevision, acknowledgedRevision);
          assert.equal(persisted.localPositionToken, undefined);
          assert.equal(displayRef.current[initial.bookId].syncRevision, 7);
          assert.ok(displayRef.current[initial.bookId].localPositionToken);
          await act(async () => root.render(React.createElement(Harness, { reading: false })));
        } else {
          await storeRemoteProgressHeadV5(ownerKey, storedHead);
        }
        if (ignore) {
          await act(async () => assert.equal(await actions.ignoreRemoteProgress(initial.bookId, 8), true));
        }
        await act(async () => {
          const adoption = adoptWhileQueued
            ? actions.adoptRemoteProgress({
              ...initial,
              ...remoteHead.position,
              operation: 'set',
              syncRevision: remoteHead.revision,
              acceptedEventId: remoteHead.acceptedEventId,
            })
            : undefined;
          const resetting = actions[action](initial.bookId, owner);
          if (adoption) assert.equal((await adoption).status, 'adopted');
          assert.equal(await resetting, true);
        });

        const events = await getOutboxEventsV5(ownerKey);
        const positionEvents = events.filter(({ target }) => target.kind === 'progress');
        assert.equal(positionEvents.length, 1);
        const [reset] = positionEvents;
        assert.equal(reset.operation, 'progress.reset');
        assert.equal(reset.baseRevision, baseRevision);
        assert.deepEqual(
          events.filter(({ target }) => target.kind === 'bookmark')
            .map(({ operation, target }) => [operation, target.bookmarkId]),
          action === 'deleteProgress' ? [] : [['bookmark.delete', 'manual-1']],
        );

        const result = decideProgressTransaction({
          event: reset,
          storedHead,
          storedReceipt: undefined,
          serverTime: {},
        });
        assert.equal(result.status, status);
        if (status === 'apply') {
          assert.equal(result.head.revision, storedHead.revision + 1);
          assert.equal(result.head.operation, 'reset');
          assert.equal(result.head.position, null);
        } else {
          assert.equal(result.remoteHead, storedHead);
        }

        const local = await loadProgressFromLocalV5(ownerKey, initial.bookId);
        if (action === 'deleteProgress') {
          assert.equal(local.cfi, '');
          assert.deepEqual(local.bookmarks, initial.bookmarks);
          assert.equal(local.syncRevision, baselineRevision);
          assert.equal(local.acceptedEventId, baselineEventId);
          assert.equal(local.ignoredRemoteRevision, ignore ? 8 : undefined);
        } else {
          assert.equal(local, undefined);
        }
      } finally {
        await act(async () => root.unmount());
        Object.assign(globalThis, previous);
      }
    });
  }
}
