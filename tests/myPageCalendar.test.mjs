import test from 'node:test';
import assert from 'node:assert/strict';
import { buildReadingStatistics, getReadingSessionLocalDate } from '../src/lib/readingStatistics.ts';
import 'fake-indexeddb/auto';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { parseHTML } from 'linkedom';
import {
  beginReadingStatisticsRecentRecovery, getLocalReadingSessionsV11, getReadingStatisticsHydrationPlanV12, hydrateRemoteReadingSessionsPageV12,
  installReadingStatisticsBootstrap, saveLocalReadingSessionV11,
} from '../src/lib/localReadingStatistics.ts';
import { acquireReadingStatisticsSyncLeaseV13 } from '../src/lib/readingStatisticsSyncLease.ts';
import { notifyReadingStatisticsServerCheck } from '../src/lib/readingStatisticsWake.ts';
import { closeLocalDB } from '../src/lib/localDB.ts';
import { setImmediate as settle } from 'node:timers/promises';
import { registerHooks } from 'node:module';
import { getReadingFileTime } from '../src/lib/readingStatisticsRollup.ts';

const rollupUid = 'calendar-rollup-ui';
const authMockUrl = 'data:text/javascript,' + encodeURIComponent(
  `export const auth = { currentUser: { uid: '${rollupUid}', getIdToken: async () => 'calendar-token' } };`,
);
const authMock = registerHooks({ resolve(specifier, context, next) {
  if (specifier === './firebase' && context.parentURL?.endsWith('/myPageSocialClient.ts')) {
    return { url: authMockUrl, shortCircuit: true };
  }
  return next(specifier, context);
} });
const { ReadingDashboard } = await import('../src/components/mypage/ReadingDashboard.tsx');
const { LibraryReadingStatisticsModal } = await import('../src/components/LibraryReadingStatisticsModal.tsx');
const { ownerRuntime } = await import('../src/lib/ownerRuntime.ts');
const { useMyPageReadingCalendar, useMyPageReadingFiles } = await import('../src/hooks/useMyPageList.ts');
test.after(() => authMock.deregister());

const session = (id, start, end, overrides = {}) => ({
  schemaVersion: 1, sessionId: id, bookId: id, bookTitle: id, deviceId: 'device', mode: 'screen',
  startedAtClient: start, endedAtClient: end, durationMs: end - start,
  startProgressPercent: 0, endProgressPercent: 1, timezoneOffsetMinutes: 0,
  localDate: getReadingSessionLocalDate(start, 0), completed: false,
  ...overrides,
});

const collect = (sessions, bounds = {}) => {
  const details = new Map();
  const summary = buildReadingStatistics(sessions, bounds, ({ session, localDate, durationMs }) => {
    const rows = details.get(localDate) ?? new Map();
    rows.set(session.sessionId, (rows.get(session.sessionId) ?? 0) + durationMs);
    details.set(localDate, rows);
  });
  return { summary, details };
};

test('calendar details use the same deduplicated screen and TTS time as the day total', () => {
  const start = Date.UTC(2026, 10, 20, 12);
  const { summary, details } = collect([
    session('screen', start, start + 60_000),
    session('tts', start, start + 60_000, { mode: 'tts' }),
  ]);
  assert.equal(summary.days[0].totalMs, 60_000);
  assert.deepEqual([...details.get('2026-11-20')], [['tts', 60_000]]);
});

test('corrected slices split at midnight and include the end date', () => {
  const start = Date.UTC(2026, 10, 20, 23, 58, 30);
  const records = [session('corrected', start, start + 60_000, {
    clockOffsetMs: 60_000, clockUncertaintyMs: 0, clockMeasuredAtClient: start,
  })];
  const { summary, details } = collect(records);
  assert.deepEqual([...details.get('2026-11-20')], [['corrected', 30_000]]);
  assert.deepEqual([...details.get('2026-11-21')], [['corrected', 30_000]]);
  for (const day of summary.days) {
    assert.equal([...details.get(day.localDate).values()].reduce((a, b) => a + b, 0), day.totalMs);
  }
  const endDay = collect(records, { startLocalDate: '2026-11-21', endLocalDate: '2026-11-21' });
  assert.equal(endDay.summary.totalMs, 30_000);
  assert.deepEqual([...endDay.details.get('2026-11-21')], [['corrected', 30_000]]);
});

