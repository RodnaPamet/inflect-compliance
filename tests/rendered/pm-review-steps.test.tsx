/**
 * The work item's review section (Islestone module A13d3), rendered: the live
 * round's steps with their reviewers, due days and responses; Sign off and
 * Return for the named reviewer (text required to Return), and changing a
 * response while the step is open; nothing to answer for anyone else; a
 * recipient list a step names, and who came through it (A13e); the
 * step editor (all or any, the order) and "Send for review", each with the
 * round's version as `If-Match`; a reviewer removed through the undo toast;
 * "changed since signed off"; the earlier rounds read-only; every button from
 * the server's `viewer`; and whom the item waits on. Queries are by role and
 * label; jest-axe on each state.
 *
 * Islestone's `tests/rendered/review-steps.test.tsx` (2.8b), same licensor;
 * its ADR 0009 and owner decisions 148 to 165.
 */
import * as React from 'react';
import { act, fireEvent, render as renderUi, renderHook, screen, waitFor, within } from '@testing-library/react';
import { axe } from 'jest-axe';
import { Toaster } from 'sonner';
import { SWRConfig } from 'swr';

jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock());
jest.mock('next/navigation', () => {
    const router = { push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() };
    return { useParams: () => ({ tenantSlug: 'acme' }), useRouter: () => router, usePathname: () => '/t/acme/pm/work-items/WEB-1', useSearchParams: () => new URLSearchParams() };
});

import { useReviewWaitingOn } from '@/components/pm/work-items/data/use-review';
import { ReviewSteps } from '@/components/pm/work-items/detail/ReviewSteps';
import { __resetPendingUndoToastsForTest } from '@/components/ui/hooks/use-toast-with-undo';
import { KeyboardShortcutProvider } from '@/lib/hooks/use-keyboard-shortcut';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import type { ReviewerData, ReviewRoundData, ReviewStepData, ReviewViewerAffordances, WorkItemReviewData } from '@/lib/pm/work-items/types';
import type { RecipientListData } from '@/lib/pm/recipient-lists/types';
import { TenantProvider } from '@/lib/tenant-context-provider';

const ITEM = 'wi-1';
const BASE = `/pm/work-items/${ITEM}/review`;
const PEOPLE = [
    { id: 'u-ada', name: 'Ada Owner', email: 'ada@example.com', image: null },
    { id: 'u-bob', name: 'Bob Builder', email: 'bob@example.com', image: null },
    { id: 'u-cy', name: 'Cy Reviewer', email: 'cy@example.com', image: null },
];
const recipientList = (id: string, name: string, projectId: string | null): RecipientListData => ({
    id,
    projectId,
    name,
    description: null,
    archived: false,
    memberUserIds: ['u-cy'],
    createdAt: '2026-11-01T10:00:00.000Z',
    updatedAt: '2026-11-01T10:00:00.000Z',
});

const VIEWER: ReviewViewerAffordances = { editSteps: false, send: false, withdraw: false, skip: false, respondStepId: null };

function reviewer(userId: string, over: Partial<ReviewerData> = {}): ReviewerData {
    return {
        userId,
        outcome: null,
        respondedAt: null,
        responseText: null,
        itemVersionAt: null,
        withdrawnAt: null,
        withdrawnReason: null,
        viaRecipientListId: null,
        ...over,
    };
}

function step(id: string, name: string, over: Partial<ReviewStepData> = {}): ReviewStepData {
    const reviewers = over.reviewers ?? [];
    return {
        id,
        position: 1,
        name,
        mode: 'ALL',
        dueInWorkingDays: 3,
        status: 'PENDING',
        openedAt: null,
        dueOn: null,
        endedAt: null,
        skippedByUserId: null,
        skipReason: null,
        reviewers,
        pendingUserIds: reviewers.filter((r) => !r.outcome && !r.withdrawnAt).map((r) => r.userId),
        noReviewersLeft: false,
        lists: [],
        ...over,
    };
}

