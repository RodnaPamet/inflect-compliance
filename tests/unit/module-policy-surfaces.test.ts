/**
 * What the shared (Platform) surfaces hold of GRC in a workspace whose
 * organization is in EXPLICIT module mode (Inflect Business P02.1b).
 *
 * The kind-to-page maps are held COMPLETE against the enums, the permission
 * schema and the provider registry, so a new GRC kind cannot reach a CRM-only
 * workspace's forms by being forgotten; and every page they name is refused by
 * `policy.ts`, so a map can never disagree with the gate.
 */
const mode = { value: 'EXPLICIT' as 'LEGACY' | 'EXPLICIT' };
jest.mock('@/lib/server/module-grants.server', () => ({
    ...jest.requireActual('@/lib/server/module-grants.server'),
    readTenantModulePolicy: jest.fn(async () => mode.value),
}));

import { AgentProposalKind, TaskLinkEntityType, TaskSource, TaskType } from '@prisma/client';
import {
    LEGACY_AI_FEATURE_PAGE,
    LEGACY_PERMISSION_PAGE,
    LEGACY_PROVIDER_PAGE,
    LEGACY_RECORD_PAGE,
    LEGACY_TASK_SOURCE_PAGE,
    LEGACY_TASK_TYPE_PAGE,
    offeredValues,
    pageOfPermissionDomain,
    pageOfRecordKind,
} from '@/lib/modules/legacy-surfaces';
import { EXPLICIT_ADMIN_PAGE_ROOTS, EXPLICIT_PAGE_ROOTS, explicitPolicyAdmitsTenantPath, explicitPolicyHome } from '@/lib/modules/policy';
import { offersPage } from '@/lib/modules/use-offered-pages';
import { switcherEntries } from '@/lib/modules/navigation';
import {
    COMPLIANCE_NOT_IN_WORKSPACE,
    assertHoldsRecordKind,
    assertReachesPages,
    offeredPagesOf,
    policyReachesPage,
    withPolicyDomains,
} from '@/lib/server/module-policy-surface.server';
import { readTenantModulePolicy } from '@/lib/server/module-grants.server';
import { getPermissionsForRole, moduleOfPermissionDomain, PERMISSION_SCHEMA } from '@/lib/permissions';
import '@/app-layer/integrations/bootstrap';
import { registry } from '@/app-layer/integrations/registry';
import { calendarSourceTypes, offeredCalendarCategories } from '@/app-layer/usecases/compliance-calendar';
import { listAvailableProvidersFor } from '@/app-layer/usecases/integrations';
import { buildTaskFilters } from '@/app/t/[tenantSlug]/(app)/tasks/filter-defs';
import { makeRequestContext } from '../helpers/make-context';

jest.mock('@/lib/agentic/agent-switches-policy', () => ({
    ...jest.requireActual('@/lib/agentic/agent-switches-policy'),
    managedAgentsOnFor: jest.fn(async () => true),
}));

const MAPS = {
    LEGACY_AI_FEATURE_PAGE,
    LEGACY_PERMISSION_PAGE,
    LEGACY_PROVIDER_PAGE,
    LEGACY_RECORD_PAGE,
    LEGACY_TASK_SOURCE_PAGE,
    LEGACY_TASK_TYPE_PAGE,
};
const PAGES = [...new Set(Object.values(MAPS).flatMap((m) => Object.values(m)))];

beforeEach(() => {
    mode.value = 'EXPLICIT';
    jest.mocked(readTenantModulePolicy).mockClear();
});

