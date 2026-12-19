/**
 * The organization's CRM rule templates (Inflect Business P11.3b2), rendered
 * for an organization administrator and for a portfolio reader.
 *
 *   1. The list shows every template, retired ones too; a reader sees no way
 *      to write one and is told who writes them.
 *   2. A template opens beside the list through the URL, which the page reads
 *      on the server.
 *   3. The sheet shows where each workspace stands, by its latest act, and the
 *      fields each version changed; a reader sees no action.
 *   4. Retiring and restoring send the status and read the page again.
 *   5. The form names what the server would refuse before anything is sent,
 *      keeps a command id while the same change is sent again, and a new
 *      version names the version read; a stale refusal reads the page again.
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

const mockReplace = jest.fn();
const mockRefresh = jest.fn();
jest.mock('next/navigation', () => ({
    useParams: () => ({ orgSlug: 'firm' }),
    useRouter: () => ({ push: jest.fn(), replace: mockReplace, refresh: mockRefresh, back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/org/firm/crm/templates',
    useSearchParams: () => new URLSearchParams(''),
}));

jest.mock('@/lib/org-context-provider', () => {
    const apiUrl = (path: string) => `/api/org/firm${path.startsWith('/') ? path : `/${path}`}`;
    return { useOrgApiUrl: () => apiUrl };
});

// Both the list and the sheet load the form lazily; here it is the form itself.
jest.mock('next/dynamic', () => ({
    __esModule: true,
    default: () => require('@/app/org/[orgSlug]/(app)/crm/templates/TemplateFormModal').TemplateFormModal,
}));

jest.mock('@/components/ui/tooltip', () => ({
    __esModule: true,
    Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    TooltipProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    InfoTooltip: ({ content }: { content: string }) => <span>{content}</span>,
    DynamicTooltipWrapper: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

import { OrgRuleTemplatesClient } from '@/app/org/[orgSlug]/(app)/crm/templates/OrgRuleTemplatesClient';
import type {
    OrgTemplateAdoptionWire,
    OrgTemplateDetailWire,
    OrgTemplateVersionWire,
    OrgTemplateWire,
} from '@/app/org/[orgSlug]/(app)/crm/templates/org-template-ui';
import type { CrmRuleTemplateValues } from '@/lib/crm/rule-templates';

const AT = '2026-12-19T08:00:00.000Z';
const V1: CrmRuleTemplateValues = {
    label: 'Idle deals',
    idleDays: 7,
    cooldownDays: 7,
    dailyLimit: 50,
    taskTitle: 'Follow up on the deal',
    taskDueInDays: 1,
};
const V2: CrmRuleTemplateValues = { ...V1, idleDays: 10 };

function version(n: number, values: CrmRuleTemplateValues): OrgTemplateVersionWire {
    return { id: `v-${n}`, version: n, values, valuesHash: `hash-${n}`, createdByUserId: 'u-ana', createdAt: AT };
}

function view(over: Partial<OrgTemplateWire> = {}): OrgTemplateWire {
    return {
        id: 'tpl-1',
        label: 'Stalled deals',
        status: 'ACTIVE',
        latestVersion: 2,
        current: version(2, V2),
        createdByUserId: 'u-ana',
        createdAt: AT,
        updatedAt: AT,
        ...over,
    };
}

function adoption(over: Partial<OrgTemplateAdoptionWire> = {}): OrgTemplateAdoptionWire {
    return {
        workspaceId: 'w-1',
        workspaceSlug: 'acme',
        workspaceName: 'Acme Sofia',
        applicationId: 'app-1',
        kind: 'APPLY',
        outcome: 'UPDATED',
        templateVersion: 2,
        linked: true,
        at: AT,
        ...over,
    };
}

function detail(over: Partial<OrgTemplateDetailWire> = {}): OrgTemplateDetailWire {
    return {
        ...view(),
        versions: [version(2, V2), version(1, V1)],
        adoption: [
            adoption(),
            adoption({ workspaceId: 'w-2', workspaceSlug: 'beta', workspaceName: 'Beta Varna', kind: 'ROLLBACK', outcome: 'UNLINKED', templateVersion: 1, linked: false }),
        ],
        canManage: true,
        ...over,
    };
}

const ACTIVE = view();
const RETIRED = view({ id: 'tpl-2', label: 'Old follow-up', status: 'RETIRED', latestVersion: 1, current: version(1, V1) });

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
    mockReplace.mockClear();
    mockRefresh.mockClear();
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

function renderPage(
    over: { canManage?: boolean; templates?: OrgTemplateWire[]; open?: OrgTemplateDetailWire | null; openMissing?: boolean } = {},
) {
    return render(
        <OrgRuleTemplatesClient
            orgSlug="firm"
            canManage={over.canManage ?? true}
            templates={over.templates ?? [ACTIVE, RETIRED]}
            open={over.open ?? null}
            openMissing={over.openMissing ?? false}
        />,
    );
}

const byId = (id: string) => document.getElementById(id);
const input = (id: string) => byId(id) as HTMLInputElement;
const type = (id: string, value: string) => fireEvent.change(input(id), { target: { value } });

describe('the organization’s CRM rule templates', () => {
    it('lists every template, retired ones too, and opens one through the URL', () => {
        renderPage();
        const rows = within(byId('org-crm-rule-templates-list')!).getAllByRole('listitem');
        expect(rows).toHaveLength(2);
        expect(rows[0].textContent).toContain('Stalled deals');
        expect(rows[0].textContent).not.toContain('Retired');
        expect(rows[1].textContent).toContain('Old follow-up');
        expect(rows[1].textContent).toContain('Retired');
        fireEvent.click(byId('org-crm-rule-templates-open-tpl-1')!);
        expect(mockReplace).toHaveBeenCalledWith('/org/firm/crm/templates?template=tpl-1', { scroll: false });
    });

    it('offers a reader no way to write one, and says who writes them', () => {
        renderPage({ canManage: false, templates: [] });
        expect(byId('org-crm-rule-templates-add')).toBeNull();
        expect(byId('org-crm-rule-templates-read-only')!.textContent).toBe('Only an organization administrator writes templates.');
        expect(screen.getByText('An organization administrator writes them.')).toBeTruthy();
    });

    it('says when the URL names a template the organization does not hold', () => {
        renderPage({ openMissing: true });
        expect(byId('org-crm-rule-templates-missing')).not.toBeNull();
        expect(byId('org-crm-rule-template-sheet')).toBeNull();
    });

    it('shows where each workspace stands by its latest act, and what each version changed', () => {
        renderPage({ open: detail() });
        const workspaces = within(byId('org-crm-rule-template-adoption')!).getAllByRole('listitem');
        expect(workspaces).toHaveLength(2);
        expect(workspaces[0].textContent).toContain('Acme Sofia');
        expect(workspaces[0].textContent).toContain('Rule changed');
        expect(workspaces[0].textContent).toContain('Version 2 in force');
        expect(workspaces[1].textContent).toContain('Beta Varna');
        expect(workspaces[1].textContent).toContain('Unlinked');
        expect(workspaces[1].textContent).toContain('No longer linked');
        const versions = within(byId('org-crm-rule-template-versions')!).getAllByRole('listitem');
        expect(versions[0].textContent).toContain('Version 2');
        expect(versions[0].textContent).toContain('Changed:');
        expect(versions[1].textContent).toContain('Version 1');
        expect(versions[1].textContent).not.toContain('Changed:');
    });

    it('offers a reader no action on a template', () => {
        renderPage({ canManage: false, open: detail({ canManage: false }) });
        expect(byId('org-crm-rule-template-actions')).toBeNull();
        expect(byId('org-crm-rule-template-adoption')).not.toBeNull();
    });

    it('retires a template and reads the page again; a retired one offers Restore and no new version', async () => {
        const { unmount } = renderPage({ open: detail() });
        answers.push(async () => jsonResponse(200, { template: detail({ status: 'RETIRED' }), changed: true }));
        fireEvent.click(byId('org-crm-rule-template-retire')!);
        await flush();
        expect(sent()[0]).toEqual({ url: '/api/org/firm/crm/rule-templates/tpl-1/status', method: 'PUT', body: { status: 'RETIRED' } });
        expect(byId('org-crm-rule-template-notice')!.textContent).toBe('Stalled deals is retired.');
        expect(mockRefresh).toHaveBeenCalled();
        unmount();

        renderPage({ open: detail({ status: 'RETIRED' }) });
        expect(byId('org-crm-rule-template-retired')).not.toBeNull();
        expect(byId('org-crm-rule-template-new-version')).toBeNull();
        expect(byId('org-crm-rule-template-restore')).not.toBeNull();
    });

    it('names what the server would refuse before anything is sent', async () => {
        renderPage();
        fireEvent.click(byId('org-crm-rule-templates-add')!);
        await flush();
        type('org-crm-rule-template-label', 'Idle deals');
        type('org-crm-rule-template-task-title', 'Follow up');
        fireEvent.click(byId('org-crm-rule-template-save')!);
        await flush();
        expect(byId('org-crm-rule-template-error')!.textContent).toContain('Name the template');
        type('org-crm-rule-template-name', 'Stalled deals');
        type('org-crm-rule-template-dailyLimit', '0');
        fireEvent.click(byId('org-crm-rule-template-save')!);
        await flush();
        expect(byId('org-crm-rule-template-error')).not.toBeNull();
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('writes a new template, keeping its command id while the same change is sent again, and opens it', async () => {
        renderPage();
        fireEvent.click(byId('org-crm-rule-templates-add')!);
        await flush();
        expect(input('org-crm-rule-template-idleDays').value).toBe('7');
        type('org-crm-rule-template-name', 'Stalled deals');
        type('org-crm-rule-template-label', 'Idle deals');
        type('org-crm-rule-template-task-title', 'Follow up on the deal');
        answers.push(async () => {
            throw new Error('network');
        });
        fireEvent.click(byId('org-crm-rule-template-save')!);
        await flush();
        answers.push(async () => jsonResponse(201, { template: detail({ id: 'tpl-9', latestVersion: 1 }), replayed: false }));
        fireEvent.click(byId('org-crm-rule-template-save')!);
        await flush();
        const [first, second] = sent();
        expect(first.url).toBe('/api/org/firm/crm/rule-templates');
        expect(first.body).toEqual({ name: 'Stalled deals', values: V1, commandId: expect.stringMatching(/^crm-template-create-/) });
        expect(second.body.commandId).toBe(first.body.commandId);
        expect(byId('org-crm-rule-templates-notice')!.textContent).toBe('Stalled deals was written as version 1.');
        expect(mockReplace).toHaveBeenCalledWith('/org/firm/crm/templates?template=tpl-9', { scroll: false });
        expect(mockRefresh).toHaveBeenCalled();
    });

    it('sends a changed form as a new command', async () => {
        renderPage();
        fireEvent.click(byId('org-crm-rule-templates-add')!);
        await flush();
        type('org-crm-rule-template-name', 'Stalled deals');
        type('org-crm-rule-template-label', 'Idle deals');
        type('org-crm-rule-template-task-title', 'Follow up on the deal');
        answers.push(async () => jsonResponse(500, { error: { code: 'INTERNAL', message: 'Try again.' } }));
        fireEvent.click(byId('org-crm-rule-template-save')!);
        await flush();
        type('org-crm-rule-template-idleDays', '9');
        answers.push(async () => jsonResponse(201, { template: detail({ id: 'tpl-9', latestVersion: 1 }), replayed: false }));
        fireEvent.click(byId('org-crm-rule-template-save')!);
        await flush();
        const [first, second] = sent();
        expect(second.body.values.idleDays).toBe(9);
        expect(second.body.commandId).not.toBe(first.body.commandId);
    });

    it('writes a next version naming the version read, and says when nothing changed', async () => {
        renderPage({ open: detail() });
        fireEvent.click(byId('org-crm-rule-template-new-version')!);
        await flush();
        expect(byId('org-crm-rule-template-name')).toBeNull();
        expect(input('org-crm-rule-template-idleDays').value).toBe('10');
        answers.push(async () => jsonResponse(200, { template: detail(), changed: false, replayed: false }));
        fireEvent.click(byId('org-crm-rule-template-save')!);
        await flush();
        const [call] = sent();
        expect(call.url).toBe('/api/org/firm/crm/rule-templates/tpl-1/versions');
        expect(call.body).toEqual({ values: V2, expectedVersion: 2, commandId: expect.stringMatching(/^crm-template-version-/) });
        expect(byId('org-crm-rule-template-notice')!.textContent).toBe('Nothing changed: the newest version already holds these values.');
        expect(mockRefresh).toHaveBeenCalled();
    });

    it('reads the page again after a stale version and asks the person to make the change again', async () => {
        renderPage({ open: detail() });
        fireEvent.click(byId('org-crm-rule-template-new-version')!);
        await flush();
        type('org-crm-rule-template-idleDays', '12');
        answers.push(async () =>
            jsonResponse(409, { error: { code: 'CONFLICT', message: 'Changed meanwhile.', details: { reason: 'CRM_STALE_VERSION' } } }),
        );
        fireEvent.click(byId('org-crm-rule-template-save')!);
        await flush();
        expect(byId('org-crm-rule-template-save')).toBeNull();
        expect(byId('org-crm-rule-template-notice')!.textContent).toBe(
            'The template changed since you read it. Read it again and make your change again.',
        );
        expect(mockRefresh).toHaveBeenCalled();
    });
});
