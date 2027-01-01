/**
 * P27.H — THE REVIEW OF THE RESTORE (Inflect Business), against the real
 * database with row-level security live. Written by somebody who did not build
 * P27, to find how it breaks.
 *
 * The failure case the plan names: a restore creates a second live writer. The
 * workspace holds CRM, ERP, GRC and Audit. Its sales cutover is frozen and
 * signed, and that night's database is kept. In the morning ERP becomes the
 * issuer and issues invoice 121 for a request of CRM's, and the customer
 * accepts it. Then the database is recovered from before the cutover: it says
 * the former system still issues, that the last number is 120, and that CRM's
 * entry waits for somebody to invoice it. Both modules can act on that.
 *
 * It is walked twice from the same backup, once with ERP switched off first and
 * once with CRM switched off first. What other suites prove is not repeated:
 * `erp-cutover-restore*.test.ts` (a restore from after the cutover, payments,
 * filings) and `crm-pilot-review.test.ts` (CRM's own restore).
 *
 * The recovery is `workspaceBackup`: every row the workspace had, and nothing
 * newer, put back with no trigger running. The accounting provider's own book
 * is left as it is, as a real recovery would leave it.
 */
/** The synthetic company answers inside this process; a real provider stays unreachable. */
jest.mock('@/lib/crm/accounting/resolve', () => {
    const { nulaAdapter, unreachableTransport } = jest.requireActual('@/lib/crm/accounting/nula');
    const { fixtureTransport } = jest.requireActual('@/lib/crm/accounting/fixture');
    return {
        accountingAdapterFor: (connection: { id: string; provider: string }, options: { book?: unknown } = {}) =>
            nulaAdapter(connection.provider === 'FIXTURE' ? fixtureTransport(connection.id, { book: options.book, faults: {} }) : unreachableTransport),
    };
});

