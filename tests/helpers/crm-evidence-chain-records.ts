/**
 * Finance records in every state the invoice evidence chain reads (roadmap F5),
 * each made through the product's own usecases in a workspace of
 * `crm-finance-workspace.ts`; only a record's age is moved afterwards. The
 * shadow run, the VM check's comparison and the side-door suite share them.
 * Fictional data only.
 */
import { randomUUID } from 'crypto';
import type { PrismaClient } from '@prisma/client';

import { moveCrmDeal } from '@/app-layer/usecases/crm/deal-moves';
import { cancelCrmSalesOrder, confirmCrmSalesOrder, createCrmSalesOrder } from '@/app-layer/usecases/crm/orders';
import { holdCrmInvoiceIntent } from '@/app-layer/usecases/crm/invoice-intents';
import { reconcileCrmInvoiceAttempt } from '@/app-layer/usecases/crm/invoice-issue';
import { applyCrmInvoiceIssued } from '@/app-layer/usecases/crm/invoice-issued';
import { recordCrmInvoiceBalanceCheck, recordCrmInvoiceFact } from '@/app-layer/usecases/crm/invoice-status';
import { command, erpAnswer, minutesAgo, type AcceptedQuote, type CrmFinanceWorkspace } from './crm-finance-workspace';

export const EVIDENCE_RECORD_KINDS = [
    'ACCEPTED', 'ACCEPTED_ORDER_DRAFT', 'ACCEPTED_ORDER_CONFIRMED', 'ACCEPTED_ORDER_CANCELLED', 'ACCEPTED_DEAL_LOST',
    'QUEUED', 'HELD', 'HANDED_OFF', 'HANDED_OFF_ALTERED', 'LINKED', 'LINKED_BALANCE', 'LINKED_FACT', 'SECOND_NUMBER',
    'ISSUED', 'UNKNOWN', 'REFUSED', 'NOT_IN_BOOK', 'ERP_ALSO_ISSUED', 'ERP_FIGURES_DIFFER', 'ERP_VOIDED',
] as const;
export type EvidenceRecordKind = (typeof EVIDENCE_RECORD_KINDS)[number];
/** The entry's id, or the accepted revision's when finance never received it. */
export type EvidenceRecord = { intentId: string } | { revisionId: string };

