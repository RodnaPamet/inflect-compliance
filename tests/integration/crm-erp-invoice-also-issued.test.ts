/**
 * AN INVOICE ERP ISSUED FOR AN ENTRY THAT COULD NOT TAKE IT (owner decision,
 * 31 December 2026), against the real database with row-level security live.
 *
 * While it is unsettled nothing else issues an invoice for the entry: no
 * attempt, no release from hold, no typed number, by the usecases and by the
 * database. It is named to finance on the entry and in the evidence chain, and
 * ends when finance settles it or ERP voids it. Two ERP documents block until
 * both are settled; the same answer again, a command again, two settlings at
 * once, and settling beside issuing never let a second invoice out. A seller
 * reads the number and no amount, another workspace nothing. An entry whose
 * answer came before the table existed behaves as it did.
 *
 * While CRM is held after a restore ERP's invoice cannot stand, so the lost
 * attempt can still be recorded and the hold released. An invoice ERP voids
 * while it waits in review can only be dismissed.
 *
 * ERP itself is not here: its answers are the messages it sends
 * (`crm-erp-invoice-issued.test.ts` runs the real ERP). Fictional data only.
 */
jest.mock('@/lib/crm/accounting/resolve', () => jest.requireActual('../helpers/crm-finance-workspace').fixtureAccounting());

import type { PrismaClient } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext } from '@/lib/db-context';
import { prismaTestClient } from '../helpers/db';
import { makeEvidenceRecord } from '../helpers/crm-evidence-chain-records';
import { command, erpAnswer, openCrmFinanceWorkspace, type CrmFinanceWorkspace } from '../helpers/crm-finance-workspace';
import { applyCrmInvoiceIssued } from '@/app-layer/usecases/crm/invoice-issued';
import { settleCrmInvoiceErpNotice } from '@/app-layer/usecases/crm/invoice-erp-notices';
import { getCrmInvoiceEvidenceChain } from '@/app-layer/usecases/crm/invoice-evidence-chain';
import { previewCrmInvoiceHandoff } from '@/app-layer/usecases/crm/invoice-handoffs';
import { getCrmInvoiceIntent, releaseCrmInvoiceIntent } from '@/app-layer/usecases/crm/invoice-intents';
import { issueCrmInvoiceIntent, reconcileCrmInvoiceAttempt } from '@/app-layer/usecases/crm/invoice-issue';
import { listCrmLostBookInvoices, recoverCrmLostBookInvoice } from '@/app-layer/usecases/crm/invoice-recovery';
import { placeCrmRestoreHold } from '@/app-layer/usecases/crm/restore-hold';
import { runCrmRestoreChecks } from '@/app-layer/usecases/crm/restore-checks';
import { decideCrmInvoiceReview, recordCrmInvoiceReference } from '@/app-layer/usecases/crm/invoice-links';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);

const BLOCKED = 'CRM_INVOICE_ERP_ALSO_ISSUED';
const VOIDED_AT = '2026-02-13T09:00:00.000Z';

let w: CrmFinanceWorkspace;
let other: CrmFinanceWorkspace;
let finance: RequestContext;
let seller: RequestContext;
let connectionId: string;
const savedFlag = process.env.MODULE_PREVIEW_CRM_TENANTS;

beforeAll(async () => {
    w = await openCrmFinanceWorkspace(prisma, 'erpalso');
    other = await openCrmFinanceWorkspace(prisma, 'erpalso-b');
    process.env.MODULE_PREVIEW_CRM_TENANTS = `${w.tenantId},${other.tenantId}`;
    finance = await w.financeCtx();
    seller = await w.sellerCtx();
    connectionId = (await w.issuingConnection()).id;
});
afterAll(async () => {
    await other.cleanup();
    await w.cleanup();
    if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_CRM_TENANTS;
    else process.env.MODULE_PREVIEW_CRM_TENANTS = savedFlag;
    await prisma.$disconnect();
});

/** What a refusal says: its reason and its details. */
async function refusal(p: Promise<unknown>): Promise<{ status?: number; reason?: string; [k: string]: unknown }> {
    try {
        await p;
        return { reason: 'NOT REFUSED' };
    } catch (err) {
        const e = err as { status?: number; details?: Record<string, unknown>; message: string };
        return { reason: e.message, ...e.details, status: e.status };
    }
}
type Entry = { id: string; version: number; currency: string; grossMinor: number };
const detail = (id: string, ctx = finance) => getCrmInvoiceIntent(ctx, id);
const answer = (entry: Entry, over: Parameters<typeof erpAnswer>[1] = {}) => erpAnswer({ ...entry, tenantId: w.tenantId }, over);
const issue = async (id: string, version?: number) =>
    issueCrmInvoiceIntent(finance, id, { connectionId, expectedVersion: version ?? (await detail(id)).intent.version, commandId: command() });
