import { expect, test } from './persistentBookFixtures';

test.use({ serviceWorkers: 'block' });

test('recent reader positions survive reopening and stay separate from bookmarks and annotations', async ({ page }) => {
  await page.route(/\/__\/auth\/iframe(?:\?|$)/, route => route.fulfill({ contentType: 'text/html', body: '<html></html>' }));
  await page.addInitScript(() => {
    if (window !== window.top || localStorage.getItem('isGuest') === 'true') return;
    localStorage.setItem('isGuest', 'true');
    localStorage.setItem('neverShowInstallPrompt', 'true');
    localStorage.setItem('viewer_settings', JSON.stringify({ autoOpenLastBook: false }));
  });
  await page.goto('/');
  await page.getByRole('button', { name: '샘플 도서를 추가', exact: true }).click();
  const book = page.locator('[data-shelf-book-id]').first();
  await book.click();

  const jumpButton = page.getByRole('button', { name: '위치로 이동', exact: true });
  const jumpDialog = page.getByRole('dialog', { name: '진행률 이동', exact: true });
  await expect(jumpButton).toBeVisible();
  for (const percent of [10, 20, 30, 40, 50, 60, 70, 80, 90]) {
    await jumpButton.click();
    await jumpDialog.getByRole('textbox').fill(String(percent));
    await jumpDialog.getByRole('button', { name: '이동', exact: true }).click();
    await expect(jumpDialog).toBeHidden();
  }

  await page.reload();
  await book.click();
  await expect(jumpButton).toBeVisible();
  const openRecords = page.getByRole('button', { name: '책갈피와 주석', exact: true });
  if (!await openRecords.isVisible()) {
    const content = page.locator('[data-reader-content]');
    const bounds = (await content.boundingBox())!;
    await content.click({ position: { x: bounds.width / 2, y: bounds.height / 2 } });
  }
  await openRecords.click();
  await expect(page.getByRole('tab')).toHaveText(['책갈피', '최근7', '주석']);
  await expect(page.getByRole('button', { name: '+ 현재 위치 추가하기', exact: true })).toBeVisible();
  await page.getByRole('tab', { name: /^최근/ }).click();
  await expect(page.getByRole('button', { name: '+ 현재 위치 추가하기', exact: true })).toHaveCount(0);
  const recent = page.locator('[data-reader-recent-panel] button');
  await expect(recent).toHaveCount(7);
  const newest = parseFloat((await recent.first().innerText()).match(/([\d.]+)%/)![1]);
  await recent.first().click();
  await expect(page.locator('[data-reader-recent-panel]')).toHaveCount(0);
  const progress = page.locator('[data-reader-status-progress]');
  // Reopening the stored CFI can align to a different edge of the same page.
  await expect.poll(async () => Math.abs(parseFloat(await progress.innerText()) - newest)).toBeLessThan(1);
});
