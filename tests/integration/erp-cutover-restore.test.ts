/**
 * P27 (lane D) — ERP AFTER A DATABASE RESTORE (Inflect Business), against the
 * real database with row-level security live. A workspace holding CRM, ERP, GRC
 * and Audit.
 *
 * The required failure case: ERP issued invoice 42 for a CRM request, and the
 * database was then restored to a moment before it. With ERP and CRM held, both
 * stay paused; ERP is brought back with CRM switched off and CRM with ERP
 * switched off; the invoice is recorded again as 42, with one journal, and the
 * next is 43; the CRM entry ends with one invoice link; each hold is released
 * apart; GRC and Audit rows do not change.
 *
 * The rest: a number given to another document after the restore, a void the
 * restore lost, the refusals of the manifest, and who may settle and release.
 */
import { randomUUID } from 'crypto';
import { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { grantRestricted } from '../helpers/erp-bank-fixture';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { erpCutoverTables, openErpAreas } from '../helpers/erp-cutover-fixture';
import { RESTORE_SIGN_OFF } from '../helpers/erp-cutover-path';
import { previewAndCommitHandoff } from '../helpers/crm-invoice-handoff';
import { runInTenantContext } from '@/lib/db-context';
import { readModuleJobAdmission } from '@/lib/server/module-grants.server';
import type { RequestContext } from '@/app-layer/types';
import { createAudit, listAudits } from '@/app-layer/usecases/audit';
import { createRisk, listRisks } from '@/app-layer/usecases/risk';
import { createCrmAccount } from '@/app-layer/usecases/crm/accounts';
import { createCrmDeal } from '@/app-layer/usecases/crm/deals';
import { createCrmProduct } from '@/app-layer/usecases/crm/products';
import { getCrmQuoteSettings, updateCrmQuoteSettings } from '@/app-layer/usecases/crm/quote-settings';
import { createCrmQuote } from '@/app-layer/usecases/crm/quotes';
import { decideCrmQuoteRevision } from '@/app-layer/usecases/crm/quote-decisions';
import { getCrmInvoiceIntent, holdCrmInvoiceIntent, offerCrmInvoiceIntents, releaseCrmInvoiceIntent } from '@/app-layer/usecases/crm/invoice-intents';
import { recordCrmInvoiceReference } from '@/app-layer/usecases/crm/invoice-links';
import { placeCrmRestoreHold, readCrmRestoreHold } from '@/app-layer/usecases/crm/restore-hold';
import { releaseCrmRestoreHold, runCrmRestoreChecks } from '@/app-layer/usecases/crm/restore-checks';
import { createErpBook, decideErpAccountingPolicy, draftErpAccountingPolicy, openErpFiscalPeriod } from '@/app-layer/usecases/erp/books';
import { assertErpEffectsOpenInTx } from '@/app-layer/usecases/erp/cutover/authority';
import { listErpLostEffects, recordErpLostEffect, settleErpLostEffect } from '@/app-layer/usecases/erp/cutover/lost-effects';
import { readErpLostDocument } from '@/app-layer/usecases/erp/cutover/lost-document';
import { recoverErpSalesDocument, voidErpNumberTakenAfterRestore } from '@/app-layer/usecases/erp/cutover/recover-document';
import { postErpSalesDocument } from '@/app-layer/usecases/erp/document-posting';
import { createErpAccount } from '@/app-layer/usecases/erp/ledger-accounts';
import { addErpTaxRegistration, createErpCustomer } from '@/app-layer/usecases/erp/master-records';
import { mapErpCrmRecord } from '@/app-layer/usecases/erp/record-mappings';
import { releaseErpRestoreHold, runErpRestoreChecks } from '@/app-layer/usecases/erp/restore-checks';
import { placeErpRestoreHold, readErpRestoreStanding } from '@/app-layer/usecases/erp/restore-hold';
import { bindErpSource, createErpIssuerRoute } from '@/app-layer/usecases/erp/routing';
import { readErpStanding } from '@/app-layer/usecases/erp/standing';
import { issueErpSalesInvoice, voidErpSalesDocument, type ErpSalesDocumentView } from '@/app-layer/usecases/erp/sales-documents';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);
const w = ledgerWorld(prisma, 'erprst');

const savedCrm = process.env.MODULE_PREVIEW_CRM_TENANTS;
let seq = 0;
const cmd = () => `rst-${randomUUID().slice(0, 8)}-${++seq}`;
const DAY = '2026-02-10';
const LINES = [{ label: 'Fit-out', netMinor: 658333, vatRateBp: 2000 }];
const ACCOUNTS = { receivableAccount: '411', revenueAccount: '703', vatAccount: '4532' };
const republish = async () => ({ queued: 0, failed: 0 });

let bookId = '';
let customerId = '';
let crmAccountId = '';
let dealId = '';
let productId = '';

const clerk = () => w.ctxOf(w.T1, 'clerk');
const owner = () => w.ctxOf(w.T1, 'owner');
const controller = () => w.ctxOf(w.T1, 'controller');

