/**
 * The compliance pages: what a person takes off a list and puts back by hand
 * while the undo toast is still open stays on the list, and neither the
 * removal nor an add of what the server never lost is sent.
 *
 * The server still had the row, so the add was refused as already there or
 * changed nothing, the row stayed hidden, and five seconds later it was
 * removed. PM's lists: `pm-removal-taken-back.test.tsx`.
 */
import * as React from 'react';
import { act, fireEvent, render, waitFor } from '@testing-library/react';
import { SWRConfig } from 'swr';

jest.mock('sonner', () => jest.requireActual('../helpers/undo-toasts').sonnerDouble);
jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock());
const mockParams = { tenantSlug: 'acme', taskId: 'task_1', controlId: 'ctrl_1', packId: 'pack_1', runId: 'run_1' };
jest.mock('next/navigation', () => ({
    useParams: () => mockParams,
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme',
    useSearchParams: () => new URLSearchParams(),
    useSelectedLayoutSegment: () => null,
    useSelectedLayoutSegments: () => [],
}));
// The pickers are another suite's: here each is a plain field that takes the value picked.
jest.mock('@/components/ui/combobox', () => ({
    ...jest.requireActual('@/components/ui/combobox'),
    Combobox: (p: { id?: string; 'aria-label'?: string; options?: Array<{ value: string }>; setSelected: (o: unknown) => void }) => (
        <input data-picker={p['aria-label'] ?? p.id} onChange={(e) => p.setSelected(p.options?.find((o) => o.value === e.target.value) ?? null)} />
    ),
}));
jest.mock('@/components/ui/entity-picker', () => ({
    ...jest.requireActual('@/components/ui/entity-picker'),
    EntityPicker: (p: { id: string; onChange: (id: string) => void }) => <input data-picker={p.id} onChange={(e) => p.onChange(e.target.value)} />,
}));
jest.mock('@/components/ui/user-combobox', () => ({
    ...jest.requireActual('@/components/ui/user-combobox'),
    UserCombobox: (p: { placeholder?: string; onChange: (id: string | null) => void }) => <input data-picker={p.placeholder} onChange={(e) => p.onChange(e.target.value)} />,
}));

import ClientTeamSheet from '@/app/org/[orgSlug]/(app)/tenants/ClientTeamSheet';
import { ToolsTab } from '@/app/t/[tenantSlug]/(app)/agents/[agentId]/tabs/ToolsTab';
import PackDetailPage from '@/app/t/[tenantSlug]/(app)/audits/packs/[packId]/page';
import { ControlMappingsTab } from '@/app/t/[tenantSlug]/(app)/controls/[controlId]/_tabs/ControlMappingsTab';
import ControlDetailPage from '@/app/t/[tenantSlug]/(app)/controls/[controlId]/page';
import { EvidenceDetailSheet } from '@/app/t/[tenantSlug]/(app)/evidence/EvidenceDetailSheet';
import TaskDetailPage from '@/app/t/[tenantSlug]/(app)/tasks/[taskId]/page';
import TestRunPage from '@/app/t/[tenantSlug]/(app)/tests/runs/[runId]/page';
import VendorDetailPage from '@/app/t/[tenantSlug]/(app)/vendors/[vendorId]/page';
import PolicyTraceabilityPanel from '@/components/PolicyTraceabilityPanel';
import TraceabilityPanel from '@/components/TraceabilityPanel';
import { TooltipProvider } from '@/components/ui/tooltip';
import { __pendingUndoToastCountForTest, __resetPendingUndoToastsForTest } from '@/components/ui/hooks/use-toast-with-undo';
import { getPermissionsForRole } from '@/lib/permissions';
import { TenantProvider } from '@/lib/tenant-context-provider';

import { closeUndoWindows, undoToasts } from '../helpers/undo-toasts';

