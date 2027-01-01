/**
 * The documents a period's return has to account for (Inflect Business
 * P17.1): every issued or voided sales document and every approved bill of
 * the period, with what was decided about it. A document nobody decided, or
 * one that changed since, is unresolved and holds the return.
 */
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { ConflictError, notFound } from '@/lib/errors/types';
import { dateAsDay, dayAsDate, periodBounds, periodOfDay } from '@/lib/erp/books';
import { suggestedCode, type DocumentLine } from '@/lib/erp/vat/classify';
import { contentHashOf } from '@/lib/erp/vat/hash';
import type { TaxCounterparty } from '@/lib/erp/vat/registers';
import { vatPrefixOfCountry } from '@/lib/erp/vat/ruleset';
import type { PeriodCounts } from '@/lib/erp/vat/package';
import { restsOnNumber, viesNumberOfText, type ViesNumber } from '@/lib/erp/checks/vies-answer';
import { inEuroMinor, saleInEuro, type SaleLine } from '@/lib/erp/pricing';
import { PROTOCOL_TAX_CODE } from '@/lib/erp/protocols';
import { assertErp, holdsErpKey, isErpPerson, isErpRecordId } from './policy';
import { liveProtocolsInTx, type ErpSelfChargeProtocolView } from './self-charge-protocols';
import { cleanPeriodCode, frozenPackagesInTx, readTaxBook } from './tax-support';
import { vatStandingsInTx } from './vat-checks';

/** The most documents one period's return reads. One more is refused, never cut. */
export const TAX_SOURCES_MAX = 5000;

export type TaxDocumentKind = 'SALES_DOCUMENT' | 'SUPPLIER_BILL';

export interface TaxSource {
    readonly sourceKind: TaxDocumentKind;
    readonly sourceId: string;
    readonly sourceHash: string;
    readonly register: 'SALES' | 'PURCHASES';
    readonly voided: boolean;
    readonly sign: 1 | -1;
    readonly documentCode: string;
    readonly documentNumber: string;
    readonly documentDay: string;
    readonly taxPointDay: string;
    /** The period its document day falls in. */
    readonly naturalPeriodCode: string;
    readonly currency: string;
    readonly counterparty: TaxCounterparty;
    readonly subject: string | null;
    readonly lines: readonly DocumentLine[];
    readonly netMinor: number;
    readonly vatMinor: number;
    readonly relatesToDocumentId: string | null;
    /** A bill or a sale in another currency as it was sent, before its figures were turned into euro. */
    readonly sentIn: { readonly currency: string; readonly netMinor: number; readonly eurRate: string } | null;
    /** The customer of a sale, whose record keeps the checks of its VAT number. */
    readonly customerId: string | null;
    /** The protocol by which the book charged itself the bill's tax. */
    readonly protocol: Pick<ErpSelfChargeProtocolView, 'id' | 'documentNumber' | 'protocolDay' | 'taxPointDay' | 'groundCode'> | null;
}

const SALES_CODE = { INVOICE: '01', DEBIT_NOTE: '02', CREDIT_NOTE: '03' } as const;

const salesSelect = {
    id: true, kind: true, status: true, documentNumber: true, taxPointDay: true, issueDay: true, currency: true, buyerJson: true,
    linesJson: true, netMinor: true, vatMinor: true, contentHash: true, relatesToDocumentId: true, eurRate: true, customerId: true,
} as const;
type SalesRow = Prisma.ErpSalesDocumentGetPayload<{ select: typeof salesSelect }>;

const billSelect = {
    id: true, status: true, billNumber: true, documentDay: true, currency: true, linesJson: true, netMinor: true, vatMinor: true, grossMinor: true, supplierId: true, eurRate: true,
} as const;
type StoredBill = Prisma.ErpSupplierBillGetPayload<{ select: typeof billSelect }>;
/** An approved bill states its number, day and figures; a captured one may not yet. */
type BillRow = StoredBill & { currency: string; billNumber: string; documentDay: Date; netMinor: number; vatMinor: number; grossMinor: number };

function isStated(b: StoredBill): b is BillRow {
    return b.currency !== null && b.billNumber !== null && b.documentDay !== null && b.netMinor !== null && b.vatMinor !== null && b.grossMinor !== null;
}

