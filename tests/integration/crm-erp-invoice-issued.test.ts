/**
 * ERP ANSWERS A CRM INVOICE REQUEST (Inflect Business; D8, D16), against the
 * real database with row-level security live, through the real outbox
 * dispatcher and the real job registry. Only the queue is a list.
 *
 * What it carries: the invoice ERP issues for a request marks CRM's finance
 * entry once, with ERP as issuer and the document's number and day; the same
 * answer again, two at once, or one told differently, change nothing; a void
 * reaches the linked invoice, also when it is the first answer to arrive; an
 * entry already handed off or linked is never overwritten but waits for
 * finance; other figures hold the entry; a workspace that switched CRM off,
 * an ERP-only one, a CRM-only one and another workspace are left alone, and
 * ERP's issue succeeds in each; and the database refuses the shortcuts.
 */
import { randomUUID } from 'crypto';
import { PrismaClient, Role } from '@prisma/client';

const sent: Array<{ name: string; payload: Record<string, unknown> }> = [];
jest.mock('@/app-layer/jobs/queue', () => ({
    ...jest.requireActual('@/app-layer/jobs/queue'),
    enqueue: jest.fn(async (name: string, payload: Record<string, unknown>) => {
        sent.push({ name, payload });
        return { id: name };
    }),
}));

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers } from '../helpers/audit-cleanup';
import { previewAndCommitHandoff } from '../helpers/crm-invoice-handoff';
import { reasonOf } from '../helpers/erp-ledger-fixture';
import { openErpAreas } from '../helpers/erp-cutover-fixture';
import { hashForLookup } from '@/lib/security/encryption';
import { resolveTenantContext } from '@/lib/tenant-context';
import type { RequestContext } from '@/app-layer/types';
import type { ModuleEventJobPayload } from '@/app-layer/automation/module-outbox';
import { executorRegistry } from '@/app-layer/jobs/executor-registry';
import { dispatchModuleOutbox } from '@/app-layer/jobs/module-outbox-dispatch';
import { crmInvoiceIssuedDigest, type CrmInvoiceIssued } from '@/lib/modules/crm/contract/invoice-issued';
import { createCrmAccount } from '@/app-layer/usecases/crm/accounts';
import { createCrmDeal } from '@/app-layer/usecases/crm/deals';
import { createCrmProduct } from '@/app-layer/usecases/crm/products';
import { getCrmQuoteSettings, updateCrmQuoteSettings } from '@/app-layer/usecases/crm/quote-settings';
import { createCrmQuote } from '@/app-layer/usecases/crm/quotes';
import { decideCrmQuoteRevision } from '@/app-layer/usecases/crm/quote-decisions';
import { getCrmInvoiceIntent, holdCrmInvoiceIntent, offerCrmInvoiceIntents, type CrmInvoiceIntentView } from '@/app-layer/usecases/crm/invoice-intents';
import { previewCrmInvoiceHandoff } from '@/app-layer/usecases/crm/invoice-handoffs';
import { decideCrmInvoiceReview, recordCrmInvoiceReference } from '@/app-layer/usecases/crm/invoice-links';
import { CRM_INVOICE_ERP_ISSUER_NAME } from '@/app-layer/usecases/crm/invoice-erp-notices';
import { answerCrmInvoiceRequest } from '@/app-layer/usecases/erp/request-answers';
import { createErpBook, decideErpAccountingPolicy, draftErpAccountingPolicy, openErpFiscalPeriod } from '@/app-layer/usecases/erp/books';
import { bindErpSource, createErpIssuerRoute } from '@/app-layer/usecases/erp/routing';
import { createErpCustomer } from '@/app-layer/usecases/erp/master-records';
import { mapErpCrmRecord } from '@/app-layer/usecases/erp/record-mappings';
import { issueErpSalesInvoice, voidErpSalesDocument } from '@/app-layer/usecases/erp/sales-documents';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);

