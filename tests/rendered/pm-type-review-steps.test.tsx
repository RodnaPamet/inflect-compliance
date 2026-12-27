/**
 * The PM module's settings → a work item type → Review steps (Islestone module
 * A13d4), rendered: the type's default steps with whom each names, members and
 * the workspace's recipient lists (A13e), the step
 * editor, reordering, removal through the undo toast, and "Review must finish
 * before Done", each write the whole set; every write offered only with the
 * server's `manageWorkConfig`; refusals shown as the server words them; and
 * the ways there. Queries by role and label; jest-axe on each state.
 *
 * Islestone's `tests/rendered/type-review-steps.test.tsx` (2.8c), same
 * licensor; its owner decisions 149 and 159.
 */
import * as React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { axe } from 'jest-axe';
import { Toaster } from 'sonner';
import { SWRConfig } from 'swr';

jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock());
jest.mock('next/navigation', () => {
    const router = { push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() };
    return { useParams: () => ({ tenantSlug: 'acme' }), useRouter: () => router, usePathname: () => '/t/acme/admin/pm/work-item-types/ty-feature/review-steps', useSearchParams: () => new URLSearchParams() };
});
// The step editor's chunk, loaded at once.
jest.mock('next/dynamic', () => (load: () => Promise<React.ComponentType>) => {
    const Lazy = React.lazy(async () => ({ default: await load() }));
    return function Dynamic(props: Record<string, unknown>) {
        return (
            <React.Suspense fallback={null}>
                <Lazy {...props} />
            </React.Suspense>
        );
    };
});

import { WorkItemTypeFieldsSettings } from '@/components/pm/settings/WorkItemTypeFieldsSettings';
import { WorkItemTypeReviewStepsSettings } from '@/components/pm/settings/WorkItemTypeReviewStepsSettings';
import { WorkItemTypesSettings } from '@/components/pm/settings/WorkItemTypesSettings';
import type { PmSettingsAffordances } from '@/components/pm/settings/settings-data';
import { __resetPendingUndoToastsForTest } from '@/components/ui/hooks/use-toast-with-undo';
import { KeyboardShortcutProvider } from '@/lib/hooks/use-keyboard-shortcut';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import type { TypeReviewStepsData } from '@/lib/pm/work-items/types';
import { TenantProvider } from '@/lib/tenant-context-provider';

const ALL: PmSettingsAffordances = { manageWorkConfig: true, createProject: true, editProject: true, archiveProject: true, manageCustomFields: true };
const NONE: PmSettingsAffordances = { manageWorkConfig: false, createProject: false, editProject: false, archiveProject: false, manageCustomFields: false };

const TYPES = [
    { id: 'ty-feature', name: 'Feature', archivedAt: null, reviewRequiredForDone: true },
    { id: 'ty-bug', name: 'Bug', archivedAt: null, reviewRequiredForDone: false },
];
const PATH = '/pm/work-item-types/ty-feature/review-steps';
const MEMBERS = [
    { id: 'u-bob', name: 'Bob Builder', email: 'bob@example.com', image: null },
    { id: 'u-cy', name: 'Cy Reviewer', email: 'cy@example.com', image: null },
];
const LISTS = [
    { id: 'rl-legal', projectId: null, name: 'Legal team', description: null, archived: false, memberUserIds: ['u-cy'], createdAt: '2026-11-01T10:00:00.000Z', updatedAt: '2026-11-01T10:00:00.000Z' },
];

function data(over: Partial<TypeReviewStepsData> = {}): TypeReviewStepsData {
    return {
        typeId: 'ty-feature',
        reviewRequiredForDone: false,
        steps: [
            { id: 's-1', position: 1, name: 'Peer review', mode: 'ALL', dueInWorkingDays: 2, memberIds: ['u-bob'], recipientListIds: [], lists: [] },
            { id: 's-2', position: 2, name: 'Legal', mode: 'ANY', dueInWorkingDays: 3, memberIds: ['u-cy'], recipientListIds: [], lists: [] },
        ],
        ...over,
    };
}

type Answer = { status?: number; body: unknown };

