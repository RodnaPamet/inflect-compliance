/**
 * A company on its way to ERP (Inflect Business P27.3), for the suites that walk
 * a cutover step by step. What other parts of P27 make (an accepted migration, a
 * certificate of a compared month, the drills) is written as rows; every step of
 * the cutover itself is the usecase a person would use.
 */
import type { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import { previewAndCommitHandoff } from './crm-invoice-handoff';
import { grantRestricted } from './erp-bank-fixture';
import { ledgerWorld } from './erp-ledger-fixture';
import { rawRows } from './erp-raw-rows';
import type { RequestContext } from '@/app-layer/types';
import { checkCrmAccountingConnection, createCrmAccountingConnection, updateCrmAccountingConnection } from '@/app-layer/usecases/crm/accounting-connections';
import { setCrmAccountingLink } from '@/app-layer/usecases/crm/accounting-links';
import { createCrmAccount } from '@/app-layer/usecases/crm/accounts';
import { createCrmDeal } from '@/app-layer/usecases/crm/deals';
import { getCrmInvoiceIntent, offerCrmInvoiceIntents, type CrmInvoiceIntentView } from '@/app-layer/usecases/crm/invoice-intents';
import { recordCrmInvoiceReference } from '@/app-layer/usecases/crm/invoice-links';
import { createCrmProduct } from '@/app-layer/usecases/crm/products';
import { decideCrmQuoteRevision } from '@/app-layer/usecases/crm/quote-decisions';
import { getCrmQuoteSettings, updateCrmQuoteSettings } from '@/app-layer/usecases/crm/quote-settings';
import { createCrmQuote } from '@/app-layer/usecases/crm/quotes';
import { createErpBook, decideErpAccountingPolicy, draftErpAccountingPolicy, openErpFiscalPeriod } from '@/app-layer/usecases/erp/books';
import { answerErpCutoverItem, refreshErpCutoverChecklist, type AnswerCutoverItemInput } from '@/app-layer/usecases/erp/cutover/checklist';
import { planErpCutover } from '@/app-layer/usecases/erp/cutover/cutovers';
import { freezeErpCutover } from '@/app-layer/usecases/erp/cutover/freeze';
import { signErpCutover } from '@/app-layer/usecases/erp/cutover/signatures';
import { getErpCutover } from '@/app-layer/usecases/erp/cutover/views';
import { createErpAccount } from '@/app-layer/usecases/erp/ledger-accounts';
import { addErpTaxRegistration, createErpCustomer } from '@/app-layer/usecases/erp/master-records';
import { mapErpCrmRecord } from '@/app-layer/usecases/erp/record-mappings';
import { bindErpSource } from '@/app-layer/usecases/erp/routing';
import { canonicalJson } from '@/lib/canonical-json';
import { fixtureCompany } from '@/lib/crm/accounting/fixture';
import type { ErpArea } from '@/lib/erp/cutover/areas';
import { ERP_CUTOVER_DRILLS, ERP_CUTOVER_FILING_DRILLS } from '@/lib/erp/cutover/plan';
import { PARALLEL_CERTIFICATE_CONTRACT, PARALLEL_CHECK_KINDS, parallelScope } from '@/lib/erp/cutover/parallel';
import { contractFor } from '@/lib/erp/routing';
import { contentHashOf } from '@/lib/erp/vat/hash';
import { keyedChangeDigest } from '@/lib/security/encryption';

export const CUTOVER_DAY = '2026-06-01';
/** Two weeks after the cutover day, in the morning. */
export const CUTOVER_NOW = new Date('2026-06-15T09:00:00.000Z');
export const cutoverCommand = () => `cutover-${randomUUID()}`;
/** What the person who releases a restore compared the cash box and the warehouse with. */
export const RESTORE_SIGN_OFF = { cashSignOff: 'CASH-BOOK-1', stockSignOff: 'DISPATCH-NOTES-1' };
const hash = 'a'.repeat(64);
const before = new Date('2026-05-20T08:00:00.000Z');

/** The columns of a certificate this deployment sealed, about a month that compared everything unless told otherwise. */
export function certificateRow(taxpayerId: string, over: { periodCode?: string; approvedAlone?: boolean; without?: ReadonlyArray<'payroll' | 'stock' | 'vat'> } = {}) {
    const has = (area: 'payroll' | 'stock' | 'vat') => !over.without?.includes(area);
    const scope = parallelScope({ payroll: has('payroll'), stock: has('stock'), vat: has('vat') });
    const certificate = {
        contract: PARALLEL_CERTIFICATE_CONTRACT, runId: 'rehearsal00000001', periodCode: over.periodCode ?? '2026-05', taxpayerDigest: keyedChangeDigest('erp-parallel-taxpayer/1', taxpayerId), scope,
        notInScope: PARALLEL_CHECK_KINDS.filter((k) => !scope.includes(k)),
        checks: scope.map((checkKind) => ({ checkKind, revision: 1, checkResult: 'MATCHES', linesCompared: 1, contentHash: hash, causes: {} })),
        closeRevision: 1, closeFrozenHash: hash, approvedAlone: over.approvedAlone ?? false, signedAt: before.toISOString(),
    };
    return {
        periodCode: certificate.periodCode, certificateJson: JSON.stringify(certificate), certificateHash: contentHashOf(certificate),
        certificateSeal: keyedChangeDigest('erp-parallel-certificate/1', canonicalJson(certificate)),
    };
}

/** What a suite about cutovers leaves behind. Triggers are off for the delete, so the order does not matter. */
const TABLES = [
    'ErpCutoverSignature', 'ErpCutoverItem', 'ErpCutoverDomain', 'ErpCutover', 'ErpCutoverDrill', 'ErpParallelCertificate', 'ErpMigrationPack', 'ErpNumberFloor',
    'ErpRoutedSource', 'ErpIssuerRoute', 'ErpRehearsalWorkspace', 'ModuleDispatchHold', 'ModuleOutboxEvent', 'ErpCloseRun', 'ErpCloseApproverSetting', 'ErpWarehouseBook', 'ErpSalesDocument',
    'ErpPaymentInstruction', 'ErpLostEffect', 'ErpPaymentBatch', 'ErpFilingAttempt', 'ErpFilingObligation', 'ErpPayRun', 'ErpStockMovement', 'ErpStockAuthority', 'ErpStockActivation', 'ErpBin', 'ErpWarehouse', 'ErpUnit',
    'TaskReminder', 'TaskLink', 'Task', 'TaskKeySequence', 'Risk', 'Control', 'Audit',
];

export interface PlanOver {
    areas?: readonly ErpArea[];
    cutoverDay?: string;
    formerSystemLabel?: string | null;
    withCrm?: boolean;
    setupKind?: 'FULL' | 'BY_HAND';
    commandId?: string;
}

export async function cutoverPath(prisma: PrismaClient, prefix: string) {
    const w = ledgerWorld(prisma, prefix);
    await w.setUp();
    for (const id of [w.user.owner, w.user.controller]) await grantRestricted(prisma, w.T1, id, ['erp.payroll_view', 'erp.treasury_view']);
    const owner = await w.ctxOf(w.T1, 'owner');
    const controller = await w.ctxOf(w.T1, 'controller');
    const clerk = await w.ctxOf(w.T1, 'clerk');
    let bookNo = 0;

    const book = async (openingPeriod = '2026-05'): Promise<string> =>
        (await createErpBook(owner, { code: `C${++bookNo}`, entityLabel: 'Company', taxpayerId: '123456789', openingPeriod })).id;

    /** What the system lines read: an accepted migration, one compared month and every drill. */
    async function prove(bookId: string, cutoverDay = CUTOVER_DAY): Promise<void> {
        const T = { tenantId: w.T1, bookId };
        const { taxpayerId } = await prisma.erpBook.findUniqueOrThrow({ where: { id: bookId }, select: { taxpayerId: true } });
        await rawRows(prisma, [
            ['ErpMigrationPack', {
                ...T, cutoverDay: new Date(`${cutoverDay}T00:00:00.000Z`), contract: 'inflect-erp-migration/1', sourceCurrency: 'EUR', packStatus: 'ACCEPTED', manifestHash: hash, signedByUserId: w.user.clerk, signedAt: before,
                readingHash: hash, acceptedByUserId: w.user.controller, acceptedAt: before,
            }],
            ['ErpParallelCertificate', { ...T, ...certificateRow(taxpayerId) }],
            ...[...ERP_CUTOVER_DRILLS, ...ERP_CUTOVER_FILING_DRILLS].map((drillKind) => ['ErpCutoverDrill', {
                ...T, drillKind, drillOutcome: 'PASSED', startedAt: before, finishedAt: before, recordedByUserId: w.user.clerk, reviewedByUserId: w.user.controller, reviewedAt: before,
                reviewOutcome: 'CONFIRMED', evidenceReference: `DRILL-${drillKind}`,
            }] as const),
        ]);
    }

    const plan = async (bookId: string, over: PlanOver = {}, ctx: RequestContext = clerk, now = CUTOVER_NOW) =>
        planErpCutover(ctx, bookId, { cutoverDay: CUTOVER_DAY, areas: ['SALES'], formerSystemLabel: 'Former books', withCrm: false, commandId: cutoverCommand(), ...over }, now);
    const view = (id: string, ctx: RequestContext = owner, now = CUTOVER_NOW) => getErpCutover(ctx, id, now);
    const item = async (id: string, itemCode: string, itemSubject = '') => {
        const found = (await view(id)).items.find((i) => i.itemCode === itemCode && i.itemSubject === itemSubject);
        if (!found) throw new Error(`No line ${itemCode} ${itemSubject}`);
        return found;
    };
    const answer = async (id: string, itemCode: string, input: Partial<AnswerCutoverItemInput> = {}, itemSubject = '', ctx: RequestContext = clerk) => {
        const line = await item(id, itemCode, itemSubject);
        return answerErpCutoverItem(ctx, id, line.id, { answer: 'DONE', evidenceReference: `REF-${itemCode}`, expectedVersion: line.version, ...input }, CUTOVER_NOW);
    };
    /** Every line a person answers, answered. */
    async function answerAll(id: string, lastNumber = 120): Promise<void> {
        for (const line of (await view(id)).items.filter((i) => i.itemStatus === 'OPEN' && !i.systemChecked)) {
            const extra: Partial<AnswerCutoverItemInput> = line.itemCode === 'SERVICE_SIGN_OFF' ? { validUntil: '2026-12-31' }
                : line.itemCode === 'DEADLINE_OWNER' ? { ownerUserId: w.user.clerk, backupUserId: w.user.controller }
                    : line.itemCode === 'NUMBERS_CONTINUE' ? { lastNumber } : {};
            await answer(id, line.itemCode, extra, line.itemSubject);
        }
    }
    const version = async (id: string) => (await prisma.erpCutover.findUniqueOrThrow({ where: { id }, select: { version: true } })).version;
    const freeze = async (id: string, ctx: RequestContext = controller) => freezeErpCutover(ctx, id, { expectedVersion: await version(id) }, CUTOVER_NOW);
    /** Every part that is needed, signed: the controller's by the controller and the rest by the owner. */
    async function sign(id: string): Promise<void> {
        const now = await view(id);
        for (const capacity of now.missing) await signErpCutover(capacity === 'CONTROLLER' ? controller : owner, id, { capacity, freezeHash: now.freezeHash as string });
    }
    /** What the every-minute dispatcher and its jobs do: every event that waits is published and applied. */
    async function drain(): Promise<void> {
        const waiting = { tenantId: w.T1, module: 'ERP', heldBackAt: null } as const;
        await prisma.moduleOutboxEvent.updateMany({ where: { ...waiting, publishedAt: null }, data: { publishedAt: CUTOVER_NOW } });
        await prisma.moduleOutboxEvent.updateMany({ where: { ...waiting, consumedAt: null }, data: { consumedAt: CUTOVER_NOW } });
    }
    /** A book whose cutover is planned with every line met. */
    async function ready(over: PlanOver = {}, bookId?: string): Promise<{ id: string; bookId: string }> {
        const mine = bookId ?? await book();
        if (!bookId) await prove(mine, over.cutoverDay);
        const { cutover } = await plan(mine, over);
        await answerAll(cutover.id);
        await drain();
        await refreshErpCutoverChecklist(clerk, cutover.id, CUTOVER_NOW);
        return { id: cutover.id, bookId: mine };
    }
    /** The same, frozen and signed by everybody. */
    async function signed(over: PlanOver = {}, bookId?: string): Promise<{ id: string; bookId: string }> {
        const made = await ready(over, bookId);
        await freeze(made.id);
        await sign(made.id);
        return made;
    }

    async function tearDown(): Promise<void> {
        await prisma.$transaction(async (tx) => {
            await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
            for (const t of TABLES) await tx.$executeRawUnsafe(`DELETE FROM "${t}" WHERE "tenantId" = ANY($1)`, w.tenants);
        });
        await w.tearDown([]);
    }

    return { w, owner, controller, clerk, book, prove, plan, view, item, answer, answerAll, version, freeze, sign, drain, ready, signed, tearDown };
}
export type CutoverPath = Awaited<ReturnType<typeof cutoverPath>>;

// ─── A database restore, imitated ─────────────────────────────────────────

/** Every table that keeps rows by workspace, with the columns a copy may write back. */
async function workspaceTables(prisma: PrismaClient): Promise<{ table: string; columns: string }[]> {
    return prisma.$queryRawUnsafe(`
        SELECT c.table_name AS "table", string_agg(quote_ident(c.column_name), ',' ORDER BY c.ordinal_position) AS "columns"
          FROM information_schema.columns c JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
         WHERE c.table_schema = 'public' AND c.is_generated = 'NEVER'
         GROUP BY c.table_name HAVING bool_or(c.column_name = 'tenantId') ORDER BY c.table_name`);
}

/**
 * One workspace's rows as they stand now, kept in a schema of their own, and
 * `restore()`, which puts exactly those back and nothing newer: what recovering
 * the database to that moment does. No trigger runs, as none does in a real
 * recovery. `outside` names the tables that stand in for somebody else's system
 * (a provider's own book): a restore does not reach those.
 */
export async function workspaceBackup(prisma: PrismaClient, tenantId: string, outside: readonly string[] = []) {
    const schema = `bk_${randomUUID().replace(/-/g, '')}`;
    const at = new Date();
    const tables = (await workspaceTables(prisma)).filter((t) => !outside.includes(t.table));
    await prisma.$executeRawUnsafe(`CREATE SCHEMA ${schema}`);
    await prisma.$transaction(async (tx) => {
        for (const t of tables) await tx.$executeRawUnsafe(`CREATE TABLE ${schema}."${t.table}" AS SELECT ${t.columns} FROM public."${t.table}" WHERE "tenantId" = '${tenantId}'`);
    }, { timeout: 120_000 });
    async function restore(): Promise<void> {
        await prisma.$transaction(async (tx) => {
            await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
            for (const t of tables) {
                await tx.$executeRawUnsafe(`DELETE FROM public."${t.table}" WHERE "tenantId" = $1`, tenantId);
                await tx.$executeRawUnsafe(`INSERT INTO public."${t.table}" (${t.columns}) OVERRIDING SYSTEM VALUE SELECT ${t.columns} FROM ${schema}."${t.table}"`);
            }
        }, { timeout: 120_000 });
    }
    const drop = () => prisma.$executeRawUnsafe(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    return { at, restore, drop };
}
export type WorkspaceBackup = Awaited<ReturnType<typeof workspaceBackup>>;

/** Every row these workspaces left behind, for a suite that walks through many parts of the product. */
export async function eraseWorkspaceRows(prisma: PrismaClient, tenants: readonly string[]): Promise<void> {
    const tables = await workspaceTables(prisma);
    await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
        for (const t of tables) if (t.table !== 'TenantMembership') await tx.$executeRawUnsafe(`DELETE FROM public."${t.table}" WHERE "tenantId" = ANY($1)`, tenants);
        await tx.orgAuditLog.deleteMany({ where: { organization: { tenants: { some: { id: { in: [...tenants] } } } } } });
        await tx.tenantMembership.deleteMany({ where: { userId: { in: tenants.map((t) => `sys_${t}`) } } });
        await tx.user.deleteMany({ where: { id: { in: tenants.map((t) => `sys_${t}`) } } });
    }, { timeout: 120_000 });
}

