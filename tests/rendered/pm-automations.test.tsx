/**
 * The PM Automations pages in the browser (Islestone module A35e; Islestone's
 * `tests/rendered/automations.test.tsx`, sub-phase 5.1b, same licensor), with the
 * copy of both languages over the real reads and writes (only `fetch` is a
 * stand-in):
 *
 *   - the Rules tab: each rule in words, "Rule" and "Templates" only where the
 *     server offers them, its search, a rule opened in the address, a rule
 *     archived only when the undo window closes;
 *   - a rule's sheet: its hold and "Turn on again" sent on the version that was
 *     read, "Test" for every reader, "Run now" on an item named by its key;
 *   - the Execution log and an execution's sheet, "Cancel execution" or "Run
 *     again" for a viewer who manages rules and neither for a reader;
 *   - a template filling the builder and the save sending that rule; the keys a
 *     saver lacks; the server's refusal kept in the dialog; a filter the form
 *     cannot show kept as it was;
 *   - the analytics' figures and tables.
 */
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

import { AutomationAnalyticsView } from '@/components/pm/automations/AutomationAnalyticsView';
import { chainOptions, RuleBuilderModal } from '@/components/pm/automations/builder/RuleBuilderModal';
import { ExecutionLogView } from '@/components/pm/automations/ExecutionLogView';
import { executionItemId, ExecutionSheet } from '@/components/pm/automations/ExecutionSheet';
import { RulesView } from '@/components/pm/automations/RulesView';
import { RuleSheet } from '@/components/pm/automations/RuleSheet';
import { TemplateLibrary } from '@/components/pm/automations/TemplateLibrary';
import { WorkConfigProvider } from '@/components/pm/work-items/data/use-work-config';
import { __resetPendingUndoToastsForTest } from '@/components/ui/hooks/use-toast-with-undo';
import { KeyboardShortcutProvider } from '@/lib/hooks/use-keyboard-shortcut';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { draftFromRule, draftToBody, type RuleDraft } from '@/lib/pm/automation/rule-draft';
import type { AutomationAnalyticsData, AutomationExecutionData, AutomationPageAffordances, AutomationRuleData } from '@/lib/pm/automation/types';
import { TenantProvider } from '@/lib/tenant-context-provider';

const MANAGE: AutomationPageAffordances = {
    manage: true,
    heldKeys: ['pm_work_items.view', 'pm_projects.view', 'pm_work_items.edit', 'pm_work_items.assign', 'pm_work_items.comment', 'pm_work_items.create', 'pm_goals.view'],
    chatChannels: false,
};
const READ: AutomationPageAffordances = { manage: false, heldKeys: ['pm_work_items.view', 'pm_projects.view'], chatChannels: false };

const RULE: AutomationRuleData = {
    id: 'rule-1',
    projectId: null,
    name: 'Tell the assignee',
    description: null,
    status: 'ENABLED',
    held: null,
    triggerEvent: 'COMMENT_ADDED',
    triggerFilter: null,
    conditions: null,
    scheduleConfig: null,
    nextFireAt: null,
    actionType: 'NOTIFY',
    actionConfig: { words: 'New comment', roles: ['ASSIGNEE'], userIds: ['u-ada'], recipientListIds: [] },
    asksAsUserId: null,
    agent: null,
    nextRuleId: null,
    elseRuleId: null,
    nextRuleDelayMinutes: 0,
    timeoutMinutes: null,
    priority: 0,
    consecutiveFailures: 0,
    version: 4,
    lastExecutedAt: null,
    createdByUserId: 'u-ada',
    updatedByUserId: 'u-gone',
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-01T10:00:00.000Z',
};
const HELD: AutomationRuleData = { ...RULE, id: 'rule-2', name: 'Too eager', held: { at: '2026-12-02T10:00:00.000Z', reason: 'REPEATED_FAILURES' } };
/** A rule that hands its item to an agent (6.3d), saved last by somebody with Ada's rights. */
const HANDS: AutomationRuleData = {
    ...RULE,
    id: 'rule-4',
    name: 'Late items to Helper',
    triggerEvent: 'WORK_ITEM_CREATED',
    actionType: 'HAND_TO_AGENT',
    actionConfig: { agentId: 'ag-1', text: 'Read the item.\nSay what is missing.' },
    asksAsUserId: 'u-ada',
    agent: { id: 'ag-1', name: 'Helper', ready: true },
};
const ON_STATE: AutomationRuleData = { ...RULE, id: 'rule-3', name: 'On state', triggerEvent: 'WORK_ITEM_STATE_CHANGED' };

const EXECUTION: AutomationExecutionData = {
    id: 'exec-1',
    ruleId: 'rule-1',
    ruleName: 'Tell the assignee',
    ruleVersion: 4,
    triggerEvent: 'COMMENT_ADDED',
    entityType: 'WorkItemComment',
    entityId: 'c-1',
    rootExecutionId: null,
    sourceExecutionId: null,
    depth: 0,
    triggeredBy: 'EVENT',
    triggeredByUserId: null,
    status: 'SUCCEEDED',
    failureReason: null,
    failureDetail: null,
    outcome: null,
    payload: { data: { workItemId: 'wi-1' } },
    startedAt: '2026-12-03T10:00:00.000Z',
    finishedAt: '2026-12-03T10:00:01.000Z',
    createdAt: '2026-12-03T10:00:00.000Z',
};
const page = (...items: AutomationExecutionData[]) => ({ items, pageInfo: { nextCursor: null, hasNextPage: false } });
const MEMBERS = [{ id: 'u-ada', name: 'Ada', email: 'ada@example.com' }];

