/**
 * ERP's owner export, page by page (#6956), contract `inflect-erp-export/2`.
 *
 * The Platform's owner export (`src/app-layer/usecases/module-owner-export.ts`) asks who may
 * take the records away, whether they hold the keys a kind needs (`ERP_EXPORT_NEEDS`), and
 * records each page. This file only reads, inside the READ ONLY transaction it is handed.
 *
 * ═══ WHAT IS IN IT ═══
 *
 * Every record ERP keeps, as it is stored: drafts, what was rejected and what was corrected
 * too, since a book is a history. A row says in `record` which sort it is. Its columns are in
 * `src/lib/erp/export/shapes.ts`, and what is left out in `./left-out.ts` beside it.
 *
 * ═══ PAGES ═══
 *
 * A kind holds several sorts of record, read one after another, each by its id. The cursor is
 * the sort and the last id read (`journal:<id>`), so a page can end with one sort and begin
 * the next. Records that hold whole documents come `FEW` at a time, stored files as many as
 * fit in `FILE_BYTES`, and records with rows under them until those are `ROWS_UNDER`
 * (`owner-export-rows.ts`); one at least.
 */
import { Readable } from 'node:stream';

import type { Prisma } from '@prisma/client';

import type { PrismaTx } from '@/lib/db-context';
import { badRequest, internal } from '@/lib/errors/types';
import { PRIVATE_DUTIES } from '@/lib/erp/duties/catalogue';
import * as shapes from '@/lib/erp/export/shapes';
import { ERP_EXPORT_KINDS, type ErpExportKind } from '@/lib/modules/erp/exports';
import type { ModuleExportedBytes, ModuleExportPage, ModuleExportScope } from '@/lib/modules/export-types';

import { fitting, parentsThatFit, type ROWS_OF } from './owner-export-rows';

/** Records with whole documents in them (a closed year, a pay run) in one page. */
const FEW = 10;
/** The bytes of stored files one page stops at. */
export const FILE_BYTES = 8 * 1024 * 1024;

const BY_ID = { id: 'asc' } as const;
const ID = { id: true } as const;

type Row = Record<string, unknown> & { readonly id: string };

/** What a read is given: the workspace, the id after which it starts, and how many to take. */
interface Asked {
    readonly where: { readonly tenantId: string; readonly id?: { readonly gt?: string; readonly in?: string[] } };
    readonly take: number;
}

interface Sort {
    /** The word a row says it is, and the cursor names. */
    readonly record: string;
    /** The rows after the cursor in the order of their id, at most `take` of them. */
    readonly read: (db: PrismaTx, asked: Asked) => Promise<readonly Row[]>;
    readonly few?: true;
    /** Of the ids asked for, how many fit in a page. */
    readonly fit?: (db: PrismaTx, asked: Asked) => Promise<number>;
}

/** A sort whose rows hold a stored file: their sizes are read first. */
function sized(
    record: string,
    sizes: (db: PrismaTx, asked: Asked) => Promise<readonly { id: string; byteLength: number }[]>,
    read: Sort['read'],
): Sort {
    return {
        record,
        read,
        fit: async (db, asked) => fitting((await sizes(db, asked)).map((f) => f.byteLength), FILE_BYTES),
    };
}

/** A sort whose records have as many rows under them as somebody entered: they are counted first. */
function wide(record: keyof typeof ROWS_OF, parents: (db: PrismaTx, asked: Asked) => Promise<readonly { id: string }[]>, read: Sort['read']): Sort {
    return { record, read, fit: async (db, asked) => parentsThatFit(db, asked.where.tenantId, record, await parents(db, asked)) };
}

/** Everybody of the workspace by name, since every other row names a person by their user id. */
async function readMembers(db: PrismaTx, { where, take }: Asked): Promise<Row[]> {
    const rows = await db.tenantMembership.findMany({ where, select: { id: true, userId: true, role: true, status: true, user: { select: { name: true, email: true } } }, orderBy: BY_ID, take });
    return rows.map(({ user, ...m }) => ({ ...m, name: user.name, email: user.email }));
}

/** An employment with whose it is: the person stands in the workspace's directory, which is not ERP's. */
async function readEmployments(db: PrismaTx, { where, take }: Asked): Promise<Row[]> {
    const rows = await db.erpEmployment.findMany({ where, select: shapes.EMPLOYMENT, orderBy: BY_ID, take });
    const people = await db.employee.findMany({
        where: { tenantId: where.tenantId, id: { in: [...new Set(rows.map((r) => r.employeeId))] } },
        select: { id: true, fullName: true, workEmail: true },
        take: rows.length,
    });
    const byId = new Map(people.map((p) => [p.id, p]));
    return rows.map((r) => ({ ...r, employee: byId.get(r.employeeId) ?? null }));
}

/** A supplier's bill with the file it came as, which the export hands out by the bill's id. */
async function readBills(db: PrismaTx, { where, take }: Asked): Promise<Row[]> {
    const { supplierBillFileName } = await import('./supplier-bills');
    const bills = await db.erpSupplierBill.findMany({ where, select: { ...shapes.SUPPLIER_BILL, fileRecordId: true }, orderBy: BY_ID, take });
    const files = await db.fileRecord.findMany({
        where: { tenantId: where.tenantId, id: { in: bills.map((b) => b.fileRecordId) } },
        select: { id: true, scanStatus: true },
        take: bills.length,
    });
    const statusOf = new Map(files.map((f) => [f.id, f.scanStatus]));
    return bills.map(({ fileRecordId, ...bill }) => ({
        ...bill,
        storedFile: { fileName: supplierBillFileName(bill), byteCount: bill.sizeBytes, check: statusOf.get(fileRecordId) === 'INFECTED' ? 'INFECTED' : 'CLEAN' },
    }));
}

