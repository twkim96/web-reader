import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeReadingCalendarRollup,
  computeWeeklyReadingRollup,
  selectWeeklyReadingRollupInputs,
} from '../src/lib/readingStatisticsRollup.ts';
import { getReadingSessionLocalDate } from '../src/lib/readingStatistics.ts';
import { shouldCheckReadingPublication } from '../src/lib/readingRollupBootstrap.ts';

const monday = '2026-11-23';
const minute = 60_000;
const week = 7 * 86_400_000;

test('a just-checked publication can be checked again at the next Tuesday cutoff or on manual refresh', () => {
  const cutoff = Date.parse('2026-12-01T09:00:00Z');
  const justBefore = cutoff - 1_000;
  const prior = '2026-11-22';
  assert.equal(shouldCheckReadingPublication(justBefore, justBefore - 60_000, prior), false);
  assert.equal(shouldCheckReadingPublication(justBefore, justBefore - 60_000, prior, true), true);
  assert.equal(shouldCheckReadingPublication(cutoff, justBefore, prior), true);
  assert.equal(shouldCheckReadingPublication(cutoff, justBefore, undefined, true), true);
  assert.equal(shouldCheckReadingPublication(cutoff + 10_000, cutoff, prior, true), false);
  assert.equal(shouldCheckReadingPublication(cutoff + 20_000, cutoff, prior, true), true);
  assert.equal(shouldCheckReadingPublication(cutoff + 20_000, cutoff, prior), false);
  assert.equal(shouldCheckReadingPublication(cutoff + 3_600_000, cutoff, prior), true);
  assert.equal(shouldCheckReadingPublication(cutoff + 3_600_000, cutoff, '2026-11-29'), false);
});

function session(sessionId, start, minutes, fields = {}) {
  const startedAtClient = Date.parse(start);
  const durationMs = minutes * minute;
  return Object.freeze({
    schemaVersion: 1,
    sessionId,
    bookId: 'screen-book',
    bookTitle: 'Example',
    deviceId: 'device',
    mode: 'screen',
    startedAtClient,
    endedAtClient: startedAtClient + durationMs,
    durationMs,
    startProgressPercent: 0,
    endProgressPercent: 0,
    timezoneOffsetMinutes: 0,
    localDate: getReadingSessionLocalDate(startedAtClient, fields.timezoneOffsetMinutes ?? 0),
    completed: false,
    ...fields,
  });
}

test('includes one-minute weekly blocks and still deduplicates overlap', () => {
  const records = Object.freeze([
    session('screen', '2026-11-23T09:00:00Z', 3, { endProgressPercent: 20 }),
    session('tts', '2026-11-23T09:00:00Z', 2, { bookId: 'audio-book', mode: 'tts' }),
    session('screen-next', '2026-11-23T09:08:00Z', 1, { startProgressPercent: 20, endProgressPercent: 25 }),
    session('screen-isolated', '2026-11-23T09:14:01Z', 1, { startProgressPercent: 40, endProgressPercent: 41 }),
  ]);
  const result = computeWeeklyReadingRollup(records, monday);
  assert.deepEqual(result.days, [{ localDate: monday, totalMs: 5 * minute, screenMs: 3 * minute, ttsMs: 2 * minute }]);
  assert.deepEqual(result.activities, [
    {
      localDate: monday, startAt: Date.parse('2026-11-23T09:14:01Z'), durationMs: minute,
      bookId: 'screen-book', bookTitle: 'Example', mode: 'screen',
      timezoneOffsetMinutes: 0, progressSpanPercent: 1,
    },
    {
      localDate: monday, startAt: Date.parse('2026-11-23T09:02:00Z'), durationMs: 2 * minute,
      bookId: 'screen-book', bookTitle: 'Example', mode: 'screen',
      timezoneOffsetMinutes: 0, progressSpanPercent: 5,
    },
    {
      localDate: monday, startAt: Date.parse('2026-11-23T09:00:00Z'), durationMs: 2 * minute,
      bookId: 'audio-book', bookTitle: 'Example', mode: 'tts',
      timezoneOffsetMinutes: 0, progressSpanPercent: 0,
    },
  ]);
  assert.deepEqual(result.files.find(({ fileId }) => fileId === 'screen-book'), {
    fileId: 'screen-book', titles: ['Example'], lastReadAt: Date.parse('2026-11-23T09:15:01Z'),
    filteredMs: 3 * minute,
    unfilteredMs: 3 * minute,
    progressIntervals: [[0, 25], [40, 41]],
    absoluteMaxProgressPercent: 41,
  });
});