/** What the restored database never knew: these rows, gone without a trace. */
async function forget(docs: readonly ErpSalesDocumentView[], more: { sources?: string[]; also?: (tx: Parameters<Parameters<PrismaClient['$transaction']>[0]>[0]) => Promise<void> } = {}) {
    const ids = docs.map((d) => d.id);
    await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
        const events = await tx.erpSourceEvent.findMany({ where: { tenantId: w.T1, sourceId: { in: ids } }, select: { id: true, journalId: true } });
        const journals = events.flatMap((e) => (e.journalId ? [e.journalId] : []));
        await tx.erpOpenItem.deleteMany({ where: { tenantId: w.T1, line: { journalId: { in: journals } } } });
        await tx.erpSourceEvent.deleteMany({ where: { id: { in: events.map((e) => e.id) } } });
        await tx.erpJournalLine.deleteMany({ where: { journalId: { in: journals } } });
        await tx.erpJournal.deleteMany({ where: { id: { in: journals } } });
        await tx.erpSalesDocument.deleteMany({ where: { id: { in: ids } } });
        await tx.erpRoutedSource.deleteMany({ where: { id: { in: more.sources ?? [] } } });
        await more.also?.(tx);
    });
}

async function routed(ctx: RequestContext, sourceRef: string, crm = false) {
    return bindErpSource(ctx, {
        bookId, eventId: `evt-${sourceRef}`, sourceKind: crm ? 'CRM_INVOICE_REQUEST' : 'NATIVE_ORDER', sourceRef, sourceRevision: 1,
        contractVersion: crm ? 'crm-invoice-request/1' : 'erp-source/1', documentDay: DAY, currency: 'EUR', lines: LINES,
    });
}

const sale = (routedSourceId: string, commandId = cmd(), crm = false) => ({
    commandId, routedSourceId, lines: LINES, customerId, ...(crm ? { crmAccountId } : {}), issueDay: DAY, dueDay: '2026-03-10', paymentChannel: 'BANK_TRANSFER' as const,
});

/** An invoice for a native order, posted unless told not to. */
async function invoice(sourceRef: string, post = true) {
    const ctx = await clerk();
    const source = await routed(ctx, sourceRef);
    const doc = await issueErpSalesInvoice(ctx, sale(source.id));
    if (post) await postErpSalesDocument(ctx, doc.id, { ...ACCOUNTS, expectedVersion: 1 });
    return { doc, source };
}

const effectOf = (doc: ErpSalesDocumentView, sourceReference: string, more: Record<string, unknown> = {}) => ({
    kind: 'SALES_DOCUMENT', bookId, reference: doc.id, sourceReference, day: doc.issueDay, documentNumber: doc.number, documentKind: doc.kind, grossMinor: doc.grossMinor, ...more,
});
const manifestOf = (highestNumber: number, effects: unknown[] = []) => ({ contract: 'erp-restore-manifest/1', books: [{ bookId, highestNumber }], effects });
const checkOf = (view: Awaited<ReturnType<typeof runErpRestoreChecks>>, kind: string) => view.hold?.lastChecks?.find((c) => c.kind === kind);
const paused = (domain: 'SALES' | 'PAYMENTS', act: 'ISSUE' | 'SEND') => async () => {
    const ctx = await clerk();
    return reasonOf(runInTenantContext(ctx, (db) => assertErpEffectsOpenInTx(db, ctx, { bookId, domain, act })));
};
/** Journals a sales document has, whatever became of the document. */
const journalsOf = (documentId: string) => prisma.erpSourceEvent.count({ where: { tenantId: w.T1, sourceSystem: 'ERP_SALES', sourceId: documentId } });

async function released(ctx: RequestContext) {
    const standing = await readErpRestoreStanding(ctx);
    return releaseErpRestoreHold(ctx, { expectedVersion: standing.hold?.version as number, ...RESTORE_SIGN_OFF }, { republish });
}

