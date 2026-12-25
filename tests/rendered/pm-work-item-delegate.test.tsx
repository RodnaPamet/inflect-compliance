/**
 * A work item's agent on its page (Islestone module 6.3b), rendered: the row
 * among the properties, where somebody who may hand work over picks an agent,
 * is told what will follow and says what it should do; and the section with the
 * agent's session: its words as text and never as markup, its question and the
 * box to answer it, stopping it, handing the item over again, and the earlier
 * sessions. Every control follows the server's `affordances`, and a write names
 * the version the person read. Queries are by role and label; jest-axe on the
 * states people meet.
 */
import * as React from 'react';
import { fireEvent, render as renderUi, screen, waitFor, within } from '@testing-library/react';
import { axe } from 'jest-axe';
import { Toaster } from 'sonner';
import { SWRConfig } from 'swr';

let mockLocale: 'en' | 'bg' = 'en';
jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock(() => mockLocale));
jest.mock('next/navigation', () => {
    const router = { push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() };
    return { useParams: () => ({ tenantSlug: 'acme' }), useRouter: () => router, usePathname: () => '/t/acme/pm/work-items/WEB-1', useSearchParams: () => new URLSearchParams() };
});

import { WorkConfigProvider } from '@/components/pm/work-items/data/use-work-config';
import { DelegatePanel } from '@/components/pm/work-items/detail/DelegatePanel';
import { DelegateProperty } from '@/components/pm/work-items/detail/DelegateProperty';
import { KeyboardShortcutProvider } from '@/lib/hooks/use-keyboard-shortcut';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import type { DelegateEntryDto, DelegateSessionDto, WorkItemDelegateDto } from '@/lib/pm/delegate/types';
import type { WorkItemDetailData } from '@/lib/pm/work-items/types';
import { TenantProvider } from '@/lib/tenant-context-provider';

const ITEM = 'wi-1';
const BASE = `/pm/work-items/${ITEM}/delegate`;
const PEOPLE = [
    { id: 'u-ada', name: 'Ada Owner', email: 'ada@example.com', image: null },
    { id: 'u-bob', name: 'Bob Builder', email: 'bob@example.com', image: null },
];
const OPTIONS = [
    { id: 'ag-1', name: 'Helper', ownerUserId: 'u-ada', runsHere: false },
    { id: 'ag-2', name: 'Second', ownerUserId: 'u-ada', runsHere: true },
];

const entry = (seq: number, kind: DelegateEntryDto['kind'], text: string, over: Partial<DelegateEntryDto> = {}): DelegateEntryDto => ({
    id: `en-${seq}`,
    seq,
    kind,
    text,
    authorUserId: kind === 'PROMPT' ? 'u-bob' : null,
    proposalId: null,
    createdAt: new Date('2026-12-03T09:00:00.000Z'),
    ...over,
});
const session = (over: Partial<DelegateSessionDto> = {}): DelegateSessionDto => ({
    id: 'se-1',
    agent: { id: 'ag-1', name: 'Helper' },
    status: 'ACTIVE',
    startedByUserId: 'u-bob',
    createdAt: new Date('2026-12-03T08:00:00.000Z'),
    pickedUpAt: new Date('2026-12-03T08:30:00.000Z'),
    lastSignAt: new Date('2026-12-03T08:30:00.000Z'),
    endedAt: null,
    endReason: null,
    endedByUserId: null,
    entries: [],
    earlierEntries: 0,
    runsHere: false,
    run: null,
    startRefusal: null,
    ...over,
});
const ended = (over: Partial<DelegateSessionDto> = {}) => session({ status: 'COMPLETE', endReason: 'FINISHED', endedAt: new Date('2026-12-04T08:00:00.000Z'), ...over });
const answerOf = (sessions: DelegateSessionDto[], over: Partial<WorkItemDelegateDto> = {}): WorkItemDelegateDto => ({
    delegate: { id: 'ag-1', name: 'Helper', ready: true },
    sessions,
    affordances: { delegate: true, steer: true },
    ...over,
});
const NOBODY = answerOf([], { delegate: null });
const item = (over: Partial<WorkItemDetailData> = {}) =>
    ({ id: ITEM, key: 'WEB-1', title: 'Order the boards', version: 7, assigneeId: 'u-ada', stateCategory: 'STARTED', delegate: { agentId: 'ag-1', name: 'Helper', status: 'ACTIVE' }, labelIds: [], ...over }) as unknown as WorkItemDetailData;

