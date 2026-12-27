/**
 * The PM Rules tab's flow view in the browser (Islestone module A36d; Islestone's
 * `tests/rendered/automation-flow.test.tsx`, sub-phase 5.1c, same licensor): "List /
 * Flow" kept in the address; each rule a card with its trigger, conditions and
 * action; a Next arrow and a dashed Otherwise arrow from the rule's own fields; a
 * rule the filter left out drawn because an arrow leads to it, and an archived end as
 * a placeholder; a card's name opening the rule's sheet; React Flow's attribution
 * left visible; handles connectable only for a viewer the server says may make
 * rules; an arrow being saved, taken, or refused by the browser or by the server.
 *
 * React Flow itself runs: jsdom has no layout, so the test gives elements the size
 * their style names. A drag is not made here (it needs real geometry): the arrow a
 * drag asks for is handed to React Flow's own `onConnect`.
 */
import { deserialize, serialize } from 'node:v8';

import * as React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { axe } from 'jest-axe';
import { Toaster } from 'sonner';
import { SWRConfig } from 'swr';

let mockLocale: 'en' | 'bg' = 'en';
jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock(() => mockLocale));
let mockQuery = '';
const mockReplace = jest.fn();
jest.mock('next/navigation', () => {
    const router = { push: jest.fn(), replace: (...args: unknown[]) => mockReplace(...args), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() };
    return { useParams: () => ({ tenantSlug: 'acme' }), useRouter: () => router, usePathname: () => '/t/acme/pm/automations', useSearchParams: () => new URLSearchParams(mockQuery) };
});
jest.mock('next/dynamic', () => (load: () => Promise<React.ComponentType | { default: React.ComponentType }>) => {
    const Lazy = React.lazy(async () => {
        const loaded = await load();
        return { default: 'default' in loaded ? loaded.default : loaded };
    });
    return function Dynamic(props: Record<string, unknown>) {
        return (
            <React.Suspense fallback={null}>
                <Lazy {...props} />
            </React.Suspense>
        );
    };
});
/** What the flow view last handed React Flow, so a test can ask for the arrow a drag would. */
const mockFlow: { onConnect?: (c: Record<string, string>) => void } = {};
jest.mock('@xyflow/react', () => {
    const actual = jest.requireActual('@xyflow/react');
    return {
        ...actual,
        ReactFlow: (props: { onConnect: (c: Record<string, string>) => void }) => {
            mockFlow.onConnect = props.onConnect;
            return <actual.ReactFlow {...props} />;
        },
    };
});

import { AutomationFlowBuilder } from '@/components/pm/automations/AutomationFlowBuilder';
import { RulesView } from '@/components/pm/automations/RulesView';
import { KeyboardShortcutProvider } from '@/lib/hooks/use-keyboard-shortcut';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import type { AutomationPageAffordances, AutomationRuleData } from '@/lib/pm/automation/types';
import { TenantProvider } from '@/lib/tenant-context-provider';

// React Flow measures every card and handle: jsdom lays nothing out, so an element is
// as big as its inline style says, and a resize observer reports on the next turn.
beforeAll(() => {
    // dagre clones its graph with `structuredClone`, which jsdom's global may lack (Node's own is the same algorithm).
    if (typeof globalThis.structuredClone !== 'function') {
        globalThis.structuredClone = (<T,>(value: T): T => deserialize(serialize(value)) as T) as typeof structuredClone;
    }
    const size = (el: HTMLElement, dim: 'width' | 'height') => parseFloat(el.style?.[dim] ?? '') || (el.classList?.contains('react-flow__handle') ? 12 : 1);
    Object.defineProperties(window.HTMLElement.prototype, {
        offsetWidth: { configurable: true, get() { return size(this as HTMLElement, 'width'); } },
        offsetHeight: { configurable: true, get() { return size(this as HTMLElement, 'height'); } },
    });
    (window as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
        constructor(private cb: (entries: unknown[]) => void) {}
        observe(target: Element) {
            setTimeout(() => this.cb([{ target, contentRect: { width: 0, height: 0 } }]), 0);
        }
        unobserve() {}
        disconnect() {}
    };
    // An arrow's label measures its text.
    (window.SVGElement.prototype as unknown as { getBBox: () => DOMRect }).getBBox = () => ({ x: 0, y: 0, width: 40, height: 12 }) as DOMRect;
    (window as unknown as { DOMMatrixReadOnly: unknown }).DOMMatrixReadOnly = class {
        m22: number;
        constructor(transform?: string) {
            const scale = transform?.match(/scale\(([0-9.]+)\)/)?.[1];
            this.m22 = scale !== undefined ? Number(scale) : 1;
        }
    };
});

