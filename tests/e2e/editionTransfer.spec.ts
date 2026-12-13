import { convertTxtToEpub } from '../../src/lib/txtToEpub';
import { expect, test } from './persistentBookFixtures';
import type { FoliateViewElement } from '../../src/hooks/foliate/types';

test.use({ serviceWorkers: 'block' });

test('a later edition imports a matched passage only on consent and supports manual retry', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 720 });
  await page.addInitScript(() => {
    if (window !== window.top) return;
    localStorage.setItem('isGuest', 'true');
    localStorage.setItem('neverShowInstallPrompt', 'true');
    localStorage.setItem('web_reader_guest_install_id', 'edition');
    localStorage.setItem('viewer_settings', JSON.stringify({ autoOpenLastBook: false }));
  });
  await page.goto('/');
  await expect(page.locator('[data-library-bootstrap-ready="true"]')).toBeVisible();
  const passage = '비가 그친 뒤에 소년은 다시 천천히 길을 나섰다. 은빛 종소리가 울리자 푸른 모자를 쓴 소녀가 그를 불렀다. 오랜 여행 끝에 그들은 마침내 잃어버린 고향으로 돌아왔다.';
  const changed = '전혀 다른 서문과 추가된 장면입니다.\n'.repeat(150) + passage.replace('종소리가', '종 소리가') + '\n외전이 들어있습니다.\n'.repeat(40);
  const epub = await convertTxtToEpub(new TextEncoder().encode(changed).buffer, 'new.txt');
  await page.evaluate(async ({ passage, bytes }) => {
    const open = indexedDB.open('web-reader-db');
    const db = await new Promise<IDBDatabase>(resolve => { open.onsuccess = () => resolve(open.result); });
    const tx = db.transaction(['metadata-v5', 'books-v5'], 'readwrite');
    const ownerKey = 'guest:device-library|library:local';
    const old = '첫 번째 책의 시작 부분입니다.\n'.repeat(12) + passage + '\n오래된 뒷이야기입니다.\n'.repeat(30);
    for (const [id, title, body] of [['old', '외신이 필요해요 1-478', old], ['new', '외신이 필요해요 1-499 외전 완', ''],
      ['recent', '외신은 필요해요 완', old],
      ['other', '외신이 필요해요 500-520', '다른 구간만 수록된 파일입니다.\n'.repeat(80)]]) {
      const blob = id === 'new' ? new Blob([new Uint8Array(bytes)], { type: 'application/epub+zip' })
        : new Blob([body], { type: 'text/plain' });
      tx.objectStore('metadata-v5').put({ ownerKey, id, name: title + (id === 'new' ? '.epub' : '.txt'), mimeType: blob.type, size: blob.size, source: 'local' });
      tx.objectStore('books-v5').put(blob, [ownerKey, id]);
    }
    await new Promise<void>((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error); });
    db.close();
  }, { passage, bytes: Array.from(new Uint8Array(await epub.arrayBuffer())) });
  await page.reload();
  const card = (id: string) => page.locator(`[data-shelf-book-id="${id}"]`);
  await card('old').click();
  await expect.poll(() => page.evaluate(() => !!document.querySelector<FoliateViewElement>('foliate-view')?.lastLocation)).toBe(true);
  const sourceCfi = await page.evaluate(async () => {
    const view = document.querySelector<FoliateViewElement>('foliate-view')!;
    for (const [i, section] of view.book!.sections!.entries()) {
      const doc = await section.createDocument!();
      const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const offset = node.textContent!.indexOf('은빛');
        if (offset < 0) continue;
        const range = doc.createRange();
        range.setStart(node, offset);
        range.collapse(true);
        return view.getCFI(i, range);
      }
    }
    throw new Error('Missing fixture passage');
  });
  await page.goBack();
  await expect(card('new')).toBeVisible();
  await page.evaluate(async cfi => {
    const open = indexedDB.open('web-reader-db');
    const db = await new Promise<IDBDatabase>(resolve => { open.onsuccess = () => resolve(open.result); });
    const tx = db.transaction('progress-v5', 'readwrite');
    const position = { ownerKey: 'guest:edition|library:local', cfi };
    tx.objectStore('progress-v5').put({ ...position, bookId: 'old', lastRead: 12345, progressPercent: 95 });
    tx.objectStore('progress-v5').put({ ...position, bookId: 'recent', lastRead: 23456, progressPercent: 15 });
    await new Promise<void>((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error); });
    db.close();
  }, sourceCfi);
  await page.reload();
  const decisions = () => page.evaluate(() => Object.entries(localStorage).filter(([k]) => k.startsWith('reader_edition_v1:')).map(([, v]) => v).sort());
  const dialog = page.getByRole('dialog', { name: '읽기 위치 가져오기' });
  await card('other').click();
  await expect.poll(decisions, { timeout: 12000 }).toEqual(['unmatched', 'unmatched']);
  await page.goBack();
  await card('other').locator('button[title="도서 정보"]').click();
  await expect(page.locator('[data-book-info-modal]')).toBeVisible();
  await expect(page.locator('[data-edition-actions]')).toHaveCount(0);
  await page.getByRole('button', { name: '도서 정보 닫기' }).click();
  await card('new').click();
  await expect(dialog).toContainText('외신은 필요해요 완');
  await expect(dialog).toContainText('은빛');
  await dialog.getByText('나중에').click();
  await page.goBack();
  await card('new').click();
  await dialog.getByText('다시 보지 않음').click();
  await expect.poll(decisions).toEqual(['declined', 'unmatched', 'unmatched']);
  await page.goBack();
  await card('new').locator('button[title="도서 정보"]').click();
  const choices = page.locator('[data-edition-actions] button');
  await expect(choices).toHaveCount(2);
  await expect(choices.first()).toContainText('외신은 필요해요 완');
  await choices.last().click();
  await expect(dialog).toContainText('1-478');
  await dialog.getByText('이어 읽기').click();
  await expect.poll(decisions).toEqual(['imported', 'unmatched', 'unmatched']);
  await expect(dialog).toHaveCount(0);
  const saved = await page.evaluate(async () => {
    const open = indexedDB.open('web-reader-db');
    const db = await new Promise<IDBDatabase>(resolve => { open.onsuccess = () => resolve(open.result); });
    const req = db.transaction('progress-v5').objectStore('progress-v5').getAll();
    const rows = await new Promise<{ bookId: string; progressPercent: number; cfi: string }[]>(resolve => { req.onsuccess = () => resolve(req.result); });
    db.close();
    return rows;
  });
  expect(saved.find(row => row.bookId === 'old')?.cfi).toBe(sourceCfi);
  expect(saved.find(row => row.bookId === 'new')?.progressPercent).toBeGreaterThan(50);
  expect(saved.find(row => row.bookId === 'new')?.cfi).not.toBe(sourceCfi);
  await page.goBack();
  await card('new').click();
  await expect.poll(() => page.evaluate(() => document.querySelector<FoliateViewElement>('foliate-view')?.lastLocation?.fraction)).toBeGreaterThan(0.5);
  await expect(dialog).toHaveCount(0);
});
