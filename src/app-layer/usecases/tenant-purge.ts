/**
 * Hard-purge the data of tenants deleted from the org plane (#2747).
 *
 * ═══ THE BUG THIS FIXES ═══
 *
 * `deleteTenant` sets `Tenant.deletedAt` and nothing ever removes the rows
 * behind it. The org plane says "deleted", every view hides the tenant, and the
 * data stays forever — 9 soft-deleted tenants were still holding 768 controls
 * when this was reported. "Deleted" was a promise the product did not keep.
 *
 * ═══ WHY A TOMBSTONE REMAINS, AND WHY THAT IS NOT A CLIMBDOWN ═══
 *
 * The `Tenant` row itself is NOT deleted, and cannot be:
 *
 *   `AuditLog.tenantId` is `String` (NOT NULL) with a non-cascading FK to
 *   `Tenant`. So are `Incident`, `IncidentNotification`,
 *   `IncidentTimelineEntry` and `ReadinessSnapshot`.
 *
 * `docs/data-retention.md` classes exactly those as **regulatory artefacts** —
 * *"immutable + hash-chained … Retention is a legal decision; we do not delete
 * by default"* — and marks `AiDecisionLog` an EU AI Act Art 12 record needing
 * legal input. Deleting the tenant row therefore requires either destroying a
 * hash-chained regulatory record or nulling its tenant attribution, and both
 * are decisions for a compliance owner rather than a purge job.
 *
 * So the purge empties the tenant and leaves a tombstone. Every Business record
 * and Configuration row goes; the regulatory trail and the row it points at
 * stay. That is what fixes the report: the DATA is gone and the tenant is gone
 * from every view. Owner decision, 2026-09-22.
 *
 * The tenant's STORED FILES go after its rows, by prefix
 * (`services/tenant-stored-files.ts`). One kind stays: the original of a
 * supplier bill received into an ERP book, which is written outside that prefix
 * (`buildStatutoryObjectKey`) and named by the retained bill itself, because
 * the books are kept ten years with the documents behind them (owner decision,
 * 2026-12-22). No other retained table names a file that is still there: an
 * access review's pointer to its evidence PDF goes to NULL with the
 * `FileRecord`, and the frozen rows carry what the PDF rendered.
 *
 * ═══ WHY THE ORDER IS DERIVED, NOT LISTED ═══
 *
 * 173 relations point at `Tenant` and only 42 cascade, so a naive
 * `tenant.delete()` fails on 131 foreign keys. A hand-maintained deletion order
 * would be wrong the first time somebody adds a model and forgets — and the
 * failure would be a half-purged tenant.
 *
 * The order is therefore computed from the LIVE foreign-key graph in
 * `pg_constraint`, children before parents. The database is the authority on
 * its own constraints; a list in TypeScript is a copy that rots.
 *
 * ═══ WHY IT MUST NOT RUN AS app_user ═══
 *
 * 186 tables carry FORCE ROW LEVEL SECURITY. Their `tenant_isolation` policy
 * matches `current_setting('app.tenant_id')`, so a purge running as `app_user`
 * would delete NOTHING for any tenant but the one in context — and report
 * success, because a DELETE that matches no rows is not an error. That is the
 * silent-zero failure this codebase has been bitten by before.
 *
 * Every table also carries `superuser_bypass`:
 * `current_setting('role') <> 'app_user'`. `runInGlobalContext` does not set
 * that role, so it bypasses — which is exactly why the purge uses it and why
 * this comment exists to stop someone "tidying" it onto a tenant-scoped client.
 *
 * @module usecases/tenant-purge
 */
import { cleanUpManagedAgentsBeforePurge, type PurgeCleanupSummary } from '@/app-layer/usecases/managed-agents-cleanup';
import { deleteTenantStoredFiles } from '@/app-layer/services/tenant-stored-files';
import { runTenantPurgeHooks, TENANT_PURGE_DRAINED } from '@/app-layer/usecases/tenant-purge-hooks';
import { runInGlobalContext } from '@/lib/db-context';
import { TENANT_TX_MAX_WAIT_MS } from '@/lib/db/concurrency-limits';
import { failureCode } from '@/lib/errors/failure-code';
import { internal } from '@/lib/errors/types';
import type { PrefixDeleteResult } from '@/lib/storage/types';
import { recordTenantPurgeFailure } from '@/lib/observability/integration-metrics';
import { logger } from '@/lib/observability/logger';

/**
 * Tables whose rows survive a tenant purge, and the reason each one does.
 *
 * FROZEN without a compliance decision. Adding a name here retains data the
 * owner asked to be deleted; removing one destroys a record `data-retention.md`
 * says is not ours to delete.
 */