interface Call {
    method: string;
    path: string;
    query: string;
    body: unknown;
    ifMatch: string | null;
}
/** Answers by `METHOD /path`; `{ refuse }` is a 422 with that sentence. Everything else is a 404. */
function server(answers: Record<string, unknown> = {}) {
    const all: Record<string, unknown> = {
        'GET /pm/automation-rules': { rules: [RULE, HELD], truncated: false },
        'GET /pm/automation-rules/rule-1': RULE,
        'GET /pm/automation-rules/rule-2': HELD,
        'GET /pm/automation-rules/rule-3': ON_STATE,
        'GET /pm/automation-executions': page(EXECUTION),
        'GET /pm/automation-executions/exec-1': EXECUTION,
        'GET /pm/work-items/refs': { refs: [{ id: 'wi-1', access: 'read', key: 'ISL-1', title: 'Fix the gate' }] },
        'GET /pm/members': MEMBERS,
        'GET /pm/recipient-lists': [],
        ...answers,
    };
    const calls: Call[] = [];
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input).replace(/^.*\/api\/t\/acme/, 'http://x'));
        const method = init?.method ?? 'GET';
        calls.push({ method, path: url.pathname, query: url.search, body: init?.body ? JSON.parse(String(init.body)) : undefined, ifMatch: new Headers(init?.headers).get('If-Match') });
        const answer = all[`${method} ${url.pathname}`];
        const refused = answer as { refuse?: string } | undefined;
        const status = answer === undefined ? 404 : refused?.refuse ? 422 : 200;
        const text = JSON.stringify(refused?.refuse ? { error: { code: 'BAD_REQUEST', message: refused.refuse } } : (answer ?? { error: { code: 'NOT_FOUND', message: 'Not found' } }));
        return { ok: status < 400, status, url: String(input), headers: new Headers(), json: async () => JSON.parse(text), text: async () => text } as Response;
    }) as unknown as typeof fetch;
    return { calls, sent: (method: string) => calls.filter((c) => c.method === method) };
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
                {/* As the shell renders a page: its headers are inside the main landmark. */}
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
    mockQuery = '';
    mockReplace.mockReset();
    __resetPendingUndoToastsForTest();
});
afterEach(() => {
    jest.useRealTimers();
    window.history.replaceState(null, '', '/');
});

const table = () => screen.findByTestId('pm-automation-rules-table');