/** How many rows each of the named tables holds for a workspace. */
export async function workspaceCounts(prisma: PrismaClient, tenantId: string, names?: readonly string[]): Promise<Record<string, number>> {
    const tables = (await workspaceTables(prisma)).map((t) => t.table).filter((t) => !names || names.includes(t));
    const rows = await prisma.$queryRawUnsafe<{ table: string; n: number }[]>(
        tables.map((t) => `SELECT '${t}' AS "table", count(*)::int AS "n" FROM public."${t}" WHERE "tenantId" = $1`).join(' UNION ALL '), tenantId,
    );
    return Object.fromEntries(rows.filter((r) => r.n > 0).map((r) => [r.table, r.n]));
}

// ─── The books and the CRM of a company that issues ───────────────────────

export const SALES_ACCOUNTS = { receivableAccount: '411', revenueAccount: '703', vatAccount: '4532' };
export const SALES_LINES = [{ label: 'Fit-out', netMinor: 658333, vatRateBp: 2000 }];

/** What issuing an invoice in June needs: an approved policy, the accounts, the open month and a customer. */
export async function issuingBook(p: CutoverPath, bookId: string, over: { nextNumber?: number } = {}): Promise<{ customerId: string }> {
    const draft = await draftErpAccountingPolicy(p.clerk, bookId, {
        effectiveFrom: '2026-05-01', vatStatus: 'REGISTERED', documentSeries: [{ documentKind: 'INVOICE', prefix: '', nextNumber: over.nextNumber ?? 1 }],
    });
    await decideErpAccountingPolicy(p.owner, draft.id, { decision: 'APPROVE', contentHash: draft.contentHash });
    await openErpFiscalPeriod(p.clerk, bookId, { periodCode: '2026-06' });
    const account = (code: string, nature: 'DEBIT' | 'CREDIT', extra: Record<string, unknown> = {}) =>
        createErpAccount(p.clerk, bookId, { code, label: `Account ${code}`, nature, kind: 'POSTING', effectiveFrom: '2026-05-01', ...extra });
    await account('411', 'DEBIT', { controlKind: 'RECEIVABLE' });
    await account('703', 'CREDIT');
    await account('4532', 'CREDIT', { controlKind: 'VAT' });
    const customerId = (await createErpCustomer(p.clerk, { legalName: 'Buyer OOD', countryCode: 'BG' })).id;
    await addErpTaxRegistration(p.clerk, { customerId }, { registrationKind: 'VAT', countryCode: 'BG', registrationNumber: '987654321', validFrom: '2026-01-01' });
    return { customerId };
}

