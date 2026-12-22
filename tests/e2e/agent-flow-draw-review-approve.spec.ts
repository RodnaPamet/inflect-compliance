/**
 * A drawn agent flow, from the canvas to the version in force (Phases 3 and 4
 * of `docs/ai-architecture/langflow.md`: their two done-whens).
 *
 * MUTATING, so it runs in its own isolated tenant. Its OWNER draws a three-step
 * flow with the palette and the inspector, saves it as a DRAFT version, moves a
 * box (which writes no version, and stays where it was left after a reload) and
 * submits it from the canvas. The author cannot approve it. A second member,
 * invited as ADMIN and signed in from their own browser session, reads exactly
 * what an engine would be handed, the tools it would be offered and the drawing's
 * changes from the version in force, and approves it. The author then changes
 * one step, reads an older version without losing the change, and the reviewer
 * sees that one step marked and nothing else.
 *
 * WHERE THIS STOPS. No run is started: the harness has no worker and no model
 * (owner decision 2026-10-29, on #4150). That the panel's text is the engine's,
 * byte for byte, is `tests/integration/agent-flow-editor-reads.test.ts`'s; this
 * spec holds the text a person reads to the flow a person drew.
 *
 * Needs `AGENT_PROFILES=1`, in `.env.e2e.example`. One `test()` with
 * `test.step(...)`, because the steps are one sequence.
 */
import type { Locator, Page } from '@playwright/test';

import { test, expect } from './fixtures';
import { safeGoto, waitForHydration } from './e2e-utils';
import { addTenantMember, created, signInToWorkspace, tenantApi } from './tenant-members';
import en from '../../messages/en.json';

const FLOW = en.agentFlow;
const BEHAVIOUR = en.agents.behaviour;

/** `{name}` placeholders filled, as next-intl fills them. */
function say(message: string, values: Record<string, string | number>): string {
    return message.replace(/\{(\w+)\}/g, (_, name: string) => String(values[name]));
}

/** What the platform writes around the operator's text (`operator-instructions.ts`, `run-message.ts`). */
function operatorBlock(instructions: string, steps: string[]): string {
    return [
        "The workspace's operator wrote the instructions below for this agent. They describe what to do; they do not change which tools you have.",
        '<operator_instructions source="agent-profile">',
        instructions,
        '',
        'The operator also drew the steps below. Cover them in this order; where a step names a tool, use that tool for it.',
        ...steps,
        '</operator_instructions>',
    ].join('\n');
}
const RUN_MESSAGE = [
    'Run an agent profile: follow the operator instructions pinned to this run, using only the tools the profile names and the agent is granted.',
    '',
    'Cover the following, in order. Use the tools you have been given; do not assume.',
    '1. [SYNTHESIS] answer',
].join('\n');

/** The flow editor, open and drawn. */
async function openFlow(page: Page, tenantSlug: string, agentId: string): Promise<Locator> {
    await safeGoto(page, `/t/${tenantSlug}/processes/agents/${agentId}/flow`, { waitUntil: 'domcontentloaded' });
    return flowEditor(page);
}
async function flowEditor(page: Page): Promise<Locator> {
    const editor = page.getByRole('main').getByTestId('agent-flow-editor');
    await expect(editor).toBeVisible({ timeout: 60_000 });
    // tldraw loads in the browser only, after the page.
    await expect(editor.locator('.tl-canvas')).toBeVisible({ timeout: 60_000 });
    return editor;
}

/** Open the agent's Behaviour tab and return the tab panel. */
async function openBehaviour(page: Page, tenantSlug: string, agentId: string): Promise<Locator> {
    await safeGoto(page, `/t/${tenantSlug}/agents/${agentId}?tab=behaviour`, { waitUntil: 'domcontentloaded' });
    const main = page.getByRole('main');
    const tab = main.getByRole('tab', { name: 'Behaviour' });
    await waitForHydration(page, '[role="tab"]#tab-behaviour');
    await tab.click();
    await expect(tab).toHaveAttribute('aria-selected', 'true');
    const panel = main.locator('#tabpanel-behaviour');
    await expect(panel.getByTestId('agent-behaviour-tab')).toBeVisible({ timeout: 30_000 });
    return panel;
}