const MANAGE: AutomationPageAffordances = {
    manage: true,
    heldKeys: ['pm_work_items.view', 'pm_projects.view', 'pm_work_items.edit', 'pm_work_items.assign', 'pm_work_items.comment', 'pm_work_items.create', 'pm_goals.view'],
    chatChannels: false,
};
const READ: AutomationPageAffordances = { manage: false, heldKeys: ['pm_work_items.view', 'pm_projects.view'], chatChannels: false };

function rule(id: string, name: string, over: Partial<AutomationRuleData> = {}): AutomationRuleData {
    return {
        id,
        projectId: null,
        name,
        description: null,
        status: 'ENABLED',
        held: null,
        triggerEvent: 'COMMENT_ADDED',
        triggerFilter: null,
        conditions: null,
        scheduleConfig: null,
        nextFireAt: null,
        actionType: 'NOTIFY',
        actionConfig: { words: 'New comment', roles: ['ASSIGNEE'], userIds: [], recipientListIds: [] },
        asksAsUserId: null,
        agent: null,
        nextRuleId: null,
        elseRuleId: null,
        nextRuleDelayMinutes: 0,
        timeoutMinutes: null,
        priority: 0,
        consecutiveFailures: 0,
        version: 1,
        lastExecutedAt: null,
        createdByUserId: 'u-ada',
        updatedByUserId: 'u-ada',
        createdAt: '2026-12-01T10:00:00.000Z',
        updatedAt: '2026-12-01T10:00:00.000Z',
        ...over,
    };
}
const FIRST = rule('rule-a', 'Tell the assignee', { nextRuleId: 'rule-b', elseRuleId: 'rule-gone', nextRuleDelayMinutes: 15, conditions: { priority: ['HIGH'] }, version: 7 });
const SECOND = rule('rule-b', 'Then the watchers', { status: 'DRAFT' });
const ALONE = rule('rule-c', 'On its own', { status: 'DISABLED', actionType: 'ADD_COMMENT', actionConfig: { body: 'Hi' } });

interface Call {
    method: string;
    path: string;
    body: unknown;
    ifMatch: string | null;
}
/** Answers by `METHOD /path`; `{ refuse }` is a 422 with that sentence, a function answers when it settles. Everything else is a 404. */
function server(answers: Record<string, unknown> = {}) {
    const all: Record<string, unknown> = {
        'GET /pm/automation-rules': { rules: [FIRST, SECOND, ALONE], truncated: false },
        'GET /pm/members': [{ id: 'u-ada', name: 'Ada', email: 'ada@example.com' }],
        'GET /pm/recipient-lists': [],
        ...answers,
    };
    const calls: Call[] = [];
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input).replace(/^.*\/api\/t\/acme/, 'http://x'));
        const method = init?.method ?? 'GET';
        calls.push({ method, path: url.pathname, body: init?.body ? JSON.parse(String(init.body)) : undefined, ifMatch: new Headers(init?.headers).get('If-Match') });
        const given = all[`${method} ${url.pathname}`];
        const answer = typeof given === 'function' ? await given() : given;
        const refused = answer as { refuse?: string } | undefined;
        const status = answer === undefined ? 404 : refused?.refuse ? 422 : 200;
        const text = JSON.stringify(refused?.refuse ? { error: { code: 'BAD_REQUEST', message: refused.refuse } } : (answer ?? { error: { code: 'NOT_FOUND', message: 'Not found' } }));
        return { ok: status < 400, status, url: String(input), headers: new Headers(), json: async () => JSON.parse(text), text: async () => text } as Response;
    }) as unknown as typeof fetch;
    return { sent: (method: string) => calls.filter((c) => c.method === method) };
}