const SUITE = randomUUID().slice(0, 8);
/** Holds both modules. */
const BOTH = `ansr-both-${SUITE}`;
/** Another organization's workspace holding both. */
const OTHER = `ansr-other-${SUITE}`;
const ERP_ONLY = `ansr-erp-${SUITE}`;
const CRM_ONLY = `ansr-crm-${SUITE}`;
const HOLDS: Record<string, Array<'CRM' | 'ERP'>> = { [BOTH]: ['CRM', 'ERP'], [OTHER]: ['CRM', 'ERP'], [ERP_ONLY]: ['ERP'], [CRM_ONLY]: ['CRM'] };
const TENANTS = Object.keys(HOLDS);
const saved = { crm: process.env.MODULE_PREVIEW_CRM_TENANTS, erp: process.env.MODULE_PREVIEW_ERP_TENANTS };
const orgIds: Record<string, string> = {};
const user = { owner: '', clerk: '' };
/** Per workspace: the CRM deal and product, and the ERP book and customer. */
const world: Record<string, { accountId: string; dealId: string; productId: string; bookId: string; customerId: string }> = {};

async function ctxOf(tenantId: string, who: keyof typeof user): Promise<RequestContext> {
    const t = await resolveTenantContext({ tenantId }, user[who]);
    return makeRequestContext(t.role, {
        requestId: randomUUID(), userId: user[who], tenantId: t.tenant.id, tenantSlug: t.tenant.slug, role: t.role,
        membershipRole: t.membership.role, permissions: t.permissions, appPermissions: t.appPermissions, heldModules: t.heldModules,
    });
}

const cmd = () => `cmd-${randomUUID()}`;

/** A finance entry for a fresh accepted quote: €6,583.33 net at 20%, €7,900.00 gross. */
async function queued(tenantId = BOTH): Promise<CrmInvoiceIntentView> {
    const seller = await ctxOf(tenantId, 'clerk');
    const { detail } = await createCrmQuote(seller, { dealId: world[tenantId].dealId, lines: [{ productId: world[tenantId].productId, quantity: '1' }] });
    for (const action of ['SUBMIT', 'PRESENT', 'ACCEPT'] as const) {
        await decideCrmQuoteRevision(seller, detail.current.id, {
            action, expectedHash: detail.current.contentHash, commandId: randomUUID(),
            ...(action === 'ACCEPT' ? { acceptance: { method: 'SIGNED_DOCUMENT' as const, customerAcceptedAt: new Date().toISOString(), signatoryName: 'Synthetic Signatory' } } : {}),
        });
    }
    const { rows } = await offerCrmInvoiceIntents(seller, { revisionIds: [detail.current.id] });
    expect(rows[0].intent).toMatchObject({ status: 'QUEUED', grossMinor: 790000, issuer: null });
    return rows[0].intent!;
}

/** ERP receives a request by value and issues its invoice; nothing is delivered yet. */
async function issueFor(tenantId: string, requestRef: string, over: { sourceKind?: 'CRM_INVOICE_REQUEST' | 'NATIVE_ORDER'; netMinor?: number; sourceRevision?: number } = {}) {
    const clerk = await ctxOf(tenantId, 'clerk');
    const { bookId, customerId, accountId } = world[tenantId];
    const sourceKind = over.sourceKind ?? 'CRM_INVOICE_REQUEST';
    const crm = sourceKind === 'CRM_INVOICE_REQUEST';
    const lines = [{ label: 'Kitchen', netMinor: over.netMinor ?? 658333, vatRateBp: 2000 }];
    const binding = await bindErpSource(clerk, {
        bookId, eventId: `evt-${randomUUID()}`, sourceKind, sourceRef: requestRef, sourceRevision: over.sourceRevision ?? 1,
        contractVersion: crm ? 'crm-invoice-request/1' : 'erp-source/1', documentDay: '2026-02-10', currency: 'EUR', lines,
    });
    const input = {
        commandId: cmd(), routedSourceId: binding.id, lines, customerId, issueDay: '2026-02-12', dueDay: '2026-03-12', paymentChannel: 'BANK_TRANSFER' as const,
        ...(crm ? { crmAccountId: accountId } : {}),
    };
    const document = await issueErpSalesInvoice(clerk, input);
    expect(document.status).toBe('ISSUED');
    return { document, input };
}