beforeAll(async () => {
    await w.setUp();
    process.env.MODULE_PREVIEW_CRM_TENANTS = w.tenants.join(',');
    // Whoever closes a restore reads every kind of line it lost.
    await grantRestricted(prisma, w.T1, w.user.owner, ['erp.treasury_view', 'erp.payroll_view']);
    const { organizationId } = await prisma.tenant.findUniqueOrThrow({ where: { id: w.T1 }, select: { organizationId: true } });
    await prisma.organizationModuleGrant.create({ data: { organizationId: organizationId as string, module: 'CRM' } });

    const [c, o] = [await clerk(), await owner()];
    bookId = (await createErpBook(c, { code: 'RST', entityLabel: 'Synthetic Ltd', taxpayerId: '123456781', openingPeriod: '2026-01' })).id;
    await openErpFiscalPeriod(c, bookId, { periodCode: '2026-02' });
    const draft = await draftErpAccountingPolicy(c, bookId, {
        effectiveFrom: '2026-01-01', vatStatus: 'REGISTERED', documentSeries: [{ documentKind: 'INVOICE', prefix: '', nextNumber: 41 }],
    });
    await decideErpAccountingPolicy(o, draft.id, { decision: 'APPROVE', contentHash: draft.contentHash });
    await openErpAreas(prisma, { tenantId: w.T1, bookId, ownerUserId: w.user.owner, controllerUserId: w.user.controller });
    await createErpIssuerRoute(o, bookId, { issuer: 'NATIVE_ERP', effectiveFrom: '2026-01-01' });
    const account = (code: string, nature: 'DEBIT' | 'CREDIT', extra: Record<string, unknown> = {}) =>
        createErpAccount(c, bookId, { code, label: `Account ${code}`, nature, kind: 'POSTING', effectiveFrom: '2026-01-01', ...extra });
    await account('411', 'DEBIT', { controlKind: 'RECEIVABLE' });
    await account('703', 'CREDIT');
    await account('4532', 'CREDIT', { controlKind: 'VAT' });
    customerId = (await createErpCustomer(c, { legalName: 'Buyer OOD', countryCode: 'BG' })).id;
    await addErpTaxRegistration(c, { customerId }, { registrationKind: 'VAT', countryCode: 'BG', registrationNumber: '987654321', validFrom: '2026-01-01' });

    const settings = await getCrmQuoteSettings(o);
    await updateCrmQuoteSettings(o, { expectedVersion: settings.version, seller: { legalName: 'Synthetic Ltd', address: '1 Example Street, Sofia', vatNumber: 'BG000000000' } });
    productId = (await createCrmProduct(o, { productName: 'Fit-out', unitLabel: 'pc', unitPrice: '6583.33', taxRatePercent: '20' })).id;
    crmAccountId = (await createCrmAccount(o, { name: 'Buyer OOD' })).id;
    dealId = (await createCrmDeal(o, { accountId: crmAccountId, title: 'Fit-out', amount: '7900' })).deal.id;
    await mapErpCrmRecord(c, { commandId: cmd(), crmEntity: 'CRM_ACCOUNT', crmRecordId: crmAccountId, erpRecordId: customerId });
});

afterAll(async () => {
    if (savedCrm === undefined) delete process.env.MODULE_PREVIEW_CRM_TENANTS;
    else process.env.MODULE_PREVIEW_CRM_TENANTS = savedCrm;
    await prisma.tenantModuleOptOut.deleteMany({ where: { tenantId: { in: w.tenants } } });
    await w.tearDown([
        (q) => prisma.moduleOutboxEvent.deleteMany(q),
        (q) => prisma.moduleDispatchHold.deleteMany(q),
        (q) => prisma.erpLostEffect.deleteMany(q),
        (q) => prisma.erpNumberFloor.deleteMany(q),
        ...erpCutoverTables(prisma),
        (q) => prisma.crmInvoiceIntentEvent.deleteMany(q),
        (q) => prisma.crmInvoiceLink.deleteMany(q),
        (q) => prisma.crmInvoiceHandoffRow.deleteMany(q),
        (q) => prisma.crmInvoiceHandoffBatch.deleteMany(q),
        (q) => prisma.crmInvoiceIntent.deleteMany(q),
        (q) => prisma.crmQuotePresentation.deleteMany(q),
        (q) => prisma.crmQuoteDocument.deleteMany(q),
        (q) => prisma.fileRecord.deleteMany(q),
        (q) => prisma.crmQuoteDecision.deleteMany(q),
        (q) => prisma.crmQuoteLine.deleteMany(q),
        (q) => prisma.crmQuoteRevision.deleteMany(q),
        (q) => prisma.crmQuote.deleteMany(q),
        (q) => prisma.crmProduct.deleteMany(q),
        (q) => prisma.crmQuoteSettings.deleteMany(q),
        (q) => prisma.crmStageChange.deleteMany(q),
        (q) => prisma.crmDeal.deleteMany(q),
        (q) => prisma.crmStage.deleteMany(q),
        (q) => prisma.crmPipeline.deleteMany(q),
        (q) => prisma.crmTimelineEvent.deleteMany(q),
        (q) => prisma.crmAccount.deleteMany(q),
        (q) => prisma.erpOpenItem.deleteMany(q),
        (q) => prisma.erpSourceEvent.deleteMany(q),
        (q) => prisma.erpJournalLine.deleteMany(q),
        (q) => prisma.erpJournal.deleteMany(q),
        (q) => prisma.erpSalesDocument.deleteMany(q),
        (q) => prisma.erpCrmMapping.deleteMany(q),
        (q) => prisma.erpRoutedSource.deleteMany(q),
        (q) => prisma.erpIssuerRoute.deleteMany(q),
        (q) => prisma.erpAccount.deleteMany(q),
        (q) => prisma.risk.deleteMany(q),
        (q) => prisma.auditChecklistItem.deleteMany(q),
        (q) => prisma.audit.deleteMany(q),
        () => prisma.tenant.updateMany({ where: { id: { in: w.tenants } }, data: { deletedAt: new Date() } }),
        (q) => prisma.tenantMembership.deleteMany(q),
        () => prisma.user.deleteMany({ where: { id: { in: w.tenants.map((t) => `sys_${t}`) } } }),
    ]);
    await prisma.$disconnect();
});