const AT = '2026-02-01T00:00:00.000Z';
const TASK = {
    id: 'task_1', title: 'Rotate the keys', status: 'OPEN', priority: 'P1', type: 'TASK', severity: null, assigneeUserId: null, reviewerUserId: null, dueDate: null, description: null,
    createdAt: AT, updatedAt: AT, watchers: [{ id: 'w1', userId: 'me', user: { name: 'Ada', email: 'ada@example.test' } }], _count: { links: 1, comments: 0, evidence: 0 },
};
const LINK = { id: 'lk1', entityType: 'CONTROL', entityId: 'ctrl_9', relation: 'RELATES_TO', createdAt: AT, name: 'Access reviews', path: '/controls/ctrl_9' };
const CONTROL = {
    id: 'ctrl_1', name: 'Access reviews', code: 'AC-1', annexId: null, status: 'IN_PROGRESS', applicability: 'APPLICABLE', category: null, frequency: null, ownerUserId: null, owner: null,
    contributors: [{ user: { id: 'bob', name: 'Bob', email: 'bob@example.test' } }], _count: { controlTasks: 0, evidenceLinks: 0, evidenceControlLinks: 0, frameworkMappings: 0 }, doneControlTasks: 0,
};
const MAPPING = { id: 'm1', fromRequirementId: 'req_1', fromRequirement: { id: 'req_1', code: 'A.5.1', title: 'Policies', framework: { name: 'ISO 27001' } }, applicability: 'NOT_APPLICABLE', applicabilityJustification: 'Out of scope' };
const RUN = {
    id: 'run_1', status: 'RUNNING', result: null, notes: null, findingSummary: null, executedAt: null, controlId: 'ctrl_1', testPlanId: 'plan_1',
    testPlan: { id: 'plan_1', name: 'Quarterly review', controlId: 'ctrl_1', frequency: 'QUARTERLY', steps: [] }, executedBy: null, createdBy: null, createdAt: AT,
    evidence: [{ id: 'el1', kind: 'EVIDENCE', url: null, note: null, fileId: null, evidenceId: 'ev_1', evidence: { id: 'ev_1', title: 'Review export', type: 'FILE' }, createdBy: null, createdAt: AT }],
};
/** What the server holds: every read by its path. Nothing in these tests changes it. */
const READS: Record<string, unknown> = {
    '/tasks/task_1': TASK,
    '/tasks/task_1/links': [LINK],
    '/controls/ctrl_1/page-data': { control: CONTROL, syncStatus: null },
    '/controls/ctrl_1/requirements': [MAPPING],
    '/controls/frameworks': [{ id: 'fw', name: 'ISO 27001' }],
    '/controls/frameworks/fw/requirements': [{ id: 'req_1', code: 'A.5.1', title: 'Policies' }],
    '/admin/agents/ag_1/tools': { agentId: 'ag_1', available: ['list_risks'], granted: [{ id: 'g1', toolName: 'list_risks', grantedByUserId: 'me', createdAt: AT }] },
    '/evidence/ev_1': { id: 'ev_1', title: 'Review export', type: 'TEXT', status: 'DRAFT', content: null, createdAt: AT, updatedAt: AT, reviews: [], evidenceControlLinks: [{ controlId: 'ctrl_9', control: { id: 'ctrl_9', name: 'Access reviews', code: 'AC-1' } }] },
    '/evidence': { rows: [{ id: 'ev_1', title: 'Review export' }], truncated: false },
    '/audits/packs/pack_1': {
        id: 'pack_1', name: 'FY26 pack', status: 'DRAFT', frozenAt: null, frozenBy: null, cycle: { id: 'cy', frameworkKey: 'ISO27001', frameworkName: 'ISO 27001' }, _count: { items: 1, shares: 0 },
        items: [{ id: 'it1', entityType: 'CONTROL', entityId: 'ctrl_9', snapshotJson: null, displayName: 'Access reviews', sortOrder: 0 }],
    },
    '/controls': [{ id: 'ctrl_9', name: 'Access reviews', code: 'AC-1' }],
    '/risks': [{ id: 'risk_1', title: 'Phishing', status: 'OPEN' }],
    '/tests/runs/run_1': RUN,
    '/audits/packs': [],
    '/controls/ctrl_1/traceability': { risks: [{ id: 't1', rationale: null, risk: { id: 'risk_1', title: 'Phishing', status: 'OPEN' } }], controls: [], assets: [] },
    '/policies/pol_1/traceability': { controls: [{ id: 'pc1', source: 'DIRECT', control: { id: 'ctrl_9', name: 'Access reviews', code: 'AC-1', status: 'IMPLEMENTED' } }], risks: [], assets: [] },
    '/vendors/v1': { id: 'v1', name: 'Cloudworks', status: 'ACTIVE', criticality: 'HIGH', inherentRisk: null, dataAccess: null, contacts: [], _count: {}, createdAt: AT, updatedAt: AT },
    '/vendors/v1/links': [{ id: 'vl1', entityType: 'ASSET', entityId: 'as_1', entityName: 'Payroll', relation: 'RELATED', createdAt: AT }],
    '/vendors/v1/subprocessors': [{ id: 'sp1', subprocessorVendorId: 'v2', purpose: 'Mail', country: null, subprocessor: { name: 'Mailworks', country: 'BG', criticality: 'LOW', inherentRisk: null } }],
    '/vendors/v1/subprocessors/chain': { vendorId: 'v1', name: 'Cloudworks', criticality: 'HIGH', inherentRisk: null, depth: 0, subprocessors: [] },
    '/api/org/firm/tenants/t_1/team': { assigned: [{ userId: 'bob', name: 'Bob', email: 'bob@example.test' }], available: [{ userId: 'eve', name: 'Eve', email: 'eve@example.test' }] },
    '/assets/as_1/traceability': { risks: [{ id: 't1', rationale: null, risk: { id: 'risk_1', title: 'Phishing', status: 'OPEN' } }], controls: [], assets: [] },
};