/** A file of a stock export for an auditor. Only an approved one is handed out, as on its page in ERP. */
async function readStockExportFiles(db: PrismaTx, { where, take }: Asked): Promise<Row[]> {
    const { stockEvidenceFileName } = await import('./costing/exports');
    const files = await db.erpStockExportFile.findMany({
        where,
        select: { ...shapes.STOCK_EXPORT_FILE, export: { select: { exportStatus: true, progressJson: true } } },
        orderBy: BY_ID,
        take,
    });
    return files.map(({ export: of, ...file }) => ({
        ...file,
        storedFile: of.exportStatus === 'APPROVED' ? { fileName: stockEvidenceFileName(of, file.exportFileName), byteCount: file.byteLength, check: 'CLEAN' } : null,
    }));
}

/**
 * The accounts that say what people earn: every one a pay run posts to, as the payroll map names them now or named
 * them before, and every one a salary is owed on. What stands on them goes out with payroll and not with the books: a
 * pay run, a salary paid by transfer, from the bank's own site or in cash, and whatever takes one back or enters it again.
 */
async function accountsOfPay(db: PrismaTx, tenantId: string): Promise<string[]> {
    const found = await db.$queryRaw<Array<{ id: string }>>`
        SELECT o."ledgerAccountId" AS "id" FROM "ErpPaymentObligation" o WHERE o."tenantId" = ${tenantId} AND o."obligationKind" = 'PAYROLL'
        UNION SELECT a."id" FROM "ErpAccount" a WHERE a."tenantId" = ${tenantId} AND a."controlKind" = 'PAYROLL'
        UNION SELECT n."id" FROM "ErpPayrollPostingMap" m CROSS JOIN LATERAL (VALUES
            (m."wagesExpenseAccountId"), (m."contributionsExpenseAccountId"), (m."netPayAccountId"), (m."incomeTaxAccountId"), (m."stateInsuranceAccountId"),
            (m."supplementaryPensionAccountId"), (m."professionalPensionAccountId"), (m."healthInsuranceAccountId"), (m."netDeductionsAccountId"), (m."voucherTaxAccountId")) AS n("id")
            WHERE m."tenantId" = ${tenantId} AND n."id" IS NOT NULL`;
    return found.map((r) => r.id);
}

/** Which entries of the books are asked for: those with a line on an account of pay, or those without. */
async function entries(onPay: 'some' | 'none', db: PrismaTx, { where }: Asked): Promise<Prisma.ErpJournalWhereInput> {
    // The page's own beginning is said of the lines too: without it the database reads every line before it.
    const line = { tenantId: where.tenantId, accountId: { in: await accountsOfPay(db, where.tenantId) }, ...(where.id ? { journalId: where.id } : {}) };
    return { ...where, lines: onPay === 'some' ? { some: line } : { none: line } };
}

/** The monthly SAF-T file, which holds every entry of the books as filed, and so those of pay too. */
const SAFT_BOOKS = { partKind: 'SAFT_XML', packet: { is: { datasetKind: 'MONTHLY' } } } satisfies Prisma.ErpFilingPacketPartWhereInput;

/** What a company brought over that a page of ERP shows only with a key, or only to whoever reads employments: each goes out with its area. */
const BROUGHT = { bank: 'BANK_CUTOFFS', employment: 'LEAVE_BALANCES', payroll: 'PAYROLL_YTD' } as const;
/** What a restore lost: a document or a filing is the books', a batch of payments the treasury's, and everything else payroll's. */
const LOST = { books: ['SALES_DOCUMENT', 'FILING'], payments: 'PAYMENT_BATCH' } as const;
/** A record of these duties says that somebody was ill or hurt (`PRIVATE_DUTIES`), so it is beside the medical papers and not in `filings`. */
const HEALTH = [...PRIVATE_DUTIES];

