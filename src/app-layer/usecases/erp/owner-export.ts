/**
 * ERP's owner export (Inflect Business P27), contract `inflect-erp-export/1`.
 *
 * The one reader of ERP's tables for the Platform owner export
 * (`src/app-layer/usecases/module-owner-export.ts`), reached only through the
 * module's declared exporter (`src/lib/modules/erp/exports.ts`). It is called
 * inside a READ ONLY transaction the platform opened, and writes nothing.
 *
 * What a page holds: the record's id and ERP's own values. Amounts, rates and
 * quantities are decimal text, days are `YYYY-MM-DD`, times are ISO text.
 *
 * What it never holds: payroll and bank account numbers. The exporter is the
 * workspace's owner, whom no role gives the payroll, treasury or bank key, so
 * the export may not say what those keys guard:
 *   - a pay run's journal, and one that reverses it, are left out with their
 *     lines. A journal number missing from the files is one of these;
 *   - so is a bank match that paid somebody's salary, or gave it back, because
 *     its amount is one person's pay;
 *   - a supplier bill's payee account is not read, not even its last digits.
 *
 * Each kind is read in id order after the cursor, one row past the page. A
 * page may hold fewer rows than were read, or none, where payroll was left
 * out; the export is finished only when `nextCursor` is null.
 */
import { Prisma } from '@prisma/client';
import type { PrismaTx } from '@/lib/db-context';
import { internal } from '@/lib/errors/types';
import { minorAsText } from '@/lib/erp/ledger';
import { storedBillLines, storedSaleLines } from '@/lib/erp/stored-documents';
import type { ModuleExportPage, ModuleExportScope } from '@/lib/modules/export-types';
import { ERP_EXPORT_KINDS, type ErpExportKind } from '@/lib/modules/erp/exports';
import { ERP_STOCK_LINES_MAX } from './stock-journal';

const isErpExportKind = (kind: string): kind is ErpExportKind => (ERP_EXPORT_KINDS as readonly string[]).includes(kind);
const iso = (at: Date | null): string | null => at?.toISOString() ?? null;
const day = (at: Date | null): string | null => at?.toISOString().slice(0, 10) ?? null;
const amount = (minor: number | null): string | null => (minor === null ? null : minorAsText(minor));
const after = (cursor: string | null): { id?: { gt: string } } => (cursor ? { id: { gt: cursor } } : {});
const order = { id: 'asc' } as const;

function page<T extends { id: string }>(rows: T[], take: number, toRow: (r: T) => Record<string, unknown>, keep: (r: T) => boolean = () => true): ModuleExportPage {
    const more = rows.length > take;
    const read = more ? rows.slice(0, take) : rows;
    return { rows: read.filter(keep).map(toRow), nextCursor: more ? read[read.length - 1].id : null };
}

const taxRegistrations = {
    select: { registrationKind: true, countryCode: true, registrationNumber: true, validFrom: true, validTo: true },
    orderBy: order,
    take: 50,
} as const;
type Registration = { registrationKind: string; countryCode: string; registrationNumber: string; validFrom: Date; validTo: Date | null };
const registrationsOf = (rows: readonly Registration[]) => rows.map((r) => ({ ...r, validFrom: day(r.validFrom), validTo: day(r.validTo) }));

const madeFrom = { select: { sourceSystem: true, documentType: true, sourceId: true } } as const;
type MadeFrom = { sourceSystem: string; documentType: string; sourceId: string } | null;
type JournalOrigin = { source: MadeFrom; reverses: { source: MadeFrom } | null };

const notFromPayroll = { OR: [{ source: { is: null } }, { source: { is: { subledger: { not: 'PAYROLL' } } } }] } satisfies Prisma.ErpJournalWhereInput;
/** Not a pay run's journal, nor one that reverses it. */
const notPayroll = { AND: [notFromPayroll, { OR: [{ reversesJournalId: null }, { reverses: { is: notFromPayroll } }] }] } satisfies Prisma.ErpJournalWhereInput;

const matchOf = (j: JournalOrigin): string | null => {
    const from = j.reverses ? j.reverses.source : j.source;
    return from?.documentType === 'BANK_MATCH' ? from.sourceId : null;
};