export const TENANT_PURGE_RETAINED: ReadonlySet<string> = new Set([
    // Every model `docs/data-retention.md` classes as a REGULATORY ARTEFACT
    // and that carries a tenantId — i.e. every one this purge could otherwise
    // reach. The list is not curated by hand: `tests/guardrails/
    // tenant-purge-retains-regulatory.test.ts` re-derives it from the doc and
    // fails if the two drift, in either direction.
    //
    // I originally listed eight of these from memory. The guard found nine
    // more, including `IdentityWriteJournal` — of which the doc says
    // "deleting an employee for privacy must not erase the record that their
    // access was revoked, which is frequently the artefact an auditor asks
    // for". That is the class of mistake this list exists to prevent.
    //
    // ACCESS-REVIEW CAMPAIGNS, ROOT AND ALL (#3716, #3724; owner decision
    // 2026-10-18). The decision, pack, narrowing and sample tables were here
    // from the start, but each has an `onDelete: Cascade` FK to
    // `AccessReview`, which was NOT — so the DELETE of the campaign took every
    // "retained" row with it. Retaining a child is meaningless while its
    // cascade parent goes, so the parent is retained too, with the member
    // decision table that was the last child left to cascade. Nothing else had
    // to stay for a campaign to be readable: its reviewer, creator and closer
    // are global `User` rows the purge never touches, and its scope and period
    // are its own columns. What it points at that IS purged goes by a
    // column-scoped SET NULL — the membership, the directory account, the
    // evidence-PDF `FileRecord` — and the frozen snapshots carry what those
    // pointed at. `tests/integration/tenant-purge-retains-access-reviews.test.ts`
    // runs the real purge and asserts exactly which rows survive, and
    // `tests/guardrails/tenant-purge-retained-never-cascades.test.ts` fails if
    // any retained table can be reached by a cascade from a purged one.
    //
    // FIVE CAME OUT, for the same reason seen from the other side (owner
    // decision 2026-10-18, open question 10 of `data-retention.md`).
    // `AgentPolicyCardVersion`, `AgentProposalApproval`,
    // `AgentProposalSampleAudit`, `AgenticEvidenceArtefact` and
    // `IncidentEvidence` were listed here while each cascades from a table
    // this purge deletes (the policy card, the proposal, the control or the
    // evidence), so the database removed them anyway. They are reclassified
    // as living and dying with that parent, rather than kept by retaining it.
    'AccessReview',
    'AccessReviewAgentNarrowing',
    'AccessReviewAgentPack',
    // Agent Pay 1.4 (#5333): a campaign's spending withdrawals, retained with
    // the campaign, decision and pack they cascade from — the campaign WHOLE.
    'AccessReviewAgentSpendingWithdrawal',
    'AccessReviewConnectedDecision',
    'AccessReviewDecision',
    'AccessReviewDecisionSampleAudit',
    'AgentActionReceipt',
    'AgentKillSwitch',
    'AgentKillSwitchDrill',
    'AiDecisionLog',
    'AuditLog',
    'AuditWorkpaper',
    'AuditWorkpaperFinding',
    'AuditWorkpaperNarrative',
    'AuditWorkpaperSampleReview',
    // Inflect Business P14.2 (U21): an ERP book, its fiscal periods and its
    // accounting policy revisions are statutory accounting records, kept ten
    // years (`ERP_STATUTORY_RETENTION_YEARS`). The periods and policies
    // cascade only from the book, which is retained with them; people are
    // plain ids, so nothing the purge deletes reaches them.
    'ErpAccountingPolicy',
    'ErpBook',
    'ErpFiscalPeriod',
    // P15.1a: a book's chart of accounts and dimension values are what its
    // ledger lines name; they cascade only from the retained book.
    'ErpAccount',
    'ErpDimensionValue',
    'ErpJournal',
    'ErpJournalLine',
    'ErpSourceEvent',
    'ErpOpenItem',
    // P22 (U21): employment, attendance and leave are payroll records, kept
    // fifty years. Their only foreign keys are to the Tenant tombstone, the
    // retained book and НАП authority, and each other; people are plain ids.
    'ErpAbsence',
    'ErpEmployeeStatutoryRecord',
    'ErpEmployment',
    'ErpEmploymentContractVersion',
    'ErpEmploymentEvent',
    'ErpEmploymentSubmission',
    'ErpLeaveEntry',
    'ErpShift',
    'ErpTimeMonthApproval',
    'ErpTimeMonthLine',
    // P32.3: what the Labour Code asks about overtime and leave.
    'ErpLabourRecord',
    'ErpOvertimeAgreement',
    // P23 (U21): the payroll itself, its rules, its results and what it owes.
    // Foreign keys only to the Tenant tombstone, the retained book, employment
    // and journal, and each other; people and accounts are plain ids.
    'ErpPayComponent',
    'ErpPayRun',
    'ErpPayTerms',
    'ErpReliefStatement',
    'ErpPayrollEmployerProfile',
    'ErpPayrollObligation',
    'ErpPayrollPostingMap',
    'ErpPayrollRuleReview',
    'ErpPayslip',
    'ErpSalaryInstruction',
    // P24 (U21): what was declared to НАП and НОИ from that payroll, on what
    // evidence, and what came back. Foreign keys only to the Tenant tombstone,
    // the retained book, employment and absence, and each other; people,
    // authorities and payments are plain ids.
    'ErpDeclaration',
    'ErpBenefitChange',
    'ErpDeclarationAttempt',
    'ErpDeclarationAttemptEvent',
    'ErpDeclarationColumn',
    'ErpDeclarationDispute',
    'ErpDeclarationEmployerDetail',
    'ErpDeclarationLiability',
    'ErpDeclarationProtocol',
    'ErpDeclarationRecord',
    'ErpInsuredPersonDetail',
    'ErpNoiCertificate',
    'ErpNoiMandate',
    'ErpOfficialFile',
    'ErpSickDocument',
    'ErpYearSettlement',
    'ErpYearStatement',
    // P14.2b: the НАП filing register and the authorities a filing was
    // handed off under are the record of what was filed, when and by whose
    // mandate. An obligation cascades only from its retained book; an
    // authority from nothing but the Tenant tombstone.
    'ErpFilingObligation',
    // P14.3: the issuer authority timeline and the source bindings record
    // which issuer issued each tax document; both cascade only from the
    // retained book.
    'ErpIssuerRoute',
    // P16.H: from when a correction needed two approvers. Cascades from
    // nothing but the Tenant tombstone.
    'ErpCorrectionApprovalRule',
    'ErpNapAuthority',
    'ErpRoutedSource',
    // P16.1: an issued invoice, debit or credit note is a statutory tax
    // document; it keeps its number for ever and cascades only from the tenant.
    'ErpSalesDocument',
    // P16.2: a supplier bill is a received tax document; what was read and
    // approved is kept with the book.
    'ErpSupplierBill',
    // P16.3b: what matched what, and what was disputed, is kept with the
    // open items it reads; a due reminder is operational and purged.
    'ErpAllocation',
    'ErpOpenItemDispute',
    // P25.1b: a purchase order is the authority behind a receipt and its bill.
    'ErpPurchaseOrder',
    'ErpPurchaseOrderLine',
    // P25.2a: the stock journal, what it leaves to be valued and the counts
    // and corrections a second person approved are kept with the books. Their
    // only keys are to each other and to the tombstone: places, items, lots
    // and serials are plain ids with their codes beside them, so the master
    // records, the balances and the reservations are purged.
    'ErpCostEvent',
    'ErpStockActivation',
    'ErpStockCorrection',
    'ErpStockMovement',
    'ErpStockMovementLine',
    // P25.3b: why a bill was let into the books, or held; ids are plain.
    'ErpBillMatch',
    'ErpBillMatchLine',
    // P25.3f: who said a bill was not for an order, and who confirmed it.
    'ErpBillOrderStatement',
    // P25.2b: transfers, what each sent, and the units that went missing on
    // the way. Their only keys are to each other and to the tombstone.
    'ErpStockException',
    'ErpStockTransfer',
    'ErpStockTransferLine',
    // P25.3a: a sales order, what was sent for it and what became of each
    // delivery are kept with the books; the outlet they name is a plain id
    // with its reference and shop number beside it, so it is purged.
    'ErpDeliveryOutcome',
    'ErpSalesOrder',
    'ErpSalesOrderLine',
    // P20.1: a bank statement is a primary accounting document. The account,
    // the statements, their lines and the transactions they carry cascade only
    // from the tenant and from each other; how a file is read
    // (`ErpBankStatementProfile`) is configuration and purged. A feed's consent
    // and checkpoints (P20.1b) are how a statement was obtained: the consent's
    // reference, its days and what each read verified. The token is cleared
    // when the consent is revoked.
    'ErpBankAccount',
    'ErpBankStatement',
    'ErpBankStatementLine',
    'ErpBankMovement',
    'ErpBankFeedConnection',
    'ErpBankFeedCheckpoint',
    // P20.2: what a bank transaction was said to have paid, by whom, who
    // decided it and the journal it made, with both of its sides.
    'ErpBankMatch',
    'ErpBankMatchMovement',
    'ErpBankMatchTarget',
    // P17: a VAT or VIES package, its files and НАП's answers are the record
    // of what was filed; the decisions, reviews and sign-offs are its support.
    'ErpTaxRulesetReview',
    'ErpTaxApproverSetting',
    'ErpTaxCoefficient',
    'ErpTaxEntry',
    'ErpTaxFilerProfile',
    'ErpTaxPackage',
    'ErpTaxPackageFile',
    'ErpTaxPackageEvent',
    'ErpTaxBridgeSignoff',
    'ErpSelfChargeProtocol',
    // P30: what was known of a counterparty's VAT number, and what was recorded about a duty. Evidence of the same books.
    'ErpVatNumberCheck',
    'ErpDutyRecord',
    // P18: the fixed-asset register and its depreciation, the month closes and
    // reopenings, and the annual statements with what was signed and prepared
    // for publication. Each references only this tombstone and one another.
    'ErpAssetClass',
    'FixedAsset',
    'FixedAssetComponent',
    'FixedAssetSchedule',
    'FixedAssetAllocation',
    'FixedAssetEvent',
    'ErpDepreciationRun',
    'ErpDepreciationLine',
    'ErpCloseApproverSetting',
    'ErpCloseRun',
    'ErpCloseSnapshot',
    'ErpCloseItem',
    'ErpCloseImport',
    'ErpCloseAdjustment',
    'ErpPeriodReopening',
    'ErpReportingProfile',
    'ErpStatementMapping',
    'ErpStatementComparative',
    'ErpStatementSet',
    'ErpStatementSignature',
    'ErpPublicationPackage',
    // P35: the year's activity report and its number, the yearly count, the owner's decision, and who the tax return named.
    'ErpActivityReport',
    'ErpYearInventory',
    'ErpOwnerDecision',
    'ErpCitProfile',
    // Inflect Business P19: what was filed for corporate tax and SAF-T, on what
    // decision, and what НАП answered. Kept with its book.
    'ErpFilingScope',
    'ErpFilingApproverSetting',
    'ErpCitYear',
    'ErpCitEntry',
    'ErpSaftProfile',
    'ErpSaftParty',
    'ErpSaftMapping',
    'ErpFilingPacket',
    'ErpFilingPacketPart',
    'ErpFilingAttempt',
    'ErpFilingAttemptEvent',
    // The payment and cash records (P21): who was paid, who approved it, what
    // left, what the bank said, and what a drawer held.
    'ErpPayee',
    'ErpPaymentLimit',
    'ErpPaymentObligation',
    'ErpPaymentBatch',
    'ErpPaymentInstruction',
    'ErpPaymentApproval',
    'ErpPaymentDispatch',
    'ErpPaymentNotice',
    'ErpCashBox',
    'ErpCashVoucher',
    'ErpCashCount',
    // P26: what the stock was worth, who said so, and what an auditor was given
    // of it. Their only keys are to each other and to the tombstone. The working
    // parts of an export's files are purged.
    'ErpCostClass',
    'ErpItemCostClass',
    'ErpWarehouseBook',
    'ErpCostPolicy',
    'ErpCostingState',
    'ErpValuePool',
    'ErpValueEntry',
    'ErpValueEntryLine',
    'ErpCostLayer',
    'ErpCostLayerMove',
    'ErpCostHold',
    'ErpCostAdjustment',
    'ErpCostAdjustmentLine',
    'ErpValueBatch',
    'ErpStockExport',
    'ErpStockExportFile',
    // P27: what a company brought from its former system, how one month
    // compared, who switched ERP on and what a restore lost. Their only keys are
    // to each other and to the tombstone.
    'ErpRehearsalWorkspace',
    'ErpMigrationPack',
    'ErpMigrationPart',
    'ErpMigrationRow',
    'ErpPayrollHistoryMonth',
    'ErpParallelRun',
    'ErpParallelCheck',
    'ErpParallelVariance',
    'ErpParallelCertificate',
    'ErpCutoverDrill',
    'ErpCutover',
    'ErpCutoverDomain',
    'ErpCutoverItem',
    'ErpCutoverSignature',
    'ErpNumberFloor',
    'ErpLostEffect',
    'ExternalWriteJournal',
    'IdentityWriteJournal',
    'Incident',
    'IncidentNotification',
    'IncidentTimelineEntry',
    // Step 5c (#4166): the record that a customer's Anthropic workspace was
    // told to delete what Inflect created there, and of what it did not. Its
    // one FK is to this tombstone (RESTRICT); `connectionId` is a plain id.
    'ManagedAgentsCleanup',
    // A2A (#3679): the signed receipts and the per-peer kills. Neither carries a
    // cascading FK from any purged table — `peerId`, `runId` and `journalId` are
    // plain ids — so retaining them keeps them.
    'HostConsumerKillSwitch',
    'HostConsumerMessage',
    'PeerAgentKillSwitch',
    'PeerAgentMessage',
    'PeerAgentReplyDelivery',
    'ReadinessSnapshot',
    'TenantCalendarConsent',

    // The tombstone the artefacts above point at. `AuditLog.tenantId` is NOT
    // NULL with a non-cascading FK, so the Tenant row cannot go while they
    // stay — see the module docblock.
    'Tenant',
]);

