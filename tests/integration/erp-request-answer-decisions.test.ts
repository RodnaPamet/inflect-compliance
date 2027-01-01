/**
 * P14 — HOW ERP ANSWERS A CRM INVOICE REQUEST (Inflect Business), against the
 * real database with row-level security live.
 *
 * The answer is handed over only for an issued or voided invoice of such a
 * request, once, and stays undelivered while the queue is down.
 */
import { randomUUID } from 'crypto';
import { PrismaClient } from '@prisma/client';

const sent: Array<{ name: string; payload: Record<string, unknown> }> = [];
const queue = { up: true };
jest.mock('@/app-layer/jobs/queue', () => ({
    ...jest.requireActual('@/app-layer/jobs/queue'),
    enqueue: jest.fn(async (name: string, payload: Record<string, unknown>) => {
        if (!queue.up) throw new Error('queue unavailable');
        sent.push({ name, payload });
        return { id: name };
    }),
}));

import { deleteAuditRowsForUsers } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { openErpAreas } from '../helpers/erp-cutover-fixture';
import { ledgerWorld } from '../helpers/erp-ledger-fixture';
import { runInTenantContext } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { appendModuleEvent } from '@/app-layer/automation/module-outbox';
import { createErpBook, decideErpAccountingPolicy, draftErpAccountingPolicy } from '@/app-layer/usecases/erp/books';
import { bindErpSource, createErpIssuerRoute } from '@/app-layer/usecases/erp/routing';
import { issueErpSalesInvoice } from '@/app-layer/usecases/erp/sales-documents';
import { answerCrmInvoiceRequest, appendRequestAnswer, ERP_CRM_REQUEST_ANSWER_JOB } from '@/app-layer/usecases/erp/request-answers';
import { createErpCustomer } from '@/app-layer/usecases/erp/master-records';
import { mapErpCrmRecord } from '@/app-layer/usecases/erp/record-mappings';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);
const w = ledgerWorld(prisma, 'erpans');

let clerk: RequestContext;
let bookId = '';

const token = () => `tk${randomUUID().slice(0, 8)}`;
const cmd = () => `cmd-${randomUUID()}`;

beforeAll(async () => {
    await w.setUp();
    clerk = await w.ctxOf(w.T1, 'clerk');
    const owner = await w.ctxOf(w.T1, 'owner');
    bookId = (await createErpBook(clerk, { code: 'SALES', entityLabel: 'Synthetic Ltd', taxpayerId: '123456789', openingPeriod: '2026-02' })).id;
    const draft = await draftErpAccountingPolicy(clerk, bookId, {
        effectiveFrom: '2026-01-01', vatStatus: 'REGISTERED', documentSeries: [{ documentKind: 'INVOICE', prefix: '', nextNumber: 1 }],
    });
    await decideErpAccountingPolicy(owner, draft.id, { decision: 'APPROVE', contentHash: draft.contentHash });
    await openErpAreas(prisma, { tenantId: w.T1, bookId: bookId, ownerUserId: w.user.owner, controllerUserId: w.user.controller });
    await createErpIssuerRoute(owner, bookId, { issuer: 'NATIVE_ERP', effectiveFrom: '2026-01-01' });
});

afterEach(() => {
    queue.up = true;
});

afterAll(async () => {
    await w.tearDown([
        (q) => prisma.moduleOutboxEvent.deleteMany(q),
        (q) => prisma.erpSalesDocument.deleteMany(q),
        (q) => prisma.erpCrmMapping.deleteMany(q),
        (q) => prisma.erpRoutedSource.deleteMany(q),
        (q) => prisma.erpIssuerRoute.deleteMany(q),
        (q) => prisma.erpCustomer.deleteMany(q),
    ]);
    const systemUsers = w.tenants.map((t) => `sys_${t}`);
    await deleteAuditRowsForUsers(prisma, systemUsers);
    await prisma.user.deleteMany({ where: { id: { in: systemUsers } } });
    await prisma.$disconnect();
});