test('day rows include short reading and accumulate progress in time order within each date', async () => {
  const previousTimezone = process.env.TZ;
  process.env.TZ = 'America/New_York';
  const { window } = parseHTML('<html><body><div id="root"></div></body></html>');
  const values = new Map();
  const storage = {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key),
  };
  Object.assign(globalThis, { window, document: window.document, localStorage: storage, HTMLElement: window.HTMLElement, Element: window.Element, Node: window.Node, Event: window.Event, CustomEvent: window.CustomEvent, BroadcastChannel: undefined });
  window.localStorage = storage;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const root = createRoot(window.document.querySelector('#root'));
  const owner = 'guest:calendar-test|library:local';
  const now = new Date();
  const month = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const midnight = Date.UTC(month.getFullYear(), month.getMonth(), 15) - 9 * 60 * 60_000;
  const crossing = session('crossing', midnight - 60_000, midnight + 30_000, {
    timezoneOffsetMinutes: -540, localDate: getReadingSessionLocalDate(midnight - 60_000, -540),
  });
  const later = session('later', midnight - 2 * 60_000, midnight + 31 * 60_000, {
    mode: 'tts', durationMs: 120_000,
    activeIntervals: [
      { startedAtClient: midnight - 2 * 60_000, endedAtClient: midnight - 60_000 },
      { startedAtClient: midnight + 30 * 60_000, endedAtClient: midnight + 31 * 60_000 },
    ],
    timezoneOffsetMinutes: -540, localDate: getReadingSessionLocalDate(midnight - 2 * 60_000, -540),
  });
  try {
    await saveLocalReadingSessionV11(owner, crossing);
    await saveLocalReadingSessionV11(owner, later);
    const eightAM = midnight + 8 * 60 * 60_000;
    const near = (id, offset, options = {}) => session(id, eightAM + offset, eightAM + offset + 60_000, {
      bookId: 'same', bookTitle: '같은 책', timezoneOffsetMinutes: -540,
      localDate: getReadingSessionLocalDate(eightAM, -540), ...options,
    });
    for (const record of [
      near('eight', 0, { startProgressPercent: 18.2, endProgressPercent: 20 }),
      near('eight-one', 60_000, { startProgressPercent: 20, endProgressPercent: 21 }),
      near('eight-four', 240_000, { startProgressPercent: 21, endProgressPercent: 18.2 }),
      near('after-gap', 601_000), near('exactly-five', 961_000),
      near('listen', 1_021_000, { mode: 'tts' }), near('resume-screen', 1_081_000),
      near('other-book', 1_141_000, { bookId: 'other', bookTitle: '다른 책' }),
      near('after-other', 1_201_000),
      near('merged-short-a', 1_800_000, { endedAtClient: eightAM + 1_830_000, durationMs: 30_000 }),
      near('merged-short-b', 1_920_000, { endedAtClient: eightAM + 1_950_000, durationMs: 30_000 }),
      near('short-a', 2_400_000, { bookId: 'short-a', bookTitle: '짧은 기록 A', endedAtClient: eightAM + 2_430_000, durationMs: 30_000 }),
      near('short-b', 2_430_000, { bookId: 'short-b', bookTitle: '짧은 기록 B', endedAtClient: eightAM + 2_460_000, durationMs: 30_000 }),
    ]) await saveLocalReadingSessionV11(owner, record);
    let refreshes = 0;
    await act(async () => { root.render(React.createElement(ReadingDashboard, {
      ownerKey: owner, onRefresh() { refreshes++; }, onOpenStatistics() {}, onOpenAnnotations() {},
    })); });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    assert.equal(refreshes, 1, 'opening the calendar requests a refresh');
    await act(async () => window.document.querySelector('button[aria-label="이전 달"]').dispatchEvent(new window.Event('click', { bubbles: true })));
    const day = [...window.document.querySelectorAll('button')].find(button => button.getAttribute('aria-label')?.startsWith(`${month.getMonth() + 1}월 15일,`));
    await act(async () => day.dispatchEvent(new window.Event('click', { bubbles: true })));
    const readRows = () => [...window.document.querySelectorAll('section[aria-label="선택한 날짜의 독서 기록"] li')].map(row => row.textContent);
    const rows = readRows();
    assert.equal(rows.length, 8);
    assert.ok(rows.every(text => !text.includes('짧은 기록')));
    assert.match(rows[0], /같은 책.*오전 8:30.*읽기1\.00%p \| 누적 8\.80%p \| 1분$/);
    assert.match(rows.find(text => text.includes('오전 8:10')), /1\.00%p \| 누적 3\.80%p \| 2분$/);
    assert.match(rows.find(text => text.includes('오전 8:00')), /2\.80%p \| 누적 2\.80%p \| 3분$/);
    assert.match(day.getAttribute('aria-label'), /11분$/);
    assert.match(window.document.querySelector('section[aria-label="선택한 날짜의 독서 기록"]').textContent, /15일11분/);
    const totals = [...window.document.querySelectorAll('[aria-label="독서 시간 요약"] dd')].map(node => node.textContent);
    assert.deepEqual(totals, ['0분', '0분', '13분']);
    const previousDay = [...window.document.querySelectorAll('button')].find(button => button.getAttribute('aria-label')?.startsWith(`${month.getMonth() + 1}월 14일,`));
    await act(async () => previousDay.dispatchEvent(new window.Event('click', { bubbles: true })));
    assert.equal(readRows().length, 2);
    assert.ok(readRows().every(text => text.includes('— | 누적 — | 1분')));
    assert.equal(refreshes, 1, 'browsing calendar dates does not request another sync');
  } finally {
    await act(async () => root.unmount());
    await closeLocalDB();
    if (previousTimezone === undefined) delete process.env.TZ; else process.env.TZ = previousTimezone;
  }
});