/** The sorts of record in each kind, in the order they are read. */
export const SORTS: Readonly<Record<ErpExportKind, readonly Sort[]>> = {
    members: [{ record: 'member', read: readMembers }],
    'parties-and-items': [
        { record: 'customer', read: (db, q) => db.erpCustomer.findMany({ where: q.where, select: shapes.CUSTOMER, orderBy: BY_ID, take: q.take }) },
        wide('supplier', (db, q) => db.erpSupplier.findMany({ where: q.where, select: ID, orderBy: BY_ID, take: q.take }), (db, q) => db.erpSupplier.findMany({ where: q.where, select: shapes.SUPPLIER, orderBy: BY_ID, take: q.take })),
        { record: 'unit', read: (db, q) => db.erpUnit.findMany({ where: q.where, select: shapes.UNIT, orderBy: BY_ID, take: q.take }) },
        { record: 'item', read: (db, q) => db.erpItem.findMany({ where: q.where, select: shapes.ITEM, orderBy: BY_ID, take: q.take }) },
        { record: 'crm-link', read: (db, q) => db.erpCrmMapping.findMany({ where: q.where, select: shapes.CRM_LINK, orderBy: BY_ID, take: q.take }) },
        { record: 'vat-number-check', read: (db, q) => db.erpVatNumberCheck.findMany({ where: q.where, select: shapes.VAT_NUMBER_CHECK, orderBy: BY_ID, take: q.take }) },
    ],
    books: [
        { record: 'book', read: (db, q) => db.erpBook.findMany({ where: q.where, select: shapes.BOOK, orderBy: BY_ID, take: q.take }) },
        { record: 'account', read: (db, q) => db.erpAccount.findMany({ where: q.where, select: shapes.ACCOUNT, orderBy: BY_ID, take: q.take }) },
        { record: 'dimension-value', read: (db, q) => db.erpDimensionValue.findMany({ where: q.where, select: shapes.DIMENSION_VALUE, orderBy: BY_ID, take: q.take }) },
        wide('journal', async (db, q) => db.erpJournal.findMany({ where: await entries('none', db, q), select: ID, orderBy: BY_ID, take: q.take }), async (db, q) => db.erpJournal.findMany({ where: await entries('none', db, q), select: shapes.JOURNAL, orderBy: BY_ID, take: q.take })),
        { record: 'open-item', read: (db, q) => db.erpOpenItem.findMany({ where: q.where, select: shapes.OPEN_ITEM, orderBy: BY_ID, take: q.take }) },
        { record: 'allocation', read: (db, q) => db.erpAllocation.findMany({ where: q.where, select: shapes.ALLOCATION, orderBy: BY_ID, take: q.take }) },
        { record: 'open-item-dispute', read: (db, q) => db.erpOpenItemDispute.findMany({ where: q.where, select: shapes.OPEN_ITEM_DISPUTE, orderBy: BY_ID, take: q.take }) },
        { record: 'due-reminder', read: (db, q) => db.erpDueReminder.findMany({ where: q.where, select: shapes.DUE_REMINDER, orderBy: BY_ID, take: q.take }) },
        { record: 'late-interest-rate', read: (db, q) => db.erpLateInterestRate.findMany({ where: q.where, select: shapes.LATE_INTEREST_RATE, orderBy: BY_ID, take: q.take }) },
    ],
    sales: [
        { record: 'outlet', read: (db, q) => db.erpOutlet.findMany({ where: q.where, select: shapes.OUTLET, orderBy: BY_ID, take: q.take }) },
        wide('sales-order', (db, q) => db.erpSalesOrder.findMany({ where: q.where, select: ID, orderBy: BY_ID, take: q.take }), (db, q) => db.erpSalesOrder.findMany({ where: q.where, select: shapes.SALES_ORDER, orderBy: BY_ID, take: q.take })),
        { record: 'routed-source', read: (db, q) => db.erpRoutedSource.findMany({ where: q.where, select: shapes.ROUTED_SOURCE, orderBy: BY_ID, take: q.take }) },
        { record: 'sales-document', read: (db, q) => db.erpSalesDocument.findMany({ where: q.where, select: shapes.SALES_DOCUMENT, orderBy: BY_ID, take: q.take }) },
    ],
    purchasing: [
        wide('purchase-order', (db, q) => db.erpPurchaseOrder.findMany({ where: q.where, select: ID, orderBy: BY_ID, take: q.take }), (db, q) => db.erpPurchaseOrder.findMany({ where: q.where, select: shapes.PURCHASE_ORDER, orderBy: BY_ID, take: q.take })),
        wide('bill-match', (db, q) => db.erpBillMatch.findMany({ where: q.where, select: ID, orderBy: BY_ID, take: q.take }), (db, q) => db.erpBillMatch.findMany({ where: q.where, select: shapes.BILL_MATCH, orderBy: BY_ID, take: q.take })),
        { record: 'bill-order-statement', read: (db, q) => db.erpBillOrderStatement.findMany({ where: q.where, select: shapes.BILL_ORDER_STATEMENT, orderBy: BY_ID, take: q.take }) },
        { record: 'reorder-rule', read: (db, q) => db.erpReorderRule.findMany({ where: q.where, select: shapes.REORDER_RULE, orderBy: BY_ID, take: q.take }) },
        { record: 'reorder-proposal', read: (db, q) => db.erpReorderProposal.findMany({ where: q.where, select: shapes.REORDER_PROPOSAL, orderBy: BY_ID, take: q.take }) },
    ],
    documents: [
        { record: 'supplier-bill', read: readBills },
        { record: 'stock-export', read: (db, q) => db.erpStockExport.findMany({ where: q.where, select: shapes.STOCK_EXPORT, orderBy: BY_ID, take: q.take }), few: true },
        { record: 'stock-export-file', read: readStockExportFiles, few: true },
    ],
    stock: [
        wide('warehouse', (db, q) => db.erpWarehouse.findMany({ where: q.where, select: ID, orderBy: BY_ID, take: q.take }), (db, q) => db.erpWarehouse.findMany({ where: q.where, select: shapes.WAREHOUSE, orderBy: BY_ID, take: q.take })),
        { record: 'lot', read: (db, q) => db.erpStockLot.findMany({ where: q.where, select: shapes.LOT, orderBy: BY_ID, take: q.take }) },
        { record: 'serial', read: (db, q) => db.erpStockSerial.findMany({ where: q.where, select: shapes.SERIAL, orderBy: BY_ID, take: q.take }) },
        wide('stock-movement', (db, q) => db.erpStockMovement.findMany({ where: q.where, select: ID, orderBy: BY_ID, take: q.take }), (db, q) => db.erpStockMovement.findMany({ where: q.where, select: shapes.STOCK_MOVEMENT, orderBy: BY_ID, take: q.take })),
        { record: 'stock-balance', read: (db, q) => db.erpStockBalance.findMany({ where: q.where, select: shapes.STOCK_BALANCE, orderBy: BY_ID, take: q.take }) },
        { record: 'stock-reservation', read: (db, q) => db.erpStockReservation.findMany({ where: q.where, select: shapes.STOCK_RESERVATION, orderBy: BY_ID, take: q.take }) },
        { record: 'stock-activation', read: (db, q) => db.erpStockActivation.findMany({ where: q.where, select: shapes.STOCK_ACTIVATION, orderBy: BY_ID, take: q.take }) },
        { record: 'stock-correction', read: (db, q) => db.erpStockCorrection.findMany({ where: q.where, select: shapes.STOCK_CORRECTION, orderBy: BY_ID, take: q.take }) },
        wide('stock-transfer', (db, q) => db.erpStockTransfer.findMany({ where: q.where, select: ID, orderBy: BY_ID, take: q.take }), (db, q) => db.erpStockTransfer.findMany({ where: q.where, select: shapes.STOCK_TRANSFER, orderBy: BY_ID, take: q.take })),
    ],
    'stock-value': [
        { record: 'cost-class', read: (db, q) => db.erpCostClass.findMany({ where: q.where, select: shapes.COST_CLASS, orderBy: BY_ID, take: q.take }) },
        { record: 'item-cost-class', read: (db, q) => db.erpItemCostClass.findMany({ where: q.where, select: shapes.ITEM_COST_CLASS, orderBy: BY_ID, take: q.take }) },
        { record: 'warehouse-book', read: (db, q) => db.erpWarehouseBook.findMany({ where: q.where, select: shapes.WAREHOUSE_BOOK, orderBy: BY_ID, take: q.take }) },
        { record: 'cost-policy', read: (db, q) => db.erpCostPolicy.findMany({ where: q.where, select: shapes.COST_POLICY, orderBy: BY_ID, take: q.take }) },
        { record: 'value-pool', read: (db, q) => db.erpValuePool.findMany({ where: q.where, select: shapes.VALUE_POOL, orderBy: BY_ID, take: q.take }) },
        wide('value-entry', (db, q) => db.erpValueEntry.findMany({ where: q.where, select: ID, orderBy: BY_ID, take: q.take }), (db, q) => db.erpValueEntry.findMany({ where: q.where, select: shapes.VALUE_ENTRY, orderBy: BY_ID, take: q.take })),
        { record: 'cost-layer', read: (db, q) => db.erpCostLayer.findMany({ where: q.where, select: shapes.COST_LAYER, orderBy: BY_ID, take: q.take }) },
        { record: 'cost-hold', read: (db, q) => db.erpCostHold.findMany({ where: q.where, select: shapes.COST_HOLD, orderBy: BY_ID, take: q.take }) },
        wide('cost-adjustment', (db, q) => db.erpCostAdjustment.findMany({ where: q.where, select: ID, orderBy: BY_ID, take: q.take }), (db, q) => db.erpCostAdjustment.findMany({ where: q.where, select: shapes.COST_ADJUSTMENT, orderBy: BY_ID, take: q.take })),
        { record: 'value-batch', read: (db, q) => db.erpValueBatch.findMany({ where: q.where, select: shapes.VALUE_BATCH, orderBy: BY_ID, take: q.take }) },
    ],
    assets: [
        { record: 'asset-class', read: (db, q) => db.erpAssetClass.findMany({ where: q.where, select: shapes.ASSET_CLASS, orderBy: BY_ID, take: q.take }) },
        wide('fixed-asset', (db, q) => db.fixedAsset.findMany({ where: q.where, select: ID, orderBy: BY_ID, take: q.take }), (db, q) => db.fixedAsset.findMany({ where: q.where, select: shapes.FIXED_ASSET, orderBy: BY_ID, take: q.take })),
        wide('depreciation-run', (db, q) => db.erpDepreciationRun.findMany({ where: q.where, select: ID, orderBy: BY_ID, take: q.take }), (db, q) => db.erpDepreciationRun.findMany({ where: q.where, select: shapes.DEPRECIATION_RUN, orderBy: BY_ID, take: q.take })),
    ],
    tax: [
        { record: 'tax-filer', read: (db, q) => db.erpTaxFilerProfile.findMany({ where: q.where, select: shapes.TAX_FILER, orderBy: BY_ID, take: q.take }) },
        { record: 'tax-rules-review', read: (db, q) => db.erpTaxRulesetReview.findMany({ where: q.where, select: shapes.TAX_RULES_REVIEW, orderBy: BY_ID, take: q.take }) },
        { record: 'tax-coefficient', read: (db, q) => db.erpTaxCoefficient.findMany({ where: q.where, select: shapes.TAX_COEFFICIENT, orderBy: BY_ID, take: q.take }) },
        { record: 'tax-entry', read: (db, q) => db.erpTaxEntry.findMany({ where: q.where, select: shapes.TAX_ENTRY, orderBy: BY_ID, take: q.take }) },
        { record: 'self-charge-protocol', read: (db, q) => db.erpSelfChargeProtocol.findMany({ where: q.where, select: shapes.SELF_CHARGE_PROTOCOL, orderBy: BY_ID, take: q.take }) },
        { record: 'tax-package', read: (db, q) => db.erpTaxPackage.findMany({ where: q.where, select: shapes.TAX_PACKAGE, orderBy: BY_ID, take: q.take }), few: true },
        sized(
            'tax-package-file',
            (db, q) => db.erpTaxPackageFile.findMany({ where: q.where, select: { id: true, byteLength: true }, orderBy: BY_ID, take: q.take }),
            (db, q) => db.erpTaxPackageFile.findMany({ where: q.where, select: shapes.TAX_PACKAGE_FILE, orderBy: BY_ID, take: q.take }),
        ),
    ],
    filings: [
        { record: 'filing-authority', read: (db, q) => db.erpNapAuthority.findMany({ where: q.where, select: shapes.FILING_AUTHORITY, orderBy: BY_ID, take: q.take }) },
        { record: 'filing-scope', read: (db, q) => db.erpFilingScope.findMany({ where: q.where, select: shapes.FILING_SCOPE, orderBy: BY_ID, take: q.take }) },
        { record: 'filing-obligation', read: (db, q) => db.erpFilingObligation.findMany({ where: q.where, select: shapes.FILING_OBLIGATION, orderBy: BY_ID, take: q.take }) },
        { record: 'filing-packet', read: (db, q) => db.erpFilingPacket.findMany({ where: q.where, select: shapes.FILING_PACKET, orderBy: BY_ID, take: q.take }), few: true },
        sized(
            'filing-packet-part',
            (db, q) => db.erpFilingPacketPart.findMany({ where: { ...q.where, NOT: SAFT_BOOKS }, select: { id: true, byteLength: true }, orderBy: BY_ID, take: q.take }),
            (db, q) => db.erpFilingPacketPart.findMany({ where: { ...q.where, NOT: SAFT_BOOKS }, select: shapes.FILING_PACKET_PART, orderBy: BY_ID, take: q.take }),
        ),
        { record: 'filing-attempt', read: (db, q) => db.erpFilingAttempt.findMany({ where: q.where, select: shapes.FILING_ATTEMPT, orderBy: BY_ID, take: q.take }) },
        { record: 'duty-record', read: (db, q) => db.erpDutyRecord.findMany({ where: { ...q.where, dutyCode: { notIn: HEALTH } }, select: shapes.DUTY_RECORD, orderBy: BY_ID, take: q.take }) },
        { record: 'profit-tax-year', read: (db, q) => db.erpCitYear.findMany({ where: q.where, select: shapes.PROFIT_TAX_YEAR, orderBy: BY_ID, take: q.take }) },
        { record: 'profit-tax-entry', read: (db, q) => db.erpCitEntry.findMany({ where: q.where, select: shapes.PROFIT_TAX_ENTRY, orderBy: BY_ID, take: q.take }) },
        { record: 'profit-tax-company', read: (db, q) => db.erpCitProfile.findMany({ where: q.where, select: shapes.PROFIT_TAX_COMPANY, orderBy: BY_ID, take: q.take }) },
        { record: 'activity-report', read: (db, q) => db.erpActivityReport.findMany({ where: q.where, select: shapes.ACTIVITY_REPORT, orderBy: BY_ID, take: q.take }) },
        { record: 'saft-profile', read: (db, q) => db.erpSaftProfile.findMany({ where: q.where, select: shapes.SAFT_PROFILE, orderBy: BY_ID, take: q.take }) },
        { record: 'saft-party', read: (db, q) => db.erpSaftParty.findMany({ where: q.where, select: shapes.SAFT_PARTY, orderBy: BY_ID, take: q.take }) },
        { record: 'saft-mapping', read: (db, q) => db.erpSaftMapping.findMany({ where: q.where, select: shapes.SAFT_MAPPING, orderBy: BY_ID, take: q.take }) },
    ],
    closing: [
        { record: 'close-run', read: (db, q) => db.erpCloseRun.findMany({ where: q.where, select: shapes.CLOSE_RUN, orderBy: BY_ID, take: q.take }), few: true },
        { record: 'close-import', read: (db, q) => db.erpCloseImport.findMany({ where: q.where, select: shapes.CLOSE_IMPORT, orderBy: BY_ID, take: q.take }) },
        { record: 'period-reopening', read: (db, q) => db.erpPeriodReopening.findMany({ where: q.where, select: shapes.PERIOD_REOPENING, orderBy: BY_ID, take: q.take }) },
        { record: 'reporting-profile', read: (db, q) => db.erpReportingProfile.findMany({ where: q.where, select: shapes.REPORTING_PROFILE, orderBy: BY_ID, take: q.take }) },
        { record: 'statement-mapping', read: (db, q) => db.erpStatementMapping.findMany({ where: q.where, select: shapes.STATEMENT_MAPPING, orderBy: BY_ID, take: q.take }) },
        { record: 'statement-comparative', read: (db, q) => db.erpStatementComparative.findMany({ where: q.where, select: shapes.STATEMENT_COMPARATIVE, orderBy: BY_ID, take: q.take }) },
        { record: 'year-inventory', read: (db, q) => db.erpYearInventory.findMany({ where: q.where, select: shapes.YEAR_INVENTORY, orderBy: BY_ID, take: q.take }) },
        { record: 'owner-decision', read: (db, q) => db.erpOwnerDecision.findMany({ where: q.where, select: shapes.OWNER_DECISION, orderBy: BY_ID, take: q.take }) },
        { record: 'statement-set', read: (db, q) => db.erpStatementSet.findMany({ where: q.where, select: shapes.STATEMENT_SET, orderBy: BY_ID, take: q.take }), few: true },
    ],
    cutover: [
        { record: 'rehearsal-workspace', read: (db, q) => db.erpRehearsalWorkspace.findMany({ where: q.where, select: shapes.REHEARSAL_WORKSPACE, orderBy: BY_ID, take: q.take }) },
        { record: 'migration-pack', read: (db, q) => db.erpMigrationPack.findMany({ where: q.where, select: shapes.MIGRATION_PACK, orderBy: BY_ID, take: q.take }), few: true },
        { record: 'migration-row', read: (db, q) => db.erpMigrationRow.findMany({ where: { ...q.where, rowKind: { notIn: Object.values(BROUGHT) } }, select: shapes.MIGRATION_ROW, orderBy: BY_ID, take: q.take }) },
        { record: 'parallel-run', read: (db, q) => db.erpParallelRun.findMany({ where: q.where, select: shapes.PARALLEL_RUN, orderBy: BY_ID, take: q.take }), few: true },
        { record: 'parallel-certificate', read: (db, q) => db.erpParallelCertificate.findMany({ where: q.where, select: shapes.PARALLEL_CERTIFICATE, orderBy: BY_ID, take: q.take }) },
        { record: 'cutover-drill', read: (db, q) => db.erpCutoverDrill.findMany({ where: q.where, select: shapes.CUTOVER_DRILL, orderBy: BY_ID, take: q.take }) },
        { record: 'cutover', read: (db, q) => db.erpCutover.findMany({ where: q.where, select: shapes.CUTOVER, orderBy: BY_ID, take: q.take }), few: true },
        { record: 'number-floor', read: (db, q) => db.erpNumberFloor.findMany({ where: q.where, select: shapes.NUMBER_FLOOR, orderBy: BY_ID, take: q.take }) },
        { record: 'lost-effect', read: (db, q) => db.erpLostEffect.findMany({ where: { ...q.where, effectKind: { in: [...LOST.books] } }, select: shapes.LOST_EFFECT, orderBy: BY_ID, take: q.take }) },
    ],
    bank: [
        { record: 'migration-row', read: (db, q) => db.erpMigrationRow.findMany({ where: { ...q.where, rowKind: BROUGHT.bank }, select: shapes.MIGRATION_ROW, orderBy: BY_ID, take: q.take }) },
        { record: 'bank-account', read: (db, q) => db.erpBankAccount.findMany({ where: q.where, select: shapes.BANK_ACCOUNT, orderBy: BY_ID, take: q.take }) },
        { record: 'statement-profile', read: (db, q) => db.erpBankStatementProfile.findMany({ where: q.where, select: shapes.STATEMENT_PROFILE, orderBy: BY_ID, take: q.take }) },
        { record: 'bank-statement', read: (db, q) => db.erpBankStatement.findMany({ where: q.where, select: shapes.BANK_STATEMENT, orderBy: BY_ID, take: q.take }) },
        { record: 'bank-statement-line', read: (db, q) => db.erpBankStatementLine.findMany({ where: q.where, select: shapes.BANK_STATEMENT_LINE, orderBy: BY_ID, take: q.take }) },
        { record: 'bank-movement', read: (db, q) => db.erpBankMovement.findMany({ where: q.where, select: shapes.BANK_MOVEMENT, orderBy: BY_ID, take: q.take }) },
        wide('bank-match', (db, q) => db.erpBankMatch.findMany({ where: q.where, select: ID, orderBy: BY_ID, take: q.take }), (db, q) => db.erpBankMatch.findMany({ where: q.where, select: shapes.BANK_MATCH, orderBy: BY_ID, take: q.take })),
    ],
    payments: [
        { record: 'lost-effect', read: (db, q) => db.erpLostEffect.findMany({ where: { ...q.where, effectKind: LOST.payments }, select: shapes.LOST_EFFECT, orderBy: BY_ID, take: q.take }) },
        { record: 'payee', read: (db, q) => db.erpPayee.findMany({ where: { ...q.where, payeeKind: { not: 'EMPLOYEE' } }, select: shapes.PAYEE, orderBy: BY_ID, take: q.take }) },
        { record: 'payment-limit', read: (db, q) => db.erpPaymentLimit.findMany({ where: q.where, select: shapes.PAYMENT_LIMIT, orderBy: BY_ID, take: q.take }) },
        { record: 'payment-obligation', read: (db, q) => db.erpPaymentObligation.findMany({ where: { ...q.where, obligationKind: { not: 'PAYROLL' } }, select: shapes.PAYMENT_OBLIGATION, orderBy: BY_ID, take: q.take }) },
        { ...wide('payment-batch', (db, q) => db.erpPaymentBatch.findMany({ where: { ...q.where, batchKind: { not: 'PAYROLL' } }, select: ID, orderBy: BY_ID, take: q.take }), (db, q) => db.erpPaymentBatch.findMany({ where: { ...q.where, batchKind: { not: 'PAYROLL' } }, select: shapes.PAYMENT_BATCH, orderBy: BY_ID, take: q.take })), few: true },
        { record: 'cash-box', read: (db, q) => db.erpCashBox.findMany({ where: q.where, select: shapes.CASH_BOX, orderBy: BY_ID, take: q.take }) },
        { record: 'cash-voucher', read: async (db, q) => db.erpCashVoucher.findMany({ where: { ...q.where, counterAccountId: { notIn: await accountsOfPay(db, q.where.tenantId) } }, select: shapes.CASH_VOUCHER, orderBy: BY_ID, take: q.take }) },
        { record: 'cash-count', read: (db, q) => db.erpCashCount.findMany({ where: q.where, select: shapes.CASH_COUNT, orderBy: BY_ID, take: q.take }) },
    ],
    // One person's salary, or a tax that tells it: the pages hide each of these from whoever may not read pay.
    'payroll-payments': [
        { record: 'payee', read: (db, q) => db.erpPayee.findMany({ where: { ...q.where, payeeKind: 'EMPLOYEE' }, select: shapes.PAYEE, orderBy: BY_ID, take: q.take }) },
        { record: 'payment-obligation', read: (db, q) => db.erpPaymentObligation.findMany({ where: { ...q.where, obligationKind: 'PAYROLL' }, select: shapes.PAYMENT_OBLIGATION, orderBy: BY_ID, take: q.take }) },
        { ...wide('payment-batch', (db, q) => db.erpPaymentBatch.findMany({ where: { ...q.where, batchKind: 'PAYROLL' }, select: ID, orderBy: BY_ID, take: q.take }), (db, q) => db.erpPaymentBatch.findMany({ where: { ...q.where, batchKind: 'PAYROLL' }, select: shapes.PAYMENT_BATCH, orderBy: BY_ID, take: q.take })), few: true },
        { record: 'cash-voucher', read: async (db, q) => db.erpCashVoucher.findMany({ where: { ...q.where, counterAccountId: { in: await accountsOfPay(db, q.where.tenantId) } }, select: shapes.CASH_VOUCHER, orderBy: BY_ID, take: q.take }) },
    ],
    employment: [
        { record: 'migration-row', read: (db, q) => db.erpMigrationRow.findMany({ where: { ...q.where, rowKind: BROUGHT.employment }, select: shapes.MIGRATION_ROW, orderBy: BY_ID, take: q.take }) },
        wide('employment', (db, q) => db.erpEmployment.findMany({ where: q.where, select: ID, orderBy: BY_ID, take: q.take }), readEmployments),
        { record: 'employment-submission', read: (db, q) => db.erpEmploymentSubmission.findMany({ where: q.where, select: shapes.EMPLOYMENT_SUBMISSION, orderBy: BY_ID, take: q.take }) },
        { record: 'shift', read: (db, q) => db.erpShift.findMany({ where: q.where, select: shapes.SHIFT, orderBy: BY_ID, take: q.take }) },
    ],
    absence: [
        { record: 'absence', read: (db, q) => db.erpAbsence.findMany({ where: q.where, select: shapes.ABSENCE, orderBy: BY_ID, take: q.take }) },
        wide('time-month', (db, q) => db.erpTimeMonthApproval.findMany({ where: q.where, select: ID, orderBy: BY_ID, take: q.take }), (db, q) => db.erpTimeMonthApproval.findMany({ where: q.where, select: shapes.TIME_MONTH, orderBy: BY_ID, take: q.take })),
        { record: 'labour-record', read: (db, q) => db.erpLabourRecord.findMany({ where: q.where, select: shapes.LABOUR_RECORD, orderBy: BY_ID, take: q.take }) },
        { record: 'sick-document', read: (db, q) => db.erpSickDocument.findMany({ where: q.where, select: shapes.SICK_DOCUMENT, orderBy: BY_ID, take: q.take }) },
        { record: 'sick-pay-mandate', read: (db, q) => db.erpNoiMandate.findMany({ where: q.where, select: shapes.SICK_PAY_MANDATE, orderBy: BY_ID, take: q.take }) },
        { record: 'duty-record', read: (db, q) => db.erpDutyRecord.findMany({ where: { ...q.where, dutyCode: { in: HEALTH } }, select: shapes.DUTY_RECORD, orderBy: BY_ID, take: q.take }) },
    ],
    payroll: [
        { record: 'migration-row', read: (db, q) => db.erpMigrationRow.findMany({ where: { ...q.where, rowKind: BROUGHT.payroll }, select: shapes.MIGRATION_ROW, orderBy: BY_ID, take: q.take }) },
        { record: 'payroll-history-month', read: (db, q) => db.erpPayrollHistoryMonth.findMany({ where: q.where, select: shapes.PAYROLL_HISTORY_MONTH, orderBy: BY_ID, take: q.take }) },
        { record: 'lost-effect', read: (db, q) => db.erpLostEffect.findMany({ where: { ...q.where, effectKind: { notIn: [...LOST.books, LOST.payments] } }, select: shapes.LOST_EFFECT, orderBy: BY_ID, take: q.take }) },
        { record: 'payroll-employer', read: (db, q) => db.erpPayrollEmployerProfile.findMany({ where: q.where, select: shapes.PAYROLL_EMPLOYER, orderBy: BY_ID, take: q.take }) },
        { record: 'overtime-agreement', read: (db, q) => db.erpOvertimeAgreement.findMany({ where: q.where, select: shapes.OVERTIME_AGREEMENT, orderBy: BY_ID, take: q.take }) },
        { record: 'payroll-posting', read: (db, q) => db.erpPayrollPostingMap.findMany({ where: q.where, select: shapes.PAYROLL_POSTING, orderBy: BY_ID, take: q.take }) },
        { record: 'payroll-rules-review', read: (db, q) => db.erpPayrollRuleReview.findMany({ where: q.where, select: shapes.PAYROLL_RULES_REVIEW, orderBy: BY_ID, take: q.take }) },
        { record: 'pay-terms', read: (db, q) => db.erpPayTerms.findMany({ where: q.where, select: shapes.PAY_TERMS, orderBy: BY_ID, take: q.take }) },
        { record: 'pay-component', read: (db, q) => db.erpPayComponent.findMany({ where: q.where, select: shapes.PAY_COMPONENT, orderBy: BY_ID, take: q.take }) },
        { record: 'pay-run', read: (db, q) => db.erpPayRun.findMany({ where: q.where, select: shapes.PAY_RUN, orderBy: BY_ID, take: q.take }), few: true },
        wide('journal', async (db, q) => db.erpJournal.findMany({ where: await entries('some', db, q), select: ID, orderBy: BY_ID, take: q.take }), async (db, q) => db.erpJournal.findMany({ where: await entries('some', db, q), select: shapes.JOURNAL, orderBy: BY_ID, take: q.take })),
        sized(
            'filing-packet-part',
            (db, q) => db.erpFilingPacketPart.findMany({ where: { ...q.where, ...SAFT_BOOKS }, select: { id: true, byteLength: true }, orderBy: BY_ID, take: q.take }),
            (db, q) => db.erpFilingPacketPart.findMany({ where: { ...q.where, ...SAFT_BOOKS }, select: shapes.FILING_PACKET_PART, orderBy: BY_ID, take: q.take }),
        ),
    ],
    // What a payslip was reckoned from says when somebody fell ill, and a relief whose child has a disability.
    payslips: [
        { record: 'payslip', read: (db, q) => db.erpPayslip.findMany({ where: q.where, select: shapes.PAYSLIP, orderBy: BY_ID, take: q.take }) },
        { record: 'relief-statement', read: (db, q) => db.erpReliefStatement.findMany({ where: q.where, select: shapes.RELIEF_STATEMENT, orderBy: BY_ID, take: q.take }) },
        // The year says who has a reduced capacity or a child with a disability, as a relief does.
        { record: 'year-settlement', read: (db, q) => db.erpYearSettlement.findMany({ where: q.where, select: shapes.YEAR_SETTLEMENT, orderBy: BY_ID, take: q.take }) },
        { record: 'year-statement', read: (db, q) => db.erpYearStatement.findMany({ where: q.where, select: shapes.YEAR_STATEMENT, orderBy: BY_ID, take: q.take }), few: true },
        sized(
            'official-file',
            (db, q) => db.erpOfficialFile.findMany({ where: { ...q.where, fileSubject: 'YEAR_STATEMENT' }, select: { id: true, byteLength: true }, orderBy: BY_ID, take: q.take }),
            (db, q) => db.erpOfficialFile.findMany({ where: { ...q.where, fileSubject: 'YEAR_STATEMENT' }, select: shapes.OFFICIAL_FILE, orderBy: BY_ID, take: q.take }),
        ),
    ],
    declarations: [
        { record: 'declaration-employer', read: (db, q) => db.erpDeclarationEmployerDetail.findMany({ where: q.where, select: shapes.DECLARATION_EMPLOYER, orderBy: BY_ID, take: q.take }) },
        { record: 'insured-person', read: (db, q) => db.erpInsuredPersonDetail.findMany({ where: { ...q.where, detailKind: { not: 'BENEFIT' } }, select: shapes.INSURED_PERSON, orderBy: BY_ID, take: q.take }) },
        { ...wide('declaration', (db, q) => db.erpDeclaration.findMany({ where: q.where, select: ID, orderBy: BY_ID, take: q.take }), (db, q) => db.erpDeclaration.findMany({ where: q.where, select: shapes.DECLARATION, orderBy: BY_ID, take: q.take })), few: true },
        { record: 'declaration-dispute', read: (db, q) => db.erpDeclarationDispute.findMany({ where: q.where, select: shapes.DECLARATION_DISPUTE, orderBy: BY_ID, take: q.take }) },
        { record: 'declaration-attempt', read: (db, q) => db.erpDeclarationAttempt.findMany({ where: { ...q.where, certificateId: null }, select: shapes.DECLARATION_ATTEMPT, orderBy: BY_ID, take: q.take }) },
        sized(
            'declaration-protocol',
            (db, q) => db.erpDeclarationProtocol.findMany({ where: { ...q.where, attempt: { certificateId: null } }, select: { id: true, byteLength: true }, orderBy: BY_ID, take: q.take }),
            (db, q) => db.erpDeclarationProtocol.findMany({ where: { ...q.where, attempt: { certificateId: null } }, select: shapes.DECLARATION_PROTOCOL, orderBy: BY_ID, take: q.take }),
        ),
        sized(
            'official-file',
            (db, q) => db.erpOfficialFile.findMany({ where: { ...q.where, fileSubject: { notIn: ['NOI_CERTIFICATE', 'YEAR_STATEMENT'] } }, select: { id: true, byteLength: true }, orderBy: BY_ID, take: q.take }),
            (db, q) => db.erpOfficialFile.findMany({ where: { ...q.where, fileSubject: { notIn: ['NOI_CERTIFICATE', 'YEAR_STATEMENT'] } }, select: shapes.OFFICIAL_FILE, orderBy: BY_ID, take: q.take }),
        ),
    ],
    // What goes to НОИ for a sick note or a maternity leave, with the account the benefit is paid to.
    'sick-pay': [
        { record: 'insured-person', read: (db, q) => db.erpInsuredPersonDetail.findMany({ where: { ...q.where, detailKind: 'BENEFIT' }, select: shapes.INSURED_PERSON, orderBy: BY_ID, take: q.take }) },
        { record: 'sick-pay-change', read: (db, q) => db.erpBenefitChange.findMany({ where: q.where, select: shapes.SICK_PAY_CHANGE, orderBy: BY_ID, take: q.take }) },
        { record: 'sick-pay-certificate', read: (db, q) => db.erpNoiCertificate.findMany({ where: q.where, select: shapes.SICK_PAY_CERTIFICATE, orderBy: BY_ID, take: q.take }) },
        { record: 'declaration-attempt', read: (db, q) => db.erpDeclarationAttempt.findMany({ where: { ...q.where, certificateId: { not: null } }, select: shapes.DECLARATION_ATTEMPT, orderBy: BY_ID, take: q.take }) },
        sized(
            'declaration-protocol',
            (db, q) => db.erpDeclarationProtocol.findMany({ where: { ...q.where, attempt: { certificateId: { not: null } } }, select: { id: true, byteLength: true }, orderBy: BY_ID, take: q.take }),
            (db, q) => db.erpDeclarationProtocol.findMany({ where: { ...q.where, attempt: { certificateId: { not: null } } }, select: shapes.DECLARATION_PROTOCOL, orderBy: BY_ID, take: q.take }),
        ),
        sized(
            'official-file',
            (db, q) => db.erpOfficialFile.findMany({ where: { ...q.where, fileSubject: 'NOI_CERTIFICATE' }, select: { id: true, byteLength: true }, orderBy: BY_ID, take: q.take }),
            (db, q) => db.erpOfficialFile.findMany({ where: { ...q.where, fileSubject: 'NOI_CERTIFICATE' }, select: shapes.OFFICIAL_FILE, orderBy: BY_ID, take: q.take }),
        ),
    ],
    'salary-accounts': [
        { record: 'statutory-record', read: (db, q) => db.erpEmployeeStatutoryRecord.findMany({ where: q.where, select: shapes.STATUTORY_RECORD, orderBy: BY_ID, take: q.take }) },
        { record: 'salary-instruction', read: (db, q) => db.erpSalaryInstruction.findMany({ where: q.where, select: shapes.SALARY_INSTRUCTION, orderBy: BY_ID, take: q.take }) },
    ],
};