/** Days a soft-deleted tenant is recoverable before its data is purged. */
export const DEFAULT_TENANT_PURGE_GRACE_DAYS = 90;

/**
 * How long one workspace's purge may take before it is rolled back.
 *
 * It empties hundreds of tables in one transaction, so its size is the
 * workspace's, where every other job's is a page or a batch (two minutes at
 * most). Measured on a small shared machine, a row costs about 80 microseconds
 * with its foreign keys checked: a million rows is under two minutes. Fifteen
 * leaves room for ten times that, or for a production database that much
 * slower. Nothing waits for it: the workspace is deleted, the locks are on its
 * own rows, and the job holds one connection, at night. It is finite so that a
 * purge that is stuck gives both back. Prisma's limit alone would not do that:
 * it is read between statements, so a statement waiting for a lock outlives it.
 * The same limit is therefore set on each statement, in the database. Nothing
 * else in the application, the pooler or the database ends a statement.
 */
export const TENANT_PURGE_TX_TIMEOUT_MS = 15 * 60_000;

export interface TenantPurgeOptions {
    now?: Date;
    graceDays?: number;
    /** Report what WOULD be deleted and change nothing. */
    dryRun?: boolean;
    /**
     * Purge only this tenant, ignoring the grace period. For operator use: a
     * failure is thrown as it is, not counted.
     */
    tenantId?: string;
    /** Override `TENANT_PURGE_TX_TIMEOUT_MS` (for testing). */
    txTimeoutMs?: number;
}