const settle = async (id: string, settleCode: string, over: Partial<Parameters<typeof settleCrmInvoiceErpNotice>[2]> = {}, ctx = finance, reader = finance) => {
    const d = await detail(id, reader);
    return settleCrmInvoiceErpNotice(ctx, id, {
        noticeId: d.erpInvoices.find((i) => i.settledAt === null)?.id ?? 'none',
        settleCode, expectedVersion: d.intent.version, commandId: command(),
        ...(settleCode === 'OTHER' ? { note: 'ERP’s was a proforma sent by mistake.' } : {}),
        ...over,
    });
};
/** How many invoices the entry got: its attempts that went through, and the references that stand. */
async function invoicesOf(intentId: string) {
    const [accepted, links, inBook] = await Promise.all([
        prisma.crmInvoiceAttempt.count({ where: { intentId, state: 'ACCEPTED' } }),
        prisma.crmInvoiceLink.findMany({ where: { intentId, state: 'EFFECTIVE' }, select: { linkSource: true, externalReference: true } }),
        prisma.crmAccountingFixtureInvoice.count({ where: { tenantId: w.tenantId } }),
    ]);
    return { accepted, links, inBook };
}
/** An entry the book refused, and ERP's answer about an invoice of its own. */
async function refusedWithErp(over: Parameters<typeof erpAnswer>[1] = {}) {
    const { intent } = await w.issued({ status: { createInvoice: 422 } });
    const told = answer(intent, over);
    expect(await applyCrmInvoiceIssued(told)).toBe('NOT_APPLIED');
    return { id: intent.id, told, intent };
}