/** Of these journals' bank matches, those that paid a salary or gave one back. */
async function salaryMatchesInTx(db: PrismaTx, tenantId: string, journals: readonly JournalOrigin[]): Promise<ReadonlySet<string>> {
    const ids = [...new Set(journals.map(matchOf).filter((v): v is string => v !== null))];
    if (ids.length === 0) return new Set();
    const rows = await db.$queryRaw<{ matchId: string }[]>`
        SELECT DISTINCT m."matchId"
        FROM (
            SELECT v AS "matchId", v AS "paidId" FROM unnest(${ids}::text[]) v
            UNION ALL
            SELECT t."matchId", t."returnsMatchId" FROM "ErpBankMatchTarget" t
            WHERE t."tenantId" = ${tenantId} AND t."matchId" = ANY(${ids}::text[]) AND t."returnsMatchId" IS NOT NULL
        ) m
        JOIN "ErpPaymentInstruction" i ON i."tenantId" = ${tenantId} AND i."settledMatchId" = m."paidId"
        JOIN "ErpPaymentObligation" o ON o."tenantId" = ${tenantId} AND o."id" = i."obligationId"
        WHERE o."obligationKind" = 'PAYROLL'`;
    return new Set(rows.map((r) => r.matchId));
}

export async function readErpExportPage(db: PrismaTx, scope: ModuleExportScope, kind: string, cursor: string | null, take: number): Promise<ModuleExportPage> {
    if (!isErpExportKind(kind)) throw internal(`Unknown ERP export kind: ${kind}`);
    const { tenantId } = scope;
    const where = { tenantId, ...after(cursor) };
    const read = { orderBy: order, take: take + 1 } as const;

    switch (kind) {
        case 'customers': {
            const rows = await db.erpCustomer.findMany({
                where, ...read,
                select: {
                    id: true, customerNumber: true, legalName: true, partyKind: true, countryCode: true, currency: true, status: true, source: true,
                    createdAt: true, updatedAt: true, taxRegistrations,
                },
            });
            return page(rows, take, (r) => ({ ...r, taxRegistrations: registrationsOf(r.taxRegistrations), createdAt: iso(r.createdAt), updatedAt: iso(r.updatedAt) }));
        }
        case 'suppliers': {
            const rows = await db.erpSupplier.findMany({
                where, ...read,
                select: {
                    id: true, supplierNumber: true, legalName: true, partyKind: true, countryCode: true, currency: true, paymentTermsDays: true,
                    status: true, source: true, createdAt: true, updatedAt: true, taxRegistrations,
                },
            });
            return page(rows, take, (r) => ({ ...r, taxRegistrations: registrationsOf(r.taxRegistrations), createdAt: iso(r.createdAt), updatedAt: iso(r.updatedAt) }));
        }
        case 'catalog-items': {
            const rows = await db.erpItem.findMany({
                where, ...read,
                select: {
                    id: true, sku: true, itemLabel: true, itemKind: true, unit: { select: { unitCode: true } }, listPrice: true, currency: true, vatRateBp: true,
                    status: true, source: true, createdAt: true, updatedAt: true,
                },
            });
            return page(rows, take, ({ unit, ...r }) => ({ ...r, unitCode: unit.unitCode, createdAt: iso(r.createdAt), updatedAt: iso(r.updatedAt) }));
        }
        case 'journals': {
            const rows = await db.erpJournal.findMany({
                where: { ...where, ...notPayroll }, ...read,
                select: {
                    id: true, bookId: true, number: true, kind: true, status: true, entryDate: true, documentDate: true, currency: true, memo: true,
                    totalMinor: true, lineCount: true, reversesJournalId: true, correctsJournalId: true, postedAt: true, discardedAt: true, createdAt: true,
                    source: madeFrom, reverses: { select: { source: madeFrom } },
                },
            });
            const salaries = await salaryMatchesInTx(db, tenantId, rows);
            return page(rows, take, ({ totalMinor, reverses: _reverses, ...r }) => ({
                ...r, total: minorAsText(totalMinor), entryDate: day(r.entryDate), documentDate: day(r.documentDate),
                postedAt: iso(r.postedAt), discardedAt: iso(r.discardedAt), createdAt: iso(r.createdAt),
            }), (r) => !salaries.has(matchOf(r) ?? ''));
        }
        case 'journal-lines': {
            const rows = await db.erpJournalLine.findMany({
                where: { ...where, journal: { is: notPayroll } }, ...read,
                select: {
                    id: true, bookId: true, journalId: true, lineNo: true, account: { select: { code: true } }, debitMinor: true, creditMinor: true,
                    amountMinor: true, lineCurrency: true, rate: true, costCenterId: true, projectId: true, departmentId: true,
                    counterpartyKind: true, customerId: true, supplierId: true, documentRef: true, memo: true,
                    journal: { select: { source: madeFrom, reverses: { select: { source: madeFrom } } } },
                },
            });
            const salaries = await salaryMatchesInTx(db, tenantId, rows.map((r) => r.journal));
            return page(rows, take, ({ account, debitMinor, creditMinor, amountMinor, journal: _journal, ...r }) => ({
                ...r, accountCode: account.code, debit: minorAsText(debitMinor), credit: minorAsText(creditMinor), amount: minorAsText(amountMinor),
            }), (r) => !salaries.has(matchOf(r.journal) ?? ''));
        }
        case 'sales-documents': {
            const rows = await db.erpSalesDocument.findMany({
                where, ...read,
                select: {
                    id: true, bookId: true, kind: true, status: true, advance: true, relatesToDocumentId: true, documentNumber: true, taxPointDay: true,
                    issueDay: true, dueDay: true, currency: true, customerId: true, sellerJson: true, buyerJson: true, linesJson: true, netMinor: true,
                    vatMinor: true, grossMinor: true, eurRate: true, eurRateDay: true, eurRateSource: true, contentHash: true, journalId: true, issuedAt: true,
                    createdAt: true,
                },
            });
            return page(rows, take, ({ netMinor, vatMinor, grossMinor, sellerJson, buyerJson, linesJson, ...r }) => ({
                ...r, seller: sellerJson, buyer: buyerJson,
                lines: storedSaleLines(linesJson).map((l) => ({ label: l.label, vatRateBp: l.vatRateBp, net: minorAsText(l.netMinor) })),
                net: minorAsText(netMinor), vat: minorAsText(vatMinor), gross: minorAsText(grossMinor),
                taxPointDay: day(r.taxPointDay), issueDay: day(r.issueDay), dueDay: day(r.dueDay), eurRateDay: day(r.eurRateDay), issuedAt: iso(r.issuedAt),
                createdAt: iso(r.createdAt),
            }));
        }
        case 'supplier-bills': {
            const rows = await db.erpSupplierBill.findMany({
                where, ...read,
                select: {
                    id: true, bookId: true, supplierId: true, status: true, billNumber: true, documentDay: true, dueDay: true, currency: true,
                    linesJson: true, netMinor: true, vatMinor: true, grossMinor: true, expenseAccountCode: true, duplicateOfBillId: true, rejectCode: true,
                    fileSha256: true, journalId: true, decidedAt: true, createdAt: true,
                },
            });
            return page(rows, take, ({ netMinor, vatMinor, grossMinor, linesJson, ...r }) => ({
                ...r, lines: storedBillLines(linesJson ?? []).map((l) => ({ vatRateBp: l.vatRateBp, net: minorAsText(l.netMinor) })),
                net: amount(netMinor), vat: amount(vatMinor), gross: amount(grossMinor),
                documentDay: day(r.documentDay), dueDay: day(r.dueDay), decidedAt: iso(r.decidedAt), createdAt: iso(r.createdAt),
            }));
        }
        case 'open-items': {
            const rows = await db.erpOpenItem.findMany({
                where, ...read,
                select: {
                    id: true, bookId: true, journalId: true, lineId: true, line: { select: { account: { select: { code: true } } } }, counterpartyKind: true, customerId: true,
                    supplierId: true, documentRef: true, signedMinor: true, currency: true, entryDate: true,
                },
            });
            return page(rows, take, ({ line, signedMinor, ...r }) => ({ ...r, accountCode: line.account.code, amount: minorAsText(signedMinor), entryDate: day(r.entryDate) }));
        }
        case 'stock-movements': {
            const rows = await db.erpStockMovement.findMany({
                where, ...read,
                select: {
                    id: true, movementNumber: true, kind: true, warehouseId: true, warehouseCode: true, occurredAt: true, sourceKind: true, sourceId: true,
                    orderReference: true, documentRef: true, reversesMovementId: true, lineCount: true, recordedAt: true,
                    lines: {
                        select: {
                            lineNo: true, itemId: true, itemSku: true, binCode: true, lotCode: true, serialCode: true, onHandDelta: true, reservedDelta: true,
                            quantityText: true, unitCode: true,
                        },
                        orderBy: { lineNo: 'asc' }, take: ERP_STOCK_LINES_MAX,
                    },
                },
            });
            return page(rows, take, (r) => ({
                ...r, occurredAt: iso(r.occurredAt), recordedAt: iso(r.recordedAt),
                lines: r.lines.map(({ quantityText, onHandDelta, reservedDelta, ...l }) => ({
                    ...l, quantity: quantityText, onHandDelta: onHandDelta.toFixed(), reservedDelta: reservedDelta.toFixed(),
                })),
            }));
        }
    }
}
