import JSZip from 'jszip';
import type { Page } from '@playwright/test';
import { expect, test } from './persistentBookFixtures';

test.use({ serviceWorkers: 'block' });

const sentence = '가나 다라마바사';
const makeEpub = async () => {
  const zip = new JSZip();
  zip.file('mimetype', 'application/epub+zip');
  zip.file('META-INF/container.xml', '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>');
  zip.file('book.opf', '<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">paragraph-flow</dc:identifier><dc:title>본문 조판</dc:title><dc:language>ko</dc:language></metadata><manifest><item id="p" href="p.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="p"/></spine></package>');
  zip.file('p.xhtml', `<html xmlns="http://www.w3.org/1999/xhtml" lang="ko"><head><title>본문</title><style>p {width:6em;text-indent:0.3em;word-break:break-all}</style></head><body><p>${sentence}</p><p>가나다라마바사아자차카타파하가나다라마바사</p></body></html>`);
  return zip.generateAsync({ type: 'nodebuffer' });
};

const inspect = (page: Page) => page.evaluate(() => {
  const view = document.querySelector('foliate-view') as HTMLElement & { renderer?: { getContents(): Array<{doc: Document}> } };
  const doc = view?.renderer?.getContents()[0]?.doc;
  const p = doc?.querySelector('p');
  if (!p?.firstChild || !doc?.defaultView) return null;
  const css = doc.defaultView.getComputedStyle(p);
  const top = (i: number) => {
    const range = doc.createRange();
    range.setStart(p.firstChild!, i); range.setEnd(p.firstChild!, i + 1);
    return range.getBoundingClientRect().top;
  };
  const long = doc.querySelectorAll('p')[1];
  return { indent: css.textIndent, mode: css.wordBreak,
    wordIntact: top(3) === top(7), wordBelow: top(0) < top(3),
    longFits: !!long && long.scrollWidth <= long.clientWidth + 1 };
});

for (const format of ['epub', 'txt'] as const) {
  test(`independent paragraph preferences persist and restore the actual ${format} book layout`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.route(/\/__\/auth\/iframe(?:\?|$)/, route => route.fulfill({ contentType: 'text/html', body: '<html></html>' }));
    await page.goto('/');
    await page.evaluate(() => {
      localStorage.setItem('isGuest', 'true');
      localStorage.setItem('neverShowInstallPrompt', 'true');
      localStorage.setItem('viewer_settings', JSON.stringify({ autoOpenLastBook: false, fontSize: 20, textAlign: 'left' }));
    });
    await page.reload();
    await page.locator('button[title="Add Local Book"]:visible').first().click();
    await page.locator('input[type="file"]').setInputFiles({
      name: `paragraph-flow.${format}`, mimeType: format === 'txt' ? 'text/plain' : 'application/epub+zip',
      buffer: format === 'txt' ? Buffer.from(sentence + '\n\n가나다라마바사아자차카타파하가나다라마바사') : await makeEpub(),
    });
    await page.getByRole('button', { name: '추가', exact: true }).click();
    const card = page.locator('[data-shelf-book-id]').filter({ hasText: 'paragraph-flow' }).first();
    await card.click();
    const baseline = { indent: format === 'epub' ? '6px' : '0px', mode: 'break-all' };
    await expect.poll(() => inspect(page), { timeout: 30000 }).toMatchObject(baseline);
    if (format === 'epub') expect((await inspect(page))?.wordIntact).toBe(false);

    const openOptions = async () => {
      const settings = page.getByRole('button', { name: '설정', exact: true });
      if (!await settings.isVisible()) await page.locator('[data-reader-content]').click({ position: { x: 190, y: 350 } });
      await settings.click();
    };
    const indentToggle = page.getByRole('button', { name: /^첫 줄 들여쓰기/ });
    const indent = page.getByRole('group', { name: '첫 줄 들여쓰기 선택' });
    const wrapToggle = page.getByRole('button', { name: /^한글 줄바꿈/ });
    const wrap = page.getByRole('group', { name: '한글 줄바꿈 선택' });
    await openOptions();
    await wrapToggle.click();
    await expect(wrap).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(wrap).toBeHidden();
    await expect(wrapToggle).toBeFocused();
    await indentToggle.click();
    await indent.getByRole('button', { name: '한 글자' }).click();
    await expect(indent).toBeHidden();
    await expect(indentToggle).toContainText('한 글자');
    await expect.poll(() => inspect(page)).toMatchObject({ ...baseline, indent: '20px' });
    await wrapToggle.click();
    await wrap.getByRole('button', { name: '단어 유지' }).click();
    await expect.poll(() => inspect(page)).toMatchObject({ mode: 'keep-all', indent: '20px', longFits: true });
    if (format === 'epub') expect(await inspect(page)).toMatchObject({ wordIntact: true, wordBelow: true });
    await page.reload();
    await card.click();
    await expect.poll(() => inspect(page), { timeout: 30000 }).toMatchObject({ indent: '20px', mode: 'keep-all' });
    await openOptions();
    await indentToggle.click();
    await indent.getByRole('button', { name: '없음' }).click();
    await wrapToggle.click();
    await wrap.getByRole('button', { name: '글자 단위' }).click();
    await expect.poll(() => inspect(page)).toMatchObject({ indent: '0px', mode: 'normal' });
    await indentToggle.click();
    await indent.getByRole('button', { name: '책 기본' }).click();
    await wrapToggle.click();
    await wrap.getByRole('button', { name: '책 기본' }).click();
    await expect.poll(() => inspect(page)).toMatchObject(baseline);
  });
}
