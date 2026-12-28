/**
 * Background Job Tenant Isolation — Regression Guards
 *
 * This is the regression test suite for the critical tenant-scope bug
 * where background jobs silently widened from single-tenant to all-tenant
 * scans when services ignored the tenantId payload.
 *
 * WHAT THIS CATCHES:
 *   - Job executor ignores tenantId from payload (e.g. `_payload`)
 *   - Service function doesn't accept tenantId parameter
 *   - Service queries don't apply tenantId to WHERE clauses
 *   - Cross-tenant data leakage in results
 *
 * HOW TO ADD A NEW JOB TO THIS SUITE:
 *   1. Add a new describe() block below
 *   2. Mock the Prisma model(s) the job queries
 *   3. Use assertAllQueriesScoped() and assertNoTenantLeakage()
 *   4. Test both tenant-scoped and system-wide modes
 */

import {
    assertAllQueriesScoped,
    assertNoTenantLeakage,
    assertQueriesUnscoped,
    assertResultsBelongToTenant,
    assertScopeLogged,
} from '../helpers/tenant-scope-guard';

const TENANT_A = 'tenant-regression-a';
const TENANT_B = 'tenant-regression-b';

// ── Shared mocks ────────────────────────────────────────────────────

const mockLogger = {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
    fatal: jest.fn(),
    child: jest.fn().mockReturnThis(),
};

beforeEach(() => {
    jest.resetModules();
    jest.clearAllMocks();
    jest.mock('@/lib/observability/logger', () => ({ logger: mockLogger }));
    jest.mock('@/lib/observability/job-runner', () => ({
        runJob: jest.fn(async (_name: string, fn: () => Promise<unknown>) => fn()),
    }));
    // TP-1 — policyReviewReminder + retention now route task creation through
    // the canonical createTask (its own tenant context). Mock it so these
    // isolation guards assert the job's QUERY scoping without reaching prisma.
    jest.mock('@/app-layer/usecases/task', () => ({
        createTask: jest.fn().mockResolvedValue({ id: 'task-x', key: 'TSK-1' }),
        addTaskLink: jest.fn().mockResolvedValue({}),
    }));
    // #4400 — the reminder writes that task as the tenant's SYSTEM user, which
    // it creates on first use. Mocked for the same reason as createTask.
    jest.mock('@/app-layer/context-system', () => ({
        ...jest.requireActual('@/app-layer/context-system'),
        buildTenantSystemJobContext: jest.fn(async ({ tenantId }: { tenantId: string }) => ({
            tenantId,
            userId: `sys_${tenantId}`,
        })),
    }));
});

// ═════════════════════════════════════════════════════════════════════
// 1. vendor-renewal-check — REGRESSION for original bug
// ═════════════════════════════════════════════════════════════════════

describe('REGRESSION: vendor-renewal-check tenant isolation', () => {
    const mockVendorFindMany = jest.fn().mockResolvedValue([]);

    beforeEach(() => {
        jest.mock('@/lib/prisma', () => ({
            __esModule: true,
            default: {
                vendor: { findMany: (...args: unknown[]) => mockVendorFindMany(...args) },
            },
        }));
    });

    test('tenant-scoped: all 4 queries include tenantId', async () => {
        const { runVendorRenewalCheck } = await import(
            '../../src/app-layer/jobs/vendor-renewal-check'
        );
        await runVendorRenewalCheck({ tenantId: TENANT_A });

        assertAllQueriesScoped(mockVendorFindMany, TENANT_A, 'vendor query');
        expect(mockVendorFindMany).toHaveBeenCalledTimes(4);
    });

    test('tenant-scoped: tenant B data never touched', async () => {
        const { runVendorRenewalCheck } = await import(
            '../../src/app-layer/jobs/vendor-renewal-check'
        );
        await runVendorRenewalCheck({ tenantId: TENANT_A });

        assertNoTenantLeakage(mockVendorFindMany, TENANT_B);
    });

    test('system-wide: no tenantId in queries when omitted', async () => {
        const { runVendorRenewalCheck } = await import(
            '../../src/app-layer/jobs/vendor-renewal-check'
        );
        await runVendorRenewalCheck({});

        assertQueriesUnscoped(mockVendorFindMany);
    });

    test('tenant-scoped: results only contain target tenant', async () => {
        mockVendorFindMany.mockImplementation((args: { where: Record<string, unknown> }) => {
            const vendors = [
                { id: 'v1', tenantId: TENANT_A, name: 'A-Vendor', ownerUserId: null, nextReviewAt: new Date('2020-01-01'), contractRenewalAt: new Date('2020-01-01') },
                { id: 'v2', tenantId: TENANT_B, name: 'B-Vendor', ownerUserId: null, nextReviewAt: new Date('2020-01-01'), contractRenewalAt: new Date('2020-01-01') },
            ];
            if (args.where.tenantId) {
                return Promise.resolve(vendors.filter(v => v.tenantId === args.where.tenantId));
            }
            return Promise.resolve(vendors);
        });

        const { runVendorRenewalCheck } = await import(
            '../../src/app-layer/jobs/vendor-renewal-check'
        );
        const { items } = await runVendorRenewalCheck({ tenantId: TENANT_A });

        assertResultsBelongToTenant(items, TENANT_A);
        expect(items.find(i => i.tenantId === TENANT_B)).toBeUndefined();
    });

    test('tenant-scoped: logging shows scope', async () => {
        const { findDueVendorsAndEmitEvents } = await import(
            '../../src/app-layer/services/vendor-renewals'
        );
        await findDueVendorsAndEmitEvents({ tenantId: TENANT_A });

        assertScopeLogged(mockLogger, 'vendor renewal scan starting', {
            scope: 'tenant-scoped',
            tenantId: TENANT_A,
        });
    });
});

