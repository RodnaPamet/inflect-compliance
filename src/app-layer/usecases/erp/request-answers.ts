/**
 * ERP answers a CRM invoice request (Inflect Business; D8, D16).
 *
 * Issuing (or voiding) the invoice of a routed `CRM_INVOICE_REQUEST` appends
 * one ERP event in the same transaction (`appendRequestAnswer`). ERP's own job
 * then reads the document as it stands and hands CRM a copy of its reference
 * in CRM's published contract, `crm-invoice-issued/1`.
 *
 * ERP does not ask whether the workspace holds CRM, and nothing here can fail
 * an issue: the event is ERP's, the job runs afterwards, and the job runner
 * leaves CRM's job unrun where CRM is not held.
 */
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { runInTenantContext } from '@/lib/db-context';
import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { appendModuleEvent, consumeModuleEventInTx, type ModuleEventJobPayload } from '@/app-layer/automation/module-outbox';
import { enqueue } from '@/app-layer/jobs/queue';
import { dateAsDay } from '@/lib/erp/books';
import {
    CRM_INVOICE_ISSUED_CONTRACT,
    CRM_INVOICE_ISSUED_JOB,
    crmInvoiceIssuedDigest,
    type CrmInvoiceIssued,
} from '@/lib/modules/crm/contract/invoice-issued';

export const ERP_CRM_REQUEST_ANSWER_JOB = 'erp-crm-request-answer';

export type ErpRequestAnswerOutcome =
    /** Already answered, not published, held back, or not this workspace's. */
    | 'ALREADY_CONSUMED'
    /** The event names something other than an issued invoice of a CRM request. */
    | 'NOT_AN_ANSWER'
    /** The answer was handed to CRM's job. */
    | 'ANSWERED';

/** Record, in the transaction that issued or voided it, that the invoice answers a CRM request. Any other document appends nothing. */
export async function appendRequestAnswer(
    db: PrismaTx,
    ctx: RequestContext,
    document: { id: string; kind: string; status: string },
    sourceKind: string | null | undefined,
): Promise<void> {
    if (sourceKind !== 'CRM_INVOICE_REQUEST' || document.kind !== 'INVOICE' || document.status === 'HELD') return;
    await appendModuleEvent(db, ctx, {
        owner: 'ERP',
        jobName: ERP_CRM_REQUEST_ANSWER_JOB,
        entityType: 'ErpSalesDocument',
        entityId: document.id,
    });
}

/** Hand CRM the invoice one published event names. A retry hands over the same answer, which CRM applies once. */
export async function answerCrmInvoiceRequest(payload: ModuleEventJobPayload): Promise<ErpRequestAnswerOutcome> {
    const ctx = await buildTenantSystemJobContext({
        tenantId: payload.tenantId,
        job: ERP_CRM_REQUEST_ANSWER_JOB,
        discriminator: payload.outboxEventId,
    });
    return runInTenantContext(ctx, async (db) => {
        if (!(await consumeModuleEventInTx(db, ctx, payload.outboxEventId))) return 'ALREADY_CONSUMED';
        const document = payload.entityType !== 'ErpSalesDocument' ? null : await db.erpSalesDocument.findFirst({
            where: { tenantId: ctx.tenantId, id: payload.entityId, kind: 'INVOICE', status: { in: ['ISSUED', 'VOIDED'] } },
            select: {
                id: true, bookId: true, documentNumber: true, issueDay: true, currency: true, grossMinor: true, voidedAt: true,
                routedSource: { select: { sourceKind: true, sourceRef: true, sourceRevision: true } },
            },
        });
        const request = document?.routedSource;
        if (!document?.documentNumber || request?.sourceKind !== 'CRM_INVOICE_REQUEST') return 'NOT_AN_ANSWER';
        const content = {
            contractVersion: CRM_INVOICE_ISSUED_CONTRACT,
            tenantId: ctx.tenantId,
            requestRef: request.sourceRef,
            requestRevision: request.sourceRevision,
            documentId: document.id,
            bookId: document.bookId,
            documentNumber: document.documentNumber,
            issueDay: dateAsDay(document.issueDay),
            currency: document.currency,
            grossMinor: document.grossMinor,
        } as const;
        const message: CrmInvoiceIssued = {
            ...content,
            contentDigest: crmInvoiceIssuedDigest(content),
            voidedAt: document.voidedAt ? document.voidedAt.toISOString() : null,
        };
        // Inside the transaction: a queue that refuses it leaves the event
        // unconsumed, and the retry hands over the same answer again. No job id:
        // CRM applies an answer once by the document it names.
        await enqueue(CRM_INVOICE_ISSUED_JOB, message);
        return 'ANSWERED';
    });
}