describe('ERP answers while the entry is being issued', () => {
    it('during an attempt whose outcome is unknown: named, reconcilable, and nothing else is issued until ERP voids it', async () => {
        const lost = await w.issued({ transport: { createInvoice: 'TIMEOUT' } });
        const told = answer(lost.intent);
        expect(await applyCrmInvoiceIssued(told)).toBe('NOT_APPLIED');

        const waiting = await detail(lost.intent.id);
        expect(waiting.intent).toMatchObject({ status: 'ISSUING', version: lost.intent.version });
        expect(waiting.erpInvoices).toEqual([expect.objectContaining({
            documentNumber: told.documentNumber, issueDay: '2026-02-12', currency: 'EUR', grossMinor: 790000, sameFigures: true,
            intentStatus: 'ISSUING', settleCode: null, settledAt: null,
            // The book may hold an invoice: ERP's cannot be the one yet.
            options: ['OTHER'],
        })]);
        expect(waiting.can).toMatchObject({ settleErpInvoice: true, issue: false, reconcile: true, recordReference: false });
        expect(await refusal(settle(lost.intent.id, 'ERP_INVOICE_STANDS'))).toMatchObject({ status: 409, reason: 'CRM_INVOICE_ERP_SETTLE_REFUSED', refusal: 'ATTEMPT_OPEN' });

        const reconciled = await reconcileCrmInvoiceAttempt(finance, lost.intent.id, {
            attemptId: lost.attempt.id, expectedVersion: lost.attempt.version, resolution: 'NOT_ISSUED', reasonCode: 'OTHER',
            note: 'The other invoices for this amount are other orders.', commandId: command(),
        });
        expect(reconciled.attempt.state).toBe('RESOLVED_NOT_ISSUED');
        expect((await detail(lost.intent.id)).can.issue).toBe(false);
        expect(await refusal(issue(lost.intent.id))).toMatchObject({
            status: 409, reason: BLOCKED, erpInvoice: { documentNumber: told.documentNumber, issueDay: '2026-02-12' },
        });

        expect(await applyCrmInvoiceIssued({ ...told, voidedAt: VOIDED_AT })).toBe('CLEARED');
        expect(await applyCrmInvoiceIssued({ ...told, voidedAt: VOIDED_AT })).toBe('ALREADY_APPLIED');
        const cleared = await detail(lost.intent.id);
        expect(cleared.erpInvoices).toEqual([expect.objectContaining({ settleCode: 'ERP_VOIDED', settledByUserId: null, options: [] })]);
        expect(cleared.can).toMatchObject({ settleErpInvoice: false, issue: true });
        expect((await issue(lost.intent.id)).attempt.state).toBe('ACCEPTED');
        expect((await invoicesOf(lost.intent.id)).links).toHaveLength(1);
    });

    it('ERP’s invoice stands: the entry takes it, once, and is issued by nobody else', async () => {
        const { id, told, intent } = await refusedWithErp();
        const { inBook } = await invoicesOf(id);
        expect((await detail(id)).erpInvoices[0].options).toEqual(['ERP_INVOICE_STANDS', 'OTHER']);
        expect(await refusal(settle(id, 'LINKED_INVOICE_STANDS'))).toMatchObject({ refusal: 'NO_OTHER_INVOICE' });
        const input = {
            noticeId: (await detail(id)).erpInvoices[0].id, settleCode: 'ERP_INVOICE_STANDS', expectedVersion: intent.version, commandId: command(),
        };
        const done = await settleCrmInvoiceErpNotice(finance, id, input);
        expect(done).toMatchObject({ outcome: 'LINKED', replayed: false, intent: { status: 'LINKED', issuer: 'CONNECTION' }, erpInvoice: { settleCode: 'ERP_INVOICE_STANDS', settledByUserId: w.user.finance } });
        expect(await settleCrmInvoiceErpNotice(finance, id, input)).toMatchObject({ outcome: 'LINKED', replayed: true, erpInvoice: { id: input.noticeId } });
        expect(await refusal(settleCrmInvoiceErpNotice(finance, id, { ...input, settleCode: 'OTHER', note: 'Another story.' }))).toMatchObject({ reason: 'CRM_INVOICE_INTENT_COMMAND_REUSED' });
        expect(await refusal(settleCrmInvoiceErpNotice(finance, id, { ...input, commandId: command() }))).toMatchObject({ reason: 'CRM_INVOICE_ERP_NOTICE_SETTLED' });

        expect(await invoicesOf(id)).toEqual({ accepted: 0, inBook, links: [{ linkSource: 'ERP', externalReference: told.documentNumber }] });
        expect((await detail(id)).can).toMatchObject({ issue: false, settleErpInvoice: false });
        expect((await refusal(issue(id))).status).toBe(409);
        // ERP's void now reaches the invoice the entry has.
        expect(await applyCrmInvoiceIssued(told)).toBe('ALREADY_APPLIED');
        expect(await applyCrmInvoiceIssued({ ...told, voidedAt: VOIDED_AT })).toBe('VOIDED');
        expect(await prisma.auditLog.count({ where: { tenantId: w.tenantId, entityId: id, action: 'CRM_INVOICE_ERP_NOTICE_SETTLED' } })).toBe(1);
    });

    it('another reason: written down and sealed, and only then can the entry be tried again', async () => {
        const { id, told } = await refusedWithErp();
        expect(await refusal(settle(id, 'OTHER', { note: '  ' }))).toMatchObject({ status: 400, reason: 'CRM_INVOICE_ERP_SETTLE_NOTE_REQUIRED' });
        expect(await refusal(settle(id, 'ERP_VOIDED'))).toMatchObject({ status: 400, reason: 'CRM_INVOICE_ERP_SETTLE_CODE' });
        expect(await refusal(settle(id, 'OTHER', { expectedVersion: 99 }))).toMatchObject({ status: 409, reason: 'CRM_STALE_VERSION' });
        expect(await settle(id, 'OTHER')).toMatchObject({ outcome: 'SETTLED', intent: { status: 'ISSUING' } });
        const [notice] = await prisma.$queryRawUnsafe<Array<{ settleNote: string }>>('SELECT "settleNote" FROM "CrmInvoiceErpNotice" WHERE "intentId" = $1', id);
        expect(notice.settleNote).toMatch(/^v[12]:/);
        expect((await detail(id)).erpInvoices[0].note).toBe('ERP’s was a proforma sent by mistake.');
        expect((await detail(id, seller)).erpInvoices[0].note).toBeNull();
        expect((await issue(id)).attempt.state).toBe('ACCEPTED');
        // Its void later has nothing left to settle.
        expect(await applyCrmInvoiceIssued({ ...told, voidedAt: VOIDED_AT })).toBe('ALREADY_APPLIED');
    });

    it('the same answer again adds nothing, one told differently is refused, and two documents block until both are settled', async () => {
        const { id, told, intent } = await refusedWithErp();
        expect(await applyCrmInvoiceIssued(told)).toBe('ALREADY_APPLIED');
        expect(await applyCrmInvoiceIssued(answer(intent, { documentId: told.documentId, documentNumber: '9999999999' }))).toBe('CONTENT_DIFFERS');
        expect((await detail(id)).erpInvoices).toHaveLength(1);

        const second = answer(intent, { grossMinor: 5 });
        expect(await applyCrmInvoiceIssued(second)).toBe('NOT_APPLIED');
        expect((await detail(id)).erpInvoices.map((i) => [i.documentNumber, i.sameFigures])).toEqual([[second.documentNumber, false], [told.documentNumber, true]]);
        expect(await applyCrmInvoiceIssued({ ...told, voidedAt: VOIDED_AT })).toBe('CLEARED');
        expect(await refusal(issue(id))).toMatchObject({ reason: BLOCKED, erpInvoice: { documentNumber: second.documentNumber } });
        // Not this entry's figures, so it can never be this entry's invoice.
        expect(await refusal(settle(id, 'ERP_INVOICE_STANDS'))).toMatchObject({ refusal: 'FIGURES_DIFFER' });
        await settle(id, 'OTHER');
        expect((await issue(id)).attempt.state).toBe('ACCEPTED');
    });

    it('at once: settling beside issuing, two settlings, and ERP’s answer beside issuing never let a second invoice out', async () => {
        const { id, intent } = await refusedWithErp();
        const before = await invoicesOf(id);
        // Issuing is refused whichever comes first: blocked, or the entry has ERP's invoice by then.
        const [settled, ...rest] = await Promise.allSettled([
            settle(id, 'ERP_INVOICE_STANDS'), issue(id, intent.version), issue(id, intent.version),
        ]);
        expect([settled.status, ...rest.map((r) => r.status)]).toEqual(['fulfilled', 'rejected', 'rejected']);
        expect(await invoicesOf(id)).toMatchObject({ accepted: 0, inBook: before.inBook, links: [{ linkSource: 'ERP' }] });

        const twice = await refusedWithErp();
        const both = await Promise.allSettled([settle(twice.id, 'ERP_INVOICE_STANDS'), settle(twice.id, 'OTHER')]);
        expect(both.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);

        for (let round = 0; round < 3; round++) {
            const entry = await w.queued();
            const told = answer(entry);
            const [erp, issued] = await Promise.allSettled([applyCrmInvoiceIssued(told), issue(entry.id, entry.version)]);
            expect(erp.status).toBe('fulfilled');
            const d = await detail(entry.id);
            // Either ERP came first and nothing was issued, or ERP's invoice is named to finance beside the other.
            const named = d.erpInvoices.some((i) => i.settledAt === null) || d.links.some((l) => l.linkSource === 'ERP' && l.state === 'IN_REVIEW');
            expect({ issued: issued.status === 'fulfilled', named }).toEqual(
                issued.status === 'fulfilled' ? { issued: true, named: true } : { issued: false, named: false },
            );
            expect((await invoicesOf(entry.id)).links).toHaveLength(1);
        }
    });
});