test('dashboard updates day and month totals at midnight and on resume without re-reading sessions', async (t) => {
  const beforeMidnight = new Date(2026, 10, 30, 23, 59, 59);
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: beforeMidnight.getTime() });
  const { window } = parseHTML('<html><body><div id="root"></div></body></html>');
  const storage = { getItem: () => null, setItem() {}, removeItem() {} };
  Object.assign(globalThis, { window, document: window.document, localStorage: storage, HTMLElement: window.HTMLElement,
    Element: window.Element, Node: window.Node, Event: window.Event, CustomEvent: window.CustomEvent, BroadcastChannel: undefined });
  window.localStorage = storage;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const ownerKey = 'guest:calendar-rollover|library:local';
  const end = beforeMidnight.getTime() - 1;
  const start = end - 120_000;
  await saveLocalReadingSessionV11(ownerKey, session('prior-day', start, end, {
    timezoneOffsetMinutes: beforeMidnight.getTimezoneOffset(),
    localDate: getReadingSessionLocalDate(start, beforeMidnight.getTimezoneOffset()),
  }));
  const reads = t.mock.method(IDBIndex.prototype, 'getAll');
  const root = createRoot(window.document.querySelector('#root'));
  const totals = () => [...window.document.querySelectorAll('[aria-label="독서 시간 요약"] dd')].map((node) => node.textContent);
  try {
    await act(async () => root.render(React.createElement(ReadingDashboard, { ownerKey, onOpenStatistics() {}, onOpenAnnotations() {} })));
    for (let i = 0; i < 20 && totals()[0] !== '2분'; i++) await act(async () => settle());
    assert.deepEqual(totals(), ['2분', '2분', '2분']);
    await act(async () => t.mock.timers.tick(1000));
    assert.deepEqual(totals(), ['0분', '0분', '2분']);
    assert.match(window.document.querySelector('[aria-pressed="true"]').getAttribute('aria-label'), /^11월 30일/);

    t.mock.timers.setTime(beforeMidnight.getTime());
    await act(async () => window.dispatchEvent(new window.Event('focus')));
    assert.deepEqual(totals(), ['2분', '2분', '2분']);
    await act(async () => root.render(React.createElement(ReadingDashboard, {
      ownerKey, records() {}, onOpenStatistics() {}, onOpenAnnotations() {},
    })));
    const weekly = () => window.document.querySelector('[aria-label="일주일간 독서기록"]');
    assert.match(weekly().textContent, /2분.*7일 중 1일/);
    assert.equal(weekly().querySelectorAll('li').length, 7);
    const days = () => [...weekly().querySelectorAll('li')].map(item => item.textContent);
    assert.deepEqual(days(), ['화0분', '수0분', '목0분', '금0분', '토0분', '일0분', '<0.1h월2분']);
    assert.deepEqual([...weekly().querySelectorAll('li [aria-hidden="true"] span')].map(label => label.textContent), ['<0.1h']);
    await act(async () => t.mock.timers.tick(1000));
    assert.match(weekly().textContent, /2분.*7일 중 1일/);
    assert.match(days()[5], /월2분/);
    assert.equal(days()[6], '화0분');
    t.mock.timers.setTime(new Date(2026, 11, 6).getTime());
    await act(async () => window.dispatchEvent(new window.Event('focus')));
    assert.match(days()[0], /월2분/);
    t.mock.timers.setTime(new Date(2026, 11, 7).getTime());
    await act(async () => window.dispatchEvent(new window.Event('focus')));
    assert.match(weekly().textContent, /0분.*7일 중 0일/);
    assert.equal(reads.mock.callCount(), 1);
  } finally {
    await act(async () => root.unmount());
    await closeLocalDB();
  }
});