type Answer = { status?: number; body: unknown };

/** The routes the page calls, each with its answer, and every call it made. */
function routes(answer: WorkItemDelegateDto, more: Record<string, Answer> = {}) {
    const calls: Array<{ method: string; path: string; body: unknown; ifMatch: string | null }> = [];
    const all: Record<string, Answer> = { [`GET ${BASE}`]: { body: answer }, 'GET /pm/members': { body: PEOPLE }, 'GET /pm/delegates': { body: { items: OPTIONS } }, ...more };
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const method = init?.method ?? 'GET';
        const path = new URL(String(input).replace(/^.*\/api\/t\/acme/, 'http://x')).pathname;
        calls.push({ method, path, body: init?.body ? JSON.parse(String(init.body)) : undefined, ifMatch: (init?.headers as Record<string, string> | undefined)?.['If-Match'] ?? null });
        const { status = 200, body } = all[`${method} ${path}`] ?? { status: 404, body: { error: { code: 'NOT_FOUND', message: 'Not found' } } };
        const text = JSON.stringify(body);
        return { ok: status < 400, status, url: String(input), headers: new Headers(), json: async () => JSON.parse(text), text: async () => text } as Response;
    }) as unknown as typeof fetch;
    return { calls, writes: () => calls.filter((c) => c.method !== 'GET') };
}

function render(ui: React.ReactElement, { role = 'EDITOR', assign = true }: { role?: 'EDITOR' | 'ADMIN'; assign?: boolean } = {}) {
    const config = { states: [], types: [], labels: [], projects: [], teams: [], cycles: [], milestones: [] } as unknown as React.ComponentProps<typeof WorkConfigProvider>['config'];
    const affordances = { assign } as React.ComponentProps<typeof WorkConfigProvider>['affordances'];
    return renderUi(ui, {
        wrapper: ({ children }: { children: React.ReactNode }) => (
            <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
                <TenantProvider
                    value={{
                        userId: 'u-ada',
                        tenantId: 't-1',
                        tenantSlug: 'acme',
                        tenantName: 'Acme',
                        role,
                        membershipRole: role,
                        permissions: { canRead: true, canWrite: true, canAdmin: false, canAudit: false, canExport: true },
                        appPermissions: withModuleRoles(getPermissionsForRole(role), { PM: 'MEMBER' } as never),
                        modules: { processCanvas: false, pm: true },
                    }}
                >
                    <KeyboardShortcutProvider>
                        <WorkConfigProvider config={config} affordances={affordances}>
                            {children}
                        </WorkConfigProvider>
                    </KeyboardShortcutProvider>
                    <Toaster />
                </TenantProvider>
            </SWRConfig>
        ),
    });
}

/** Open the agent picker and choose. */
async function pick(name: string) {
    fireEvent.click(await screen.findByLabelText('Delegate'));
    fireEvent.click(await screen.findByRole('option', { name }));
}

beforeEach(() => {
    mockLocale = 'en';
});