describe('an entry that is held or in review', () => {
    it('held because ERP’s figures differ: it is not released, handed off or typed over until ERP’s invoice is settled', async () => {
        for (const how of ['OTHER', 'VOID'] as const) {
            const entry = await w.queued();
            const told = answer(entry, { grossMinor: 120 });
            expect(await applyCrmInvoiceIssued(told)).toBe('HELD');
            const held = await detail(entry.id);
            expect(held).toMatchObject({ intent: { status: 'HELD', holdReasonCode: 'ERP_FIGURES_DIFFER' }, can: { release: false, settleErpInvoice: true } });
            expect(held.erpInvoices).toEqual([expect.objectContaining({ sameFigures: false, grossMinor: 120, options: ['OTHER'] })]);
            const release = (version: number) => releaseCrmInvoiceIntent(finance, entry.id, { expectedVersion: version, commandId: command() });
            expect(await refusal(release(held.intent.version))).toMatchObject({ reason: BLOCKED });
            expect((await previewCrmInvoiceHandoff(finance, { intentIds: [entry.id] })).rows[0]).toMatchObject({ outcome: 'EXCLUDED', exclusion: { code: 'HELD' } });

            if (how === 'OTHER') await settle(entry.id, 'OTHER');
            else expect(await applyCrmInvoiceIssued({ ...told, voidedAt: VOIDED_AT })).toBe('CLEARED');
            const free = await detail(entry.id);
            expect(free).toMatchObject({ intent: { status: 'HELD', version: held.intent.version }, can: { release: true } });
            await release(free.intent.version);
            expect((await previewCrmInvoiceHandoff(finance, { intentIds: [entry.id] })).rows[0]).toMatchObject({ outcome: 'INCLUDED' });
        }
    });

    it('in review: the review is decided first, no other number is typed, and the entry’s own invoice may stand', async () => {
        const entry = await w.linked();
        await w.typeReference(entry);
        const told = answer(entry);
        expect(await applyCrmInvoiceIssued(told)).toBe('NOT_APPLIED');
        const waiting = await detail(entry.id);
        expect(waiting.erpInvoices[0].options).toEqual(['OTHER']);
        expect(await refusal(settle(entry.id, 'LINKED_INVOICE_STANDS'))).toMatchObject({ refusal: 'REVIEW_OPEN' });
        const link = waiting.links.find((l) => l.state === 'IN_REVIEW')!;
        await decideCrmInvoiceReview(finance, entry.id, { linkId: link.id, decision: 'DISMISS', reasonCode: 'ENTERED_IN_ERROR', expectedVersion: waiting.intent.version, commandId: command() });

        const linked = await detail(entry.id);
        expect(linked).toMatchObject({ intent: { status: 'LINKED' }, can: { recordReference: false } });
        expect(await refusal(recordCrmInvoiceReference(finance, entry.id, {
            externalIssuer: 'Manual books', externalReference: 'INV-third', sourceTimestamp: '2026-02-12T00:00:00.000Z', expectedVersion: linked.intent.version, commandId: command(),
        }))).toMatchObject({ reason: BLOCKED });
        expect(linked.erpInvoices[0].options).toEqual(['ERP_INVOICE_STANDS', 'LINKED_INVOICE_STANDS', 'OTHER']);
        expect(await settle(entry.id, 'LINKED_INVOICE_STANDS')).toMatchObject({ outcome: 'SETTLED', intent: { status: 'LINKED', version: linked.intent.version } });
        expect((await detail(entry.id)).can.recordReference).toBe(true);
    });

    it('linked by hand: ERP’s invoice stands only through a review', async () => {
        const entry = await w.linked();
        await w.typeReference(entry);
        await applyCrmInvoiceIssued(answer(entry));
        const waiting = await detail(entry.id);
        await decideCrmInvoiceReview(finance, entry.id, {
            linkId: waiting.links.find((l) => l.state === 'IN_REVIEW')!.id, decision: 'DISMISS', reasonCode: 'ENTERED_IN_ERROR', expectedVersion: waiting.intent.version, commandId: command(),
        });
        expect(await settle(entry.id, 'ERP_INVOICE_STANDS')).toMatchObject({ outcome: 'IN_REVIEW', intent: { status: 'IN_REVIEW' } });
        const review = (await detail(entry.id)).links.find((l) => l.state === 'IN_REVIEW')!;
        expect(review).toMatchObject({ linkSource: 'ERP', reviewReasonCode: 'ISSUED_BY_ERP' });
    });
});

