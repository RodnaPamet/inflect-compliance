/**
 * What is known here of a sales document a restore lost (Inflect Business P27,
 * rule 13), so a person can write it again without asking for ids: what the
 * operator's list says of it, whether it is here and only its void was lost,
 * the source or the invoice it was made from, and the document that took its
 * number meanwhile. It decides with the rules the recovery uses and writes
 * nothing.
 */
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { badRequest, notFound } from '@/lib/errors/types';
import { dateAsDay } from '@/lib/erp/books';
import { assertErp, holdsErpKey, isErpPerson, isErpRecordId } from '../policy';
import { erpManifestOf, openErpHoldInTx } from '../restore-hold';
import { isWrittenSaleRef } from '../sales-documents';
import { isLostDocument, lostEffectView, type ErpLostEffectRow } from './lost-effects';

/** A source has few revisions; more than this many are not offered. */
const SOURCES_MAX = 20;
const MAPPINGS_MAX = 200;

async function readSources(db: PrismaTx, tenantId: string, effect: ErpLostEffectRow) {
    const rows = await db.erpRoutedSource.findMany({
        where: { tenantId, bookId: effect.bookId, sourceRef: effect.sourceReference ?? '', issuer: 'NATIVE_ERP', OR: [{ status: 'ROUTED' }, { status: 'REVIEWED', reviewCode: 'CONFIRMED' }] },
        select: { id: true, sourceKind: true, sourceRevision: true, documentDay: true, currency: true, grossMinor: true }, orderBy: [{ sourceRevision: 'desc' }, { id: 'asc' }], take: SOURCES_MAX,
    });
    return rows.map((s) => ({ ...s, documentDay: dateAsDay(s.documentDay), fromCrm: s.sourceKind === 'CRM_INVOICE_REQUEST' }));
}

/** The CRM accounts ERP holds a customer for. An invoice asked for by CRM names one of them. */
async function readCrmCustomers(db: PrismaTx, tenantId: string) {
    const mapped = await db.erpCrmMapping.findMany({
        where: { tenantId, crmEntity: 'CRM_ACCOUNT', state: 'EFFECTIVE', customerId: { not: null } }, select: { crmRecordId: true, customerId: true }, orderBy: { createdAt: 'desc' }, take: MAPPINGS_MAX,
    });
    const customers = await db.erpCustomer.findMany({ where: { tenantId, id: { in: mapped.flatMap((m) => m.customerId ?? []) } }, select: { id: true, customerNumber: true, legalName: true }, take: MAPPINGS_MAX });
    return mapped.flatMap((m) => {
        const c = customers.find((one) => one.id === m.customerId);
        return c ? [{ crmAccountId: m.crmRecordId, customerId: c.id, customerNumber: c.customerNumber, legalName: c.legalName }] : [];
    });
}

async function readInvoice(db: PrismaTx, tenantId: string, effect: ErpLostEffectRow) {
    const ref = effect.sourceReference ?? '';
    const invoice = await db.erpSalesDocument.findFirst({
        where: {
            tenantId, bookId: effect.bookId, kind: 'INVOICE', status: 'ISSUED',
            OR: [{ id: ref }, { documentNumber: ref }, ...(/^\d{1,10}$/.test(ref) ? [{ number: Number(ref) }] : [])],
        },
        select: { id: true, documentNumber: true, taxPointDay: true, currency: true },
    });
    return invoice ? { ...invoice, taxPointDay: dateAsDay(invoice.taxPointDay) } : null;
}

export async function readErpLostDocument(ctx: RequestContext, lostEffectId: string) {
    await assertErp(ctx, 'view', 'ErpLostEffect', lostEffectId);
    return runInTenantContext(ctx, async (db) => {
        const effect = isErpRecordId(lostEffectId) ? await db.erpLostEffect.findFirst({ where: { id: lostEffectId, tenantId: ctx.tenantId } }) : null;
        if (!effect) throw notFound('Lost effect not found.');
        if (effect.effectKind !== 'SALES_DOCUMENT') throw badRequest('Only a sales document is recorded again this way.', { reason: 'ERP_LOST_EFFECT_NOT_A_DOCUMENT' });
        const hold = await openErpHoldInTx(db, ctx.tenantId);
        const line = erpManifestOf(hold).effects.find((e) => e.kind === 'SALES_DOCUMENT' && e.reference === effect.effectReference);
        const carrying = await db.erpSalesDocument.findFirst({
            where: { tenantId: ctx.tenantId, bookId: effect.bookId, number: effect.documentNumber }, select: { id: true, documentNumber: true, status: true, version: true, issuedAt: true, journalId: true },
        });
        const same = carrying !== null && isLostDocument(carrying, effect, hold.restoredFromAt);
        const sources = await readSources(db, ctx.tenantId, effect);
        const again = effect.settledCode === 'RECORDED_AGAIN' && carrying?.id === effect.settledTargetId ? carrying : null;
        return {
            effect: lostEffectView(ctx, effect),
            /** Whether the operator's list names it. When not, a person says what kind it was. */
            named: line !== undefined,
            documentKind: line?.documentKind ?? null,
            voidCode: line?.voidCode ?? null,
            grossMinor: line?.grossMinor ?? null,
            /** The document is here, and only its void was lost. */
            onlyVoidLost: same,
            taken: carrying && !same ? { id: carrying.id, documentNumber: carrying.documentNumber, status: carrying.status, version: carrying.version, posted: carrying.journalId !== null } : null,
            /** Recorded again, and its posting was refused then: the same call with the accounts alone finishes it. */
            awaitsPosting: again !== null && again.status === 'ISSUED' && again.journalId === null,
            mayPost: isErpPerson(ctx) && holdsErpKey(ctx, 'accounting_approve') && holdsErpKey(ctx, 'accounting_manage'),
            sources,
            /** Written here as an invoice, so the restore lost its sale with it: the invoice gives its tax point and both are recorded again. */
            written: sources.length === 0 && isWrittenSaleRef(effect.sourceReference),
            crmCustomers: sources.some((s) => s.fromCrm) ? await readCrmCustomers(db, ctx.tenantId) : [],
            invoice: await readInvoice(db, ctx.tenantId, effect),
        };
    });
}
export type ErpLostDocumentView = Awaited<ReturnType<typeof readErpLostDocument>>;