const run = (name: string, payload: unknown) => executorRegistry.execute(name as never, payload as never);

/** Publish ERP's committed events as the every-minute dispatcher does, and return the answers handed to CRM's job. */
async function answers(tenantId: string): Promise<CrmInvoiceIssued[]> {
    const from = sent.length;
    const published: Array<[string, ModuleEventJobPayload]> = [];
    await dispatchModuleOutbox({ tenantId }, {
        isConsumer: async () => true,
        publish: async (jobName, payload) => { published.push([jobName, payload]); },
    });
    // The dispatcher marks a row once its publish returned: run the consumers after it.
    for (const [jobName, payload] of published) {
        if (jobName === 'erp-crm-request-answer') expect(await run(jobName, payload)).toMatchObject({ success: true });
    }
    return sent.slice(from).filter((s) => s.name === 'crm-invoice-issued').map((s) => s.payload as unknown as CrmInvoiceIssued);
}

const outcomeOf = async (message: CrmInvoiceIssued) => ((await run('crm-invoice-issued', message)).details as { outcome?: string }).outcome;

/** Everything CRM holds about one entry. */
async function stored(intentId: string) {
    const [intent, links, events, facts, audits] = await Promise.all([
        prisma.crmInvoiceIntent.findUniqueOrThrow({ where: { id: intentId }, select: { status: true, issuer: true, version: true, holdReasonCode: true } }),
        prisma.crmInvoiceLink.findMany({ where: { intentId }, orderBy: { recordedAt: 'asc' }, select: { linkSource: true, state: true, externalReference: true, sourceTimestamp: true, commandFingerprint: true } }),
        prisma.crmInvoiceIntentEvent.findMany({ where: { intentId }, orderBy: { toVersion: 'asc' }, select: { kind: true, reasonCode: true } }),
        prisma.crmInvoiceStatusFact.findMany({ where: { intentId }, select: { factKind: true, factCode: true, occurredAt: true } }),
        prisma.auditLog.count({ where: { entityId: intentId } }),
    ]);
    return { intent, links, events, facts, audits };
}

beforeAll(async () => {
    process.env.MODULE_PREVIEW_CRM_TENANTS = TENANTS.join(',');
    process.env.MODULE_PREVIEW_ERP_TENANTS = TENANTS.join(',');
    for (const k of ['owner', 'clerk'] as const) {
        const email = `ansr-${k}-${SUITE}@example.test`;
        user[k] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `Answer ${k}` } })).id;
    }
    for (const t of TENANTS) {
        orgIds[t] = (await prisma.organization.create({ data: { name: `org-${t}`, slug: `org-${t}` } })).id;
        await prisma.organizationModuleGrant.createMany({ data: HOLDS[t].map((module) => ({ organizationId: orgIds[t], module })) });
        await prisma.tenant.create({ data: { id: t, name: t, slug: t, organizationId: orgIds[t] } });
        await prisma.tenantMembership.createMany({ data: [
            { tenantId: t, userId: user.owner, role: Role.OWNER },
            { tenantId: t, userId: user.clerk, role: Role.EDITOR },
        ] });
        const owner = await ctxOf(t, 'owner');
        const clerk = await ctxOf(t, 'clerk');
        const w = { accountId: 'crm-account-elsewhere', dealId: '', productId: '', bookId: '', customerId: '' };
        if (HOLDS[t].includes('CRM')) {
            const settings = await getCrmQuoteSettings(owner);
            await updateCrmQuoteSettings(owner, { expectedVersion: settings.version, seller: { legalName: 'Synthetic Seller EOOD', address: '1 Example St', vatNumber: 'BG000000000' } });
            w.productId = (await createCrmProduct(owner, { productName: 'Kitchen', unitLabel: 'pc', unitPrice: '6583.33', taxRatePercent: '20' })).id;
            w.accountId = (await createCrmAccount(clerk, { name: 'Synthetic Buyer OOD' })).id;
            w.dealId = (await createCrmDeal(clerk, { accountId: w.accountId, title: 'Kitchen', amount: '7900' })).deal.id;
        }
        if (HOLDS[t].includes('ERP')) {
            w.bookId = (await createErpBook(clerk, { code: 'SALES', entityLabel: 'Synthetic Seller', taxpayerId: '123456789', openingPeriod: '2026-02' })).id;
            const draft = await draftErpAccountingPolicy(clerk, w.bookId, {
                effectiveFrom: '2026-01-01', vatStatus: 'REGISTERED', documentSeries: [{ documentKind: 'INVOICE', prefix: '', nextNumber: 1 }],
            });
            await decideErpAccountingPolicy(owner, draft.id, { decision: 'APPROVE', contentHash: draft.contentHash });
            await openErpAreas(prisma, { tenantId: t, bookId: w.bookId, ownerUserId: user.owner, controllerUserId: user.clerk });
            await createErpIssuerRoute(owner, w.bookId, { issuer: 'NATIVE_ERP', effectiveFrom: '2026-01-01' });
            w.customerId = (await createErpCustomer(clerk, { legalName: 'Synthetic Buyer OOD', countryCode: 'BG' })).id;
            await mapErpCrmRecord(clerk, { commandId: cmd(), crmEntity: 'CRM_ACCOUNT', crmRecordId: w.accountId, erpRecordId: w.customerId });
        }
        world[t] = w;
    }
    await openErpFiscalPeriod(await ctxOf(BOTH, 'clerk'), world[BOTH].bookId, { periodCode: '2026-03' });
});

