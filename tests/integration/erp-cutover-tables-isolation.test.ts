/**
 * P27 — NO WORKSPACE READS ANOTHER'S MOVE TO ERP (Inflect Business), against the
 * real database with row-level security live: the records a company brought from
 * its former system, the month it ran beside it, who switched ERP on and what a
 * restore lost, all sixteen tables. One row of each is written for the first
 * workspace; the second one, through its own context, sees none, changes none and
 * writes none in the first one's name, and the first one itself sees none once
 * ERP is not held.
 */
import { Prisma, type PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld } from '../helpers/erp-ledger-fixture';
import { runInTenantContext } from '@/lib/db-context';

const prisma: PrismaClient = prismaTestClient();
const w = ledgerWorld(prisma, 'erpcutiso', { explicitT1: true });

/** The rows, parents first. A row's id is its own table's name. */
function rows(tenantId: string, a: string): Array<[string, Record<string, unknown>]> {
    const at = new Date('2026-02-01T00:00:00Z');
    const id = (table: string) => `${table}-${tenantId}`;
    const base = (table: string) => ({ id: id(table), tenantId });
    const book = { bookId: 'book-1' };
    const hash = 'a'.repeat(64);
    return [
        ['ErpRehearsalWorkspace', { ...base('ErpRehearsalWorkspace'), markedByUserId: a }],
        ['ErpMigrationPack', { ...base('ErpMigrationPack'), ...book, packNo: 1, contract: 'inflect-erp-migration/1', sourceLabel: 'Former', sourceExportedAt: at, cutoverDay: at, sourceCurrency: 'BGN', createKey: 'k', createFingerprint: 'f', createdByUserId: a }],
        ['ErpMigrationPart', { ...base('ErpMigrationPart'), ...book, packId: id('ErpMigrationPack'), rowKind: 'CUSTOMERS', rowCount: 1, controlJson: {} }],
        ['ErpMigrationRow', { ...base('ErpMigrationRow'), ...book, partId: id('ErpMigrationPart'), rowKind: 'CUSTOMERS', lineNo: 1, sourceId: 'C1', migrationContent: '{}', rowHash: hash }],
        ['ErpPayrollHistoryMonth', { ...base('ErpPayrollHistoryMonth'), ...book, packId: id('ErpMigrationPack'), rowId: id('ErpMigrationRow'), employmentId: 'employment-1', periodCode: '2026-01', historyFigures: '{}', figuresHash: hash, createdByUserId: a }],
        ['ErpParallelRun', { ...base('ErpParallelRun'), ...book, periodId: 'period-1', periodCode: '2026-01', formerSystemLabel: 'Former', openedByUserId: a, createKey: 'k' }],
        ['ErpParallelCheck', { ...base('ErpParallelCheck'), ...book, runId: id('ErpParallelRun'), checkKind: 'SALES', revision: 1, formerFiguresJson: {}, erpFiguresJson: {}, checkResult: 'DIFFERS', contentHash: hash, evidenceReference: 'DOC-1', recordedByUserId: a }],
        ['ErpParallelVariance', { ...base('ErpParallelVariance'), runId: id('ErpParallelRun'), checkId: id('ErpParallelCheck'), lineCode: 'NET', formerAmount: '100', erpAmount: '101', differenceAmount: '1' }],
        ['ErpParallelCertificate', { ...base('ErpParallelCertificate'), ...book, periodCode: '2026-01', certificateJson: {}, certificateHash: hash, certificateSeal: hash, takenByUserId: a }],
        ['ErpCutoverDrill', { ...base('ErpCutoverDrill'), ...book, drillKind: 'NAP_OUTAGE', drillOutcome: 'PASSED', startedAt: at, finishedAt: at, measuresJson: {}, evidenceReference: 'DRILL-1', recordedByUserId: a, createKey: 'k' }],
        ['ErpCutover', { ...base('ErpCutover'), ...book, cutoverNo: 1, cutoverDay: at, createKey: 'k', createFingerprint: 'f', createdByUserId: a }],
        ['ErpCutoverDomain', { ...base('ErpCutoverDomain'), ...book, cutoverId: id('ErpCutover'), domain: 'SALES' }],
        ['ErpCutoverItem', { ...base('ErpCutoverItem'), ...book, cutoverId: id('ErpCutover'), itemCode: 'QUEUES_DRAINED' }],
        ['ErpCutoverSignature', { ...base('ErpCutoverSignature'), cutoverId: id('ErpCutover'), capacity: 'OWNER', signedHash: hash, signedByUserId: a }],
        ['ErpNumberFloor', { ...base('ErpNumberFloor'), ...book, floorNumber: 41, floorCause: 'CUTOVER', causeId: id('ErpCutover') }],
        ['ErpLostEffect', { ...base('ErpLostEffect'), ...book, holdId: 'hold-1', effectKind: 'SALES_DOCUMENT', effectReference: 'doc-1', documentNumber: 41, happenedOn: at }],
    ];
}