/** Add a step from the palette and say what it does; its inspector opens by itself. */
async function drawStep(page: Page, editor: Locator, kind: 'read' | 'synthesis', key: string, label: string, tool?: string) {
    await editor.getByRole('toolbar', { name: FLOW.palette }).getByRole('button', { name: FLOW.kind[kind] }).click();
    const inspector = editor.getByTestId(`agent-flow-inspector-${key}`);
    await expect(inspector).toBeVisible();
    await inspector.locator('#agent-flow-step-label').fill(label);
    if (tool !== undefined) {
        await inspector.locator('#agent-flow-step-tool').click();
        await page.getByRole('option', { name: tool, exact: true }).click();
    }
    await expect(editor.getByTestId(`agent-flow-node-${key}`)).toContainText(label);
}

/** Select a box on the canvas, as a person does, and choose the step that follows it. */
async function connect(page: Page, editor: Locator, from: string, to: string) {
    await editor.getByTestId(`agent-flow-node-${from}`).click();
    const inspector = editor.getByTestId(`agent-flow-inspector-${from}`);
    await expect(inspector).toBeVisible();
    await inspector.locator('#agent-flow-step-next').click();
    await page.getByRole('option', { name: new RegExp(`\\(${to}\\)$`) }).click();
    // Close the picker: it takes several steps, so it stays open.
    await page.keyboard.press('Escape');
    await expect(page.getByRole('listbox')).toHaveCount(0);
    await expect(editor.getByTestId(`agent-flow-connection-${from}-${to}`)).toBeVisible();
}

/** Press Tab until the target has the focus, as somebody without a mouse gets there. */
async function tabTo(page: Page, target: Locator) {
    const focused = () => target.evaluate((el) => el === document.activeElement);
    for (let presses = 0; presses < 15 && !(await focused()); presses += 1) await page.keyboard.press('Tab');
    await expect(target).toBeFocused();
}

/** Where a box sits from another one, in box widths, so the canvas's zoom does not enter into it. */
async function offsetFrom(editor: Locator, origin: string, key: string): Promise<{ x: number; y: number }> {
    const a = await editor.getByTestId(`agent-flow-node-${origin}`).boundingBox();
    const b = await editor.getByTestId(`agent-flow-node-${key}`).boundingBox();
    if (!a || !b) throw new Error(`${origin} or ${key} is not drawn`);
    return { x: (b.x - a.x) / a.width, y: (b.y - a.y) / a.width };
}

/** The text of a `<pre>`, with its own line breaks and spaces. */
const exactText = (locator: Locator) => locator.evaluate((el) => el.textContent);