afterAll(async () => {
    for (const [name, value] of [['MODULE_PREVIEW_CRM_TENANTS', saved.crm], ['MODULE_PREVIEW_ERP_TENANTS', saved.erp]] as const) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
    }
    const all = { where: { tenantId: { in: TENANTS } } };
    await deleteAuditRowsForTenants(prisma, TENANTS);
    for (const model of [
        'moduleOutboxEvent', 'erpSalesDocument', 'erpCrmMapping', 'erpRoutedSource', 'erpIssuerRoute', 'erpCutoverSignature', 'erpCutoverDomain', 'erpCutover', 'erpAccountingPolicy', 'erpFiscalPeriod', 'erpCustomer', 'erpBook',
        'crmInvoiceStatusFact', 'crmInvoiceIntentEvent', 'crmInvoiceErpNotice', 'crmInvoiceLink', 'crmInvoiceHandoffRow', 'crmInvoiceHandoffBatch', 'crmInvoiceIntent',
        'crmQuoteDocument', 'fileRecord', 'crmQuoteDecision', 'crmQuoteLine', 'crmQuoteRevision', 'crmQuote', 'crmProduct', 'crmQuoteSettings',
        'crmStageChange', 'crmDeal', 'crmStage', 'crmPipeline', 'crmTimelineEvent', 'crmAccount',
    ] as const) {
        await (prisma[model] as unknown as { deleteMany(q: typeof all): Promise<unknown> }).deleteMany(all);
    }
    await prisma.tenant.updateMany({ where: { id: { in: TENANTS } }, data: { deletedAt: new Date() } });
    await prisma.tenantMembership.deleteMany(all);
    await prisma.user.deleteMany({ where: { id: { in: TENANTS.map((t) => `sys_${t}`) } } });
    await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
    await prisma.organization.deleteMany({ where: { id: { in: Object.values(orgIds) } } });
    await deleteAuditRowsForUsers(prisma, Object.values(user));
    await prisma.user.deleteMany({ where: { id: { in: Object.values(user) } } });
    await prisma.$disconnect();
});