export interface TenantPurgeResult {
    readonly tenantId: string;
    readonly slug: string;
    readonly deletedAt: Date | null;
    /** rows removed per table, tables with zero omitted */
    readonly deleted: Record<string, number>;
    readonly totalRows: number;
    readonly dryRun: boolean;
    /**
     * The one attempt at what Inflect created in the tenant's Anthropic
     * workspaces (Step 5c), made before any row was deleted. Absent on a dry
     * run, which sends nothing.
     */
    readonly managedAgents?: PurgeCleanupSummary;
    /**
     * The tenant's stored files, deleted after its rows. `failed` above zero
     * means files remain; the next daily run tries them again. Absent on a dry
     * run.
     */
    readonly storage?: PrefixDeleteResult;
}

/** A table that carries `tenantId`, with its FK dependencies. */
interface TableNode {
    readonly table: string;
    readonly dependsOn: ReadonlySet<string>;
    /** Those of `dependsOn` whose rows cannot go while this table's stand (RESTRICT, NO ACTION). */
    readonly holds?: ReadonlySet<string>;
}

/**
 * The Postgres schemas the purge walks: Platform's and GRC's `public`, and the
 * Islestone module's `pm` (owner decision 808; the module map, P8). A module
 * schema added later joins this list in the pull request that creates it.
 */