describe('ERP voids an invoice that waits in review', () => {
    const decide = async (id: string, linkId: string, decision: 'CONFIRM' | 'DISMISS') => decideCrmInvoiceReview(finance, id, {
        linkId, decision, reasonCode: decision === 'CONFIRM' ? 'ERP_INVOICE_STANDS' : 'DUPLICATE', expectedVersion: (await detail(id)).intent.version, commandId: command(),
    });
    const inReview = async (id: string) => (await detail(id)).links.find((l) => l.state === 'IN_REVIEW')!;

    it('the entry says so, it is never confirmed, and dismissing it gives the entry back', async () => {
        for (const start of [await w.handedOff(), await w.linked()]) {
            const told = answer(start);
            expect(await applyCrmInvoiceIssued(told)).toBe('IN_REVIEW');
            expect((await detail(start.id)).reviewVoidedInErp).toBe(false);
            const link = await inReview(start.id);
            expect(await applyCrmInvoiceIssued({ ...told, voidedAt: VOIDED_AT })).toBe('VOIDED');
            expect(await applyCrmInvoiceIssued({ ...told, voidedAt: VOIDED_AT })).toBe('ALREADY_APPLIED');
            expect(await detail(start.id)).toMatchObject({ intent: { status: 'IN_REVIEW' }, reviewVoidedInErp: true, can: { decideReview: true } });
            expect(await refusal(decide(start.id, link.id, 'CONFIRM'))).toMatchObject({ status: 409, reason: 'CRM_INVOICE_REVIEW_VOIDED' });
            await expect(prisma.crmInvoiceLink.update({ where: { id: link.id }, data: { state: 'EFFECTIVE' } })).rejects.toThrow('CRM_INVOICE_LINK_VOIDED');
            await decide(start.id, link.id, 'DISMISS');
            const after = await detail(start.id);
            expect(after).toMatchObject({ intent: { status: start.status }, reviewVoidedInErp: false });
            // Its void says nothing about the invoice the entry has.
            expect(after.status.dimensions.void.state).toBe('NOT_VOID');
        }
    });

    it('also one finance chose from beside the entry, and a confirm beside the void never keeps it', async () => {
        const entry = await w.linked();
        await w.typeReference(entry);
        const told = answer(entry);
        await applyCrmInvoiceIssued(told);
        await decideCrmInvoiceReview(finance, entry.id, {
            linkId: (await inReview(entry.id)).id, decision: 'DISMISS', reasonCode: 'ENTERED_IN_ERROR', expectedVersion: (await detail(entry.id)).intent.version, commandId: command(),
        });
        await settle(entry.id, 'ERP_INVOICE_STANDS');
        const link = await inReview(entry.id);
        await Promise.allSettled([decide(entry.id, link.id, 'CONFIRM'), applyCrmInvoiceIssued({ ...told, voidedAt: VOIDED_AT })]);
        const after = await detail(entry.id);
        // Whichever came first, the void is on record: on the entry's invoice, or on the one that can only be dismissed.
        expect(after.intent.status === 'LINKED' ? after.status.dimensions.void.state === 'VOID' : after.reviewVoidedInErp).toBe(true);
    });

    it('the entry’s own ERP invoice, while another waits', async () => {
        const entry = await w.queued();
        const first = answer(entry);
        expect(await applyCrmInvoiceIssued(first)).toBe('LINKED');
        const second = answer(entry);
        expect(await applyCrmInvoiceIssued(second)).toBe('IN_REVIEW');
        expect(await applyCrmInvoiceIssued({ ...first, voidedAt: VOIDED_AT })).toBe('VOIDED');
        expect((await detail(entry.id)).reviewVoidedInErp).toBe(false);
        await decide(entry.id, (await inReview(entry.id)).id, 'CONFIRM');
        const after = await detail(entry.id);
        expect(after.links.find((l) => l.state === 'EFFECTIVE')?.externalReference).toBe(second.documentNumber);
        expect(after.status.dimensions.void.state).toBe('NOT_VOID');
    });

    it('the database takes such a fact from ERP’s void alone', async () => {
        const entry = await w.handedOff();
        await applyCrmInvoiceIssued(answer(entry));
        const link = await inReview(entry.id);
        await expect(prisma.crmInvoiceStatusFact.create({ data: {
            tenantId: w.tenantId, intentId: entry.id, linkId: link.id, factKind: 'VOIDED', factCode: 'CANCELLED_IN_BOOK', occurredAt: new Date(),
            recordedByUserId: w.user.finance, commandId: command(), commandFingerprint: 'a'.repeat(64),
        } })).rejects.toThrow('CRM_INVOICE_FACT_INTENT');
    });
});