describe('an invoice ERP issues for a request', () => {
    it('marks the finance entry issued once; the same answer again, or two at once, change nothing', async () => {
        const intent = await queued();
        const { document, input } = await issueFor(BOTH, intent.id);
        // Nothing of CRM moves inside ERP's own transaction.
        expect((await stored(intent.id)).intent).toMatchObject({ status: 'QUEUED', version: 1 });
        const messages = await answers(BOTH);
        expect(messages).toHaveLength(1);
        const [message] = messages;

        const outcomes = await Promise.all([outcomeOf(message), outcomeOf(message), outcomeOf(message)]);
        expect([...outcomes].sort()).toEqual(['ALREADY_APPLIED', 'ALREADY_APPLIED', 'LINKED']);
        const marked = await stored(intent.id);
        expect(marked.intent).toEqual({ status: 'LINKED', issuer: 'ERP', version: 2, holdReasonCode: null });
        expect(marked.links).toEqual([expect.objectContaining({
            linkSource: 'ERP', state: 'EFFECTIVE', externalReference: document.documentNumber, sourceTimestamp: new Date('2026-02-12T00:00:00.000Z'),
        })]);
        expect(marked.events.map((e) => e.kind)).toEqual(['OFFERED', 'LINKED']);
        expect(marked.facts).toEqual([]);

        // ERP's own replay issues and tells nothing more, and a later delivery finds it done.
        expect(await issueErpSalesInvoice(await ctxOf(BOTH, 'clerk'), input)).toMatchObject({ id: document.id, replayed: true });
        expect(await answers(BOTH)).toEqual([]);
        const told = sent.length;
        const event = await prisma.moduleOutboxEvent.findFirstOrThrow({ where: { tenantId: BOTH, entityId: document.id } });
        expect(await answerCrmInvoiceRequest({
            tenantId: BOTH, outboxEventId: event.id, entityType: event.entityType, entityId: event.entityId, policyRevision: event.policyRevision,
        })).toBe('ALREADY_CONSUMED');
        expect(sent).toHaveLength(told);
        expect(await outcomeOf(message)).toBe('ALREADY_APPLIED');
        expect(await stored(intent.id)).toEqual(marked);

        // Finance reads it as issued by ERP, and nothing can issue it a second time.
        const finance = await ctxOf(BOTH, 'owner');
        const detail = await getCrmInvoiceIntent(finance, intent.id);
        expect(detail.intent).toMatchObject({ status: 'LINKED', issuer: 'ERP', issuerConnectionId: null });
        expect(detail.links).toEqual([expect.objectContaining({ linkSource: 'ERP', externalIssuer: CRM_INVOICE_ERP_ISSUER_NAME, externalReference: document.documentNumber })]);
        expect(detail.can).toMatchObject({ recordReference: false, issue: false, hold: false, recordFact: true, refreshBalance: false });
        expect((await previewCrmInvoiceHandoff(finance, { intentIds: [intent.id] })).rows[0]).toMatchObject({ outcome: 'EXCLUDED', exclusion: { code: 'LINKED' } });
        expect(await reasonOf(recordCrmInvoiceReference(finance, intent.id, {
            externalIssuer: 'Books', externalReference: 'X-1', sourceTimestamp: '2026-02-12T00:00:00.000Z', expectedVersion: 2, commandId: cmd(),
        }))).toBe('CRM_INVOICE_ISSUER_ERP');
    });

    it('refuses the same document told differently, and a message altered on the way', async () => {
        const intent = await queued();
        await issueFor(BOTH, intent.id);
        const [message] = await answers(BOTH);
        expect(await outcomeOf(message)).toBe('LINKED');
        const before = await stored(intent.id);
        const { contentDigest: _digest, voidedAt, ...content } = message;
        const other = { ...content, documentNumber: '9999999999' };
        expect(await outcomeOf({ ...other, contentDigest: crmInvoiceIssuedDigest(other), voidedAt })).toBe('CONTENT_DIFFERS');
        expect(await run('crm-invoice-issued', { ...message, documentNumber: '9999999999' })).toMatchObject({ success: false, errorMessage: 'That is not an answer to an invoice request.' });
        expect(await stored(intent.id)).toEqual(before);
    });

    it('an entry finance holds takes its invoice too; one with other figures is held for finance instead', async () => {
        const finance = await ctxOf(BOTH, 'owner');
        const held = await queued();
        await holdCrmInvoiceIntent(finance, held.id, { reasonCode: 'BUYER_DETAILS', expectedVersion: 1, commandId: cmd() });
        await issueFor(BOTH, held.id);
        expect(await outcomeOf((await answers(BOTH))[0])).toBe('LINKED');
        expect((await stored(held.id)).intent).toEqual({ status: 'LINKED', issuer: 'ERP', version: 3, holdReasonCode: null });

        const differs = await queued();
        // CRM's own reason: a person cannot choose it.
        expect(await reasonOf(holdCrmInvoiceIntent(finance, differs.id, { reasonCode: 'ERP_FIGURES_DIFFER', expectedVersion: 1, commandId: cmd() })))
            .toBe('CRM_INVOICE_INTENT_HOLD_REASON');
        const { document } = await issueFor(BOTH, differs.id, { netMinor: 100 });
        const [message] = await answers(BOTH);
        expect(await outcomeOf(message)).toBe('HELD');
        const after = await stored(differs.id);
        expect(after).toMatchObject({ intent: { status: 'HELD', issuer: null, version: 2, holdReasonCode: 'ERP_FIGURES_DIFFER' }, links: [] });
        expect(after.events.at(-1)).toEqual({ kind: 'HELD', reasonCode: 'ERP_FIGURES_DIFFER' });
        expect(await outcomeOf(message)).toBe('ALREADY_APPLIED');
        const detail = await getCrmInvoiceIntent(finance, differs.id);
        expect(detail.intent.holdReasonCode).toBe('ERP_FIGURES_DIFFER');
        expect(detail.events.at(-1)?.note).toBe(document.documentNumber);
        expect(await stored(differs.id)).toEqual(after);
        // ERP's invoice is named beside the hold, and voiding it in ERP settles that.
        expect(detail).toMatchObject({ erpInvoices: [{ documentNumber: document.documentNumber, sameFigures: false, settledAt: null }], can: { release: false } });
        await voidErpSalesDocument(await ctxOf(BOTH, 'clerk'), document.id, { expectedVersion: 1, voidCode: 'ISSUED_IN_ERROR' });
        expect(await outcomeOf((await answers(BOTH))[0])).toBe('CLEARED');
        expect(await getCrmInvoiceIntent(finance, differs.id)).toMatchObject({ erpInvoices: [{ settleCode: 'ERP_VOIDED' }], can: { release: true } });
    });

    it('a void in ERP voids the linked invoice once, also when it is the first answer to arrive', async () => {
        for (const issuedFirst of [true, false]) {
            const intent = await queued();
            const { document } = await issueFor(BOTH, intent.id);
            const [issued] = await answers(BOTH);
            if (issuedFirst) expect(await outcomeOf(issued)).toBe('LINKED');
            await voidErpSalesDocument(await ctxOf(BOTH, 'clerk'), document.id, { expectedVersion: 1, voidCode: 'ISSUED_IN_ERROR' });
            const [voided] = await answers(BOTH);
            expect(voided).toMatchObject({ documentId: document.id, contentDigest: issued.contentDigest, voidedAt: expect.any(String) });
            expect(await outcomeOf(voided)).toBe('VOIDED');
            const after = await stored(intent.id);
            expect(after).toMatchObject({ intent: { status: 'LINKED', issuer: 'ERP', version: 2 }, links: [{ state: 'EFFECTIVE' }] });
            expect(after.facts).toEqual([{ factKind: 'VOIDED', factCode: 'CANCELLED_IN_BOOK', occurredAt: new Date(voided.voidedAt!) }]);
            expect(await outcomeOf(voided)).toBe('ALREADY_APPLIED');
            expect(await outcomeOf(issued)).toBe('ALREADY_APPLIED');
            expect(await stored(intent.id)).toEqual(after);
        }
    });
});

