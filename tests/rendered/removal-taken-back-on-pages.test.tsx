/**
 * The compliance pages, while the undo toast of a removal is still open.
 *
 * What a person takes off a list and puts back by hand stays on the list, and
 * neither the removal nor an add of what the server never lost is sent.
 *
 * A page that keeps its rows in a state of its own leaves the removed one out
 * of a fresh read too, and Undo loses nothing that was added since (#6872).
 *
 * The server still had the row, so the add was refused as already there or
 * changed nothing, the row stayed hidden, and five seconds later it was
 * removed. PM's lists: `pm-removal-taken-back.test.tsx`.
 */
import * as React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { SWRConfig } from 'swr';

jest.mock('sonner', () => jest.requireActual('../helpers/undo-toasts').sonnerDouble);
jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock());
const mockParams = { tenantSlug: 'acme', frameworkKey: 'nis2', taskId: 'task_1', controlId: 'ctrl_1', packId: 'pack_1', runId: 'run_1' };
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
import { GroupMappingsSection } from '@/app/t/[tenantSlug]/(app)/admin/entra/GroupMappingsSection';
import { SharePointCard } from '@/app/t/[tenantSlug]/(app)/admin/integrations/SharePointCard';
import { ToolsTab } from '@/app/t/[tenantSlug]/(app)/agents/[agentId]/tabs/ToolsTab';
import PackDetailPage from '@/app/t/[tenantSlug]/(app)/audits/packs/[packId]/page';
import { ControlMappingsTab } from '@/app/t/[tenantSlug]/(app)/controls/[controlId]/_tabs/ControlMappingsTab';
import ControlDetailPage from '@/app/t/[tenantSlug]/(app)/controls/[controlId]/page';
import { EvidenceDetailSheet } from '@/app/t/[tenantSlug]/(app)/evidence/EvidenceDetailSheet';
import FrameworkDetailPage from '@/app/t/[tenantSlug]/(app)/frameworks/[frameworkKey]/page';
import TaskDetailPage from '@/app/t/[tenantSlug]/(app)/tasks/[taskId]/page';
import TestRunPage from '@/app/t/[tenantSlug]/(app)/tests/runs/[runId]/page';
import VendorDetailPage from '@/app/t/[tenantSlug]/(app)/vendors/[vendorId]/page';
import { VendorClientControlsPanel } from '@/app/t/[tenantSlug]/(app)/vendors/[vendorId]/_components/VendorClientControlsPanel';
import { AttachedEvidencePanel } from '@/components/AttachedEvidencePanel';
import PolicyTraceabilityPanel from '@/components/PolicyTraceabilityPanel';
import TraceabilityPanel from '@/components/TraceabilityPanel';
import { TooltipProvider } from '@/components/ui/tooltip';
import { __pendingUndoToastCountForTest, __resetPendingUndoToastsForTest } from '@/components/ui/hooks/use-toast-with-undo';
import { getPermissionsForRole } from '@/lib/permissions';
import { TenantProvider } from '@/lib/tenant-context-provider';

import { closeUndoWindows, pressUndo, sonnerDouble, undoToasts } from '../helpers/undo-toasts';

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
/** What the server holds: every read by its path, with its query where that names the read. */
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
    '/api/org/firm/members/leaver-access': { people: 1, stops: [], staying: [] },
    '/vendors/v1/documents': [{ id: 'vd1', type: 'CONTRACT', title: 'Master agreement', folder: null, createdAt: AT, validTo: null }],
    '/vendors/v1/client-controls': { rows: [{ id: 'cc1', reference: 'CUEC 1', description: 'Review access', createdAt: AT, document: null, control: null, controlDeleted: false }], summary: { total: 1, linked: 0, truncated: false } },
    '/risks/risk_1/evidence/attached': { links: [], evidence: [{ id: 'ev_1', title: 'Review export', type: 'TEXT', status: 'APPROVED', createdAt: AT }] },
    '/sso/entra/group-mappings': [{ id: 'map1', aadGroupId: 'g-ed', aadGroupName: 'Builders', role: 'READER', pmRole: null, priority: 0 }],
    '/admin/integrations/sharepoint': [{ id: 'sp_1', name: 'Head office', isEnabled: true, lastTestStatus: 'ok', configJson: { allowedSiteIds: [] } }],
    '/frameworks/nis2': { id: 'fw', key: 'nis2', name: 'NIS2', version: '2022', description: null, kind: 'REGULATION', _count: { requirements: 1, packs: 2 } },
    '/frameworks/nis2/tree': { framework: { id: 'fw', key: 'nis2', name: 'NIS2', version: '2022', kind: 'REGULATION', description: null }, nodes: [], totals: { sections: 0, requirements: 0, maxDepth: 0 } },
    '/frameworks/nis2?action=coverage': { framework: { key: 'nis2', name: 'NIS2', version: '2022' }, total: 1, mapped: 0, unmapped: 1, coveragePercent: 0, bySection: [], unmappedRequirements: [], controlMappings: [] },
    '/frameworks/nis2?action=packs': ['BASE', 'MORE'].map((key) => ({ id: key, key, name: key, chosen: true, description: null, version: null, _count: { templateLinks: 1 } })),
    '/assets/as_1/traceability': { risks: [{ id: 't1', rationale: null, risk: { id: 'risk_1', title: 'Phishing', status: 'OPEN' } }], controls: [], assets: [] },
};