// ═════════════════════════════════════════════════════════════════════
// 2. policy-review-reminder — REGRESSION for same bug class
// ═════════════════════════════════════════════════════════════════════

describe('REGRESSION: policy-review-reminder tenant isolation', () => {
    const mockPolicyFindMany = jest.fn().mockResolvedValue([]);
    const mockAuditLogCreate = jest.fn().mockResolvedValue({});

    const mockPrisma = {
        policy: { findMany: (...args: unknown[]) => mockPolicyFindMany(...args) },
        auditLog: { create: (...args: unknown[]) => mockAuditLogCreate(...args) },
        // TP-5 — processOverdueReminders now routes review-due signals into
        // Task rows. These mocks keep the isolation tests green; the batched
        // taskLink lookup returns [] (no existing task), so an overdue
        // policy with an owner mints one task + link.
        taskLink: { findMany: jest.fn().mockResolvedValue([]), create: jest.fn().mockResolvedValue({}) },
        task: { create: jest.fn().mockResolvedValue({ id: 'task-x' }) },
        // #5059 — the batched ACTIVE-membership check on owners.
        tenantMembership: {
            findMany: jest.fn(async (args: { where: { OR: Array<{ tenantId: string; userId: string }> } }) => args.where.OR),
        },
    } as any; // eslint-disable-line @typescript-eslint/no-explicit-any

    test('tenant-scoped: query includes tenantId', async () => {
        const { findOverduePolicies } = await import(
            '../../src/app-layer/jobs/policyReviewReminder'
        );
        await findOverduePolicies(mockPrisma, { tenantId: TENANT_A });

        assertAllQueriesScoped(mockPolicyFindMany, TENANT_A, 'policy query');
    });

    test('tenant-scoped: tenant B never queried', async () => {
        const { findOverduePolicies } = await import(
            '../../src/app-layer/jobs/policyReviewReminder'
        );
        await findOverduePolicies(mockPrisma, { tenantId: TENANT_A });

        assertNoTenantLeakage(mockPolicyFindMany, TENANT_B);
    });

    test('system-wide: no tenantId when omitted', async () => {
        const { findOverduePolicies } = await import(
            '../../src/app-layer/jobs/policyReviewReminder'
        );
        await findOverduePolicies(mockPrisma);

        assertQueriesUnscoped(mockPolicyFindMany);
    });

    test('tenant-scoped: audit log uses correct tenantId', async () => {
        const overduePolicy = {
            id: 'pol-1', tenantId: TENANT_A, title: 'Test Policy',
            slug: 'test-policy', nextReviewAt: new Date('2020-01-01'),
            ownerUserId: 'u1',
        };
        mockPolicyFindMany.mockResolvedValue([overduePolicy]);

        const { processOverdueReminders } = await import(
            '../../src/app-layer/jobs/policyReviewReminder'
        );
        await processOverdueReminders(mockPrisma, { tenantId: TENANT_A });

        expect(mockAuditLogCreate).toHaveBeenCalledTimes(1);
        const auditData = mockAuditLogCreate.mock.calls[0][0].data;
        expect(auditData.tenantId).toBe(TENANT_A);
    });

    test('tenant-scoped: logging shows scope', async () => {
        const { findOverduePolicies } = await import(
            '../../src/app-layer/jobs/policyReviewReminder'
        );
        await findOverduePolicies(mockPrisma, { tenantId: TENANT_A });

        assertScopeLogged(mockLogger, 'policy review scan starting', {
            scope: 'tenant-scoped',
            tenantId: TENANT_A,
        });
    });
});