type Delegate = {
    create(args: { data: Record<string, unknown> }): Promise<unknown>;
    count(args?: { where: Record<string, unknown> }): Promise<number>;
    updateMany(args: { where: Record<string, unknown>; data: Record<string, unknown> }): Promise<{ count: number }>;
    deleteMany(args: { where: Record<string, unknown> }): Promise<unknown>;
};
const of = (db: object, table: string) => (db as Record<string, Delegate>)[table[0].toLowerCase() + table.slice(1)];
const TABLES = rows('t', 'a').map(([table]) => table);

beforeAll(async () => {
    await w.setUp();
    await prisma.$transaction(async (tx) => {
        // The subject is who reads a row, not how one comes to be.
        await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
        for (const [table, data] of rows(w.T1, w.user.owner)) await of(tx, table).create({ data });
    });
});

afterAll(async () => {
    await w.tearDown([...TABLES].reverse().map((table) => (q) => of(prisma, table).deleteMany(q)));
    await prisma.$disconnect();
});

describe('the tables of a move to ERP, between two workspaces (P27)', () => {
    it('covers every table the migration makes', async () => {
        const declared = await prisma.$queryRaw<Array<{ t: string }>>`
            SELECT table_name AS t FROM information_schema.tables WHERE table_schema = 'public'
              AND (table_name LIKE 'ErpMigration%' OR table_name LIKE 'ErpParallel%' OR table_name LIKE 'ErpCutover%'
                OR table_name IN ('ErpRehearsalWorkspace', 'ErpPayrollHistoryMonth', 'ErpNumberFloor', 'ErpLostEffect'))`;
        expect([...new Set(declared.map((d) => d.t))].sort()).toEqual([...TABLES].sort());
    });

    it.each(TABLES)('%s is its own workspace\'s alone', async (table) => {
        const mine = await w.ctxOf(w.T1, 'owner');
        const theirs = await w.ctxOf(w.T2, 'owner2');
        const id = `${table}-${w.T1}`;
        expect(await runInTenantContext(mine, (db) => of(db, table).count())).toBe(1);
        expect(await runInTenantContext(theirs, (db) => of(db, table).count())).toBe(0);
        // Not even by its id, asked past the application's own filters.
        expect(await runInTenantContext(theirs, (db) => db.$queryRaw`SELECT "id" FROM ${Prisma.raw(`"${table}"`)} WHERE "id" = ${id}`)).toEqual([]);
        expect((await runInTenantContext(theirs, (db) => of(db, table).updateMany({ where: { id }, data: { tenantId: w.T2 } }))).count).toBe(0);
        const data = { ...rows(w.T1, w.user.owner).find(([name]) => name === table)![1], id: `${id}-stolen` };
        await expect(runInTenantContext(theirs, (db) => of(db, table).create({ data }))).rejects.toThrow();
        expect(await of(prisma, table).count({ where: { tenantId: w.T1 } })).toBe(1);
        // A workspace that does not hold ERP reads none of what it wrote.
        expect(await runInTenantContext({ ...mine, heldModules: [] }, (db) => of(db, table).count())).toBe(0);
    });
});