export const TENANT_PURGE_SCHEMAS: readonly string[] = ['public', 'pm'];

/**
 * A table's name as the purge keys it: bare for `public` (so the retained set
 * and `NEVER_DML` keep naming Platform tables as before), `<schema>.<table>`
 * for a module schema. Model names are unique across the Prisma client
 * whatever the schema, so the two forms never collide.
 */
export function purgeTableKey(schema: string, table: string): string {
    return schema === 'public' ? table : `${schema}.${table}`;
}

/** The quoted identifier of a purge key: `"Table"` or `"pm"."Table"`. */
export function quotedPurgeTable(key: string): string {
    const dot = key.indexOf('.');
    return dot < 0 ? `"${key}"` : `"${key.slice(0, dot)}"."${key.slice(dot + 1)}"`;
}

/**
 * Every table in the purged schemas holding a `tenantId`, with the tables each
 * one references.
 *
 * Read from the live catalogue rather than from Prisma's schema so the order
 * reflects the constraints the database will actually enforce.
 */
async function tenantScopedTables(db: {
    $queryRawUnsafe: (q: string) => Promise<unknown>;
}): Promise<TableNode[]> {
    const schemas = TENANT_PURGE_SCHEMAS.map((s) => `'${s}'`).join(', ');
    const withTenant = (await db.$queryRawUnsafe(`
        SELECT c.table_schema AS schema, c.table_name AS table
          FROM information_schema.columns c
          JOIN information_schema.tables t
            ON t.table_schema = c.table_schema AND t.table_name = c.table_name
         WHERE c.table_schema IN (${schemas})
           AND c.column_name = 'tenantId'
           AND t.table_type = 'BASE TABLE'
    `)) as Array<{ schema: string; table: string }>;

    const fksRaw = (await db.$queryRawUnsafe(`
        SELECT cn.nspname AS "childSchema", child.relname AS child,
               pn.nspname AS "parentSchema", parent.relname AS parent,
               con.confdeltype IN ('r', 'a') AS holds
          FROM pg_constraint con
          JOIN pg_class child  ON child.oid  = con.conrelid
          JOIN pg_class parent ON parent.oid = con.confrelid
          JOIN pg_namespace cn ON cn.oid = child.relnamespace
          JOIN pg_namespace pn ON pn.oid = parent.relnamespace
         WHERE con.contype = 'f' AND cn.nspname IN (${schemas})
    `)) as Array<{ childSchema: string; child: string; parentSchema: string; parent: string; holds: boolean }>;
    const fks = fksRaw.map((f) => ({
        child: purgeTableKey(f.childSchema, f.child),
        parent: purgeTableKey(f.parentSchema, f.parent),
        holds: f.holds,
    }));

    const names = new Set(withTenant.map((r) => purgeTableKey(r.schema, r.table)));
    const deps = new Map<string, Set<string>>();
    const held = new Map<string, Set<string>>();
    for (const t of names) {
        deps.set(t, new Set());
        held.set(t, new Set());
    }
    for (const { child, parent, holds } of fks) {
        // Only edges BETWEEN tenant-scoped tables matter for ordering; a
        // reference to a global table is never a reason to wait.
        if (child !== parent && names.has(child) && names.has(parent)) {
            deps.get(child)!.add(parent);
            if (holds) held.get(child)!.add(parent);
        }
    }
    return [...names].map((table) => ({ table, dependsOn: deps.get(table)!, holds: held.get(table)! }));
}