test('uses clock samples outside the week and clips at corrected local midnight', () => {
  const sample = session('sample', '2026-11-22T20:00:00Z', 1, {
    clockOffsetMs: 2 * minute,
    clockUncertaintyMs: 0,
    clockMeasuredAtClient: Date.parse('2026-11-22T20:00:00Z'),
    bookId: 'sample-book',
  });
  const crossing = session('crossing', '2026-11-22T22:57:00Z', 3, {
    timezoneOffsetMinutes: -60, startProgressPercent: 2, endProgressPercent: 14,
  });
  const result = computeWeeklyReadingRollup([sample, crossing], monday);
  assert.deepEqual(result.days, [{ localDate: monday, totalMs: 2 * minute, screenMs: 2 * minute, ttsMs: 0 }]);
  assert.equal(result.activities[0].startAt, Date.parse('2026-11-22T23:00:00Z'));
  assert.equal(result.activities[0].progressSpanPercent, null);
  assert.deepEqual(result.files, [{
    fileId: 'screen-book', titles: ['Example'], lastReadAt: Date.parse('2026-11-22T23:02:00Z'), filteredMs: 2 * minute, unfilteredMs: 2 * minute,
    progressIntervals: [[2, 14]], absoluteMaxProgressPercent: 14,
  }]);
});

test('keeps the early clock sample for a TTS interval that ends inside the week', () => {
  const old = '2026-11-19T03:00:00Z';
  const resumed = Date.parse('2026-11-23T01:00:00Z');
  const clip = session('paused-tts', old, 3, {
    mode: 'tts', endedAtClient: resumed + 2 * minute, bookId: 'audio-book',
    activeIntervals: [
      { startedAtClient: Date.parse(old), endedAtClient: Date.parse(old) + minute },
      { startedAtClient: resumed, endedAtClient: resumed + 2 * minute },
    ],
  });
  const carrier = session('earlier-clock', old, 1, {
    clockOffsetMs: minute, clockUncertaintyMs: 0, clockMeasuredAtClient: Date.parse(old),
  });
  const irrelevant = session('unrelated', '2026-11-12T03:00:00Z', 3);
  const all = [irrelevant, carrier, clip];
  const inputs = selectWeeklyReadingRollupInputs(all, monday);
  assert.deepEqual(inputs, [carrier, clip]);
  const selected = computeWeeklyReadingRollup(inputs, monday);
  assert.deepEqual(selected, computeWeeklyReadingRollup(all, monday));
  assert.equal(selected.activities[0].startAt, resumed + minute);
});

test('preserves progress from overlap losers and stationary reads while excluding completion markers', () => {
  const records = [
    session('screen', '2026-11-23T09:00:00Z', 3, { startProgressPercent: 20, endProgressPercent: 10 }),
    session('tts', '2026-11-23T09:00:00Z', 3, { bookId: 'audio-book', mode: 'tts' }),
    session('later', '2026-11-23T10:00:00Z', 1, { startProgressPercent: 19, endProgressPercent: 25 }),
    session('stationary', '2026-11-23T11:00:00Z', 1, { startProgressPercent: 65, endProgressPercent: 65 }),
    session('marker', '2026-11-23T12:00:00Z', 3, {
      startProgressPercent: 65, endProgressPercent: 100,
      completed: true, completionRoundNumber: 1,
      completionConfirmedAtClient: Date.parse('2026-11-23T12:03:00Z'),
    }),
  ];
  const result = computeWeeklyReadingRollup(records, monday);
  assert.deepEqual(result.activities.map(({ bookId, mode, durationMs }) => [bookId, mode, durationMs]), [
    ['screen-book', 'screen', minute], ['screen-book', 'screen', minute], ['audio-book', 'tts', 3 * minute],
  ]);
  assert.deepEqual(result.files.find(({ fileId }) => fileId === 'screen-book'), {
    fileId: 'screen-book', titles: ['Example'], lastReadAt: Date.parse('2026-11-23T11:01:00Z'), filteredMs: 2 * minute, unfilteredMs: 2 * minute,
    progressIntervals: [[10, 25]], absoluteMaxProgressPercent: 65,
  });
});

test('assembles ten consecutive Mondays with explicit empty weeks and rejects invalid windows', () => {
  const newest = Date.parse(monday);
  const weeks = Object.freeze(Array.from({ length: 10 }, (_, index) => {
    const weekStart = getReadingSessionLocalDate(newest - (9 - index) * week, 0);
    const records = index === 0 || index === 9
      ? [session(`read-${index}`, `${weekStart}T09:00:00Z`, 2)]
      : [];
    return computeWeeklyReadingRollup(records, weekStart);
  }));
  assert.deepEqual(weeks[1], { weekStart: weeks[1].weekStart, days: [], activities: [], files: [] });
  assert.deepEqual(computeReadingCalendarRollup(weeks), {
    weekStarts: [...weeks].reverse().map(({ weekStart }) => weekStart),
    days: [...weeks[9].days, ...weeks[0].days],
  });
  assert.throws(() => computeReadingCalendarRollup(weeks.slice(1)), RangeError);
  assert.throws(() => computeReadingCalendarRollup([...weeks.slice(1), weeks[9]]), RangeError);
  assert.throws(() => computeReadingCalendarRollup([
    computeWeeklyReadingRollup([], getReadingSessionLocalDate(newest - 10 * week, 0)),
    ...weeks.slice(1),
  ]), RangeError);
  assert.throws(() => computeReadingCalendarRollup([
    { ...weeks[0], weekStart: '2026-11-24' }, ...weeks.slice(1),
  ]), RangeError);
  assert.throws(() => computeWeeklyReadingRollup([], '2026-02-30'), RangeError);
});