// ═════════════════════════════════════════════════════════════════════
// 3. task-due-notification — REGRESSION for same bug class
// ═════════════════════════════════════════════════════════════════════

describe('REGRESSION: task-due-notification tenant isolation', () => {
    const mockTaskFindMany = jest.fn().mockResolvedValue([]);
    // The job inserts via `createMany` + `skipDuplicates` — `{ count }`.
    const mockNotificationCreateMany = jest.fn().mockResolvedValue({ count: 1 });

    const mockPrisma = {
        task: { findMany: (...args: unknown[]) => mockTaskFindMany(...args) },
        notification: { createMany: (...args: unknown[]) => mockNotificationCreateMany(...args) },
    } as any; // eslint-disable-line @typescript-eslint/no-explicit-any

    // Fixed anchor so "due today" classification is deterministic.
    const NOW = new Date('2026-05-20T08:00:00.000Z');

    test('tenant-scoped: task query includes tenantId', async () => {
        const { processTaskDueNotifications } = await import(
            '../../src/app-layer/jobs/task-due-notification'
        );
        await processTaskDueNotifications(mockPrisma, { tenantId: TENANT_A, now: NOW });

        assertAllQueriesScoped(mockTaskFindMany, TENANT_A, 'task query');
    });

    test('tenant-scoped: tenant B never queried', async () => {
        const { processTaskDueNotifications } = await import(
            '../../src/app-layer/jobs/task-due-notification'
        );
        await processTaskDueNotifications(mockPrisma, { tenantId: TENANT_A, now: NOW });

        assertNoTenantLeakage(mockTaskFindMany, TENANT_B);
    });

    test('system-wide: no tenantId when omitted', async () => {
        const { processTaskDueNotifications } = await import(
            '../../src/app-layer/jobs/task-due-notification'
        );
        await processTaskDueNotifications(mockPrisma, { now: NOW });

        assertQueriesUnscoped(mockTaskFindMany);
    });

    test('notification is written to the task tenantId', async () => {
        mockTaskFindMany.mockResolvedValueOnce([
            {
                id: 'task-1',
                tenantId: TENANT_A,
                title: 'Patch servers',
                key: 'TSK-1',
                dueAt: new Date('2026-05-20T15:00:00.000Z'),
                assigneeUserId: 'user-1',
                sourceModule: null,
                tenant: { slug: 'tenant-a-slug' },
            },
        ]);

        const { processTaskDueNotifications } = await import(
            '../../src/app-layer/jobs/task-due-notification'
        );
        await processTaskDueNotifications(mockPrisma, { tenantId: TENANT_A, now: NOW });

        expect(mockNotificationCreateMany).toHaveBeenCalledTimes(1);
        expect(mockNotificationCreateMany.mock.calls[0][0].data[0].tenantId).toBe(TENANT_A);
    });

    test('tenant-scoped: logging shows scope', async () => {
        const { processTaskDueNotifications } = await import(
            '../../src/app-layer/jobs/task-due-notification'
        );
        await processTaskDueNotifications(mockPrisma, { tenantId: TENANT_A, now: NOW });

        assertScopeLogged(mockLogger, 'task-due notification scan starting', {
            scope: 'tenant-scoped',
            tenantId: TENANT_A,
        });
    });
});

// ═════════════════════════════════════════════════════════════════════
// 4. Executor Registry — Structural Guards (source-code analysis)
// ═════════════════════════════════════════════════════════════════════