let sent: string[];
beforeEach(() => {
    undoToasts.length = 0;
    sent = [];
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input).replace('/api/t/acme', '').replace(/\?.*$/, '');
        const method = init?.method ?? 'GET';
        if (method !== 'GET') sent.push(`${method} ${path}${init?.body ? ` ${String(init.body)}` : ''}`);
        const body = method === 'GET' ? READS[path] : {};
        return { ok: body !== undefined, status: body === undefined ? 404 : 200, url: String(input), headers: new Headers(), json: async () => body ?? {}, text: async () => JSON.stringify(body ?? {}) } as Response;
    }) as unknown as typeof fetch;
});
afterEach(() => act(() => __resetPendingUndoToastsForTest()));

const show = (ui: React.ReactElement) =>
    render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
            <TenantProvider
                value={{
                    userId: 'me', tenantId: 't1', tenantSlug: 'acme', tenantName: 'Acme', role: 'OWNER', membershipRole: 'OWNER',
                    permissions: { canRead: true, canWrite: true, canAdmin: true, canAudit: true, canExport: true },
                    appPermissions: getPermissionsForRole('OWNER'), modules: { processCanvas: false },
                } as never}
            >
                <TooltipProvider>{ui}</TooltipProvider>
            </TenantProvider>
        </SWRConfig>,
    );
const find = (selector: string) =>
    waitFor(() => {
        const el = document.querySelector<HTMLElement>(selector);
        if (!el || (el as HTMLButtonElement).disabled) throw new Error(`no ${selector} to use`);
        return el;
    });
const press = async (selector: string) => {
    const el = await find(selector);
    await act(async () => void fireEvent.click(el));
};
const pick = async (picker: string, value: string) => {
    const el = await find(`[data-picker="${picker}"]`);
    await act(async () => void fireEvent.change(el, { target: { value } }));
};

const trace = (entityType: 'control' | 'asset', entityId: string) => (
    <TraceabilityPanel apiBase="/api/t/acme" entityType={entityType} entityId={entityId} canLinkControlRisk canLinkAsset tenantHref={(p) => p} tenantSlug="acme" />
);

/** A promise that React's `use` reads at once, as one it has awaited before. */
const settled = <T,>(value: T) => Object.assign(Promise.resolve(value), { status: 'fulfilled', value });
const vendor = () => <VendorDetailPage params={settled({ tenantSlug: 'acme', vendorId: 'v1' })} />;

const linkRisk = async () => {
    await press('#add-risk-link-btn');
    await pick('risk-select', 'risk_1');
    await press('#confirm-risk-link');
};