describe('the Rules tab', () => {
    it('lists each rule in words, and offers Rule and Templates to a viewer who manages rules, with no axe violations', async () => {
        server();
        const { container } = show(<RulesView affordances={MANAGE} configured />);
        const rules = await table();
        expect(await within(rules).findByRole('button', { name: 'Tell the assignee' })).toBeInTheDocument();
        expect(within(rules).getByText('On hold')).toBeInTheDocument();
        expect((await within(rules).findAllByText('Notify the assignee, Ada')).length).toBe(2);
        expect(within(rules).getAllByText('A comment is added to a work item').length).toBe(2);
        expect(screen.getByRole('button', { name: 'Rule' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Templates' })).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'Rules' })).toHaveAttribute('aria-current', 'page');
        expect(screen.getByRole('link', { name: 'Execution log' })).toHaveAttribute('href', '/t/acme/pm/automations/executions');
        expect(screen.getByRole('link', { name: 'Analytics' })).toHaveAttribute('href', '/t/acme/pm/automations/analytics');
        expect(await axe(container)).toHaveNoViolations();
    });

    it('speaks Bulgarian', async () => {
        mockLocale = 'bg';
        server();
        show(<RulesView affordances={MANAGE} configured />);
        const rules = await table();
        expect(await within(rules).findByText('Временно спряно')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Шаблони' })).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'Дневник на изпълненията' })).toBeInTheDocument();
    });

    it('offers no write to a reader of automations, nor to a manager who reads no work items', async () => {
        server();
        const { unmount } = show(<RulesView affordances={READ} configured />);
        await within(await table()).findByRole('button', { name: 'Tell the assignee' });
        expect(screen.queryByRole('button', { name: 'Rule' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Templates' })).toBeNull();
        unmount();
        show(<RulesView affordances={MANAGE} configured={false} />);
        await within(await table()).findByRole('button', { name: 'Tell the assignee' });
        expect(screen.queryByRole('button', { name: 'Rule' })).toBeNull();
    });

    it('offers the template for new questions where one of the workspace’s types has an answer (7.8b)', async () => {
        server();
        const type = (id: string) => ({ id, name: id, icon: null, color: null });
        const config = { projects: [], teams: [], states: [], types: [type('task'), type('ask')], labels: [], customFields: [], cycles: [], milestones: [] };
        const affordances = { create: false, edit: false, assign: false, comment: false, delete: false, manageCustomFields: false };
        const hands = { ...MANAGE, heldKeys: [...MANAGE.heldKeys, 'pm_work_items.delegate'] } as AutomationPageAffordances;
        for (const requirement of ['HIDDEN', 'OPTIONAL'] as const) {
            const fieldSetEntries = [{ typeId: 'ask', projectId: null, builtInField: 'answer', customFieldId: null, requirement }];
            const { unmount } = show(
                <WorkConfigProvider config={{ ...config, fieldSetEntries }} affordances={affordances}>
                    <RulesView affordances={hands} configured />
                </WorkConfigProvider>,
            );
            fireEvent.click(await screen.findByRole('button', { name: 'Templates' }));
            expect(await screen.findByText('Hand items that are due soon to an agent')).toBeInTheDocument();
            expect(screen.queryAllByText('Hand new questions to an agent')).toHaveLength(requirement === 'HIDDEN' ? 0 : 1);
            unmount();
        }
    });

    it('opens the rule in the address when its name is pressed, and the rule an address names', async () => {
        server();
        const { unmount } = show(<RulesView affordances={READ} configured />);
        fireEvent.click(await within(await table()).findByRole('button', { name: 'Too eager' }));
        expect(mockReplace).toHaveBeenCalledWith('/t/acme/pm/automations?rule=rule-2', { scroll: false });
        unmount();
        mockQuery = 'rule=rule-2';
        show(<RulesView affordances={READ} configured />);
        expect(await screen.findByText(/On hold since/)).toBeInTheDocument();
    });

    it('archives a rule only when the undo window closes, on the version that was read', async () => {
        mockQuery = 'rule=rule-1';
        const { sent } = server({ 'DELETE /pm/automation-rules/rule-1': {} });
        show(<RulesView affordances={MANAGE} configured />);
        const archive = await screen.findByRole('button', { name: 'Archive' });
        jest.useFakeTimers();
        fireEvent.click(archive);
        await act(async () => {
            await jest.advanceTimersByTimeAsync(100);
        });
        expect(sent('DELETE')).toEqual([]);
        await act(async () => {
            await jest.advanceTimersByTimeAsync(20_000);
        });
        expect(sent('DELETE').map((c) => [c.path, c.ifMatch])).toEqual([['/pm/automation-rules/rule-1', expect.stringContaining('4')]]);
    });
});

describe("a rule's sheet", () => {
    const sheet = (ruleId: string, affordances: AutomationPageAffordances) => (
        <RuleSheet ruleId={ruleId} listed={null} rules={[RULE, HELD, ON_STATE]} affordances={affordances} canBuild={affordances.manage} onClose={jest.fn()} onOpenRule={jest.fn()} onEdit={jest.fn()} />
    );

    it("says when a rule of its own schedule runs, and next, but no next time while it is off", async () => {
        const timed: AutomationRuleData = { ...RULE, triggerEvent: 'RULE_SCHEDULE_FIRED', scheduleConfig: { kind: 'RECURRING', frequency: 'WORKING_DAYS', time: '09:00' }, nextFireAt: '2026-12-23T07:00:00.000Z' };
        server({ 'GET /pm/automation-rules/rule-1': timed });
        const { unmount } = show(sheet('rule-1', READ));
        expect(await screen.findByText('Every working day at 09:00')).toBeInTheDocument();
        expect(screen.getByText(/^Next: /)).toBeInTheDocument();
        unmount();
        server({ 'GET /pm/automation-rules/rule-1': { ...timed, status: 'DISABLED' } });
        show(sheet('rule-1', READ));
        expect(await screen.findByText('Every working day at 09:00')).toBeInTheDocument();
        expect(screen.queryByText(/^Next: /)).toBeNull();
    });

    it('shows the hold and turns the rule on again on its version, with no axe violations', async () => {
        const { sent } = server({ 'PATCH /pm/automation-rules/rule-2': { ...HELD, held: null, version: 5 } });
        const { baseElement } = show(sheet('rule-2', MANAGE));
        expect(await screen.findByText(/On hold since/)).toBeInTheDocument();
        expect(await screen.findByText(/a former member/)).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Turn on again' }));
        await waitFor(() => expect(sent('PATCH').length).toBe(1));
        expect(sent('PATCH')[0]).toMatchObject({ body: { status: 'ENABLED' }, ifMatch: expect.stringContaining('4') });
        expect(await axe(baseElement)).toHaveNoViolations();
    });

    it.each([
        ['en', 'Turn on', 'The rule is on. Its agent now works with your rights.'],
        ['bg', 'Включване', 'Правилото е включено. Агентът му вече работи с вашите права.'],
    ] as const)('says with whose rights the agent works from now on when somebody turns its rule on, in %s (6.3d)', async (locale, turnOn, said) => {
        mockLocale = locale;
        const off: AutomationRuleData = { ...HANDS, status: 'DISABLED' };
        const { sent } = server({ 'GET /pm/automation-rules/rule-4': off, 'PATCH /pm/automation-rules/rule-4': HANDS });
        show(sheet('rule-4', MANAGE));
        fireEvent.click(await screen.findByRole('button', { name: turnOn }));
        expect(await screen.findByText(said)).toBeInTheDocument();
        expect(sent('PATCH').map((c) => c.body)).toEqual([{ status: 'ENABLED' }]);
    });

    it.each([
        ['en', 'Hand the item to the agent Helper', 'The agent works with the rights of Ada: whoever last saved the rule or turned it on.', 'This agent cannot take work now.', 'Hand the item to an agent that is no longer registered', /^The agent it hands work to is no longer registered, or the person/],
        ['bg', 'Възлагане на елемента на агента Helper', 'Агентът работи с правата на Ada: човека, който последен е запазил или включил правилото.', 'Този агент не може да поеме работа в момента.', 'Възлагане на елемента на агент, който вече не е регистриран', /^Агентът, на когото правилото възлага работа, вече не е регистриран/],
    ] as const)('says which agent gets the item, what it is asked and with whose rights it works, in %s (6.3d)', async (locale, hands, rights, notReady, nameless, gone) => {
        mockLocale = locale;
        const shown = (rule: AutomationRuleData) => <RuleSheet ruleId="rule-4" listed={null} rules={[rule]} affordances={READ} canBuild={false} onClose={jest.fn()} onOpenRule={jest.fn()} onEdit={jest.fn()} />;
        server({ 'GET /pm/automation-rules/rule-4': HANDS });
        const ready = show(shown(HANDS));
        expect(await screen.findByText(hands)).toBeInTheDocument();
        expect(screen.getByText(/^Read the item\.\s+Say what is missing\.$/)).toBeInTheDocument();
        expect(await screen.findByText(rights)).toBeInTheDocument();
        expect(screen.queryByText(notReady)).toBeNull();
        expect(await axe(ready.baseElement)).toHaveNoViolations();
        ready.unmount();

        const stopped: AutomationRuleData = { ...HANDS, agent: { id: 'ag-1', name: 'Helper', ready: false } };
        server({ 'GET /pm/automation-rules/rule-4': stopped });
        const waiting = show(shown(stopped));
        expect(await screen.findByText(notReady)).toBeInTheDocument();
        waiting.unmount();

        // Neither a state nor a label is gone: the hold says what such a rule needs.
        const held: AutomationRuleData = { ...HANDS, agent: { id: 'ag-1', name: null, ready: false }, held: { at: '2026-12-02T10:00:00.000Z', reason: 'SETTING_GONE' } };
        server({ 'GET /pm/automation-rules/rule-4': held });
        show(shown(held));
        expect(await screen.findByText(nameless)).toBeInTheDocument();
        expect(screen.getByText(gone)).toBeInTheDocument();
        expect(screen.queryByText(notReady)).toBeNull();
    });

    it('gives a reader the summary and Test, and no change', async () => {
        server();
        show(sheet('rule-2', READ));
        expect(await screen.findByText(/On hold since/)).toBeInTheDocument();
        const offered = ['Turn on again', 'Edit', 'Archive', 'Turn off', 'Run now'].filter((name) => screen.queryByRole('button', { name }) !== null);
        expect(offered).toEqual([]);
        expect(screen.getByRole('button', { name: 'Test' })).toBeInTheDocument();
    });

    const FILTERED: AutomationRuleData = { ...ON_STATE, triggerFilter: { logic: 'AND', conditions: [{ field: 'toCategory', operator: 'eq', value: 'COMPLETED' }] } };

    it('tests the rule on its newest execution and says what it would do', async () => {
        const { sent } = server({
            'GET /pm/automation-rules/rule-1': { ...RULE, triggerFilter: FILTERED.triggerFilter },
            'POST /pm/automation-rules/rule-1/dry-run': { trigger: { sample: 'execution', executionId: 'exec-1', matches: true }, item: null, conditions: null, outOfScope: false, wouldAct: true, reason: null },
        });
        show(sheet('rule-1', MANAGE));
        fireEvent.click(await screen.findByRole('button', { name: 'Test' }));
        expect(await screen.findByText('The rule would act.')).toBeInTheDocument();
        expect(screen.getByText("The trigger's filter matches its newest execution.")).toBeInTheDocument();
        expect(screen.getByText('Nothing was written.')).toBeInTheDocument();
        expect(sent('POST').map((c) => c.body)).toEqual([{}]);
        // A comment's event names a comment, not the item: there is nothing to run it on.
        expect(screen.queryByRole('button', { name: 'Run now' })).toBeNull();
    });

    it('says of a named item that the filter is not tested on it, and nothing of a filter where the rule has none', async () => {
        const item = { id: 'wi-1', key: 'ISL-1', title: 'Order the glass' };
        const answers = {
            'GET /pm/work-items/by-key/ISL-1': { item: { id: 'wi-1' }, canonicalKey: 'ISL-1', redirected: false },
            'POST /pm/automation-rules/rule-3/dry-run': { trigger: { sample: 'none', executionId: null, matches: null }, item, conditions: null, outOfScope: false, wouldAct: true, reason: null },
        };
        const ask = async () => {
            fireEvent.change(await screen.findByRole('textbox', { name: 'Work item key' }), { target: { value: 'isl-1' } });
            fireEvent.click(screen.getByRole('button', { name: 'Test' }));
            expect(await screen.findByText('On ISL-1: Order the glass')).toBeInTheDocument();
        };
        server({ ...answers, 'GET /pm/automation-rules/rule-3': FILTERED });
        const { unmount } = show(sheet('rule-3', MANAGE));
        await ask();
        expect(screen.getByText(/filter is not tested on an item you name/)).toBeInTheDocument();
        expect(screen.queryByText(/No execution to test/)).toBeNull();
        unmount();

        server(answers);
        show(sheet('rule-3', MANAGE));
        await ask();
        expect(within(screen.getByTestId('pm-automation-dry-run')).queryByText(/filter/)).toBeNull();
        // The next question takes the answer away, also when it has none of its own.
        fireEvent.change(screen.getByRole('textbox', { name: 'Work item key' }), { target: { value: 'isl-9' } });
        fireEvent.click(screen.getByRole('button', { name: 'Test' }));
        expect(await screen.findByRole('alert')).toHaveTextContent('No work item ISL-9 that you can see.');
        expect(screen.queryByTestId('pm-automation-dry-run')).toBeNull();
    });

    it('runs a rule now on an item named by its key, for a viewer who manages rules', async () => {
        const { sent } = server({ 'GET /pm/work-items/by-key/ISL-1': { item: { id: 'wi-1' }, canonicalKey: 'ISL-1', redirected: false }, 'POST /pm/automation-rules/rule-3/re-trigger': { executionId: 'e9' } });
        show(sheet('rule-3', MANAGE));
        fireEvent.click(await screen.findByRole('button', { name: 'Run now' }));
        expect(await screen.findByRole('alert')).toHaveTextContent('Name a work item to run the rule on.');
        fireEvent.change(screen.getByRole('textbox', { name: 'Work item key' }), { target: { value: 'isl-9' } });
        fireEvent.click(screen.getByRole('button', { name: 'Run now' }));
        await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('No work item ISL-9 that you can see.'));
        expect(sent('POST')).toEqual([]);
        fireEvent.change(screen.getByRole('textbox', { name: 'Work item key' }), { target: { value: 'isl-1' } });
        fireEvent.click(screen.getByRole('button', { name: 'Run now' }));
        await waitFor(() => expect(sent('POST').map((c) => c.body)).toEqual([{ workItemId: 'wi-1' }]));
    });
});

describe('the Execution log', () => {
    it('lists the executions and opens one in the address, with no axe violations', async () => {
        server();
        const { container } = show(<ExecutionLogView affordances={READ} />);
        const log = await screen.findByTestId('pm-automation-executions-table');
        expect(await within(log).findByText('Succeeded')).toBeInTheDocument();
        fireEvent.click(within(log).getByRole('button', { name: /2026/ }));
        expect(mockReplace).toHaveBeenCalledWith('/t/acme/pm/automations?execution=exec-1', { scroll: false });
        expect(await axe(container)).toHaveNoViolations();
    });

    it('says in words why an execution was skipped, in the log and in its sheet', async () => {
        const skipped = { ...EXECUTION, status: 'SKIPPED' as const, failureReason: 'CONDITIONS_NOT_MET' };
        server({ 'GET /pm/automation-executions': page(skipped), 'GET /pm/automation-executions/exec-1': skipped });
        const { unmount } = show(<ExecutionLogView affordances={READ} />);
        const log = await screen.findByTestId('pm-automation-executions-table');
        expect(await within(log).findByText('The conditions were not met')).toBeInTheDocument();
        unmount();
        show(<ExecutionSheet executionId="exec-1" manage={false} onClose={jest.fn()} onOpen={jest.fn()} />);
        expect(await screen.findByText('The conditions were not met')).toBeInTheDocument();
        expect(screen.queryByText('CONDITIONS_NOT_MET')).toBeNull();
    });

    it('asks the server for one rule and one status when the address names them', async () => {
        mockQuery = 'ended=FAILED&ofRule=rule-1';
        window.history.replaceState(null, '', `?${mockQuery}`);
        const { calls } = server();
        show(<ExecutionLogView affordances={READ} serverFilters={{ ended: 'FAILED', ofRule: 'rule-1' }} />);
        await screen.findByTestId('pm-automation-executions-table');
        await waitFor(() => expect(calls.some((c) => c.path === '/pm/automation-executions' && c.query.includes('status=FAILED') && c.query.includes('ruleId=rule-1'))).toBe(true));
    });
});

describe("an execution's sheet", () => {
    const sheet = (manage: boolean) => <ExecutionSheet executionId="exec-1" manage={manage} onClose={jest.fn()} onOpen={jest.fn()} />;

    it('names the item the event is about, and runs a finished execution again for a viewer who manages rules', async () => {
        const { sent } = server({ 'POST /pm/automation-rules/rule-1/re-trigger': { executionId: 'e9' } });
        const { baseElement } = show(sheet(true));
        expect(await screen.findByText('Succeeded')).toBeInTheDocument();
        expect(await screen.findByRole('link', { name: 'ISL-1: Fix the gate' })).toHaveAttribute('href', '/t/acme/pm/work-items/ISL-1');
        expect(screen.queryByRole('button', { name: 'Cancel execution' })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Run again' }));
        await waitFor(() => expect(sent('POST').map((c) => c.body)).toEqual([{ executionId: 'exec-1' }]));
        expect(await axe(baseElement)).toHaveNoViolations();
    });

    it('cancels an unfinished execution, and offers a reader neither', async () => {
        const pending = { ...EXECUTION, status: 'PENDING' as const, startedAt: null, finishedAt: null };
        const { sent } = server({ 'GET /pm/automation-executions/exec-1': pending, 'PATCH /pm/automation-executions/exec-1': { ...pending, status: 'CANCELLED' } });
        const { unmount } = show(sheet(true));
        fireEvent.click(await screen.findByRole('button', { name: 'Cancel execution' }));
        await waitFor(() => expect(sent('PATCH').map((c) => c.body)).toEqual([{ status: 'CANCELLED' }]));
        unmount();
        show(sheet(false));
        expect(await screen.findByText('Pending')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Cancel execution' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Run again' })).toBeNull();
    });

    it('finds the item in the entity or in the event', () => {
        expect(executionItemId({ entityType: 'WorkItem', entityId: 'wi-9', payload: null })).toBe('wi-9');
        expect(executionItemId(EXECUTION)).toBe('wi-1');
        expect(executionItemId({ entityType: 'Page', entityId: 'pg', payload: { data: {} } })).toBeNull();
    });
});

describe('templates and the builder', () => {
    async function fromTemplate(name: string, channels = false, agents = false, use = 'Use'): Promise<RuleDraft> {
        const onChoose = jest.fn();
        const { unmount } = show(<TemplateLibrary channels={channels} agents={agents} questionTypeIds={['type-q']} onClose={jest.fn()} onChoose={onChoose} />);
        fireEvent.click(await screen.findByRole('button', { name: `${use} ${name}` }));
        unmount();
        return (onChoose.mock.calls as [[RuleDraft]])[0][0];
    }
    const builder = (over: Partial<React.ComponentProps<typeof RuleBuilderModal>>) => (
        <RuleBuilderModal target={{ mode: 'create' }} rules={[RULE]} heldKeys={MANAGE.heldKeys} chatChannels={false} onClose={jest.fn()} onSaved={jest.fn()} {...over} />
    );

    it('fills the builder from a template and creates the rule it describes', async () => {
        const created = { ...RULE, id: 'rule-9', name: 'Tell the assignee about new comments' };
        const { sent } = server({ 'POST /pm/automation-rules': created });
        const draft = await fromTemplate('Tell the assignee about new comments');
        expect(draft.notify.words).toBe('New comment on {key}: {title}');
        const onSaved = jest.fn();
        const { baseElement } = show(builder({ target: { mode: 'create', draft }, onSaved }));
        expect(await screen.findByRole('textbox', { name: /^Name/ })).toHaveValue('Tell the assignee about new comments');
        expect(screen.getByText("{key}, {title} and {state} are replaced with the item's.")).toBeInTheDocument();
        expect(await axe(baseElement)).toHaveNoViolations();
        fireEvent.click(screen.getByRole('button', { name: 'Create' }));
        await waitFor(() => expect(onSaved).toHaveBeenCalledWith(created));
        expect(sent('POST').map((c) => c.body)).toEqual([draftToBody(draft, { includeProject: true })]);
    });

    it('will not save a rule whose action needs a key the viewer does not hold, and names it', async () => {
        server();
        const draft = await fromTemplate('Assign new items to their creator');
        show(builder({ target: { mode: 'create', draft }, heldKeys: READ.heldKeys }));
        expect(await screen.findByText('This rule needs permission to assign work items, which you do not have, so you cannot save it.')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Create' })).toBeDisabled();
    });

    it('says what a new rule still needs, and offers "Off" only for a saved one', async () => {
        server();
        const { unmount } = show(builder({}));
        const needed = await screen.findByRole('list', { name: 'Still needed' });
        expect(within(needed).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['A name.', 'A trigger.', "The action's required fields."]);
        expect(screen.getByRole('button', { name: 'Create' })).toBeDisabled();
        expect(screen.queryByRole('radio', { name: 'Off' })).toBeNull();
        // Nothing is said about the trigger before one is chosen.
        expect(screen.queryByText(/^This trigger names no work item/)).toBeNull();
        unmount();
        show(builder({ target: { mode: 'edit', rule: RULE } }));
        expect(await screen.findByRole('radio', { name: 'Off' })).toBeInTheDocument();
    });

    it("changes a rule on the version that was read, keeps a filter it cannot show, and shows the server's refusal in the dialog", async () => {
        const nested = { logic: 'OR', conditions: [{ field: 'authorUserId', operator: 'eq', value: 'u-ada' }] };
        const rule = { ...RULE, triggerFilter: nested };
        const { sent } = server({ 'PATCH /pm/automation-rules/rule-1': { refuse: 'A rule with this name exists already.' } });
        const onSaved = jest.fn();
        show(builder({ target: { mode: 'edit', rule }, onSaved }));
        expect(await screen.findByRole('button', { name: 'Replace it' })).toBeInTheDocument();
        fireEvent.change(screen.getByRole('textbox', { name: /^Name/ }), { target: { value: 'Too eager' } });
        fireEvent.click(screen.getByRole('button', { name: 'Save' }));
        expect(await screen.findByText('A rule with this name exists already.')).toBeInTheDocument();
        expect(sent('PATCH')).toMatchObject([{ ifMatch: expect.stringContaining('4'), body: { ...draftToBody(draftFromRule(rule), { includeProject: false }), name: 'Too eager' } }]);
        expect(screen.getByRole('textbox', { name: /^Name/ })).toHaveValue('Too eager');
        expect(onSaved).not.toHaveBeenCalled();
    });

    it.each<[string, Partial<AutomationRuleData>, string]>([
        ['a new item', { actionType: 'CREATE_WORK_ITEM', actionConfig: { projectId: 'p-1', typeId: 'ty', title: 'Follow up {key}', dueInDays: 2, asSubItem: true } }, 'In project'],
        ['a date', { actionType: 'SET_FIELD', actionConfig: { field: 'dueDate', value: { date: '2026-12-24' } } }, 'Date'],
        ['days after the event', { actionType: 'SET_FIELD', actionConfig: { field: 'startDate', value: { offsetDays: 3 } } }, 'Days'],
        ['labels', { actionType: 'SET_FIELD', actionConfig: { field: 'labels', add: ['a'], remove: ['b'] } }, 'Remove labels'],
        ['a cleared goal', { actionType: 'SET_FIELD', actionConfig: { field: 'goal', goalId: null } }, 'Goal'],
        ['a custom field', { projectId: 'p-1', actionType: 'SET_FIELD', actionConfig: { field: 'customField', fieldId: 'f-1', value: 'Acme' } }, 'Value'],
        ['a person', { actionType: 'ASSIGN', actionConfig: { assignee: { kind: 'member', userId: 'u-ada' } } }, 'Assignee'],
        ['a comment', { actionType: 'ADD_COMMENT', actionConfig: { body: 'Hello {title}' } }, 'Comment'],
        ['a review step', { actionType: 'ADD_REVIEW_STEP', actionConfig: { name: 'Safety', mode: 'ANY', dueInWorkingDays: 5, memberIds: ['u-ada'], recipientListIds: [] } }, 'Step name'],
        ['a filter and a condition', { triggerEvent: 'WORK_ITEM_STATE_CHANGED', triggerFilter: { logic: 'AND', conditions: [{ field: 'toCategory', operator: 'in', value: ['DONE', 'CANCELLED'] }] }, conditions: { priority: ['HIGH'] } }, 'Operator'],
    ])('shows %s in its own form and saves the rule unchanged', async (_what, over, label) => {
        const rule = { ...RULE, triggerEvent: 'WORK_ITEM_CREATED', ...over };
        const { sent } = server({
            'PATCH /pm/automation-rules/rule-1': rule,
            'GET /pm/projects/p-1/custom-fields': [{ id: 'f-1', name: 'Customer', type: 'TEXT', archived: false, options: [], position: 0 }],
            'GET /pm/projects/p-1/item-templates': [],
        });
        show(builder({ target: { mode: 'edit', rule } }));
        expect((await screen.findAllByText(label)).length).toBeGreaterThan(0);
        const save = screen.getByRole('button', { name: 'Save' });
        expect(save).toBeEnabled();
        fireEvent.click(save);
        await waitFor(() => expect(sent('PATCH').map((c) => c.body)).toEqual([draftToBody(draftFromRule(rule), { includeProject: false })]));
    });

    it('shows whom a rule names already when they have no seat, saves them unchanged, and offers them to no other rule (8.1d)', async () => {
        const rule = { ...RULE, triggerEvent: 'WORK_ITEM_CREATED', actionType: 'ASSIGN' as const, actionConfig: { assignee: { kind: 'member', userId: 'u-late' } } };
        const { sent } = server({ 'PATCH /pm/automation-rules/rule-1': rule, 'GET /pm/members': [...MEMBERS, { id: 'u-late', name: 'Late', email: 'late@example.com', away: 'NO_SEAT' }] });
        const { unmount } = show(builder({ target: { mode: 'edit', rule } }));
        expect(await screen.findByText('Late (no seat)')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(sent('PATCH')).toMatchObject([{ body: { actionConfig: { assignee: { kind: 'member', userId: 'u-late' } } } }]));
        unmount();
        const ada = { ...rule, actionConfig: { assignee: { kind: 'member', userId: 'u-ada' } } };
        show(builder({ target: { mode: 'edit', rule: ada } }));
        fireEvent.click((await screen.findByText('Ada')).closest('button')!);
        expect((await screen.findAllByRole('option')).map((o) => o.textContent).join()).not.toContain('Late');
    });

    it('sets a due date\'s days and a recurring rule\'s days of the week, and is accessible', async () => {
        const due: AutomationRuleData = { ...RULE, triggerEvent: 'WORK_ITEM_DUE', scheduleConfig: { kind: 'DATE', offsetDays: -3 } };
        const { sent } = server({ 'PATCH /pm/automation-rules/rule-1': due });
        const { baseElement, unmount } = show(builder({ target: { mode: 'edit', rule: due } }));
        const days = await screen.findByRole('spinbutton', { name: /^Days/ });
        expect(days).toHaveValue(3);
        expect(await axe(baseElement)).toHaveNoViolations();
        fireEvent.change(days, { target: { value: '' } });
        expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
        fireEvent.change(days, { target: { value: '7' } });
        fireEvent.click(screen.getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(sent('PATCH').map((c) => (c.body as { scheduleConfig: unknown }).scheduleConfig)).toEqual([{ kind: 'DATE', offsetDays: -7 }]));
        unmount();

        const weekly: AutomationRuleData = { ...RULE, triggerEvent: 'RULE_SCHEDULE_FIRED', actionConfig: { words: 'Stand-up', userIds: ['u-ada'], roles: [], recipientListIds: [] }, scheduleConfig: { kind: 'RECURRING', frequency: 'WEEKLY', time: '08:30', weekdays: [1] } };
        show(builder({ target: { mode: 'edit', rule: weekly } }));
        expect(await screen.findByText('At most once a day. A recurring rule names no work item: it can notify, call a webhook or create a work item.')).toBeInTheDocument();
        expect(screen.getByText('08:30')).toBeInTheDocument();
        expect(screen.getByText('Days of the week')).toBeInTheDocument();
        expect(screen.queryByText('Day of the month')).toBeNull();
        expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
    });

    describe('handing the item to an agent (6.3d)', () => {
        const HOLDS = [...MANAGE.heldKeys, 'pm_work_items.delegate'];
        const agent = (id: string, name: string) => ({ id, name, ownerUserId: 'u-ada', runsHere: true });
        const able = { 'GET /pm/delegates': { items: [agent('ag-1', 'Helper'), agent('ag-2', 'Scribe')] } };

        it.each([
            ['en', 'Notify', 'Hand to an agent', 'Choose an agent…', /^What the agent should do/, 'Save', 'The agent works with your rights, from the moment you save.', 'An item nobody is assigned to is skipped, and so is one that is closed or that an agent already works on.', /exactly as they stand.*Placeholders are not filled in here.*At most 2,000 characters\.$/, 'An agent to hand the item to.'],
            ['bg', 'Уведомяване', 'Възлагане на агент', 'Избор на агент…', /^Какво да направи агентът/, 'Запазване', 'Агентът работи с вашите права от момента, в който запазите правилото.', 'Елемент без изпълнител се пропуска, както и елемент, който е приключен или по който вече работи агент.', /точно както е написан.*не се попълват автоматично.*Най-много 2000 знака\.$/, 'Агент, на когото да се възложи елементът.'],
        ] as const)('offers the agents that can take work, says with whose rights one works and what is skipped, and saves, in %s', async (locale, notify, hand, pick, textLabel, save, rights, skips, hint, needed) => {
            mockLocale = locale;
            const { sent } = server({ ...able, 'PATCH /pm/automation-rules/rule-1': HANDS });
            const { baseElement } = show(builder({ target: { mode: 'edit', rule: { ...RULE, triggerEvent: 'WORK_ITEM_CREATED' } }, heldKeys: HOLDS }));
            fireEvent.click(await screen.findByText(notify));
            fireEvent.click(await screen.findByRole('option', { name: hand }));
            expect(await screen.findByText(rights)).toBeInTheDocument();
            expect(screen.getByText(skips)).toBeInTheDocument();
            expect(screen.getByText(needed)).toBeInTheDocument();
            const text = screen.getByRole('textbox', { name: textLabel });
            expect(text).toHaveAccessibleDescription(hint);
            expect(text).toHaveAttribute('maxlength', '2000');
            expect(await axe(baseElement)).toHaveNoViolations();
            fireEvent.click(screen.getByText(pick));
            fireEvent.click(await screen.findByRole('option', { name: 'Scribe' }));
            expect(screen.queryByText(needed)).toBeNull();
            expect(screen.getByRole('button', { name: save })).toBeDisabled();
            fireEvent.change(text, { target: { value: ' Read {title} ' } });
            fireEvent.click(screen.getByRole('button', { name: save }));
            await waitFor(() => expect(sent('PATCH').map((c) => c.body)).toEqual([expect.objectContaining({ actionType: 'HAND_TO_AGENT', actionConfig: { agentId: 'ag-2', text: 'Read {title}' } })]));
        });

        it.each([
            ['en', 'Old one (cannot take work now)', 'An agent that is no longer registered'],
            ['bg', 'Old one (не може да поеме работа в момента)', 'Агент, който вече не е регистриран'],
        ] as const)('shows the agent a saved rule names as what it is, also when it can take no work, in %s', async (locale, stopped, gone) => {
            mockLocale = locale;
            server(able);
            const of = (saved: AutomationRuleData['agent']) => builder({ target: { mode: 'edit', rule: { ...HANDS, actionConfig: { agentId: saved!.id, text: 'Look' }, agent: saved } }, heldKeys: HOLDS });
            for (const [saved, shown] of [
                [{ id: 'ag-1', name: 'Helper', ready: true }, 'Helper'],
                [{ id: 'ag-9', name: 'Old one', ready: false }, stopped],
                [{ id: 'ag-8', name: null, ready: false }, gone],
            ] as const) {
                const { unmount } = show(of(saved));
                expect(await screen.findByText(shown)).toBeInTheDocument();
                unmount();
            }
        });

        it('says to anybody who may not hand work over that it is not theirs to choose, and reads no agents for them', async () => {
            const { calls } = server(able);
            show(builder({ target: { mode: 'edit', rule: HANDS } }));
            expect(await screen.findByText('Only someone who may hand work to agents can make a rule do it.')).toBeInTheDocument();
            expect(screen.getByText('This rule needs permission to hand work to agents, which you do not have, so you cannot save it.')).toBeInTheDocument();
            expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
            expect(calls.filter((c) => c.path === '/pm/delegates')).toEqual([]);
        });

        it('keeps what was written when the server says the agent cannot take work', async () => {
            const refuse = 'The agent this rule hands work to cannot take work now. Choose another one, or save the rule once it can.';
            server({ ...able, 'PATCH /pm/automation-rules/rule-4': { refuse } });
            show(builder({ target: { mode: 'edit', rule: HANDS }, heldKeys: HOLDS }));
            fireEvent.click(await screen.findByRole('button', { name: 'Save' }));
            expect(await screen.findByText(refuse)).toBeInTheDocument();
            expect(screen.getByRole('textbox', { name: /^What the agent should do/ })).toHaveValue('Read the item.\nSay what is missing.');
        });

        it.each([
            ['en', 'Use', 'Agents', 'Hand items that are due soon to an agent', 'An agent to hand the item to.', 'Still needed'],
            ['bg', 'Използване на', 'Агенти', 'Възлагане на агент при наближаващ срок', 'Агент, на когото да се възложи елементът.', 'Още е необходимо'],
        ] as const)('has a template for whoever may hand work over, which leaves the agent to be chosen, in %s', async (locale, use, category, name, needs, still) => {
            mockLocale = locale;
            server(able);
            const { unmount } = show(<TemplateLibrary channels={false} agents={false} questionTypeIds={['type-q']} onClose={jest.fn()} onChoose={jest.fn()} />);
            expect(await screen.findAllByRole('listitem')).not.toHaveLength(0);
            expect(screen.queryByRole('heading', { name: category })).toBeNull();
            unmount();
            const draft = await fromTemplate(locale === 'bg' ? `„${name}“` : name, false, true, use);
            expect(draftToBody(draft, { includeProject: true })).toMatchObject({ triggerEvent: 'WORK_ITEM_DUE', scheduleConfig: { kind: 'DATE', offsetDays: -2 }, actionType: 'HAND_TO_AGENT' });
            show(builder({ target: { mode: 'create', draft }, heldKeys: HOLDS }));
            const needed = await screen.findByRole('list', { name: still });
            expect(within(needed).getAllByRole('listitem').map((li) => li.textContent)).toEqual([needs]);
            expect(screen.getByDisplayValue(draft.handToAgent.text)).toBeInTheDocument();
        });

        it.each([
            ['en', 'Use', 'Hand new questions to an agent', 'An agent to hand the item to.', 'Still needed'],
            ['bg', 'Използване на', 'Възлагане на новите въпроси на агент', 'Агент, на когото да се възложи елементът.', 'Още е необходимо'],
        ] as const)('has one for new questions, on the workspace’s own types that have an answer, in %s (7.8b)', async (locale, use, name, needs, still) => {
            mockLocale = locale;
            server(able);
            // A workspace without such a type has no question to hand over, and is offered the other one alone.
            const { unmount } = show(<TemplateLibrary channels={false} agents questionTypeIds={[]} onClose={jest.fn()} onChoose={jest.fn()} />);
            expect(await screen.findAllByRole('listitem')).not.toHaveLength(0);
            expect(screen.queryByText(name)).toBeNull();
            unmount();
            const { baseElement, unmount: close } = show(<TemplateLibrary channels={false} agents questionTypeIds={['type-q']} onClose={jest.fn()} onChoose={jest.fn()} />);
            expect(await screen.findByText(name)).toBeInTheDocument();
            expect(await axe(baseElement)).toHaveNoViolations();
            close();
            const draft = await fromTemplate(locale === 'bg' ? `„${name}“` : name, false, true, use);
            expect(draftToBody(draft, { includeProject: true })).toMatchObject({ status: 'DRAFT', triggerEvent: 'WORK_ITEM_CREATED', conditions: { typeId: ['type-q'] }, actionType: 'HAND_TO_AGENT' });
            show(builder({ target: { mode: 'create', draft }, heldKeys: HOLDS }));
            const needed = await screen.findByRole('list', { name: still });
            expect(within(needed).getAllByRole('listitem').map((li) => li.textContent)).toEqual([needs]);
            expect(screen.getByDisplayValue(draft.handToAgent.text)).toBeInTheDocument();
        });
    });

    it('offers whoever manages webhooks those a rule may call, and says to anybody else that it is not theirs to choose', async () => {
        const webhook = (id: string, name: string, project: { id: string; name: string; keyPrefix: string } | null) => ({ id, name, project, status: 'ENABLED' });
        const hooks = [webhook('w-1', 'Site log', null), webhook('w-2', 'Bridge only', { id: 'p-2', name: 'Bridge', keyPrefix: 'BRI' })];
        const { calls, sent } = server({ 'GET /pm/webhooks': { webhooks: hooks, limit: 20 }, 'PATCH /pm/automation-rules/rule-1': RULE });
        const rule: AutomationRuleData = { ...RULE, actionType: 'WEBHOOK', actionConfig: { webhookId: 'w-1' } };
        const { unmount } = show(builder({ target: { mode: 'edit', rule } }));
        expect(await screen.findByText('Only someone who manages webhooks can point a rule at one.')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
        expect(calls.filter((c) => c.path === '/pm/webhooks')).toEqual([]);
        unmount();

        show(builder({ target: { mode: 'edit', rule }, heldKeys: [...MANAGE.heldKeys, 'pm_integrations.manage'] }));
        const chosen = await screen.findByText('Site log');
        expect(screen.queryByText('Bridge only (Bridge)')).not.toBeInTheDocument();
        expect(chosen).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(sent('PATCH').map((c) => (c.body as { actionConfig: unknown }).actionConfig)).toEqual([{ webhookId: 'w-1' }]));
    });

    it('offers the Slack channels that take posts to whoever may point a rule at one, and says to anybody else that it is not theirs to change (A38e)', async () => {
        const channel = (id: string, name: string, postable = true) => ({ id, name, postable });
        const channels = [channel('c-1', 'site'), channel('c-2', 'quiet'), channel('c-3', 'old', false), channel('c-4', 'gone', false)];
        const { calls, sent } = server({ 'GET /pm/chat/channels': { mayManage: true, channels }, 'PATCH /pm/automation-rules/rule-1': RULE });
        const rule: AutomationRuleData = { ...RULE, actionConfig: { words: 'New: {key}', userIds: [], recipientListIds: [], roles: [], chatChannelIds: ['c-3'] } };
        const { unmount } = show(builder({ target: { mode: 'edit', rule } }));
        expect(await screen.findByText(/Only someone who manages integrations can change it/)).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
        expect(calls.filter((c) => c.path === '/pm/chat/channels')).toEqual([]);
        unmount();

        show(builder({ target: { mode: 'edit', rule }, chatChannels: true, heldKeys: [...MANAGE.heldKeys, 'pm_integrations.manage'] }));
        fireEvent.click(await screen.findByText('#old (takes no posts)'));
        const offered = (await screen.findAllByRole('option')).map((o) => o.textContent);
        expect(offered).toEqual(expect.arrayContaining(['#site', '#quiet', '#old (takes no posts)']));
        expect(offered).not.toContain('#gone (takes no posts)');
        fireEvent.click(screen.getByRole('option', { name: '#site' }));
        fireEvent.click(screen.getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(sent('PATCH').map((c) => (c.body as { actionConfig: { chatChannelIds: string[] } }).actionConfig.chatChannelIds.sort())).toEqual([['c-1', 'c-3']]));
    });

    it('a template that posts to a channel is offered only where a rule may, and asks for the channel (A38e)', async () => {
        server({ 'GET /pm/chat/channels': { mayManage: true, channels: [] } });
        const { unmount } = show(<TemplateLibrary channels={false} agents={false} questionTypeIds={['type-q']} onClose={jest.fn()} onChoose={jest.fn()} />);
        expect(await screen.findByRole('heading', { name: 'Notices' })).toBeInTheDocument();
        expect(screen.queryByRole('heading', { name: 'Slack channels' })).toBeNull();
        unmount();
        const draft = await fromTemplate('Post finished work items to a channel', true);
        expect(draft.notify.words).toBe('Done: {key} {title}');
        show(builder({ target: { mode: 'create', draft }, chatChannels: true }));
        const needed = await screen.findByRole('list', { name: 'Still needed' });
        expect(within(needed).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['A Slack channel to post to.']);
    });

    it("offers as Next and Otherwise the workspace's rules and the project's own, never the rule itself", () => {
        const rules = [RULE, { ...RULE, id: 'p1-rule', projectId: 'p1', name: 'Of p1' }, { ...RULE, id: 'p2-rule', projectId: 'p2', name: 'Of p2' }];
        expect(chainOptions(rules, null, 'p1').map((o) => o.value)).toEqual(['rule-1', 'p1-rule']);
        expect(chainOptions(rules, 'rule-1', null)).toEqual([]);
    });
});

describe('the analytics', () => {
    const DATA: AutomationAnalyticsData = {
        windowDays: 30,
        totalRules: 3,
        enabledRules: 2,
        heldRules: 1,
        executions: [{ date: '2026-12-03', succeeded: 3, failed: 1, skipped: 2, other: 0 }],
        topRules: [{ ruleId: 'rule-1', name: 'Tell the assignee', count: 5, failed: 1, successRate: 75 }],
        slowestRules: [{ ruleId: 'gone', name: null, averageMs: 1250, finished: 4 }],
        reasons: [
            { code: 'CONDITIONS_NOT_MET', count: 2 },
            { code: 'NAME_TAKEN', count: 1 },
        ],
        totalExecutions: 6,
        finishedExecutions: 4,
        successRate: 75,
        failureRate: 25,
        truncated: false,
    };

    it('shows the figures over finished executions, the busiest and slowest rules and the reasons, and reads another window', async () => {
        const { calls } = server({ 'GET /pm/automation-analytics': DATA });
        const { container } = show(<AutomationAnalyticsView />);
        expect(await screen.findByText('Rates are over the 4 finished executions: skipped ones count in neither.')).toBeInTheDocument();
        expect(within(screen.getByRole('table', { name: 'Busiest rules' })).getByText('Tell the assignee')).toBeInTheDocument();
        const slowest = screen.getByRole('table', { name: 'Slowest rules' });
        expect(within(slowest).getByText('An archived rule')).toBeInTheDocument();
        expect(within(slowest).getByText('1.3 s')).toBeInTheDocument();
        expect(within(screen.getByRole('table', { name: 'Commonest reasons' })).getByText('The conditions were not met')).toBeInTheDocument();
        // A usecase's own reason has no words here: its code stands.
        expect(within(screen.getByRole('table', { name: 'Commonest reasons' })).getByText('NAME_TAKEN')).toBeInTheDocument();
        expect(await axe(container)).toHaveNoViolations();
        fireEvent.click(screen.getByRole('radio', { name: '7 days' }));
        await waitFor(() => expect(calls.filter((c) => c.path === '/pm/automation-analytics').map((c) => c.query)).toEqual(['?days=30', '?days=7']));
    });

    it('says so when the figures cannot be read', async () => {
        server();
        show(<AutomationAnalyticsView />);
        expect((await screen.findAllByText('Could not load the analytics. Try again.')).length).toBeGreaterThan(0);
    });
});