describe('the answer to a CRM invoice request', () => {
    /** An invoice ERP issued for a source of this kind. */
    async function issued(sourceKind: 'CRM_INVOICE_REQUEST' | 'NATIVE_ORDER') {
        const customerId = (await createErpCustomer(clerk, { legalName: token(), countryCode: 'BG' })).id;
        const crm = sourceKind === 'CRM_INVOICE_REQUEST';
        const crmAccountId = `crm-${token()}`;
        if (crm) await mapErpCrmRecord(clerk, { commandId: cmd(), crmEntity: 'CRM_ACCOUNT', crmRecordId: crmAccountId, erpRecordId: customerId });
        const lines = [{ label: 'Service', netMinor: 10000, vatRateBp: 2000 }];
        const sourceRef = `ref-${token()}`;
        const { id: routedSourceId } = await bindErpSource(clerk, {
            bookId, eventId: `evt-${randomUUID()}`, sourceKind, sourceRef, sourceRevision: 3,
            contractVersion: crm ? 'crm-invoice-request/1' : 'erp-source/1', documentDay: '2026-02-10', currency: 'EUR', lines,
        });
        const document = await issueErpSalesInvoice(clerk, {
            commandId: cmd(), routedSourceId, lines, customerId, issueDay: '2026-02-12', dueDay: '2026-03-12', paymentChannel: 'BANK_TRANSFER',
            ...(crm ? { crmAccountId } : {}),
        });
        expect(document.status).toBe('ISSUED');
        return { document, sourceRef };
    }

    /** Publishes one event, as the dispatcher leaves it, and names it as the job is told. */
    async function published(eventId: string) {
        const e = await prisma.moduleOutboxEvent.update({ where: { id: eventId }, data: { publishedAt: new Date() } });
        return { tenantId: e.tenantId, outboxEventId: e.id, entityType: e.entityType, entityId: e.entityId, policyRevision: e.policyRevision };
    }

    const eventsOf = (entityId: string) => prisma.moduleOutboxEvent.findMany({ where: { tenantId: w.T1, entityId }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
    const consumedAt = async (id: string) => (await prisma.moduleOutboxEvent.findUniqueOrThrow({ where: { id } })).consumedAt;
    /** ERP's own event about a document, whatever the document is. */
    const eventAbout = (entityId: string) => runInTenantContext(clerk, (db) => appendModuleEvent(db, clerk, {
        owner: 'ERP', jobName: ERP_CRM_REQUEST_ANSWER_JOB, entityType: 'ErpSalesDocument', entityId,
    }));

    it('is owed only by an issued or voided invoice of a request', async () => {
        const about = (over: Partial<{ kind: string; status: string }> = {}) => ({ id: `doc-${token()}`, kind: 'INVOICE', status: 'ISSUED', ...over });
        const owed = [about(), about({ status: 'VOIDED' })];
        const none = [about({ status: 'HELD' }), about({ kind: 'CREDIT_NOTE' })];
        const native = [about(), about()];
        await runInTenantContext(clerk, async (db) => {
            for (const d of [...owed, ...none]) await appendRequestAnswer(db, clerk, d, 'CRM_INVOICE_REQUEST');
            await appendRequestAnswer(db, clerk, native[0], 'NATIVE_ORDER');
            await appendRequestAnswer(db, clerk, native[1], null);
        });
        for (const d of owed) expect(await eventsOf(d.id)).toHaveLength(1);
        for (const d of [...none, ...native]) expect(await eventsOf(d.id)).toEqual([]);
    });

    it('is handed over once, naming the request and the document; before it is published there is nothing to hand', async () => {
        const { document, sourceRef } = await issued('CRM_INVOICE_REQUEST');
        const [event] = await eventsOf(document.id);
        const from = sent.length;
        const told = { tenantId: w.T1, outboxEventId: event.id, entityType: event.entityType, entityId: event.entityId, policyRevision: event.policyRevision };
        expect(await answerCrmInvoiceRequest(told)).toBe('ALREADY_CONSUMED');
        const payload = await published(event.id);
        // Another workspace told of this event finds none of its own.
        expect(await answerCrmInvoiceRequest({ ...payload, tenantId: w.T2 })).toBe('ALREADY_CONSUMED');
        expect(sent).toHaveLength(from);
        expect(await consumedAt(event.id)).toBeNull();

        expect(await answerCrmInvoiceRequest(payload)).toBe('ANSWERED');
        expect(await answerCrmInvoiceRequest(payload)).toBe('ALREADY_CONSUMED');
        expect(sent.slice(from)).toEqual([{ name: 'crm-invoice-issued', payload: expect.objectContaining({
            tenantId: w.T1, requestRef: sourceRef, requestRevision: 3, documentId: document.id, documentNumber: document.documentNumber,
            issueDay: '2026-02-12', currency: 'EUR', grossMinor: 12000, voidedAt: null,
        }) }]);
    });

    it('stays undelivered while the queue is down, and the retry hands over the same answer', async () => {
        const { document } = await issued('CRM_INVOICE_REQUEST');
        const payload = await published((await eventsOf(document.id))[0].id);
        const from = sent.length;
        queue.up = false;
        await expect(answerCrmInvoiceRequest(payload)).rejects.toThrow('queue unavailable');
        expect(await consumedAt(payload.outboxEventId)).toBeNull();
        queue.up = true;
        expect(await answerCrmInvoiceRequest(payload)).toBe('ANSWERED');
        expect(sent.slice(from).map((s) => s.payload.documentId)).toEqual([document.id]);
    });

    it('hands nothing over for a sale of ERP’s own, a document that is not there, or a record of another kind', async () => {
        const native = (await issued('NATIVE_ORDER')).document;
        expect(await eventsOf(native.id)).toEqual([]);
        const request = (await issued('CRM_INVOICE_REQUEST')).document;
        const [requestEvent] = await eventsOf(request.id);
        const from = sent.length;
        const payloads = [
            await published((await eventAbout(native.id)).id),
            await published((await eventAbout('no-such-document')).id),
            { ...(await published(requestEvent.id)), entityType: 'ErpSupplierBill' },
        ];
        for (const payload of payloads) {
            expect(await answerCrmInvoiceRequest(payload)).toBe('NOT_AN_ANSWER');
            // Spent, so the dispatcher does not bring it back.
            expect(await consumedAt(payload.outboxEventId)).not.toBeNull();
        }
        expect(sent).toHaveLength(from);
    });
});