const badCursor = () => badRequest('The cursor is not one this export gave.', { reason: 'MODULE_EXPORT_BAD_CURSOR' });

/** The sort a cursor names and the id after which it goes on; an empty id is the sort's beginning. */
function startOf(sorts: readonly Sort[], cursor: string | null): { at: number; after: string } {
    if (cursor === null) return { at: 0, after: '' };
    const colon = cursor.indexOf(':');
    const at = sorts.findIndex((s) => s.record === cursor.slice(0, colon));
    if (colon < 1 || at < 0) throw badCursor();
    return { at, after: cursor.slice(colon + 1) };
}

const isKind = (kind: string): kind is ErpExportKind => (ERP_EXPORT_KINDS as readonly string[]).includes(kind);

/** One page of one kind, at most `take` rows. */
export async function readErpExportPage(db: PrismaTx, scope: ModuleExportScope, kind: string, cursor: string | null, take: number): Promise<ModuleExportPage> {
    if (!isKind(kind)) throw internal(`Unknown ERP export kind: ${kind}`);
    const sorts = SORTS[kind];
    let { at, after } = startOf(sorts, cursor);
    const rows: Record<string, unknown>[] = [];
    for (; at < sorts.length; at += 1, after = '') {
        const sort = sorts[at]!;
        if (rows.length >= take) return { rows, nextCursor: `${sort.record}:` };
        const where = { tenantId: scope.tenantId, ...(after === '' ? {} : { id: { gt: after } }) };
        const most = Math.min(take - rows.length, sort.few ? FEW : take);
        const want = sort.fit ? Math.min(most, await sort.fit(db, { where, take: most })) : most;
        // One past the page, to know whether more follow.
        const found = await sort.read(db, { where, take: want + 1 });
        const page = found.slice(0, want);
        for (const row of page) rows.push({ record: sort.record, ...shapes.plainRow(row) });
        if (found.length > want) return { rows, nextCursor: `${sort.record}:${page[page.length - 1]!.id}` };
    }
    return { rows, nextCursor: null };
}

/**
 * One file of `documents`, for the Platform's door to hand out: what a supplier's bill came as, or a
 * file of an approved stock export. Its hash is checked as it is read.
 */
export async function findErpExportFile(db: PrismaTx, scope: ModuleExportScope, fileId: string): Promise<{ read: () => Promise<ModuleExportedBytes> } | null> {
    const { findSupplierBillFile } = await import('./supplier-bills');
    const bill = await findSupplierBillFile(db, scope.tenantId, fileId);
    if (bill) {
        return {
            read: async () => {
                const { bytes, fileName } = await bill.read();
                return { kind: 'stream', body: Readable.from([bytes]), byteCount: bytes.length, fileName };
            },
        };
    }
    const { findStockEvidenceFile } = await import('./costing/exports');
    const evidence = await findStockEvidenceFile(db, scope.tenantId, fileId);
    return evidence && { read: async () => ({ kind: 'stream', ...(await evidence.read()) }) };
}
