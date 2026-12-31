/**
 * A work item's agent on its page (Islestone module 6.3b), rendered: the row
 * among the properties, where somebody who may hand work over picks an agent,
 * is told what will follow and says what it should do; and the section with the
 * agent's session: its words as text and never as markup, its question and the
 * box to answer it, stopping it, handing the item over again, and the earlier
 * sessions. Every control follows the server's `affordances`, and a write names
 * the version the person read. Of an agent that runs here (6.3c2): the picker and
 * the hand-over say when it starts, and the section says what its run is doing,
 * leads to the run, says why it did not start or how it ended, and is read again
 * while it works. Queries are by role and label; jest-axe on the states people
 * meet.
 */
import * as React from 'react';
import { act, fireEvent, render as renderUi, screen, waitFor, within } from '@testing-library/react';
import { axe } from 'jest-axe';
import { Toaster } from 'sonner';
import { SWRConfig } from 'swr';

let mockLocale: 'en' | 'bg' = 'en';
jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock(() => mockLocale));
jest.mock('next/navigation', () => {
    const router = { push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() };
    return { useParams: () => ({ tenantSlug: 'acme' }), useRouter: () => router, usePathname: () => '/t/acme/pm/work-items/WEB-1', useSearchParams: () => new URLSearchParams() };
});