describe('an entry already taken', () => {
    async function handedOff(): Promise<CrmInvoiceIntentView> {
        const intent = await queued();
        await previewAndCommitHandoff(await ctxOf(BOTH, 'owner'), { intentIds: [intent.id], commandId: cmd() });
        return intent;
    }

    it('handed off: ERP’s invoice waits in review, and finance confirms or dismisses it', async () => {
        const finance = await ctxOf(BOTH, 'owner');
        for (const decision of ['CONFIRM', 'DISMISS'] as const) {
            const intent = await handedOff();
            await issueFor(BOTH, intent.id);
            const [message] = await answers(BOTH);
            expect(await outcomeOf(message)).toBe('IN_REVIEW');
            const waiting = await stored(intent.id);
            expect(waiting).toMatchObject({ intent: { status: 'IN_REVIEW', issuer: 'MANUAL', version: 3 }, links: [{ linkSource: 'ERP', state: 'IN_REVIEW' }] });
            expect(waiting.events.at(-1)).toEqual({ kind: 'REVIEW_OPENED', reasonCode: 'ISSUED_BY_ERP' });
            expect(await outcomeOf(message)).toBe('ALREADY_APPLIED');
            expect(await stored(intent.id)).toEqual(waiting);

            const [link] = (await getCrmInvoiceIntent(finance, intent.id)).links;
            expect(link.reviewReasonCode).toBe('ISSUED_BY_ERP');
            const decide = (reasonCode: string) => decideCrmInvoiceReview(finance, intent.id, { linkId: link.id, decision, reasonCode, expectedVersion: 3, commandId: cmd() });
            expect(await reasonOf(decide(decision === 'CONFIRM' ? 'PRIOR_REFERENCE_WRONG' : 'ERP_INVOICE_STANDS'))).toBe('CRM_INVOICE_REVIEW_REASON');
            const decided = await decide(decision === 'CONFIRM' ? 'ERP_INVOICE_STANDS' : 'DUPLICATE');
            expect(decided.intent).toMatchObject({ status: decision === 'CONFIRM' ? 'LINKED' : 'HANDED_OFF', issuer: 'MANUAL' });
            // The answer delivered once more after the decision reopens nothing.
            expect(await outcomeOf(message)).toBe('ALREADY_APPLIED');
        }
    });

    it('linked elsewhere: the number finance attached stays until finance decides', async () => {
        const finance = await ctxOf(BOTH, 'owner');
        const intent = await handedOff();
        await recordCrmInvoiceReference(finance, intent.id, {
            externalIssuer: 'Outside Books', externalReference: 'OUT-1', sourceTimestamp: '2026-02-11T00:00:00.000Z', expectedVersion: 2, commandId: cmd(),
        });
        const { document } = await issueFor(BOTH, intent.id);
        const [message] = await answers(BOTH);
        expect(await outcomeOf(message)).toBe('IN_REVIEW');
        expect((await stored(intent.id)).links.map((l) => [l.externalReference, l.state])).toEqual([['OUT-1', 'EFFECTIVE'], [document.documentNumber, 'IN_REVIEW']]);
        // A second invoice while one waits is not stacked on it; it is recorded beside the entry.
        const second = { ...message, documentId: 'another-erp-document' };
        const { contentDigest: _d, voidedAt: _v, ...content } = second;
        const before = await stored(intent.id);
        expect(await outcomeOf({ ...second, contentDigest: crmInvoiceIssuedDigest(content) })).toBe('NOT_APPLIED');
        expect(await stored(intent.id)).toEqual({ ...before, audits: before.audits + 1 });
        expect((await getCrmInvoiceIntent(finance, intent.id)).erpInvoices).toEqual([expect.objectContaining({ intentStatus: 'IN_REVIEW', settledAt: null })]);
    });
});