/** An accepted quote's finance entry, queued. */
async function queuedEntry(o: RequestContext) {
    const { detail } = await createCrmQuote(o, { dealId, lines: [{ productId, quantity: '1' }] });
    const revisionId = detail.current.id;
    for (const action of ['SUBMIT', 'PRESENT', 'ACCEPT'] as const) {
        await decideCrmQuoteRevision(o, revisionId, {
            action, expectedHash: detail.current.contentHash, commandId: cmd(),
            ...(action === 'ACCEPT'
                ? { acceptance: { method: 'SIGNED_DOCUMENT' as const, customerAcceptedAt: new Date().toISOString(), signatoryName: 'Test Signatory', reference: 'PO-1' } }
                : {}),
        });
    }
    const { rows } = await offerCrmInvoiceIntents(o, { revisionIds: [revisionId] });
    return rows[0].intent as NonNullable<(typeof rows)[number]['intent']>;
}

/** Finance hands the entry off by hand and names the invoice ERP issued for it. */
async function handOffAndName(o: RequestContext, intentId: string, documentNumber: string) {
    const { rows } = await previewAndCommitHandoff(o, { intentIds: [intentId], commandId: cmd() });
    expect(rows.map((r) => r.outcome)).toEqual(['INCLUDED']);
    const { intent } = await getCrmInvoiceIntent(o, intentId);
    return recordCrmInvoiceReference(o, intentId, {
        externalIssuer: 'ERP', externalReference: documentNumber, sourceTimestamp: new Date(Date.now() - 60_000).toISOString(), expectedVersion: intent.version, commandId: cmd(),
    });
}

// One failed test leaves nothing held for the next.
afterEach(async () => {
    await prisma.moduleDispatchHold.updateMany({ where: { tenantId: { in: w.tenants }, releasedAt: null }, data: { releasedAt: new Date(), releasedByUserId: 'test-cleanup', version: { increment: 1 } } }).catch(() => undefined);
    await prisma.tenantModuleOptOut.deleteMany({ where: { tenantId: { in: w.tenants } } });
});