import { RUN_REREAD_MS } from '@/components/pm/work-items/data/use-delegate';
import { WorkConfigProvider } from '@/components/pm/work-items/data/use-work-config';
import { DelegatePanel } from '@/components/pm/work-items/detail/DelegatePanel';
import { DelegateProperty } from '@/components/pm/work-items/detail/DelegateProperty';
import { KeyboardShortcutProvider } from '@/lib/hooks/use-keyboard-shortcut';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { MODULE_RUN_REFUSALS, type ModuleRunRefusal } from '@/lib/modules/agent-run-types';
import { delegateTextMax } from '@/lib/pm/delegate/doing';
import { PROPOSAL_SAID, type DelegateEntryDto, type DelegateSessionDto, type WorkItemDelegateDto } from '@/lib/pm/delegate/types';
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
    proposalId: null, commentId: null, commentDeleted: false,
    createdAt: new Date('2026-12-03T09:00:00.000Z'),
    ...over,
});
const session = (over: Partial<DelegateSessionDto> = {}): DelegateSessionDto => ({
    id: 'se-1',
    agent: { id: 'ag-1', name: 'Helper' },
    status: 'ACTIVE',
    startedByUserId: 'u-bob',
    startedByRule: null,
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
    tokensUsed: null,
    startRefusal: null,
    ...over,
});
/** The session of an agent that runs here, at work. */
const here = (over: Partial<DelegateSessionDto> = {}) => session({ runsHere: true, run: { id: null, state: 'WORKING' }, ...over });
const ended = (over: Partial<DelegateSessionDto> = {}) => session({ status: 'COMPLETE', endReason: 'FINISHED', endedAt: new Date('2026-12-04T08:00:00.000Z'), ...over });
const answerOf = (sessions: DelegateSessionDto[], over: Partial<WorkItemDelegateDto> = {}): WorkItemDelegateDto => ({
    delegate: { id: 'ag-1', name: 'Helper', ready: true },
    sessions,
    proposals: [],
    affordances: { delegate: true, steer: true, decide: true },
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
    // An agent's option says in a second line where it works.
    fireEvent.click(await screen.findByRole('option', { name: new RegExp(`^${name}`) }));
}

beforeEach(() => {
    mockLocale = 'en';
});

describe('a session a rule began (6.3d)', () => {
    const byRule = (name: string | null) => session({ startedByRule: { id: 'r-1', name }, entries: [entry(1, 'PROMPT', 'Say what is missing.'), entry(2, 'QUESTION', 'Which boards?'), entry(3, 'PROMPT', 'Oak.')] });

    it.each([
        ['en', /^Handed over by the rule “Late items” on .+, with the rights of Bob Builder$/, /^Handed over by an automation rule on .+, with the rights of Bob Builder$/, 'Automation rule'],
        ['bg', /^Възложено от правилото „Late items“ на .+, с правата на Bob Builder$/, /^Възложено от правило за автоматизация на .+, с правата на Bob Builder$/, 'Правило за автоматизация'],
    ] as const)('says which rule handed the item over and with whose rights, and that a rule did where it is gone, in %s', async (locale, named, nameless, writer) => {
        mockLocale = locale;
        routes(answerOf([byRule('Late items')]));
        const { container, unmount } = render(<DelegatePanel item={item()} />);
        expect(await screen.findByText(named)).toBeInTheDocument();
        // The rule wrote the first message; what a person wrote after it is theirs.
        const entries = within(screen.getByRole('list')).getAllByRole('listitem');
        expect(entries[0]).toHaveTextContent(writer);
        expect(entries[0]).not.toHaveTextContent('Bob Builder');
        expect(entries[2]).toHaveTextContent('Bob Builder');
        expect(await axe(container)).toHaveNoViolations();
        unmount();
        routes(answerOf([byRule(null)]));
        render(<DelegatePanel item={item()} />);
        expect(await screen.findByText(nameless)).toBeInTheDocument();
    });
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
        const { calls } = routes(answerOf([session()], { affordances: { delegate: false, steer: true, decide: true } }));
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

    it('says on the option and in the dialog that one which runs here cannot start before next month, and not of one that works elsewhere', async () => {
        const usedUp = OPTIONS.map((o) => (o.runsHere ? { ...o, monthUsedUp: true as const } : o));
        routes(NOBODY, { 'GET /pm/delegates': { body: { items: usedUp } } });
        render(<DelegateProperty item={item({ delegate: null })} />);
        fireEvent.click(await screen.findByLabelText('Delegate'));
        expect(await screen.findByRole('option', { name: /^Helper/ })).toHaveTextContent('HelperWorks elsewhere, picks the work up when it looks');
        const second = screen.getByRole('option', { name: /^Second/ });
        expect(second).toHaveTextContent('SecondCannot start this month');
        fireEvent.click(second);
        const dialog = await screen.findByRole('dialog', { name: 'Hand this work item to Second' });
        expect(within(dialog).getByText('Second cannot start now: the AI that the plan includes is used up for this month. It can start again from the first day of next month (UTC).')).toBeInTheDocument();
        expect(within(dialog).queryByText(/starts at once/)).toBeNull();
        expect(within(dialog).getByLabelText('What the agent should do')).toHaveAttribute('maxlength', String(delegateTextMax(true)));
    });

    it('tells an agent that starts at once from one that works elsewhere, on the option and before the hand-over', async () => {
        routes(NOBODY);
        render(<DelegateProperty item={item({ delegate: null })} />);
        fireEvent.click(await screen.findByLabelText('Delegate'));
        expect(await screen.findByRole('option', { name: /^Helper/ })).toHaveTextContent('HelperWorks elsewhere, picks the work up when it looks');
        expect(screen.getByRole('option', { name: /^No agent/ })).toHaveTextContent(/^No agent$/);
        const starts = screen.getByRole('option', { name: /^Second/ });
        expect(starts).toHaveTextContent('SecondStarts at once');
        fireEvent.click(starts);
        const dialog = await screen.findByRole('dialog', { name: 'Hand this work item to Second' });
        expect(within(dialog).getByText('Second starts at once.')).toBeInTheDocument();
        // What a run can be told is shorter than what an agent elsewhere reads.
        expect(within(dialog).getByLabelText('What the agent should do')).toHaveAttribute('maxlength', String(delegateTextMax(true)));
        expect(within(dialog).getByLabelText('What the agent should do')).toHaveAccessibleDescription(/At most 3,000 characters\.$/);
        expect(await axe(dialog)).toHaveNoViolations();
        fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

        await pick('Helper');
        const elsewhere = await screen.findByRole('dialog', { name: 'Hand this work item to Helper' });
        expect(within(elsewhere).getByText('Helper works elsewhere and picks the work up when it next looks for it.')).toBeInTheDocument();
        expect(within(elsewhere).getByLabelText('What the agent should do')).toHaveAttribute('maxlength', String(delegateTextMax(false)));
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
        const { writes } = routes(answerOf([session()], { affordances: { delegate: false, steer: true, decide: true } }), { [`DELETE ${BASE}`]: { body: answerOf([ended()], { delegate: null, affordances: { delegate: false, steer: true, decide: true } }) } });
        const { unmount } = render(<DelegatePanel item={item()} />);
        expect(await screen.findByRole('button', { name: 'Stop the agent' })).toBeInTheDocument();
        expect(screen.getByLabelText('Message to the agent')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Take the agent off this item' }));
        await waitFor(() => expect(screen.queryByRole('button')).toBeNull());
        expect(writes()).toEqual([{ method: 'DELETE', path: BASE, body: undefined, ifMatch: '"7"' }]);
        unmount();

        routes(answerOf([asks], { affordances: { delegate: false, steer: false, decide: false } }));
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

    describe('of an agent that runs here', () => {
        const shown = async (s: DelegateSessionDto, over: Partial<WorkItemDelegateDto> = {}) => {
            const net = routes(answerOf([s], over));
            const ui = render(<DelegatePanel item={item()} />);
            await screen.findByRole('heading', { level: 2, name: 'Agent session' });
            return { ...net, ...ui };
        };

        it.each([
            ['STARTING', 'Starting', null],
            ['WORKING', 'Working', null],
            ['WAITING_FOR_APPROVAL', 'Waits for approval', 'Helper waits for somebody to approve a step before it goes on.'],
            ['HELD_BY_GUARD', 'Stopped by the safety check', "The workspace's AI safety check stopped Helper at something it read or wrote, and nothing has been changed since. Look through this item and what it links to. An administrator can look at the run itself. To go on without this run, stop the agent and hand the item over again."],
            ['PAUSED', 'Paused', 'The run of Helper is paused. It goes on when somebody resumes it.'],
        ] as const)('says what its run is doing: %s', async (state, word, note) => {
            const { container } = await shown(here({ run: { id: null, state } }));
            expect(screen.getByText(word)).toBeInTheDocument();
            if (note) expect(screen.getByRole('status')).toHaveTextContent(note);
            else expect(screen.queryByRole('status')).toBeNull();
            expect(await axe(container)).toHaveNoViolations();
        });

        it('tells of a stop by the safety check only what the reader can do, and that a message is not read', async () => {
            const held = here({ run: { id: null, state: 'HELD_BY_GUARD' } });
            const { unmount } = await shown(held, { affordances: { delegate: false, steer: false, decide: false } });
            expect(screen.getByRole('status')).toHaveTextContent(/An administrator can look at the run itself\.$/);
            expect(screen.queryByRole('button')).toBeNull();
            unmount();
            await shown(held);
            expect(screen.getByLabelText('Message to the agent')).toHaveAccessibleDescription('Helper was stopped by the safety check and reads nothing more, unless an administrator lets its run go on. At most 3,000 characters.');
        });

        it('says that it waits for a free place and tries again by itself', async () => {
            await shown(here({ status: 'PENDING', run: null, startRefusal: 'BUSY' }));
            expect(screen.getByText('Waits for a free place')).toBeInTheDocument();
            expect(screen.getByRole('status')).toHaveTextContent('Helper waits for a free place: as many agents are working as this workspace allows, or their open runs hold what is left of its budget for the month. It tries again by itself.');
            // No run is at work, so what is written is read when it starts.
            expect(screen.getByLabelText('Message to the agent')).toHaveAccessibleDescription('At most 3,000 characters.');
        });

        it('shows its question, not a run, while it waits for an answer', async () => {
            await shown(here({ status: 'AWAITING_INPUT', run: null, entries: [entry(1, 'QUESTION', 'Which floor?')] }));
            expect(screen.getByText('Has a question')).toBeInTheDocument();
            expect(screen.getByRole('status')).toHaveTextContent('Helper is waiting for an answer.');
            expect(screen.getByLabelText('Your answer')).toHaveAccessibleDescription('At most 3,000 characters.');
        });

        it('says before the answer is written that the agent cannot start this month, and that alone', async () => {
            const asked = here({ status: 'AWAITING_INPUT', run: null, entries: [entry(1, 'QUESTION', 'Which floor?')] });
            const says = /^Helper cannot start now: the AI that the plan includes is used up for this month/;
            routes(answerOf([asked], { monthUsedUp: true }));
            const { unmount } = render(<DelegatePanel item={item()} />);
            expect(await screen.findByText(says)).toBeInTheDocument();
            expect(screen.getByLabelText('Your answer')).toBeEnabled();
            unmount();
            await shown(asked);
            expect(screen.queryByText(says)).toBeNull();
        });

        it('leads to the run whoever the server gave its id', async () => {
            const { unmount } = await shown(here({ run: { id: 'run-7', state: 'WORKING' } }));
            expect(screen.getByRole('link', { name: 'Open the run' })).toHaveAttribute('href', '/t/acme/agents/runs/run-7');
            unmount();
            await shown(here());
            expect(screen.queryByRole('link', { name: 'Open the run' })).toBeNull();
        });

        it('takes a message while it works, and says when the agent reads it', async () => {
            const answer = answerOf([here({ entries: [entry(1, 'PROMPT', 'Also ask for the price.')] })]);
            const { writes } = routes(answerOf([here()]), { [`POST ${BASE}/messages`]: { body: answer } });
            render(<DelegatePanel item={item()} />);
            const box = await screen.findByLabelText('Message to the agent');
            expect(box).toHaveAccessibleDescription('The agent reads your message when its current run ends. At most 3,000 characters.');
            expect(box).toHaveAttribute('maxlength', '3000');
            fireEvent.change(box, { target: { value: 'Also ask for the price.' } });
            fireEvent.click(screen.getByRole('button', { name: 'Send' }));
            expect(await screen.findByText('Also ask for the price.', { selector: 'li p' })).toBeInTheDocument();
            expect(writes()).toEqual([{ method: 'POST', path: `${BASE}/messages`, body: { text: 'Also ask for the price.' }, ifMatch: null }]);
        });

        const REASONS: Record<ModuleRunRefusal, RegExp> = {
            NOT_ALLOWED: /has left the workspace or may not start agent runs/,
            NOT_RUNNABLE: /has no approved version that a work item may start/,
            TEXT_REFUSED: /safety check held back what was written to it/,
            BUDGET: /workspace's agent budget for this month is used up/,
            AGENT_BUDGET: /The agent's own token budget for this month has no room for another run/,
            GROUP_BUDGET: /The project's token budget for agents has no room for another run this month/,
            MODULE_ALLOWANCE: /The AI that the plan includes is used up for this month\. Hand the item over again from the first day of next month/,
            BUSY: /As many agents were working as this workspace allows/,
            OTHER: /tell an administrator if it keeps happening/,
        };
        it.each(MODULE_RUN_REFUSALS)('says in words why it could not start: %s', async (refusal) => {
            await shown(ended({ runsHere: true, status: 'ERROR', endReason: 'NOT_STARTED', startRefusal: refusal }));
            const line = screen.getByText(/^Ended on .*: the agent could not start\. /);
            expect(line).toHaveTextContent(REASONS[refusal]);
            expect(screen.getByRole('button', { name: 'Hand over again' })).toBeInTheDocument();
        });

        it.each([
            ['en', 'AGENT_BUDGET', "The agent's own token budget for this month has no room for another run: it is used up, or held by runs that are still open."],
            ['en', 'GROUP_BUDGET', "The project's token budget for agents has no room for another run this month: it is used up, or held by runs that are still open."],
            ['bg', 'AGENT_BUDGET', 'В собствения бюджет на агента за този месец няма място за още едно изпълнение: токените са изразходвани или са запазени за изпълнения, които не са приключили.'],
            ['bg', 'GROUP_BUDGET', 'В бюджета за агенти на проекта за този месец няма място за още едно изпълнение: токените са изразходвани или са запазени за изпълнения, които не са приключили.'],
        ] as const)('says which budget stopped it, and what its runs used, in %s: %s (6.3f)', async (locale, refusal, words) => {
            mockLocale = locale;
            routes(answerOf([ended({ runsHere: true, status: 'ERROR', endReason: 'NOT_STARTED', startRefusal: refusal, tokensUsed: 84_210 })]));
            const { container } = render(<DelegatePanel item={item()} />);
            expect(await screen.findByText((text) => text.endsWith(words))).toBeInTheDocument();
            expect(screen.getByText(locale === 'en' ? /^Used so far: 84,?210 tokens\.$/ : /^Използвани досега: 84\s?210 токена\.$/)).toBeInTheDocument();
            expect(await axe(container)).toHaveNoViolations();
        });

        it('says nothing of tokens it does not know, and nothing where none were used', async () => {
            await shown(here({ tokensUsed: null }));
            expect(screen.queryByText(/Used so far/)).toBeNull();
            document.body.innerHTML = '';
            await shown(here({ tokensUsed: 0 }));
            expect(screen.queryByText(/Used so far/)).toBeNull();
        });

        it.each([
            ['RUN_FAILED', /: the agent's run failed$/],
            ['RUN_STOPPED', /: the agent's run was stopped$/],
            ['ANSWER_WITHHELD', /: the workspace's AI safety check stopped the agent, or its answer is held back because it holds a secret or the agent read personal data outside Islestone$/],
            ['NOT_STARTED', /: the agent could not start$/],
        ] as const)('says how it ended: %s', async (endReason, words) => {
            await shown(ended({ runsHere: true, status: 'ERROR', endReason }));
            expect(screen.getByText(words)).toBeInTheDocument();
        });

        it('says of handing over again where the agent runs now, not where it ran before', async () => {
            // Helper ran here; the workspace's list says it now works elsewhere.
            const { calls } = await shown(ended({ runsHere: true, endReason: 'FINISHED' }));
            await waitFor(() => expect(calls.some((c) => c.path === '/pm/delegates')).toBe(true));
            fireEvent.click(screen.getByRole('button', { name: 'Hand over again' }));
            expect(await screen.findByText('Helper works elsewhere and picks the work up when it next looks for it.')).toBeInTheDocument();
        });

        describe('is read again while it works', () => {
            const reads = (calls: Array<{ path: string }>) => calls.filter((c) => c.path === BASE).length;
            const pass = (ms: number) => act(async () => void (await jest.advanceTimersByTimeAsync(ms)));
            beforeEach(() => void jest.useFakeTimers());
            afterEach(() => {
                jest.useRealTimers();
                jest.restoreAllMocks();
            });
            const mounted = async (s: DelegateSessionDto) => {
                const net = routes(answerOf([s]));
                const ui = render(<DelegatePanel item={item()} />);
                await pass(50);
                expect(reads(net.calls)).toBe(1);
                return { ...net, ...ui };
            };

            it('finds a state the engine alone knows of, slows down for it, and stops when the session has ended', async () => {
                await mounted(here());
                expect(screen.getByText('Working')).toBeInTheDocument();
                const waiting = routes(answerOf([here({ run: { id: null, state: 'WAITING_FOR_APPROVAL' } })]));
                await pass(RUN_REREAD_MS.atWork + 50);
                expect(screen.getByText('Waits for approval')).toBeInTheDocument();
                expect(reads(waiting.calls)).toBe(1);
                await pass(RUN_REREAD_MS.waiting - 1_000);
                expect(reads(waiting.calls)).toBe(1);
                const over = routes(answerOf([ended({ runsHere: true })]));
                await pass(1_050);
                expect(screen.getByText(/^Finished on /)).toBeInTheDocument();
                expect(reads(over.calls)).toBe(1);
                await pass(5 * RUN_REREAD_MS.waiting);
                expect(reads(over.calls)).toBe(1);
            });

            it('never in a hidden tab, and never for an agent elsewhere or one that waits for an answer', async () => {
                const hidden = jest.spyOn(document, 'hidden', 'get').mockReturnValue(true);
                const first = await mounted(here());
                await pass(3 * RUN_REREAD_MS.atWork);
                expect(reads(first.calls)).toBe(1);
                hidden.mockReturnValue(false);
                first.unmount();
                for (const s of [session(), here({ status: 'AWAITING_INPUT', run: null })]) {
                    const quiet = await mounted(s);
                    await pass(3 * RUN_REREAD_MS.waiting);
                    expect(reads(quiet.calls)).toBe(1);
                    quiet.unmount();
                }
            });
        });
    });

    it('speaks Bulgarian of an agent that runs here', async () => {
        mockLocale = 'bg';
        routes(answerOf([here({ run: { id: 'run-7', state: 'WAITING_FOR_APPROVAL' } }), ended({ id: 'se-0', runsHere: true, status: 'ERROR', endReason: 'NOT_STARTED', startRefusal: 'BUDGET' })]));
        render(<DelegatePanel item={item()} />);
        expect(await screen.findByText('Чака одобрение')).toBeInTheDocument();
        expect(screen.getByRole('status')).toHaveTextContent('Helper чака някой да одобри стъпка, преди да продължи.');
        expect(screen.getByRole('link', { name: 'Отваряне на изпълнението' })).toBeInTheDocument();
        expect(screen.getByRole('textbox')).toHaveAccessibleDescription(/^Агентът ще прочете съобщението ви, когато текущото му изпълнение приключи\./);
        expect(screen.getByText(/^Helper: Приключи на .*: агентът не можа да започне\. Бюджетът за агенти .* е изчерпан\.$/)).toBeInTheDocument();
    });

    it.each<['en' | 'bg', string, string]>([
        ['en', 'Not the key of any work item here: ENG-99', 'Not the key of any work item here: ENG-98, ENG-99'],
        ['bg', 'Тук няма работен елемент с такъв ключ: ENG-99', 'Тук няма работен елемент с такъв ключ: ENG-98, ENG-99'],
    ])('says beside an agent’s words which keys in them are no work item, in %s, and nothing where all are (gate H7)', async (locale, one, two) => {
        mockLocale = locale;
        routes(answerOf([session({ entries: [entry(1, 'THOUGHT', 'ENG-99 blocks it.', { unknownKeys: ['ENG-99'] }), entry(2, 'RESPONSE', 'ENG-98 and ENG-99.', { unknownKeys: ['ENG-98', 'ENG-99'] }), entry(3, 'ACTION', 'ENG-1 it is.')] })]));
        render(<DelegatePanel item={item()} />);
        const said = (text: string) => within(screen.getByText(text).closest('li')!);
        await screen.findByText('ENG-99 blocks it.');
        expect(said('ENG-99 blocks it.').getByText(one)).toBeInTheDocument();
        expect(said('ENG-98 and ENG-99.').getByText(two)).toBeInTheDocument();
        expect(said('ENG-1 it is.').queryByText(/Not the key|няма работен/)).toBeNull();
    });

    it('says in Bulgarian what the server wrote of a proposal, and leaves an agent’s own words as they are', async () => {
        mockLocale = 'bg';
        const texts = Object.values(PROPOSAL_SAID);
        routes(answerOf([session({ entries: [...texts.map((text, i) => entry(i + 1, 'ACTION', text, { proposalId: `pp-${i}` })), entry(4, 'ACTION', PROPOSAL_SAID.proposed), entry(5, 'ACTION', 'The boards have arrived.', { proposalId: 'pp-5' })] })]));
        render(<DelegatePanel item={item()} />);
        for (const said of ['Предложи промяна.', 'Предложи промяна, която чака одобрение от човек.', 'Направи промяна самостоятелно, без одобрение.', PROPOSAL_SAID.proposed, 'The boards have arrived.']) expect(await screen.findByText(said)).toBeInTheDocument();
        for (const text of texts.slice(1)) expect(screen.queryByText(text)).toBeNull();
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