describe('while CRM is held after a restore', () => {
    let h: CrmFinanceWorkspace;
    let reviewer: RequestContext;
    beforeAll(async () => {
        h = await openCrmFinanceWorkspace(prisma, 'erpalso-h');
        process.env.MODULE_PREVIEW_CRM_TENANTS = `${process.env.MODULE_PREVIEW_CRM_TENANTS},${w.tenantId},${other.tenantId}`;
        reviewer = await h.financeCtx();
    });
    afterAll(async () => {
        await prisma.$transaction(async (tx) => {
            await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
            await tx.moduleDispatchHold.deleteMany({ where: { tenantId: h.tenantId } });
        });
        await h.cleanup();
    });

    /** An entry the book refused, then issued; the restore took the second attempt away. */
    async function lostAttempt() {
        const { id: book } = await h.issuingConnection();
        const { intent } = await h.issued({ status: { createInvoice: 422 } });
        const before = await prisma.crmInvoiceIntent.findUniqueOrThrow({ where: { id: intent.id }, select: { status: true, version: true } });
        const done = await issueCrmInvoiceIntent(reviewer, intent.id, { connectionId: book, expectedVersion: before.version, commandId: command() });
        expect(done.attempt.state).toBe('ACCEPTED');
        await prisma.$transaction(async (tx) => {
            await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
            await tx.crmInvoiceLink.deleteMany({ where: { intentId: intent.id } });
            await tx.crmInvoiceIntentEvent.deleteMany({ where: { intentId: intent.id, toVersion: { gt: before.version } } });
            await tx.crmInvoiceAttempt.deleteMany({ where: { id: done.attempt.id } });
            await tx.crmInvoiceIntent.update({ where: { id: intent.id }, data: before });
        });
        return { id: intent.id, intent, book, invoiceId: done.attempt.providerInvoiceId! };
    }

    it('ERP’s invoice cannot stand, the lost attempt is recorded beside it, and the hold can then pass', async () => {
        const restoredFromAt = new Date();
        const lost = await lostAttempt();
        const free = await lostAttempt();
        for (const e of [lost, free]) expect(await applyCrmInvoiceIssued(erpAnswer({ ...e.intent, tenantId: h.tenantId }))).toBe('NOT_APPLIED');
        expect((await detail(lost.id, reviewer)).erpInvoices[0].options).toEqual(['ERP_INVOICE_STANDS', 'OTHER']);
        await placeCrmRestoreHold({ tenantSlug: h.tenantId, restoredFromAt, manifest: { contract: 'crm-restore-manifest/1' } });

        expect((await detail(lost.id, reviewer)).erpInvoices[0].options).toEqual(['OTHER']);
        expect(await refusal(settle(lost.id, 'ERP_INVOICE_STANDS', {}, reviewer, reviewer))).toMatchObject({ status: 409, reason: 'CRM_INVOICE_ERP_SETTLE_REFUSED', refusal: 'RESTORE_HELD' });
        // Another reason leaves the entry as it is, so its attempt can be recorded too.
        expect(await settle(free.id, 'OTHER', {}, reviewer, reviewer)).toMatchObject({ outcome: 'SETTLED', intent: { status: 'ISSUING' } });

        const providerRecords = async () => (await runCrmRestoreChecks(reviewer)).hold!.lastChecks!.find((c) => c.kind === 'PROVIDER_RECORDS')!;
        expect(await providerRecords()).toMatchObject({ passed: false, codes: ['BOOK_TAG_UNRECORDED'] });
        expect((await listCrmLostBookInvoices(reviewer)).invoices).toHaveLength(2);
        for (const e of [lost, free]) {
            await recoverCrmLostBookInvoice(reviewer, {
                connectionId: e.book, intentId: e.id, expectedVersion: (await detail(e.id, reviewer)).intent.version, externalReference: e.invoiceId, commandId: command(),
            });
        }
        expect(await providerRecords()).toMatchObject({ passed: true });

        const recovered = await detail(lost.id, reviewer);
        expect(recovered).toMatchObject({ intent: { status: 'LINKED' }, can: { settleErpInvoice: true } });
        expect(recovered.erpInvoices[0].options).toEqual(['LINKED_INVOICE_STANDS', 'OTHER']);
        expect(await settle(lost.id, 'LINKED_INVOICE_STANDS', {}, reviewer, reviewer)).toMatchObject({ outcome: 'SETTLED', intent: { status: 'LINKED' } });
        expect(await prisma.crmInvoiceLink.count({ where: { intentId: lost.id, state: 'EFFECTIVE' } })).toBe(1);
    });
});

