import { expect, test } from './persistentBookFixtures';
import { readFile } from 'node:fs/promises';

test.use({ serviceWorkers: 'block' });

// The existing shell regression captures generated covers. This case exercises
// a real cached JPEG, which the modal receives as a blob: object URL.
for (const offline of [false, true]) {
  test(`book information exports a cached cover to PNG download and clipboard (${offline ? 'offline' : 'online'})`, async ({ page, context }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.route(/\/__\/auth\/iframe(?:\?|$)/, route => route.fulfill({ contentType: 'text/html', body: '<html></html>' }));
    await page.goto('/');
    await page.evaluate(() => {
      localStorage.setItem('isGuest', 'true');
      localStorage.setItem('neverShowInstallPrompt', 'true');
      localStorage.setItem('viewer_settings', JSON.stringify({ theme: 'midnight', accentColor: 'rose', autoOpenLastBook: false }));
    });
    await page.reload();
    await expect(page.getByRole('heading', { name: '서재', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '샘플 도서를 추가', exact: true }).click();
    const card = page.locator('[data-shelf-book-id]').first();
    await expect(card).toBeVisible({ timeout: 30000 });
    const id = await card.getAttribute('data-shelf-book-id');
    await page.evaluate(async id => {
      const open = indexedDB.open('web-reader-db');
      const db = await new Promise<IDBDatabase>((resolve, reject) => { open.onsuccess = () => resolve(open.result); open.onerror = () => reject(open.error); });
      const metadata = db.transaction('metadata-v5', 'readonly').objectStore('metadata-v5').getAll();
      const records = await new Promise<Array<{ id: string; md5Checksum?: string; modifiedTime?: string; size?: number | string }>>(resolve => { metadata.onsuccess = () => resolve(metadata.result); });
      const book = records.find(book => book.id === id)!;
      const checksum = book.md5Checksum?.trim().toLowerCase();
      const fingerprint = checksum ? `md5:${checksum}` : book.modifiedTime && book.size != null ? `metadata:${book.modifiedTime}:${Number(book.size)}` : null;
      const canvas = document.createElement('canvas');
      canvas.width = 96; canvas.height = 144;
      const context = canvas.getContext('2d')!;
      context.fillStyle = '#17db45'; context.fillRect(0, 0, 96, 144);
      const image = await new Promise<Blob>(resolve => canvas.toBlob(blob => resolve(blob!), 'image/jpeg'));
      const tx = db.transaction('book-covers-v14', 'readwrite');
      tx.objectStore('book-covers-v14').put({ ownerKey: 'guest:device-library|library:local', bookId: id, fingerprint, image, cachedAt: Date.now() });
      await new Promise<void>((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error); });
      db.close();
      window.dispatchEvent(new CustomEvent('web-reader-book-cover-cache-change', { detail: { bookId: id } }));
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
        write: async (items: ClipboardItem[]) => {
          Reflect.set(window, '__proofClipboardPNG', await items[0].getType('image/png'));
        },
      } });
    }, id);
    await card.locator('button[title="도서 정보"]').click();
    const modal = page.locator('[data-book-info-modal]');
    for (const width of [320, 1024, 390]) {
      await page.setViewportSize({ width, height: 844 });
      const geometry = await modal.locator('[data-menu-sheet-header]').evaluate(header => ({
        border: getComputedStyle(header).borderBottomWidth,
        actions: [...header.querySelectorAll('button')].map(button => {
          const rect = button.getBoundingClientRect();
          return { left: rect.left, right: rect.right };
        }),
      }));
      expect(geometry.border).toBe('0px');
      expect(geometry.actions.every(action => action.left >= 0 && action.right <= width)).toBe(true);
    }
    await expect(modal.locator('[data-menu-sheet-header] [data-book-info-actions]')).toBeVisible();
    await expect(modal.locator('[data-book-info-actions] button')).toHaveCount(4);
    await modal.locator('[data-book-info-request-delete]').click();
    await expect(page.locator('[data-book-info-delete-confirmation]')).toBeVisible();
    await page.locator('[data-book-info-delete-confirmation]').getByRole('button', { name: '취소', exact: true }).click();
    await expect(modal.locator('[data-book-info-cover]')).toHaveAttribute('src', /^blob:/);
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    // Drop network traffic without disabling local Blob reads in Playwright WebKit.
    if (offline) await context.route(/^https?:/, route => route.abort('internetdisconnected'));
    const cover = modal.locator('[data-book-info-cover]');
    const zoom = page.getByRole('dialog', { name: /표지 크게 보기$/ });
    await cover.click();
    await expect(zoom).toBeVisible();
    await expect.poll(() => zoom.locator('img').evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
    await page.keyboard.press('Escape');
    await expect(zoom).toBeHidden();
    await expect(modal).toBeVisible();
    await cover.click();
    await page.goBack();
    await expect(zoom).toBeHidden();
    await expect(modal).toBeVisible();
    await modal.locator('[data-book-info-copy-image]').click();
    await expect(modal.locator('[data-book-info-capture-status]')).toHaveText('독서 인증 이미지를 클립보드에 저장했습니다.', { timeout: 15000 });
    const inspectPng = (bytes?: number[]) => page.evaluate(async (bytes) => {
      const blob = bytes ? new Blob([new Uint8Array(bytes)], { type: 'image/png' })
        : Reflect.get(window, '__proofClipboardPNG') as Blob;
      const image = new Image(); image.src = URL.createObjectURL(blob); await image.decode();
      const canvas = document.createElement('canvas'); canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
      const context = canvas.getContext('2d')!; context.drawImage(image, 0, 0);
      const data = context.getImageData(0, 0, canvas.width, canvas.height).data;
      let coverPixels = 0;
      for (let index = 0; index < data.length; index += 4) if (data[index] < 55 && data[index + 1] > 190 && data[index + 2] < 100) coverPixels++;
      URL.revokeObjectURL(image.src);
      return { type: blob.type, size: blob.size, width: canvas.width, height: canvas.height, coverPixels };
    }, bytes);
    const png = await inspectPng();
    expect(png.type).toBe('image/png'); expect(png.size).toBeGreaterThan(1000); expect(png.coverPixels).toBeGreaterThan(1000);
    const download = page.waitForEvent('download');
    await modal.locator('[data-book-info-capture]').click();
    const exported = await download;
    expect(exported.suggestedFilename()).toMatch(/\.png$/);
    expect(await exported.failure()).toBeNull();
    const downloaded = await inspectPng([...await readFile((await exported.path())!)]);
    expect(downloaded.coverPixels).toBeGreaterThan(1000);
    await expect(modal.locator('[data-book-info-capture-status]')).toHaveText('독서 인증 이미지를 다운로드했습니다.');
  });
}

