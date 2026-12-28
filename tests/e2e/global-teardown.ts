/**
 * Playwright global teardown — GAP-23.
 *
 * Reads `tests/e2e/.tenant-tracker.jsonl` (appended by every
 * `createIsolatedTenant()` invocation) and hard-deletes the rows so
 * a CI run leaves the test database exactly as it found it (modulo
 * the seeded fixture tenant).
 *
 * Cleanup order per tenant (FK-respecting, with the AuditLog
 * immutability trigger bypassed via
 * `SET LOCAL session_replication_role = 'replica'` — through
 * `tests/helpers/audit-cleanup.ts`, the one module allowed to set it):
 *
 *   1. AuditLog rows where tenantId = X
 *   2. Tenant-scoped child tables (the most common ones — see
 *      TENANT_CHILD_TABLES below). Best-effort, table by table; a
 *      missing/empty table is fine.
 *   3. Tenant row itself.
 *   4. Owner User row (User has no tenantId — we track the id from
 *      the factory's response).
 *
 * Failure handling:
 *   - We DO NOT abort the teardown on per-tenant errors. A single
 *     row that won't delete (e.g. cross-tenant FK to seeded data)
 *     gets logged and the loop continues so other tenants still
 *     clean up.
 *   - We DO NOT delete the tracker file if any tenant deletion
 *     failed — leaving the file lets the operator inspect the
 *     residue. The next run's teardown picks it up + retries.
 *   - DB unreachable → log + return cleanly. CI's per-job DB is
 *     ephemeral so the tenants vanish with it anyway; the only
 *     real cost is dev iteration on a shared local DB.
 *
 * Why not use Prisma's relation cascades / `tenant.delete()`:
 * the schema has selective `onDelete: Cascade` clauses (audit
 * checklist items, evidence-finding links, etc.) but Tenant itself
 * is the parent of dozens of tables, not all of which cascade.
 * Explicit per-table deletion is simpler than chasing the schema
 * graph at runtime.
 */