interface FrozenBuyer { legalName: string; countryCode: string; vatNumber: string | null; companyNumber: string | null }

/** The number as VIES writes it: Greece's prefix is `EL`, not its country code. */
function euPrefixed(vatNumber: string | null): string | null {
    return vatNumber === null ? null : `${vatPrefixOfCountry(vatNumber.slice(0, 2))}${vatNumber.slice(2)}`;
}

/** A sale in another currency in euro at the rate it was issued with; without a rate it stays as it is, and no return reads it as euro. */
function saleInReportedCurrency(d: SalesRow, stored: readonly SaleLine[]) {
    const { eurRate } = d;
    const lines: DocumentLine[] = stored.map((l) => ({ netMinor: l.netMinor, vatRateBp: l.vatRateBp, ...(l.ground ? { ground: l.ground } : {}) }));
    if (!eurRate) return { currency: d.currency, netMinor: d.netMinor, vatMinor: d.vatMinor, lines, sentIn: null };
    const { netMinor, vatMinor } = saleInEuro(stored, eurRate);
    return {
        currency: 'EUR', netMinor, vatMinor, lines: lines.map((l) => ({ ...l, netMinor: inEuroMinor(l.netMinor, eurRate) })),
        sentIn: { currency: d.currency, netMinor: d.netMinor, eurRate },
    };
}

function salesSource(d: SalesRow): TaxSource {
    const buyer = d.buyerJson as unknown as FrozenBuyer;
    const lines = d.linesJson as unknown as SaleLine[];
    const issueDay = dateAsDay(d.issueDay);
    return {
        sourceKind: 'SALES_DOCUMENT', sourceId: d.id, sourceHash: contentHashOf({ contentHash: d.contentHash, status: d.status }),
        register: 'SALES', voided: d.status === 'VOIDED', sign: d.kind === 'CREDIT_NOTE' ? -1 : 1, documentCode: SALES_CODE[d.kind],
        documentNumber: d.documentNumber ?? '', documentDay: issueDay, taxPointDay: dateAsDay(d.taxPointDay), naturalPeriodCode: periodOfDay(issueDay),
        // The identifier the document was issued with, whatever the customer's record says today.
        counterparty: { vatNumber: euPrefixed(buyer.vatNumber ?? null), companyNumber: buyer.companyNumber ?? null, legalName: buyer.legalName, countryCode: buyer.countryCode },
        subject: lines[0]?.label ?? null, ...saleInReportedCurrency(d, lines), relatesToDocumentId: d.relatesToDocumentId, customerId: d.customerId, protocol: null,
    };
}

interface SupplierFacts {
    readonly legalName: string;
    readonly countryCode: string;
    readonly taxRegistrations: readonly { registrationKind: string; countryCode: string; registrationNumber: string; validFrom: Date; validTo: Date | null }[];
}

function registrationOn(supplier: SupplierFacts, kind: 'VAT' | 'COMPANY', day: string) {
    return supplier.taxRegistrations.find((r) => r.registrationKind === kind && dateAsDay(r.validFrom) <= day && (r.validTo === null || day <= dateAsDay(r.validTo))) ?? null;
}

/** A foreign bill's figures in euro at the rate it was approved with; every other bill's as they are. */
function inReportedCurrency(b: BillRow, lines: readonly DocumentLine[]) {
    const { eurRate } = b;
    if (!eurRate) return { currency: b.currency, netMinor: b.netMinor, vatMinor: b.vatMinor, lines, sentIn: null };
    const euro = (minor: number) => inEuroMinor(minor, eurRate);
    return {
        currency: 'EUR', netMinor: euro(b.netMinor), vatMinor: euro(b.vatMinor), lines: lines.map((l) => ({ ...l, netMinor: euro(l.netMinor) })),
        sentIn: { currency: b.currency, netMinor: b.netMinor, eurRate },
    };
}