test('a disconnected Drive copy can be removed without resetting reading data', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('isGuest', 'true');
    localStorage.setItem('web_reader_guest_install_id', 'offline-copy');
    localStorage.setItem('neverShowInstallPrompt', 'true');
  });
  await page.goto('/');
  await page.getByRole('button', { name: '샘플 도서를 추가', exact: true }).click();
  const card = page.locator('[data-shelf-book-id]').first();
  await expect(card).toBeVisible();
  const id = await card.getAttribute('data-shelf-book-id');
  await card.locator('button[title="도서 정보"]').click();
  await page.locator('[data-book-info-request-delete]').click();
  const dialog = page.locator('[data-book-info-delete-confirmation]');
  await expect(dialog.getByRole('button', { name: '영구 삭제' })).toBeVisible();
  await expect(dialog.getByRole('button', { name: '로컬 삭제' })).toBeVisible();
  await page.evaluate(async id => {
    const db = await new Promise<IDBDatabase>(resolve => {
      const open = indexedDB.open('web-reader-db');
      open.onsuccess = () => resolve(open.result);
    });
    const tx = db.transaction(['metadata-v5', 'progress-v5'], 'readwrite');
    const store = tx.objectStore('metadata-v5');
    const request = store.get(['guest:device-library|library:local', id!]);
    request.onsuccess = () => store.put({ ...request.result, source: 'cloud' });
    tx.objectStore('progress-v5').put({
      bookId: id, ownerKey: 'guest:offline-copy|library:local', cfi: 'kept', progressPercent: 39.8, lastRead: Date.now(),
    });
    await new Promise<void>((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error); });
    db.close();
  }, id);
  await page.reload();
  await card.locator('button[title="도서 정보"]').click();
  await page.locator('[data-book-info-request-delete]').click();
  await expect(dialog).toContainText('Drive 원본');
  await expect(dialog.locator('[data-book-info-confirm-delete]')).toHaveCount(0);
  await dialog.getByRole('button', { name: '로컬 삭제' }).click();
  const removed = page.locator(`[data-shelf-book-id="${id}"]`);
  await expect(removed).toHaveCount(0);
  await page.reload();
  await expect(card).toBeVisible();
  await expect(removed).toHaveCount(0);
  const position = await page.evaluate(async id => {
    const db = await new Promise<IDBDatabase>(resolve => {
      const open = indexedDB.open('web-reader-db');
      open.onsuccess = () => resolve(open.result);
    });
    const request = db.transaction('progress-v5').objectStore('progress-v5').get(['guest:offline-copy|library:local', id!]);
    db.close();
    return new Promise(resolve => { request.onsuccess = () => resolve(request.result); });
  }, id);
  expect(position).toMatchObject({ cfi: 'kept', progressPercent: 39.8 });
});
