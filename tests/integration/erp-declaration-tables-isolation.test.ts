/**
 * P24 — NO WORKSPACE READS ANOTHER'S PAYROLL DECLARATIONS (Inflect Business),
 * against the real database with row-level security live: what НАП and НОИ were
 * told, by whose mandate, on which sick note, and what came back, all fourteen
 * tables. One row of each is written for the first workspace; the second one,
 * through its own context, sees none, changes none and writes none in the
 * first one's name, and the first one itself sees none once ERP is not held.
 */
import { Prisma, type PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld } from '../helpers/erp-ledger-fixture';
import { runInTenantContext } from '@/lib/db-context';

const prisma: PrismaClient = prismaTestClient();
const w = ledgerWorld(prisma, 'erpdeciso', { explicitT1: true });

/** The rows, parents first. A row's id is its own table's name. */
function rows(tenantId: string, a: string, b: string): Array<[string, Record<string, unknown>]> {
    const at = new Date('2026-02-01T00:00:00Z');
    const id = (table: string) => `${table}-${tenantId}`;
    const base = (table: string) => ({ id: id(table), tenantId });
    const book = { bookId: 'book-1' };
    const person = { employmentId: 'employment-1' };
    const command = (table: string) => ({ commandId: `cmd-${table}`, commandHash: 'h' });
    const hash = 'a'.repeat(64);
    return [
        ['ErpInsuredPersonDetail', { ...base('ErpInsuredPersonDetail'), ...person, detailKind: 'DECLARATION', insuredDetails: '{}', detailHash: hash, updatedByUserId: a }],
        ['ErpDeclarationEmployerDetail', { ...base('ErpDeclarationEmployerDetail'), ...book, activityRow: '62', updatedByUserId: a }],
        ['ErpDeclaration', { ...base('ErpDeclaration'), ...book, ...command('ErpDeclaration'), declarationKind: 'CONTRIBUTIONS', periodLabel: '2026-01', sequence: 1, declarationStatus: 'DRAFT', dueOn: at, sourceHash: hash, contentHash: hash, rulesCode: 'R/1', rulesHash: hash, sourceRunIds: [], peopleCount: 1, recordCount: 1, columnCount: 1, findingsJson: [], blockerCount: 0, warningCodes: [], acceptedWarnings: [], preparedByUserId: a }],
        ['ErpDeclarationRecord', { ...base('ErpDeclarationRecord'), ...person, declarationId: id('ErpDeclaration'), recordPosition: 1, recordCode: 'INITIAL', recordPayload: '{}', recordHash: hash, recordKeyHash: hash, resultCodes: [] }],
        ['ErpDeclarationColumn', { ...base('ErpDeclarationColumn'), declarationId: id('ErpDeclaration'), columnPosition: 1, columnCode: 'REGULAR', paymentCode: '5', columnMonth: '2026-01', columnDay: at, columnPayload: '{}', columnHash: hash, resultCodes: [] }],
        ['ErpDeclarationLiability', { ...base('ErpDeclarationLiability'), declarationId: id('ErpDeclaration'), liability: 'INCOME_TAX', amountMinor: 1000, dueOn: at }],
        ['ErpDeclarationDispute', { ...base('ErpDeclarationDispute'), ...book, declarationKind: 'CONTRIBUTIONS', periodLabel: '2026-01', openCode: 'RESULT_UNCLEAR', openedByUserId: a }],
        ['ErpSickDocument', { ...base('ErpSickDocument'), ...book, ...person, ...command('ErpSickDocument'), documentKind: 'BENEFIT_APPLICATION', presentedOn: at, dueOn: new Date('2026-02-10T00:00:00Z'), sickDocumentDetails: '{}', sickNumberHash: hash, sickDocumentHash: hash, recordedByUserId: a }],
        ['ErpBenefitChange', { ...base('ErpBenefitChange'), ...book, ...person, ...command('ErpBenefitChange'), documentId: id('ErpSickDocument'), receivedOn: at, dueOn: new Date('2026-02-10T00:00:00Z'), benefitChangeDetails: '{}', changeHash: hash, recordedByUserId: a }],
        ['ErpNoiMandate', { ...base('ErpNoiMandate'), ...book, ...command('ErpNoiMandate'), signerUserId: b, evidenceReference: 'DMS-1', evidenceSha256: hash, validFrom: at, requestedByUserId: a }],
        ['ErpNoiCertificate', { ...base('ErpNoiCertificate'), ...book, ...person, ...command('ErpNoiCertificate'), documentId: id('ErpSickDocument'), annex: 'ANNEX_10', recordCode: 'PRESENT', sequence: 1, certificatePayload: '{}', contentHash: hash, keyHash: hash, sourceHash: hash, warningCodes: [], acceptedWarnings: [], dueOn: at, preparedByUserId: a, resultCodes: [] }],
        ['ErpDeclarationAttempt', { ...base('ErpDeclarationAttempt'), ...book, ...command('ErpDeclarationAttempt'), attemptService: 'NAP_D1', declarationId: id('ErpDeclaration'), attemptNo: 1, attemptStatus: 'READY', contentHash: hash, adapterCode: 'NAP_PORTAL/1', attemptChannel: 'PORTAL_HANDOFF', ownerUserId: a, authorityId: 'authority-1', createdByUserId: a }],
        ['ErpDeclarationAttemptEvent', { ...base('ErpDeclarationAttemptEvent'), ...command('ErpDeclarationAttemptEvent'), attemptId: id('ErpDeclarationAttempt'), attemptVersion: 1, eventKind: 'PREPARED', toStatus: 'READY', occurredAt: at, acquisition: 'INFLECT', outcomeCodes: [], ownerUserId: a, recordedByUserId: a }],
        ['ErpDeclarationProtocol', { ...base('ErpDeclarationProtocol'), attemptId: id('ErpDeclarationAttempt'), protocolSha256: hash, protocolMediaType: 'text/plain', byteLength: 3, protocolBase64: 'YWJj', recordedByUserId: a }],
        ['ErpOfficialFile', { ...base('ErpOfficialFile'), ...book, fileSubject: 'DECLARATION', subjectId: id('ErpDeclaration'), layoutCode: 'NAP_D1', layoutSha256: hash, writerCode: 'w/1', contentHash: 'h', officialName: 'F.TXT', fileSha256: hash, byteLength: 3, officialFileBase64: 'YWJj', producedByUserId: a }],
        ['ErpYearSettlement', { ...base('ErpYearSettlement'), ...book, ...command('ErpYearSettlement'), employeeId: 'employee-1', taxYear: 2026, revision: 1, settlementStatus: 'PREPARED', mainEmployer: true, yearFacts: '{}', yearFigures: '{}', sourceHash: hash, contentHash: hash, rulesCode: 'R/1', warningCodes: [], acceptedWarnings: [], preparedByUserId: a }],
        ['ErpYearStatement', { ...base('ErpYearStatement'), ...book, ...command('ErpYearStatement'), taxYear: 2026, sequence: 1, statementStatus: 'PREPARED', statementRows: '[]', peopleCount: 1, contentHash: hash, warningCodes: [], acceptedWarnings: [], preparedByUserId: a }],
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

describe('the tables of a payroll declaration, between two workspaces (P24)', () => {
    it('covers every table the schema file declares', async () => {
        const declared = await prisma.$queryRaw<Array<{ t: string }>>`
            SELECT table_name AS t FROM information_schema.tables WHERE table_schema = 'public'
              AND (table_name LIKE 'ErpDeclaration%' OR table_name LIKE 'ErpNoi%' OR table_name IN ('ErpBenefitChange', 'ErpInsuredPersonDetail', 'ErpOfficialFile', 'ErpSickDocument', 'ErpYearSettlement', 'ErpYearStatement'))`;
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