test('published days replace local days including zero and load detail only on selecting a populated date', async (t) => {
  t.mock.method(globalThis, 'Date', class extends Date {
    constructor(...args) { super(...(args.length ? args : [2026, 10, 25, 12])); }
    static now() { return new Date().getTime(); }
  });
  const ownerKey = `firebase:${rollupUid}|library:local`;
  ownerRuntime.activate(ownerKey);
  const key = 'NEXT_PUBLIC_ENABLE_READING_STATS_ROLLUP_READS';
  const flag = process.env[key];
  process.env[key] = '1';
  t.after(() => {
    ownerRuntime.clear();
    if (flag === undefined) delete process.env[key]; else process.env[key] = flag;
  });
  const { window } = parseHTML('<html><body><div id="root"></div></body></html>');
  const storage = { getItem: () => null, setItem() {}, removeItem() {} };
  window.localStorage = storage;
  Object.assign(globalThis, { window, document: window.document, localStorage: storage, HTMLElement: window.HTMLElement,
    Element: window.Element, Node: window.Node, Event: window.Event, CustomEvent: window.CustomEvent,
    BroadcastChannel: undefined, IS_REACT_ACT_ENVIRONMENT: true });
  const records = [1, 16, 17, 25].map((day) => {
    const start = Date.UTC(2026, 10, day, 12);
    return session(`local-${day}`, start, start + 120_000);
  });
  const cursor = { documentId: 'local-25', uploadedAtServerSeconds: 100, uploadedAtServerNanoseconds: 0 };
  await hydrateRemoteReadingSessionsPageV12(ownerKey, records, null, cursor, false);
  const requests = [];
  const archiveBooks = [{
    bookId: 'aggregate', bookTitle: '집계 도서', lastReadAt: Date.UTC(2026, 10, 16, 12),
    screenMs: 180_000, ttsMs: 0,
  }];
  t.mock.method(globalThis, 'fetch', async (url, { headers }) => {
    const params = new URL(url, 'https://reader.example').searchParams;
    assert.equal(headers.get('authorization'), 'Bearer calendar-token');
    requests.push(params.get('view'));
    if (params.get('view') === 'rollup-calendar') return Response.json({ calendar: {
      firstDay: '2026-11-02', lastDay: '2026-11-22', days: [{ localDate: '2026-11-16', totalMs: 180_000, screenMs: 180_000, ttsMs: 0 }],
    } });
    if (params.get('view') === 'rollup-books') {
      if (params.has('firstDay')) {
        assert.equal(params.get('firstDay'), '2026-11-02');
        assert.equal(params.get('lastDay'), '2026-11-22');
        requests[requests.length - 1] = 'rollup-books-range';
      }
      return Response.json({ report: { firstDay: '2026-11-02', lastDay: '2026-11-22', books: archiveBooks } });
    }
    assert.equal(params.get('week'), '2026-11-16');
    return Response.json({ week: { weekStart: '2026-11-16', activities: [{
      bookId: 'aggregate', bookTitle: '집계 도서', mode: 'screen', timezoneOffsetMinutes: 0, localDate: '2026-11-16',
      startAt: Date.UTC(2026, 10, 16, 12), durationMs: 180_000, progressSpanPercent: 1.5,
    }] } });
  });
  const root = createRoot(window.document.querySelector('#root'));
  const totals = () => [...window.document.querySelectorAll('[aria-label="독서 시간 요약"] dd')].map((node) => node.textContent);
  const select = (day) => act(async () => window.document.querySelector(`button[aria-label^="11월 ${day}일"]`)
    .dispatchEvent(new window.Event('click', { bubbles: true })));
  try {
    await act(async () => root.render(React.createElement(ReadingDashboard, { ownerKey, onOpenStatistics() {}, onOpenAnnotations() {} })));
    for (let i = 0; i < 50 && totals()[2] !== '3분'; i++) await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 2));
    });
    assert.deepEqual(requests, ['rollup-calendar']);
    assert.deepEqual(totals(), ['0분', '3분', '3분']);
    await act(async () => {
      await hydrateRemoteReadingSessionsPageV12(ownerKey, [], cursor, null, true);
      notifyReadingStatisticsServerCheck(ownerKey, Date.now(), false);
      await new Promise(resolve => setTimeout(resolve, 300));
    });
    assert.deepEqual(totals(), ['2분', '7분', '7분']);
    assert.equal(window.document.querySelector('button[aria-label^="11월 17일"]').getAttribute('aria-label'), '11월 17일');
    await select(17);
    assert.deepEqual(requests, ['rollup-calendar']);
    await select(16);
    for (let i = 0; i < 20 && !window.document.querySelector('section[aria-label="선택한 날짜의 독서 기록"] li'); i++) await act(async () => settle());
    assert.match(window.document.querySelector('section[aria-label="선택한 날짜의 독서 기록"] li').textContent, /집계 도서.*1\.50%p \| 누적 1\.50%p \| 3분/);
    await select(17);
    await select(16);
    assert.deepEqual(requests, ['rollup-calendar', 'rollup-week']);

    await act(async () => root.render(React.createElement(LibraryReadingStatisticsModal, {
      ownerKey, embedded: true, open: true, visible: true, theme: {}, themeVariables: {}, accentColor: 'rose',
      syncHealth: 'healthy', quarantinedDocumentCount: 0, canRefresh: true, refreshing: false,
      lastServerCheckedAt: null, onRefresh() {}, onClose() {},
    })));
    const modeTotal = () => window.document.querySelector('[data-reading-statistics-mode-total="screen"]')?.textContent;
    for (let i = 0; i < 20 && modeTotal() !== '2분'; i++) await act(async () => settle());
    assert.equal(modeTotal(), '2분');
    assert.deepEqual(requests, ['rollup-calendar', 'rollup-week', 'rollup-books']);
    const chooseRange = (range) => act(async () => window.document.querySelector(`[data-reading-statistics-range="${range}"]`)
      .dispatchEvent(new window.Event('click', { bubbles: true })));
    await chooseRange('month');
    for (let i = 0; i < 20 && !window.document.querySelector('[data-reading-statistics-book-id="aggregate"]'); i++) await act(async () => settle());
    assert.match(window.document.querySelector('[data-reading-statistics-book-id="aggregate"]').textContent, /집계 도서.*3분/);
    assert.equal(modeTotal(), '7분');
    await chooseRange('all');
    assert.equal(modeTotal(), '7분');
    assert.deepEqual(requests, ['rollup-calendar', 'rollup-week', 'rollup-books', 'rollup-books-range']);
    let downloaded;
    t.mock.method(URL, 'createObjectURL', (blob) => {
      downloaded = blob;
      return 'blob:statistics-report';
    });
    await act(async () => window.document.querySelector('[data-reading-statistics-export="json"]')
      .dispatchEvent(new window.Event('click', { bubbles: true })));
    const { summary } = JSON.parse(await downloaded.text());
    assert.equal(summary.totalMs, 420_000);
    assert.deepEqual(new Map(summary.books.map(({ bookId, totalMs }) => [bookId, totalMs])),
      new Map([['local-1', 120_000], ['aggregate', 180_000], ['local-25', 120_000]]));
  } finally {
    await act(async () => root.unmount());
    await closeLocalDB();
  }
});