/** Every table `from` references, directly or through others still queued. */
function ancestorsOf(from: string, remaining: ReadonlyMap<string, ReadonlySet<string>>): Set<string> {
    const seen = new Set<string>();
    const queue = [from];
    for (let table = queue.pop(); table !== undefined; table = queue.pop()) {
        for (const parent of remaining.get(table) ?? []) {
            if (seen.has(parent)) continue;
            seen.add(parent);
            queue.push(parent);
        }
    }
    return seen;
}

/**
 * Children first. Cycles are broken deterministically by name rather than
 * throwing: a self-referencing hierarchy (`RiskHierarchyNode` has one) is a
 * legitimate shape, and the rows inside it still delete once the whole table
 * goes in one statement.
 *
 * The table taken out of turn is one ON a cycle, never one a cycle merely
 * references: those wait behind it, and are still named by its rows. A PM work
 * item and its repeat reference each other, and the item holds its assignee's
 * membership, its cycle and its milestone; going by name over everything still
 * waiting took `TenantMembership` first, and the database refused the purge.
 * On the cycle, a table the others let go (their keys cascade or null) comes
 * before one they hold.
 */
export function deletionOrder(nodes: readonly TableNode[]): string[] {
    const remaining = new Map(nodes.map((n) => [n.table, new Set(n.dependsOn)]));
    const holds = new Map(nodes.map((n) => [n.table, n.holds]));
    const order: string[] = [];
    while (remaining.size > 0) {
        // A table nothing remaining depends ON can go first — i.e. it is not a
        // parent of anything still queued.
        const parentsStillNeeded = new Set<string>();
        for (const deps of remaining.values()) for (const d of deps) parentsStillNeeded.add(d);
        const ready = [...remaining.keys()].filter((t) => !parentsStillNeeded.has(t)).sort();
        if (ready.length === 0) {
            // Cycle: take one of its tables that nothing outside it references,
            // the alphabetically first the others do not hold, and move on.
            const tables = [...remaining.keys()].sort();
            const ancestors = new Map(tables.map((t) => [t, ancestorsOf(t, remaining)]));
            const onCycle = tables.filter((t) =>
                tables.every((child) => !ancestors.get(child)!.has(t) || ancestors.get(t)!.has(child)),
            );
            const isHeld = (t: string) => tables.some((child) => child !== t && holds.get(child)?.has(t));
            const forced = onCycle.find((t) => !isHeld(t)) ?? onCycle[0];
            order.push(forced);
            remaining.delete(forced);
            for (const deps of remaining.values()) deps.delete(forced);
            continue;
        }
        for (const t of ready) {
            order.push(t);
            remaining.delete(t);
        }
        for (const deps of remaining.values()) for (const t of ready) deps.delete(t);
    }
    return order;
}

/**
 * Purge the data of tenants soft-deleted longer ago than the grace period.
 *
 * Returns one result per tenant purged. A tenant with nothing left to delete
 * still returns a result with `totalRows: 0` — "already empty" and "not
 * considered" must not look the same to whoever reads the job output.
 *
 * One that cannot be purged keeps everything it has and does not hold the ones
 * after it. The run then throws, so the job is seen to have failed, and the
 * tombstone is read again on the next run.
 */
