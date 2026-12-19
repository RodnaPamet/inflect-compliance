/**
 * CRM's rules page (Inflect Business P11.3a2), rendered over a rule that is
 * on, one that is paused and one that is archived.
 *
 *   1. The list says each rule's name, pipeline and state.
 *   2. Adding names what the server would refuse before anything is sent,
 *      sends no `enabled` (a new rule starts paused), and opens the new rule.
 *   3. Preview asks the server what the form would do now and shows it only
 *      while the form is unchanged.
 *   4. A change sends only what differs, with the revision on screen; a stale
 *      refusal reads the rule again and asks the person to act again.
 *   5. Turning on and pausing send the status; archiving asks first; an
 *      archived rule offers no change.
 *   6. A rule whose author lost the standing says it follows up nothing.
 */
import * as React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';

jest.mock('next-intl', () => {
    const en = jest.requireActual('../../messages/en.json') as Record<string, unknown>;
    const resolve = (ns: string, key: string): unknown =>
        `${ns}.${key}`.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), en);
    const cache = new Map<string, (key: string, params?: Record<string, unknown>) => string>();
    const make = (ns: string) => {
        const hit = cache.get(ns);
        if (hit) return hit;
        const t = (key: string, params?: Record<string, unknown>) => {
            let v = resolve(ns, key);
            if (typeof v !== 'string') return key;
            if (params) for (const [p, val] of Object.entries(params)) v = (v as string).replace(new RegExp('\\{' + p + '\\}', 'g'), String(val));
            return v as string;
        };
        cache.set(ns, t);
        return t;
    };
    return { useTranslations: (ns: string) => make(ns), useLocale: () => 'en' };
});

jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/admin/crm/automation-rules',
    useSearchParams: () => new URLSearchParams(''),
}));

jest.mock('@/lib/tenant-context-provider', () => {
    const context = { tenantSlug: 'acme', userId: 'u-ana' };
    const href = (path: string) => `/t/acme${path}`;
    const apiUrl = (path: string) => `/api/t/acme${path}`;
    return {
        ...jest.requireActual('@/lib/tenant-context-provider'),
        useTenantContext: () => context,
        useTenantHref: () => href,
        useTenantApiUrl: () => apiUrl,
    };
});

const mockSwrStore = new Map<string, unknown>();
const mockRereads: string[] = [];
jest.mock('@/lib/hooks/use-tenant-swr', () => {
    const { useReducer } = jest.requireActual('react') as typeof import('react');
    return {
        useTenantSWR: (path: string | null, opts?: { fallbackData?: unknown }) => {
            const [, reread] = useReducer((n: number) => n + 1, 0);
            return {
                data: path && mockSwrStore.has(path) ? mockSwrStore.get(path) : opts?.fallbackData,
                error: undefined,
                isLoading: false,
                isValidating: false,
                mutate: (data?: unknown) => {
                    if (path && data !== undefined) mockSwrStore.set(path, data);
                    else if (path) mockRereads.push(path);
                    reread();
                    return Promise.resolve();
                },
            };
        },
    };
});

jest.mock('@/components/ui/user-combobox', () => ({
    useTenantMembers: () => ({ data: [{ id: 'u-ana', name: 'Ana Petrova', email: 'ana@example.test' }] }),
}));

jest.mock('@/components/ui/combobox', () => ({
    Combobox: ({
        id,
        options,
        selected,
        setSelected,
        buttonProps,
    }: {
        id?: string;
        options: Array<{ value: string; label: string }>;
        selected: { value: string } | null;
        setSelected: (o: { value: string; label: string } | null) => void;
        buttonProps?: { id?: string; disabled?: boolean };
    }) => (
        <select
            data-testid={id ?? buttonProps?.id}
            disabled={buttonProps?.disabled}
            value={selected?.value ?? '__none'}
            onChange={(e) => setSelected(options.find((o) => o.value === e.target.value) ?? null)}
        >
            <option value="__none">—</option>
            {options.map((o) => (
                <option key={o.value} value={o.value}>
                    {o.label}
                </option>
            ))}
        </select>
    ),
}));