test('a seeded statistics report uses its saved archive offline and gates JSON on a flag rollback', async (t) => {
  t.mock.method(globalThis, 'Date', class extends Date {
    constructor(...args) { super(...(args.length ? args : [2026, 10, 25, 12])); }
    static now() { return new Date().getTime(); }
  });
  const ownerKey = 'firebase:calendar-seeded-ui|library:local';
  ownerRuntime.activate(ownerKey);
  const key = 'NEXT_PUBLIC_ENABLE_READING_STATS_ROLLUP_READS';
  const previous = process.env[key];
  process.env[key] = '1';
  t.after(() => {
    ownerRuntime.clear();
    if (previous === undefined) delete process.env[key]; else process.env[key] = previous;
  });
  const { window } = parseHTML('<html><body><div id="root"></div></body></html>');
  Object.assign(globalThis, { window, document: window.document, HTMLElement: window.HTMLElement, Element: window.Element,
    Node: window.Node, Event: window.Event, CustomEvent: window.CustomEvent, BroadcastChannel: undefined, IS_REACT_ACT_ENVIRONMENT: true });
  const carriedAt = Date.UTC(2026, 10, 24, 10);
  const archivedAt = Date.UTC(2026, 10, 21, 12);
  const now = Date.now();
  const lease = await acquireReadingStatisticsSyncLeaseV13(ownerKey, 'report-ui', now);
  const archive = {
    calendar: { firstDay: '2026-09-14', lastDay: '2026-11-22',
      days: [{ localDate: '2026-11-21', totalMs: 180_000, screenMs: 180_000, ttsMs: 0 }] },
    books: [{ bookId: 'archived', bookTitle: '마감 도서', lastReadAt: archivedAt, screenMs: 180_000, ttsMs: 0 }],
    files: [],
    sourceThrough: { seconds: Date.UTC(2026, 10, 24, 11) / 1000, nanoseconds: 11 },
    carry: { sampleFloor: Date.UTC(2026, 10, 20), sessions: [session('carry', carriedAt, carriedAt + 120_000)] },
  };
  assert.equal(await installReadingStatisticsBootstrap(ownerKey, archive, lease, now), true);
  const { published } = await getReadingStatisticsHydrationPlanV12(ownerKey, now, true);
  await hydrateRemoteReadingSessionsPageV12(ownerKey, [], null, null, true, false, [], now, lease, true, published);
  const requests = t.mock.method(globalThis, 'fetch', async () => { throw new Error('Offline'); });
  const root = createRoot(window.document.querySelector('#root'));
  const props = { ownerKey, embedded: true, open: true, visible: true, theme: {}, themeVariables: {}, accentColor: 'rose',
    syncHealth: 'healthy', quarantinedDocumentCount: 0, canRefresh: true, refreshing: false,
    lastServerCheckedAt: null, onRefresh() {}, onClose() {} };
  const modal = () => React.createElement(LibraryReadingStatisticsModal, props);
  const exportButton = () => window.document.querySelector('[data-reading-statistics-export="json"]');
  const modeTotal = () => window.document.querySelector('[data-reading-statistics-mode-total="screen"]')?.textContent;
  try {
    await act(async () => root.render(modal()));
    for (let i = 0; i < 50 && exportButton()?.disabled; i++) await act(async () => settle());
    assert.equal(exportButton().disabled, false);
    assert.equal(modeTotal(), '2분');
    await act(async () => window.document.querySelector('[data-reading-statistics-range="all"]')
      .dispatchEvent(new window.Event('click', { bubbles: true })));
    assert.equal(modeTotal(), '5분');
    assert.equal(requests.mock.callCount(), 0);

    process.env[key] = '0';
    await act(async () => root.render(modal()));
    assert.equal(exportButton().disabled, true, 'the locally cached tail alone is incomplete');
    await act(async () => beginReadingStatisticsRecentRecovery(ownerKey, lease, now));
    for (let i = 0; i < 25 && !window.document.body.textContent.includes('확인된 독서 기록만'); i++) {
      await act(async () => new Promise(resolve => setTimeout(resolve, 20)));
    }
    assert.equal(modeTotal(), '2분');
    assert.equal(window.document.querySelector('[data-reading-statistics-range="all"]').textContent, '확인된 기록');
    assert.equal(exportButton().disabled, true, 'the recent fallback cannot be exported as the whole history');

    process.env[key] = '1';
    await act(async () => root.render(modal()));
    for (let i = 0; i < 25 && modeTotal() !== '5분'; i++) await act(async () => settle());
    // Statistics are approximate: the open-period read after the cutoff stays visible during recovery.
    assert.equal(modeTotal(), '5분', 'offline recovery adds open-period local reading to the closed total');
    assert.match(window.document.body.textContent, /이후 기록은 확인 중입니다/);
    assert.equal(exportButton().disabled, true);
    assert.equal(requests.mock.callCount(), 0);
  } finally {
    await act(async () => root.unmount());
    await closeLocalDB();
  }
});