describe('who reads it, and who settles it', () => {
    it('the evidence chain names it at once, says to settle it, and drops it once settled', async () => {
        const { id, told } = await refusedWithErp();
        const held = await w.queued();
        await applyCrmInvoiceIssued(answer(held, { grossMinor: 120 }));
        const gapsOf = async (intentId: string, days = 0) => {
            const v = await getCrmInvoiceEvidenceChain(finance, { now: new Date(Date.now() + days * 86_400_000) });
            if (v.status !== 'COMPLETE') throw new Error(v.status);
            return v.gaps.filter((g) => g.intentId === intentId).map((g) => [g.code, g.next, g.erpInvoices.map((i) => i.documentNumber)]);
        };
        expect(await gapsOf(id)).toEqual([['ERP_ALSO_ISSUED', 'SETTLE_ERP_INVOICE', [told.documentNumber]]]);
        expect(await gapsOf(held.id)).toEqual([['ERP_ALSO_ISSUED', 'SETTLE_ERP_INVOICE', [expect.any(String)]]]);
        // Two weeks on it is also an attempt nobody repeated, and still settled first.
        expect(await gapsOf(id, 15)).toEqual([
            ['ERP_ALSO_ISSUED', 'SETTLE_ERP_INVOICE', [told.documentNumber]], ['ISSUING_NO_INVOICE', 'SETTLE_ERP_INVOICE', []],
        ]);
        await settle(id, 'OTHER');
        await settle(held.id, 'OTHER');
        expect([await gapsOf(id), await gapsOf(held.id)]).toEqual([[], []]);
        expect(await gapsOf(id, 15)).toEqual([['ISSUING_NO_INVOICE', 'ISSUE_AGAIN', []]]);
    });

    it('a seller reads the number and day, never an amount or a comparison, and settles nothing', async () => {
        const { id, told } = await refusedWithErp();
        const seen = await detail(id, seller);
        expect(seen.erpInvoices).toEqual([expect.objectContaining({
            documentNumber: told.documentNumber, issueDay: '2026-02-12', currency: null, grossMinor: null, sameFigures: null, note: null, options: [],
        })]);
        expect(seen.can.settleErpInvoice).toBe(false);
        expect((await refusal(settle(id, 'OTHER', {}, seller))).status).toBe(403);
        expect((await detail(id)).erpInvoices[0].settledAt).toBeNull();
    });

    it('another workspace neither reads it, settles it, nor is told of it', async () => {
        const { id, told } = await refusedWithErp();
        const theirs = await other.financeCtx();
        expect((await refusal(settle(id, 'OTHER', {}, theirs))).status).toBe(404);
        expect(await runInTenantContext(theirs, (db) => db.crmInvoiceErpNotice.count())).toBe(0);
        await expect(runInTenantContext(theirs, (db) => db.crmInvoiceErpNotice.create({ data: {
            tenantId: w.tenantId, intentId: id, issuerDocumentId: 'theirs', issuerBookId: 'b', documentNumber: '1', issueDay: '2026-02-12',
            currency: 'EUR', grossMinor: 1, contentDigest: 'a'.repeat(64), intentStatus: 'ISSUING',
        } }))).rejects.toThrow('CRM_INVOICE_ERP_NOTICE_INTENT');
        // An answer addressed to the other workspace names no entry there.
        expect(await applyCrmInvoiceIssued(erpAnswer({ ...(await detail(id)).intent, tenantId: other.tenantId }))).toBe('NO_INTENT');
        expect((await detail(id)).erpInvoices.map((i) => i.documentNumber)).toEqual([told.documentNumber]);
    });
});