export async function purgeSoftDeletedTenants(
    options: TenantPurgeOptions = {},
): Promise<TenantPurgeResult[]> {
    const now = options.now ?? new Date();
    const graceDays = options.graceDays ?? DEFAULT_TENANT_PURGE_GRACE_DAYS;
    const dryRun = options.dryRun ?? false;
    const cutoff = new Date(now.getTime() - graceDays * 86_400_000);

    return runInGlobalContext(async (db) => {
        const raw = db as unknown as {
            $queryRawUnsafe: (q: string, ...v: unknown[]) => Promise<unknown>;
            $executeRawUnsafe: (q: string, ...v: unknown[]) => Promise<number>;
        };

        const tenants = (await raw.$queryRawUnsafe(
            options.tenantId
                ? `SELECT id, slug, "deletedAt" FROM "Tenant" WHERE id = '${options.tenantId.replace(/'/g, "''")}'`
                : `SELECT id, slug, "deletedAt" FROM "Tenant"
                    WHERE "deletedAt" IS NOT NULL AND "deletedAt" < '${cutoff.toISOString()}'
                    ORDER BY "deletedAt", id`,
        )) as Array<{ id: string; slug: string; deletedAt: Date | null }>;

        if (tenants.length === 0) return [];

        const order = deletionOrder(await tenantScopedTables(raw)).filter(
            // A drained table is emptied by its module's hook once the bytes its
            // rows name are gone: a DELETE here would lose the only record of them.
            (t) => !TENANT_PURGE_RETAINED.has(t) && !TENANT_PURGE_DRAINED.has(t),
        );

        const txTimeoutMs = options.txTimeoutMs ?? TENANT_PURGE_TX_TIMEOUT_MS;
        const results: TenantPurgeResult[] = [];
        // The table being emptied, for the log of a purge that fails in it.
        let table: string | undefined;
        const purgeTenant = async (tenant: (typeof tenants)[number]): Promise<void> => {
            // STEP 5c (#4166): WHAT INFLECT CREATED AT ANTHROPIC, FIRST.
            //
            // Before the transaction below deletes the connection (and its key),
            // the ledger and the provisions, ONE attempt deletes every session
            // Inflect recorded in the tenant's workspaces and archives every
            // agent. Inflect never keeps the customer's key past the purge
            // (owner decision 7), so what this cannot finish is written, ids
            // only, to a retained `ManagedAgentsCleanup` row for a person, with
            // an alert. Bounded by a deadline and never throws: a provider that
            // does not answer does not block the purge.
            const managedAgents = dryRun ? undefined : await cleanUpManagedAgentsBeforePurge(tenant.id, { now });

            // What a module's rows name outside the database, read while they stand.
            if (!dryRun) await runTenantPurgeHooks('beforePurge', tenant.id);

            // ONE TRANSACTION PER TENANT, and the first real run is why.
            //
            // Without it the purge hit the LAST_OWNER_GUARD trigger part-way
            // through and left the tenant HALF PURGED — TenantSecuritySettings
            // already gone, memberships still present. A tenant in that state
            // is worse than either end of the operation: it is not recoverable
            // by restoring the soft delete, and not finished either.
            //
            // Per tenant rather than per run, so one tenant failing does not
            // roll back the ones that already succeeded.
            const purged = await (
                db as unknown as {
                    $transaction: <T>(
                        fn: (tx: unknown) => Promise<T>,
                        limits: { maxWait: number; timeout: number },
                    ) => Promise<T>;
                }
            ).$transaction(async (txRaw) => {
                const tx = txRaw as typeof raw;
                await tx.$executeRawUnsafe(`SET LOCAL statement_timeout = ${txTimeoutMs}`);
                // Names the workspace being emptied, for this transaction alone: the
                // coverage history's triggers record none of these deletes
                // (migration 20270410100000_coverage_history).
                await tx.$queryRawUnsafe(`SELECT set_config('app.purging_tenant', $1, true)`, tenant.id);
                // STILL DELETED? The list was read before the tenants ahead of
                // this one were purged and Anthropic was asked, minutes ago. A
                // workspace restored since keeps its rows and its files, and
                // the lock holds a restore until this purge has ended.
                if (!options.tenantId) {
                    const still = (await tx.$queryRawUnsafe(
                        `SELECT "id" FROM "Tenant" WHERE "id" = $1 AND "deletedAt" < $2::timestamp FOR NO KEY UPDATE`,
                        tenant.id,
                        cutoff.toISOString(),
                    )) as unknown[];
                    if (still.length === 0) return null;
                }
                return purgeOneTenant(tx, tenant.id, order, dryRun, (name) => { table = name; });
            }, { maxWait: TENANT_TX_MAX_WAIT_MS, timeout: txTimeoutMs });
            table = undefined;
            if (!purged) {
                logger.warn('tenant purge: no longer deleted, so nothing was purged', {
                    component: 'tenant-purge',
                    tenantId: tenant.id,
                });
                return;
            }
            const { deleted, totalRows } = purged;
            // THE STORED FILES, ONCE THE ROWS ARE COMMITTED GONE. Outside the
            // transaction: a purge that rolls back must delete no file, and no
            // lock may wait on a storage provider. The tombstone is selected
            // again every day, so what fails here is tried again tomorrow.
            const storage = dryRun ? undefined : await deleteTenantStoredFiles(tenant.id);
            if (!dryRun) await runTenantPurgeHooks('afterPurge', tenant.id);
            results.push({
                tenantId: tenant.id,
                slug: tenant.slug,
                deletedAt: tenant.deletedAt,
                deleted,
                totalRows,
                dryRun,
                ...(managedAgents ? { managedAgents } : {}),
                ...(storage ? { storage } : {}),
            });
            logger.info(dryRun ? 'tenant purge (dry run)' : 'tenant purged', {
                component: 'tenant-purge',
                tenantId: tenant.id,
                slug: tenant.slug,
                tables: Object.keys(deleted).length,
                totalRows,
                ...(storage ? { filesDeleted: storage.deleted, filesFailed: storage.failed } : {}),
                dryRun,
                retained: [...TENANT_PURGE_RETAINED],
            });
        };

        let failed = 0;
        for (const tenant of tenants) {
            table = undefined;
            try {
                await purgeTenant(tenant);
            } catch (err) {
                failed += 1;
                if (!dryRun) recordTenantPurgeFailure();
                logger.error('tenant purge failed; the workspace keeps its data and is tried again on the next run', {
                    component: 'tenant-purge',
                    tenantId: tenant.id,
                    code: failureCode(err),
                    ...(table ? { table } : {}),
                    dryRun,
                });
                if (options.tenantId) throw err;
            }
        }
        if (failed > 0) {
            throw internal(
                `${failed} of ${tenants.length} deleted workspaces could not be purged. Each keeps its data and is tried again on the next run.`,
            );
        }
        return results;
    });
}