test('recent recovery prevents a cached file rollup from being added to corrected raw time', async (t) => {
  const { auth } = await import(authMockUrl);
  const previousUid = auth.currentUser.uid;
  const uid = 'calendar-recovery-ui';
  auth.currentUser.uid = uid;
  const owner = `firebase:${uid}|library:local`;
  ownerRuntime.activate(owner);
  const flag = 'NEXT_PUBLIC_ENABLE_READING_STATS_ROLLUP_READS';
  const previous = process.env[flag];
  process.env[flag] = '1';
  t.after(() => {
    auth.currentUser.uid = previousUid;
    ownerRuntime.clear();
    if (previous === undefined) delete process.env[flag]; else process.env[flag] = previous;
  });
  const { window } = parseHTML('<html><body><div id="root"></div></body></html>');
  Object.assign(globalThis, { window, document: window.document, HTMLElement: window.HTMLElement, Element: window.Element,
    Node: window.Node, Event: window.Event, CustomEvent: window.CustomEvent, BroadcastChannel: undefined, IS_REACT_ACT_ENVIRONMENT: true });
  const midnight = Date.parse('2026-11-23T00:00:00Z');
  const now = Date.parse('2026-11-26T00:00:00Z');
  const sourceThrough = { seconds: Date.parse('2026-11-24T09:00:00Z') / 1_000, nanoseconds: 0 };
  const bookId = 'recovery-file';
  const file = { fileId: bookId, titles: [bookId], lastReadAt: midnight, filteredMs: 120_000, unfilteredMs: 120_000,
    progressIntervals: [[0, 1]], absoluteMaxProgressPercent: 1 };
  const closed = { firstDay: '2026-09-14', lastDay: '2026-11-22' };
  const requests = t.mock.method(globalThis, 'fetch', async (input) => {
    assert.equal(new URL(String(input), 'https://reader.test').searchParams.get('view'), 'rollup-files');
    return Response.json({ history: { ...closed, files: [file] } });
  });
  const root = createRoot(window.document.querySelector('#root'));
  let current;
  const Probe = () => { current = useMyPageReadingFiles(owner, true); return null; };
  const lease = await acquireReadingStatisticsSyncLeaseV13(owner, 'files-recovery', now);
  const sunday = session('recover-sunday', midnight - 120_000, midnight, { bookId });
  const monday = session('recover-monday', midnight, midnight + 180_000, {
    bookId, clockOffsetMs: 240_000, clockUncertaintyMs: 0, clockMeasuredAtClient: midnight,
  });
  try {
    await act(async () => root.render(React.createElement(Probe)));
    for (let i = 0; i < 25 && !current.data; i++) await act(async () => new Promise(resolve => setTimeout(resolve, 20)));
    assert.equal(current.data.history.files[0].unfilteredMs, 120_000);
    const bootstrap = {
      calendar: { ...closed, days: [{ localDate: closed.lastDay, totalMs: 120_000, screenMs: 120_000, ttsMs: 0 }] },
      files: [file], books: [{ bookId, bookTitle: bookId, lastReadAt: midnight, screenMs: 120_000, ttsMs: 0 }],
      sourceThrough, carry: { sampleFloor: midnight - 3 * 86_400_000, sessions: [sunday] },
    };
    await act(async () => { assert.equal(await installReadingStatisticsBootstrap(owner, bootstrap, lease, now), true); });
    await act(async () => beginReadingStatisticsRecentRecovery(owner, lease, now));
    await act(async () => hydrateRemoteReadingSessionsPageV12(owner, [sunday, monday], null,
      { uploadedAtServerSeconds: sourceThrough.seconds + 1, uploadedAtServerNanoseconds: 0, documentId: monday.sessionId },
      true, true, [], now, lease, true, undefined, true));
    for (let i = 0; i < 25 && current.data?.history !== null; i++) {
      await act(async () => new Promise(resolve => setTimeout(resolve, 20)));
    }
    assert.equal(current.data.history, null);
    const sessions = await getLocalReadingSessionsV11(owner);
    assert.equal(getReadingFileTime(sessions, bookId, { ...closed, files: [file] }), 420_000);
    assert.equal(getReadingFileTime(sessions, bookId, current.data.history), 300_000);
    await act(async () => current.refresh());
    assert.equal(requests.mock.callCount(), 1);
  } finally {
    await act(async () => root.unmount());
    await closeLocalDB();
  }
});

