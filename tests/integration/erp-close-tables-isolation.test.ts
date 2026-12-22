/**
 * P18 — NO WORKSPACE READS ANOTHER'S CLOSE (Inflect Business), against the
 * real database with row-level security live: the fixed-asset register, the
 * month closes and the annual statements, all twenty tables. One row of each
 * is written for the first workspace; the second one, through its own
 * context, sees none, changes none and writes none in the first one's name,
 * and the first one itself sees none once ERP is not held.
 */
import { Prisma, type PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld } from '../helpers/erp-ledger-fixture';
import { runInTenantContext } from '@/lib/db-context';

const prisma: PrismaClient = prismaTestClient();
const w = ledgerWorld(prisma, 'erpiso', { explicitT1: true });

/** The rows, parents first. A row's id is its own table's name. */
function rows(tenantId: string, a: string, b: string): Array<[string, Record<string, unknown>]> {
    const at = new Date('2026-01-31T00:00:00Z');
    const base = (table: string) => ({ id: `${table}-${tenantId}`, tenantId });
    const id = (table: string) => `${table}-${tenantId}`;
    const book = { bookId: 'book-1' };
    const command = (table: string) => ({ commandId: `cmd-${table}`, commandHash: 'h' });
    const hash = 'a'.repeat(64);
    return [
        ['ErpAssetClass', { ...base('ErpAssetClass'), ...book, code: 'COMP', label: 'Computers', costAccount: '206', accumulatedAccount: '241', expenseAccount: '603', impairmentAccount: '608', gainAccount: '705', lossAccount: '609', usefulLifeMonths: 24, taxCategory: 'V', createdByUserId: a }],
        ['FixedAsset', { ...base('FixedAsset'), ...book, ...command('FixedAsset'), assetNumber: 1, label: 'Laptop', classId: id('ErpAssetClass'), currency: 'EUR', sourceKind: 'OPENING', sourceReference: 'OLD-1', acquiredOn: at, inServiceOn: at, costMinor: 1000, accountsJson: {}, contentHash: hash, preparedByUserId: a }],
        ['FixedAssetComponent', { ...base('FixedAssetComponent'), assetId: id('FixedAsset'), componentNo: 1, label: 'Whole', costMinor: 1000 }],
        ['FixedAssetSchedule', { ...base('FixedAssetSchedule'), assetId: id('FixedAsset'), componentId: id('FixedAssetComponent'), schedulePurpose: 'BOOK', revision: 1, depreciationMethod: 'STRAIGHT_LINE', depreciableMinor: 1000, residualMinor: 0, lifeMonths: 10, firstPeriod: '2026-02' }],
        ['FixedAssetAllocation', { ...base('FixedAssetAllocation'), assetId: id('FixedAsset'), revision: 1, fromPeriod: '2026-02', sharesJson: [] }],
        ['FixedAssetEvent', { ...base('FixedAssetEvent'), ...book, ...command('FixedAssetEvent'), assetId: id('FixedAsset'), eventNo: 1, eventKind: 'TRANSFER', effectiveOn: at, contentJson: {}, evidenceReference: 'DMS-1', proposedByUserId: a }],
        ['ErpDepreciationRun', { ...base('ErpDepreciationRun'), ...book, ...command('ErpDepreciationRun'), periodCode: '2026-02', runNo: 1, currency: 'EUR', contentHash: hash, bookTotalMinor: 100, taxTotalMinor: 0, preparedByUserId: a }],
        ['ErpDepreciationLine', { ...base('ErpDepreciationLine'), runId: id('ErpDepreciationRun'), assetId: id('FixedAsset'), componentId: id('FixedAssetComponent'), schedulePurpose: 'BOOK', periodCode: '2026-02', amountMinor: 100, cumulativeMinor: 100 }],
        ['ErpCloseApproverSetting', { ...base('ErpCloseApproverSetting'), ...book, revision: 1, secondApprover: false, changedByUserId: a }],
        ['ErpCloseRun', { ...base('ErpCloseRun'), ...book, ...command('ErpCloseRun'), periodId: 'period-1', periodCode: '2026-01', revision: 1, currency: 'EUR', yearEnd: false, startedByUserId: a }],
        ['ErpCloseSnapshot', { ...base('ErpCloseSnapshot'), closeRunId: id('ErpCloseRun'), snapshotNo: 1, frozenJson: {}, frozenHash: hash, differencesJson: [], frozenByUserId: a }],
        ['ErpCloseItem', { ...base('ErpCloseItem'), closeRunId: id('ErpCloseRun'), itemCode: 'UNPOSTED', itemKind: 'SOURCE' }],
        ['ErpCloseImport', { ...base('ErpCloseImport'), ...book, ...command('ErpCloseImport'), periodCode: '2026-01', sourceCode: 'BANK', revision: 1, currency: 'EUR', balancesJson: [], pendingJson: [], pendingCount: 0, evidenceReference: 'DMS-2', contentHash: hash, preparedByUserId: a }],
        ['ErpCloseAdjustment', { ...base('ErpCloseAdjustment'), ...book, ...command('ErpCloseAdjustment'), closeRunId: id('ErpCloseRun'), periodCode: '2026-01', adjustmentNo: 1, adjustmentKind: 'ACCRUAL', contentJson: {}, contentHash: hash, evidenceReference: 'DMS-3', proposedByUserId: a }],
        ['ErpPeriodReopening', { ...base('ErpPeriodReopening'), ...book, ...command('ErpPeriodReopening'), periodId: 'period-1', periodCode: '2026-01', periodVersion: 2, requestCode: 'ERROR_FOUND', evidenceReference: 'DMS-4', requestedByUserId: a }],
        ['ErpReportingProfile', { ...base('ErpReportingProfile'), ...book, ...command('ErpReportingProfile'), fiscalYear: 2026, revision: 1, framework: 'NAS', entitySize: 'SMALL', auditRequired: false, activityStatus: 'ACTIVE', groupPosition: 'NONE', componentsJson: [], evidenceReference: 'DMS-5', contentHash: hash, preparedByUserId: a }],
        ['ErpStatementMapping', { ...base('ErpStatementMapping'), ...book, accountCode: '503', revision: 1, cashFlowLine: 'CF.A', createdByUserId: a }],
        ['ErpStatementComparative', { ...base('ErpStatementComparative'), ...book, ...command('ErpStatementComparative'), fiscalYear: 2025, revision: 1, sourceCurrency: 'BGN', linesJson: [], evidenceReference: 'DMS-6', contentHash: hash, preparedByUserId: a }],
        ['ErpStatementSet', { ...base('ErpStatementSet'), ...book, ...command('ErpStatementSet'), fiscalYear: 2026, revision: 1, statementBasis: 'FINAL', framework: 'NAS', currency: 'EUR', profileId: id('ErpReportingProfile'), profileHash: hash, closeRunIds: [], inputHash: hash, statementsJson: {}, comparativesJson: {}, bridgeJson: [], unmappedJson: [], checksJson: [], differencesJson: [], blockerCount: 0, contentHash: hash, setStatus: 'APPROVED', preparedByUserId: a, submittedByUserId: a, submittedAt: at, approvedByUserId: b, approvedAt: at }],
        ['ErpStatementSignature', { ...base('ErpStatementSignature'), setId: id('ErpStatementSet'), signerRole: 'MANAGER', setContentHash: hash, signedOn: at, evidenceReference: 'DMS-7', evidenceSha256: hash, recordedByUserId: a }],
        ['ErpPublicationPackage', { ...base('ErpPublicationPackage'), ...book, ...command('ErpPublicationPackage'), fiscalYear: 2026, setId: id('ErpStatementSet'), packageNo: 1, manifestJson: {}, manifestHash: hash, preparedByUserId: a }],
    ];
}

