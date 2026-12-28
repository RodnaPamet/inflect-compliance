/**
 * What is open on a phone stays between the top of the screen and the on-screen
 * keyboard, with the field being typed in.
 *
 * No desktop browser raises a keyboard, so the page is given one: a
 * `visualViewport` that shrinks by its height, as the overlays read it. iOS
 * also SCROLLS the page up to show the field, by anything from nothing to the
 * whole height, and only that second number was ever wrong: a sheet lifted by
 * the full height on top of the scroll left the top of the screen, and a list
 * inside it was mostly an empty band. So every overlay is measured at both ends.
 *
 * Read-only on the shared seeded tenant.
 */
import { test, expect, type Locator, type Page } from '@playwright/test';
import { signInTenantContext } from '../../scripts/mobile-audit/auth';
import { safeGoto } from './e2e-utils';
import { MOBILE_E2E_CONFIGS } from './mobile-ratchet';
import { phoneContext } from './mobile-support';

const KEYBOARD = 331;

/** Give the page a keyboard: `__keyboard(null)` closes it, a number opens it with the page scrolled up by that much. */
function installKeyboard(height: number): void {
    const events = new EventTarget();
    const state = { open: false, scrolled: 0 };
    const viewport = {
        get width() { return document.documentElement.clientWidth; },
        get height() { return window.innerHeight - (state.open ? height : 0); },
        get offsetTop() { return state.open ? state.scrolled : 0; },
        get pageTop() { return window.scrollY + (state.open ? state.scrolled : 0); },
        offsetLeft: 0,
        pageLeft: 0,
        scale: 1,
        addEventListener: events.addEventListener.bind(events),
        removeEventListener: events.removeEventListener.bind(events),
        dispatchEvent: events.dispatchEvent.bind(events),
    };
    Object.defineProperty(window, 'visualViewport', { configurable: true, get: () => viewport });
    Object.assign(window, {
        __keyboard(scrolled: number | null) {
            state.open = scrolled !== null;
            state.scrolled = scrolled ?? 0;
            events.dispatchEvent(new Event('resize'));
            events.dispatchEvent(new Event('scroll'));
        },
    });
}

async function keyboard(page: Page, scrolled: number | null): Promise<void> {
    await page.evaluate((by) => (window as unknown as { __keyboard(n: number | null): void }).__keyboard(by), scrolled);
    // Longer than vaul's slide and the dropdown's resize.
    await page.waitForTimeout(700);
}

async function expectOnScreen(page: Page, name: string, target: Locator): Promise<void> {
    const seen = await page.evaluate(() => {
        const v = window.visualViewport!;
        return { top: v.offsetTop, bottom: v.offsetTop + v.height, right: v.width };
    });
    const box = await target.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, height: r.height };
    });
    const where = `${name}: ${Math.round(box.top)} to ${Math.round(box.bottom)}px, and ${Math.round(seen.top)} to ${Math.round(seen.bottom)}px is visible`;
    expect.soft(box.height, `${name} has no height`).toBeGreaterThan(20);
    expect.soft(box.top, where).toBeGreaterThanOrEqual(seen.top - 0.5);
    expect.soft(box.bottom, where).toBeLessThanOrEqual(seen.bottom + 0.5);
    expect.soft(box.left, `${name} starts left of the screen`).toBeGreaterThanOrEqual(-0.5);
    expect.soft(box.right, `${name} ends right of the screen`).toBeLessThanOrEqual(seen.right + 0.5);
}

/** What is empty under the last thing in it. */
const emptyBelow = (list: Locator) =>
    list.evaluate((el) => {
        const last = Math.max(...Array.from(el.querySelectorAll('[role="option"], input')).map((c) => c.getBoundingClientRect().bottom));
        return el.getBoundingClientRect().bottom - last;
    });

/** iOS scrolled by the whole keyboard, and not at all. */
const SCROLLS = [KEYBOARD, 0];

for (const config of MOBILE_E2E_CONFIGS) {
    test(`what is open stays above the keyboard and on the screen — ${config}`, async ({ browser }, testInfo) => {
        test.setTimeout(5 * 60_000);
        const context = await phoneContext(browser, config, testInfo);
        await context.addInitScript(installKeyboard, KEYBOARD);
        try {
            const slug = await signInTenantContext(context);
            const page = await context.newPage();
            const openPage = async (path: string) => {
                await safeGoto(page, `/t/${slug}/${path}`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
                await page.locator('main').first().waitFor({ state: 'visible', timeout: 60_000 });
            };

            await openPage('risks');

            await test.step('a form in a window, and a list opened inside it', async () => {
                const form = page.locator('[role="dialog"]').filter({ has: page.locator('[data-modal-footer]') }).first();
                await page.locator('#new-risk-btn').first().click();
                await form.waitFor({ state: 'visible', timeout: 15_000 });
                const field = form.locator('textarea').last();
                await field.focus();
                for (const scrolled of SCROLLS) {
                    await keyboard(page, scrolled);
                    await expectOnScreen(page, `the form, scrolled ${scrolled}`, form);
                    await expectOnScreen(page, `its field, scrolled ${scrolled}`, field);
                    await expectOnScreen(page, `its buttons, scrolled ${scrolled}`, form.locator('[data-modal-footer]'));
                }
                await keyboard(page, null);

                await form.locator('[role="combobox"], button[aria-haspopup="listbox"], button[aria-haspopup="dialog"]').first().click();
                const list = page.locator('[data-radix-popper-content-wrapper] [role="dialog"]').first();
                await list.waitFor({ state: 'visible', timeout: 15_000 });
                for (const scrolled of SCROLLS) {
                    await keyboard(page, scrolled);
                    await expectOnScreen(page, `the list, scrolled ${scrolled}`, list);
                    expect.soft(await emptyBelow(list), `the list is empty at the end, scrolled ${scrolled}`).toBeLessThan(40);
                }
                await keyboard(page, null);
            });

            // From the start: the form above stays open otherwise.
            await openPage('risks');

            await test.step('the assistant', async () => {
                const sheet = page.locator('[data-sheet-direction]').filter({ has: page.locator('[data-sheet-footer]') }).first();
                await page.locator('[data-testid="assistant-top-bar-button"]').first().click();
                await sheet.waitFor({ state: 'visible', timeout: 15_000 });
                const question = page.locator('[data-testid="assistant-input"]');
                await question.focus();
                for (const scrolled of SCROLLS) {
                    await keyboard(page, scrolled);
                    await expectOnScreen(page, `the assistant, scrolled ${scrolled}`, sheet);
                    await expectOnScreen(page, `the question, scrolled ${scrolled}`, question);
                    await expectOnScreen(page, `Ask, scrolled ${scrolled}`, sheet.locator('button[type="submit"]'));
                }
                await keyboard(page, null);
            });

            await openPage('risks');

            await test.step('a list that opens from the bottom of the screen', async () => {
                await page.locator('[data-filter-trigger], #risk-filter, button:has-text("Filter")').first().click();
                const drawer = page.locator('[data-popover-drawer]');
                await drawer.waitFor({ state: 'visible', timeout: 15_000 });
                const search = drawer.locator('input').first();
                await search.focus();
                for (const scrolled of SCROLLS) {
                    await keyboard(page, scrolled);
                    await expectOnScreen(page, `the filter, scrolled ${scrolled}`, drawer);
                    await expectOnScreen(page, `its search, scrolled ${scrolled}`, search);
                }
            });
        } finally {
            await context.close();
        }
    });
}