function show(ui: React.ReactElement) {
    return render(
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
                    appPermissions: withModuleRoles(getPermissionsForRole('EDITOR'), { PM: 'ADMIN' }),
                    modules: { processCanvas: false, pm: true },
                }}
            >
                <KeyboardShortcutProvider>
                    <main>{ui}</main>
                </KeyboardShortcutProvider>
                <Toaster />
            </TenantProvider>
        </SWRConfig>,
    );
}

beforeEach(() => {
    mockLocale = 'en';
    mockQuery = 'view=flow';
    mockReplace.mockReset();
    mockFlow.onConnect = undefined;
});
afterEach(() => window.history.replaceState(null, '', '/'));

const region = (name = 'Rules as a flow') => screen.findByRole('region', { name });
const cards = (within_: HTMLElement) => within(within_).getAllByTestId('pm-automation-flow-card');
const card = (within_: HTMLElement, ruleId: string) => cards(within_).find((c) => c.dataset.ruleId === ruleId)!;
/** The flow view with its three rules drawn. */
async function drawn(affordances: AutomationPageAffordances) {
    const shown = show(<RulesView affordances={affordances} configured />);
    const flow = await region();
    await waitFor(() => expect(cards(flow)).toHaveLength(3));
    return { ...shown, flow };
}
/** What dropping `source`'s handle on `target` asks React Flow for. */
const drop = (source: string, sourceHandle: 'next' | 'otherwise', target: string) => act(async () => mockFlow.onConnect!({ source, sourceHandle, target, targetHandle: 'in' }));

describe('List / Flow on the Rules tab', () => {
    it('the list offers Flow, kept in the address, and Flow the list', async () => {
        mockQuery = '';
        server();
        const { unmount } = show(<RulesView affordances={READ} configured />);
        await screen.findByTestId('pm-automation-rules-table');
        fireEvent.click(screen.getByRole('radio', { name: 'Flow' }));
        expect(mockReplace).toHaveBeenLastCalledWith('/t/acme/pm/automations?view=flow', { scroll: false });
        unmount();
        mockQuery = 'view=flow';
        await drawn(READ);
        fireEvent.click(screen.getByRole('radio', { name: 'List' }));
        expect(mockReplace).toHaveBeenLastCalledWith('/t/acme/pm/automations', { scroll: false });
    });

    it('?view=flow draws every rule as a card, the arrows from their own fields, and the attribution, with no axe violations', async () => {
        server();
        const { container, flow } = await drawn(MANAGE);
        const first = card(flow, 'rule-a');
        expect(within(first).getByText('1 condition')).toBeInTheDocument();
        expect(within(first).getByText('Notify the assignee')).toBeInTheDocument();
        // The archived Otherwise rule is a placeholder card.
        expect(within(flow).getByTestId('pm-automation-flow-gone')).toHaveTextContent('A rule archived or no longer there');
        // A solid Next arrow (with its delay) and a dashed Otherwise arrow.
        await waitFor(() => expect(container.querySelectorAll('.react-flow__edge')).toHaveLength(2));
        expect(container.querySelector('.react-flow__edge.pm-flow-edge--next')).not.toBeNull();
        expect(container.querySelector('.react-flow__edge.pm-flow-edge--otherwise')).not.toBeNull();
        expect(within(flow).getByText('Next, after 15 minutes')).toBeInTheDocument();
        expect(within(flow).getByText('Otherwise')).toBeInTheDocument();
        expect(within(flow).getByRole('link', { name: 'React Flow attribution' })).toHaveAttribute('href', expect.stringContaining('reactflow.dev'));
        expect(await axe(container)).toHaveNoViolations();
    });

    it('speaks Bulgarian', async () => {
        mockLocale = 'bg';
        server();
        show(<RulesView affordances={MANAGE} configured />);
        const flow = await region('Правилата като поток');
        expect(await within(flow).findByText('Следващо, след 15 минути')).toBeInTheDocument();
        expect(within(flow).getByText('Алтернативно')).toBeInTheDocument();
        expect(within(flow).getByText('1 условие')).toBeInTheDocument();
    });

    it("a card's name opens the rule's sheet, over the flow", async () => {
        server();
        await drawn(READ);
        fireEvent.click(screen.getByRole('button', { name: 'Open Tell the assignee' }));
        expect(mockReplace).toHaveBeenLastCalledWith('/t/acme/pm/automations?view=flow&rule=rule-a', { scroll: false });
    });

    it('a search narrows the cards, and draws the Next rule it leads to as outside the filter', async () => {
        // The filters read their part of the address from the window.
        mockQuery = 'view=flow&q=assignee';
        window.history.replaceState(null, '', `/t/acme/pm/automations?${mockQuery}`);
        server();
        show(<RulesView affordances={READ} configured />);
        const flow = await region();
        await waitFor(() => expect(cards(flow)).toHaveLength(2));
        expect(within(flow).queryByRole('button', { name: 'Open On its own' })).toBeNull();
        expect(within(card(flow, 'rule-b')).getByText(/Not in the filter/)).toBeInTheDocument();
    });
});