describe('Executor Registry — structural tenant-scope guards', () => {
    const { readFileSync } = require('fs');
    const { resolve } = require('path');
    const registryPath = resolve(__dirname, '../../src/app-layer/jobs/executor-registry.ts');
    const registrySource = readFileSync(registryPath, 'utf8');

    // Jobs that are explicitly not tenant-scoped
    // sharepoint-delta-sync-dispatch (SP-3) is a global cross-tenant fan-out —
    // it enqueues per-connection, tenant-scoped sharepoint-delta-sync jobs.
    // dau-mau-aggregator + onboarding-abandonment-sweep are cross-tenant
    // business-KPI sweeps (no per-tenant payload — they aggregate/scan
    // across all tenants), same class as risk-snapshot / report-delivery.
    // nvd-cve-sync is a global cross-tenant system job: it ingests the global
    // CVE catalog and matches across ALL tenants' assets (same class as
    // risk-snapshot / data-lifecycle), so it takes no tenantId.
    // compliance-posture-summary-dispatch is the daily cross-tenant fan-out —
    // it enqueues per-tenant, tenant-scoped compliance-posture-summary jobs
    // (same class as sharepoint-delta-sync-dispatch / risk-snapshot).
    // identity-sync-dispatch (PR-2) is a global cross-tenant fan-out — it
    // scans enabled Okta / Google Workspace connections across all tenants
    // and enqueues a per-connection identity-sync (which IS tenant-scoped).
    // cloud-posture-collect-dispatch is the same class: it scans enabled AWS /
    // Azure / GCP posture connections across all tenants and enqueues a
    // per-connection *-posture-collect, each of which carries the tenantId it
    // read. The dispatcher itself selects only { id, tenantId, provider } — no
    // tenant CONTENT — which is what makes the cross-tenant read safe.
    // identity-leaver-dispatch is the same class again, and the read is the
    // narrowest of the three: only { id, tenantId, provider } for enabled
    // entra-id / active-directory connections. It enqueues a per-(tenant,
    // provider) identity-leaver-pass, which IS tenant-scoped and is NOT exempt.
    const EXEMPT_JOBS = [
    // Cross-tenant fan-out: it DISCOVERS tenants and enqueues a child per
    // tenant. The child (calendar-push-tenant) carries tenantId and is not exempt.
    // module-automation-sweep-dispatch (Inflect Business P11.3a) is the same
    // class: it reads { tenantId, sourceModule } off enabled module rules
    // across tenants and enqueues a per-tenant module sweep, which carries
    // the tenantId and IS tenant-scoped.
    'module-automation-sweep-dispatch',
    // module-subscription-lifecycle (Inflect Business P12.2c) reads
    // ORGANIZATIONS' module subscriptions, which no tenant owns, and writes
    // each workspace's notices in that workspace's audit context, keyed by
    // the workspace it read.
    'module-subscription-lifecycle',
    'calendar-push-dispatch','health-check', 'sync-pull', 'schedule-trigger-sweep', 'sharepoint-delta-sync-dispatch', 'sharepoint-subscription-renew', 'risk-appetite-monitor', 'risk-snapshot', 'report-delivery', 'dau-mau-aggregator', 'onboarding-abandonment-sweep', 'nvd-cve-sync', 'compliance-posture-summary-dispatch', 'identity-sync-dispatch', 'hris-sync-dispatch', 'cloud-posture-collect-dispatch', 'identity-leaver-dispatch',
    // identity-joiner-dispatch (#2687) is the leaver dispatcher's twin and the
    // read is the same narrow one: { id, tenantId, provider } for enabled
    // entra-id / active-directory connections, no tenant content. It enqueues a
    // per-(tenant, provider) identity-joiner-pass, which IS tenant-scoped and is
    // NOT exempt.
    'identity-joiner-dispatch',
    // module-maintenance-dispatch (Islestone module A2d) is a cross-tenant
    // fan-out of the same class: it reads only the ids of live workspaces
    // holding a module, no tenant content, and enqueues each module's nightly
    // jobs per workspace; those children (pm-work-item-purge,
    // pm-work-item-sortkey-rebalance) carry tenantId and are NOT exempt.
    'module-maintenance-dispatch',
    // module-quarter-hour-dispatch (Islestone module A18a) is the same fan-out
    // every quarter of an hour, for the jobs a deployment switch opens; its
    // child (pm-calendar-sync-dispatch) carries tenantId and is NOT exempt.
    'module-quarter-hour-dispatch',
    // module-weekly-numbers (Islestone module 9.1) counts one week over every
    // workspace that holds the PM module. Each workspace is read in its own
    // tenant context (`countWorkspaceWeek`), and what comes back is numbers of
    // the whole deployment.
    'module-weekly-numbers'];

    test('no executor uses _payload (unused parameter = ignored tenantId)', () => {
        const pattern = /executorRegistry\.register\('[^']+',\s*async\s*\(_payload\)/g;
        const matches = registrySource.match(pattern) || [];
        expect(matches).toEqual([]);
    });

    test('every non-exempt executor references tenantId', () => {
        // Walk each `executorRegistry.register('<name>', async (payload, ctx) => {`
        // opener, then count braces to find the matching close — the
        // previous regex `\}\);` was non-greedy and stopped at the
        // FIRST inner `});`, which for executors with nested closures
        // (e.g. `evidence-import` passing a progress callback to
        // `runEvidenceImport`) cut off the body before reaching the
        // outer `tenantId: r.tenantId` payload.
        const openerRe =
            /executorRegistry\.register\('([^']+)',\s*async\s*\([^)]*\)\s*=>\s*\{/g;
        const violations: string[] = [];

        let opener: RegExpExecArray | null;
        while ((opener = openerRe.exec(registrySource)) !== null) {
            const jobName = opener[1];
            // Start brace-counting at the opener's `{` (last char of match)
            const start = opener.index + opener[0].length;
            let depth = 1;
            let i = start;
            while (i < registrySource.length && depth > 0) {
                const ch = registrySource[i];
                if (ch === '{') depth++;
                else if (ch === '}') depth--;
                i++;
            }
            const body = registrySource.slice(start, i - 1);

            if (EXEMPT_JOBS.includes(jobName)) continue;
            if (!body.includes('tenantId')) {
                violations.push(`${jobName}: body does not reference tenantId`);
            }
        }

        expect(violations).toEqual([]);
    });

    test('service files for tenant-scoped jobs contain tenantId filtering', () => {
        const serviceFiles = [
            { name: 'vendor-renewals', path: '../../src/app-layer/services/vendor-renewals.ts', pattern: /tenantFilter/ },
            { name: 'policyReviewReminder', path: '../../src/app-layer/jobs/policyReviewReminder.ts', pattern: /where\.tenantId\s*=\s*tenantId/ },
        ];

        for (const svc of serviceFiles) {
            const source = readFileSync(resolve(__dirname, svc.path), 'utf8');
            expect(source).toMatch(svc.pattern);
        }
    });
});