function billSource(b: BillRow, supplier: SupplierFacts, protocol: ErpSelfChargeProtocolView | null): TaxSource {
    const documentDay = dateAsDay(b.documentDay);
    const vat = registrationOn(supplier, 'VAT', documentDay);
    const company = registrationOn(supplier, 'COMPANY', documentDay);
    const lines = (b.linesJson as unknown as DocumentLine[]).map((l) => ({ netMinor: l.netMinor, vatRateBp: l.vatRateBp }));
    return {
        sourceKind: 'SUPPLIER_BILL', sourceId: b.id,
        sourceHash: contentHashOf({
            billNumber: b.billNumber, documentDay, currency: b.currency, lines,
            netMinor: b.netMinor, vatMinor: b.vatMinor, grossMinor: b.grossMinor, supplierId: b.supplierId, status: b.status,
            ...(b.eurRate ? { eurRate: b.eurRate } : {}), ...(protocol ? { protocol: protocol.contentHash } : {}),
        }),
        register: 'PURCHASES', voided: false, sign: 1, documentCode: '01', documentNumber: b.billNumber, documentDay, taxPointDay: documentDay,
        naturalPeriodCode: periodOfDay(documentDay),
        counterparty: {
            vatNumber: vat ? euPrefixed(`${vat.countryCode}${vat.registrationNumber}`) : null, companyNumber: company?.registrationNumber ?? null,
            legalName: supplier.legalName, countryCode: supplier.countryCode,
        },
        subject: protocol?.supplyLabel ?? null, ...inReportedCurrency(b, lines), relatesToDocumentId: null, customerId: null,
        protocol: protocol && {
            id: protocol.id, documentNumber: protocol.documentNumber, protocolDay: protocol.protocolDay, taxPointDay: protocol.taxPointDay, groundCode: protocol.groundCode,
        },
    };
}

async function supplierFacts(db: PrismaTx, tenantId: string, ids: readonly string[]): Promise<Map<string, SupplierFacts>> {
    const rows = await db.erpSupplier.findMany({
        where: { tenantId, id: { in: [...new Set(ids)] } },
        select: {
            id: true, legalName: true, countryCode: true,
            taxRegistrations: { select: { registrationKind: true, countryCode: true, registrationNumber: true, validFrom: true, validTo: true }, orderBy: { validFrom: 'desc' } },
        },
        take: TAX_SOURCES_MAX,
    });
    return new Map(rows.map((r) => [r.id, r]));
}

/** One document as the tax rules read it. 404 when it is not one a return may report. */
export async function readTaxSourceInTx(db: PrismaTx, ctx: RequestContext, bookId: string, kind: TaxDocumentKind, id: string): Promise<TaxSource> {
    if (!isErpRecordId(id)) throw notFound('Document not found.');
    if (kind === 'SALES_DOCUMENT') {
        const row = await db.erpSalesDocument.findFirst({
            where: { id, tenantId: ctx.tenantId, bookId, status: { in: ['ISSUED', 'VOIDED'] }, documentNumber: { not: null } }, select: salesSelect,
        });
        if (!row) throw notFound('Document not found.');
        return salesSource(row);
    }
    const row = await db.erpSupplierBill.findFirst({ where: { id, tenantId: ctx.tenantId, bookId, status: 'APPROVED' }, select: billSelect });
    const supplier = row ? (await supplierFacts(db, ctx.tenantId, [row.supplierId])).get(row.supplierId) : undefined;
    if (!row || !isStated(row) || !supplier) throw notFound('Document not found.');
    return billSource(row, supplier, (await liveProtocolsInTx(db, ctx.tenantId, [row.id])).get(row.id) ?? null);
}

/** Every document the period has to account for, oldest first. */
export async function periodSourcesInTx(db: PrismaTx, tenantId: string, bookId: string, periodCode: string): Promise<TaxSource[]> {
    const frozen = new Set((await frozenPackagesInTx(db, tenantId, bookId)).map((p) => p.periodCode));
    // A document of an already filed period that nobody decided is this
    // period's question too: it was missed, and the reviewer says where it goes.
    const periods = [periodCode, ...[...frozen].filter((p) => p < periodCode)];
    const ranges = periods.map((p) => { const b = periodBounds(p); return { gte: dayAsDate(b.startsOn), lte: dayAsDate(b.endsOn) }; });
    const sales = await db.erpSalesDocument.findMany({
        where: { tenantId, bookId, status: { in: ['ISSUED', 'VOIDED'] }, documentNumber: { not: null }, OR: ranges.map((issueDay) => ({ issueDay })) },
        orderBy: [{ issueDay: 'asc' }, { documentNumber: 'asc' }], take: TAX_SOURCES_MAX + 1, select: salesSelect,
    });
    const bills = await db.erpSupplierBill.findMany({
        where: { tenantId, bookId, status: 'APPROVED', OR: ranges.map((documentDay) => ({ documentDay })) },
        orderBy: [{ documentDay: 'asc' }, { billNumber: 'asc' }], take: TAX_SOURCES_MAX + 1, select: billSelect,
    });
    if (sales.length > TAX_SOURCES_MAX || bills.length > TAX_SOURCES_MAX) {
        throw new ConflictError('This period has more documents than one return reads.', { reason: 'ERP_TAX_TOO_MANY_SOURCES', max: TAX_SOURCES_MAX });
    }
    const suppliers = await supplierFacts(db, tenantId, bills.map((b) => b.supplierId));
    const protocols = await liveProtocolsInTx(db, tenantId, bills.map((b) => b.id));
    return [
        ...sales.map(salesSource),
        ...bills.filter(isStated).map((b) => billSource(b, suppliers.get(b.supplierId) as SupplierFacts, protocols.get(b.id) ?? null)),
    ];
}

