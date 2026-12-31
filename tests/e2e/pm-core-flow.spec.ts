/**
 * The PM module's core in a real browser (Islestone module HN): create a
 * project and an item, move the item on the board, comment on it, find it in
 * the list. One test in a workspace of its own (`pm-workspace.ts`).
 *
 * The team is made through the module's API: a new workspace has none, and its
 * settings page is not what this flow is about. Everything else is what a
 * person does on the screen, and each step is read back after a reload or from
 * the server, so an optimistic change that never reached it fails here.
 */
import { expect, pmApi, test } from './pm-workspace';

const PROJECT = 'Harbour site';
const ITEM = 'Agree the opening hours';
const OTHER = 'Photograph the entrance';
const COMMENT = 'The harbour office confirmed nine to five.';

test('create a project and an item, move it on the board, comment, and find it in the list', async ({ pmPage: page, pmWorkspace }) => {
    test.setTimeout(180_000);
    const base = `/t/${pmWorkspace.slug}/pm`;
    const api = pmApi(page, pmWorkspace.slug);
    await api('POST', '/teams', { name: 'Site team' });

    await test.step('create the project', async () => {
        await page.goto(`${base}/projects`);
        await page.locator('#pm-new-project-btn').click();
        const dialog = page.getByRole('dialog', { name: 'New project' });
        await dialog.locator('#pm-project-name-input').fill(PROJECT);
        await dialog.locator('#pm-project-key-prefix-input').fill('HRB');
        await expect(dialog.locator('#pm-project-team-input')).toContainText('Site team');
        await dialog.getByRole('button', { name: 'Create project' }).click();
        await expect(dialog).toBeHidden();
        await page.getByTestId('pm-projects-table').getByRole('link', { name: PROJECT }).click();
        await page.waitForURL(`**${base}/projects/HRB`);
    });

    await test.step('create two items', async () => {
        for (const title of [ITEM, OTHER]) {
            await page.locator('#pm-new-work-item-btn').first().click();
            await page.locator('#pm-work-item-title-input').fill(title);
            await page.locator('#pm-work-item-create-submit').click();
            // The new item opens in the sheet over the list. The exact name:
            // a loose one also finds the "New work item" dialog while it is
            // still closing.
            const sheet = page.getByRole('dialog', { name: 'Work item', exact: true });
            await expect(sheet.getByText(title).first()).toBeVisible();
            await page.keyboard.press('Escape');
            await expect(sheet).toBeHidden();
            await expect(page.getByTestId('pm-work-items-table').getByText(title)).toBeVisible();
        }
    });

    await test.step('move the first one on the board', async () => {
        await page.getByRole('radio', { name: 'Board' }).click();
        const board = page.getByRole('main').getByRole('region', { name: 'Board' });
        const card = { name: `HRB-1: ${ITEM}`, exact: true };
        await expect(board.getByRole('button', card)).toBeVisible();
        const moved = page.waitForResponse((r) => r.url().endsWith('/move') && r.request().method() === 'POST');
        await board.getByRole('combobox', { name: 'Move HRB-1 to another column' }).click();
        await page.getByRole('option', { name: 'In progress' }).click();
        expect((await moved).status()).toBe(200);
        const column = board.getByRole('region', { name: 'In progress', exact: true });
        await expect(column.getByRole('button', card)).toBeVisible();
        await page.goto(`${base}/projects/HRB?layout=board`);
        await expect(column.getByRole('button', card)).toBeVisible();
        await expect(column.getByRole('button', { name: `HRB-2: ${OTHER}`, exact: true })).toHaveCount(0);
    });

    await test.step('comment on it', async () => {
        await page.goto(`${base}/work-items/HRB-1`);
        await expect(page.getByRole('heading', { name: ITEM })).toBeVisible();
        const commentsTab = page.getByRole('tab', { name: /^Comments/ });
        await commentsTab.click();
        await page.getByRole('button', { name: 'Write a comment' }).click();
        await page.getByRole('textbox', { name: 'Write a comment' }).fill(COMMENT);
        await page.getByRole('button', { name: 'Comment', exact: true }).click();
        const comments = page.getByRole('list', { name: 'Comments' });
        await expect(comments.getByText(COMMENT)).toBeVisible();
        await page.reload();
        await commentsTab.click();
        await expect(comments.getByText(COMMENT)).toBeVisible();
    });

    await test.step('find it in the list', async () => {
        await page.goto(`${base}/projects/HRB`);
        await page.getByRole('radio', { name: 'List' }).click();
        const table = page.getByTestId('pm-work-items-table');
        await expect(table.getByText(OTHER)).toBeVisible();
        // The list's search is the filter picker's own field.
        await page.locator('[data-filter-trigger]').click();
        await page.locator('#pm-work-items-search input').fill('opening hours');
        await expect(table.getByText(OTHER)).toHaveCount(0);
        const row = table.getByRole('row').filter({ hasText: ITEM });
        await expect(row).toHaveCount(1);
        await expect(row).toContainText('HRB-1');
        await expect(row).toContainText('In progress');
    });
});
