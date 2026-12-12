import { expect, test } from './persistentBookFixtures';

test.use({ serviceWorkers: 'block' });

test('real guest book returns to its scrolled My Page list through reader Close and browser Back', async ({ page }) => {
  // Guest reading and return navigation use local books only.
  await page.route('https://firestore.googleapis.com/**', route => route.fulfill({
    status: route.request().method() === 'OPTIONS' ? 204 : 503,
    headers: {
      'Access-Control-Allow-Origin': 'http://127.0.0.1:3107',
      'Access-Control-Allow-Credentials': 'true',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, X-Goog-Api-Client, X-Firebase-GMPID, Authorization',
    },
  }));
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.setViewportSize({ width: 390, height: 720 });
  await page.route(/\/__\/auth\/iframe(?:\?|$)/, route => route.fulfill({ contentType: 'text/html', body: '<html></html>' }));
  await page.addInitScript(() => {
    if (window !== window.top) return;
    localStorage.setItem('isGuest', 'true');
    localStorage.setItem('neverShowInstallPrompt', 'true');
    localStorage.setItem('web_reader_guest_install_id', 'scroll-return');
    localStorage.setItem('viewer_settings', JSON.stringify({ autoOpenLastBook: false }));
  });
  const expectBody = async () => {
    await expect.poll(() => page.evaluate(() => {
      const view = document.querySelector('foliate-view') as (HTMLElement & { renderer?: { getContents(): { doc: Document }[] } }) | null;
      return view?.renderer?.getContents().some(({ doc }) => doc?.body?.textContent?.includes('책 내용을 실제 뷰어에서'));
    }), { timeout: 15000 }).toBe(true);
  };
  await page.goto('/');
  await expect(page.locator('[data-library-bootstrap-ready="true"]')).toBeVisible();
  await page.evaluate(async () => {
    const req = indexedDB.open('web-reader-db');
    const db = await new Promise<IDBDatabase>((res, rej) => { req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error); });
    const tx = db.transaction(['metadata-v5', 'books-v5', 'progress-v5'], 'readwrite');
    const device = 'guest:device-library|library:local', guest = 'guest:scroll-return|library:local';
    for (let i = 0; i < 80; i++) {
      const id = 'return-' + String(i).padStart(2, '0');
      const content = new Blob([('책 내용을 실제 뷰어에서 읽고 원래 목록으로 돌아옵니다.\n\n').repeat(60)], { type: 'text/plain' });
      tx.objectStore('metadata-v5').put({ ownerKey: device, id, name: id + '.txt', mimeType: 'text/plain', size: content.size, source: 'local' });
      tx.objectStore('books-v5').put(content, [device, id]);
      tx.objectStore('progress-v5').put({ ownerKey: guest, bookId: id, progressPercent: 12, lastRead: 1000 + i });
    }
    await new Promise<void>((res, rej) => { tx.oncomplete = () => res(); tx.onabort = () => rej(tx.error); });
    db.close();
  });
  // Only the shelf's list view restores position; cover layouts retain their previous behavior.
  await page.evaluate(() => {
    localStorage.setItem('shelf_viewMode_v2', 'list');
    localStorage.setItem('shelf_sortMode', 'alpha');
  });
  await page.reload();
  const cards = page.locator('[data-shelf-book-id]');
  await expect(cards).toHaveCount(50);
  await cards.last().scrollIntoViewIfNeeded();
  await expect(cards).toHaveCount(80);
  const shelfRow = cards.nth(65);
  await shelfRow.evaluate(el => el.scrollIntoView({ block: 'center' }));
  const shelfY = await page.evaluate(() => scrollY);
  expect(shelfY).toBeGreaterThan(1000);
  await shelfRow.click();
  await expectBody();
  await page.goBack();
  await expect(cards).toHaveCount(80);
  await expect.poll(async () => Math.abs((await page.evaluate(() => scrollY)) - shelfY)).toBeLessThan(3);
  await page.goto('/#mypage/read');
  await page.reload();
  const list = page.getByRole('region', { name: '이 기기에서 읽은 책' });
  await expect(list.locator('li')).toHaveCount(80);
  // Recent ordering can move a just-read book to the top. Restore the user's
  // viewport, not the book's new rank.
  for (const browserBack of [true, false]) {
    const row = list.locator('li button').nth(55);
    await row.evaluate(el => el.scrollIntoView({ block: 'center' }));
    const y = await page.evaluate(() => scrollY);
    expect(y).toBeGreaterThan(1000);
    await row.click();
    await expectBody();
    if (browserBack) await page.goBack();
    else {
      const close = page.getByRole('button', { name: 'Close reader' });
      const area = await close.boundingBox();
      if (!area || area.y < 0) await page.locator('[data-reader-content]').click({ position: { x: 190, y: 350 } });
      await close.click();
    }
    await expect(list.locator('li')).toHaveCount(80);
    await expect.poll(async () => Math.abs((await page.evaluate(() => scrollY)) - y)).toBeLessThan(3);
  }
  await expect(page.getByRole('button', { name: '이어 읽기' })).toHaveCount(0);
  await page.addStyleTag({ content: 'nextjs-portal { display: none; }' });
  await page.getByRole('button', { name: '서재', exact: true }).click();
  await page.getByRole('button', { name: '내 정보', exact: true }).click();
  const resume = page.getByRole('button', { name: /이어 읽기/ });
  await resume.click();
  await expectBody();
  const toolbar = page.locator('[data-reader-toolbar-menu]');
  if (!await toolbar.isVisible()) await page.locator('[data-reader-content]').click({ position: { x: 190, y: 350 } });
  await expect(toolbar.getByRole('button', { name: '책 검색', exact: true })).toBeVisible();
  await expect(toolbar.getByRole('button', { name: /^(탐색|서재)$/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'Close reader' }).click();
  await expect(page.getByRole('navigation', { name: '서재 하단 메뉴' })).toBeVisible();
  expect(errors).toEqual([]);
});