/** One record of `kind`; the entry's id, or the accepted revision's. */
export async function makeEvidenceRecord(prisma: PrismaClient, w: CrmFinanceWorkspace, kind: EvidenceRecordKind): Promise<EvidenceRecord> {
    const finance = await w.financeCtx();
    const seller = await w.sellerCtx();
    const orderOf = async (q: AcceptedQuote) => (await createCrmSalesOrder(seller, { revisionId: q.revisionId, createKey: command() })).order!.order;
    switch (kind) {
        case 'ACCEPTED':
            return { revisionId: (await w.accepted()).revisionId };
        case 'ACCEPTED_ORDER_DRAFT':
        case 'ACCEPTED_ORDER_CONFIRMED':
        case 'ACCEPTED_ORDER_CANCELLED': {
            const quote = await w.accepted();
            const order = await orderOf(quote);
            const step = { expectedVersion: order.version, commandId: command() };
            if (kind === 'ACCEPTED_ORDER_CONFIRMED') await confirmCrmSalesOrder(seller, order.id, { ...step, channel: 'EMAIL', confirmedAt: new Date().toISOString() });
            if (kind === 'ACCEPTED_ORDER_CANCELLED') await cancelCrmSalesOrder(seller, order.id, { ...step, reasonCode: 'CUSTOMER_REQUEST' });
            return { revisionId: quote.revisionId };
        }
        case 'ACCEPTED_DEAL_LOST': {
            const deal = await w.newDeal('Lost after all');
            const quote = await w.accepted(deal.id);
            const lost = await prisma.crmStage.findFirstOrThrow({ where: { tenantId: w.tenantId, pipelineId: deal.pipelineId, kind: 'LOST' }, select: { id: true } });
            const { version } = await prisma.crmDeal.findUniqueOrThrow({ where: { id: deal.id }, select: { version: true } });
            await moveCrmDeal(seller, deal.id, { toStageId: lost.id, expectedVersion: version, commandId: randomUUID(), lostReason: 'PRICE' });
            return { revisionId: quote.revisionId };
        }
        case 'QUEUED':
            return { intentId: (await w.queued()).id };
        case 'HELD': {
            const entry = await w.queued();
            await holdCrmInvoiceIntent(seller, entry.id, { reasonCode: 'PRICE_ERROR', expectedVersion: entry.version, commandId: command() });
            return { intentId: entry.id };
        }
        case 'HANDED_OFF':
            return { intentId: (await w.handedOff()).id };
        case 'HANDED_OFF_ALTERED': {
            const entry = await w.handedOff();
            const doc = await prisma.crmQuoteDocument.findUniqueOrThrow({ where: { id: entry.documents[0].documentId }, select: { fileRecordId: true } });
            await prisma.fileRecord.update({ where: { id: doc.fileRecordId }, data: { sha256: 'f'.repeat(64) } });
            return { intentId: entry.id };
        }
        case 'LINKED':
        case 'LINKED_BALANCE':
        case 'LINKED_FACT':
        case 'SECOND_NUMBER': {
            const entry = await w.linked();
            if (kind === 'LINKED_BALANCE') await recordCrmInvoiceBalanceCheck(finance, entry.id, { unpaid: '3900', sourceTimestamp: minutesAgo(1), commandId: command() });
            if (kind === 'LINKED_FACT') await recordCrmInvoiceFact(finance, entry.id, { kind: 'DELIVERED', code: 'EMAIL', occurredAt: minutesAgo(1), commandId: command() });
            if (kind === 'SECOND_NUMBER') await w.typeReference(entry);
            return { intentId: entry.id };
        }
        case 'ISSUED':
            return { intentId: (await w.issued()).intent.id };
        case 'UNKNOWN':
            return { intentId: (await w.issued({ afterIssue: 'DROP_REPLY' })).intent.id };
        case 'REFUSED':
            return { intentId: (await w.issued({ status: { createInvoice: 422 } })).intent.id };
        case 'ERP_ALSO_ISSUED':
        case 'ERP_VOIDED': {
            // The book refused it, and ERP issued one meanwhile.
            const { intent } = await w.issued({ status: { createInvoice: 422 } });
            const told = erpAnswer({ ...intent, tenantId: w.tenantId });
            await applyCrmInvoiceIssued(told);
            if (kind === 'ERP_VOIDED') await applyCrmInvoiceIssued({ ...told, voidedAt: new Date().toISOString() });
            return { intentId: intent.id };
        }
        case 'ERP_FIGURES_DIFFER': {
            const entry = await w.queued();
            await applyCrmInvoiceIssued(erpAnswer({ ...entry, tenantId: w.tenantId }, { grossMinor: 120 }));
            return { intentId: entry.id };
        }
        case 'NOT_IN_BOOK': {
            const lost = await w.issued({ transport: { createInvoice: 'TIMEOUT' } });
            const settled = await reconcileCrmInvoiceAttempt(finance, lost.intent.id, {
                attemptId: lost.attempt.id, expectedVersion: lost.attempt.version, resolution: 'NOT_ISSUED', reasonCode: 'OTHER', note: 'The other invoices for this amount are other orders.', commandId: command(),
            });
            if (settled.attempt.state !== 'RESOLVED_NOT_ISSUED') throw new Error(`reconciled as ${settled.attempt.state}`);
            return { intentId: lost.intent.id };
        }
    }
}

/** Move every instant the chain counts from to `at`, behind the write-once triggers. */
export async function ageEvidenceRecord(prisma: PrismaClient, record: EvidenceRecord, at: Date): Promise<void> {
    await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
        if ('revisionId' in record) {
            await tx.crmQuoteRevision.updateMany({ where: { id: record.revisionId }, data: { statusChangedAt: at } });
            return;
        }
        const { intentId } = record;
        await tx.crmInvoiceIntentEvent.updateMany({ where: { intentId }, data: { createdAt: at } });
        await tx.crmInvoiceLink.updateMany({ where: { intentId }, data: { recordedAt: at } });
        await tx.crmInvoiceErpNotice.updateMany({ where: { intentId }, data: { receivedAt: at } });
        await tx.crmInvoiceAttempt.updateMany({ where: { intentId }, data: { dispatchedAt: at } });
        await tx.crmInvoiceAttempt.updateMany({ where: { intentId, answeredAt: { not: null } }, data: { answeredAt: at } });
        await tx.crmInvoiceAttempt.updateMany({ where: { intentId, resolvedAt: { not: null } }, data: { resolvedAt: at } });
    });
}