describe('the database, and entries from before the table', () => {
    it('refuses the same steps to every writer, freezes the row, and settles it once', async () => {
        const { id } = await refusedWithErp();
        const attempt = await prisma.crmInvoiceAttempt.findFirstOrThrow({ where: { intentId: id } });
        const { id: _id, createdAt: _c, ...copy } = attempt as typeof attempt & { createdAt?: Date };
        await expect(prisma.crmInvoiceAttempt.create({ data: {
            ...copy, attemptNumber: 2, state: 'DISPATCHING', answeredAt: null, outcomeCode: null, answerStatus: null, version: 1, attemptReference: `inflect:${command()}`, commandId: command(),
        } as never })).rejects.toThrow(BLOCKED);
        const held = await w.queued();
        await applyCrmInvoiceIssued(answer(held, { grossMinor: 120 }));
        await expect(prisma.$executeRawUnsafe(
            `UPDATE "CrmInvoiceIntent" SET "status" = 'QUEUED', "holdReasonCode" = NULL, "version" = "version" + 1 WHERE "id" = $1`, held.id,
        )).rejects.toThrow(BLOCKED);

        const { id: noticeId } = await prisma.crmInvoiceErpNotice.findFirstOrThrow({ where: { intentId: id } });
        await expect(prisma.crmInvoiceErpNotice.update({ where: { id: noticeId }, data: { grossMinor: 1 } })).rejects.toThrow('CRM_INVOICE_ERP_NOTICE_FROZEN');
        await expect(runInTenantContext(finance, (db) => db.crmInvoiceErpNotice.deleteMany({ where: { id: noticeId } }))).rejects.toThrow(/permission denied/);
        await expect(prisma.crmInvoiceErpNotice.update({ where: { id: noticeId }, data: {
            settleCode: 'ERP_INVOICE_STANDS', settledAt: new Date(), settledByUserId: w.user.finance, settleCommandId: command(), settleCommandFingerprint: 'a'.repeat(64),
        } })).rejects.toThrow('CRM_INVOICE_ERP_NOTICE_LINK');
        await settle(id, 'OTHER');
        await expect(prisma.crmInvoiceErpNotice.update({ where: { id: noticeId }, data: { settledAt: new Date(0) } })).rejects.toThrow('CRM_INVOICE_ERP_NOTICE_SETTLED');
    });

    it('an entry held for ERP’s figures before the table gets its row when the same answer is delivered again, and only while that hold stands', async () => {
        const entry = await w.queued();
        const told = answer(entry, { grossMinor: 120 });
        expect(await applyCrmInvoiceIssued(told)).toBe('HELD');
        expect(await applyCrmInvoiceIssued(told)).toBe('ALREADY_APPLIED');
        const asBefore = () => prisma.crmInvoiceErpNotice.deleteMany({ where: { intentId: entry.id } });
        await asBefore();
        expect((await detail(entry.id)).can.release).toBe(true);
        expect(await applyCrmInvoiceIssued(told)).toBe('HELD');
        expect(await detail(entry.id)).toMatchObject({ erpInvoices: [{ grossMinor: 120, settledAt: null }], can: { release: false } });

        // A void needs no row, and one finance already released is not blocked again.
        await asBefore();
        expect(await applyCrmInvoiceIssued({ ...told, voidedAt: VOIDED_AT })).toBe('ALREADY_APPLIED');
        await releaseCrmInvoiceIntent(finance, entry.id, { expectedVersion: (await detail(entry.id)).intent.version, commandId: command() });
        expect(await applyCrmInvoiceIssued(told)).toBe('ALREADY_APPLIED');
        expect((await detail(entry.id)).erpInvoices).toEqual([]);
    });

    it('an answer the trail alone holds blocks nothing; told again, it is recorded', async () => {
        const record = await makeEvidenceRecord(prisma, w, 'REFUSED');
        const id = 'intentId' in record ? record.intentId : '';
        const { intent } = await detail(id);
        const told = answer(intent);
        await applyCrmInvoiceIssued(told);
        // As the build before this one left it: the audit row, and nothing else.
        await prisma.crmInvoiceErpNotice.deleteMany({ where: { intentId: id } });
        const before = await detail(id);
        expect(before.erpInvoices).toEqual([]);
        expect(before.can).toMatchObject({ issue: true, settleErpInvoice: false });
        expect(await applyCrmInvoiceIssued(told)).toBe('NOT_APPLIED');
        expect(await refusal(issue(id))).toMatchObject({ reason: BLOCKED });
        await settle(id, 'OTHER');
        expect((await issue(id)).attempt.state).toBe('ACCEPTED');
    });
});