/** One sale, sent to the book as a source. */
export const sourceOf = (ctx: RequestContext, bookId: string, sourceRef: string, documentDay = '2026-06-02', crm = false) => {
    const sourceKind = crm ? 'CRM_INVOICE_REQUEST' as const : 'NATIVE_ORDER' as const;
    return bindErpSource(ctx, { bookId, eventId: cutoverCommand(), sourceKind, sourceRef, sourceRevision: 1, contractVersion: contractFor(sourceKind), documentDay, currency: 'EUR', lines: SALES_LINES });
};
export const saleOf = (routedSourceId: string, customerId: string, over: { commandId?: string; crmAccountId?: string; issueDay?: string } = {}) => ({
    commandId: cutoverCommand(), routedSourceId, lines: SALES_LINES, customerId, issueDay: '2026-06-02', dueDay: '2026-07-02', paymentChannel: 'BANK_TRANSFER' as const, ...over,
});

/** CRM beside ERP in the same workspace: a customer, a deal and a product, and finance entries on demand. */
export async function crmBesideErp(prisma: PrismaClient, p: CutoverPath, customerId: string) {
    const saved = process.env.MODULE_PREVIEW_CRM_TENANTS;
    process.env.MODULE_PREVIEW_CRM_TENANTS = p.w.tenants.join(',');
    const { organizationId } = await prisma.tenant.findUniqueOrThrow({ where: { id: p.w.T1 }, select: { organizationId: true } });
    await prisma.organizationModuleGrant.create({ data: { organizationId: organizationId as string, module: 'CRM' } });
    const o = await p.w.ctxOf(p.w.T1, 'owner');
    const settings = await getCrmQuoteSettings(o);
    await updateCrmQuoteSettings(o, { expectedVersion: settings.version, seller: { legalName: 'Synthetic Ltd', address: '1 Example Street, Sofia', vatNumber: 'BG000000000' } });
    const productId = (await createCrmProduct(o, { productName: 'Fit-out', unitLabel: 'pc', unitPrice: '6583.33', taxRatePercent: '20' })).id;
    const crmAccountId = (await createCrmAccount(o, { name: 'Buyer OOD' })).id;
    const dealId = (await createCrmDeal(o, { accountId: crmAccountId, title: 'Fit-out', amount: '7900' })).deal.id;
    await mapErpCrmRecord(await p.w.ctxOf(p.w.T1, 'clerk'), { commandId: cutoverCommand(), crmEntity: 'CRM_ACCOUNT', crmRecordId: crmAccountId, erpRecordId: customerId });

    /** An accepted quote's finance entry, queued. */
    async function queuedEntry() {
        const { detail } = await createCrmQuote(o, { dealId, lines: [{ productId, quantity: '1' }] });
        const revisionId = detail.current.id;
        for (const action of ['SUBMIT', 'PRESENT', 'ACCEPT'] as const) {
            await decideCrmQuoteRevision(o, revisionId, {
                action, expectedHash: detail.current.contentHash, commandId: cutoverCommand(),
                ...(action === 'ACCEPT' ? { acceptance: { method: 'SIGNED_DOCUMENT' as const, customerAcceptedAt: new Date().toISOString(), signatoryName: 'Test Signatory', reference: 'PO-1' } } : {}),
            });
        }
        return (await offerCrmInvoiceIntents(o, { revisionIds: [revisionId] })).rows[0].intent as CrmInvoiceIntentView;
    }
    /** Finance hands an entry off by hand and names the invoice that was issued for it. */
    async function handOffAndName(ctx: RequestContext, intentId: string, documentNumber: string) {
        await previewAndCommitHandoff(ctx, { intentIds: [intentId], commandId: cutoverCommand() });
        const { intent } = await getCrmInvoiceIntent(ctx, intentId);
        return recordCrmInvoiceReference(ctx, intentId, {
            externalIssuer: 'ERP', externalReference: documentNumber, sourceTimestamp: new Date(Date.now() - 60_000).toISOString(), expectedVersion: intent.version, commandId: cutoverCommand(),
        });
    }
    /** A connection to a synthetic accounting company whose writes are on. */
    async function connectedCompany(): Promise<string> {
        const made = await createCrmAccountingConnection(o, { provider: 'FIXTURE', connectionLabel: 'Former books' });
        const checked = await checkCrmAccountingConnection(o, made.id, { expectedVersion: made.version });
        await updateCrmAccountingConnection(o, made.id, { expectedVersion: checked.version, writesEnabled: true });
        await setCrmAccountingLink(o, made.id, { kind: 'CUSTOMER', localId: crmAccountId, externalId: String(fixtureCompany(made.id).customers[0].id), expectedLinkId: null, commandId: cutoverCommand() });
        return made.id;
    }
    function restoreEnv(): void {
        if (saved === undefined) delete process.env.MODULE_PREVIEW_CRM_TENANTS;
        else process.env.MODULE_PREVIEW_CRM_TENANTS = saved;
    }
    return { crmAccountId, dealId, queuedEntry, handOffAndName, connectedCompany, restoreEnv };
}

/** A digest of every row each table holds for a workspace, so a review can say that nothing in it moved. */
export async function workspaceContent(prisma: PrismaClient, tenantId: string, except: readonly string[] = []): Promise<Record<string, string>> {
    const tables = (await workspaceTables(prisma)).map((t) => t.table).filter((t) => !except.includes(t));
    const rows = await prisma.$queryRawUnsafe<{ table: string; h: string | null }[]>(
        tables.map((t) => `SELECT '${t}' AS "table", md5(string_agg(x::text, '|' ORDER BY x::text)) AS "h" FROM public."${t}" x WHERE x."tenantId" = $1`).join(' UNION ALL '), tenantId,
    );
    return Object.fromEntries(rows.filter((r) => r.h !== null).map((r) => [r.table, r.h as string]));
}