test('an invoice issued after the restore point comes back as itself, with ERP and CRM held and released apart', async () => {
    const o = await owner();
    const kept = await invoice('SO-1');
    expect(kept.doc.number).toBe(41);
    const entry = await queuedEntry(o);
    const risk = await createRisk(o, { title: 'Supplier outage' });
    const auditRow = await createAudit(o, { title: 'Annual audit' });
    const others = async () => JSON.stringify([
        await prisma.risk.findMany({ where: { tenantId: w.T1 }, orderBy: { id: 'asc' } }), await prisma.audit.findMany({ where: { tenantId: w.T1 }, orderBy: { id: 'asc' } }),
    ]);
    const othersBefore = await others();
    const restoredFromAt = new Date();
    expect(await readErpStanding(await clerk())).toEqual({ rehearsal: false, held: false });

    // The lost timeline: ERP issues 42 for the CRM request, and CRM finance names it.
    const c = await clerk();
    const source = await routed(c, entry.id, true);
    const firstCommand = cmd();
    const lost = await issueErpSalesInvoice(c, sale(source.id, firstCommand, true));
    expect(lost.number).toBe(42);
    await postErpSalesDocument(c, lost.id, { ...ACCOUNTS, expectedVersion: 1 });
    expect((await handOffAndName(o, entry.id, lost.documentNumber as string)).outcome).toBe('LINKED');
    const manifest = manifestOf(42, [effectOf(lost, entry.id, { contentSha256: lost.contentHash, artifactSha256: lost.artifactSha256 })]);

    // The restore: the database is back where it was before the invoice.
    await forget([lost], {
        sources: [source.id],
        also: async (tx) => {
            await tx.crmInvoiceIntentEvent.deleteMany({ where: { tenantId: w.T1, intentId: entry.id, toVersion: { gt: entry.version } } });
            await tx.crmInvoiceLink.deleteMany({ where: { tenantId: w.T1 } });
            await tx.crmInvoiceHandoffRow.deleteMany({ where: { tenantId: w.T1 } });
            await tx.crmInvoiceHandoffBatch.deleteMany({ where: { tenantId: w.T1 } });
            await tx.crmInvoiceIntent.update({ where: { id: entry.id }, data: { status: 'QUEUED', issuer: null, issuerLockedAt: null, version: entry.version } });
        },
    });

    const placed = await placeErpRestoreHold({ tenantSlug: w.T1, restoredFromAt, manifest });
    expect(placed).toMatchObject({ lostEffects: { SALES_DOCUMENT: 1, PAYMENT_BATCH: 0 }, numberFloors: 1, booksUnknown: 0, madeUncertain: { payments: 0, filings: 0 } });
    expect(await reasonOf(placeErpRestoreHold({ tenantSlug: w.T1, restoredFromAt, manifest }))).toBe('MODULE_DISPATCH_ALREADY_HELD');
    await placeCrmRestoreHold({ tenantSlug: w.T1, restoredFromAt, manifest: { contract: 'crm-restore-manifest/1', deleted: {}, suppressed: [], handedOff: [entry.id] } });

    // Both stay paused.
    expect([await paused('SALES', 'ISSUE')(), await paused('PAYMENTS', 'SEND')()]).toEqual(['MODULE_DISPATCH_HELD', 'MODULE_DISPATCH_HELD']);
    for (const m of ['ERP', 'CRM'] as const) {
        expect(await readModuleJobAdmission(m, { tenantId: w.T1 })).toMatchObject({ admitted: false, reason: 'DISPATCH_HELD' });
    }
    expect(await reasonOf(previewAndCommitHandoff(o, { intentIds: [entry.id], commandId: cmd() }))).toBe('MODULE_DISPATCH_HELD');

    // ERP, with CRM switched off for the workspace.
    const crmOff = await prisma.tenantModuleOptOut.create({ data: { tenantId: w.T1, module: 'CRM' } });
    const alone = await owner();
    expect(alone.heldModules).not.toContain('CRM');
    const [effect] = (await listErpLostEffects(alone, { state: 'OPEN' })).items;
    expect(effect).toMatchObject({ kind: 'SALES_DOCUMENT', reference: lost.id, sourceReference: entry.id, documentNumber: 42, version: 1, can: { recover: true, settle: true } });
    expect(await readErpStanding(alone)).toEqual({ rehearsal: false, held: true });
    // Every book the operator's list names can be chosen, one the copy lost too.
    expect((await readErpRestoreStanding(alone)).hold?.manifestBooks).toEqual(manifest.books.map((b) => ({ bookId: b.bookId, highestNumber: b.highestNumber })));
    // What a person needs to write it again, and what is not back yet.
    expect(await readErpLostDocument(alone, effect.id)).toMatchObject({
        named: true, documentKind: 'INVOICE', voidCode: null, grossMinor: lost.grossMinor, onlyVoidLost: false, taken: null, awaitsPosting: false, mayPost: true, sources: [], crmCustomers: [], invoice: null,
    });
    const failed = await runErpRestoreChecks(alone);
    expect(failed.hold?.lastChecks?.map((k) => [k.kind, k.passed])).toEqual([
        ['DOCUMENTS', false], ['PAYMENTS', true], ['FILINGS', true], ['PAYROLL', true], ['STOCK', true], ['OBJECTS', true],
    ]);
    expect(checkOf(failed, 'DOCUMENTS')).toMatchObject({ codes: ['LOST_EFFECT_OPEN'], ids: [effect.id] });
    expect(await reasonOf(released(alone))).toBe('ERP_RESTORE_CHECKS_FAILED');
    expect((await readErpRestoreStanding(alone)).held).toBe(true);

    const input = {
        expectedVersion: 1, posting: ACCOUNTS,
        document: { kind: 'INVOICE' as const, routedSourceId: source.id, lines: LINES, customerId, crmAccountId, dueDay: '2026-03-10', paymentChannel: 'BANK_TRANSFER' as const },
    };
    expect(await reasonOf(recoverErpSalesDocument(alone, effect.id, input))).toBe('ERP_RESTORE_SOURCE_MISSING');
    const again = await routed(await clerk(), entry.id, true);
    expect(await readErpLostDocument(alone, effect.id)).toMatchObject({
        sources: [{ id: again.id, documentDay: DAY, currency: 'EUR', grossMinor: lost.grossMinor, fromCrm: true }], crmCustomers: [{ crmAccountId, customerId, legalName: 'Buyer OOD' }],
    });
    // Issuing it once more is refused: the customer has it already.
    expect(['ERP_EFFECT_LOST_IN_RESTORE', 'MODULE_DISPATCH_HELD']).toContain(await reasonOf(issueErpSalesInvoice(await clerk(), sale(again.id, cmd(), true))));
    const document = { ...input.document, routedSourceId: again.id };
    expect(await reasonOf(recoverErpSalesDocument(alone, effect.id, { ...input, document: { ...document, dueDay: '2026-03-11' } }))).toBe('ERP_RESTORE_DOCUMENT_DIFFERS');
    expect(await prisma.erpSalesDocument.count({ where: { tenantId: w.T1, number: 42 } })).toBe(0);

    // Two people at once, then the same call again: one document, one journal.
    const twice = await Promise.all([recoverErpSalesDocument(alone, effect.id, { ...input, document }), recoverErpSalesDocument(await controller(), effect.id, { ...input, document })]);
    expect(twice.map((r) => r.replayed).sort()).toEqual([false, true]);
    const third = await recoverErpSalesDocument(alone, effect.id, { ...input, document });
    for (const r of [...twice, third]) {
        expect(r.document).toMatchObject({
            id: lost.id, number: 42, documentNumber: lost.documentNumber, issueDay: lost.issueDay, status: 'ISSUED', routedSourceId: again.id, grossMinor: lost.grossMinor,
            contentHash: lost.contentHash, artifactSha256: lost.artifactSha256,
        });
        expect(r.lostEffect).toMatchObject({ state: 'SETTLED', settlement: 'RECORDED_AGAIN', settledTargetId: lost.id });
    }
    expect(await journalsOf(lost.id)).toBe(1);
    expect(await prisma.erpSalesDocument.count({ where: { tenantId: w.T1, number: 42 } })).toBe(1);
    // The seller's own retry of the first command answers with that invoice; other terms are refused.
    expect(await issueErpSalesInvoice(await clerk(), sale(again.id, firstCommand, true))).toMatchObject({ id: lost.id, number: 42 });
    expect(['ERP_SALES_SOURCE_ISSUED', 'MODULE_DISPATCH_HELD']).toContain(await reasonOf(issueErpSalesInvoice(await clerk(), { ...sale(again.id, cmd(), true), dueDay: '2026-03-11' })));
    expect(await reasonOf(recoverErpSalesDocument(alone, effect.id, { ...input, document: { ...document, dueDay: '2026-03-11' } }))).toBe('ERP_LOST_EFFECT_SETTLED');

    // The clerk does not release, and one owner does.
    expect(await reasonOf(released(await clerk()))).not.toBe('resolved');
    expect(await released(await controller())).toMatchObject({ held: false, republished: 0 });
    expect(await reasonOf(released(alone))).toBe('ERP_RESTORE_NOT_HELD');
    expect(await paused('SALES', 'ISSUE')()).toBe('resolved');
    await prisma.tenantModuleOptOut.delete({ where: { id: crmOff.id } });

    // CRM is still held, and the next invoice is 43.
    expect((await readCrmRestoreHold(await owner())).held).toBe(true);
    expect((await invoice('SO-2')).doc.number).toBe(43);

    // CRM, with ERP switched off.
    const erpOff = await prisma.tenantModuleOptOut.create({ data: { tenantId: w.T1, module: 'ERP' } });
    const sales = await owner();
    expect(sales.heldModules).not.toContain('ERP');
    const crmFailed = await runCrmRestoreChecks(sales);
    expect(crmFailed.hold?.lastChecks?.find((k) => k.kind === 'PROVIDER_RECORDS')).toMatchObject({ passed: false, codes: ['HANDED_OFF_ENTRY_QUEUED'] });
    const waiting = await holdCrmInvoiceIntent(sales, entry.id, { reasonCode: 'DUPLICATE', expectedVersion: entry.version, commandId: cmd() });
    const crmPassed = await runCrmRestoreChecks(sales);
    expect(crmPassed.hold?.lastChecks?.every((k) => k.passed)).toBe(true);
    await releaseCrmRestoreHold(sales, { expectedVersion: crmPassed.hold?.version as number }, { republish });
    expect((await readCrmRestoreHold(sales)).held).toBe(false);

    // Finance names the invoice again: the same number, and one link however often.
    await releaseCrmInvoiceIntent(sales, entry.id, { expectedVersion: waiting.intent.version, commandId: cmd() });
    expect((await handOffAndName(sales, entry.id, lost.documentNumber as string)).outcome).toBe('LINKED');
    const named = await getCrmInvoiceIntent(sales, entry.id);
    expect((await recordCrmInvoiceReference(sales, entry.id, {
        externalIssuer: 'ERP', externalReference: lost.documentNumber as string, sourceTimestamp: new Date(Date.now() - 60_000).toISOString(), expectedVersion: named.intent.version, commandId: cmd(),
    })).outcome).toBe('UNCHANGED');
    expect(await prisma.crmInvoiceLink.count({ where: { tenantId: w.T1 } })).toBe(1);
    await prisma.tenantModuleOptOut.delete({ where: { id: erpOff.id } });

    // GRC and Audit: open all along, and not a value moved.
    const everybody = await owner();
    expect((await listRisks(everybody)).map((r) => r.id)).toContain(risk.id);
    expect((await listAudits(everybody)).map((a) => a.id)).toContain(auditRow.id);
    expect(await others()).toBe(othersBefore);
});