/** The routes the pages call, each with its answer, and every call they made. */
function installFetch(answers: Record<string, Answer>) {
    const calls: Array<{ method: string; path: string; body: unknown }> = [];
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const method = init?.method ?? 'GET';
        const path = new URL(String(input).replace(/^.*\/api\/t\/acme/, 'http://x')).pathname;
        calls.push({ method, path, body: init?.body ? JSON.parse(String(init.body)) : undefined });
        const { status = 200, body } = answers[`${method} ${path}`] ?? { status: 404, body: { error: { code: 'NOT_FOUND', message: 'Not found' } } };
        const text = JSON.stringify(body);
        return { ok: status < 400, status, url: String(input), headers: new Headers(), json: async () => JSON.parse(text), text: async () => text } as Response;
    }) as unknown as typeof fetch;
    return { calls };
}

const routes = (answer: TypeReviewStepsData, more: Record<string, Answer> = {}) =>
    installFetch({ [`GET ${PATH}`]: { body: answer }, 'GET /pm/work-item-types': { body: TYPES }, 'GET /pm/members': { body: MEMBERS }, 'GET /pm/recipient-lists': { body: LISTS }, ...more });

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

/** Inside a `main`, as the admin console renders a page: its `header` is then no page banner. */
const show = (ui: React.ReactElement) => render(<main>{ui}</main>, { wrapper: Wrap });

/** The table's trailing header cell is empty by design. */
const axeTable = (container: Element) => axe(container, { rules: { 'empty-table-header': { enabled: false } } });

beforeEach(() => {
    __resetPendingUndoToastsForTest();
    jest.useRealTimers();
});