function round(id: string, number: number, status: ReviewRoundData['status'], steps: ReviewStepData[], over: Partial<ReviewRoundData> = {}): ReviewRoundData {
    return { id, number, status, version: 3, startedAt: null, startedByUserId: null, endedAt: null, endedByUserId: null, endReason: null, steps, ...over };
}

function review(rounds: ReviewRoundData[], viewer: Partial<ReviewViewerAffordances> = {}, over: Partial<WorkItemReviewData> = {}): WorkItemReviewData {
    return { workItemId: ITEM, itemVersion: 7, rounds, waitingOnReviewerIds: [], viewer: { ...VIEWER, ...viewer }, ...over };
}

type Answer = { status?: number; body: unknown };

/** The routes the section calls, each with its answer, and every call it made. */
function routes(answer: WorkItemReviewData, more: Record<string, Answer> = {}) {
    const calls: Array<{ method: string; path: string; body: unknown; ifMatch: string | null }> = [];
    const all: Record<string, Answer> = { [`GET ${BASE}`]: { body: answer }, 'GET /pm/members': { body: PEOPLE }, 'GET /pm/recipient-lists': { body: [recipientList('rl-legal', 'Legal team', null), recipientList('rl-desk', 'Service desk', 'pr-1')] }, ...more };
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const method = init?.method ?? 'GET';
        const path = new URL(String(input).replace(/^.*\/api\/t\/acme/, 'http://x')).pathname;
        calls.push({ method, path, body: init?.body ? JSON.parse(String(init.body)) : undefined, ifMatch: (init?.headers as Record<string, string> | undefined)?.['If-Match'] ?? null });
        const { status = 200, body } = all[`${method} ${path}`] ?? { status: 404, body: { error: { code: 'NOT_FOUND', message: 'Not found' } } };
        const text = JSON.stringify(body);
        return { ok: status < 400, status, url: String(input), headers: new Headers(), json: async () => JSON.parse(text), text: async () => text } as Response;
    }) as unknown as typeof fetch;
    return { calls };
}

function Wrap({ children }: { children: React.ReactNode }) {
    return (
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
            <TenantProvider
                value={{
                    userId: 'u-ada',
                    tenantId: 't-1',
                    tenantSlug: 'acme',
                    tenantName: 'Acme',
                    role: 'EDITOR',
                    membershipRole: 'EDITOR',
                    permissions: { canRead: true, canWrite: true, canAdmin: false, canAudit: false, canExport: true },
                    appPermissions: withModuleRoles(getPermissionsForRole('EDITOR'), { PM: 'MEMBER' } as never),
                    modules: { processCanvas: false, pm: true },
                }}
            >
                <KeyboardShortcutProvider>{children}</KeyboardShortcutProvider>
                <Toaster />
            </TenantProvider>
        </SWRConfig>
    );
}

const render = (viewerId = 'u-ada') => renderUi(<ReviewSteps workItemId={ITEM} projectId="pr-1" viewerId={viewerId} />, { wrapper: Wrap });

const openStep = (reviewers: ReviewerData[]) =>
    step('st-peer', 'Peer review', { status: 'OPEN', openedAt: '2026-11-20T09:00:00.000Z', dueOn: '2026-11-25', reviewers });

beforeEach(() => {
    __resetPendingUndoToastsForTest();
    jest.useRealTimers();
});