const liveSelect = {
    id: true, sourceKind: true, sourceId: true, sourceHash: true, entryStatus: true, periodCode: true, blockCode: true, exclusionCode: true,
} as const;

/** The standing decision about each document: the live entry and the one awaiting a second person. */
async function decisionsOf(db: PrismaTx, tenantId: string, bookId: string, sources: readonly TaxSource[]) {
    const rows = await db.erpTaxEntry.findMany({
        where: { tenantId, bookId, sourceId: { in: sources.map((s) => s.sourceId) }, entryStatus: { in: ['INCLUDED', 'BLOCKED', 'EXCLUDED', 'HELD'] } },
        select: liveSelect, take: TAX_SOURCES_MAX * 4 + 1,
    });
    const live = new Map<string, (typeof rows)[number]>();
    const held = new Map<string, (typeof rows)[number]>();
    for (const row of rows) (row.entryStatus === 'HELD' ? held : live).set(`${row.sourceKind}:${row.sourceId}`, row);
    return { live, held };
}

function unresolvedWhy(source: TaxSource, live: { sourceHash: string } | undefined): 'NO_DECISION' | 'SOURCE_CHANGED' | null {
    if (!live) return 'NO_DECISION';
    return live.sourceHash === source.sourceHash ? null : 'SOURCE_CHANGED';
}

/**
 * What ERP knows of and does not count: a sale it held or another system
 * issues, and a captured bill. None is a document of ours, so none stops the
 * return; the people who prepare and approve it see each one.
 */
async function outsideOf(db: PrismaTx, tenantId: string, bookId: string, periodCode: string): Promise<PeriodCounts['outside']> {
    const b = periodBounds(periodCode);
    const days = { gte: dayAsDate(b.startsOn), lte: dayAsDate(b.endsOn) };
    const page = { orderBy: { id: 'asc' as const }, take: TAX_SOURCES_MAX };
    const held = await db.erpSalesDocument.findMany({ where: { tenantId, bookId, status: 'HELD', issueDay: days }, ...page, select: { id: true } });
    const elsewhere = await db.erpRoutedSource.findMany({ where: { tenantId, bookId, issuer: { not: 'NATIVE_ERP' }, documentDay: days }, ...page, select: { id: true, externalDocumentRef: true } });
    const bills = await db.erpSupplierBill.findMany({ where: { tenantId, bookId, status: 'CAPTURED', createdAt: { lt: new Date(dayAsDate(b.endsOn).getTime() + 86_400_000) } }, ...page, select: { id: true, billNumber: true } });
    return [
        ...held.map(({ id }) => ({ kind: 'SALE_HELD' as const, id, documentNumber: null })),
        ...elsewhere.map((r) => ({ kind: 'SALE_ISSUED_ELSEWHERE' as const, id: r.id, documentNumber: r.externalDocumentRef })),
        ...bills.map((r) => ({ kind: 'BILL_NOT_APPROVED' as const, id: r.id, documentNumber: r.billNumber })),
    ];
}

