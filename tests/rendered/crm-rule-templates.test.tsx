/**
 * CRM's rule templates in a workspace (Inflect Business P11.3b2), rendered
 * over a template never applied here, one in force at an older version and
 * one whose rule was unlinked.
 *
 *   1. The list says where this workspace stands with each template, and a
 *      newer version when one is offered.
 *   2. The sheet shows what applying would do, field by field from the
 *      server's plan, with the fields changed here marked kept; Apply sends
 *      the version previewed and the act the preview followed.
 *   3. A plan the server would refuse (retired, name taken, already applied)
 *      offers no Apply.
 *   4. A lost answer is sent again under the same command id; a stale refusal
 *      reads everything again and asks the person to act again.
 *   5. Roll back shows what it would do and sends the act it follows.
 *   6. The history names every outcome, and "Other" for one a later build
 *      recorded.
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
    usePathname: () => '/t/acme/admin/crm/rule-templates',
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

jest.mock('@/components/ui/tooltip', () => ({
    __esModule: true,
    Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    TooltipProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    InfoTooltip: ({ content }: { content: string }) => <span>{content}</span>,
    DynamicTooltipWrapper: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

import { RuleTemplatesClient } from '@/app/t/[tenantSlug]/(app)/admin/crm/rule-templates/RuleTemplatesClient';
import {
    TEMPLATES_PATH,
    templateApplicationsPath,
    templateApplyPath,
    templateRollbackPath,
    type ApplicationWire,
    type ApplyPlanWire,
    type RollbackPlanWire,
    type WorkspaceTemplateWire,
} from '@/app/t/[tenantSlug]/(app)/admin/crm/rule-templates/rule-template-ui';
import type { CrmRuleTemplateValues } from '@/lib/crm/rule-templates';

const AT = '2026-12-19T08:00:00.000Z';
const VALUES: CrmRuleTemplateValues = {
    label: 'Idle deals',
    idleDays: 10,
    cooldownDays: 7,
    dailyLimit: 50,
    taskTitle: 'Follow up on the deal',
    taskDueInDays: 1,
};

function application(over: Partial<ApplicationWire> = {}): ApplicationWire {
    return {
        id: 'app-1',
        sequence: 1,
        kind: 'APPLY',
        outcome: 'CREATED',
        templateVersion: 1,
        automationRuleId: 'rule-1',
        fromRuleRevision: null,
        toRuleRevision: 1,
        linked: true,
        changed: [],
        keptLocal: [],
        undoesApplicationId: null,
        actorUserId: 'u-ana',
        createdAt: AT,
        ...over,
    };
}

function template(over: Partial<WorkspaceTemplateWire> = {}): WorkspaceTemplateWire {
    return {
        id: 'tpl-new',
        label: 'Stalled deals',
        status: 'ACTIVE',
        latestVersion: 1,
        current: VALUES,
        updatedAt: AT,
        latest: null,
        ...over,
    };
}

const NEW = template();
const OLDER = template({ id: 'tpl-old', label: 'Idle follow-up', latestVersion: 2, latest: application({ id: 'app-old', templateVersion: 1 }) });
const UNLINKED = template({
    id: 'tpl-gone',
    label: 'Retired follow-up',
    status: 'RETIRED',
    latest: application({ id: 'app-gone', kind: 'ROLLBACK', outcome: 'UNLINKED', linked: false }),
});

function updatePlan(over: Partial<ApplyPlanWire> = {}): ApplyPlanWire {
    return {
        templateId: 'tpl-old',
        version: 2,
        kind: 'UPDATE',
        ruleId: 'rule-1',
        next: { ...VALUES, label: 'Our idle deals' },
        fields: [
            { field: 'idleDays', current: 7, template: 10, next: 10, keptLocal: false },
            { field: 'label', current: 'Our idle deals', template: 'Idle deals', next: 'Our idle deals', keptLocal: true },
        ],
        changed: ['idleDays'],
        keptLocal: ['label'],
        nameTaken: false,
        retired: false,
        expectedApplicationId: 'app-old',
        ...over,
    };
}

const REVERT: RollbackPlanWire = {
    templateId: 'tpl-old',
    kind: 'REVERT',
    ruleId: 'rule-1',
    restoresVersion: 1,
    fields: [],
    changed: ['idleDays'],
    keptLocal: ['label'],
    nameTaken: false,
    expectedApplicationId: 'app-old',
};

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

function renderPage(templates: WorkspaceTemplateWire[] = [NEW, OLDER, UNLINKED]) {
    render(<RuleTemplatesClient initial={{ templates }} />);
}

function openTemplate(
    tpl: WorkspaceTemplateWire,
    reads: { plan?: ApplyPlanWire; rollback?: RollbackPlanWire; history?: ApplicationWire[] } = {},
) {
    if (reads.plan) mockSwrStore.set(templateApplyPath(tpl.id, tpl.latestVersion), reads.plan);
    if (reads.rollback) mockSwrStore.set(templateRollbackPath(tpl.id), reads.rollback);
    mockSwrStore.set(templateApplicationsPath(tpl.id), { applications: reads.history ?? (tpl.latest ? [tpl.latest] : []) });
    fireEvent.click(document.getElementById(`crm-rule-templates-open-${tpl.id}`)!);
}

const byId = (id: string) => document.getElementById(id);

describe('CRM’s rule templates in a workspace', () => {
    it('says where this workspace stands with each template, and a newer version when one is offered', () => {
        renderPage();
        const rows = within(byId('crm-rule-templates-list')!).getAllByRole('listitem');
        expect(rows).toHaveLength(3);
        expect(rows[0].textContent).toContain('Stalled deals');
        expect(rows[0].textContent).toContain('Not applied here');
        expect(rows[1].textContent).toContain('Idle follow-up');
        expect(rows[1].textContent).toContain('Version 1 in force');
        expect(rows[1].textContent).toContain('Version 2 available');
        expect(rows[2].textContent).toContain('Retired');
        expect(rows[2].textContent).toContain('No longer linked');
        expect(rows[0].textContent).not.toContain('available');
        expect(byId('crm-rule-templates-rules-link')!.getAttribute('href')).toBe('/t/acme/admin/crm/automation-rules');
    });

    it('says when the organization shares no template yet', () => {
        renderPage([]);
        expect(byId('crm-rule-templates-list')).toBeNull();
        expect(screen.getByText('No rule templates yet')).toBeTruthy();
    });

    it('shows what applying would change, field by field, with the fields changed here kept', () => {
        renderPage();
        openTemplate(OLDER, { plan: updatePlan(), rollback: REVERT });
        expect(byId('crm-rule-template-apply-kind')!.textContent).toContain('Applying changes the rule linked to this template');
        const fields = within(byId('crm-rule-template-apply-fields')!).getAllByRole('listitem');
        expect(fields).toHaveLength(2);
        expect(fields[0].textContent).not.toContain('Your change kept');
        expect(fields[1].textContent).toContain('Your change kept');
        expect(fields[1].textContent).toContain('Here: Our idle deals');
        expect(byId('crm-rule-template-apply')!.textContent).toBe('Apply version 2');
    });

    it('applies the version previewed, naming the act the preview followed, and the list reads again', async () => {
        renderPage();
        openTemplate(OLDER, { plan: updatePlan(), rollback: REVERT });
        answers.push(async () =>
            jsonResponse(200, { application: application({ id: 'app-2', outcome: 'UPDATED', templateVersion: 2 }), ruleId: 'rule-1', replayed: false }),
        );
        fireEvent.click(byId('crm-rule-template-apply')!);
        await flush();
        const [call] = sent();
        expect(call.url).toBe('/api/t/acme/admin/crm/rule-templates/tpl-old/apply');
        expect(call.method).toBe('POST');
        expect(call.body).toEqual({ version: 2, expectedApplicationId: 'app-old', commandId: expect.stringMatching(/^crm-template-apply-/) });
        expect(byId('crm-rule-template-sheet-notice')!.textContent).toBe('Version 2 applied. The rule here was changed.');
        expect(byId('crm-rule-templates-notice')!.textContent).toBe('Version 2 applied. The rule here was changed.');
        expect(mockRereads).toEqual(
            expect.arrayContaining([TEMPLATES_PATH, templateApplyPath('tpl-old', 2), templateRollbackPath('tpl-old'), templateApplicationsPath('tpl-old')]),
        );
    });

    it('makes a new rule from a template never applied here, showing the values it would have', async () => {
        renderPage();
        openTemplate(NEW, {
            plan: updatePlan({ templateId: 'tpl-new', version: 1, kind: 'CREATE', ruleId: null, next: VALUES, fields: [], changed: [], keptLocal: [], expectedApplicationId: null }),
        });
        expect(byId('crm-rule-template-apply-next')!.textContent).toContain('Follow up on the deal');
        expect(byId('crm-rule-template-rollback')).toBeNull();
        answers.push(async () => jsonResponse(201, { application: application({ id: 'app-n' }), ruleId: 'rule-9', replayed: false }));
        fireEvent.click(byId('crm-rule-template-apply')!);
        await flush();
        expect(sent()[0].body).toEqual({ version: 1, expectedApplicationId: null, commandId: expect.any(String) });
        expect(byId('crm-rule-template-sheet-notice')!.textContent).toContain('A new rule was made, paused');
    });

    it.each([
        ['retired', { retired: true }, 'crm-rule-template-apply-retired'],
        ['name taken', { nameTaken: true }, 'crm-rule-template-apply-name-taken'],
    ] as const)('offers no Apply for a %s template', (_, over, warning) => {
        renderPage();
        openTemplate(OLDER, { plan: updatePlan(over), rollback: REVERT });
        expect(byId(warning)).not.toBeNull();
        expect(byId('crm-rule-template-apply')).toBeNull();
    });

    it('offers no Apply when the version is already in force here', () => {
        renderPage();
        openTemplate(OLDER, { plan: updatePlan({ kind: 'ALREADY_APPLIED', fields: [] }), rollback: REVERT });
        expect(byId('crm-rule-template-apply-kind')!.textContent).toBe('This version is already in force here.');
        expect(byId('crm-rule-template-apply')).toBeNull();
    });

    it('sends a lost answer again under the same command id', async () => {
        renderPage();
        openTemplate(OLDER, { plan: updatePlan(), rollback: REVERT });
        answers.push(async () => {
            throw new Error('network');
        });
        fireEvent.click(byId('crm-rule-template-apply')!);
        await flush();
        expect(byId('crm-rule-template-sheet-notice')!.textContent).not.toContain('applied');
        answers.push(async () => jsonResponse(200, { application: application({ outcome: 'UPDATED', templateVersion: 2 }), ruleId: 'rule-1', replayed: true }));
        fireEvent.click(byId('crm-rule-template-apply')!);
        await flush();
        const [first, second] = sent();
        expect(second.body.commandId).toBe(first.body.commandId);
    });

    it('reads everything again after a stale refusal and asks the person to act again', async () => {
        renderPage();
        openTemplate(OLDER, { plan: updatePlan(), rollback: REVERT });
        answers.push(async () =>
            jsonResponse(409, { error: { code: 'CONFLICT', message: 'Applied meanwhile.', details: { reason: 'CRM_STALE_VERSION', currentApplicationId: 'app-x' } } }),
        );
        fireEvent.click(byId('crm-rule-template-apply')!);
        await flush();
        expect(byId('crm-rule-template-sheet-notice')!.textContent).toBe(
            'Something here changed since you read it. Check the preview and act again.',
        );
        expect(mockRereads).toEqual(
            expect.arrayContaining([templateApplyPath('tpl-old', 2), templateRollbackPath('tpl-old'), templateApplicationsPath('tpl-old')]),
        );
        expect(mockRereads).not.toContain(TEMPLATES_PATH);
    });

    it('rolls back the act the preview follows, saying what it would do first', async () => {
        renderPage();
        openTemplate(OLDER, { plan: updatePlan(), rollback: REVERT });
        expect(byId('crm-rule-template-rollback-kind')!.textContent).toBe(
            'Rolling back puts the rule back to version 1. Fields you changed here yourself are kept.',
        );
        expect(byId('crm-rule-template-rollback-kept')!.textContent).toContain('Kept as changed here:');
        answers.push(async () =>
            jsonResponse(200, { application: application({ id: 'app-r', kind: 'ROLLBACK', outcome: 'REVERTED', templateVersion: 1 }), ruleId: 'rule-1', replayed: false }),
        );
        fireEvent.click(byId('crm-rule-template-rollback')!);
        await flush();
        const [call] = sent();
        expect(call.url).toBe('/api/t/acme/admin/crm/rule-templates/tpl-old/rollback');
        expect(call.body).toEqual({ expectedApplicationId: 'app-old', commandId: expect.stringMatching(/^crm-template-rollback-/) });
        expect(byId('crm-rule-template-sheet-notice')!.textContent).toBe('Rolled back. Version 1 is in force here again.');
    });

    it('offers no rollback once the rule is unlinked, and names an outcome a later build recorded as Other', () => {
        renderPage();
        openTemplate(UNLINKED, {
            plan: updatePlan({ templateId: 'tpl-gone', version: 1, retired: true }),
            // A later build's outcome, which this build's union does not name.
            history: [UNLINKED.latest!, { ...application({ id: 'app-later' }), outcome: 'LATER_OUTCOME' } as unknown as ApplicationWire],
        });
        expect(byId('crm-rule-template-rollback')).toBeNull();
        expect(byId('crm-rule-template-rollback-heading')).toBeNull();
        const rows = within(byId('crm-rule-template-history')!).getAllByRole('listitem');
        expect(rows[0].textContent).toContain('Rolled back');
        expect(rows[0].textContent).toContain('Unlinked');
        expect(rows[1].textContent).toContain('Other');
    });
});