describe('who may draw an arrow', () => {
    const handles = (container: HTMLElement) => [...container.querySelectorAll<HTMLElement>('.react-flow__handle')];

    it('a viewer who manages rules gets connectable handles: in, Next and Otherwise', async () => {
        server();
        const { flow } = await drawn(MANAGE);
        const connectable = handles(card(flow, 'rule-a')).filter((h) => h.classList.contains('connectable'));
        expect(connectable.map((h) => h.dataset.handleid)).toEqual(['in', 'next', 'otherwise']);
    });

    it('a reader gets none, and still reaches each card', async () => {
        server();
        const { container } = await drawn(READ);
        expect(handles(container).length).toBeGreaterThan(0);
        expect(handles(container).filter((h) => h.classList.contains('connectable'))).toEqual([]);
        // A card that is neither dragged nor selected still takes the click meant for its name (React Flow would give it none).
        const nodes = [...container.querySelectorAll<HTMLElement>('.react-flow__node')];
        expect(nodes.filter((n) => n.style.pointerEvents !== 'all')).toEqual([]);
    });
});

describe('an arrow somebody draws', () => {
    it('is "Saving…" until the server takes it, on the version that was read', async () => {
        let settle: (rule: AutomationRuleData) => void = () => undefined;
        const { sent } = server({ 'PATCH /pm/automation-rules/rule-a': () => new Promise((resolve) => (settle = resolve)) });
        const { container, flow } = await drawn(MANAGE);
        await drop('rule-a', 'otherwise', 'rule-c');
        expect(await within(flow).findByText('Saving…')).toBeInTheDocument();
        expect(sent('PATCH')).toEqual([{ method: 'PATCH', path: '/pm/automation-rules/rule-a', body: { elseRuleId: 'rule-c' }, ifMatch: expect.stringContaining('7') }]);
        await act(async () => settle({ ...FIRST, elseRuleId: 'rule-c', version: 8 }));
        expect(await screen.findByText('On its own is now the Otherwise rule of Tell the assignee.')).toBeInTheDocument();
        await waitFor(() => expect(container.querySelector('.pm-flow-edge--pending')).toBeNull());
    });

    it.each([
        ['en', 'Rules as a flow', 'Then the watchers is now the Next rule of To Helper. The agent of To Helper now works with your rights.'],
        ['bg', 'Правилата като поток', '„Then the watchers“ вече е следващото правило на „To Helper“. Агентът на „To Helper“ вече работи с вашите права.'],
    ] as const)('says that it lends the agent of its rule the rights of whoever drew it, in %s (6.3d)', async (locale, name, said) => {
        mockLocale = locale;
        const hands = rule('rule-d', 'To Helper', { triggerEvent: 'WORK_ITEM_CREATED', actionType: 'HAND_TO_AGENT', actionConfig: { agentId: 'ag-1', text: 'Look' }, asksAsUserId: 'u-bob', agent: { id: 'ag-1', name: 'Helper', ready: true } });
        const { sent } = server({ 'GET /pm/automation-rules': { rules: [SECOND, hands], truncated: false }, 'PATCH /pm/automation-rules/rule-d': { ...hands, nextRuleId: 'rule-b', asksAsUserId: 'u-ada' } });
        show(<RulesView affordances={{ ...MANAGE, heldKeys: [...MANAGE.heldKeys, 'pm_work_items.delegate'] }} configured />);
        const flow = await region(name);
        await waitFor(() => expect(cards(flow)).toHaveLength(2));
        expect(card(flow, 'rule-d')).toHaveTextContent('Helper');
        await drop('rule-d', 'next', 'rule-b');
        expect(await screen.findByText(said)).toBeInTheDocument();
        expect(sent('PATCH').map((c) => c.body)).toEqual([{ nextRuleId: 'rule-b' }]);
    });

    it('is refused in the browser where the save would refuse it, and nothing is sent', async () => {
        const { sent } = server();
        const { container, flow } = await drawn({ ...MANAGE, heldKeys: MANAGE.heldKeys.filter((k) => k !== 'pm_work_items.comment') });
        await drop('rule-b', 'next', 'rule-a');
        expect(await within(flow).findByRole('alert')).toHaveTextContent('This would lead back to Then the watchers: rules never run in a loop.');
        await waitFor(() => expect(container.querySelector('.pm-flow-edge--refused')).not.toBeNull());
        await drop('rule-c', 'next', 'rule-a');
        expect(within(flow).getByRole('alert')).toHaveTextContent('On its own needs permission to');
        fireEvent.click(within(flow).getByRole('button', { name: 'Dismiss' }));
        expect(within(flow).queryByRole('alert')).toBeNull();
        expect(sent('PATCH')).toEqual([]);
    });

    it("shows the server's refusal in its own words, as an arrow not set, and reads the rules again", async () => {
        const { sent } = server({ 'PATCH /pm/automation-rules/rule-c': { refuse: 'The rules would run in a loop.' } });
        const { container, flow } = await drawn(MANAGE);
        const reads = sent('GET').filter((c) => c.path === '/pm/automation-rules').length;
        await drop('rule-c', 'next', 'rule-b');
        expect(await within(flow).findByRole('alert')).toHaveTextContent('Not set: The rules would run in a loop.');
        await waitFor(() => expect(container.querySelector('.pm-flow-edge--refused')).not.toBeNull());
        expect(within(flow).getByText('Not set')).toBeInTheDocument();
        await waitFor(() => expect(sent('GET').filter((c) => c.path === '/pm/automation-rules').length).toBeGreaterThan(reads));
    });

    it('takes the place of the one it replaces while it is saved', async () => {
        server();
        const words = { name: 'A rule', trigger: 'When', conditions: 'No conditions', action: 'Notify', scope: 'Workspace', statusBadge: null };
        const { container } = show(
            <AutomationFlowBuilder
                shown={[FIRST, SECOND]}
                rules={[FIRST, SECOND]}
                words={new Map([['rule-a', words], ['rule-b', words]])}
                manage
                missingKeysOf={() => []}
                pending={{ source: 'rule-a', branch: 'next', target: 'rule-b' }}
                refusal={null}
                onOpenRule={jest.fn()}
                onSetArrow={jest.fn()}
                onRefuse={jest.fn()}
            />,
        );
        await waitFor(() => expect(container.querySelector('.pm-flow-edge--pending')).not.toBeNull());
        expect(container.querySelectorAll('.pm-flow-edge--next')).toHaveLength(1);
    });
});