type Delegate = {
    create(args: { data: Record<string, unknown> }): Promise<unknown>;
    count(args?: { where: Record<string, unknown> }): Promise<number>;
    deleteMany(args: { where: Record<string, unknown> }): Promise<unknown>;
};
const of = (db: object, table: string) => (db as Record<string, Delegate>)[table[0].toLowerCase() + table.slice(1)];
const TABLES = rows('t', 'a', 'b').map(([table]) => table);

beforeAll(async () => {
    await w.setUp();
    await prisma.$transaction(async (tx) => {
        // The subject is who reads a row, not how one comes to be.
        await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
        for (const [table, data] of rows(w.T1, w.user.owner, w.user.controller)) await of(tx, table).create({ data });
    });
});

afterAll(async () => {
    await w.tearDown([...TABLES].reverse().map((table) => (q) => of(prisma, table).deleteMany(q)));
    await prisma.$disconnect();
});

describe('the tables of a close, between two workspaces (P18)', () => {
    it('covers every table the three schema files declare', async () => {
        const declared = await prisma.$queryRaw<Array<{ t: string }>>`
            SELECT table_name AS t FROM information_schema.tables WHERE table_schema = 'public'
              AND (table_name LIKE 'ErpAsset%' OR table_name LIKE 'FixedAsset%' OR table_name LIKE 'ErpDepreciation%' OR table_name LIKE 'ErpClose%'
                OR table_name LIKE 'ErpPeriodReopening%' OR table_name LIKE 'ErpReporting%' OR table_name LIKE 'ErpStatement%' OR table_name LIKE 'ErpPublication%')`;
        expect(declared.map((d) => d.t).sort()).toEqual([...TABLES].sort());
    });

    it.each(TABLES)('%s is its own workspace\'s alone', async (table) => {
        const mine = await w.ctxOf(w.T1, 'owner');
        const theirs = await w.ctxOf(w.T2, 'owner2');
        const id = `${table}-${w.T1}`;
        expect(await runInTenantContext(mine, (db) => of(db, table).count())).toBe(1);
        expect(await runInTenantContext(theirs, (db) => of(db, table).count())).toBe(0);
        // Not even by its id, asked past the application's own filters.
        expect(await runInTenantContext(theirs, (db) => db.$queryRaw`SELECT "id" FROM ${Prisma.raw(`"${table}"`)} WHERE "id" = ${id}`)).toEqual([]);
        const data = { ...rows(w.T1, w.user.owner, w.user.controller).find(([name]) => name === table)![1], id: `${id}-stolen` };
        await expect(runInTenantContext(theirs, (db) => of(db, table).create({ data }))).rejects.toThrow();
        expect(await of(prisma, table).count({ where: { tenantId: w.T1 } })).toBe(1);
        // A workspace that does not hold ERP reads none of what it wrote.
        expect(await runInTenantContext({ ...mine, heldModules: [] }, (db) => of(db, table).count())).toBe(0);
    });
});