test('a number given to another document after the restore is voided, and the lost one is settled outside ERP', async () => {
    const before = await invoice('SO-10');
    const restoredFromAt = new Date();
    const lost = await invoice('SO-11');
    await forget([lost.doc], { sources: [lost.source.id] });
    // Somebody issued on the restored database before anybody held it.
    const taken = await invoice('SO-12', false);
    expect(taken.doc.number).toBe(lost.doc.number);

    await placeErpRestoreHold({ tenantSlug: w.T1, restoredFromAt, manifest: manifestOf(lost.doc.number as number, [effectOf(lost.doc, 'SO-11')]) });
    const o = await owner();
    const [effect] = (await listErpLostEffects(o, { state: 'OPEN' })).items;
    const source = await routed(await clerk(), 'SO-11');
    const document = { kind: 'INVOICE' as const, routedSourceId: source.id, lines: LINES, customerId, dueDay: '2026-03-10', paymentChannel: 'BANK_TRANSFER' as const };
    expect(await reasonOf(recoverErpSalesDocument(o, effect.id, { expectedVersion: 1, document, posting: ACCOUNTS }))).toBe('ERP_RESTORE_NUMBER_TAKEN');
    expect(await readErpLostDocument(o, effect.id)).toMatchObject({
        onlyVoidLost: false, taken: { id: taken.doc.id, documentNumber: taken.doc.documentNumber, status: 'ISSUED', version: taken.doc.version, posted: false }, sources: [{ id: source.id, fromCrm: false }], crmCustomers: [],
    });
    const outside = { expectedVersion: 1, settlement: 'SETTLED_OUTSIDE' as const, evidenceReference: 'CUST-7' };
    expect(await reasonOf(settleErpLostEffect(o, effect.id, outside))).toBe('ERP_RESTORE_NUMBER_TAKEN');
    expect(await voidErpNumberTakenAfterRestore(o, effect.id, { expectedVersion: taken.doc.version })).toMatchObject({ id: taken.doc.id, status: 'VOIDED', voidCode: 'DUPLICATE' });
    expect(await settleErpLostEffect(o, effect.id, outside)).toMatchObject({ state: 'SETTLED', settlement: 'SETTLED_OUTSIDE', replayed: false });
    expect(await settleErpLostEffect(o, effect.id, outside)).toMatchObject({ replayed: true });
    expect(await reasonOf(settleErpLostEffect(o, effect.id, { ...outside, evidenceReference: 'CUST-8' }))).toBe('ERP_LOST_EFFECT_SETTLED');
    expect((await released(o)).held).toBe(false);

    // Its source has an invoice outside ERP for good, and the next number moves on.
    expect(await reasonOf(issueErpSalesInvoice(await clerk(), sale(source.id)))).toBe('ERP_EFFECT_SETTLED_OUTSIDE');
    expect((await invoice('SO-13')).doc.number).toBe((before.doc.number as number) + 2);
});