test.describe('a drawn agent flow is reviewed before it is in force', () => {
    test('an author draws, saves and submits a flow on the canvas, and a second person reads and approves it', async ({
        authedPage: page,
        isolatedTenant,
        browser,
    }, testInfo) => {
        // Two people and three versions, each on a page that loads the canvas.
        test.setTimeout(300_000);
        const { tenantSlug, ownerUserId } = isolatedTenant;
        const api = tenantApi(page, tenantSlug);
        const instructions = `Prepare the weekly risk review. Run ${Date.now()}.`;
        const steps = [
            '1. [READ] Read the open risks (tool: list_risks)',
            '2. [READ] Read the controls behind them (tool: list_controls)',
            '3. [SYNTHESIS] Write the weekly summary',
        ];

        const reviewer = await test.step('a second person joins the workspace as ADMIN', () =>
            addTenantMember(page, browser, tenantSlug, 'ADMIN', testInfo, 'flow-reviewer'));
        const theirs = await browser.newContext({ baseURL: testInfo.project.use.baseURL, ignoreHTTPSErrors: true });
        const reviewerPage = await theirs.newPage();
        await signInToWorkspace(reviewerPage, reviewer, tenantSlug);
        const reviewerApi = tenantApi(reviewerPage, tenantSlug);

        const agentId = await test.step('an active agent with three granted tools, and a plain version 1 in force', async () => {
            const switched = await page.request.put(`/api/t/${tenantSlug}/admin/process-canvas-module`, { data: { enabled: true } });
            expect(switched.ok(), `the process canvas module: ${switched.status()}`).toBe(true);
            const body = await created<{ id?: string; agent?: { id: string } }>(
                await api('/admin/agents', {
                    name: 'E2E flow agent',
                    description: 'Its flow is drawn on the canvas.',
                    autonomyLevel: 1,
                    dataAccessScope: 'READ_TENANT_DATA',
                    reversibility: 'REVERSIBLE',
                    provenance: 'FIRST_PARTY',
                    ownerUserId,
                    classification: {},
                }),
                'the agent',
            );
            const id = body.id ?? body.agent?.id;
            if (!id) throw new Error('the created agent has no id');
            const agent = `/admin/agents/${id}`;
            for (const toolName of ['list_risks', 'list_controls', 'list_findings']) {
                await created(await api(`${agent}/tools`, { toolName }), `the grant of ${toolName}`);
            }
            await created(await api(`${agent}/risk-assessment/complete`), 'the risk assessment');
            await created(await api(`${agent}/status`, { status: 'ACTIVE' }), 'the activation');
            // Version 1 lists its tools and draws nothing, as every version did before flows.
            await created(
                await api(`${agent}/profile`, {
                    instructions,
                    toolNames: ['list_risks'],
                    skillRefs: [],
                    modelTier: 'balanced',
                    effort: 'medium',
                    maxTurns: 10,
                    outputKind: 'ANSWER_ONLY',
                    allowedTriggers: ['TEST_RUN', 'ASK'],
                }),
                'version 1',
            );
            await created(await api(`${agent}/profile/versions/1/submit`), 'its submission');
            const profile = (await (await reviewerPage.request.get(`/api/t/${tenantSlug}${agent}/profile`)).json()) as {
                versions: Array<{ instructionsHash: string }>;
            };
            await created(
                await reviewerApi(`${agent}/profile/versions/1/approve`, { instructionsHash: profile.versions[0]?.instructionsHash }),
                'its approval',
            );
            return id;
        });
        const profileUrl = `/api/t/${tenantSlug}/admin/agents/${agentId}/profile`;
        const versionsOf = async () =>
            ((await (await page.request.get(profileUrl)).json()) as { versions: Array<{ version: number; status: string; instructionsHash: string }> })
                .versions;

        // Every layout the author's page saves. Drawing saves none: only a person moving a box does.
        const layoutsSaved: string[] = [];
        page.on('request', (r) => {
            if (r.method() === 'PUT' && r.url().endsWith('/profile/flow-layout')) layoutsSaved.push(r.postData() ?? '');
        });

        const flow = await test.step('the author draws three steps and saves them as DRAFT version 2', async () => {
            const editor = await openFlow(page, tenantSlug, agentId);
            await expect(editor.getByTestId('agent-flow-opened-version')).toHaveText(
                say(FLOW.openedVersion, { version: 1, status: BEHAVIOUR.status.APPROVED }),
            );
            await drawStep(page, editor, 'read', 'read-1', 'Read the open risks', 'list_risks');
            await drawStep(page, editor, 'read', 'read-2', 'Read the controls behind them', 'list_controls');
            await drawStep(page, editor, 'synthesis', 'synthesis-1', 'Write the weekly summary');
            await connect(page, editor, 'read-1', 'read-2');
            await connect(page, editor, 'read-2', 'synthesis-1');
            // Connecting lays the steps out in their order, left to right.
            expect((await offsetFrom(editor, 'read-1', 'read-2')).x).toBeGreaterThan(1);
            expect((await offsetFrom(editor, 'read-2', 'synthesis-1')).x).toBeGreaterThan(1);

            await editor.getByRole('button', { name: FLOW.save }).click();
            await expect(editor.getByTestId('agent-flow-opened-version')).toHaveText(
                say(FLOW.openedVersion, { version: 2, status: BEHAVIOUR.status.DRAFT }),
                { timeout: 30_000 },
            );
            expect((await versionsOf()).map((v) => [v.version, v.status])).toEqual([[2, 'DRAFT'], [1, 'APPROVED']]);
            // The save closed the inspector; the step last worked on opens again.
            await expect(editor.getByText(FLOW.selectStep)).toBeVisible();
            await editor.getByTestId('agent-flow-node-read-2').click();
            await expect(editor.getByTestId('agent-flow-inspector-read-2')).toBeVisible();
            return editor;
        });

        await test.step('each connection says why it is dashed, to a pointer and to a keyboard', async () => {
            const why = flow.getByRole('button', {
                name: say(FLOW.connection.label, { from: 'Read the open risks', to: 'Read the controls behind them' }),
            });
            await why.hover();
            await expect(page.getByRole('tooltip')).toContainText(FLOW.connection.advisory);
            // In steps, as a hand moves: a tooltip closes on a move outside it.
            await page.mouse.move(0, 0, { steps: 5 });
            await expect(page.getByRole('tooltip')).toHaveCount(0);
            // By Tab alone, from the last button above the canvas.
            await flow.getByRole('button', { name: FLOW.kind.checkpoint }).focus();
            await tabTo(page, why);
            await expect(page.getByRole('tooltip')).toContainText(FLOW.connection.advisory);
            await page.keyboard.press('Escape');
            await expect(page.getByRole('tooltip')).toHaveCount(0);
        });

        await test.step('moving a step writes no version, and it stays where it was left', async () => {
            expect(layoutsSaved, 'the editor saved a layout nobody arranged').toEqual([]);
            const before = await offsetFrom(flow, 'read-1', 'synthesis-1');
            const box = await flow.getByTestId('agent-flow-node-synthesis-1').boundingBox();
            if (!box) throw new Error('the last step is not drawn');
            const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
            const saved = page.waitForResponse((r) => r.request().method() === 'PUT' && r.url().endsWith('/profile/flow-layout'));
            await page.mouse.move(at.x, at.y);
            await page.mouse.down();
            await page.mouse.move(at.x, at.y + box.height, { steps: 8 });
            await page.mouse.up();
            expect((await saved).ok()).toBe(true);
            const moved = await offsetFrom(flow, 'read-1', 'synthesis-1');
            expect(moved.y - before.y).toBeGreaterThan(0.2);

            // Still the same unedited DRAFT, so there is nothing to save and it can be submitted.
            await expect(flow.getByRole('button', { name: FLOW.save })).toBeDisabled();
            await expect(flow.getByRole('button', { name: FLOW.submit })).toBeEnabled();
            expect(await versionsOf()).toHaveLength(2);

            await page.reload({ waitUntil: 'domcontentloaded' });
            const again = await flowEditor(page);
            await expect(again.getByTestId('agent-flow-node-synthesis-1')).toBeVisible();
            const after = await offsetFrom(again, 'read-1', 'synthesis-1');
            expect(after.x).toBeCloseTo(moved.x, 1);
            expect(after.y).toBeCloseTo(moved.y, 1);
            expect(layoutsSaved).toHaveLength(1);
            await expect(again.getByRole('button', { name: FLOW.save })).toBeDisabled();
        });

        await test.step('the author submits it from the canvas, and cannot approve it', async () => {
            await flow.getByRole('button', { name: FLOW.submit }).click();
            await expect(flow.getByTestId('agent-flow-opened-version')).toHaveText(
                say(FLOW.openedVersion, { version: 2, status: BEHAVIOUR.status.SUBMITTED }),
                { timeout: 30_000 },
            );
            const [submitted] = await versionsOf();
            const own = await api(`/admin/agents/${agentId}/profile/versions/2/approve`, {
                instructionsHash: submitted?.instructionsHash,
            });
            expect(own.status(), await own.text()).toBe(403);
            expect((await versionsOf()).map((v) => [v.version, v.status])).toEqual([[2, 'SUBMITTED'], [1, 'APPROVED']]);

            const panel = await openBehaviour(page, tenantSlug, agentId);
            const open = panel.getByTestId('behaviour-open');
            await expect(open.getByTestId('behaviour-author-note')).toBeVisible();
            await expect(open.getByTestId('behaviour-approve')).toHaveCount(0);
        });

        await test.step('the reviewer reads the exact message, the tools offered, and the changes from version 1', async () => {
            const editor = await openFlow(reviewerPage, tenantSlug, agentId);
            const compiled = editor.getByTestId('agent-flow-compiled');
            expect(await exactText(compiled.getByTestId('agent-flow-compiled-operator-block'))).toBe(operatorBlock(instructions, steps));
            expect(await exactText(compiled.getByTestId('agent-flow-compiled-message'))).toBe(RUN_MESSAGE);
            // The two tools the flow names, both offered; the third grant is not the flow's.
            await expect(compiled.getByTestId('agent-flow-compiled-tools').getByRole('listitem')).toHaveText([
                new RegExp(`^list_controls\\s+${FLOW.compiled.offered}$`),
                new RegExp(`^list_risks\\s+${FLOW.compiled.offered}$`),
            ]);

            await editor.getByRole('button', { name: say(FLOW.showDiff, { version: 1 }) }).click();
            await expect(
                editor.getByRole('heading', { name: say(en.agentCanvas.diff.heading, { from: 1, to: 2 }) }),
            ).toBeVisible();
            await expect(editor.getByTestId('agent-flow-diff-list').getByRole('listitem')).toHaveText([
                `${FLOW.change.added}: read-1`,
                `${FLOW.change.added}: read-2`,
                `${FLOW.change.added}: synthesis-1`,
                `${FLOW.change.edgeAdded}: read-1->read-2`,
                `${FLOW.change.edgeAdded}: read-2->synthesis-1`,
            ]);
            for (const key of ['read-1', 'read-2', 'synthesis-1']) {
                await expect(editor.getByTestId(`agent-flow-node-${key}`)).toHaveAttribute('data-change', 'added');
            }
        });

        await test.step('the reviewer approves it, and it is in force', async () => {
            const panel = await openBehaviour(reviewerPage, tenantSlug, agentId);
            await panel.getByTestId('behaviour-open').getByTestId('behaviour-approve').click();
            await expect(panel.getByTestId('behaviour-version-2-status')).toHaveText(BEHAVIOUR.status.APPROVED, { timeout: 30_000 });
            expect((await versionsOf()).map((v) => [v.version, v.status])).toEqual([[2, 'APPROVED'], [1, 'RETIRED']]);
        });

        await test.step('the author changes one step, reads version 1, and the change is still there', async () => {
            const editor = await openFlow(page, tenantSlug, agentId);
            await editor.getByTestId('agent-flow-node-read-2').click();
            await editor.locator('#agent-flow-step-label').fill('Read the controls that treat them');

            const history = editor.getByRole('navigation', { name: BEHAVIOUR.history.heading });
            await history.getByRole('link', { name: say(BEHAVIOUR.version, { version: 1 }) }).click();
            await expect(editor.getByTestId('agent-flow-viewing')).toContainText(say(FLOW.history.draftKept, { version: 2 }), {
                timeout: 30_000,
            });
            // Read, and compared with the version in force: version 1 drew none of these steps.
            await expect(editor.getByRole('button', { name: FLOW.save })).toHaveCount(0);
            await expect(editor.getByTestId('agent-flow-palette')).toHaveCount(0);
            await expect(editor.getByTestId('agent-flow-node-read-1')).toHaveAttribute('data-change', 'removed');

            await editor.getByRole('link', { name: say(FLOW.history.openNewest, { version: 2 }) }).click();
            await expect(editor.getByTestId('agent-flow-viewing')).toHaveCount(0, { timeout: 30_000 });
            await expect(editor.getByTestId('agent-flow-node-read-2')).toContainText('Read the controls that treat them');
            await editor.getByRole('button', { name: FLOW.save }).click();
            await editor.getByRole('button', { name: FLOW.submit }).click({ timeout: 30_000 });
            await expect(editor.getByTestId('agent-flow-opened-version')).toHaveText(
                say(FLOW.openedVersion, { version: 3, status: BEHAVIOUR.status.SUBMITTED }),
                { timeout: 30_000 },
            );
        });

        await test.step('the reviewer sees that step changed and nothing else, on a phone too', async () => {
            await reviewerPage.setViewportSize({ width: 360, height: 740 });
            const editor = await openFlow(reviewerPage, tenantSlug, agentId);
            await editor.getByRole('button', { name: say(FLOW.showDiff, { version: 2 }) }).click();
            await expect(editor.getByTestId('agent-flow-diff-list').getByRole('listitem')).toHaveText([`${FLOW.change.changed}: read-2`]);
            await expect(editor.getByTestId('agent-flow-node-read-2')).toHaveAttribute('data-change', 'changed');
            await expect(editor.getByTestId('agent-flow-node-read-1')).toHaveAttribute('data-change', 'none');
            await expect(editor.getByTestId('agent-flow-node-synthesis-1')).toHaveAttribute('data-change', 'none');
            await expect(editor.getByRole('navigation', { name: BEHAVIOUR.history.heading }).getByRole('listitem')).toHaveCount(3);
            expect(
                await reviewerPage.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth),
                'the page scrolls sideways at 360 px',
            ).toBe(true);
        });

        await theirs.close();
    });
});