describe('workspaces the answer does not reach', () => {
    it('CRM switched off after the request was bound: ERP issues, and nothing of CRM changes', async () => {
        const intent = await queued();
        await prisma.organizationModuleGrant.deleteMany({ where: { organizationId: orgIds[BOTH], module: 'CRM' } });
        try {
            const { document } = await issueFor(BOTH, intent.id);
            expect(document.documentNumber).toMatch(/^\d{10}$/);
            const [message] = await answers(BOTH);
            expect(await run('crm-invoice-issued', message)).toMatchObject({ success: true, pausedFor: { module: 'CRM', reason: 'MODULE_NOT_HELD' } });
        } finally {
            await prisma.organizationModuleGrant.create({ data: { organizationId: orgIds[BOTH], module: 'CRM' } });
        }
        expect(await stored(intent.id)).toMatchObject({ intent: { status: 'QUEUED', issuer: null, version: 1 }, links: [] });
    });

    it('an ERP-only workspace issues for a request it was sent, and its own sales tell nobody', async () => {
        await issueFor(ERP_ONLY, 'request-from-elsewhere');
        const [message] = await answers(ERP_ONLY);
        expect(await run('crm-invoice-issued', message)).toMatchObject({ success: true, pausedFor: { module: 'CRM', reason: 'MODULE_NOT_HELD' } });
        await issueFor(ERP_ONLY, 'SO-1', { sourceKind: 'NATIVE_ORDER' });
        expect(await prisma.moduleOutboxEvent.count({ where: { tenantId: ERP_ONLY, jobName: 'erp-crm-request-answer' } })).toBe(1);
        expect(await prisma.crmInvoiceLink.count({ where: { tenantId: ERP_ONLY } })).toBe(0);
    });

    it('a CRM-only workspace runs no ERP job, and its entry goes to finance as before', async () => {
        const intent = await queued(CRM_ONLY);
        expect(await run('erp-crm-request-answer', { tenantId: CRM_ONLY, outboxEventId: 'none', entityType: 'ErpSalesDocument', entityId: 'none', policyRevision: 1 }))
            .toMatchObject({ success: true, pausedFor: { module: 'ERP', reason: 'MODULE_NOT_HELD' } });
        const preview = await previewCrmInvoiceHandoff(await ctxOf(CRM_ONLY, 'owner'), { intentIds: [intent.id] });
        expect(preview.rows[0]).toMatchObject({ outcome: 'INCLUDED' });
    });

    it('another workspace’s ERP naming this entry marks nothing, here or there', async () => {
        const intent = await queued();
        await issueFor(OTHER, intent.id);
        const [message] = await answers(OTHER);
        expect(message.tenantId).toBe(OTHER);
        expect(await outcomeOf(message)).toBe('NO_INTENT');
        expect(await stored(intent.id)).toMatchObject({ intent: { status: 'QUEUED', version: 1 }, links: [] });
        expect(await prisma.crmInvoiceLink.count({ where: { tenantId: OTHER } })).toBe(0);
    });
});