/** What stands between the period and an approvable return. */
export async function periodCountsInTx(db: PrismaTx, tenantId: string, bookId: string, periodCode: string): Promise<PeriodCounts> {
    const sources = await periodSourcesInTx(db, tenantId, bookId, periodCode);
    const { live } = await decisionsOf(db, tenantId, bookId, sources);
    const others = await db.erpTaxEntry.findMany({
        where: {
            tenantId, bookId,
            OR: [{ entryStatus: 'HELD', periodCode: { lte: periodCode } }, { entryStatus: { in: ['BLOCKED', 'EXCLUDED'] }, periodCode }],
        },
        select: liveSelect, orderBy: { id: 'asc' }, take: TAX_SOURCES_MAX * 2 + 1,
    });
    if (others.length > TAX_SOURCES_MAX * 2) throw new ConflictError('This period has more documents than one return reads.', { reason: 'ERP_TAX_TOO_MANY_SOURCES', max: TAX_SOURCES_MAX });
    return {
        unresolved: sources.flatMap((s) => {
            const why = unresolvedWhy(s, live.get(`${s.sourceKind}:${s.sourceId}`));
            return why ? [{ kind: s.sourceKind, id: s.sourceId, why }] : [];
        }),
        held: others.filter((e) => e.entryStatus === 'HELD').map((e) => e.id),
        blocked: others.filter((e) => e.entryStatus === 'BLOCKED').map((e) => ({ id: e.id, why: e.blockCode as string })),
        excluded: others.filter((e) => e.entryStatus === 'EXCLUDED').map((e) => e.id),
        outside: await outsideOf(db, tenantId, bookId, periodCode),
    };
}

function restedNumber(s: TaxSource): ViesNumber | null {
    const number = s.register === 'SALES' && !s.voided ? viesNumberOfText(s.counterparty.vatNumber) : null;
    return number && restsOnNumber(number) ? number : null;
}

const numberStandingWord = (state: 'VALID' | 'INVALID' | 'UNKNOWN' | 'UNCHECKED' | undefined) => (state === undefined || state === 'UNCHECKED' ? 'NONE' : state);

/** The period's documents with the decision about each, for the page that decides them. */
export async function listErpTaxSources(ctx: RequestContext, input: { bookId: string; periodCode: string }) {
    await assertErp(ctx, 'view', 'ErpTaxEntry', input.bookId);
    const periodCode = cleanPeriodCode(input.periodCode);
    return runInTenantContext(ctx, async (db) => {
        const book = await readTaxBook(db, ctx, input.bookId);
        const sources = await periodSourcesInTx(db, ctx.tenantId, book.id, periodCode);
        const { live, held } = await decisionsOf(db, ctx.tenantId, book.id, sources);
        const standings = await vatStandingsInTx(db, ctx.tenantId, sources.flatMap((s) => restedNumber(s) ?? []));
        const rows = sources.flatMap((s) => {
            const key = `${s.sourceKind}:${s.sourceId}`;
            const entry = live.get(key) ?? null;
            const waiting = held.get(key) ?? null;
            const unresolved = unresolvedWhy(s, entry ?? undefined);
            // An earlier filed period shows only what it missed.
            if (s.naturalPeriodCode !== periodCode && unresolved === null && waiting === null) return [];
            const number = restedNumber(s);
            return [{
                ...s, unresolved,
                // How the number a sale to the EU rests on stands now; null when it rests on none.
                numberStanding: number && numberStandingWord(standings.get(`${number.country}${number.number}`)),
                entry: entry && { id: entry.id, entryStatus: entry.entryStatus, periodCode: entry.periodCode, blockCode: entry.blockCode, exclusionCode: entry.exclusionCode },
                heldEntryId: waiting?.id ?? null,
                suggestions: s.lines.map((l) => (s.protocol ? PROTOCOL_TAX_CODE[s.protocol.groundCode] : suggestedCode(s.register, l.vatRateBp, l.ground))),
            }];
        });
        return {
            periodCode, rows,
            counts: {
                total: rows.length,
                unresolved: rows.filter((r) => r.unresolved !== null).length,
                included: rows.filter((r) => r.entry?.entryStatus === 'INCLUDED').length,
                excluded: rows.filter((r) => r.entry?.entryStatus === 'EXCLUDED').length,
                blocked: rows.filter((r) => r.entry?.entryStatus === 'BLOCKED').length,
                held: rows.filter((r) => r.heldEntryId !== null).length,
            },
            can: { classify: isErpPerson(ctx) && holdsErpKey(ctx, 'accounting_manage') },
        };
    });
}
