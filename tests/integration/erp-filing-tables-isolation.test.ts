/**
 * P19 — NO WORKSPACE READS ANOTHER'S TAX FILINGS (Inflect Business), against
 * the real database with row-level security live: scope decisions, corporate
 * tax facts, SAF-T details, prepared filings and their submissions, all eleven
 * tables. One row of each is written for the first workspace; the second one,
 * through its own context, sees none, changes none and writes none in the
 * first one's name, and the first one itself sees none once ERP is not held.
 */
import { Prisma, type PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld } from '../helpers/erp-ledger-fixture';
import { runInTenantContext } from '@/lib/db-context';

const prisma: PrismaClient = prismaTestClient();
const w = ledgerWorld(prisma, 'erpfiso', { explicitT1: true });

/** The rows, parents first. A row's id is its own table's name. */
function rows(tenantId: string, a: string, b: string): Array<[string, Record<string, unknown>]> {
    const at = new Date('2026-02-01T00:00:00Z');
    const id = (table: string) => `${table}-${tenantId}`;
    const base = (table: string) => ({ id: id(table), tenantId });
    const book = { bookId: 'book-1' };
    const command = (table: string) => ({ commandId: `cmd-${table}`, commandHash: 'h' });
    const hash = 'a'.repeat(64);
    return [
        ['ErpFilingScope', { ...base('ErpFilingScope'), ...book, ...command('ErpFilingScope'), filingService: 'SAF_T', revision: 1, scopeDecision: 'IN_SCOPE', effectiveFrom: at, basisCode: 'LARGE_2023', scopeFactsJson: {}, proofRef: 'DMS-1', proofSha256: hash, rulesetVersion: 'R/1', rulesetHash: hash, scopeStatus: 'APPROVED', statedByUserId: a, decidedByUserId: b, decidedAt: at }],
        ['ErpFilingApproverSetting', { ...base('ErpFilingApproverSetting'), ...book, revision: 1, secondApprover: false, changedByUserId: a }],
        ['ErpCitYear', { ...base('ErpCitYear'), ...book, taxYear: 2026, citFactsJson: {}, statedByUserId: a, updatedByUserId: a }],
        ['ErpCitEntry', { ...base('ErpCitEntry'), ...book, ...command('ErpCitEntry'), taxYear: 2026, entryKind: 'ADJUSTMENT', entryCode: '7092', amountMinor: 200000, proofRef: 'DMS-2', citExplanation: 'A fine', entryStatus: 'ACTIVE', statedByUserId: a }],
        ['ErpActivityReport', { ...base('ErpActivityReport'), ...book, ...command('ErpActivityReport'), fiscalYear: 2026, revision: 1, reportKind: 'OUTSIDE', reportStatus: 'FILED', preparedByUserId: a, incomingNumber: 'NSI-1', filedOn: at, filedByUserId: a, proofRef: 'DMS-3', proofSha256: hash }],
        ['ErpYearInventory', { ...base('ErpYearInventory'), ...book, ...command('ErpYearInventory'), fiscalYear: 2026, revision: 1, inventoryKind: 'EXEMPT_SMALL', netSalesMinor: '0', proofRef: 'DMS-4', proofSha256: hash, statedByUserId: a }],
        ['ErpOwnerDecision', { ...base('ErpOwnerDecision'), ...book, ...command('ErpOwnerDecision'), fiscalYear: 2026, decisionNo: 1, setId: 'set-1', setHash: hash, resultMinor: '0', allocationsJson: [], decidedOn: at, proofRef: 'DMS-5', proofSha256: hash, statedByUserId: a }],
        ['ErpCitProfile', { ...base('ErpCitProfile'), ...book, revision: 1, citProfileJson: '{}', changedByUserId: a }],
        ['ErpSaftProfile', { ...base('ErpSaftProfile'), ...book, revision: 1, saftProfileJson: '{}', changedByUserId: a }],
        ['ErpSaftParty', { ...base('ErpSaftParty'), ...book, partyKind: 'CUSTOMER', partyId: 'c-1', revision: 1, saftPartyJson: '{}', changedByUserId: a }],
        ['ErpSaftMapping', { ...base('ErpSaftMapping'), ...book, mappingKind: 'ACCOUNT', sourceKey: '411', targetCode: '411', revision: 1, changedByUserId: a }],
        ['ErpFilingPacket', { ...base('ErpFilingPacket'), ...book, ...command('ErpFilingPacket'), filingService: 'SAF_T', datasetKind: 'MONTHLY', periodLabel: '2026-01', revision: 1, packetStatus: 'BUILDING', rulesetVersion: 'R/1', rulesetHash: hash, sourceHash: hash, buildJson: {}, contributorUserIds: [a], preparedByUserId: a }],
        ['ErpFilingPacketPart', { ...base('ErpFilingPacketPart'), packetId: id('ErpFilingPacket'), partKind: 'SAFT_XML', partNo: 1, partSha256: hash, byteLength: 3, recordCount: 0, filingPartBase64: 'YWJj' }],
        ['ErpFilingAttempt', { ...base('ErpFilingAttempt'), ...book, ...command('ErpFilingAttempt'), filingId: 'filing-1', packetId: id('ErpFilingPacket'), packetHash: hash, filingService: 'SAF_T', adapterCode: 'NAP_SAFT_PORTAL/1', attemptChannel: 'PORTAL_HANDOFF', attemptNo: 1, attemptStatus: 'READY', ownerUserId: a, authorityId: 'authority-1', createdByUserId: a }],
        ['ErpFilingAttemptEvent', { ...base('ErpFilingAttemptEvent'), ...command('ErpFilingAttemptEvent'), attemptId: id('ErpFilingAttempt'), attemptVersion: 1, eventKind: 'PREPARED', toStatus: 'READY', occurredAt: at, acquisition: 'INFLECT', outcomeCodes: [], ownerUserId: a, recordedByUserId: a }],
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

describe('the tables of a tax filing, between two workspaces (P19)', () => {
    it('covers every table the schema file declares', async () => {
        const declared = await prisma.$queryRaw<Array<{ t: string }>>`
            SELECT table_name AS t FROM information_schema.tables WHERE table_schema = 'public'
              AND (table_name LIKE 'ErpCit%' OR table_name LIKE 'ErpSaft%' OR (table_name LIKE 'ErpFiling%' AND table_name <> 'ErpFilingObligation')
                OR table_name IN ('ErpActivityReport', 'ErpYearInventory', 'ErpOwnerDecision'))`;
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