import type { FullConfig } from '@playwright/test';
import { existsSync, readFileSync, unlinkSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { TENANT_TX_OPTIONS } from '../../src/lib/db/concurrency-limits';

const TRACKER_PATH = resolvePath(__dirname, '.tenant-tracker.jsonl');

interface TenantTrackerEntry {
    tenantId: string;
    tenantSlug: string;
    ownerUserId?: string;
    createdAt: string;
    modules?: readonly 'PM'[];
}

/**
 * Tables that carry `tenantId` and that we DELETE before the Tenant
 * row goes. List is hand-maintained; the order doesn't matter
 * because `session_replication_role = 'replica'` skips FK checks.
 *
 * Rows in tables NOT in this list will become orphans. That's
 * acceptable — orphan rows in the test DB never collide with
 * future test runs (each test tenant gets a fresh, unique id) and
 * the cost is just storage we ignore. Add a table here when a new
 * spec writes to it and you want truly clean teardown.
 */
const TENANT_CHILD_TABLES: readonly string[] = [
    // Per-user calendar OAuth tokens. Cascades from User, but a tenant
    // teardown deletes the Tenant, not the Users, so it must be listed.
    "TenantCalendarConsent",
    "UserCalendarEventMapping",
    "UserCalendarConnection",
    "StoredUpload",
    // NOTE: 'AuditLog' is deliberately ABSENT. Interpolating a table name
    // into `DELETE FROM "${table}"` is the spelling the audit-immutability
    // guard's textual scan cannot see, and the immutability trigger refuses
    // the statement anyway. `deleteTenant` clears it through the audited
    // helper before this loop runs.
    // Epic G-4 — children must come before TenantMembership (FK target).
    'AccessReviewDecision',
    'AccessReview',
    'TenantOnboarding',
    'TenantMembership',
    'TenantSecuritySettings',
    'TenantNotificationSettings',
    'TenantInvite',
    'TenantApiKey',
    'TenantCustomRole',
    'TenantIdentityProvider',
    'UserIdentityLink',
    // Compliance entities (and their tenant-scoped children)
    'TaskLink',
    'TaskComment',
    'TaskWatcher',
    'Task',
    'EvidenceReview',
    'Evidence',
    'FindingEvidence',
    'Finding',
    'PolicyAcknowledgement',
    'PolicyApproval',
    'PolicyControlLink',
    'PolicyVersion',
    'Policy',
    'ControlAsset',
    'ControlEvidenceLink',
    'ControlContributor',
    'ControlTestEvidenceLink',
    'ControlTestStep',
    'ControlTestRun',
    'ControlTestPlan',
    'AssetRiskLink',
    'RiskControl',
    'Risk',
    'RiskSuggestionItem',
    'RiskSuggestionSession',
    'Control',
    'Asset',
    'ClauseProgress',
    'AuditChecklistItem',
    'AuditPackItem',
    'AuditPackShare',
    'AuditPack',
    'AuditCycle',
    'Audit',
    // Vendor + assessments
    'VendorEvidenceBundleItem',
    'VendorEvidenceBundle',
    'VendorRelationship',
    'VendorLink',
    'VendorAssessmentAnswer',
    'VendorAssessment',
    'VendorDocument',
    'VendorContact',
    'Vendor',
    // Notifications + automations
    'NotificationOutbox',
    'ReminderHistory',
    'Notification',
    'AutomationExecution',
    'AutomationRule',
    'IntegrationSyncMapping',
    'IntegrationConnection',
    'IntegrationEvent',
    // Billing
    'BillingEvent',
    'BillingAccount',
    // RLS / observability
    'UserNotificationPreference',
    'UserSession',
    // File storage
    'FileRecord',
];

async function deleteTenant(
    prisma: PrismaClient,
    entry: TenantTrackerEntry,
): Promise<{ ok: boolean; reason?: string }> {
    try {
        // Audit rows first, through the one helper allowed to disable the
        // immutability trigger. Best-effort for the same reason the
        // savepoints below are: on a non-superuser role the bypass is
        // refused, and the file-level docstring accepts orphan rows.
        try {
            await deleteAuditRowsForTenants(prisma, entry.tenantId);
        } catch { /* orphan audit rows are acceptable — see docstring */ }
        await prisma.$transaction(async (tx) => {
            // SAVEPOINT-per-statement, otherwise Postgres poisons the
            // whole transaction on the first failed statement and every
            // subsequent DELETE returns `25P02 in_failed_sql_transaction`.
            // A bare `.catch(...)` suppresses the JS error but not the
            // server-side aborted-transaction state — we'd have observed
            // exactly that as the trailing 25P02 spam. Each statement now
            // runs inside its own savepoint and rolls back on failure,
            // leaving the outer tx free to keep deleting.
            const tryStmt = async (sql: string, ...params: unknown[]) => {
                await tx.$executeRawUnsafe(`SAVEPOINT s`);
                try {
                    await tx.$executeRawUnsafe(sql, ...params);
                    await tx.$executeRawUnsafe(`RELEASE SAVEPOINT s`);
                } catch {
                    await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT s`);
                }
            };
            // The SET LOCAL needs superuser; on a non-superuser role it
            // fails and would poison the transaction without the savepoint.
            // It still matters for the last-OWNER guard on TenantMembership;
            // AuditLog is already gone by here (see above).
            await tryStmt(
                `SET LOCAL session_replication_role = 'replica'`,
            );
            for (const table of TENANT_CHILD_TABLES) {
                await tryStmt(
                    `DELETE FROM "${table}" WHERE "tenantId" = $1`,
                    entry.tenantId,
                );
            }
            // The PM module's tables (Islestone module HN), read from the
            // catalogue: every table of its schema carries `tenantId`, and
            // with the foreign keys off nothing cascades to them.
            if (entry.modules?.includes('PM')) {
                const pmTables = await tx.$queryRaw<Array<{ name: string }>>`
                    SELECT c.table_name::text AS name
                    FROM information_schema.columns c
                    JOIN information_schema.tables t USING (table_schema, table_name)
                    WHERE c.table_schema = 'pm' AND c.column_name = 'tenantId' AND t.table_type = 'BASE TABLE'`;
                for (const { name } of pmTables) {
                    await tryStmt(`DELETE FROM "pm"."${name}" WHERE "tenantId" = $1`, entry.tenantId);
                }
            }
            // Tenant DELETE is intentionally NOT inside a savepoint —
            // a failure here means an unlisted child table still has
            // FK references. That's a real operational signal (the
            // TENANT_CHILD_TABLES list has drifted from the schema)
            // and should bubble up so the tracker file is kept and
            // the operator sees the failure.
            await tx.$executeRawUnsafe(
                `DELETE FROM "Tenant" WHERE id = $1`,
                entry.tenantId,
            );
        });

        // User cleanup — separate transaction. The user has memberships
        // in (potentially) multiple tenants if the same email was
        // re-used; the membership row was already deleted above.
        // Owner-user records created by createIsolatedTenant carry the
        // unique e2e.test domain so accidentally targeting a real
        // user is impossible.
        // A tenant of the seed's own organization names no owner: the
        // person is the seed's, and the next run signs in as them.
        if (entry.ownerUserId) {
            await prisma.user
                .delete({ where: { id: entry.ownerUserId } })
                .catch(() => undefined);
        }

        return { ok: true };
    } catch (err) {
        return {
            ok: false,
            reason: err instanceof Error ? err.message : String(err),
        };
    }
}

export default async function globalTeardown(_config: FullConfig): Promise<void> {
    if (!existsSync(TRACKER_PATH)) {
        // Most CI runs that don't use the factory leave no file.
        // Nothing to do.
        return;
    }

    const raw = readFileSync(TRACKER_PATH, 'utf8');
    const entries: TenantTrackerEntry[] = [];
    for (const line of raw.split('\n')) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
            entries.push(JSON.parse(trimmed) as TenantTrackerEntry);
        } catch {
            // Malformed line — log + skip.

            console.warn(
                `[global-teardown] skipping malformed tracker line: ${trimmed.slice(0, 120)}`,
            );
        }
    }

    if (entries.length === 0) {
        // Empty file — clean it up and exit.
        try {
            unlinkSync(TRACKER_PATH);
        } catch {
            /* best-effort */
        }
        return;
    }


    console.log(
        `[global-teardown] cleaning up ${entries.length} test tenant(s)…`,
    );

    // Prisma 7 — adapter is required for construction.
    const prisma = new PrismaClient({
        adapter: new PrismaPg({
            connectionString: process.env.DATABASE_URL ?? '',
        }),
        transactionOptions: TENANT_TX_OPTIONS,
    });
    let deleted = 0;
    let failed = 0;
    const failures: string[] = [];

    try {
        await prisma.$connect();
        for (const entry of entries) {
            const r = await deleteTenant(prisma, entry);
            if (r.ok) {
                deleted++;
            } else {
                failed++;
                failures.push(`${entry.tenantSlug}: ${r.reason}`);
            }
        }
    } catch (err) {

        console.warn(
            `[global-teardown] DB connection failed (test DB is likely ephemeral): ` +
                `${err instanceof Error ? err.message : String(err)}`,
        );
    } finally {
        await prisma.$disconnect().catch(() => undefined);
    }


    console.log(
        `[global-teardown] cleanup complete: ${deleted} deleted, ${failed} failed`,
    );
    if (failures.length > 0) {

        console.warn('[global-teardown] failures:');
        for (const f of failures) {

            console.warn(`  - ${f}`);
        }
        // Leave the tracker file in place so the next run retries.
        return;
    }

    try {
        unlinkSync(TRACKER_PATH);
    } catch {
        /* best-effort */
    }
}