/** The words of every error toast. */
const errorToast = (sonnerDouble.toast as unknown as { error: jest.Mock<void, [string]> }).error;

let sent: string[];
/** What the server answers in this test, and whether it refuses every write. */
let reads: Record<string, unknown>;
let refuses: boolean;
beforeEach(() => {
    undoToasts.length = 0;
    errorToast.mockClear();
    sent = [];
    reads = { ...READS };
    refuses = false;
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input).replace('/api/t/acme', '');
        const path = url in reads ? url : url.replace(/\?.*$/, '');
        const method = init?.method ?? 'GET';
        if (method !== 'GET') sent.push(`${method} ${path}${init?.body ? ` ${String(init.body)}` : ''}`);
        if (method !== 'GET' && refuses) {
            const refusal = { error: { code: 'FORBIDDEN', message: 'Not while the audit runs.' } };
            return { ok: false, status: 403, url: String(input), headers: new Headers(), json: async () => refusal, text: async () => JSON.stringify(refusal) } as Response;
        }
        const body = method === 'GET' ? reads[path] : {};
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

const type = async (selector: string, value: string) => {
    const el = await find(selector);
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
        name: 'the mapping of a directory group',
        ui: () => <GroupMappingsSection apiUrl={(p) => `/api/t/acme${p}`} />,
        remove: '[aria-label="Remove mapping for Builders"]',
        async putBack() {
            await type('#entra-mapping-group-id', 'G-ED');
            await press('#entra-mapping-add');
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

const text = (words: string) => () => screen.queryByText(words);
const button = (name: string) => () => screen.queryByRole('button', { name });
const list = <T,>(path: string) => READS[path] as T[];
const control = (id: string, code: string, name: string) => ({ id: `pc-${id}`, source: 'DIRECT', control: { id, name, code, status: 'IMPLEMENTED' } });

/** The pages that keep what they read in a state of their own, what somebody adds meanwhile, and how a refusal is worded. */
const OWN_ROWS: Array<{ name: string; ui: () => React.ReactElement; open?: () => Promise<void>; path: string; row: () => HTMLElement | null; remove: () => HTMLElement | null; meanwhile: unknown; added: () => HTMLElement | null; says: string }> = [
    {
        name: 'a policy and its controls',
        ui: () => <PolicyTraceabilityPanel endpoint="/api/t/acme/policies/pol_1/traceability" tenantHref={(p) => p} policyId="pol_1" apiUrl={(p) => `/api/t/acme${p}`} canWrite />,
        path: '/policies/pol_1/traceability',
        row: text('AC-1'),
        remove: button('Unlink control'),
        meanwhile: { controls: [control('ctrl_9', 'AC-1', 'Access reviews'), control('ctrl_8', 'AC-2', 'Backups')], risks: [], assets: [] },
        added: text('AC-2'),
        says: 'The control could not be unlinked.',
    },
    {
        name: 'a risk and its evidence',
        ui: () => <AttachedEvidencePanel tenantSlug="acme" entityId="risk_1" entity="risk" endpoint="/risks/risk_1/evidence/attached" apiUrl={(p) => `/api/t/acme${p}`} tenantHref={(p) => p} canWrite />,
        path: '/risks/risk_1/evidence/attached',
        row: text('Review export'),
        remove: button('× Remove'),
        meanwhile: { links: [], evidence: ['Review export', 'Access log'].map((title, i) => ({ id: `ev_${i + 1}`, title, type: 'TEXT', status: 'APPROVED', createdAt: AT })) },
        added: text('Access log'),
        says: 'The evidence could not be removed.',
    },
    {
        name: 'a vendor and its documents',
        ui: vendor,
        open: () => press('#tab-documents'),
        path: '/vendors/v1/documents',
        row: text('Master agreement'),
        remove: button('Remove'),
        meanwhile: [...list<object>('/vendors/v1/documents'), { ...list<object>('/vendors/v1/documents')[0], id: 'vd2', title: 'Annex 2' }],
        added: text('Annex 2'),
        says: 'Remove document failed',
    },
    {
        name: 'a vendor and its links',
        ui: vendor,
        open: () => press('#tab-links'),
        path: '/vendors/v1/links',
        row: text('Payroll'),
        remove: button('Remove'),
        meanwhile: [...list<object>('/vendors/v1/links'), { ...list<object>('/vendors/v1/links')[0], id: 'vl2', entityId: 'as_2', entityName: 'Website' }],
        added: text('Website'),
        says: 'Could not remove the link.',
    },
    {
        name: 'a vendor and its subprocessors',
        ui: vendor,
        open: () => press('#tab-subprocessors'),
        path: '/vendors/v1/subprocessors',
        row: text('Mailworks'),
        remove: button('Remove'),
        meanwhile: [...list<object>('/vendors/v1/subprocessors'), { id: 'sp2', subprocessorVendorId: 'v3', purpose: null, country: null, subprocessor: { name: 'Payworks', country: null, criticality: 'LOW', inherentRisk: null } }],
        added: text('Payworks'),
        says: 'Could not remove the subprocessor.',
    },
    {
        name: 'a vendor and its client-side controls',
        ui: () => <VendorClientControlsPanel tenantSlug="acme" vendorId="v1" canWrite />,
        path: '/vendors/v1/client-controls',
        row: text('Review access'),
        remove: button('Remove client-side control CUEC 1'),
        meanwhile: {
            rows: ['Review access', 'Report leavers'].map((description, i) => ({ id: `cc${i + 1}`, reference: `CUEC ${i + 1}`, description, createdAt: AT, document: null, control: null, controlDeleted: false })),
            summary: { total: 2, linked: 0, truncated: false },
        },
        added: text('Report leavers'),
        says: 'Could not remove the client-side control.',
    },
    {
        name: 'the directory groups that give a role',
        ui: () => <GroupMappingsSection apiUrl={(p) => `/api/t/acme${p}`} />,
        path: '/sso/entra/group-mappings',
        row: text('Builders'),
        remove: button('Remove mapping for Builders'),
        meanwhile: [...list<object>('/sso/entra/group-mappings'), { id: 'map2', aadGroupId: 'g-au', aadGroupName: 'Checkers', role: 'AUDITOR', pmRole: null, priority: 0 }],
        added: text('Checkers'),
        says: 'Not while the audit runs.',
    },
    {
        name: 'the SharePoint connections',
        ui: () => <SharePointCard />,
        path: '/admin/integrations/sharepoint',
        row: text('Head office'),
        remove: button('Disconnect'),
        meanwhile: [...list<object>('/admin/integrations/sharepoint'), { ...list<object>('/admin/integrations/sharepoint')[0], id: 'sp_2', name: 'Branch' }],
        added: text('Branch'),
        says: 'Not while the audit runs.',
    },
    {
        name: 'the packs of a framework in scope',
        ui: () => <FrameworkDetailPage />,
        async open() {
            const tab = await screen.findByRole('tab', { name: /Packs/ });
            await act(async () => void fireEvent.click(tab));
        },
        path: '/frameworks/nis2?action=packs',
        row: () => document.querySelector('#remove-pack-MORE'),
        remove: () => document.querySelector('#remove-pack-MORE'),
        meanwhile: [...list<object>('/frameworks/nis2?action=packs'), { ...list<object>('/frameworks/nis2?action=packs')[0], id: 'p3', key: 'LATER', name: 'Later' }],
        added: () => document.querySelector('#remove-pack-LATER'),
        says: 'Not while the audit runs.',
    },
];

describe('a list the page keeps itself, while a removal waits', () => {
    const there = (row: () => HTMLElement | null) => waitFor(() => expect(row()).not.toBeNull());
    const takeOff = async ({ ui, open, row, remove }: (typeof OWN_ROWS)[number]) => {
        const view = show(ui());
        await open?.();
        await there(row);
        await act(async () => void fireEvent.click(remove()!));
        expect(row()).toBeNull();
        return view;
    };

    it.each(OWN_ROWS)('$name: read again, it lacks the row, and Undo keeps what was added since', async (place) => {
        const view = await takeOff(place);
        reads[place.path] = place.meanwhile;
        view.unmount();
        show(place.ui());
        await place.open?.();
        await there(place.added);
        expect(place.row()).toBeNull();
        await pressUndo();
        await there(place.row);
        expect(place.added()).not.toBeNull();
        await closeUndoWindows();
        expect(sent).toEqual([]);
    });

    it.each(OWN_ROWS)('$name: a refused removal shows the row again and says why', async (place) => {
        await takeOff(place);
        refuses = true;
        await closeUndoWindows();
        await there(place.row);
        expect(sent).toHaveLength(1);
        const said = [...errorToast.mock.calls.map(([words]) => words), document.body.textContent].join(' | ');
        expect(said).toContain(place.says);
    });

    it('a mapping added again with another role is sent, and the page shows the one that stands', async () => {
        show(<GroupMappingsSection apiUrl={(p) => `/api/t/acme${p}`} />);
        await press('[aria-label="Remove mapping for Builders"]');
        await waitFor(() => expect(screen.queryByText('Builders')).toBeNull());
        await type('#entra-mapping-group-id', 'g-ed');
        await pick('entra-mapping-role', 'EDITOR');
        refuses = true;
        await press('#entra-mapping-add');
        await waitFor(() => expect(screen.queryByText('Builders')).not.toBeNull());
        await closeUndoWindows();
        expect(sent).toEqual(['POST /sso/entra/group-mappings {"aadGroupId":"g-ed","role":"EDITOR","priority":0}']);
    });
});