describe('the review section, for a named reviewer of the open step', () => {
    const answer = review([round('r-1', 1, 'OPEN', [openStep([reviewer('u-bob'), reviewer('u-cy')]), step('st-legal', 'Legal', { position: 2, mode: 'ANY' })])], { respondStepId: 'st-peer' }, { waitingOnReviewerIds: ['u-bob', 'u-cy'] });

    it('shows the steps with their reviewers, mode and due day, and offers Sign off and Return; no axe violations', async () => {
        routes(answer);
        const { container } = render('u-bob');
        expect(await screen.findByRole('heading', { level: 2, name: 'Review steps' })).toBeInTheDocument();
        expect(screen.getByText('Round 1: open')).toBeInTheDocument();
        const steps = screen.getByRole('list', { name: 'Review steps of round 1' });
        expect(within(steps).getByRole('heading', { level: 3, name: 'Peer review' })).toBeInTheDocument();
        expect(within(steps).getByText('Due 25 Nov 2026')).toBeInTheDocument();
        expect(within(steps).getByText('All must sign off')).toBeInTheDocument();
        expect(within(steps).getByText('Any one signs off')).toBeInTheDocument();
        expect(within(steps).getByText('Due 3 working days after it opens')).toBeInTheDocument();
        const peer = screen.getByRole('list', { name: 'Reviewers of Peer review' });
        expect(within(peer).getByText('Bob Builder')).toBeInTheDocument();
        expect(within(peer).getAllByText('Pending')).toHaveLength(2);
        expect(screen.getByRole('button', { name: 'Sign off Peer review' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Return Peer review' })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Send for review' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Add review step' })).toBeNull();
        expect(await axe(container)).toHaveNoViolations();
    });

    it('refuses a Return without text without sending, then returns with the text', async () => {
        const returned = review([round('r-2', 2, 'PLANNED', []), round('r-1', 1, 'RETURNED', [])]);
        const { calls } = routes(answer, { [`POST ${BASE}/steps/st-peer/respond`]: { body: returned } });
        render('u-bob');
        fireEvent.click(await screen.findByRole('button', { name: 'Return Peer review' }));
        const dialog = await screen.findByRole('dialog', { name: 'Return Peer review' });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Return' }));
        expect(await within(dialog).findByRole('alert')).toHaveTextContent('Say why you are returning it.');
        expect(calls.some((c) => c.method === 'POST')).toBe(false);
        fireEvent.change(within(dialog).getByLabelText(/Why it is returned/), { target: { value: 'Clause 4 is missing.' } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Return' }));
        await waitFor(() => expect(calls.some((c) => c.method === 'POST')).toBe(true));
        expect(calls.find((c) => c.method === 'POST')!.body).toEqual({ outcome: 'RETURNED', text: 'Clause 4 is missing.' });
        // The answer replaces the section: the next round waits to be sent.
        expect(await screen.findByText('Round 1 was returned. Revise the work, then send round 2 for review.')).toBeInTheDocument();
    });

    it('signs off with no text, and shows the server\'s refusal in the dialog', async () => {
        const { calls } = routes(answer, {
            [`POST ${BASE}/steps/st-peer/respond`]: { status: 409, body: { error: { code: 'CONFLICT', message: 'This review step is not open any more.', details: { reason: 'REVIEW_STEP_NOT_OPEN' } } } },
        });
        render('u-bob');
        fireEvent.click(await screen.findByRole('button', { name: 'Sign off Peer review' }));
        const dialog = await screen.findByRole('dialog', { name: 'Sign off Peer review' });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Sign off' }));
        expect(await within(dialog).findByRole('alert')).toHaveTextContent('This review step is not open any more.');
        expect(calls.find((c) => c.method === 'POST')!.body).toEqual({ outcome: 'SIGNED_OFF', text: null });
    });

    it('says the viewer already responded and lets them change it while the step is open', async () => {
        const mine = review(
            [round('r-1', 1, 'OPEN', [openStep([reviewer('u-bob', { outcome: 'SIGNED_OFF', respondedAt: '2026-11-20T10:00:00.000Z', responseText: 'Fine.', itemVersionAt: 7 }), reviewer('u-cy')])])],
            { respondStepId: 'st-peer' },
        );
        routes(mine);
        render('u-bob');
        expect(await screen.findByText('You responded: Signed off. You can change it while the step is open.')).toBeInTheDocument();
        expect(screen.getByText('Fine.')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Sign off Peer review' }));
        const dialog = await screen.findByRole('dialog', { name: 'Sign off Peer review' });
        expect(within(dialog).getByText('Your response now: Signed off. This changes it.')).toBeInTheDocument();
        expect(within(dialog).getByLabelText(/Remark/)).toHaveValue('Fine.');
    });
});

describe('the review section, for anyone else', () => {
    it('offers no response to someone not named, and marks a sign-off given before the item changed', async () => {
        const answer = review([
            round('r-1', 1, 'OPEN', [openStep([reviewer('u-bob', { outcome: 'SIGNED_OFF', respondedAt: '2026-11-20T10:00:00.000Z', itemVersionAt: 5 }), reviewer('u-cy')])]),
        ]);
        routes(answer);
        const { container } = render();
        const peer = await screen.findByRole('list', { name: 'Reviewers of Peer review' });
        expect(within(peer).getByText('Signed off')).toBeInTheDocument();
        expect(within(peer).getByText('Changed since signed off')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /Sign off|Return|Skip|Remove|Edit/ })).toBeNull();
        expect(await axe(container)).toHaveNoViolations();
    });

    it('shows the earlier rounds read-only, with who returned and why', async () => {
        const answer = review(
            [
                round('r-2', 2, 'PLANNED', [step('st-2', 'Peer review', { reviewers: [reviewer('u-bob')] })]),
                round('r-1', 1, 'RETURNED', [
                    step('st-1', 'Peer review', {
                        status: 'RETURNED',
                        dueOn: '2026-11-25',
                        reviewers: [reviewer('u-bob', { outcome: 'RETURNED', respondedAt: '2026-11-21T10:00:00.000Z', responseText: 'Tests fail.' }), reviewer('u-cy', { withdrawnAt: '2026-11-21T10:00:00.000Z', withdrawnReason: 'STEP_ENDED' })],
                    }),
                ], { endedAt: '2026-11-21T10:00:00.000Z', endedByUserId: 'u-bob', endReason: 'RETURNED' }),
            ],
            { editSteps: true, send: true },
        );
        routes(answer);
        const { container } = render();
        expect(await screen.findByRole('status')).toHaveTextContent('Round 1 was returned. Revise the work, then send round 2 for review.');
        expect(screen.getByRole('heading', { level: 3, name: 'Earlier rounds' })).toBeInTheDocument();
        const past = screen.getByRole('list', { name: 'Review steps of round 1' });
        expect(within(past).getByText('Tests fail.')).toBeInTheDocument();
        expect(within(past).getByText('Withdrawn: the step ended')).toBeInTheDocument();
        expect(screen.getByText(/Round 1: returned by Bob Builder on/)).toBeInTheDocument();
        // Nothing in an ended round is offered for change.
        expect(within(past).queryByRole('button')).toBeNull();
        expect(await axe(container)).toHaveNoViolations();
    });
});

describe('editing and sending', () => {
    it('adds a step through the editor with the round\'s version, then sends the round', async () => {
        const planned = review([round('r-1', 1, 'PLANNED', [step('st-1', 'Peer review', { reviewers: [reviewer('u-bob')] })])], { editSteps: true, send: true });
        const { calls } = routes(planned, {
            [`PUT ${BASE}/steps`]: { body: planned },
            [`POST ${BASE}/send`]: { body: review([round('r-1', 1, 'OPEN', [openStep([reviewer('u-bob')])], { version: 4 })], {}) },
        });
        const { baseElement } = render();
        fireEvent.click(await screen.findByRole('button', { name: 'Add review step' }));
        const dialog = await screen.findByRole('dialog', { name: 'New review step' });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Save step' }));
        expect(await within(dialog).findByRole('alert')).toHaveTextContent('Give the review step a name.');
        fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Legal' } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Save step' }));
        expect(await within(dialog).findByRole('alert')).toHaveTextContent('Name at least one reviewer or recipient list.');
        fireEvent.click(within(dialog).getByRole('combobox', { name: 'Who must sign off' }));
        fireEvent.click(await screen.findByRole('option', { name: 'Any one signs off' }));
        fireEvent.click(within(dialog).getByRole('combobox', { name: 'Reviewers' }));
        fireEvent.click(await screen.findByRole('option', { name: 'Cy Reviewer' }));
        fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
        expect(await axe(baseElement, { rules: { region: { enabled: false } } })).toHaveNoViolations();
        fireEvent.click(within(dialog).getByRole('button', { name: 'Save step' }));
        await waitFor(() => expect(calls.some((c) => c.method === 'PUT')).toBe(true));
        const put = calls.find((c) => c.method === 'PUT')!;
        expect(put.ifMatch).toBe('"3"');
        expect(put.body).toEqual({
            steps: [
                { name: 'Peer review', mode: 'ALL', dueInWorkingDays: 3, memberIds: ['u-bob'], recipientListIds: [] },
                { name: 'Legal', mode: 'ANY', dueInWorkingDays: 3, memberIds: ['u-cy'], recipientListIds: [] },
            ],
        });
        await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New review step' })).toBeNull());
        fireEvent.click(screen.getByRole('button', { name: 'Send for review' }));
        await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.path === `${BASE}/send`)).toBe(true));
        expect(calls.find((c) => c.path === `${BASE}/send`)!.ifMatch).toBe('"3"');
        expect(await screen.findByText('Round 1: open')).toBeInTheDocument();
    });

    it("names the workspace's and the project's lists beside members, and keeps an archived one it names until it is taken out", async () => {
        const planned = review(
            [
                round('r-1', 1, 'PLANNED', [
                    step('st-1', 'Peer review', { reviewers: [reviewer('u-bob')], lists: [{ id: 'rl-old', name: 'Old board', archived: true }] }),
                ]),
            ],
            { editSteps: true, send: true },
        );
        const { calls } = routes(planned, { [`PUT ${BASE}/steps`]: { body: planned } });
        const { baseElement } = render();
        expect(await screen.findByText('Recipient lists: Old board (archived)')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Edit the review step Peer review' }));
        const dialog = await screen.findByRole('dialog', { name: 'Edit review step' });
        const lists = within(dialog).getByRole('combobox', { name: 'Recipient lists' });
        await waitFor(() => expect(lists).toHaveTextContent('Old board (archived)'));
        fireEvent.click(lists);
        fireEvent.click(await screen.findByRole('option', { name: 'Old board (archived)' }));
        fireEvent.click(screen.getByRole('option', { name: 'Legal team (workspace)' }));
        fireEvent.click(screen.getByRole('option', { name: 'Service desk' }));
        fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
        expect(await axe(baseElement, { rules: { region: { enabled: false } } })).toHaveNoViolations();
        fireEvent.click(within(dialog).getByRole('button', { name: 'Save step' }));
        await waitFor(() => expect(calls.some((c) => c.method === 'PUT')).toBe(true));
        expect(calls.find((c) => c.method === 'PUT')!.body).toEqual({
            steps: [{ name: 'Peer review', mode: 'ALL', dueInWorkingDays: 3, memberIds: ['u-bob'], recipientListIds: ['rl-legal', 'rl-desk'] }],
        });
    });

    it('names a reviewer who has no seat, says so, and drops them from a step only when somebody takes them out (8.1d)', async () => {
        const planned = review([round('r-1', 1, 'PLANNED', [step('st-1', 'Peer review', { reviewers: [reviewer('u-bob'), reviewer('u-cy')] })])], { editSteps: true, send: true });
        const { calls } = routes(planned, { 'GET /pm/members': { body: PEOPLE.map((p) => (p.id === 'u-cy' ? { ...p, away: 'NO_SEAT' } : p)) }, [`PUT ${BASE}/steps`]: { body: planned } });
        render();
        expect(await screen.findByText('Cy Reviewer')).toBeInTheDocument();
        expect(screen.getAllByText('No seat')).toHaveLength(1);
        const dialogOf = async () => {
            fireEvent.click(await screen.findByRole('button', { name: 'Edit the review step Peer review' }));
            return screen.findByRole('dialog', { name: 'Edit review step' });
        };
        const saves = async (dialog: HTMLElement, memberIds: string[]) => {
            const before = calls.filter((c) => c.method === 'PUT').length;
            fireEvent.click(within(dialog).getByRole('button', { name: 'Save step' }));
            await waitFor(() => expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(before + 1));
            expect(calls.filter((c) => c.method === 'PUT').at(-1)!.body).toMatchObject({ steps: [{ memberIds }] });
            await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Edit review step' })).toBeNull());
        };
        let dialog = await dialogOf();
        await waitFor(() => expect(within(dialog).getByRole('combobox', { name: 'Reviewers' })).toHaveTextContent('Cy Reviewer (no seat)'));
        await saves(dialog, ['u-bob', 'u-cy']);
        dialog = await dialogOf();
        fireEvent.click(within(dialog).getByRole('combobox', { name: 'Reviewers' }));
        fireEvent.click(await screen.findByRole('option', { name: 'Cy Reviewer (no seat)' }));
        fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
        await saves(dialog, ['u-bob']);
    });

    it('says through which list each person was asked; a list gone since is "a recipient list"', async () => {
        const via = [reviewer('u-ada', { viaRecipientListId: 'rl-gone' }), reviewer('u-bob'), reviewer('u-cy', { viaRecipientListId: 'rl-legal' })];
        routes(review([round('r-1', 1, 'OPEN', [{ ...openStep(via), lists: [{ id: 'rl-legal', name: 'Legal team', archived: false }] }])]));
        const { container } = render();
        const peer = await screen.findByRole('list', { name: 'Reviewers of Peer review' });
        await within(peer).findByText('Bob Builder');
        expect(within(peer).getAllByRole('listitem').map((li) => /via (.*?)Pending/.exec(li.textContent ?? '')?.[1] ?? null)).toEqual(['a recipient list', null, 'Legal team']);
        expect(screen.getByText('Recipient lists: Legal team')).toBeInTheDocument();
        expect(await axe(container)).toHaveNoViolations();
    });

    it('reorders the steps not yet opened in one PUT', async () => {
        const planned = review(
            [round('r-1', 1, 'PLANNED', [step('st-1', 'Peer review', { reviewers: [reviewer('u-bob')] }), step('st-2', 'Legal', { position: 2, reviewers: [reviewer('u-cy')] })])],
            { editSteps: true, send: true },
        );
        const { calls } = routes(planned, { [`PUT ${BASE}/steps`]: { body: planned } });
        render();
        expect(await screen.findByRole('button', { name: 'Move up: Peer review' })).toBeDisabled();
        fireEvent.click(screen.getByRole('button', { name: 'Move down: Peer review' }));
        await waitFor(() => expect(calls.some((c) => c.method === 'PUT')).toBe(true));
        expect((calls.find((c) => c.method === 'PUT')!.body as { steps: Array<{ name: string }> }).steps.map((s) => s.name)).toEqual(['Legal', 'Peer review']);
    });

    it('removes a step through the undo toast: nothing is sent, and Undo puts it back', async () => {
        const planned = review([round('r-1', 1, 'PLANNED', [step('st-1', 'Peer review', { reviewers: [reviewer('u-bob')] })])], { editSteps: true, send: true });
        const { calls } = routes(planned, { [`PUT ${BASE}/steps`]: { body: planned } });
        render();
        fireEvent.click(await screen.findByRole('button', { name: 'Remove the review step Peer review' }));
        await waitFor(() => expect(screen.queryByRole('heading', { name: 'Peer review' })).toBeNull());
        expect(await screen.findByText('Removed the review step Peer review.')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
        expect(await screen.findByRole('heading', { name: 'Peer review' })).toBeInTheDocument();
        await act(async () => {
            await new Promise((r) => setTimeout(r, 50));
        });
        expect(calls.some((c) => c.method === 'PUT')).toBe(false);
    });

    it('changes no other step, and sends nothing, while a removed step can still be taken back', async () => {
        const steps = [step('st-1', 'Peer review', { reviewers: [reviewer('u-bob')] }), step('st-2', 'Legal', { position: 2, reviewers: [reviewer('u-cy')] })];
        const planned = review([round('r-1', 1, 'PLANNED', steps)], { editSteps: true, send: true });
        routes(planned, { [`PUT ${BASE}/steps`]: { body: planned } });
        render();
        fireEvent.click(await screen.findByRole('button', { name: 'Remove the review step Peer review' }));
        await waitFor(() => expect(screen.queryByRole('heading', { name: 'Peer review' })).toBeNull());
        for (const name of ['Remove the review step Legal', 'Send for review', 'Add review step']) expect(screen.getByRole('button', { name })).toBeDisabled();
        fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
        await waitFor(() => expect(screen.getByRole('button', { name: 'Remove the review step Legal' })).toBeEnabled());
        expect(screen.getByRole('button', { name: 'Send for review' })).toBeEnabled();
    });

    it('removes a pending reviewer from the open step through the undo toast, with standing from the server', async () => {
        const answer = review([round('r-1', 1, 'OPEN', [openStep([reviewer('u-bob'), reviewer('u-cy')])])], { skip: true, withdraw: true, editSteps: true });
        const { calls } = routes(answer);
        render();
        fireEvent.click(await screen.findByRole('button', { name: 'Remove Cy Reviewer from Peer review' }));
        const peer = screen.getByRole('list', { name: 'Reviewers of Peer review' });
        await waitFor(() => expect(within(peer).queryByText('Cy Reviewer')).toBeNull());
        expect(await screen.findByText('Removed Cy Reviewer from Peer review.')).toBeInTheDocument();
        expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
        fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
        expect(await within(peer).findByText('Cy Reviewer')).toBeInTheDocument();
        // The round's own buttons, from the server's answer.
        expect(screen.getByRole('button', { name: 'Skip step: Peer review' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Withdraw the round' })).toBeInTheDocument();
        expect(screen.getByRole('combobox', { name: 'Add a reviewer to Peer review' })).toBeInTheDocument();
    });

    it('skips a step with the round\'s version, and names a step nobody is left to answer', async () => {
        const answer = review([round('r-1', 1, 'OPEN', [step('st-peer', 'Peer review', { status: 'OPEN', dueOn: '2026-11-25', noReviewersLeft: true })])], { skip: true });
        const { calls } = routes(answer, { [`POST ${BASE}/steps/st-peer/skip`]: { body: answer } });
        render();
        expect(await screen.findByRole('status')).toHaveTextContent('Nobody is left to ask at this step.');
        fireEvent.click(screen.getByRole('button', { name: 'Close step: Peer review' }));
        await waitFor(() => expect(calls.some((c) => c.path === `${BASE}/steps/st-peer/skip`)).toBe(true));
        expect(calls.find((c) => c.path === `${BASE}/steps/st-peer/skip`)!.ifMatch).toBe('"3"');
    });

    it('offers a first step on an item with no review to someone who edits work items', async () => {
        routes(review([], { editSteps: true }));
        render();
        expect(await screen.findByText('No review steps yet')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Add review step' })).toBeInTheDocument();
    });
});

describe('whom the item waits on', () => {
    it("is the open step's reviewers still asked, and nobody once no round is open", async () => {
        routes(review([round('r-1', 1, 'OPEN', [openStep([reviewer('u-bob'), reviewer('u-cy')])])], {}, { waitingOnReviewerIds: ['u-bob', 'u-cy'] }));
        const open = renderHook(() => useReviewWaitingOn(ITEM), { wrapper: Wrap });
        await waitFor(() => expect(open.result.current).toEqual({ stepName: 'Peer review', userIds: ['u-bob', 'u-cy'] }));
        open.unmount();
        const { calls } = routes(review([round('r-1', 1, 'PLANNED', [step('st-1', 'Peer review')])]));
        const planned = renderHook(() => useReviewWaitingOn(ITEM), { wrapper: Wrap });
        await waitFor(() => expect(calls.some((c) => c.path === BASE)).toBe(true));
        expect(planned.result.current).toBeNull();
    });
});