describe('the kind-to-page maps', () => {
    it.each(Object.entries(MAPS))('%s names only pages explicit mode refuses', (_name, map) => {
        expect(Object.values(map).length).toBeGreaterThan(0);
        for (const page of Object.values(map)) {
            expect([page, explicitPolicyAdmitsTenantPath(`/t/acme${page}`)]).toEqual([page, false]);
        }
    });

    it('classify every permission domain', () => {
        const platform = Object.keys(PERMISSION_SCHEMA).filter(
            (d) => moduleOfPermissionDomain(d) === null && pageOfPermissionDomain(d) === null,
        );
        expect(platform.sort()).toEqual(['admin', 'agent_memory', 'tasks']);
    });

    it('classify every task link kind, proposal kind, task type and task source', () => {
        const unnamed = (values: string[], pageOf: (v: string) => unknown) => values.filter((v) => !pageOf(v)).sort();
        expect(unnamed(Object.values(TaskLinkEntityType), pageOfRecordKind)).toEqual([
            'ACCOUNT',
            'CLOSE_ITEM',
            'CUTOVER_ITEM',
            'DEAL',
            'EMPLOYMENT',
            'FILE',
            'FILING_DUTY',
            'PAYMENT_BATCH',
            'PURCHASE_ORDER',
            'REORDER_PROPOSAL',
            'STOCK_EXCEPTION',
        ]);
        expect(unnamed(Object.values(AgentProposalKind), pageOfRecordKind)).toEqual(['EXTERNAL_WRITE', 'MODULE']);
        expect(unnamed(Object.values(TaskType), (v) => LEGACY_TASK_TYPE_PAGE[v])).toEqual(['IMPROVEMENT', 'TASK']);
        expect(unnamed(Object.values(TaskSource), (v) => LEGACY_TASK_SOURCE_PAGE[v])).toEqual(['INTEGRATION', 'MANUAL']);
    });

    it('classify every registered integration provider', () => {
        const platform = registry.listProviders().map((p) => p.id).filter((id) => !(id in LEGACY_PROVIDER_PAGE));
        expect(platform.sort()).toEqual(['a2a-peer', 'anthropic-workspace', 'mcp-server', 'microsoft-agent-365']);
    });
});

describe('the server and the browser give one answer', () => {
    const explicit = offeredPagesOf('EXPLICIT');
    const candidates = [
        ...PAGES,
        ...EXPLICIT_PAGE_ROOTS.map((r) => `/${r}`),
        ...EXPLICIT_ADMIN_PAGE_ROOTS.map((r) => `/admin/${r}`),
        '/dashboard',
        '/agents',
        '/agents/proposals',
        '/agents/runs/r1',
        '/agents/decisions',
        '/admin/risk-matrix',
        '/admin/integrations/identity-accounts',
        '/tasks/abc?tab=links',
        '/crm/deals',
        '/admin/erp/stock',
    ];

    it.each(candidates)('%s', (page) => {
        const path = page.split('?')[0];
        expect(offersPage(explicit, page)).toBe(policyReachesPage('EXPLICIT', path));
        expect(offersPage(explicit, `/t/acme${page}`)).toBe(policyReachesPage('EXPLICIT', path));
        // A LEGACY workspace is sent no list, and offers everything.
        expect(offersPage(offeredPagesOf('LEGACY'), page)).toBe(true);
        expect(policyReachesPage('LEGACY', path)).toBe(true);
    });

    it('offers some pages and refuses others', () => {
        expect(offeredPagesOf('LEGACY')).toBeUndefined();
        expect(offersPage(explicit, '/tasks')).toBe(true);
        expect(offersPage(explicit, '/controls')).toBe(false);
    });
});

describe('a write that names a GRC record', () => {
    const ctx = { tenantId: 't1' };

    it('is refused by name in EXPLICIT mode and allowed in LEGACY', async () => {
        for (const kind of Object.keys(LEGACY_RECORD_PAGE)) {
            await expect(assertHoldsRecordKind(ctx, kind)).rejects.toMatchObject({
                status: 400,
                details: { reason: COMPLIANCE_NOT_IN_WORKSPACE },
            });
        }
        mode.value = 'LEGACY';
        for (const kind of Object.keys(LEGACY_RECORD_PAGE)) await assertHoldsRecordKind(ctx, kind);
    });

    it('reads no mode for a write that names none', async () => {
        await assertHoldsRecordKind(ctx, 'FILE');
        await assertReachesPages(ctx, [null, undefined]);
        expect(readTenantModulePolicy).not.toHaveBeenCalled();
    });
});