import type { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { previewAndCommitHandoff } from '../helpers/crm-invoice-handoff';
import { openErpAreas } from '../helpers/erp-cutover-fixture';
import {
    CUTOVER_NOW, RESTORE_SIGN_OFF, SALES_ACCOUNTS, crmBesideErp, cutoverCommand, cutoverPath, eraseWorkspaceRows, issuingBook, saleOf, sourceOf, workspaceBackup, workspaceCounts,
    type CutoverPath, type WorkspaceBackup,
} from '../helpers/erp-cutover-path';
import { reasonOf } from '../helpers/erp-ledger-fixture';
import type { RequestContext } from '@/app-layer/types';
import { dispatchModuleOutbox } from '@/app-layer/jobs/module-outbox-dispatch';
import { listAudits } from '@/app-layer/usecases/audit';
import { listControls } from '@/app-layer/usecases/control/queries';
import { moveCrmDeal } from '@/app-layer/usecases/crm/deal-moves';
import { getCrmInvoiceIntent, holdCrmInvoiceIntent, releaseCrmInvoiceIntent, type CrmInvoiceIntentView } from '@/app-layer/usecases/crm/invoice-intents';
import { issueCrmInvoiceIntent } from '@/app-layer/usecases/crm/invoice-issue';
import { releaseCrmRestoreHold, runCrmRestoreChecks } from '@/app-layer/usecases/crm/restore-checks';
import { placeCrmRestoreHold, readCrmRestoreHold } from '@/app-layer/usecases/crm/restore-hold';
import { activateErpArea } from '@/app-layer/usecases/erp/cutover/activation';
import { assertErpEffectsOpenInTx } from '@/app-layer/usecases/erp/cutover/authority';
import { appendErpAuthorityChangedInTx } from '@/app-layer/usecases/erp/cutover/events';
import { unfreezeErpCutover } from '@/app-layer/usecases/erp/cutover/freeze';
import { listErpLostEffects, settleErpLostEffect } from '@/app-layer/usecases/erp/cutover/lost-effects';
import { recoverErpSalesDocument } from '@/app-layer/usecases/erp/cutover/recover-document';
import { postErpSalesDocument } from '@/app-layer/usecases/erp/document-posting';
import { releaseErpRestoreHold, runErpRestoreChecks } from '@/app-layer/usecases/erp/restore-checks';
import { placeErpRestoreHold, readErpRestoreStanding } from '@/app-layer/usecases/erp/restore-hold';
import { createErpIssuerRoute } from '@/app-layer/usecases/erp/routing';
import { issueErpSalesInvoice, type ErpSalesDocumentView } from '@/app-layer/usecases/erp/sales-documents';
import { listRisks } from '@/app-layer/usecases/risk';
import { runInTenantContext } from '@/lib/db-context';
import { ERP_AREAS, type ErpArea } from '@/lib/erp/cutover/areas';
import { readModuleJobAdmission } from '@/lib/server/module-grants.server';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(400_000);
const republish = async () => ({ queued: 0, failed: 0 });
/** The provider's own book: somebody else's system, which no restore of ours reaches. */
const PROVIDER_BOOK = 'CrmAccountingFixtureInvoice';

let p: CutoverPath;
let crm: Awaited<ReturnType<typeof crmBesideErp>>;
let bookId = '';
let customerId = '';
let cutoverId = '';
let connectionId = '';
let entry: CrmInvoiceIntentView;
let backup: WorkspaceBackup;
let grcBefore: unknown;
let lost: ErpSalesDocumentView;

const owner = () => p.w.ctxOf(p.w.T1, 'owner');
const clerk = () => p.w.ctxOf(p.w.T1, 'clerk');
const T = () => ({ tenantId: p.w.T1 });
const switchOff = (module: 'CRM' | 'ERP') => prisma.tenantModuleOptOut.create({ data: { tenantId: p.w.T1, module } });
const switchOn = (module: 'CRM' | 'ERP') => prisma.tenantModuleOptOut.deleteMany({ where: { tenantId: p.w.T1, module } });
const may = async (domain: ErpArea, act: 'ISSUE' | 'SEND') => {
    const ctx = await owner();
    return reasonOf(runInTenantContext(ctx, (db) => assertErpEffectsOpenInTx(db, ctx, { bookId, domain, act })));
};
/** What the every-minute dispatcher would put on the queue for this workspace now. */
async function published(): Promise<string[]> {
    const jobs: string[] = [];
    await dispatchModuleOutbox({ tenantId: p.w.T1 }, { isConsumer: async () => true, publish: async (job) => void jobs.push(job) });
    return jobs;
}
/** What people of GRC and Audit hold and read, here and in a workspace with neither module. */
async function grcReads() {
    const people: RequestContext[] = await Promise.all([p.w.ctxOf(p.w.T1, 'reader'), p.w.ctxOf(p.w.T1, 'auditor'), p.w.ctxOf(p.w.T3, 'owner3')]);
    return Promise.all(people.map(async (ctx) => ({
        permissions: ctx.permissions, legacyKeys: Object.fromEntries(Object.entries(ctx.appPermissions ?? {}).filter(([k]) => !/^(crm|erp)/.test(k))),
        audits: (await listAudits(ctx)).map((a) => a.id), controls: (await listControls(ctx)).map((c) => c.id), risks: (await listRisks(ctx)).map((r) => r.id),
    })));
}
const grcRows = () => Promise.all([
    prisma.risk.findMany({ where: { tenantId: { in: p.w.tenants } }, orderBy: { id: 'asc' } }),
    prisma.control.findMany({ where: { tenantId: { in: p.w.tenants } }, orderBy: { id: 'asc' } }),
    prisma.audit.findMany({ where: { tenantId: { in: p.w.tenants } }, orderBy: { id: 'asc' } }),
]);
const activate = async () => activateErpArea(await owner(), cutoverId, { area: 'SALES', expectedVersion: await p.version(cutoverId) }, CUTOVER_NOW);

beforeAll(async () => {
    p = await cutoverPath(prisma, 'erpcutrr');
    for (const tenantId of [p.w.T1, p.w.T3]) {
        await prisma.risk.create({ data: { tenantId, title: 'A risk' } });
        await prisma.control.create({ data: { tenantId, name: 'A control' } });
        await prisma.audit.create({ data: { tenantId, title: 'An audit' } });
    }
    bookId = await p.book();
    ({ customerId } = await issuingBook(p, bookId));
    crm = await crmBesideErp(prisma, p, customerId);
    await p.prove(bookId);
    // Payments and filings moved to ERP earlier, so ERP already has senders of its own.
    await openErpAreas(prisma, { ...T(), bookId, ownerUserId: p.w.user.owner, controllerUserId: p.w.user.controller, areas: ['PAYMENTS', 'FILINGS'] });
    await createErpIssuerRoute(await owner(), bookId, { issuer: 'EXTERNAL_HANDOFF', effectiveFrom: '2026-05-01' });
    connectionId = await crm.connectedCompany();
    entry = await crm.queuedEntry();
    cutoverId = (await p.signed({ withCrm: true }, bookId)).id;

    // One event of each module waits to be published when the backup is taken.
    await prisma.moduleOutboxEvent.deleteMany({ where: T() });
    const o = await owner();
    const area = await prisma.erpCutoverDomain.findFirstOrThrow({ where: { cutoverId }, select: { id: true } });
    await runInTenantContext(o, (db) => appendErpAuthorityChangedInTx(db, o, { areaId: area.id }));
    const deal = await prisma.crmDeal.findUniqueOrThrow({ where: { id: crm.dealId }, select: { version: true, stageId: true, pipelineId: true } });
    const next = await prisma.crmStage.findFirstOrThrow({ where: { pipelineId: deal.pipelineId, kind: 'OPEN', id: { not: deal.stageId } }, select: { id: true } });
    await moveCrmDeal(o, crm.dealId, { toStageId: next.id, expectedVersion: deal.version, commandId: cutoverCommand() });
    expect((await prisma.moduleOutboxEvent.findMany({ where: { ...T(), publishedAt: null }, select: { module: true } })).map((e) => e.module).sort()).toEqual(['CRM', 'ERP']);

    grcBefore = [await grcReads(), await grcRows()];
    backup = await workspaceBackup(prisma, p.w.T1, [PROVIDER_BOOK]);

    // The morning the backup never saw: ERP is the issuer, and 121 is with the customer.
    await activate();
    const source = await sourceOf(await clerk(), bookId, entry.id, '2026-06-02', true);
    lost = await issueErpSalesInvoice(await clerk(), saleOf(source.id, customerId, { crmAccountId: crm.crmAccountId }));
    expect(lost.number).toBe(121);
    await postErpSalesDocument(await clerk(), lost.id, { ...SALES_ACCOUNTS, expectedVersion: 1 });
    expect((await crm.handOffAndName(await owner(), entry.id, lost.documentNumber as string)).outcome).toBe('LINKED');
});

afterAll(async () => {
    await backup?.drop();
    crm?.restoreEnv();
    await eraseWorkspaceRows(prisma, p.w.tenants);
    await p.tearDown();
    await prisma.$disconnect();
});

const manifest = () => ({
    contract: 'erp-restore-manifest/1', books: [{ bookId, highestNumber: 121 }],
    effects: [{ kind: 'SALES_DOCUMENT', bookId, reference: lost.id, sourceReference: entry.id, day: lost.issueDay, documentNumber: 121, documentKind: 'INVOICE', grossMinor: lost.grossMinor }],
});

/** The database of the night before, as it comes up, and both modules held. */
async function recovered() {
    await backup.restore();
    // It really is the night before: no 121, no journal, the former system issues, the entry waits.
    expect(await prisma.erpSalesDocument.count({ where: T() })).toBe(0);
    expect(await prisma.erpJournal.count({ where: T() })).toBe(0);
    expect(await prisma.erpCutover.findUniqueOrThrow({ where: { id: cutoverId }, select: { cutoverStatus: true } })).toEqual({ cutoverStatus: 'FROZEN' });
    expect((await getCrmInvoiceIntent(await owner(), entry.id)).intent).toMatchObject({ status: 'QUEUED', version: entry.version });
    const placed = await placeErpRestoreHold({ tenantSlug: p.w.T1, restoredFromAt: backup.at, manifest: manifest() });
    expect(placed).toMatchObject({ lostEffects: { SALES_DOCUMENT: 1 }, numberFloors: 1, booksUnknown: 0 });
    await placeCrmRestoreHold({ tenantSlug: p.w.T1, restoredFromAt: backup.at, manifest: { contract: 'crm-restore-manifest/1', deleted: {}, suppressed: [], handedOff: [entry.id] } });
}

/** Neither restored dispatcher does anything: ERP in any area, CRM through its connection or by hand, and no event or job of either. */
async function expectBothPaused() {
    for (const area of ERP_AREAS) for (const act of ['ISSUE', 'SEND'] as const) expect([area, act, await may(area, act)]).toEqual([area, act, 'MODULE_DISPATCH_HELD']);
    expect(await reasonOf(activate())).toBe('ERP_CUTOVER_FIGURES_MOVED');
    await expectCrmPaused();
    for (const m of ['ERP', 'CRM'] as const) expect(await readModuleJobAdmission(m, T())).toMatchObject({ admitted: false, reason: 'DISPATCH_HELD' });
    expect(await published()).toEqual([]);
}
async function expectCrmPaused() {
    const o = await owner();
    const { intent } = await getCrmInvoiceIntent(o, entry.id);
    expect(await reasonOf(issueCrmInvoiceIntent(o, entry.id, { connectionId, expectedVersion: intent.version, commandId: cutoverCommand() }))).toBe('MODULE_DISPATCH_HELD');
    expect(await reasonOf(previewAndCommitHandoff(o, { intentIds: [entry.id], commandId: cutoverCommand() }))).toBe('MODULE_DISPATCH_HELD');
}

/** ERP's people explain 121, freeze the records on what is true now, and release ERP. Before the cutover ERP is not the issuer, so it can only be settled as it is, outside. */
async function reconcileErp() {
    const o = await owner();
    const release = async () => releaseErpRestoreHold(o, { expectedVersion: (await readErpRestoreStanding(o)).hold?.version as number, ...RESTORE_SIGN_OFF }, { republish });
    expect(await reasonOf(release())).toBe('ERP_RESTORE_CHECKS_FAILED');
    expect((await runErpRestoreChecks(o)).hold?.lastChecks?.filter((c) => !c.passed)).toMatchObject([{ kind: 'DOCUMENTS', codes: ['LOST_EFFECT_OPEN'] }]);
    // The night's signatures were for figures that did not know 121, and new ones wait until it is explained.
    await unfreezeErpCutover(o, cutoverId, { expectedVersion: await p.version(cutoverId) });
    await p.drain();
    expect(await reasonOf(p.freeze(cutoverId))).toBe('ERP_CUTOVER_CHECKLIST_OPEN');
    const [effect] = (await listErpLostEffects(o, { state: 'OPEN' })).items;
    expect(effect).toMatchObject({ documentNumber: 121, sourceReference: entry.id });
    expect(await reasonOf(recoverErpSalesDocument(o, effect.id, {
        expectedVersion: 1, posting: SALES_ACCOUNTS,
        document: { kind: 'INVOICE', routedSourceId: lost.routedSourceId as string, lines: [], customerId, dueDay: '2026-07-02', paymentChannel: 'BANK_TRANSFER' },
    }))).not.toBe('resolved');
    expect(await reasonOf(settleErpLostEffect(o, effect.id, { expectedVersion: 1, settlement: 'SETTLED_OUTSIDE' }))).not.toBe('resolved');
    await settleErpLostEffect(o, effect.id, { expectedVersion: 1, settlement: 'SETTLED_OUTSIDE', evidenceReference: 'CUSTOMER-COPY-121' });
    // Not even a new freeze that everybody signs gets round the hold.
    await p.drain();
    await p.freeze(cutoverId);
    await p.sign(cutoverId);
    expect(await reasonOf(activate())).toBe('MODULE_DISPATCH_HELD');
    expect((await release()).held).toBe(false);
}

/** CRM's people see that the entry left already, and release CRM. Nobody is asked to invoice it again. */
async function reconcileCrm() {
    const o = await owner();
    const failed = await runCrmRestoreChecks(o);
    expect(failed.hold?.lastChecks?.filter((c) => !c.passed)).toMatchObject([{ kind: 'PROVIDER_RECORDS', codes: ['HANDED_OFF_ENTRY_QUEUED'], ids: [entry.id] }]);
    expect(await reasonOf(releaseCrmRestoreHold(o, { expectedVersion: failed.hold?.version as number }, { republish }))).toBe('CRM_RESTORE_CHECKS_FAILED');
    await holdCrmInvoiceIntent(o, entry.id, { reasonCode: 'DUPLICATE', expectedVersion: entry.version, commandId: cutoverCommand() });
    const passed = await runCrmRestoreChecks(o);
    await releaseCrmRestoreHold(o, { expectedVersion: passed.hold?.version as number }, { republish });
    expect((await readCrmRestoreHold(o)).held).toBe(false);
}

describe('A restore creates a second live writer', () => {
    it.each([['ERP', 'CRM'], ['CRM', 'ERP']] as const)('with %s switched off first and %s after it: both stay paused, 121 is explained, and one writer goes on', async (first, second) => {
        await recovered();
        await expectBothPaused();

        // The first module is switched off and the other one is put right alone.
        await switchOff(first);
        const alone = await owner();
        expect(alone.heldModules).toEqual([second]);
        if (second === 'CRM') await reconcileCrm();
        else await reconcileErp();
        await switchOn(first);

        // One release is not the other's: the one that was off is held as it was.
        expect(await readModuleJobAdmission(first, T())).toMatchObject({ admitted: false, reason: 'DISPATCH_HELD' });
        expect(await prisma.moduleOutboxEvent.count({ where: { ...T(), module: first, publishedAt: null } })).toBe(1);
        if (first === 'ERP') {
            for (const area of ERP_AREAS) expect(await may(area, 'ISSUE')).toBe('MODULE_DISPATCH_HELD');
        } else await expectCrmPaused();

        await switchOff(second);
        expect((await owner()).heldModules).toEqual([first]);
        if (first === 'CRM') await reconcileCrm();
        else await reconcileErp();
        await switchOn(second);

        // Released, ERP still is not the issuer: the night's cutover is finished as any other is.
        expect(await may('SALES', 'ISSUE')).toBe('ERP_CUTOVER_FROZEN');
        await activate();

        // The next number is 122, although the former system's last one was 120, and the request has no second invoice.
        const c = await clerk();
        const again = await sourceOf(c, bookId, entry.id, '2026-06-02', true);
        expect(await reasonOf(issueErpSalesInvoice(c, saleOf(again.id, customerId, { crmAccountId: crm.crmAccountId })))).toBe('ERP_EFFECT_SETTLED_OUTSIDE');
        const next = await issueErpSalesInvoice(c, saleOf((await sourceOf(c, bookId, `order-${first}`)).id, customerId));
        expect(next.number).toBe(122);

        // CRM names 121 for its entry once, and nothing was ever asked of the accounting provider.
        const o = await owner();
        const { intent } = await getCrmInvoiceIntent(o, entry.id);
        expect(intent.status).toBe('HELD');
        await releaseCrmInvoiceIntent(o, entry.id, { expectedVersion: intent.version, commandId: cutoverCommand() });
        expect((await crm.handOffAndName(o, entry.id, lost.documentNumber as string)).outcome).toBe('LINKED');
        const linked = await getCrmInvoiceIntent(o, entry.id);
        expect(await reasonOf(issueCrmInvoiceIntent(o, entry.id, { connectionId, expectedVersion: linked.intent.version, commandId: cutoverCommand() }))).not.toBe('resolved');
        expect(await prisma.crmInvoiceLink.count({ where: T() })).toBe(1);
        expect(await workspaceCounts(prisma, p.w.T1, [PROVIDER_BOOK, 'CrmInvoiceAttempt'])).toEqual({});
        expect((await prisma.erpSalesDocument.findMany({ where: T(), select: { number: true } })).map((d) => d.number)).toEqual([122]);

        // GRC and Audit were open all along and read what they read before.
        expect([await grcReads(), await grcRows()]).toEqual(grcBefore);
    });
});
