import { expect, test, type Page } from '@playwright/test';

import { loginAndGetTenant, safeGoto } from './e2e-utils';

/**
 * What a page weighs that is loaded in full (#6877).
 *
 * Until December 2026 every page carried the UI's whole text catalogue in its
 * HTML: 2.3 MB, on the sign-in page and in the body of a redirect too. Now a public
 * page is sent the few texts it reads, and in the app the browser loads them as a
 * script and keeps it. So the HTML has a limit here, and the second page of the app
 * must take the texts from the browser's own cache.
 *
 * The limit leaves room for the pages to grow. It is meant for what grows with the
 * product instead of the page: a second catalogue, a list sent with every page.
 */
const HTML_LIMIT = 400_000;

/** The scripts of this page that are larger than any other the app has: the texts. */
const textScripts = (page: Page) =>
    page.evaluate(() =>
        performance
            .getEntriesByType('resource')
            .map((entry) => entry as PerformanceResourceTiming)
            .filter((entry) => entry.name.endsWith('.js') && entry.decodedBodySize > 1_900_000)
            .map((entry) => ({ name: entry.name, transferred: entry.transferSize })),
    );

async function htmlSize(page: Page, url: string): Promise<number> {
    const answer = await page.request.get(url, { maxRedirects: 0 });
    return (await answer.body()).length;
}

test('a page comes without the texts of the whole product, which the app fetches once', async ({ page }) => {
    // The sign-in page is sent its own texts inside the page, and no others.
    await page.goto('/login', { waitUntil: 'load' });
    expect(await textScripts(page)).toEqual([]);
    expect(await htmlSize(page, '/login')).toBeLessThan(HTML_LIMIT);

    const slug = await loginAndGetTenant(page);
    for (const url of ['/', '/tenants', `/t/${slug}/dashboard`]) {
        expect({ url, small: (await htmlSize(page, url)) < HTML_LIMIT }).toEqual({ url, small: true });
    }
    await safeGoto(page, `/t/${slug}/dashboard`);
    await expect.poll(() => textScripts(page)).toHaveLength(1);
    const [texts] = await textScripts(page);
    await safeGoto(page, `/t/${slug}/dashboard`);
    await expect.poll(() => textScripts(page)).toEqual([{ name: texts!.name, transferred: 0 }]);

    // The page names that file itself (`TextsScript`). Asked for by the code that reads
    // the texts, it came after every other script, and a tap before it did nothing.
    const html = await (await page.request.get(`/t/${slug}/dashboard`)).text();
    const tag = (html.match(/<script [^>]*>/g) ?? []).find((script) => script.includes(new URL(texts!.name).pathname));
    expect(tag).toMatch(/ async="" .*nonce="[^"]+"/);
});