test('reopening the calendar reads an archive installed while the screen was closed', async (t) => {
  const owner = `firebase:${rollupUid}|library:local`;
  ownerRuntime.activate(owner);
  t.after(() => ownerRuntime.clear());
  const { window } = parseHTML('<html><body><div id="root"></div></body></html>');
  const storage = { getItem: () => null, setItem() {}, removeItem() {} };
  Object.assign(globalThis, { window, document: window.document, localStorage: storage,
    HTMLElement: window.HTMLElement, Element: window.Element, Node: window.Node, Event: window.Event,
    CustomEvent: window.CustomEvent, BroadcastChannel: undefined, IS_REACT_ACT_ENVIRONMENT: true });
  window.localStorage = storage;
  const requests = t.mock.method(globalThis, 'fetch', async () => Response.json({ calendar: null }));
  const root = createRoot(window.document.querySelector('#root'));
  let current;
  const Probe = () => { current = useMyPageReadingCalendar(owner, true); return null; };
  const startedAt = Date.parse('2026-10-12T12:00:00Z');
  const days = [{ localDate: '2026-10-12', totalMs: 300_000, screenMs: 300_000, ttsMs: 0 }];
  const now = Date.now();
  const lease = await acquireReadingStatisticsSyncLeaseV13(owner, 'closed-calendar', now);
  const bootstrap = {
    calendar: { firstDay: '2026-10-12', lastDay: '2026-11-22', days },
    files: [], books: [{ bookId: 'closed-book', bookTitle: 'Closed book', lastReadAt: startedAt, screenMs: 300_000, ttsMs: 0 }],
    carry: { sampleFloor: startedAt, sessions: [] },
    sourceThrough: { seconds: Math.floor(now / 1000), nanoseconds: 0 },
  };
  try {
    await act(async () => root.render(React.createElement(Probe)));
    for (let i = 0; i < 30 && current.data === undefined; i++) await act(async () => settle());
    assert.equal(current.data.calendar, null);
    await act(async () => root.render(null));
    assert.equal(await installReadingStatisticsBootstrap(owner, bootstrap, lease, now, undefined, true), true);
    await act(async () => root.render(React.createElement(Probe)));
    for (let i = 0; i < 30 && !current.data?.calendar; i++) await act(async () => settle());
    assert.deepEqual(current.data.calendar?.days, days);
    const { published } = await getReadingStatisticsHydrationPlanV12(owner, now, true);
    await act(async () => {
      assert.equal(await installReadingStatisticsBootstrap(owner, {
        ...bootstrap,
        calendar: { ...bootstrap.calendar, lastDay: '2026-11-29' },
        sourceThrough: { ...bootstrap.sourceThrough, seconds: bootstrap.sourceThrough.seconds + 1 },
      }, lease, now, published), true);
    });
    for (let i = 0; i < 30 && current.data?.calendar.lastDay !== '2026-11-29'; i++) await act(async () => settle());
    assert.equal(current.data.calendar.lastDay, '2026-11-29');
    assert.equal(requests.mock.callCount(), 1);
  } finally {
    await act(async () => root.unmount());
    await closeLocalDB();
  }
});