describe('the database', () => {
    it('links an entry nobody took only with ERP’s own invoice, and keeps ERP’s marks for ERP', async () => {
        const intent = await queued();
        const move = (issuer: string) => prisma.$executeRawUnsafe(
            `UPDATE "CrmInvoiceIntent" SET "status" = 'LINKED', "issuer" = $2, "issuerLockedAt" = now(), "version" = "version" + 1 WHERE "id" = $1`, intent.id, issuer,
        );
        await expect(move('ERP')).rejects.toThrow('CRM_INVOICE_INTENT_ERP');
        await expect(move('MANUAL')).rejects.toThrow('CRM_INVOICE_INTENT_ERP');
        const link = (over: Record<string, unknown>) => prisma.crmInvoiceLink.create({ data: {
            tenantId: BOTH, intentId: intent.id, linkSource: 'ERP', externalIssuer: CRM_INVOICE_ERP_ISSUER_NAME, externalIssuerKey: 'erp:book', externalReference: '1', externalReferenceKey: '1',
            sourceTimestamp: new Date(), state: 'EFFECTIVE', recordedByUserId: user.owner, commandId: `erp-issued/${randomUUID()}`, commandFingerprint: 'a'.repeat(64), ...over,
        } as never });
        await expect(link({ state: 'IN_REVIEW', reviewReasonCode: 'ISSUED_BY_ERP' })).rejects.toThrow('CRM_INVOICE_LINK_INTENT');
        await expect(link({ commandId: cmd() })).rejects.toThrow('CrmInvoiceLink_shape');
        await expect(link({ linkSource: 'MANUAL' })).rejects.toThrow();
        expect((await stored(intent.id)).links).toEqual([]);
    });
});
