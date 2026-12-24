import { test as bookTest } from './persistentBookFixtures';
import { expect, test, type Locator, type Page } from '@playwright/test';

test.use({ serviceWorkers: 'block' });

test.beforeEach(async ({ page }) => {
  await page.route(/\/__\/auth\/iframe(?:\?|$)/, route => route.fulfill({ contentType: 'text/html', body: '<html></html>' }));
  await page.addInitScript(() => {
    localStorage.setItem('isGuest', 'true');
    localStorage.setItem('neverShowInstallPrompt', 'true');
    localStorage.setItem('web_reader_guest_install_id', 'header-test');
    const owner = encodeURIComponent('guest:header-test|library:local');
    for (let index = 0; index < 20; index++) {
      const id = `saved-${index}`;
      const book = { id, title: `관심 도서 ${index}`, coverUrl: null, platforms: [], genre: null, tags: [], popularity: null, sourceCount: null };
      localStorage.setItem(`reader_wishlist_v1:${owner}:${id}`, JSON.stringify({ book, addedAt: index }));
    }
  });
  await page.route('https://covers.example.test/mypage-cover.png', route => route.fulfill({
    path: 'public/icon-192.png', contentType: 'image/png',
  }));
  await page.route('https://covers.example.test/missing-cover.png', route => route.fulfill({ status: 404 }));
  await page.route('**/catalog/discovery.v1.json', route => route.fulfill({ json: {
    schemaVersion: 1, generation: 'header-test', genres: [], tags: [],
    books: Array.from({ length: 75 }, (_, index) => [
      `menu-test-${index}`, `테스트 도서 ${index}`,
      index === 1 ? 'https://covers.example.test/mypage-cover.png'
        : index === 2 ? 'https://covers.example.test/missing-cover.png' : null,
      [['series', `https://example.test/book/${index}`], ['kakao', `https://example.test/kakao/${index}`]], null, [], 100 - index, null,
    ]),
  } }));
  await page.route('**/api/book-reviews?*', route => route.fulfill({ json: {
    ratingCount: 20, average: 4,
    reviews: Array.from({ length: 20 }, (_, index) => ({
      rating: 4, comment: `테스트 평가 ${index}`, totalMs: null, progressPercent: null,
      author: { code: `000000${String(index).padStart(2, '0')}`, nickname: `독자 ${index}` },
    })),
  } }));
});

test('discovery completes hashtag queries and combines removable tag filters', async ({ page }) => {
  await page.route('**/catalog/discovery.v1.json', route => route.fulfill({ json: {
    schemaVersion: 1, generation: 'tag-search', genres: [], tags: ['회귀물', '마법', '던전'],
    books: [
      ['both-tags', '두 태그 도서', null, [['series', 'https://example.test/tags/both']], null, [0, 1], 10, null],
      ['return-tag', '회귀 도서', null, [['series', 'https://example.test/tags/return']], null, [0, 2], 9, null],
      ['magic-tag', '마법 도서', null, [['series', 'https://example.test/tags/magic']], null, [1], 8, null],
    ],
  } }));
  await page.goto('/#mypage/discover');
  const list = page.getByRole('region', { name: '도서 목록', exact: true });
  await page.getByRole('button', { name: '검색', exact: true }).click();
  const search = page.getByRole('textbox', { name: '도서 제목, 작가 또는 태그 검색' });
  const filter = page.getByLabel('도서 소재 필터');
  await filter.click();
  const menu = page.getByRole('listbox', { name: '소재 선택' });
  await expect(menu.getByRole('option')).toHaveCount(0);
  const tagInput = page.getByRole('combobox', { name: '소재 검색' });
  await tagInput.fill('ㅁㅂ');
  await expect(menu.getByRole('option')).toHaveText(['마법']);
  await tagInput.press('Escape');
  await expect(menu).toBeHidden();
  await expect(filter).toBeFocused();

  await search.fill('#회 귀');
  const suggestions = page.getByRole('group', { name: '태그 자동완성' });
  await expect(list.getByRole('link')).toHaveCount(2);
  await suggestions.getByRole('button', { name: '#회귀물 2권' }).click();
  const removeReturn = page.getByRole('button', { name: '#회귀물 제거' });
  await expect(removeReturn).toBeVisible();
  await expect(search).toHaveValue('');

  await search.fill('#마법');
  await expect(suggestions.getByRole('button', { name: '#마법 2권' })).toBeVisible();
  await search.press('Enter');
  const removeMagic = page.getByRole('button', { name: '#마법 제거' });
  await expect(removeMagic).toBeVisible();
  await expect(list.getByRole('link')).toHaveCount(1);
  await expect(list.getByRole('link', { name: '두 태그 도서', exact: true })).toBeVisible();
  await removeReturn.click();
  await expect(removeReturn).toHaveCount(0);
  await expect(removeMagic).toBeVisible();
  await expect(list.getByRole('link')).toHaveCount(2);
  await search.fill('마법 도서');
  await expect(list.getByRole('link')).toHaveCount(1);
  await expect(list.getByRole('link', { name: '마법 도서', exact: true })).toBeVisible();
});

test('catalog dropdown hides tags at 50 titles until searched and keeps the search below the list', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route('**/catalog/discovery.v1.json', route => route.fulfill({ json: {
    schemaVersion: 1, generation: 'filter-count', genres: [], tags: ['마법', '던전'],
    books: Array.from({ length: 51 }, (_, i) => [
      'count-' + i, '작품 ' + i, null, [['series', 'https://example.test/count/' + i]], null, i < 50 ? [0, 1] : [1], i, null,
    ]),
  } }));
  await page.goto('/#mypage/discover');
  await page.getByRole('button', { name: '필터', exact: true }).click();
  const trigger = page.getByLabel('도서 소재 필터');
  await trigger.click();
  const menu = page.getByRole('listbox', { name: '소재 선택' });
  const input = page.getByLabel('소재 검색');
  const items = menu.getByRole('option');
  await expect(menu).toBeFocused();
  await expect(items).toHaveText(['던전']);
  const list = (await menu.boundingBox())!;
  expect(list.x + list.width).toBeLessThan((await trigger.boundingBox())!.x);
  expect(list.y + list.height).toBeLessThanOrEqual((await input.boundingBox())!.y);
  await input.click();
  await expect(input).toBeFocused();
  await input.fill('#마법');
  await expect(items).toHaveText(['마법']);
  await input.clear();
  await expect(items).toHaveText(['던전']);
  await input.fill('마법');
  await items.first().click();
  await expect(page.getByLabel('#마법 제거')).toBeVisible();
  await expect(page.getByRole('region', { name: '도서 목록', exact: true }).getByRole('link')).toHaveCount(50);
});

test('discovery completes Korean tag initials by title count in a horizontal row', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const extraTags = Array.from({ length: 7 }, (_, index) => `가나다 태그 ${index + 1}`);
  await page.route('**/catalog/discovery.v1.json', route => route.fulfill({ json: {
    schemaVersion: 1, generation: 'tag-initials', genres: [],
    tags: ['가상현실', '게임', '기연', '고유명사', '마법게임', ...extraTags],
    books: [[0, 1], [0, 1], [0, 1], [0, 2], [2, 3], [4], ...extraTags.map((_, index) => [index + 5])]
      .map((tags, index) => [
        `initials-${index}`, `초성 검색 도서 ${index}`, null,
        [['series', `https://example.test/initials/${index}`]], null, tags, 100 - index, null,
      ]),
  } }));

  await page.goto('/#mypage/discover');
  await page.getByRole('button', { name: '검색', exact: true }).click();
  const search = page.getByRole('textbox', { name: '도서 제목, 작가 또는 태그 검색' });
  const suggestions = page.getByRole('group', { name: '태그 자동완성' });
  const buttons = suggestions.getByRole('button');
  const books = page.getByRole('region', { name: '도서 목록', exact: true }).getByRole('link');

  await search.fill('#ㄱ');
  await expect(buttons).toHaveCount(11);
  await expect(buttons.nth(0)).toHaveText('#가상현실 4권');
  await expect(buttons.nth(1)).toHaveText('#게임 3권');
  const row = (await suggestions.boundingBox())!;
  await page.mouse.move(row.x + row.width - 30, row.y + 14);
  await page.mouse.down();
  await page.mouse.move(row.x + 30, row.y + 14, { steps: 5 });
  await page.mouse.up();
  await expect.poll(() => suggestions.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0);
  await expect(search).toHaveValue('#ㄱ');

  await search.evaluate((input) => {
    const region = input.closest('[aria-label="도서 검색 및 필터"]')!;
    const list = document.querySelector('[aria-label="도서 목록"]')!;
    const before = region.querySelector('[aria-label="도서 플랫폼 필터"]')!.getBoundingClientRect().top;
    const observer = new MutationObserver(() => {
      if ((input as HTMLInputElement).value !== '#ㄱㅇ') return;
      if (list.getAttribute('aria-busy') === 'true') {
        const row = region.querySelector('[aria-label="태그 자동완성"]');
        const buttons = Array.from(row?.querySelectorAll('button') ?? []);
        input.setAttribute('data-pending-candidates', buttons.length && buttons.every((button) => button.disabled)
          ? 'disabled' : 'missing or enabled');
        input.setAttribute('data-pending-filter-shift', String(Math.abs(region.querySelector('[aria-label="도서 플랫폼 필터"]')!.getBoundingClientRect().top - before)));
      } else {
        observer.disconnect();
      }
    });
    observer.observe(region.parentElement!, { subtree: true, childList: true, attributes: true, attributeFilter: ['aria-busy', 'disabled'] });
  });
  await search.fill('#ㄱㅇ');
  await expect(buttons).toHaveText(['#게임 3권', '#기연 2권', '#고유명사 1권']);
  await expect(search).toHaveAttribute('data-pending-candidates', 'disabled');
  await expect(search).toHaveAttribute('data-pending-filter-shift', '0');
  await expect(books).toHaveCount(5);
  await buttons.last().click();
  await expect(page.getByRole('button', { name: '#고유명사 제거' })).toBeVisible();
  await expect(books).toHaveCount(1);
});

test('discovery selects the first hashtag with Space and removes only the previous chip with Backspace', async ({ page }) => {
  await page.route('**/catalog/discovery.v1.json', route => route.fulfill({ json: {
    schemaVersion: 1, generation: 'tag-keyboard', genres: [], tags: ['공포', '기품', '괴담'],
    books: [[0, 2], [0, 1]].map((tags, index) => [
      `keyboard-${index}`, `키보드 검색 도서 ${index}`, null,
      [['series', `https://example.test/keyboard/${index}`]], null, tags, 100 - index, null,
    ]),
  } }));
  await page.goto('/#mypage/discover');
  await page.getByRole('button', { name: '검색', exact: true }).click();
  const search = page.getByRole('textbox', { name: '도서 제목, 작가 또는 태그 검색' });
  const suggestions = page.getByRole('group', { name: '태그 자동완성' });
  const removeHorror = page.getByRole('button', { name: '#공포 제거' });
  const removeGhost = page.getByRole('button', { name: '#괴담 제거' });

  await search.fill('#ㄱㅍ');
  await expect(suggestions.getByRole('button').first()).toHaveText('#공포 2권');
  await search.press('Space');
  await expect(removeHorror).toBeVisible();
  await expect(search).toHaveValue('');

  await search.fill('#괴담');
  const insertSpace = (isComposing = false) => search.evaluate((input, composing) => !input.dispatchEvent(new InputEvent('beforeinput', {
    bubbles: true, cancelable: true, inputType: 'insertText', data: ' ', isComposing: composing,
  })), isComposing);
  expect(await insertSpace(true)).toBe(false);
  await expect(removeGhost).toHaveCount(0);
  expect(await insertSpace()).toBe(true);
  await expect(removeGhost).toBeVisible();
  await expect(search).toHaveValue('');

  await search.fill('마법');
  await search.press('Backspace');
  await expect(search).toHaveValue('마');
  await expect(removeGhost).toBeVisible();
  await search.evaluate((input: HTMLInputElement) => input.setSelectionRange(0, 0));
  await search.press('Backspace');
  await expect(removeGhost).toHaveCount(0);
  await expect(removeHorror).toBeVisible();
  await expect(search).toHaveValue('마');

  await search.fill('');
  const removedByMobile = await search.evaluate((input) => !input.dispatchEvent(new InputEvent('beforeinput', {
    bubbles: true, cancelable: true, inputType: 'deleteContentBackward',
  })));
  expect(removedByMobile).toBe(true);
  await expect(removeHorror).toHaveCount(0);
  await search.fill('제목');
  await search.press('Space');
  await expect(search).toHaveValue('제목 ');
});