/**
 * Delete one tenant's rows, children first. Split out so the whole thing can
 * sit inside a single transaction — see the call site for why that matters.
 */
/**
 * Tables a purge must NEVER issue DML against, whatever the retained set says.
 *
 * DEFENCE IN DEPTH, not a duplicate of `TENANT_PURGE_RETAINED`. That set is a
 * policy decision derived from a document and checked by a guard; this is a
 * last-ditch refusal in the code path that actually builds the SQL. If the two
 * ever disagree, the purge stops rather than deletes.
 *
 * It exists because this function interpolates a table name into `DELETE FROM
 * "${table}"`. `audit-immutability-guardrails` flags that shape on sight, and
 * its comment names the precedent: `tests/e2e/global-teardown.ts` looped a
 * hand-maintained list with 'AuditLog' in it through exactly this statement.
 * A hash-chained regulatory record is not something to protect with one list.
 */
const NEVER_DML: ReadonlySet<string> = new Set(['AuditLog', 'OrgAuditLog', 'AiDecisionLog']);

async function purgeOneTenant(
    raw: {
        $queryRawUnsafe: (q: string) => Promise<unknown>;
        $executeRawUnsafe: (q: string, ...v: unknown[]) => Promise<number>;
    },
    tenantId: string,
    order: readonly string[],
    dryRun: boolean,
    onTable: (table: string) => void,
): Promise<{ deleted: Record<string, number>; totalRows: number }> {
    const deleted: Record<string, number> = {};
    let totalRows = 0;
    for (const table of order) {
        onTable(table);
        // Table names come from the catalogue, never from a caller — and even
        // so, an audit table reaching here is a bug that must not proceed.
        if (NEVER_DML.has(table)) {
            throw internal(
                `tenant-purge refused to issue DML against "${table}": it is an append-only ` +
                    'audit table. The retained set and NEVER_DML disagree, which means one of ' +
                    'them is wrong — nothing was purged for this tenant.',
            );
        }
        const n = dryRun
            ? ((await raw.$queryRawUnsafe(
                  `SELECT count(*)::int AS n FROM ${quotedPurgeTable(table)} WHERE "tenantId" = '${tenantId.replace(/'/g, "''")}'`,
              )) as Array<{ n: number }>)[0]?.n ?? 0
            : await raw.$executeRawUnsafe(
                  `DELETE FROM ${quotedPurgeTable(table)} WHERE "tenantId" = $1`,
                  tenantId,
              );
        if (n > 0) {
            deleted[table] = n;
            totalRows += n;
        }
    }
    return { deleted, totalRows };
}