test('a void the restore undid is made again, and a number nobody explains keeps the hold', async () => {
    const voided = await invoice('SO-20', false);
    const restoredFromAt = new Date();
    await voidErpSalesDocument(await owner(), voided.doc.id, { voidCode: 'DUPLICATE', expectedVersion: voided.doc.version });
    await prisma.$transaction([
        prisma.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`),
        prisma.erpSalesDocument.update({ where: { id: voided.doc.id }, data: { status: 'ISSUED', voidCode: null, voidedAt: null, voidedByUserId: null, version: voided.doc.version } }),
    ]);
    const next = await invoice('SO-21');
    await forget([next.doc], { sources: [next.source.id] });

    const highest = next.doc.number as number;
    // A manifest that forgets a book is refused and leaves nothing held.
    expect(await reasonOf(placeErpRestoreHold({ tenantSlug: w.T1, restoredFromAt, manifest: { ...manifestOf(0), books: [] } }))).toBe('ERP_RESTORE_BOOK_UNLISTED');
    expect(await reasonOf(readErpRestoreStanding(await owner()).then((s) => { if (s.held) throw new Error('held'); }))).toBe('resolved');
    await placeErpRestoreHold({ tenantSlug: w.T1, restoredFromAt, manifest: manifestOf(highest, [effectOf(voided.doc, 'SO-20', { voidCode: 'DUPLICATE' })]) });

    const o = await owner();
    const [effect] = (await listErpLostEffects(o, { state: 'OPEN' })).items;
    expect(await readErpLostDocument(o, effect.id)).toMatchObject({ named: true, voidCode: 'DUPLICATE', onlyVoidLost: true, taken: null });
    expect(await recoverErpSalesDocument(o, effect.id, { expectedVersion: 1 })).toMatchObject({ document: { id: voided.doc.id, status: 'VOIDED', voidCode: 'DUPLICATE' }, journals: [] });

    // The manifest left one out: its number says so.
    const open = await runErpRestoreChecks(o);
    expect(checkOf(open, 'DOCUMENTS')).toMatchObject({ passed: false, codes: ['NUMBER_UNEXPLAINED'], counts: { numbersUnexplained: 1 } });
    const found = effectOf(next.doc, 'SO-21');
    expect(await reasonOf(recordErpLostEffect(await clerk(), found))).not.toBe('resolved');
    expect(await reasonOf(recordErpLostEffect(o, effectOf(voided.doc, 'SO-20')))).toBe('ERP_LOST_EFFECT_LISTED');
    const added = await recordErpLostEffect(o, found);
    const source = await routed(await clerk(), 'SO-21');
    // The operator's list never named it, so a person says what it was. Written again with
    // an account that is not there, it waits for its posting, and the accounts alone finish it.
    expect(await readErpLostDocument(o, added.id)).toMatchObject({ named: false, documentKind: null, grossMinor: null, awaitsPosting: false });
    const document = { kind: 'INVOICE' as const, routedSourceId: source.id, lines: LINES, customerId, dueDay: '2026-03-10', paymentChannel: 'BANK_TRANSFER' as const };
    expect(await reasonOf(recoverErpSalesDocument(o, added.id, { expectedVersion: 1, document, posting: { ...ACCOUNTS, revenueAccount: '799' } }))).not.toBe('resolved');
    expect(await readErpLostDocument(o, added.id)).toMatchObject({ awaitsPosting: true, taken: null, effect: { settlement: 'RECORDED_AGAIN' } });
    const back = await recoverErpSalesDocument(o, added.id, { expectedVersion: 1, posting: ACCOUNTS });
    expect((await readErpLostDocument(o, added.id)).awaitsPosting).toBe(false);
    expect(back.document).toMatchObject({ id: next.doc.id, number: highest });
    expect(await journalsOf(next.doc.id)).toBe(1);
    expect((await released(o)).held).toBe(false);
    expect((await invoice('SO-22')).doc.number).toBe(highest + 1);
});

test('another workspace, a workspace without ERP and a caller who is no person reach none of it', async () => {
    const restoredFromAt = new Date();
    const highest = (await prisma.erpSalesDocument.aggregate({ where: { tenantId: w.T1 }, _max: { number: true } }))._max.number as number;
    const { books, ...manifest } = manifestOf(highest);
    await placeErpRestoreHold({ tenantSlug: w.T1, restoredFromAt, manifest: { ...manifest, books: [...books, { bookId: 'book-made-after', highestNumber: 0 }] } });
    const other = await w.ctxOf(w.T2, 'owner2');
    expect(await readErpRestoreStanding(other)).toMatchObject({ held: false, hold: null });
    expect((await listErpLostEffects(other)).items).toEqual([]);
    const [settled] = (await listErpLostEffects(await owner())).items;
    expect(await reasonOf(settleErpLostEffect(other, settled.id, { expectedVersion: 1, settlement: 'CONFIRMED_ABSENT', evidenceReference: 'X-1' }))).toBe('status-404');
    expect(await reasonOf(readErpRestoreStanding(await w.ctxOf(w.T3, 'owner3')))).not.toBe('resolved');
    // Above the pages: nothing for a workspace without ERP, no hold of a neighbour, no foreign effect.
    expect(await readErpStanding(await w.ctxOf(w.T3, 'owner3'))).toBeNull();
    expect(await readErpStanding(other)).toEqual({ rehearsal: false, held: false });
    expect(await reasonOf(readErpLostDocument(other, settled.id))).toBe('status-404');
    const o = await owner();
    // A line somebody adds is about a book of this workspace, or one the restore lost and its list still names.
    const filed = (book: string) => recordErpLostEffect(o, { kind: 'FILING', bookId: book, reference: `attempt-${book}`, sourceReference: 'obligation-1', day: '2026-03-02' });
    const strangers = await createErpBook(other, { code: 'S1', entityLabel: 'Another company', taxpayerId: '987654321', openingPeriod: '2026-03' });
    const lines = () => prisma.erpLostEffect.count({ where: { tenantId: w.T1 } });
    const listed = await lines();
    expect([await reasonOf(filed(strangers.id)), await reasonOf(filed('no-such-book')), await lines()]).toEqual(['status-404', 'status-404', listed]);
    const added = await filed('book-made-after');
    await settleErpLostEffect(o, added.id, { expectedVersion: 1, settlement: 'CONFIRMED_ABSENT', evidenceReference: 'X-2' });
    expect(await reasonOf(released({ ...o, apiKeyId: 'key-1' }))).not.toBe('resolved');
    expect(await reasonOf(releaseErpRestoreHold(o, { expectedVersion: 99 }, { republish }))).toBe('ERP_STALE_VERSION');
    // No check sees a lost cash voucher or stock movement, so the release asks where each comparison is kept.
    const expectedVersion = (await readErpRestoreStanding(o)).hold?.version as number;
    const bare = (more: object) => releaseErpRestoreHold(o, { expectedVersion, ...more }, { republish }).catch((e: unknown) => e);
    expect(await bare({})).toMatchObject({ details: { reason: 'ERP_RESTORE_SIGN_OFF_NEEDED', missing: ['CASH', 'STOCK'] } });
    expect(await bare({ cashSignOff: 'CASH-BOOK-1', stockSignOff: '  ' })).toMatchObject({ details: { missing: ['STOCK'] } });
    expect((await readErpRestoreStanding(o)).hold).toMatchObject({ version: expectedVersion, releasedAt: null, signOff: null });
    expect(await released(o)).toMatchObject({ held: false, hold: { checksPassed: true, signOff: { cash: RESTORE_SIGN_OFF.cashSignOff, stock: RESTORE_SIGN_OFF.stockSignOff } } });
    const row = await prisma.auditLog.findFirstOrThrow({ where: { tenantId: w.T1, action: 'ERP_RESTORE_HOLD_RELEASED' }, orderBy: { createdAt: 'desc' } });
    expect(row.detailsJson).toMatchObject({ signedOff: ['CASH', 'STOCK'] });
    expect(JSON.stringify(row)).not.toContain(RESTORE_SIGN_OFF.cashSignOff);
});