// ═════════════════════════════════════════════════════════════════════
// 5. Payload Type Contract — tenantId must exist on all job payloads
// ═════════════════════════════════════════════════════════════════════

describe('Payload Type Contract — tenantId field audit', () => {
    const { readFileSync } = require('fs');
    const { resolve } = require('path');
    const typesPath = resolve(__dirname, '../../src/app-layer/jobs/types.ts');
    const typesSource = readFileSync(typesPath, 'utf8');

    // Jobs that legitimately don't need tenantId
    // SharePointDeltaSyncDispatchPayload (SP-3) is the global fan-out cron — no
    // single tenantId; it enqueues per-tenant SharePointDeltaSyncPayload jobs.
    // CompliancePostureDispatchPayload (daily fan-out cron) has no single
    // tenantId — it enqueues per-tenant CompliancePostureSummaryPayload jobs.
    const EXEMPT_PAYLOADS = [
    // The module rule sweep fan-out (P11.3a); its child CrmAutomationSweepPayload carries a tenant.
    'ModuleAutomationSweepDispatchPayload',
    // The module subscription lifecycle pass (P12.2c): an organization's subscriptions, no tenant's.
    'ModuleSubscriptionLifecyclePayload',
    'CalendarPushDispatchPayload','HealthCheckPayload', 'SyncPullPayload', 'ScheduleTriggerSweepPayload', 'SharePointDeltaSyncDispatchPayload', 'SharePointSubscriptionRenewPayload', 'RiskAppetiteMonitorPayload', 'RiskSnapshotPayload', 'ReportDeliveryPayload', 'DauMauAggregatorPayload', 'OnboardingAbandonmentPayload', 'NvdCveSyncPayload', 'CompliancePostureDispatchPayload', 'IdentitySyncDispatchPayload', 'HrisSyncDispatchPayload', 'CloudPostureCollectDispatchPayload', 'IdentityLeaverDispatchPayload',
    // The cross-tenant joiner fan-out (#2687). The tenant is what it DISCOVERS;
    // its child IdentityJoinerPassPayload carries one and is not exempt.
    'IdentityJoinerDispatchPayload'];

    test('every non-exempt payload interface has tenantId field', () => {
        // Extract all payload interfaces
        const interfacePattern = /export interface (\w+Payload)\s*\{([\s\S]*?)\}/g;
        const violations: string[] = [];

        let match;
        while ((match = interfacePattern.exec(typesSource)) !== null) {
            const name = match[1];
            const body = match[2];

            if (EXEMPT_PAYLOADS.includes(name)) continue;
            if (!body.includes('tenantId')) {
                violations.push(`${name}: missing tenantId field`);
            }
        }

        expect(violations).toEqual([]);
    });
});