test('long tag autocomplete stays selectable past its first batch', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const tags = Array.from({ length: 90 }, (_, index) => `가나다 ${String(index).padStart(2, '0')}`);
  await page.route('**/catalog/discovery.v1.json', route => route.fulfill({ json: {
    schemaVersion: 1, generation: 'long-tag-initials', genres: [], tags,
    books: tags.map((_, index) => [
      `long-tag-${index}`, `초성 도서 ${index}`, null,
      [['series', `https://example.test/long-tags/${index}`]], null, [index], 100 - index, null,
    ]),
  } }));

  await page.goto('/#mypage/discover');
  await page.getByRole('button', { name: '검색', exact: true }).click();
  const search = page.getByRole('textbox', { name: '도서 제목, 작가 또는 태그 검색' });
  const suggestions = page.getByRole('group', { name: '태그 자동완성' });
  const matches = suggestions.getByRole('button', { name: /^#가나다/ });
  await search.fill('#ㄱ');
  await expect(matches.first()).toBeVisible();
  const shownInitially = await matches.count();
  expect(shownInitially).toBeLessThan(tags.length);

  await suggestions.evaluate((row) => { row.scrollLeft = row.scrollWidth; });
  await expect.poll(() => matches.count()).toBeGreaterThan(shownInitially);
  const lastTag = tags.at(-1)!;
  const lastMatch = suggestions.getByRole('button', { name: `#${lastTag} 1권` });
  const more = suggestions.getByRole('button', { name: '자동완성 더 보기' });
  await more.focus();
  await page.keyboard.press('Enter');
  await expect(matches).toHaveCount(tags.length);
  await lastMatch.click();
  await expect(page.getByRole('button', { name: `#${lastTag} 제거` })).toBeVisible();
  await expect(page.getByRole('region', { name: '도서 목록', exact: true }).getByRole('link')).toHaveCount(1);
});

test('discovery searches by author and loads the current synopsis only in book detail', async ({ page }) => {
  const oldShard = 'a'.repeat(64);
  const newShard = 'b'.repeat(64);
  const secondShard = 'c'.repeat(64);
  let indexRequests = 0;
  const shardRequests: string[] = [];
  await page.route('**/catalog/discovery.v1.json', route => {
    const shard = indexRequests++ === 0 ? oldShard : newShard;
    return route.fulfill({ json: {
      schemaVersion: 1, generation: shard, genres: [], tags: [],
      books: [
        shard === oldShard
          ? ['소설', '별의 이야기', null, [['series', 'https://example.test/synopsis/first']], null, [], 10, null]
          : ['새소설', '별의 이야기 새 제목', null, [['series', 'https://example.test/synopsis/first']], null, [], 10, null],
        ['다른책', '다른 이야기', null, [['series', 'https://example.test/synopsis/second']], null, [], 9, null],
        ...(shard === newShard
          ? [['소설', '이전 제목을 재사용한 다른 작품', null, [['series', 'https://example.test/synopsis/third']], null, [], 8, null]]
          : []),
      ],
      details: [['하늘 작가', 0], [null, 1], ...(shard === newShard ? [[null, 0]] : [])],
      synopsisShards: [shard, secondShard],
    } });
  });
  await page.route('**/catalog/synopses/*.json', route => {
    const shard = new URL(route.request().url()).pathname.split('/').at(-1);
    if (shard) shardRequests.push(shard);
    return shard === `${newShard}.json`
      ? route.fulfill({ json: { 새소설: '새로 올라온 작품 소개\n둘째 줄', 소설: '다른 작품 소개' } })
      : route.fulfill({ status: 404 });
  });

  await page.goto('/#mypage/discover');
  const list = page.getByRole('region', { name: '도서 목록', exact: true });
  await expect(list.getByRole('link')).toHaveCount(2);
  await page.getByRole('button', { name: '검색', exact: true }).click();
  await page.getByRole('textbox', { name: '도서 제목, 작가 또는 태그 검색' }).fill('하늘 작가');
  await expect(list.getByRole('link')).toHaveCount(1);
  await expect(list.getByText('하늘 작가')).toBeVisible();
  expect(shardRequests).toEqual([]);

  await list.getByRole('link', { name: '별의 이야기' }).click();
  await expect(page.getByRole('region', { name: '도서 기본정보' }).getByText('하늘 작가')).toBeVisible();
  await expect(page.getByRole('region', { name: '작품 소개' }).getByText('새로 올라온 작품 소개 둘째 줄')).toBeVisible();
  expect(shardRequests).toEqual([`${oldShard}.json`, `${newShard}.json`]);
  expect(indexRequests).toBe(2);
});

test('detail author and tag shortcuts restore the prior catalog filters on back', async ({ page }) => {
  await page.route('**/catalog/discovery.v1.json', route => route.fulfill({ json: {
    schemaVersion: 1, generation: 'author-shortcut', genres: [], tags: ['별빛'],
    books: [
      ['first', '첫 작품', null, [['series', 'https://example.test/author/1']], null, [0], 10, null],
      ['second', '둘째 작품', null, [['kakao', 'https://example.test/author/2']], null, [], 9, null],
      ['second-alias', '둘째 별칭', null, [['kakao', 'https://example.test/author/2']], null, [], 8, null],
      ['third', '셋째 작품', null, [['series', 'https://example.test/author/3']], null, [0], 7, null],
      ['fourth', '별 이야기', null, [['series', 'https://example.test/author/4']], null, [], 6, null],
      ['horse', '첫 번째 모험', null, [['series', 'https://example.test/author/5']], null, [], 5, null],
      ['blue-horse', '두 번째 모험', null, [['series', 'https://example.test/author/6']], null, [], 4, null],
    ],
    details: [['별', null], [null, null], ['별', null], ['별빛', null], ['다른 이름', null], ['목마', null], ['푸른목마', null]],
  } }));

  await page.goto('/#mypage/discover');
  await page.getByRole('button', { name: '검색', exact: true }).click();
  const search = page.getByRole('textbox', { name: '도서 제목, 작가 또는 태그 검색' });
  const platform = page.getByRole('button', { name: '도서 플랫폼 필터' });
  await search.fill('@별');
  await platform.click();
  await page.getByRole('option', { name: '네이버 시리즈' }).click();
  await page.getByLabel('도서 소재 필터').click();
  const materialSearch = page.getByLabel('소재 검색');
  await materialSearch.fill('별빛');
  await materialSearch.press('Enter');
  await page.getByRole('button', { name: '검색 닫기' }).click();
  await page.getByRole('region', { name: '도서 목록', exact: true }).getByRole('link', { name: '첫 작품' }).click();
  const basic = page.getByRole('region', { name: '도서 기본정보' });
  const author = basic.getByRole('button', { name: '별', exact: true });
  const authorRow = page.getByRole('list', { name: '별 작가의 도서 가로 목록' });
  const related = page.getByRole('region', { name: '연관 도서', exact: true });
  await expect(related.getByRole('link', { name: '셋째 작품' })).toBeVisible();
  await expect(authorRow.getByRole('link')).toHaveCount(1);
  await authorRow.getByRole('link', { name: '둘째 작품' }).click();
  await expect(basic.getByRole('heading', { name: '둘째 작품' })).toBeVisible();
  await page.getByRole('button', { name: '도서 목록으로 돌아가기' }).click();
  await expect(author).toBeVisible();

  await author.evaluate((button) => {
    const main = button.closest('main')!;
    const observer = new MutationObserver(() => {
      const list = main.querySelector('[aria-label="도서 목록"]');
      if (!list) return;
      const search = main.querySelector('input[aria-label="도서 제목, 작가 또는 태그 검색"]');
      if (list.getAttribute('aria-busy') === 'true') {
        search?.setAttribute('data-stale-author-results', String(list.textContent?.includes('셋째 작품')));
      } else {
        observer.disconnect();
      }
    });
    observer.observe(main, { subtree: true, childList: true, attributes: true, attributeFilter: ['aria-busy'] });
  });
  await author.click();
  const results = page.getByRole('region', { name: '도서 목록', exact: true }).getByRole('link');
  const expectWorks = async (titles: string[]) => {
    await expect(results).toHaveCount(titles.length);
    for (const [index, title] of titles.entries()) await expect(results.nth(index)).toHaveAccessibleName(title);
  };
  await page.getByRole('button', { name: '검색', exact: true }).click();
  await expect(search).toHaveValue('@별');
  await expect(search).toHaveAttribute('data-stale-author-results', 'false');
  await expectWorks(['첫 작품', '둘째 작품']);
  await search.fill('@별빛');
  await expectWorks(['셋째 작품']);
  await page.goBack();
  const tag = basic.getByRole('button', { name: '#별빛' });
  await expect(tag).toBeVisible();
  await tag.click();
  await expect(search).toHaveValue('#별빛');
  await expectWorks(['첫 작품', '셋째 작품']);
  await page.goBack();
  await expect(author).toBeVisible();
  await page.goBack();
  await expect(search).toHaveValue('@별');
  await expect(platform).toHaveText('네이버 시리즈');
  await expect(page.getByRole('button', { name: '#별빛 제거' })).toBeVisible();
  await expectWorks(['첫 작품', '셋째 작품']);
  await page.goForward();
  await tag.click();
  await page.reload();
  await page.getByRole('button', { name: '검색', exact: true }).click();
  await expect(search).toHaveValue('#별빛');
  await expectWorks(['첫 작품', '셋째 작품']);

  const suggestions = page.getByRole('group', { name: '작가 자동완성' });
  await search.fill('@ㅁ');
  await expect(suggestions.getByRole('button', { name: '@목마 1권' })).toBeVisible();
  await expectWorks(['첫 번째 모험']);
  await search.fill('@ㅁㅁ');
  await expectWorks(['첫 번째 모험']);
  await search.fill('@목');
  await expect(suggestions.getByRole('button')).toHaveText(['@목마 1권', '@푸른목마 1권']);
  await expectWorks(['첫 번째 모험', '두 번째 모험']);
  await suggestions.getByRole('button', { name: '@목마 1권' }).click();
  await expect(search).toHaveValue('@목마');
  await expect(suggestions).toHaveCount(0);
  await expectWorks(['첫 번째 모험']);
});

test('book detail loads the catalog thumbnail directly and retries a denied original once', async ({ page }) => {
  const direct = 'https://comicthumb-phinf.pstatic.net/detail-cover.png?type=w160';
  const denied = 'https://dn-img-page.kakao.com/detail-denied.png';
  const image = { path: 'public/icon-192.png', contentType: 'image/png' };
  await page.route(direct, async route => {
    expect((await route.request().allHeaders()).referer).toBeUndefined();
    await route.fulfill(image);
  });
  await page.route(denied, route => route.fulfill({ status: 403 }));
  await page.route('**/catalog/discovery.v1.json', route => route.fulfill({ json: {
    schemaVersion: 1, generation: 'detail-cover', genres: [], tags: [],
    books: [
      ['detail-direct', '원본 표지 도서', direct, [['series', 'https://example.test/direct']], null, [], 10, null],
      ['detail-denied', '차단된 표지 도서', denied, [['kakao', 'https://example.test/denied']], null, [], 1, null],
    ],
  } }));
  const originals: string[] = [];
  const proxyCalls: string[] = [];
  await page.route('**/api/book-cover/source', route => {
    const body = route.request().postDataJSON();
    if (body.temporary) {
      originals.push(body.url);
      return route.fulfill({ ...image, path: 'public/icon-512.png' });
    }
    proxyCalls.push(body.url);
    return route.fulfill(image);
  });

  await page.goto('/#mypage/discover');
  const catalogCover = page.getByRole('link', { name: '원본 표지 도서', exact: true });
  await expect(catalogCover.locator('img')).toHaveAttribute('src', direct);
  await catalogCover.click();
  const detailCover = page.getByRole('region', { name: '도서 기본정보' }).locator('img');
  await expect(detailCover).toHaveAttribute('src', direct);
  await expect.poll(() => detailCover.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  expect(proxyCalls).toEqual([]);
  expect(originals).toEqual([]);
  const full = page.getByRole('dialog', { name: '원본 표지 도서 표지 크게 보기' });
  for (let count = 1; count <= 2; count++) {
    await detailCover.click();
    await expect.poll(() => full.locator('img').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(512);
    expect(originals).toEqual(Array(count).fill(direct.split('?')[0]));
    const blob = await full.locator('img').getAttribute('src');
    await page.mouse.click(4, 100);
    await expect(full).toBeHidden();
    await expect.poll(() => page.evaluate(url => fetch(url).then(() => true, () => false), blob!)).toBe(false);
  }

  await page.getByRole('button', { name: '도서 목록으로 돌아가기' }).click();
  await page.getByRole('link', { name: '차단된 표지 도서', exact: true }).click();
  await expect(detailCover).toHaveAttribute('src', /^blob:/);
  await expect.poll(() => detailCover.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  await page.setViewportSize({ width: 390, height: 844 });
  const zoom = page.getByRole('button', { name: '차단된 표지 도서 표지 확대' });
  const dialog = page.getByRole('dialog', { name: '차단된 표지 도서 표지 크게 보기' });
  const fallbackSrc = await detailCover.getAttribute('src');
  await zoom.click();
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('img')).toHaveAttribute('src', fallbackSrc!);
  await page.goBack();
  await expect(dialog).toBeHidden();
  await expect(zoom).toBeVisible();
  await zoom.click();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await zoom.click();
  await dialog.getByRole('button', { name: '표지 닫기' }).click();
  await expect(dialog).toBeHidden();
  expect(proxyCalls).toEqual([denied]);
});

test('home keeps a saved recommendation in place until leaving My Page', async ({ page }) => {
  await page.addInitScript(() => {
    const owner = encodeURIComponent('guest:header-test|library:local');
    const book = { id: 'saved-regression', title: '담은 회귀 도서', coverUrl: null, platforms: [], genre: null,
      tags: ['회귀'], popularity: 8_000, sourceCount: null };
    localStorage.setItem(`reader_wishlist_v1:${owner}:${book.id}`, JSON.stringify({ book, addedAt: Date.now() }));
  });
  let catalogRequests = 0;
  await page.route('**/catalog/discovery.v1.json', route => {
    catalogRequests += 1;
    return route.fulfill({ json: {
      schemaVersion: 1, generation: 'home-recommendations', genres: [], tags: ['회귀', '회귀물'],
      books: [
        ['saved-regression', '담은 회귀 도서', null, [['series', 'https://example.test/recommend/saved']], null, [0], 8_000, null],
        ['recommended-regression', '추천 회귀 도서', null, [['kakao', 'https://example.test/recommend/next']], null, [1], 5_000, null],
        ['another-regression', '다른 회귀 도서', null, [['series', 'https://example.test/recommend/other']], null, [0], 4_800, null],
        ['low-regression', '낮은 인기 회귀 도서', null, [['series', 'https://example.test/recommend/low']], null, [0], 4_000, null],
      ],
    } });
  });
  await page.goto('/#mypage/overview');
  const main = page.getByRole('main');
  await expect(main.getByRole('heading', { level: 2 }).filter({ hasText: /^(위시리스트|평점을 남긴 도서|추천 도서|이 기기에서 읽은 책)$/ }))
    .toHaveText(['위시리스트', '추천 도서', '평점을 남긴 도서', '이 기기에서 읽은 책']);
  const row = page.getByRole('list', { name: '추천 도서 가로 목록' });
  const cards = row.getByRole('link');
  await expect(cards).toHaveCount(2);
  const cardLinks = () => cards.evaluateAll(links => links.map(link => link.getAttribute('href')));
  const originalOrder = await cardLinks();
  const showAll = page.getByRole('button', { name: '추천 도서 전체 보기' });
  await showAll.click();
  await expect(page).toHaveURL(/#mypage\/recommendations$/);
  const full = page.getByRole('region', { name: '추천 도서 목록' });
  await expect(full.getByRole('link')).toHaveCount(2);
  expect(await full.getByRole('link').evaluateAll(links => links.map(link => link.getAttribute('href')))).toEqual(originalOrder);
  const sort = page.getByRole('combobox', { name: '추천 도서 정렬' });
  await sort.selectOption('popular');
  await expect(full.getByRole('link').first()).toHaveAccessibleName('추천 회귀 도서');
  await sort.selectOption('recommended');
  await page.getByRole('button', { name: '홈으로 돌아가기' }).click();
  await expect(page).toHaveURL(/#mypage\/overview$/);
  await row.getByRole('link', { name: '추천 회귀 도서', exact: true }).click();
  await expect(page).toHaveURL(/#mypage\/book\/recommended-regression$/);
  const menu = page.getByRole('navigation', { name: '마이페이지 하단 메뉴', exact: true });
  await menu.getByRole('button', { name: '홈', exact: true }).click();
  await showAll.click();
  await full.getByRole('button', { name: '추천 회귀 도서 위시리스트 추가', exact: true }).click();
  await expect(full.getByRole('button', { name: '추천 회귀 도서 위시리스트 제거', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: '홈으로 돌아가기' }).click();
  await expect(page.getByRole('list', { name: '위시리스트 가로 목록' }).getByRole('link', { name: '추천 회귀 도서', exact: true })).toBeVisible();
  await expect(cards).toHaveCount(2);
  expect(await cardLinks()).toEqual(originalOrder);
  await page.getByRole('button', { name: '서재', exact: true }).click();
  await expect(page.getByRole('heading', { name: '서재', exact: true })).toBeVisible();
  await page.evaluate(() => { window.location.hash = '#mypage/overview'; });
  await expect(cards).toHaveCount(1);
  await expect(cards.first()).toHaveAccessibleName('다른 회귀 도서');
  expect(catalogRequests).toBe(1);
  await page.reload();
  await expect(cards).toHaveCount(1);
  await expect(cards.first()).toHaveAccessibleName('다른 회귀 도서');

  const settings = page.getByRole('button', { name: '마이페이지 설정', exact: true });
  const toggle = page.getByRole('checkbox', { name: '추천 도서 보기', exact: true });
  await page.getByRole('button', { name: '계정 정보' }).click();
  await settings.click();
  await expect(toggle).toBeChecked();
  await toggle.uncheck();
  await menu.getByRole('button', { name: '홈', exact: true }).click();
  await expect(row).toHaveCount(0);
  await page.reload();
  await page.getByRole('button', { name: '계정 정보' }).click();
  await settings.click();
  await expect(toggle).not.toBeChecked();
  await toggle.check();
  await menu.getByRole('button', { name: '홈', exact: true }).click();
  await expect(cards.first()).toHaveAccessibleName('다른 회귀 도서');
});

test('discovery keeps linked books first and upgrades a saved AI-only title on the next release', async ({ page }) => {
  let upgraded = false;
  await page.route('**/catalog/discovery.v1.json', route => route.fulfill({ json: {
    schemaVersion: 1, generation: upgraded ? 'linked' : 'ai', genres: [], tags: [],
    tagSlots: {
      version: 'ai-only', searchRulesVersion: 2, slots: [['무대', 1, true]],
      values: [[0, '추리물', [], []]],
    },
    books: [
      ['first', '가나다', null, upgraded ? [['general', 'https://example.test/1']] : [], null, [], null, null],
      ['last', '하늘', null, [['general', 'https://example.test/2']], null, [], null, null],
    ],
    aiSlots: [[], [0]], aiSecondary: [[0], null],
  } }));
  await page.goto('/#mypage/discover');
  const articles = page.getByRole('region', { name: '도서 목록', exact: true }).locator('article');
  const sort = page.getByRole('combobox', { name: '도서 정렬' });
  for (const value of ['popular', 'views', 'title']) {
    await sort.selectOption(value);
    await expect(articles.first()).toContainText('하늘');
  }
  await expect(articles.last()).toContainText('일반도서');
  await expect(articles.last()).toContainText('추리물');
  await page.getByRole('button', { name: '가나다 위시리스트 추가' }).click();
  await expect(page.getByRole('button', { name: '가나다 위시리스트 제거' })).toBeVisible();
  upgraded = true;
  await page.reload();
  await expect(articles.first()).toContainText('가나다');
  await expect(page.getByRole('button', { name: '가나다 위시리스트 제거' })).toBeVisible();
  await articles.first().getByRole('link').click();
  await expect(page.getByRole('link', { name: '일반도서' })).toHaveAttribute('href', 'https://example.test/1');
});

test('mobile book detail scrolls related covers and opens a material match from the same catalog', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  let catalogRequests = 0;
  const openedReviews = new Set<string>();
  await page.route('**/catalog/discovery.v1.json', route => {
    catalogRequests += 1;
    return route.fulfill({ json: {
      schemaVersion: 1, generation: 'related-books', genres: [], tags: ['모험'],
      tagSlots: {
        version: 'detail-recommendations', searchRulesVersion: 2,
        slots: [['무대', 1, true], ['분위기', 1, true], ['소재', 2, true]],
        values: [[0, '모험', [], []], [1, '긴장감', [], []], [2, '크툴루', [], []], [2, '시스템', [], []]],
      },
      books: Array.from({ length: 18 }, (_, i) => [
        `related-${i}`, `모험 도서 ${i}`, null,
        [['series', `https://example.test/related/${i}`], ['kakao', `https://example.test/kakao/related/${i}`]],
        null, [0], 100 - i, null,
      ]),
      details: Array.from({ length: 18 }, (_, i) => [i < 2 ? '모험가' : null, null]),
      aiSecondary: [[3], ...Array(17).fill(null)],
      aiSlots: [[0, 1, 2], ...Array.from({ length: 13 }, () => [0, 1]), [2], [2], [3], [3]],
    } });
  });
  await page.route('**/api/book-reviews?*', route => {
    const workId = new URL(route.request().url()).searchParams.get('workId');
    if (workId) openedReviews.add(workId);
    return route.fulfill({ json: { reviews: [], ratingCount: 0, average: null } });
  });

  await page.goto('/#mypage/book/related-0');
  const title = page.getByRole('heading', { name: '모험 도서 0', exact: true });
  const pinned = page.getByRole('button', { name: '모험 도서 0 맨 위로 이동' });
  await expect(title).toBeVisible();
  await expect(pinned).toBeHidden();
  await title.evaluate(node => window.scrollBy(0, node.getBoundingClientRect().bottom + 8));
  await expect(pinned).toBeVisible();
  await expect(pinned).toContainText('모험가');
  await expect(pinned).toContainText('네이버 시리즈');
  await expect(pinned).not.toContainText('카카오페이지');
  await expect(pinned).toContainText('#크툴루');
  const header = page.getByRole('heading', { name: '상세정보', exact: true });
  const headerBox = await header.boundingBox();
  expect((await pinned.boundingBox())!.y).toBeGreaterThan(headerBox!.y + headerBox!.height);
  await pinned.click();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
  await expect(pinned).toBeHidden();
  const more = page.getByRole('button', { name: '태그 1개 더보기' });
  const secondary = page.getByRole('button', { name: '#시스템', exact: true });
  await expect(more).toBeVisible();
  await expect(secondary).toHaveCount(0);
  await more.click();
  await expect(secondary).toBeVisible();
  await expect(page.getByText('추가 요소', { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: '태그 접기' }).click();
  await expect(secondary).toHaveCount(0);
  const sources = page.getByRole('list', { name: '플랫폼 출처' });
  const seriesSource = sources.getByRole('link', { name: '네이버 시리즈' });
  const kakaoSource = sources.getByRole('link', { name: '카카오페이지' });
  await expect(seriesSource).toBeVisible();
  await expect(kakaoSource).toBeVisible();
  const [seriesBox, kakaoBox] = await Promise.all([seriesSource.boundingBox(), kakaoSource.boundingBox()]);
  expect(kakaoBox!.y).toBe(seriesBox!.y);
  expect(kakaoBox!.x).toBeGreaterThan(seriesBox!.x);
  const row = page.getByRole('list', { name: '연관 도서 가로 목록' });
  await expect(row.getByRole('link')).toHaveCount(12);
  await expect(row.getByRole('link', { name: '모험 도서 0' })).toHaveCount(0);
  const materialRow = page.getByRole('list', { name: '크툴루, 시스템 소재 작품 가로 목록' });
  await expect(page.locator('[data-dashboard-book-row]')).toHaveCount(3);
  const rows = page.locator('[data-dashboard-book-row]');
  await expect(rows.nth(0)).toHaveAccessibleName('모험가 작가의 도서 가로 목록');
  await expect(rows.nth(1)).toHaveAccessibleName('연관 도서 가로 목록');
  await expect(rows.nth(2)).toHaveAccessibleName('크툴루, 시스템 소재 작품 가로 목록');
  await expect(materialRow.getByRole('link')).toHaveCount(4);
  for (const suffix of [14, 15, 16, 17]) {
    await expect(materialRow.getByRole('link', { name: `모험 도서 ${suffix}`, exact: true })).toBeVisible();
    await expect(row.getByRole('link', { name: `모험 도서 ${suffix}`, exact: true })).toHaveCount(0);
  }
  expect(await row.evaluate(list => list.scrollWidth > list.clientWidth)).toBe(true);
  await row.scrollIntoViewIfNeeded();
  const box = (await row.boundingBox())!;
  await page.mouse.move(box.x + box.width - 20, box.y + 25);
  await page.mouse.down();
  await page.mouse.move(box.x + 25, box.y + 25, { steps: 8 });
  await page.mouse.up();
  await expect.poll(() => row.evaluate(list => list.scrollLeft)).toBeGreaterThan(0);
  await expect(page).toHaveURL(/#mypage\/book\/related-0$/);
  await expect.poll(() => [...openedReviews]).toEqual(['related-0']);

  await materialRow.getByRole('link', { name: '모험 도서 16', exact: true }).click();
  await expect(page.getByRole('region', { name: '도서 기본정보' }).getByRole('heading', { name: '모험 도서 16' })).toBeVisible();
  await expect.poll(() => [...openedReviews]).toEqual(['related-0', 'related-16']);
  await page.getByRole('button', { name: '도서 목록으로 돌아가기' }).click();
  await expect(page).toHaveURL(/#mypage\/book\/related-0$/);
  expect(catalogRequests).toBe(1);
});

test('a deep-linked book prepares catalog search only when the list opens', async ({ page }) => {
  await page.route('**/catalog/discovery.v1.json', route => route.fulfill({ json: {
    schemaVersion: 1, generation: 'catalog-preparation-test', genres: ['판타지'], tags: ['모험'],
    books: [
      ['canonical', '대표 도서', null, [['series', 'https://example.test/1']], 0, [0], 100, 12_000],
      ['other-title', '탐색용 별칭 제목', null, [['series', 'https://example.test/1']], 0, [0], 90, null],
    ],
  } }));
  await page.addInitScript(() => {
    const lower = String.prototype.toLocaleLowerCase;
    String.prototype.toLocaleLowerCase = function (...args) {
      if (String(this) === '탐색용 별칭 제목') {
        performance.mark('alias-search-prepared');
      }
      return lower.apply(this, args);
    };
  });
  const preparations = () => page.evaluate(() => performance.getEntriesByName('alias-search-prepared').length);
  await page.goto('/?mypagePerf=1#mypage/book/other-title');
  await expect(page.getByRole('region', { name: '도서 기본정보' }).getByRole('heading', { name: '대표 도서' })).toBeVisible();
  expect(await preparations()).toBe(0);
  const openList = async () => {
    await page.getByRole('button', { name: '검색', exact: true }).click();
    const search = page.getByRole('textbox', { name: '도서 제목, 작가 또는 태그 검색' });
    await expect(search).toBeVisible();
    await search.fill('별칭 제목');
    const book = page.getByRole('link', { name: '대표 도서', exact: true });
    await expect(book).toBeVisible();
    await expect(book).toContainText('1.2만 조회·다운로드');
    await search.press('Escape');
  };
  await page.getByRole('button', { name: '도서 목록으로 돌아가기' }).click();
  await openList();
  expect(await preparations()).toBe(1);
  const phases = await page.evaluate(() => performance.getEntriesByType('measure').map(({ name }) => name));
  expect(phases).toEqual(expect.arrayContaining(
    ['json', 'validation', 'grouping', 'search', 'sort', 'filter', 'first-rows'].map((phase) => `mypage:catalog:${phase}`),
  ));
  await page.getByRole('button', { name: '서재', exact: true }).click();
  await expect(page.getByRole('heading', { name: '서재', exact: true })).toBeVisible();
  await page.evaluate(() => { window.location.hash = '#mypage/discover'; });
  await openList();
  expect(await preparations()).toBe(1);
});

test('My Page keeps desktop shortcuts and bottom navigation pinned while scrolling', async ({ page }) => {
  await page.setViewportSize({ width: 768, height: 700 });
  await page.goto('/#mypage/discover');
  const back = page.getByRole('button', { name: '서재' });
  const menu = page.getByRole('navigation', { name: '마이페이지 하단 메뉴' });
  const shortcuts = page.getByRole('group', { name: '서재 바로가기' });
  await expect(shortcuts.getByRole('button')).toHaveCount(3);
  await shortcuts.getByRole('button', { name: '계정 정보' }).click();
  await page.getByRole('button', { name: 'Google 계정으로 로그인' }).click();
  const login = page.getByRole('dialog', { name: '개인정보 처리방침' });
  await expect(login.getByRole('button', { name: 'Google 계정으로 로그인' })).toBeVisible();
  await login.getByRole('button', { name: '취소', exact: true }).click();
  await expect(login).toBeHidden();
  await expect(shortcuts.getByRole('button', { name: '오프라인 도서' })).toBeVisible();
  await expect(shortcuts.getByRole('button', { name: '사이트 설정' })).toBeVisible();
  await expect(shortcuts).toHaveClass(/shelf-mobile-header-pill/);
  const header = page.locator('[data-shelf-top-dock]');
  const catalog = menu.getByRole('button', { name: '도서', exact: true });
  await expect(menu.getByRole('button', { name: '검색' })).toHaveAttribute('aria-current', 'page');
  await expect(menu.getByRole('button')).toHaveText(['서재', '홈', '피드', '검색', '내 정보']);
  const firstBook = page.getByRole('link', { name: '테스트 도서 0', exact: true });
  await expect(firstBook).toBeVisible();
  await expect(firstBook.locator('[data-generated-book-cover-title]')).toHaveText('테스트 도서 0');
  const actualCover = page.getByRole('link', { name: '테스트 도서 1', exact: true });
  await expect.poll(() => actualCover.locator('img').evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
  await expect(actualCover.locator('[data-generated-book-cover]')).toHaveCount(0);
  const missingCover = page.getByRole('link', { name: '테스트 도서 2', exact: true });
  await expect(missingCover.locator('[data-generated-book-cover-title]')).toHaveText('테스트 도서 2');
  for (const width of [640, 768, 1280]) {
    await page.setViewportSize({ width, height: 700 });
    await page.evaluate(() => window.scrollTo(0, 0));
    const menuColor = await shortcuts.evaluate(group => getComputedStyle(group).color);
    await expect(shortcuts.getByRole('button', { name: '오프라인 도서' })).toHaveCSS('color', menuColor);
    await expect(shortcuts.getByRole('button', { name: '사이트 설정' })).toHaveCSS('color', menuColor);
    await expect(firstBook.locator('..')).toHaveCSS('padding-top', '0px');
    expect((await firstBook.boundingBox())!.width).toBeLessThan(width / 2);
    await expect.poll(async () => {
      const box = (await menu.boundingBox())!;
      return box.y + box.height;
    }).toBe(688);
    const top = await header.boundingBox();
    const bottom = await menu.boundingBox();
    await page.evaluate(() => window.scrollTo(0, 400));
    await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(0);
    expect(await header.boundingBox()).toEqual(top);
    expect(await menu.boundingBox()).toEqual(bottom);
    await page.evaluate(() => window.scrollTo(0, 0));
  }

  await firstBook.click();
  await expect(page.getByRole('heading', { name: '상세정보', exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: '도서 기본정보' }).locator('[data-generated-book-cover-title]')).toHaveText('테스트 도서 0');
  await expect(page.getByText('테스트 평가 19')).toBeAttached();
  await page.setViewportSize({ width: 640, height: 700 });
  await page.evaluate(() => window.scrollTo(0, 500));
  await expect(header).toBeInViewport();
  await expect(menu).toBeInViewport();
  await page.getByRole('button', { name: '도서 목록으로 돌아가기' }).click();
  await expect(page).toHaveURL(/#mypage\/discover$/);
  await expect(firstBook).toBeVisible();
  // A person scrolls after returning. URL changes can precede list layout on
  // WebKit; an immediate script scroll against the outgoing detail is not input.
  await page.mouse.move(320, 520);
  await page.mouse.wheel(0, 500);
  await expect(header).toBeInViewport();
  await expect(menu).toBeInViewport();
  const collection = menu.getByRole('button', { name: '내 정보' });
  const collectionTabs = page.getByRole('navigation', { name: '보관 메뉴', exact: true });
  await collection.click();
  await page.getByRole('navigation', { name: '내 정보 메뉴' }).getByRole('button', { name: '읽은 책' }).click();
  await expect(page).toHaveURL(/#mypage\/read$/);
  await expect(collection).toHaveAttribute('aria-current', 'page');
  await expect(collectionTabs.getByRole('button')).toHaveText(['읽은 책', '위시리스트', '내 평가', '숨긴 도서']);
  await collectionTabs.getByRole('button', { name: '위시리스트' }).click();
  const savedBook = page.getByRole('link', { name: '관심 도서 19', exact: true });
  await expect(savedBook).toBeAttached();
  expect((await savedBook.boundingBox())!.width).toBeLessThan(320);
  await page.evaluate(() => window.scrollTo(0, 500));
  await expect(header).toBeInViewport();
  await expect(menu).toBeInViewport();
  await expect(collection).toHaveAttribute('aria-current', 'page');
  await expect(collectionTabs.getByRole('button', { name: '위시리스트' })).toHaveAttribute('aria-current', 'page');
  await shortcuts.getByRole('button', { name: '계정 정보' }).click();
  await page.getByRole('button', { name: '마이페이지 설정' }).click();
  await expect(page).toHaveURL(/#mypage\/sharing$/);
  await catalog.click();
  const search = page.getByRole('textbox', { name: '도서 제목, 작가 또는 태그 검색' });
  await expect(firstBook).toBeVisible();
  const match = page.getByRole('link', { name: '테스트 도서 72', exact: true });
  await expect(match).toHaveCount(0);
  await page.getByRole('button', { name: '검색', exact: true }).click();
  await search.fill('테스트 도서 72');
  await expect(match).toBeVisible();
  await expect(firstBook).toHaveCount(0);
  await search.press('Escape');
  await expect(search).toBeHidden();
  await assertDashboardCovers(page, menu.getByRole('button', { name: '홈', exact: true }));
  await back.click();
  await expect(page.getByRole('heading', { name: '서재', exact: true })).toBeVisible();
  await page.goto('/#mypage/book/menu-test-0/review');
  const reviewEditor = page.getByRole('region', { name: '내 평가', exact: true });
  await expect(reviewEditor).toBeFocused();
  await expect(reviewEditor).toBeInViewport();
  await assertDivider(page.getByRole('region', { name: '다른 독자의 평가' }).getByRole('listitem').first());
  const storefronts = page.getByRole('list', { name: '플랫폼 출처' }).getByRole('listitem');
  for (const width of [393, 1280]) {
    await page.setViewportSize({ width, height: 700 });
    await expect(storefronts.first()).toHaveCSS('border-inline-start-width', '0px');
    await expect(storefronts.nth(1)).toHaveCSS('border-inline-start-width', '1px');
  }
  await assertOtherDividerLists(page, menu);
  await page.goto('/#mypage/book/menu-test-0');
  const metrics = page.getByRole('region', { name: '내 독서 기록' }).locator('dl');
  for (const width of [393, 1280]) {
    await page.setViewportSize({ width, height: 700 });
    await expect(metrics.getByText('읽은 시간')).toBeVisible();
    const layout = await metrics.evaluate(list => {
      const [duration, progress] = [...list.children].map(item => item.getBoundingClientRect());
      return { sameRow: duration.top === progress.top, gap: progress.left - duration.right };
    });
    expect(layout.sameRow).toBe(true);
    expect(layout.gap).toBeLessThan(64);
  }
  const publicBooks = [0, 1].map(index => ({ workId: `public-${index}`, title: `공개 도서 ${index}`, coverUrl: null }));
  await page.route('**/api/mypage?view=profile&code=*', route => {
    const params = new URL(route.request().url()).searchParams;
    const highest = params.get('reviewSort') === 'rating-desc';
    const more = params.get('cursor') === 'next-review-page';
    const reviews = publicBooks.map((item, index) => ({ ...item, rating: index + 3, comment: '' }));
    return route.fulfill({ json: {
      identity: { code: '00000001', nickname: '독자' }, visibility: { wishlist: true, reviews: true },
      wishlist: params.has('section') ? undefined : publicBooks,
      reviews: more ? [reviews[0], { ...reviews[0], workId: 'public-more', title: '추가 공개 도서', rating: highest ? 1 : 5 }]
        : highest ? [...reviews].reverse() : reviews,
      next: { reviews: more ? null : 'next-review-page' },
    } });
  });
  await page.goto('/people/00000001');
  for (const name of ['위시리스트', '별점 및 평가']) {
    await assertDivider(page.getByRole('region', { name }).getByRole('listitem').first());
  }
  const publicReviews = page.getByRole('region', { name: '별점 및 평가' });
  await publicReviews.getByRole('combobox', { name: '공개 평가 정렬' }).selectOption('rating-desc');
  await expect(publicReviews.getByRole('heading', { level: 3 })).toHaveText(['공개 도서 1', '공개 도서 0']);
  const nextReviews = page.waitForRequest(request => {
    const params = new URL(request.url()).searchParams;
    return params.get('view') === 'profile' && params.get('pagination') === 'cursor'
      && params.get('cursor') === 'next-review-page' && params.get('reviewSort') === 'rating-desc';
  });
  await publicReviews.getByRole('button', { name: '더 보기' }).click();
  await nextReviews;
  await expect(publicReviews.getByRole('heading', { level: 3 })).toHaveText(['공개 도서 1', '공개 도서 0', '추가 공개 도서']);
  await expect(page.getByRole('region', { name: '위시리스트' }).getByRole('listitem')).toHaveCount(2);
  const initialAfterReload = page.waitForRequest(request => {
    const params = new URL(request.url()).searchParams;
    return params.get('view') === 'profile' && !params.has('section');
  });
  await page.reload();
  expect(new URL((await initialAfterReload).url()).searchParams.get('reviewSort')).toBe('rating-desc');
  await expect(publicReviews.getByRole('combobox', { name: '공개 평가 정렬' })).toHaveValue('rating-desc');
  await expect(publicReviews.getByRole('heading', { level: 3 })).toHaveText(['공개 도서 1', '공개 도서 0']);
});

for (const responseOrder of ['refresh-first', 'sort-first'] as const) {
  test(`public profile focus refresh survives sort and pagination (${responseOrder})`, async ({ page }) => {
    let releaseRefresh!: () => void;
    let releaseSort!: () => void;
    const refreshGate = new Promise<void>(resolve => { releaseRefresh = resolve; });
    const sortGate = new Promise<void>(resolve => { releaseSort = resolve; });
    let refreshing = false;
    let fullRequests = 0;
    let sectionRequests = 0;
    const book = (workId: string, title: string) => ({ workId, title, coverUrl: null });
    await page.route('**/api/mypage?view=profile&code=*', async route => {
      const params = new URL(route.request().url()).searchParams;
      if (refreshing && params.has('section')) sectionRequests++;
      if (refreshing && !params.has('section')) fullRequests++;
      const initial = !refreshing;
      const sorted = params.get('reviewSort') === 'rating-desc';
      if (!initial) await (sorted ? sortGate : refreshGate);
      await route.fulfill({ json: {
        identity: { code: '00000001', nickname: '독자' }, visibility: { wishlist: true, reviews: true },
        wishlist: [book(initial ? 'removed' : 'kept', initial ? '삭제된 위시' : '새 위시')],
        reviews: [{ ...book(sorted ? 'sorted' : 'recent', sorted ? '정렬된 평가' : '최근 평가'), rating: 4, comment: '' }],
        next: { wishlist: 30, reviews: null },
      } });
    });
    await page.goto('/people/00000001');
    const wishlist = page.getByRole('region', { name: '위시리스트' });
    const reviews = page.getByRole('region', { name: '별점 및 평가' });
    await expect(wishlist.getByRole('heading', { name: '삭제된 위시', exact: true })).toBeVisible();
    refreshing = true;
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect.poll(() => fullRequests).toBe(1);
    await expect(wishlist.getByRole('button', { name: '더 보기' })).toBeDisabled();
    await reviews.getByRole('combobox', { name: '공개 평가 정렬' }).selectOption('rating-desc');
    await expect.poll(() => fullRequests).toBe(2);
    expect(sectionRequests).toBe(0);

    const firstSorted = responseOrder === 'sort-first';
    const firstResponse = page.waitForResponse(response => {
      const params = new URL(response.url()).searchParams;
      return params.get('view') === 'profile' && (params.get('reviewSort') === 'rating-desc') === firstSorted;
    });
    if (firstSorted) releaseSort(); else releaseRefresh();
    await firstResponse;
    if (firstSorted) {
      await expect(reviews.getByRole('heading', { name: '정렬된 평가', exact: true })).toBeVisible();
      await expect(wishlist.getByRole('heading', { name: '새 위시', exact: true })).toBeVisible();
    }
    const secondResponse = page.waitForResponse(response => {
      const params = new URL(response.url()).searchParams;
      return params.get('view') === 'profile' && (params.get('reviewSort') === 'rating-desc') !== firstSorted;
    });
    if (firstSorted) releaseRefresh(); else releaseSort();
    await secondResponse;
    await expect(reviews.getByRole('heading', { name: '정렬된 평가', exact: true })).toBeVisible();
    await expect(wishlist.getByRole('heading', { name: '새 위시', exact: true })).toBeVisible();
    await expect(wishlist.getByRole('heading', { name: '삭제된 위시', exact: true })).toHaveCount(0);
  });
}

test('My Page keeps all five labels across viewport sizes visible and opens its grouped tabs', async ({ page }) => {
  for (const width of [320, 393, 1280]) {
    await page.setViewportSize({ width, height: 700 });
    await page.goto('/#mypage/discover');
    // The Next.js development indicator occupies the footer's leftmost tap target.
    await page.addStyleTag({ content: 'nextjs-portal { display: none; }' });
    const header = page.locator('[data-shelf-top-dock]');
    const title = header.getByRole('heading');
    const desktopMenu = page.getByRole('navigation', { name: '마이페이지 메뉴', includeHidden: true });
    const footer = page.getByRole('navigation', { name: '마이페이지 하단 메뉴' });
    const buttons = footer.getByRole('button');
    await expect(title).toBeInViewport();
    await expect(header.getByRole('group', { name: '서재 바로가기' }).getByRole('button')).toHaveCount(3);
    await expect(header.getByRole('button', { name: '계정 정보' })).toBeVisible();
    await expect(desktopMenu).toBeHidden();
    await expect(page.getByRole('link', { name: '테스트 도서 0', exact: true })).toBeVisible();
    await expect(buttons).toHaveText(['서재', '홈', '피드', '검색', '내 정보']);
    const layout = await footer.evaluate(nav => ({
      width: nav.clientWidth,
      scrollWidth: nav.scrollWidth,
      columns: Array.from(nav.children, child => child.getBoundingClientRect().width),
      padding: parseFloat(getComputedStyle(nav).paddingLeft) + parseFloat(getComputedStyle(nav).paddingRight),
    }));
    expect(layout.width).toBeGreaterThan(Math.min(width, 384) * 0.9);
    expect(layout.scrollWidth).toBe(layout.width);
    expect(layout.columns).toHaveLength(5);
    for (const column of layout.columns) expect(Math.abs(column - (layout.width - layout.padding) / 5)).toBeLessThan(1);
    const footerBox = (await footer.boundingBox())!;
    expect(footerBox.y + footerBox.height).toBe(688);

    await page.evaluate(() => window.scrollTo(0, 400));
    await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(0);
    await expect(title).toBeInViewport();
    await expect(header.getByRole('group', { name: '서재 바로가기' }).getByRole('button')).toHaveCount(3);
    expect((await header.boundingBox())!.y).toBe(0);
    expect(await footer.boundingBox()).toEqual(footerBox);
    await title.getByRole('button', { name: '맨 위로 이동' }).click();
    await expect.poll(() => page.evaluate(() => scrollY)).toBe(0);
    await expect(page).toHaveURL(/#mypage\/discover$/);

    await footer.getByRole('button', { name: '내 정보' }).click();
    const personal = page.getByRole('navigation', { name: '내 정보 메뉴' });
    await expect(buttons).toHaveText(['서재', '홈', '피드', '도서', '내 정보']);
    await expect(personal.getByRole('button')).toHaveText(['독서 캘린더', '독서 통계', '책갈피와 주석', '읽은 책', '위시리스트', '내 평가', '숨긴 도서', '내 설정']);
    await personal.getByRole('button', { name: '읽은 책' }).click();
    await expect(page).toHaveURL(/#mypage\/read$/);
    const collectionTabs = page.getByRole('navigation', { name: '보관 메뉴', exact: true });
    await expect(collectionTabs.getByRole('button')).toHaveText(['읽은 책', '위시리스트', '내 평가', '숨긴 도서']);
    const saved = collectionTabs.getByRole('button', { name: '위시리스트' });
    await saved.click();
    await expect(page).toHaveURL(/#mypage\/wishlist$/);
    await expect(title).toHaveText('보관');
    await expect(personal).toHaveCount(0);
    await expect(saved).toHaveAttribute('aria-current', 'page');
    await expect(page.getByRole('region', { name: '도서 검색 및 필터' })).toHaveCount(0);
    const wishlistSort = page.getByRole('combobox', { name: '위시리스트 정렬' });
    const firstWishlistRow = page.getByRole('region', { name: '도서 목록', exact: true }).getByRole('link').first();
    await expect(wishlistSort).toHaveValue('saved');
    await expect(firstWishlistRow).toHaveAccessibleName('관심 도서 19');
    await wishlistSort.selectOption('title');
    await expect(firstWishlistRow).toHaveAccessibleName('관심 도서 0');
    await wishlistSort.selectOption('saved');
    await expect(title).toBeInViewport();
    const up = page.locator('footer').getByRole('button', { name: '위로', exact: true });
    await expect(up).toBeHidden();
    await saved.focus();
    await page.evaluate(() => window.scrollTo(0, 400));
    await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(0);
    await expect(title).toBeInViewport();
    await expect(collectionTabs).toHaveCSS('opacity', '0');
    await expect(saved).not.toBeFocused();
    await page.evaluate(() => window.scrollBy(0, -80));
    await expect(collectionTabs).toHaveCSS('opacity', '1');
    await expect.poll(async () => (await collectionTabs.boundingBox())!.y).toBeCloseTo((await header.boundingBox())!.height, 0);
    await expect(up).toBeInViewport();
    await up.click();
    await expect.poll(() => page.evaluate(() => scrollY)).toBe(0);
    await expect(up).toBeHidden();
    await page.goBack();
    await expect(page).toHaveURL(/#mypage\/records$/);
    await expect(title).toHaveText('내 정보');

    await expect(page.getByRole('region', { name: '일주일간 독서기록' }).getByRole('listitem')).toHaveCount(7);
    await page.getByRole('button', { name: '독서 캘린더', exact: true }).click();
    await expect(page).toHaveURL(/#mypage\/calendar$/);
    const recordTabs = page.getByRole('navigation', { name: '기록 메뉴', exact: true });
    await expect(recordTabs.getByRole('button')).toHaveText(['캘린더', '통계', '주석']);
    await expect(page.getByRole('region', { name: '독서 달력' })).toBeVisible();
    await recordTabs.getByRole('button', { name: '통계' }).click();
    await expect(page).toHaveURL(/#mypage\/statistics$/);
    await recordTabs.getByRole('button', { name: '주석' }).click();
    await expect(page).toHaveURL(/#mypage\/annotations$/);
    await expect(title).toHaveText('독서 기록');
    const backToRecords = header.getByRole('button', { name: '내 정보로 돌아가기' });
    await backToRecords.click();
    await expect(personal).toBeVisible();
    await personal.getByRole('button', { name: '내 설정' }).click();
    await expect(title).toHaveText('내 설정');
    await expect(page.getByRole('region', { name: '화면 설정' })).toBeVisible();
    await backToRecords.click();
    await expect(personal).toBeVisible();

    await footer.getByRole('button', { name: '홈' }).click();
    await footer.getByRole('button', { name: '피드' }).click();
    await expect(page).toHaveURL(/#mypage\/browse$/);
    const feedTabs = page.getByRole('navigation', { name: '피드 메뉴', exact: true });
    await expect(feedTabs.getByRole('button')).toHaveText(['평점을 남긴 도서', '위시리스트']);
    await expect(page.getByRole('heading', { name: '둘러보기', exact: true })).toHaveCount(0);
    const feedWishlist = feedTabs.getByRole('button', { name: '위시리스트' });
    await feedWishlist.click();
    await expect(feedWishlist).toHaveAttribute('aria-current', 'true');

    await page.goto('/#mypage/reviews');
    await expect(title).toHaveText('보관');
    await expect(personal).toHaveCount(0);
    await expect(collectionTabs.getByRole('button', { name: '내 평가' })).toHaveAttribute('aria-current', 'page');
    await expect(buttons).toHaveText(['서재', '홈', '피드', '도서', '내 정보']);
    await expect(page.getByText('내 평가는 로그인 후 이용할 수 있습니다.')).toBeVisible();
  }
});

async function assertDivider(row: Locator) {
  const geometry = await row.evaluate(item => {
    const line = getComputedStyle(item, '::after');
    const box = item.getBoundingClientRect();
    const left = parseFloat(line.left);
    const width = parseFloat(line.width);
    const scroll = item.closest<HTMLElement>('[aria-label="독서 기록 목록"]');
    const scrollLeft = scroll?.getBoundingClientRect().left ?? 0;
    const scrollRight = scroll ? scrollLeft + scroll.clientWidth : innerWidth;
    const canvas = document.createElement('canvas').getContext('2d')!;
    canvas.fillStyle = line.backgroundColor;
    canvas.fillRect(0, 0, 1, 1);
    return {
      left, right: parseFloat(line.right), width, rowWidth: box.width, height: parseFloat(line.height),
      alpha: canvas.getImageData(0, 0, 1, 1).data[3], background: getComputedStyle(item).backgroundColor,
      clipped: box.left + left < scrollLeft || box.left + left + width > scrollRight,
      lastLine: getComputedStyle(item.parentElement!.lastElementChild!, '::after').content,
    };
  });
  expect(geometry.left).toBeLessThan(0);
  expect(geometry.right).toBeLessThan(0);
  expect(geometry.left).toBeCloseTo(geometry.right, 0);
  expect(geometry.width).toBeGreaterThan(geometry.rowWidth);
  expect(geometry.width - geometry.rowWidth).toBeLessThan(12);
  expect(geometry.height).toBeGreaterThan(0);
  expect(geometry.alpha).toBeGreaterThan(0);
  expect(geometry.alpha).toBeLessThan(64);
  expect(geometry.background).toBe('rgba(0, 0, 0, 0)');
  expect(geometry.clipped).toBe(false);
  expect(geometry.lastLine).toBe('none');
}

async function assertOtherDividerLists(page: Page, menu: Locator) {
  await page.evaluate(async () => {
    const request = indexedDB.open('web-reader-db');
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const stats = 'reading-sessions-v11';
    const notes = 'annotations-v8';
    const tx = db.transaction([stats, notes], 'readwrite');
    const date = new Date();
    date.setHours(0, 0, 0, 0);
    const localDate = [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
    const durationMs = 120_000;
    for (let i = 0; i < 3; i++) {
      const startedAtClient = date.getTime() + i * durationMs;
      const bookId = `divider-${i}`;
      const ownerKey = 'guest:header-test|library:local';
      tx.objectStore(stats).put({
        ownerKey, sessionId: bookId, bookId, bookTitle: i === 0 ? 'menu-test-0' : bookId, schemaVersion: 1, deviceId: 'fixture',
        mode: 'screen', startedAtClient, endedAtClient: startedAtClient + durationMs, durationMs,
        startProgressPercent: 0, endProgressPercent: 5, timezoneOffsetMinutes: date.getTimezoneOffset(), localDate,
        completed: false, syncState: 'synced', retryCount: 0, nextAttemptAt: 0, lastErrorCode: null,
      });
      tx.objectStore(notes).put({
        ownerKey, id: bookId, bookId, type: 'highlight', sectionIndex: 0, rangeCfi: 'epubcfi(/6/2!/4/2,/1:1,/1:2)',
        quote: bookId, prefix: '', suffix: '', colorId: 'yellow', note: '', progressPercent: 50, chapter: '',
        createdAtClient: startedAtClient, updatedAtClient: startedAtClient, anchorState: 'active',
      });
    }
    await new Promise<void>((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error); });
    db.close();
  });
  await menu.getByRole('button', { name: '홈', exact: true }).click();
  await expect(page.locator('[aria-label="독서 기록 목록"] li')).toHaveCount(3);
  await assertDivider(page.locator('[aria-label="독서 기록 목록"] li').first());
  await menu.getByRole('button', { name: '내 정보' }).click();
  await expect(page.getByRole('region', { name: '일주일간 독서기록' }).getByText('0.1h', { exact: true })).toBeVisible();
  const records = page.getByRole('navigation', { name: '기록 메뉴', exact: true });
  for (const [navigation, tab, selector] of [
    [page.getByRole('navigation', { name: '내 정보 메뉴' }), '독서 캘린더', '[aria-label="독서 기록 목록"] li'],
    [records, '통계', '[data-reading-statistics-book]'],
    [records, '주석', '[data-library-annotation-item]'],
  ] as const) {
    await navigation.getByRole('button', { name: tab, exact: true }).click();
    const rows = page.locator(selector);
    await expect(rows).toHaveCount(3);
    await assertDivider(rows.first());
  }
}

async function assertDashboardCovers(page: Page, dashboard: Locator) {
  await page.route('**/api/mypage?*', route => route.fulfill({ json: { groups: [{
    reader: { code: '00000001', nickname: '독자' },
    books: [{ workId: 'sample', title: '비교 도서', coverUrl: null, rating: 5 }],
  }], next: null } }));
  await page.getByRole('button', { name: '피드', exact: true }).click();
  await expect(page.getByRole('navigation', { name: '피드 메뉴' })).toBeVisible();
  const coverSize = () => page.locator('[data-dashboard-book-row] a > div').first().evaluate(cover => {
    const { width, height } = cover.getBoundingClientRect();
    return { width, height };
  });
  await expect(page.getByRole('link', { name: '비교 도서' })).toBeVisible();
  const browse = await coverSize();
  await dashboard.click();
  await expect(page.locator('[data-dashboard-book-row] a').first()).toBeVisible();
  const compact = await coverSize();
  expect(compact.width).toBeGreaterThanOrEqual(browse.width);
  const title = await page.locator('[data-dashboard-book-row] a .strip-title').first().boundingBox();
  const art = await page.locator('[data-dashboard-book-row] a > div').first().boundingBox();
  expect(title!.y).toBeGreaterThanOrEqual(art!.y + art!.height);
  expect(compact.width / compact.height).toBeCloseTo(2 / 3, 2);
}

test('Back restores the expanded catalog list row with browser and mobile header navigation', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 720 });
  await page.goto('/#mypage/discover');
  const list = page.getByRole('region', { name: '도서 목록', exact: true });
  await expect(list.getByRole('link')).toHaveCount(60);
  await list.getByRole('link').last().scrollIntoViewIfNeeded();
  await expect(list.getByRole('link')).toHaveCount(75);
  const target = list.getByRole('link').nth(64);
  await target.evaluate(el => el.scrollIntoView({ block: 'center' }));
  const top = await target.evaluate(el => el.getBoundingClientRect().top);
  const expectedY = await page.evaluate(() => window.scrollY);
  expect(expectedY).toBeGreaterThan(1000);
  for (const browserBack of [true, false]) {
    await target.click();
    await expect(page.getByRole('region', { name: '도서 기본정보' })).toBeVisible();
    await expect.poll(() => page.evaluate(() => scrollY)).toBeLessThan(3);
    if (browserBack) await page.goBack();
    else await page.getByRole('button', { name: '도서 목록으로 돌아가기' }).click();
    await expect(list.getByRole('link')).toHaveCount(75);
    await expect.poll(async () => Math.abs((await target.evaluate(el => el.getBoundingClientRect().top)) - top)).toBeLessThan(3);
  }
});

test('recommendation redraw samples the existing pool, excludes saved books and shares the new draw with home', async ({ page }) => {
  const seedId = 'saved-seed-flow';
  await page.addInitScript(id => {
    const owner = encodeURIComponent('guest:header-test|library:local');
    const book = { id, title: '추천 기준 도서', coverUrl: null, platforms: [], genre: null, tags: ['회귀'], popularity: 8000, sourceCount: null };
    localStorage.setItem(`reader_wishlist_v1:${owner}:${id}`, JSON.stringify({ book, addedAt: Date.now() }));
  }, seedId);
  let reads = 0;
  await page.route('**/catalog/discovery.v1.json', route => {
    reads++;
    const row = (id: string, title: string) => [id, title, null, [['series', `https://example.test/recs/${id}`]], null, [0], 10000, null];
    return route.fulfill({ json: { schemaVersion: 1, generation: 'redraw', genres: [], tags: ['회귀'],
      books: [row(seedId, '추천 기준 도서'), ...Array.from({length: 90}, (_,i) => row(`candidate-${i}`, `후보 ${i}`))] } });
  });
  await page.goto('/#mypage/overview');
  const row = page.getByRole('list', { name: '추천 도서 가로 목록' });
  const ids = (scope: Locator) => scope.getByRole('link').evaluateAll(links => links.map(a => a.getAttribute('href')));
  await expect(row.getByRole('link')).toHaveCount(12);
  const first = await ids(row);
  const originalRow = await row.elementHandle();
  await page.getByRole('button', { name: '추천 도서 다시 뽑기' }).click();
  await expect.poll(async () => {
    const next = await ids(row);
    return next.length === 12 && next.some((id, i) => id !== first[i]);
  }).toBe(true);
  const second = await ids(row);
  expect(await originalRow!.evaluate(el => el.isConnected)).toBe(true);
  await page.getByRole('button', { name: '추천 도서 전체 보기' }).click();
  const full = page.getByRole('region', { name: '추천 도서 목록' });
  await expect(full.getByRole('link')).toHaveCount(50);
  expect((await ids(full)).slice(0, 12)).toEqual(second);
  const old = await ids(full);
  await full.getByRole('button', { name: /위시리스트 추가$/ }).first().click();
  // Inline saves freeze this draw until the user explicitly asks for a new one.
  expect(await ids(full)).toEqual(old);
  await page.evaluate(() => window.scrollTo(0, 1200));
  await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(900);
  const redraw = page.locator('footer').getByRole('button', { name: '추천 도서 다시 뽑기' });
  await expect(redraw).toBeInViewport();
  await redraw.click();
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(0);
  await expect.poll(() => ids(full)).not.toContain(old[0]);
  await expect(full.getByRole('link')).toHaveCount(50);
  const latest = await ids(full);
  expect(new Set(latest).size).toBe(50);
  expect(latest).not.toContain(`#mypage/book/${seedId}`);
  await page.getByRole('button', { name: '홈으로 돌아가기' }).click();
  await expect(row.getByRole('link')).toHaveCount(12);
  expect(await ids(row)).toEqual(latest.slice(0, 12));
  expect(reads).toBe(1);
});

test('recommendation redraw handles one eligible book and an exhausted pool', async ({ page }) => {
  await page.route('**/catalog/discovery.v1.json', route => route.fulfill({ json: {
    schemaVersion: 1, generation: 'shortlist', genres: [], tags: ['회귀'],
    books: [['saved-0', '관심 도서 0'], ['only', '유일한 후보']].map(([id, title]) =>
      [id, title, null, [['series', `https://example.test/one/${id}`]], null, [0], 10000, null]),
  } }));
  await page.goto('/#mypage/recommendations');
  const full = page.getByRole('region', { name: '추천 도서 목록' });
  await expect(full.getByRole('link')).toHaveCount(1);
  const draw = page.locator('footer').getByRole('button', { name: '추천 도서 다시 뽑기' });
  await expect(draw).toBeDisabled();
  await full.getByRole('button', { name: /위시리스트 추가$/ }).click();
  await expect(draw).toBeEnabled();
  await draw.click();
  await expect(page.getByText('추천 도서가 아직 없습니다.')).toBeVisible();
  await expect(page.getByRole('button', { name: '추천 도서 다시 뽑기' })).toHaveCount(0);
});

async function dragSelectedFilters(page: Page) {
  const row = page.getByRole('group', { name: '선택한 필터' });
  const buttons = row.getByRole('button');
  const before = await buttons.allTextContents();
  const { x, y, width, height } = (await row.boundingBox())!;
  for (const left of [true, false]) {
    await page.mouse.move(x + (left ? width - 20 : 20), y + height / 2);
    await page.mouse.down();
    await page.mouse.move(x + (left ? 20 : width - 20), y + height / 2, { steps: 8 });
    await page.mouse.up();
    const offset = await row.evaluate(el => el.scrollLeft);
    if (left) expect(offset).toBeGreaterThan(0);
    else expect(offset).toBeLessThan(1);
    await expect(buttons).toHaveText(before);
  }
}

test('mobile shelf opens home, catalog keeps filters, and account actions stay available over HTTP', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    Object.defineProperty(crypto, 'randomUUID', { configurable: true, writable: true, value: undefined });
  });
  await page.goto('/');
  await page.addStyleTag({ content: 'nextjs-portal { display: none; }' });
  const tap = (name: string) => page.getByRole('button', { name, exact: true }).click();
  const headerLayout = (selector: string) => page.locator(selector).evaluate(header => {
    const actions = header.querySelector('[data-shelf-mobile-layout-controls]')!;
    const title = header.querySelector('h1')!.parentElement!;
    return {
      background: getComputedStyle(header).backgroundColor,
      titleSurface: getComputedStyle(title).backgroundColor,
      titleHeight: title.getBoundingClientRect().height,
      actions: actions.getBoundingClientRect().toJSON(),
      canvas: getComputedStyle(header.parentElement!).backgroundImage,
    };
  });
  await page.addStyleTag({ content: '[data-app-view] > div { --viewer-theme-texture: linear-gradient(red, blue) !important; }' });
  const shelfLayout = await headerLayout('[data-shelf-top-dock]');
  expect(shelfLayout.canvas).toContain('linear-gradient');
  await tap('탐색');
  await expect(page.getByRole('heading', { name: '홈', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: '위시리스트' })).toBeVisible();
  expect(await headerLayout('[data-shelf-top-dock]')).toEqual(shelfLayout);
  const uuid = await page.evaluate(() => crypto.randomUUID());
  expect(uuid).toMatch(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
  await tap('도서');
  const search = page.getByRole('textbox', { name: '도서 제목, 작가 또는 태그 검색' });
  const dock = page.getByRole('navigation', { name: '마이페이지 하단 메뉴' });
  await expect(search).toBeHidden();
  const bounds = await dock.boundingBox();
  await tap('필터');
  await expect(search).toBeVisible();
  await expect(search).not.toBeFocused();
  await expect(dock).toBeHidden();
  expect(await page.getByRole('search').boundingBox()).toEqual(bounds);
  const platform = page.getByLabel('도서 플랫폼 필터');
  await platform.click();
  await page.getByRole('option', { name: '네이버 시리즈' }).click();
  expect((await platform.boundingBox())!.y).toBeLessThan((await search.boundingBox())!.y);
  await search.fill('테스트 도서 12');
  await tap('검색 닫기');
  await expect(dock).toBeVisible();
  await expect(page.getByRole('button', { name: '검색어 지우기' })).toContainText('테스트 도서 12');
  await page.setViewportSize({ width: 320, height: 844 });
  await dragSelectedFilters(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await tap('홈');
  await tap('도서');
  await tap('검색');
  await expect(search).toBeFocused();
  await expect(search).toHaveValue('테스트 도서 12');
  await expect(platform).toHaveText('네이버 시리즈');
  await expect(platform).toBeVisible();
  const chip = page.getByRole('button', { name: '네이버 시리즈 제거' });
  await expect(chip).toBeVisible();
  expect((await chip.boundingBox())!.y).toBeLessThan((await search.boundingBox())!.y);
  await chip.click();
  await expect(platform).toHaveText('모든 플랫폼');
  await page.getByRole('link', { name: '테스트 도서 12', exact: true }).click();
  await tap('도서 목록으로 돌아가기');
  await expect(search).toHaveValue('테스트 도서 12');
  await tap('검색 닫기');
  await tap('계정 정보');
  await expect(page.getByRole('dialog', { name: '계정 정보' })).toContainText('게스트');
  await tap('계정 정보 닫기');
  await tap('오프라인 도서');
  await tap('오프라인 저장소 닫기');
  await tap('서재');
  await tap('내 정보');
  await expect(page).toHaveURL(/#mypage\/records$/);
  await expect(page.getByRole('region', { name: '일주일간 독서기록' })).toBeVisible();
  await tap('독서 캘린더');
  await expect(page).toHaveURL(/#mypage\/calendar$/);
});


test('shelf actions continue through personal tabs and search grows above its input', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.addStyleTag({ content: 'nextjs-portal { display: none; }' });
  const shelf = page.getByRole('navigation', { name: '서재 하단 메뉴' });
  const explore = page.getByRole('navigation', { name: '마이페이지 하단 메뉴' });
  const personal = page.getByRole('navigation', { name: '내 정보 메뉴' });
  const material = (nav: Locator) => nav.evaluate(el => {
    const style = getComputedStyle(el);
    return [style.backgroundColor, style.backdropFilter, style.boxShadow, style.borderRadius, style.height, getComputedStyle(el, '::before').backgroundImage];
  });
  const filter = page.locator('[data-shelf-filter-control]');
  await expect(filter).toHaveText('필터');
  const shelfFilter = await material(filter);
  const filterBox = (await filter.boundingBox())!;
  expect(filterBox.y + filterBox.height).toBeLessThan((await shelf.boundingBox())!.y);
  const original = await material(shelf);
  const bounds = await shelf.boundingBox();
  await shelf.getByText('내 정보').click();
  await personal.getByRole('button', { name: '읽은 책' }).click();
  await expect(shelf.getByRole('button')).toHaveText(['탐색', '이어 읽기', '책 추가', '검색', '내 정보']);
  await shelf.getByText('탐색').click();
  expect(await material(explore)).toEqual(original);
  await explore.getByText('도서').click();
  expect(await material(page.getByRole('button', { name: '필터', exact: true }))).toEqual(shelfFilter);
  await explore.getByText('검색').click();
  expect(await material(page.getByRole('search'))).toEqual(original);
  await page.getByRole('button', { name: '검색 닫기' }).click();
  await page.goBack();
  await expect(explore.getByText('홈')).toHaveAttribute('aria-current', 'page');
  await page.goBack();
  await expect(page.getByRole('navigation', { name: '보관 메뉴' }).getByText('읽은 책')).toHaveAttribute('aria-current', 'page');
  await shelf.getByText('검색').click();
  const input = page.locator('[data-shelf-search-input]');
  await expect(input).toBeFocused();
  await expect(shelf).toBeHidden();
  const close = page.getByRole('button', { name: '검색 닫기' });
  const searchFilter = page.locator('[data-shelf-search-modal] [data-shelf-filter-control]');
  await input.press('Shift+Tab');
  await expect(searchFilter).toBeFocused();
  await searchFilter.press('Shift+Tab');
  await expect(close).toBeFocused();
  await close.press('Tab');
  await expect(searchFilter).toBeFocused();
  await searchFilter.press('Tab');
  await expect(input).toBeFocused();
  const bar = page.getByRole('search');
  expect(await material(bar)).toEqual(original);
  expect(await bar.boundingBox()).toEqual(bounds);
  const y = (await input.boundingBox())!.y;
  expect(y).toBeGreaterThan(700);
  await input.fill('없는 제목');
  const result = page.getByText('검색 결과가 없습니다.', { exact: true });
  await expect(result).toBeVisible();
  const panel = page.locator('[data-shelf-search-modal] .app-search-surface');
  await expect(page.locator('[data-shelf-top-dock]')).toBeHidden();
  const filterBounds = (await searchFilter.boundingBox())!;
  const panelBounds = (await panel.boundingBox())!;
  expect(filterBounds.y + filterBounds.height).toBeLessThan(panelBounds.y);
  expect(panelBounds.y + panelBounds.height).toBeLessThan(y);
  expect((await result.boundingBox())!.y).toBeLessThan(y);
  expect((await input.boundingBox())!.y).toBeCloseTo(y, 0);
  await page.getByRole('button', { name: '검색 닫기' }).click();
  await expect(bar).toBeHidden();
  await shelf.getByText('내 정보').click();
  await page.getByRole('button', { name: '사이트 설정' }).click();
  const views = page.getByRole('group', { name: '서재 보기' });
  await views.getByRole('button', { name: '압축 표지' }).click();
  await expect(views.getByRole('button', { name: '압축 표지' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: '테마 설정 닫기' }).click();
  await shelf.getByText('내 정보').click();
  await expect(page.getByRole('heading', { name: '서재', exact: true })).toBeVisible();
  await expect.poll(() => page.evaluate(() => localStorage.getItem('shelf_viewMode_v2'))).toBe('grid');
  await shelf.getByText('내 정보').click();
  await shelf.getByText('책 추가').click();
  await expect(page.locator('[data-menu-sheet-backdrop]').first()).toBeVisible();
});

test('Back dismisses library panels without changing the catalog query, route or scroll', async ({ page }) => {
  await page.goto('/');
  const tap = (name: string) => page.getByRole('button', { name, exact: true }).click();
  await tap('탐색');
  await tap('도서');
  await tap('검색');
  const input = page.getByRole('textbox', { name: '도서 제목, 작가 또는 태그 검색' });
  await input.fill('테스트');
  await page.getByLabel('도서 플랫폼 필터').press('Escape');
  await expect(input).toBeHidden();
  await expect(page.getByLabel('도서 플랫폼 필터')).toBeHidden();
  await expect(page.getByRole('link', { name: '테스트 도서 10', exact: true })).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, 600));
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(600);
  for (const [name, kind] of [['계정 정보', 'account'], ['사이트 설정', 'theme'], ['오프라인 도서', 'offline-storage']]) {
    await tap(name);
    const panel = page.locator(`[data-modal-header="${kind}"]`);
    await expect(panel).toBeVisible();
    await page.goBack();
    await expect(panel).toBeHidden();
    await expect(page).toHaveURL(/#mypage\/discover$/);
    await expect(page.getByRole('button', { name: '검색어 지우기' })).toContainText('테스트');
    await expect.poll(() => page.evaluate(() => scrollY)).toBe(600);
  }
  await page.goBack();
  await expect(page.getByRole('heading', { name: '홈', exact: true })).toBeVisible();
});

async function seedReadingPosition(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: '샘플 도서를 추가', exact: true }).click();
  const card = page.locator('[data-shelf-book-id]').first();
  await expect(card).toBeVisible();
  const id = (await card.getAttribute('data-shelf-book-id'))!;
  await page.evaluate(async bookId => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('web-reader-db');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const tx = db.transaction('progress-v5', 'readwrite');
    tx.objectStore('progress-v5').put({ bookId, ownerKey: 'guest:header-test|library:local',
      progressPercent: 30, lastRead: Date.now(), bookmarks: [] });
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
    });
    db.close();
  }, id);
  await page.reload();
  return id;
}

bookTest('compact resume follows exploration and yields to search and filter chips', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 700 });
  await seedReadingPosition(page);
  await page.addStyleTag({ content: 'nextjs-portal { display: none; }' });
  const tap = (name: string) => page.getByRole('button', { name, exact: true }).click();
  const resume = page.getByRole('button', { name: /이어 읽기/ });
  const summary = page.getByRole('button', { name: /30% 계속 읽기/ });
  await expect(resume).toBeEnabled();
  await expect(summary).toContainText((await resume.getAttribute('title'))!);
  const filter = page.locator('.library-filter-button');
  expect((await summary.boundingBox())!.y).toBeCloseTo((await filter.boundingBox())!.y, 0);
  const dock = page.locator('[data-shelf-bottom-dock]');
  const above = async (upper: Locator, lower: Locator) => {
    const box = (await upper.boundingBox())!;
    expect(box.y + box.height).toBeLessThan((await lower.boundingBox())!.y);
  };
  for (const shelf of [true, false]) {
    if (!shelf) {
      await tap('탐색');
      await expect(summary).toBeVisible();
      await tap('피드');
      await expect(summary).toBeVisible();
      await tap('도서');
      await expect(summary).toBeVisible();
      await filter.click();
      await expect(summary).toBeHidden();
      await page.getByLabel('도서 플랫폼 필터').click();
      await page.getByRole('option', { name: '네이버 시리즈' }).click();
      await filter.click();
      await expect(summary).toBeHidden();
      await tap('네이버 시리즈 제거');
      await expect(summary).toBeVisible();
    }
    await expect(resume).toHaveCount(shelf ? 1 : 0);
    if (shelf) await expect(dock.getByRole('button', { name: '이어 읽기' })).toBeEnabled();
    await above(filter, dock);
    await tap(shelf ? 'Search Books' : '검색');
    await expect(resume).toBeHidden();
    await expect(summary).toBeHidden();
    await above(filter, page.getByRole('search'));
    if (shelf) {
      await filter.click();
      for (const format of ['epub', 'pdf', 'txt']) {
        await page.locator(`[data-shelf-filter-format="${format}"]`).click();
      }
      await page.locator('[data-shelf-filter-apply]').click();
      await expect(page.getByRole('search')).toBeVisible();
    }
    await tap('검색 닫기');
    await expect(resume).toHaveCount(shelf ? 1 : 0);
    if (shelf) {
      const chip = page.getByRole('button', { name: 'EPUB 제거' });
      await above(chip, resume);
      await expect(summary).toBeHidden();
      await dragSelectedFilters(page);
      await chip.click();
      await expect(chip).toHaveCount(0);
      await page.locator('[data-shelf-clear-filter]').click();
      await expect(summary).toBeVisible();
    }
  }
});

bookTest('resume uses the average cached cover color and returns to the discovery list', async ({ page }) => {
  const id = await seedReadingPosition(page);
  const summary = page.getByRole('button', { name: /계속 읽기$/ });
  await expect(summary).toBeVisible();
  await page.evaluate(async bookId => {
    const canvas = document.createElement('canvas');
    canvas.width = 2;
    canvas.height = 1;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = 'red';
    ctx.fillRect(0, 0, 1, 1);
    ctx.fillStyle = 'blue';
    ctx.fillRect(1, 0, 1, 1);
    const image = await new Promise<Blob>(resolve => canvas.toBlob(blob => resolve(blob!)));
    const db = await new Promise<IDBDatabase>(resolve => {
      const request = indexedDB.open('web-reader-db');
      request.onsuccess = () => resolve(request.result);
    });
    const tx = db.transaction('book-covers-v14', 'readwrite');
    const store = tx.objectStore('book-covers-v14');
    const request = store.get(['guest:device-library|library:local', bookId]);
    request.onsuccess = () => store.put({ ...request.result, image });
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
    });
    db.close();
    window.dispatchEvent(new CustomEvent('web-reader-book-cover-cache-change', { detail: { bookId } }));
  }, id);
  const cover = page.getByRole('button', { name: '이어 읽기' }).locator('img');
  await expect(cover).toHaveJSProperty('naturalWidth', 2);
  await expect(summary.locator('svg')).toHaveCSS('fill', 'rgb(128, 0, 128)');
  await page.addStyleTag({ content: 'nextjs-portal { display: none; }' });
  await page.getByRole('button', { name: '탐색', exact: true }).click();
  await page.getByRole('button', { name: '도서', exact: true }).click();
  await expect(summary.locator('svg')).toHaveCSS('fill', 'rgb(128, 0, 128)');
  await summary.click();
  await expect(page.locator('[data-reader-content]')).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('heading', { name: '도서', exact: true })).toBeVisible();
  await expect(summary).toBeVisible();
});

bookTest('removing a local copy updates resume, guest reading list and shelf without reloading', async ({ page }) => {
  const id = await seedReadingPosition(page);
  const resume = page.getByRole('button', { name: '이어 읽기' });
  await expect(resume).toBeEnabled();
  const title = (await resume.getAttribute('title'))!;
  await page.getByRole('button', { name: '탐색', exact: true }).click();
  const recent = page.getByRole('list', { name: '이 기기에서 읽은 책 가로 목록' });
  await expect(recent).toContainText(title);
  await page.getByRole('button', { name: '오프라인 도서', exact: true }).click();
  await page.locator('[data-offline-book-row]').filter({ hasText: title }).getByTitle('Delete').click();
  await page.locator('[data-confirm-dialog-action="confirm"]').click();
  await expect(resume).toHaveCount(0);
  await page.goBack();
  await expect(page.getByText('이 기기에 저장된 읽기 위치가 없습니다.')).toBeVisible();
  await page.getByRole('button', { name: '서재', exact: true }).click();
  await expect(page.getByRole('heading', { name: '서재', exact: true })).toBeVisible();
  await expect(resume).toBeDisabled();
  await expect(page.locator(`[data-shelf-book-id="${id}"]`)).toHaveCount(0);
});

test('wide discovery keeps bottom search over posters and restores single-column detail on resize', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/#mypage/discover');
  const list = page.getByRole('region', { name: '도서 목록', exact: true });
  const first = list.getByRole('link').first();
  const second = list.getByRole('link').nth(1);
  await expect(second).toBeVisible();
  const box = (element: Locator) => element.evaluate(node => node.getBoundingClientRect().toJSON());
  await expect.poll(async () => (await box(second)).left > (await box(first)).left).toBe(true);
  const left = (await box(first)).left;
  await page.getByRole('button', { name: '검색', exact: true }).click();
  const search = page.getByRole('search');
  expect((await box(search)).bottom).toBeGreaterThan(850);
  const filter = page.getByLabel('도서 플랫폼 필터');
  const genre = page.getByLabel('도서 장르 필터');
  const material = page.getByLabel('도서 소재 필터');
  expect((await box(filter)).bottom).toBeLessThanOrEqual((await box(genre)).top);
  expect((await box(genre)).bottom).toBeLessThanOrEqual((await box(material)).top);
  await filter.click();
  const choices = page.getByRole('listbox', { name: '플랫폼 선택' });
  await expect(choices.getByRole('option')).toHaveCount(5);
  expect((await box(choices)).right).toBeLessThan((await box(filter)).left);
  const surface = (node: Locator) => node.evaluate(el => {
    const style = getComputedStyle(el);
    return [style.background, style.borderColor, style.backdropFilter, style.boxShadow];
  });
  await expect.poll(() => surface(choices.locator('..'))).toEqual(await surface(search));
  await choices.press('ArrowDown');
  await choices.press('Enter');
  await expect(filter).toHaveText('네이버 시리즈');
  expect((await box(material)).bottom).toBeLessThan((await box(search)).top);
  expect((await box(first)).left).toBe(left);
  await page.getByRole('button', { name: '검색 닫기' }).click();
  await expect.poll(async () => (await box(first)).left).toBe(left);
  await expect(page.getByRole('group', { name: '선택한 필터' })).toBeVisible();
  await first.click();
  const profile = page.getByRole('region', { name: '도서 기본정보' });
  const reviews = page.getByRole('region', { name: '다른 독자의 평가' });
  await expect(reviews).toBeVisible();
  expect((await box(profile)).right).toBeLessThan((await box(reviews)).left);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(async () => (await box(profile)).bottom <= (await box(reviews)).top).toBe(true);
  await page.goBack();
  await expect.poll(async () => (await box(second)).left > (await box(first)).left).toBe(true);
});