const PLACES: Array<{ name: string; ui: () => React.ReactElement; open?: () => Promise<void>; remove: string; putBack: () => Promise<void> }> = [
    { name: "a task's watcher", ui: () => <TaskDetailPage />, remove: '#remove-watcher-me', putBack: () => press('#watch-toggle-btn') },
    {
        name: "a task's link",
        ui: () => <TaskDetailPage />,
        open: () => press('#tab-links'),
        remove: '#remove-link-lk1',
        async putBack() {
            await press('#add-link-btn');
            await pick('link-entity-type', 'CONTROL');
            await pick('link-entity-id', 'ctrl_9');
            await press('#submit-link-btn');
        },
    },
    {
        name: "a control's contributor",
        ui: () => <ControlDetailPage />,
        remove: '#remove-contributor-bob',
        async putBack() {
            await pick('Select a member…', 'bob');
            await press('#add-contributor-btn');
        },
    },
    {
        name: "a control's requirement",
        ui: () => <ControlMappingsTab controlId="ctrl_1" canWrite onMutated={() => {}} />,
        remove: '#unmap-m1',
        async putBack() {
            await press('#map-requirement-btn');
            await pick('framework-select', 'fw');
            await find('[data-picker="requirement-select"]');
            await pick('requirement-select', 'req_1');
            await press('#submit-mapping-btn');
        },
    },
    {
        name: "an agent's tool",
        ui: () => <ToolsTab tenantSlug="acme" agentId="ag_1" canGrantTools onChanged={() => {}} />,
        remove: '[data-testid="agent-tool-revoke-list_risks"]',
        async putBack() {
            await pick('agent-tool-grant-input', 'list_risks');
            await press('[data-testid="agent-tool-grant-submit"]');
        },
    },
    {
        name: 'a control of a piece of evidence',
        ui: () => <EvidenceDetailSheet open setOpen={() => {}} evidenceId="ev_1" tenantSlug="acme" canWrite canAdmin canEditControlLinks onEdit={() => {}} onReview={() => {}} />,
        remove: '#unlink-control-ctrl_9',
        async putBack() {
            await pick('evidence-link-control-input', 'ctrl_9');
            await press('#evidence-link-control-btn');
        },
    },
    {
        name: 'an item of an audit pack',
        ui: () => <PackDetailPage />,
        remove: '#remove-pack-item-it1',
        async putBack() {
            await press('#add-pack-items-btn');
            await pick('Item', 'ctrl_9');
            await press('#add-item-submit');
        },
    },
    {
        name: 'the evidence of a test run',
        ui: () => <TestRunPage />,
        remove: '[aria-label="Unlink evidence"]',
        async putBack() {
            await press('#link-evidence-btn');
            await pick('evidence-kind-select', 'EVIDENCE');
            await pick('evidence-id-input', 'ev_1');
            await press('#save-evidence-link-btn');
        },
    },
    {
        name: 'a risk that a control answers',
        ui: () => trace('control', 'ctrl_1'),
        remove: '#unlink-risk-risk_1',
        putBack: linkRisk,
    },
    {
        name: 'a control of a policy',
        ui: () => <PolicyTraceabilityPanel endpoint="/api/t/acme/policies/pol_1/traceability" tenantHref={(p) => p} policyId="pol_1" apiUrl={(p) => `/api/t/acme${p}`} canWrite />,
        remove: '[aria-label="Unlink control"]',
        putBack: () => pick('policy-link-control', 'ctrl_9'),
    },
    {
        name: 'a link of a vendor',
        ui: vendor,
        open: () => press('#tab-links'),
        remove: '#remove-link-vl1',
        async putBack() {
            await press('#add-link-btn');
            await pick('link-entity-id', 'as_1');
            await press('#submit-link-btn');
        },
    },
    {
        name: "a vendor's subprocessor",
        ui: vendor,
        open: () => press('#tab-subprocessors'),
        remove: '#remove-subprocessor-sp1',
        async putBack() {
            await pick('sub-vendor-id', 'v2');
            await press('#add-subprocessor-btn');
        },
    },
    {
        name: "a member of a client's team",
        ui: () => <ClientTeamSheet orgSlug="firm" tenantId="t_1" clientName="Acme" onClose={() => {}} />,
        remove: '[data-testid="client-team-remove-bob"]',
        async putBack() {
            await pick('client-team-add', 'bob');
            await press('[data-testid="client-team-assign"]');
        },
    },
];

describe('put back by hand while its removal waits', () => {
    it.each(PLACES)('$name is shown again, and nothing is sent', async ({ ui, open, remove, putBack }) => {
        show(ui());
        await open?.();
        await press(remove);
        await waitFor(() => expect(document.querySelector(remove)).toBeNull());
        await putBack();
        await waitFor(() => expect(document.querySelector(remove)).not.toBeNull());
        expect(__pendingUndoToastCountForTest()).toBe(0);
        await closeUndoWindows();
        expect(sent).toEqual([]);
    });

    it('something new said of the link of an asset and a risk is sent, and the removal is not', async () => {
        show(trace('asset', 'as_1'));
        await press('#unlink-risk-risk_1');
        await waitFor(() => expect(document.querySelector('#unlink-risk-risk_1')).toBeNull());
        await press('#add-risk-link-btn');
        await pick('risk-select', 'risk_1');
        const why = await find('input[placeholder="Rationale (optional)"]');
        await act(async () => void fireEvent.change(why, { target: { value: 'Same data' } }));
        await press('#confirm-risk-link');
        await waitFor(() => expect(document.querySelectorAll('#unlink-risk-risk_1')).toHaveLength(1));
        await closeUndoWindows();
        expect(sent).toEqual(['POST /assets/as_1/risks {"riskId":"risk_1","rationale":"Same data"}']);
    });
});