jest.mock('@/components/ui/tooltip', () => ({
    __esModule: true,
    Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    TooltipProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    InfoTooltip: ({ content }: { content: string }) => <span>{content}</span>,
    DynamicTooltipWrapper: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

import { AutomationRulesClient } from '@/app/t/[tenantSlug]/(app)/admin/crm/automation-rules/AutomationRulesClient';
import {
    rulePath,
    RULES_LIST_PATH,
    type RuleDetailWire,
    type RulePreviewWire,
    type RuleWire,
} from '@/app/t/[tenantSlug]/(app)/admin/crm/automation-rules/automation-rule-ui';

const AT = '2026-12-19T08:00:00.000Z';
const PIPELINES = [
    { id: 'pl-1', name: 'Sales', isDefault: true },
    { id: 'pl-2', name: 'Renewals', isDefault: false },
];

function rule(over: Partial<RuleWire> & { config?: Partial<RuleWire['current']['config']> } = {}): RuleWire {
    const { config, ...rest } = over;
    return {
        id: 'r-1',
        label: 'Idle deals',
        status: 'ENABLED',
        authorUserId: 'u-ana',
        current: {
            id: 'rev-1',
            revision: 2,
            config: {
                ruleKind: 'IDLE_DEAL_FOLLOW_UP',
                idleDays: 7,
                cooldownDays: 7,
                dailyLimit: 50,
                pipelineId: null,
                taskTitle: 'Call the customer',
                taskDueInDays: 1,
                ...config,
            },
            configHash: 'h',
            createdByUserId: 'u-ana',
            createdAt: AT,
        },
        executionCount: 0,
        lastTriggeredAt: null,
        createdAt: AT,
        updatedAt: AT,
        ...rest,
    };
}

function detail(base: RuleWire, over: Partial<RuleDetailWire> = {}): RuleDetailWire {
    return { ...base, revisions: [base.current], runs: [], firings: [], authorMayFire: true, ...over };
}

const ON = rule();
const PAUSED = rule({ id: 'r-2', label: 'Renewals idle', status: 'PAUSED', config: { pipelineId: 'pl-2', idleDays: 14 } });
const ARCHIVED = rule({ id: 'r-3', label: 'Old rule', status: 'ARCHIVED' });

function jsonResponse(status: number, body: unknown) {
    return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response;
}

const originalFetch = global.fetch;
let fetchMock: jest.Mock;
let answers: Array<() => Promise<Response>>;
const sent = () =>
    (fetchMock.mock.calls as Array<[string, RequestInit]>).map(([url, init]) => ({
        url,
        method: init?.method,
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
    }));

beforeEach(() => {
    mockSwrStore.clear();
    mockRereads.length = 0;
    answers = [];
    fetchMock = jest.fn(async () => {
        const next = answers.shift();
        if (!next) throw new Error('no answer left');
        return next();
    });
    global.fetch = fetchMock as unknown as typeof fetch;
});

afterAll(() => {
    global.fetch = originalFetch;
});

async function flush() {
    await act(async () => {
        await new Promise((r) => setTimeout(r, 0));
    });
}

function renderPage(rules: RuleWire[] = [ON, PAUSED, ARCHIVED]) {
    render(<AutomationRulesClient initial={{ rules }} pipelines={PIPELINES} />);
}

function openRule(r: RuleWire, over: Partial<RuleDetailWire> = {}) {
    mockSwrStore.set(rulePath(r.id), detail(r, over));
    fireEvent.click(document.getElementById(`crm-automation-rules-open-${r.id}`)!);
}

const input = (id: string) => document.getElementById(id) as HTMLInputElement;
const type = (id: string, value: string) => fireEvent.change(input(id), { target: { value } });

const PREVIEW: RulePreviewWire = {
    asOf: AT,
    idleCutoff: '2026-12-12T08:00:00.000Z',
    firingsLeftToday: 48,
    candidates: [
        { dealId: 'd-1', title: 'Boiler for Varna', accountId: 'a-1', pipelineId: 'pl-1', ownerUserId: 'u-ana', idleSince: '2026-12-01T08:00:00.000Z', decision: 'FIRE' },
        { dealId: 'd-2', title: 'Pumps for Ruse', accountId: 'a-2', pipelineId: 'pl-1', ownerUserId: 'u-ana', idleSince: '2026-12-02T08:00:00.000Z', decision: 'ALREADY_FIRED' },
    ],
    truncated: false,
    config: { ...ON.current.config },
    ruleId: null,
    revision: null,
    counts: { FIRE: 1, ALREADY_FIRED: 1, COOLDOWN: 0, LIMIT_REACHED: 0 },
};

describe('CRM’s rules', () => {
    it('lists each rule with its name, pipeline and state', () => {
        renderPage();
        const rows = within(document.getElementById('crm-automation-rules-list')!).getAllByRole('listitem');
        expect(rows).toHaveLength(3);
        expect(rows[0].textContent).toContain('Idle deals');
        expect(rows[0].textContent).toContain('Every pipeline');
        expect(rows[0].textContent).toContain('On');
        expect(rows[1].textContent).toContain('Renewals idle');
        expect(rows[1].textContent).toContain('Renewals');
        expect(rows[1].textContent).toContain('Paused');
        expect(rows[2].textContent).toContain('Archived');
    });

    it('says when there is no rule yet', () => {
        renderPage([]);
        expect(document.getElementById('crm-automation-rules-list')).toBeNull();
        expect(screen.getByText('No rules yet')).toBeTruthy();
    });

    it('adds a paused rule after naming what the server would refuse, and opens it', async () => {
        renderPage();
        fireEvent.click(document.getElementById('crm-automation-rules-add')!);
        // The plan's defaults: one follow-up after seven idle days.
        expect(input('crm-automation-rule-idleDays').value).toBe('7');

        fireEvent.click(document.getElementById('crm-automation-rule-save')!);
        await flush();
        expect(sent()).toEqual([]);
        expect(document.getElementById('crm-automation-rule-error')!.textContent).toContain('Name the rule');

        type('crm-automation-rule-label', '  Idle   renewals ');
        type('crm-automation-rule-task-title', 'Call about the renewal');
        type('crm-automation-rule-idleDays', '0');
        fireEvent.click(document.getElementById('crm-automation-rule-save')!);
        await flush();
        expect(sent()).toEqual([]);
        expect(document.getElementById('crm-automation-rule-error')!.textContent).toBe('Idle days must be a whole number from 1 to 90.');

        type('crm-automation-rule-idleDays', '10');
        fireEvent.change(screen.getByTestId('crm-automation-rule-pipeline'), { target: { value: 'pl-2' } });
        const made = rule({ id: 'r-9', label: 'Idle renewals', status: 'PAUSED', config: { idleDays: 10, pipelineId: 'pl-2', taskTitle: 'Call about the renewal' } });
        answers.push(async () => jsonResponse(201, detail(made)));
        mockSwrStore.set(rulePath('r-9'), detail(made));
        fireEvent.click(document.getElementById('crm-automation-rule-save')!);
        await flush();
        expect(sent()).toEqual([
            {
                url: '/api/t/acme/admin/crm/automation-rules',
                method: 'POST',
                body: { label: 'Idle renewals', taskTitle: 'Call about the renewal', pipelineId: 'pl-2', idleDays: 10, cooldownDays: 7, dailyLimit: 50, taskDueInDays: 1 },
            },
        ]);
        expect(sent()[0].body).not.toHaveProperty('enabled');
        expect(document.getElementById('crm-automation-rules-notice')!.textContent).toBe('Idle renewals was added. It is paused until you turn it on.');
        expect(mockRereads).toContain(RULES_LIST_PATH);
        // The new rule opens beside the list, paused, with Turn on offered.
        expect(document.getElementById('crm-automation-sheet')).not.toBeNull();
        expect(document.getElementById('crm-automation-enable')).not.toBeNull();
    });

    it('previews the form over the rule’s own follow-ups, and hides the preview once the form changes', async () => {
        renderPage();
        openRule(ON);
        fireEvent.click(document.getElementById('crm-automation-edit')!);
        answers.push(async () => jsonResponse(200, { ...PREVIEW, ruleId: 'r-1', revision: 2 }));
        fireEvent.click(document.getElementById('crm-automation-rule-preview')!);
        await flush();
        expect(sent()).toEqual([
            {
                url: '/api/t/acme/admin/crm/automation-rules/preview',
                method: 'POST',
                body: {
                    ruleId: 'r-1',
                    config: { idleDays: 7, cooldownDays: 7, dailyLimit: 50, taskDueInDays: 1, pipelineId: null, taskTitle: 'Call the customer' },
                },
            },
        ]);
        const preview = document.getElementById('crm-automation-preview')!;
        expect(preview.textContent).toContain('Follow-ups left today: 48.');
        expect(preview.textContent).toContain('To follow up: 1');
        expect(preview.textContent).toContain('Already followed up: 1');
        const deal = within(preview).getByRole('link', { name: 'Boiler for Varna' });
        expect(deal.getAttribute('href')).toBe('/t/acme/crm/deals?deal=d-1');

        type('crm-automation-rule-idleDays', '9');
        expect(document.getElementById('crm-automation-preview')).toBeNull();
        // Nothing was written by the preview.
        expect(sent()).toHaveLength(1);
    });

    it('sends only what changed, with the revision on screen, and closes when nothing did', async () => {
        renderPage();
        openRule(ON);
        fireEvent.click(document.getElementById('crm-automation-edit')!);
        fireEvent.click(document.getElementById('crm-automation-rule-save')!);
        await flush();
        expect(sent()).toEqual([]);
        expect(document.getElementById('crm-automation-rule-label')).toBeNull();

        fireEvent.click(document.getElementById('crm-automation-edit')!);
        type('crm-automation-rule-cooldownDays', '14');
        const revised = rule({ current: { ...ON.current, id: 'rev-3', revision: 3, config: { ...ON.current.config, cooldownDays: 14 } } });
        answers.push(async () => jsonResponse(200, { rule: detail(revised), changed: true }));
        fireEvent.click(document.getElementById('crm-automation-rule-save')!);
        await flush();
        expect(sent()).toEqual([
            { url: '/api/t/acme/admin/crm/automation-rules/r-1', method: 'PATCH', body: { expectedRevision: 2, cooldownDays: 14 } },
        ]);
        expect(document.getElementById('crm-automation-sheet-notice')!.textContent).toBe('Idle deals is now at revision 3.');
        expect(mockRereads).toContain(rulePath('r-1'));
        expect(mockRereads).toContain(RULES_LIST_PATH);
    });

    it('reads a rule changed meanwhile again and asks the person to act again', async () => {
        renderPage();
        openRule(ON);
        fireEvent.click(document.getElementById('crm-automation-edit')!);
        type('crm-automation-rule-label', 'Idle deals (new)');
        answers.push(async () =>
            jsonResponse(409, { error: { code: 'CONFLICT', message: 'Changed meanwhile.', details: { reason: 'CRM_STALE_VERSION' } } }),
        );
        fireEvent.click(document.getElementById('crm-automation-rule-save')!);
        await flush();
        expect(sent()[0].body).toEqual({ expectedRevision: 2, label: 'Idle deals (new)' });
        expect(document.getElementById('crm-automation-rule-label')).toBeNull();
        expect(document.getElementById('crm-automation-sheet-notice')!.textContent).toContain('Someone changed this rule meanwhile');
        expect(mockRereads).toContain(rulePath('r-1'));
    });

    it('pauses and turns on with the status, asks before archiving, and offers nothing on an archived rule', async () => {
        renderPage();
        openRule(ON);
        expect(document.getElementById('crm-automation-enable')).toBeNull();
        const paused = rule({ status: 'PAUSED' });
        answers.push(async () => jsonResponse(200, { rule: detail(paused), changed: true }));
        fireEvent.click(document.getElementById('crm-automation-pause')!);
        await flush();
        expect(sent()).toEqual([{ url: '/api/t/acme/admin/crm/automation-rules/r-1/status', method: 'PUT', body: { status: 'PAUSED' } }]);
        expect(document.getElementById('crm-automation-sheet-notice')!.textContent).toBe('Idle deals is paused.');
        expect(mockRereads).toContain(RULES_LIST_PATH);

        // The sheet shows the rule as the server answered: now paused, so Turn on is offered.
        answers.push(async () => jsonResponse(200, { rule: detail(rule()), changed: true }));
        fireEvent.click(document.getElementById('crm-automation-enable')!);
        await flush();
        expect(sent()[1]).toEqual({ url: '/api/t/acme/admin/crm/automation-rules/r-1/status', method: 'PUT', body: { status: 'ENABLED' } });

        fireEvent.click(document.getElementById('crm-automation-archive')!);
        await flush();
        expect(sent()).toHaveLength(2);
        const dialog = screen.getByRole('dialog', { name: 'Archive this rule?' });
        answers.push(async () => jsonResponse(200, { rule: detail(rule({ status: 'ARCHIVED' })), changed: true }));
        fireEvent.click(within(dialog).getByRole('button', { name: 'Archive rule' }));
        await flush();
        expect(sent()[2]).toEqual({ url: '/api/t/acme/admin/crm/automation-rules/r-1/status', method: 'PUT', body: { status: 'ARCHIVED' } });
        expect(document.getElementById('crm-automation-enable')).toBeNull();
        expect(document.getElementById('crm-automation-pause')).toBeNull();
        expect(document.getElementById('crm-automation-archive')).toBeNull();
        expect(document.getElementById('crm-automation-edit')).toBeNull();
    });

    it('says a rule whose author lost the standing follows up nothing, and lists its runs and follow-ups', () => {
        renderPage();
        openRule(ON, {
            authorMayFire: false,
            runs: [
                { id: 'run-1', revision: 2, outcome: 'AUTHOR_NOT_AUTHORISED', dealsConsidered: 0, eventsEmitted: 0, heldByLimit: 0, truncated: false, startedAt: AT, finishedAt: AT },
                { id: 'run-2', revision: 2, outcome: 'SOMETHING_NEW', dealsConsidered: 3, eventsEmitted: 1, heldByLimit: 0, truncated: true, startedAt: AT, finishedAt: AT },
            ],
            firings: [{ id: 'f-1', revisionId: 'rev-1', dealId: 'd-1', idleSince: AT, executionId: 'ex-1', createdTaskId: 't-1', createdAt: AT }],
        });
        expect(document.getElementById('crm-automation-sheet-author')!.textContent).toContain('Ana Petrova');
        const runs = within(document.getElementById('crm-automation-runs')!).getAllByRole('listitem');
        expect(runs[0].textContent).toContain('Author stopped');
        // An outcome a later build records reads as "Other", never as a known one.
        expect(runs[1].textContent).toContain('Other');
        expect(runs[1].textContent).toContain('More idle deals than one run reads.');
        expect(document.getElementById('crm-automation-followup-deal-f-1')!.getAttribute('href')).toBe('/t/acme/crm/deals?deal=d-1');
        expect(document.getElementById('crm-automation-followup-task-f-1')!.getAttribute('href')).toBe('/t/acme/crm/tasks?task=t-1');
    });
});