describe('withPolicyDomains', () => {
    it('switches off exactly the GRC domains, and only in EXPLICIT mode', () => {
        const owner = getPermissionsForRole('OWNER');
        expect(withPolicyDomains(owner, 'LEGACY')).toBe(owner);
        const masked = withPolicyDomains(owner, 'EXPLICIT');
        for (const domain of Object.keys(owner) as (keyof typeof owner)[]) {
            if (pageOfPermissionDomain(domain) === null) expect(masked[domain]).toEqual(owner[domain]);
            else expect(Object.values(masked[domain]).some(Boolean)).toBe(false);
        }
        expect(owner.controls.view).toBe(true);
    });
});

describe('the surfaces', () => {
    const offersIn = (m: 'LEGACY' | 'EXPLICIT') => (page: string) => offersPage(offeredPagesOf(m), page);

    it('a choice keeps the values that are any workspace\'s', () => {
        const types = Object.values(TaskType);
        expect(offeredValues(types, LEGACY_TASK_TYPE_PAGE, offersIn('LEGACY'))).toEqual(types);
        expect(offeredValues(types, LEGACY_TASK_TYPE_PAGE, offersIn('EXPLICIT')).sort()).toEqual(['IMPROVEMENT', 'TASK']);
    });

    it('the task filters drop the GRC types, sources and the control facet', () => {
        const t = ((k: string) => k) as never;
        const build = (offers?: (page: string) => boolean) => buildTaskFilters([], t, t, null, undefined, offers);
        const valuesOf = (defs: ReturnType<typeof build>, key: string) =>
            (defs.find((f) => f.key === key)?.options ?? []).map((o) => o.value);
        const explicit = build(offersIn('EXPLICIT'));
        expect(explicit.some((f) => f.key === 'controlId')).toBe(false);
        expect(valuesOf(explicit, 'type').sort()).toEqual(['IMPROVEMENT', 'TASK']);
        expect(valuesOf(explicit, 'source').length).toBeGreaterThan(0);
        expect(valuesOf(explicit, 'source').every((v) => !(String(v) in LEGACY_TASK_SOURCE_PAGE))).toBe(true);
        const shape = (defs: ReturnType<typeof build>) => defs.map((f) => [f.key, f.options?.map((o) => o.value)]);
        expect(shape(build(offersIn('LEGACY')))).toEqual(shape(build()));
        expect(build().some((f) => f.key === 'controlId')).toBe(true);
        expect(valuesOf(build(), 'type')).toContain('CONTROL_GAP');
    });

    it('the calendar offers the categories of the sources the workspace has', async () => {
        const ctx = makeRequestContext('OWNER');
        expect(calendarSourceTypes('task').length).toBeGreaterThan(0);
        expect(await offeredCalendarCategories(ctx)).toEqual(['task']);
        mode.value = 'LEGACY';
        expect(await offeredCalendarCategories(ctx)).toBeUndefined();
    });

    it('the integrations page lists no provider that only fills a GRC register', async () => {
        const ctx = makeRequestContext('OWNER');
        const ids = async () => (await listAvailableProvidersFor(ctx)).map((p) => p.id);
        expect((await ids()).sort()).toEqual(['a2a-peer', 'anthropic-workspace', 'mcp-server', 'microsoft-agent-365']);
        mode.value = 'LEGACY';
        expect(await ids()).toEqual(registry.listProviders().map((p) => p.id));
    });

    it('the switcher leads to the mode\'s own home where neither product is offered', () => {
        const [first] = switcherEntries('COMPLIANCE', ['CRM'], () => null, false);
        expect(first.id).toBe('WORKSPACE');
        expect(`/t/acme${first.href}`).toBe(explicitPolicyHome('acme'));
        expect(switcherEntries('COMPLIANCE', ['CRM'])[0]).toEqual({ id: 'GRC', href: '/dashboard' });
    });
});
