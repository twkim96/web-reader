import test from 'node:test';
import assert from 'node:assert/strict';

import { booksAfterOfflineRemoval, deleteBookInSafeOrder } from '../src/lib/bookDeletion.ts';

test('does not reset progress when Drive deletion fails', async () => {
  const calls = [];
  await assert.rejects(deleteBookInSafeOrder({
    deleteDrive: async () => {
      calls.push('drive');
      throw new Error('drive permission denied');
    },
    resetProgress: async () => {
      calls.push('reset');
      return true;
    },
    removeLocalContent: async () => { calls.push('local'); },
  }), /permission denied/);
  assert.deepEqual(calls, ['drive']);
});

test('keeps local content when progress reset fails after Drive deletion', async () => {
  const calls = [];
  assert.equal(await deleteBookInSafeOrder({
    deleteDrive: async () => { calls.push('drive'); },
    resetProgress: async () => {
      calls.push('reset');
      return false;
    },
    removeLocalContent: async () => { calls.push('local'); },
  }), false);
  assert.deepEqual(calls, ['drive', 'reset']);
});

test('removes local content only after the preceding deletion stages succeed', async () => {
  const calls = [];
  assert.equal(await deleteBookInSafeOrder({
    deleteDrive: async () => { calls.push('drive'); },
    resetProgress: async () => {
      calls.push('reset');
      return true;
    },
    removeLocalContent: async () => { calls.push('local'); },
  }), true);
  assert.deepEqual(calls, ['drive', 'reset', 'local']);
});

test('stops a delayed deletion before touching the newly active owner or device content', async () => {
  const calls = [];
  let current = true;
  let releaseDrive;
  const driveFinished = new Promise((resolve) => {
    releaseDrive = resolve;
  });
  const deletion = deleteBookInSafeOrder({
    isCurrent: () => current,
    deleteDrive: async () => {
      calls.push('drive');
      await driveFinished;
    },
    resetProgress: async () => {
      calls.push('reset');
      return true;
    },
    removeLocalContent: async () => { calls.push('local'); },
  });

  current = false;
  releaseDrive();

  assert.equal(await deletion, false);
  assert.deepEqual(calls, ['drive']);
});

test('deleting a cached copy keeps only an available Drive original in the current library', () => {
  const local = { id: 'local', source: 'local' };
  const drive = { id: 'drive', source: 'cloud' };
  const legacy = { id: 'legacy' };
  const books = [local, drive, legacy];
  assert.deepEqual(booksAfterOfflineRemoval(books, 'local', true), [drive, legacy]);
  assert.deepEqual(booksAfterOfflineRemoval(books, 'drive', true), books);
  assert.deepEqual(booksAfterOfflineRemoval(books, 'drive', false), [local, legacy]);
  assert.deepEqual(booksAfterOfflineRemoval(books, 'legacy', false), [local, drive]);
});