describe("a type's review steps", () => {
    it('lists the steps with whom each names and the Done switch; no axe violations', async () => {
        routes(data());
        const { container } = show(<WorkItemTypeReviewStepsSettings typeId="ty-feature" affordances={ALL} />);
        expect(await screen.findByRole('heading', { level: 1, name: 'Feature review steps' })).toBeInTheDocument();
        const table = await screen.findByTestId('pm-settings-type-review-steps-table');
        expect(await within(table).findByText('Peer review')).toBeInTheDocument();
        expect(within(table).getByText('All must sign off')).toBeInTheDocument();
        expect(within(table).getByText('Any one signs off')).toBeInTheDocument();
        expect(within(table).getByRole('columnheader', { name: 'Due in working days' })).toBeInTheDocument();
        expect(await within(table).findByText('Bob Builder')).toBeInTheDocument();
        expect(within(table).getByText('Cy Reviewer')).toBeInTheDocument();
        expect(screen.getByRole('switch', { name: 'Review must finish before an item of the type Feature moves to Done' })).not.toBeChecked();
        expect(await axeTable(container)).toHaveNoViolations();
    });

    it('turns the Done check on with the whole set, and says when there are no default steps', async () => {
        const on = data({ reviewRequiredForDone: true });
        const { calls } = routes(data(), { [`PUT ${PATH}`]: { body: on } });
        show(<WorkItemTypeReviewStepsSettings typeId="ty-feature" affordances={ALL} />);
        await screen.findByText('Peer review');
        fireEvent.click(screen.getByRole('switch', { name: /moves to Done/ }));
        await waitFor(() => expect(calls.some((c) => c.method === 'PUT')).toBe(true));
        expect(calls.find((c) => c.method === 'PUT')!.body).toEqual({
            reviewRequiredForDone: true,
            steps: [
                { name: 'Peer review', mode: 'ALL', dueInWorkingDays: 2, memberIds: ['u-bob'], recipientListIds: [] },
                { name: 'Legal', mode: 'ANY', dueInWorkingDays: 3, memberIds: ['u-cy'], recipientListIds: [] },
            ],
        });
        expect(await screen.findByRole('switch', { name: /moves to Done/ })).toBeChecked();
    });

    it('names a required type with no default steps', async () => {
        routes(data({ reviewRequiredForDone: true, steps: [] }));
        const { container } = show(<WorkItemTypeReviewStepsSettings typeId="ty-feature" affordances={ALL} />);
        expect(await screen.findByRole('note')).toHaveTextContent('This type has no default review steps');
        expect(screen.getByText('No default review steps. New items of this type start with none')).toBeInTheDocument();
        expect(await axeTable(container)).toHaveNoViolations();
    });

    it('adds a step through the editor, which refuses a step that names nobody', async () => {
        const { calls } = routes(data({ steps: [] }), { [`PUT ${PATH}`]: { body: data() } });
        show(<WorkItemTypeReviewStepsSettings typeId="ty-feature" affordances={ALL} />);
        fireEvent.click(await screen.findByRole('button', { name: 'Review step' }));
        const dialog = await screen.findByRole('dialog', { name: 'New review step' });
        fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Sign-off' } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Save step' }));
        expect(await within(dialog).findByRole('alert')).toHaveTextContent('Name at least one reviewer or recipient list.');
        expect(calls.some((c) => c.method === 'PUT')).toBe(false);
        fireEvent.click(within(dialog).getByRole('combobox', { name: 'Reviewers' }));
        fireEvent.click(await screen.findByRole('option', { name: 'Cy Reviewer' }));
        fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Save step' }));
        await waitFor(() => expect(calls.some((c) => c.method === 'PUT')).toBe(true));
        expect(calls.find((c) => c.method === 'PUT')!.body).toEqual({ reviewRequiredForDone: false, steps: [{ name: 'Sign-off', mode: 'ALL', dueInWorkingDays: 3, memberIds: ['u-cy'], recipientListIds: [] }] });
    });

    it("names the workspace's lists only, shows a step's lists beside its members, and sends the ones it already had", async () => {
        const [peer, legal] = data().steps;
        const listed = data({ steps: [peer!, { ...legal!, memberIds: [], recipientListIds: ['rl-old'], lists: [{ id: 'rl-old', name: 'Old board', archived: true }] }] });
        const { calls } = routes(listed, { [`PUT ${PATH}`]: { body: listed } });
        const { baseElement } = show(<WorkItemTypeReviewStepsSettings typeId="ty-feature" affordances={ALL} />);
        expect(await screen.findByText('Old board (archived list, not copied)')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Edit the review step Peer review' }));
        const dialog = await screen.findByRole('dialog', { name: 'Edit review step' });
        fireEvent.click(within(dialog).getByRole('combobox', { name: 'Recipient lists' }));
        fireEvent.click(await screen.findByRole('option', { name: 'Legal team' }));
        fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
        expect(await axe(baseElement, { rules: { region: { enabled: false }, 'empty-table-header': { enabled: false } } })).toHaveNoViolations();
        fireEvent.click(within(dialog).getByRole('button', { name: 'Save step' }));
        await waitFor(() => expect(calls.some((c) => c.method === 'PUT')).toBe(true));
        const { steps } = calls.find((c) => c.method === 'PUT')!.body as { steps: Array<{ memberIds: string[]; recipientListIds: string[] }> };
        expect(steps.map((s) => [s.memberIds, s.recipientListIds])).toEqual([[['u-bob'], ['rl-legal']], [[], ['rl-old']]]);
    });

    it('moves a step down with the whole set in the new order', async () => {
        const { calls } = routes(data(), { [`PUT ${PATH}`]: { body: data() } });
        show(<WorkItemTypeReviewStepsSettings typeId="ty-feature" affordances={ALL} />);
        expect(await screen.findByRole('button', { name: 'Move down: review step Peer review' })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Move up: review step Peer review' })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Move down: review step Peer review' }));
        await waitFor(() => expect(calls.some((c) => c.method === 'PUT')).toBe(true));
        expect((calls.find((c) => c.method === 'PUT')!.body as { steps: Array<{ name: string }> }).steps.map((s) => s.name)).toEqual(['Legal', 'Peer review']);
    });

    it('removes a step through the undo toast: nothing is sent, and Undo puts it back', async () => {
        const { calls } = routes(data(), { [`PUT ${PATH}`]: { body: data() } });
        show(<WorkItemTypeReviewStepsSettings typeId="ty-feature" affordances={ALL} />);
        fireEvent.click(await screen.findByRole('button', { name: 'Remove the review step Legal' }));
        await waitFor(() => expect(screen.queryByText('Cy Reviewer')).toBeNull());
        expect(await screen.findByText('Review step Legal removed')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
        expect(await screen.findByText('Cy Reviewer')).toBeInTheDocument();
        await act(async () => {
            await new Promise((r) => setTimeout(r, 50));
        });
        expect(calls.some((c) => c.method === 'PUT')).toBe(false);
    });

    it("offers no other write while a removal can still be taken back: each sends the whole set", async () => {
        const [peer, legal] = data().steps;
        const three = data({ steps: [peer!, legal!, { ...legal!, id: 's-3', position: 3, name: 'Release' }] });
        const { calls } = routes(three, { [`PUT ${PATH}`]: { body: three } });
        show(<WorkItemTypeReviewStepsSettings typeId="ty-feature" affordances={ALL} />);
        await screen.findByRole('button', { name: 'Remove the review step Legal' });
        // The names of the members come after the rows, and the rows are then made anew.
        await screen.findByText('Bob Builder');
        const others = () => [
            screen.getByRole('switch', { name: /moves to Done/ }),
            screen.getByRole('button', { name: 'Review step' }),
            screen.getByRole('button', { name: 'Edit the review step Peer review' }),
            screen.getByRole('button', { name: 'Move down: review step Peer review' }),
            screen.getByRole('button', { name: 'Move up: review step Release' }),
            screen.getByRole('button', { name: 'Remove the review step Peer review' }),
        ];
        for (const control of others()) expect(control).toBeEnabled();
        fireEvent.click(screen.getByRole('button', { name: 'Remove the review step Legal' }));
        await waitFor(() => expect(screen.queryByRole('button', { name: 'Remove the review step Legal' })).toBeNull());
        for (const control of others()) expect(control).toBeDisabled();
        fireEvent.click(screen.getByRole('switch', { name: /moves to Done/ }));
        fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
        expect(await screen.findByRole('button', { name: 'Remove the review step Legal' })).toBeInTheDocument();
        for (const control of others()) expect(control).toBeEnabled();
        expect(calls.some((c) => c.method === 'PUT')).toBe(false);
    });

    it("shows a refusal as the server words it", async () => {
        routes(data(), {
            [`PUT ${PATH}`]: { status: 400, body: { error: { code: 'BAD_REQUEST', message: 'A default reviewer must be an active member who can see projects.', details: { reason: 'REVIEWER_NOT_ELIGIBLE' } } } },
        });
        show(<WorkItemTypeReviewStepsSettings typeId="ty-feature" affordances={ALL} />);
        await screen.findByText('Peer review');
        fireEvent.click(screen.getByRole('switch', { name: /moves to Done/ }));
        expect(await screen.findByText('A default reviewer must be an active member who can see projects.')).toBeInTheDocument();
    });

    it('offers no write to a viewer the server says may not manage; no axe violations', async () => {
        routes(data({ reviewRequiredForDone: true }));
        const { container } = show(<WorkItemTypeReviewStepsSettings typeId="ty-feature" affordances={NONE} />);
        await screen.findByText('Peer review');
        expect(screen.queryByRole('button', { name: 'Review step' })).toBeNull();
        expect(screen.queryByRole('button', { name: /Remove the review step/ })).toBeNull();
        expect(screen.getByRole('switch', { name: /moves to Done/ })).toBeDisabled();
        expect(screen.getByRole('switch', { name: /moves to Done/ })).toBeChecked();
        expect(await axeTable(container)).toHaveNoViolations();
    });
});

describe('the way to a type\'s review steps', () => {
    it('the types list links each type to its review steps and marks the ones that hold Done', async () => {
        installFetch({ 'GET /pm/work-item-types': { body: TYPES } });
        show(<WorkItemTypesSettings affordances={ALL} />);
        expect(await screen.findByRole('link', { name: 'Review steps of Feature' })).toHaveAttribute('href', '/t/acme/admin/pm/work-item-types/ty-feature/review-steps');
        expect(screen.getByRole('link', { name: 'Review steps of Bug' })).toBeInTheDocument();
        expect(screen.getAllByText('Required before Done')).toHaveLength(1);
    });

    it("a type's fields page links to its review steps", async () => {
        installFetch({ 'GET /pm/work-item-types': { body: TYPES }, 'GET /pm/work-item-types/ty-feature/fields': { body: { typeId: 'ty-feature', fields: [] } } });
        show(<WorkItemTypeFieldsSettings typeId="ty-feature" affordances={NONE} />);
        expect(await screen.findByRole('link', { name: 'Review steps' })).toHaveAttribute('href', '/t/acme/admin/pm/work-item-types/ty-feature/review-steps');
    });
});