describe('the agent among the properties', () => {
    it('hands the item to an agent with what it should do, at the version read, and says that the item becomes theirs', async () => {
        const { writes } = routes(NOBODY, { [`PUT ${BASE}`]: { body: answerOf([session({ status: 'PENDING' })]) } });
        render(<DelegateProperty item={item({ delegate: null, assigneeId: null })} />);
        await pick('Helper');
        const dialog = await screen.findByRole('dialog', { name: 'Hand this work item to Helper' });
        expect(within(dialog).getByText(/Nobody is assigned to this item, so it will be assigned to you/)).toBeInTheDocument();
        expect(within(dialog).queryByText(/will stop/)).toBeNull();
        expect(await axe(dialog)).toHaveNoViolations();
        fireEvent.change(within(dialog).getByLabelText('What the agent should do'), { target: { value: 'Ask three suppliers.' } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Hand over' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        expect(writes()).toEqual([{ method: 'PUT', path: BASE, body: { agentId: 'ag-1', text: 'Ask three suppliers.' }, ifMatch: '"7"' }]);
        expect(await screen.findByLabelText('Delegate')).toHaveTextContent('Helper');
    });

    it('warns that an agent at work stops, and keeps the text when the server refuses', async () => {
        const message = 'This agent cannot be handed work now.';
        routes(answerOf([session()]), { [`PUT ${BASE}`]: { status: 409, body: { error: { code: 'CONFLICT', message, details: { reason: 'DELEGATE_NOT_AVAILABLE' } } } } });
        render(<DelegateProperty item={item()} />);
        await pick('Second');
        const dialog = await screen.findByRole('dialog', { name: 'Hand this work item to Second' });
        expect(within(dialog).getByText('Helper is working on this item now and will stop.')).toBeInTheDocument();
        expect(within(dialog).queryByText(/assigned to you/)).toBeNull();
        const text = within(dialog).getByLabelText('What the agent should do');
        fireEvent.change(text, { target: { value: 'Go on from here' } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Hand over' }));
        expect(await within(dialog).findByRole('alert')).toHaveTextContent(message);
        expect(text).toHaveValue('Go on from here');
    });

    it('takes the agent off with "No agent", at the version read', async () => {
        const { writes } = routes(answerOf([session()]), { [`DELETE ${BASE}`]: { body: NOBODY } });
        render(<DelegateProperty item={item()} />);
        await pick('No agent');
        await waitFor(() => expect(writes()).toEqual([{ method: 'DELETE', path: BASE, body: undefined, ifMatch: '"7"' }]));
        await waitFor(() => expect(screen.getByLabelText('Delegate')).toHaveTextContent('No agent'));
    });

    it('is only read by somebody who may not hand work over, and on a closed item', async () => {
        const { calls } = routes(answerOf([session()], { affordances: { delegate: false, steer: true } }));
        const { unmount } = render(<DelegateProperty item={item()} />);
        expect(await screen.findByText('Helper')).toBeInTheDocument();
        expect(screen.getByText('Working')).toBeInTheDocument();
        await waitFor(() => expect(calls.some((c) => c.path === BASE)).toBe(true));
        expect(screen.queryByRole('combobox')).toBeNull();
        expect(calls.some((c) => c.path === '/pm/delegates')).toBe(false);
        unmount();

        const closed = routes(answerOf([ended()]));
        render(<DelegateProperty item={item({ stateCategory: 'DONE', delegate: { agentId: 'ag-1', name: 'Helper', status: null } })} />);
        expect(await screen.findByText('Helper')).toBeInTheDocument();
        await waitFor(() => expect(closed.calls.some((c) => c.path === BASE)).toBe(true));
        expect(closed.calls.some((c) => c.path === '/pm/delegates')).toBe(false);
    });

    it('is no row where the workspace has no agent to hand work to', async () => {
        const { calls } = routes(NOBODY, { 'GET /pm/delegates': { body: { items: [] } } });
        render(<DelegateProperty item={item({ delegate: null })} />);
        await waitFor(() => expect(calls.some((c) => c.path === '/pm/delegates')).toBe(true));
        expect(screen.queryByText('Delegate')).toBeNull();
    });
});

describe('the agent session', () => {
    const asks = session({
        status: 'AWAITING_INPUT',
        earlierEntries: 2,
        entries: [
            entry(3, 'PROMPT', 'Order the boards, please.'),
            entry(4, 'ACTION', 'Proposed a comment.', { proposalId: 'pp-9' }),
            entry(5, 'QUESTION', 'Which floor?\n<b>Third</b> or [second](https://evil.example)?'),
        ],
    });

    it('shows what was written, by whom, as text; the question waits, and its answer is sent; no axe violations', async () => {
        const { writes } = routes(answerOf([asks]), { [`POST ${BASE}/messages`]: { body: answerOf([session({ entries: [...asks.entries, entry(6, 'PROMPT', 'The third.')] })]) } });
        const { container } = render(<DelegatePanel item={item()} />);
        expect(await screen.findByRole('heading', { level: 2, name: 'Agent session' })).toBeInTheDocument();
        expect(await screen.findByText(/^Handed over by Bob Builder on /)).toBeInTheDocument();
        expect(screen.getByRole('status')).toHaveTextContent('Helper is waiting for an answer.');
        expect(screen.getByText('2 earlier entries are not shown')).toBeInTheDocument();
        const list = screen.getByRole('list', { name: 'What Helper and people wrote' });
        const [prompt, action, question] = within(list).getAllByRole('listitem');
        expect(prompt).toHaveTextContent(/^Bob Builder.*Order the boards, please\.$/);
        expect(action).toHaveTextContent('Helper');
        expect(within(action!).getByText('With a proposal that waits for approval or was decided')).toBeInTheDocument();
        expect(question).toHaveTextContent('<b>Third</b> or [second](https://evil.example)?');
        expect(within(list).queryByRole('link')).toBeNull();
        expect(await axe(container)).toHaveNoViolations();

        const box = screen.getByLabelText('Your answer');
        expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
        fireEvent.change(box, { target: { value: 'The third.' } });
        fireEvent.click(screen.getByRole('button', { name: 'Send' }));
        expect(await screen.findByText('The third.', { selector: 'li p' })).toBeInTheDocument();
        expect(writes()).toEqual([{ method: 'POST', path: `${BASE}/messages`, body: { text: 'The third.' }, ifMatch: null }]);
        expect(screen.getByLabelText('Message to the agent')).toHaveValue('');
        expect(screen.queryByRole('status')).toBeNull();
    });

    it('leads whoever may read the proposals to the one an action names', async () => {
        routes(answerOf([asks]));
        render(<DelegatePanel item={item()} />, { role: 'ADMIN' });
        expect(await screen.findByRole('link', { name: 'Open the proposal' })).toHaveAttribute('href', '/t/acme/agents/proposals?proposal=pp-9');
    });

    it('keeps an answer the server refuses in the box, with the reason', async () => {
        const message = 'No agent is working on this item now.';
        routes(answerOf([asks]), { [`POST ${BASE}/messages`]: { status: 409, body: { error: { code: 'CONFLICT', message, details: { reason: 'DELEGATE_NOT_WORKING' } } } } });
        render(<DelegatePanel item={item()} />);
        const box = await screen.findByLabelText('Your answer');
        fireEvent.change(box, { target: { value: 'Too late' } });
        fireEvent.click(screen.getByRole('button', { name: 'Send' }));
        expect(await screen.findByRole('alert')).toHaveTextContent(message);
        expect(box).toHaveValue('Too late');
    });

    it('is stopped, says who did it, and is handed over again from there', async () => {
        const stopped = answerOf([ended({ endReason: 'ENDED_BY_PERSON', endedByUserId: 'u-ada' })]);
        const { writes } = routes(answerOf([session()]), { [`POST ${BASE}/stop`]: { body: stopped }, [`PUT ${BASE}`]: { body: answerOf([session({ id: 'se-2', status: 'PENDING' }), ...stopped.sessions]) } });
        render(<DelegatePanel item={item()} />);
        fireEvent.click(await screen.findByRole('button', { name: 'Stop the agent' }));
        expect(await screen.findByText(/^Stopped by Ada Owner on /)).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Stop the agent' })).toBeNull();
        expect(screen.queryByRole('textbox')).toBeNull();

        fireEvent.click(screen.getByRole('button', { name: 'Hand over again' }));
        fireEvent.click(within(await screen.findByRole('dialog', { name: 'Hand this work item to Helper' })).getByRole('button', { name: 'Hand over' }));
        expect(await screen.findByText('Waiting to start')).toBeInTheDocument();
        expect(writes().at(-1)).toEqual({ method: 'PUT', path: BASE, body: { agentId: 'ag-1', text: null }, ifMatch: '"7"' });
        // The stopped one is among the earlier sessions, with its end.
        expect(screen.getByRole('heading', { level: 3, name: 'Earlier agent sessions' })).toBeInTheDocument();
        expect(screen.getByText(/^Helper: Stopped by Ada Owner on /)).toBeInTheDocument();
    });

    it('lets the assignee answer, stop and take the agent off, and a reader only read', async () => {
        const { writes } = routes(answerOf([session()], { affordances: { delegate: false, steer: true } }), { [`DELETE ${BASE}`]: { body: answerOf([ended()], { delegate: null, affordances: { delegate: false, steer: true } }) } });
        const { unmount } = render(<DelegatePanel item={item()} />);
        expect(await screen.findByRole('button', { name: 'Stop the agent' })).toBeInTheDocument();
        expect(screen.getByLabelText('Message to the agent')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Take the agent off this item' }));
        await waitFor(() => expect(screen.queryByRole('button')).toBeNull());
        expect(writes()).toEqual([{ method: 'DELETE', path: BASE, body: undefined, ifMatch: '"7"' }]);
        unmount();

        routes(answerOf([asks], { affordances: { delegate: false, steer: false } }));
        render(<DelegatePanel item={item()} />);
        expect(await screen.findByRole('list', { name: 'What Helper and people wrote' })).toBeInTheDocument();
        expect(screen.queryByRole('button')).toBeNull();
        expect(screen.queryByRole('textbox')).toBeNull();
    });

    it('offers no second hand-over on a closed item, nor for an agent that cannot work, and is nothing where there never was one', async () => {
        routes(answerOf([ended({ endReason: 'ITEM_CLOSED' })]));
        const first = render(<DelegatePanel item={item({ stateCategory: 'DONE' })} />);
        expect(await screen.findByText(/^Ended on .*, when the item was closed$/)).toBeInTheDocument();
        expect(screen.queryByRole('button')).toBeNull();
        first.unmount();

        routes(answerOf([ended({ endReason: 'KILLED', status: 'ERROR' })], { delegate: { id: 'ag-1', name: 'Helper', ready: false } }));
        const second = render(<DelegatePanel item={item()} />);
        expect(await screen.findByText('This agent cannot take work now.')).toBeInTheDocument();
        expect(screen.queryByRole('button')).toBeNull();
        second.unmount();

        const { calls } = routes(NOBODY);
        render(<DelegatePanel item={item({ delegate: null })} />);
        await waitFor(() => expect(calls.some((c) => c.path === BASE)).toBe(true));
        expect(screen.queryByTestId('pm-delegate-panel')).toBeNull();
    });

    it('speaks Bulgarian', async () => {
        mockLocale = 'bg';
        routes(answerOf([asks, ended({ id: 'se-0' })]));
        render(<DelegatePanel item={item()} />);
        expect(await screen.findByRole('heading', { level: 2, name: 'Сесия на агент' })).toBeInTheDocument();
        expect(screen.getByRole('status')).toHaveTextContent('Helper чака отговор.');
        expect(screen.getByText('Въпрос')).toBeInTheDocument();
        expect(screen.getByText(/^Helper: Завърши на /)).toBeInTheDocument();
    });
});
