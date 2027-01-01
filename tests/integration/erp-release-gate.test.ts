/**
 * P27: ERP'S RELEASE GATE (Inflect Business), against the real database: each
 * fact it reads fails it once, near misses do not, and a neighbour's rows say
 * nothing about these books. Reading it writes nothing.
 */
import type { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { erpCutoverTables, openErpAreas } from '../helpers/erp-cutover-fixture';
import { ledgerWorld } from '../helpers/erp-ledger-fixture';
import { rawRows } from '../helpers/erp-raw-rows';
import type { RequestContext } from '@/app-layer/types';
import { createErpBook } from '@/app-layer/usecases/erp/books';
import { readErpReleaseGate } from '@/app-layer/usecases/erp/release-gate';
import { ERP_RELEASE_STILL_OPEN_WITH_CRM } from '@/lib/erp/release-gate';

jest.setTimeout(180_000);
const prisma: PrismaClient = prismaTestClient();
const w = ledgerWorld(prisma, 'erpgate', { explicitT1: true });
const NOW = new Date('2026-06-15T09:00:00.000Z');
const day = (d: string) => new Date(`${d}T00:00:00.000Z`);
const hash = 'a'.repeat(64);
let owner: RequestContext;
let book: string;
let neighbour: string;

type Rows = Array<readonly [string, Record<string, unknown>]>;
const TABLES = ['ErpCloseRun', 'ErpParallelRun', 'ErpParallelCheck', 'ErpParallelVariance', 'ErpParallelCertificate', 'ErpCutoverDrill', 'ErpSalesDocument', 'ErpRoutedSource',
    'ErpPaymentInstruction', 'ErpPaymentObligation', 'ErpAllocation', 'ErpOpenItem', 'ErpFilingAttempt', 'ErpDeclarationAttempt', 'ErpEmploymentSubmission', 'ErpEmployment', 'ErpLostEffect', 'ModuleDispatchHold'];
const wipe = (tables: readonly string[]) => prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
    for (const t of tables) await tx.$executeRawUnsafe(`DELETE FROM "${t}" WHERE "tenantId" = ANY($1)`, w.tenants);
});

const of = (over: Record<string, unknown> = {}) => ({ tenantId: w.T1, bookId: book, ...over });
const id = (name: string) => `${name}-${w.T1}`;
const close = (periodCode: string, closeStatus: string, revision = 1) => ['ErpCloseRun', of({
    periodCode, closeStatus, revision, currency: 'EUR', yearEnd: false, commandHash: hash, snapshotNo: 1, frozenHash: hash, frozenAt: NOW, frozenByUserId: w.user.clerk,
    lockedByUserId: w.user.controller, lockedAt: NOW, lockedPeriodVersion: 2, ...(closeStatus === 'REOPENED' ? { closedCode: 'ERROR_FOUND', closedByUserId: w.user.controller, closedAt: NOW } : {}),
})] as const;
const certificate = (periodCode: string, kinds: readonly string[]) => ['ErpParallelCertificate', of({ periodCode, certificateHash: hash, certificateSeal: hash, certificateJson: JSON.stringify({ checks: kinds.map((checkKind) => ({ checkKind })) }) })] as const;
const drill = (drillKind: string, over: Record<string, unknown> = {}) => ['ErpCutoverDrill', of({
    drillKind, drillOutcome: 'PASSED', startedAt: day('2026-06-01'), finishedAt: day('2026-06-02'), recordedByUserId: w.user.clerk,
    reviewedByUserId: w.user.controller, reviewedAt: NOW, reviewOutcome: 'CONFIRMED', ...over,
})] as const;
const source = (name: string, over: Record<string, unknown> = {}) => ['ErpRoutedSource', of({
    id: id(name), issuer: 'NATIVE_ERP', sourceKind: 'NATIVE_ORDER', sourceRef: name, sourceRevision: 1, sourceHash: hash, contractVersion: 'erp-source/1', currency: 'EUR', status: 'ROUTED', updatedAt: NOW, ...over,
})] as const;
let number = 0;
const invoice = (sourceName: string, over: Record<string, unknown> = {}) => {
    const n = (number += 1);
    return ['ErpSalesDocument', of({
        kind: 'INVOICE', status: 'ISSUED', routedSourceId: id(sourceName), number: n, documentNumber: String(n).padStart(10, '0'), currency: 'EUR', dueDay: day('2026-06-30'),
        netMinor: 100, vatMinor: 20, grossMinor: 120, vatRegistered: true, paymentChannel: 'BANK_TRANSFER', fiscalTreatment: 'NO_RECEIPT', contentHash: hash, commandHash: hash, issuedAt: NOW, ...over,
    })] as const;
};
const owed = (amountMinor: number) => ['ErpPaymentObligation', of({
    id: id('owed'), obligationKind: 'TAX', obligationStatus: 'APPROVED', amountMinor, currency: 'EUR', commandHash: hash, decidedByUserId: w.user.controller, decidedAt: NOW,
})] as const;
let line = 0;
const paid = (amountMinor: number, lineState: string, over: Record<string, unknown> = { itemKind: 'OBLIGATION', obligationId: id('owed') }) => ['ErpPaymentInstruction', of({
    position: (line += 1), endToEndRef: `GATE-${String(line).padStart(6, '0')}`, amountMinor, currency: 'EUR', lineState,
    ...(lineState === 'REJECTED' ? { stateCode: 'NO' } : {}), ...(lineState === 'SETTLED' ? { settledMatchId: 'm', settledAt: NOW } : {}), ...over,
})] as const;
const item = (name: string, signedMinor: number) => ['ErpOpenItem', of({ id: id(name), lineId: id(name), counterpartyKind: 'CUSTOMER', customerId: 'c', signedMinor, currency: 'EUR' })] as const;
const matched = (debit: string, credit: string, amountMinor: number, over: Record<string, unknown> = {}) => ['ErpAllocation', of({
    debitItemId: id(debit), creditItemId: id(credit), amountMinor, currency: 'EUR', allocationSource: 'MANUAL', createdByUserId: w.user.clerk, commandHash: hash, ...over,
})] as const;
let attemptNo = 0;
const attempt = (attemptStatus: string, over: Record<string, unknown> = {}) => ['ErpFilingAttempt', of({
    filingId: 'f1', packetHash: hash, filingService: 'CIT_ANNUAL_RETURN', adapterCode: 'A', attemptChannel: 'PORTAL_HANDOFF', attemptNo: (attemptNo += 1), ...(attemptNo > 1 ? { replacesAttemptId: 'earlier' } : {}), attemptStatus, commandHash: hash,
    dispatchedAt: day('2026-06-01'), dispatchedByUserId: w.user.clerk, incomingNumber: `N-${attemptNo}`, receivedAt: day('2026-06-01'), ...(attemptStatus === 'RECEIVED' ? {} : { settledAt: NOW }), ...over,
})] as const;

/** Everything a passing book has. */
const passing = (): Rows => [
    close('2026-05', 'LOCKED'), certificate('2026-04', ['SALES', 'PAYROLL', 'PAYROLL_SECOND']), drill('RESTORE'), drill('CORRECTION'), drill('ROLLBACK'),
    source('crm', { sourceKind: 'CRM_INVOICE_REQUEST', contractVersion: 'crm-invoice-request/1' }), invoice('crm'),
];
const gate = () => readErpReleaseGate(owner, book, NOW);

beforeAll(async () => {
    await w.setUp();
    owner = await w.ctxOf(w.T1, 'owner');
    const books = [];
    for (const code of ['B1', 'B2']) books.push((await createErpBook(owner, { code, entityLabel: 'Company', taxpayerId: '123456789', openingPeriod: '2026-01' })).id);
    [book, neighbour] = books;
    const cutover = await openErpAreas(prisma, { tenantId: w.T1, bookId: book, ownerUserId: w.user.owner, controllerUserId: w.user.controller, from: '2026-05-01' });
    await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
        await tx.erpCutover.update({ where: { id: cutover as string }, data: { withCrm: true } });
    });
});
beforeEach(() => rawRows(prisma, passing()));
afterEach(() => wipe(TABLES));
afterAll(async () => {
    await wipe(['ErpCutoverSignature', 'ErpCutoverDomain', 'ErpCutover']);
    await w.tearDown(erpCutoverTables(prisma));
    await prisma.$disconnect();
});

describe('the release gate of one book', () => {
    it('passes on the facts, lists what no fact can close, and writes nothing', async () => {
        const audit = () => prisma.auditLog.count({ where: { tenantId: w.T1 } });
        const before = await audit();
        const read = await gate();
        expect(read.codes).toEqual([]);
        expect(read.facts).toMatchObject({ withCrm: true, nativeAreas: 5, lockedCloses: 1, parallelMonths: 1, payrollComparisons: 2, crmHandoffs: 1 });
        expect(read.stillOpen).toEqual(expect.arrayContaining(['U08_PRODUCTION_CAPACITY', 'U10_ACCOUNTANT_READING', 'U11_SAFT_CHECKER', 'U12_BANK_CHANNEL', 'U17_NAP_CHANNELS', 'SIGNATURES', ...ERP_RELEASE_STILL_OPEN_WITH_CRM]));
        expect(await audit()).toBe(before);
    });

    it('reads a book that never moved as not passed, whatever its neighbour holds', async () => {
        const read = await readErpReleaseGate(owner, neighbour, NOW);
        expect(read.codes).toEqual(['CUTOVER_NOT_ACTIVE', 'CLOSE_NOT_LOCKED', 'PARALLEL_MONTH_MISSING', 'RESTORE_DRILL_MISSING', 'CORRECTION_DRILL_MISSING']);
        expect(read.facts.withCrm).toBe(false);
    });

    it.each<[string, () => Rows, string[]]>([
        ['a month opened again', () => [close('2026-06', 'REOPENED')], ['CLOSE_REOPENED']],
        ['a month opened again and locked since', () => [close('2026-06', 'REOPENED'), close('2026-06', 'LOCKED', 2)], []],
        ['one source issued by both systems', () => [source('s1', { externalDocumentRef: 'OLD-1', status: 'EXTERNAL_CONFIRMED', issuer: 'EXTERNAL_HANDOFF' }), source('s1b', { sourceRef: 's1', sourceRevision: 2 }), invoice('s1b')], ['DUPLICATE_DOCUMENT']],
        ['two revisions of one source both issued', () => [source('s2'), invoice('s2'), source('s2b', { sourceRef: 's2', sourceRevision: 2 }), invoice('s2b')], ['DUPLICATE_DOCUMENT']],
        ['a correction a person confirmed', () => [source('s3', { externalDocumentRef: 'OLD-3', status: 'EXTERNAL_CONFIRMED', issuer: 'EXTERNAL_HANDOFF' }), source('s3b', { sourceRef: 's3', sourceRevision: 2, status: 'REVIEWED', reviewCode: 'CONFIRMED', reviewedByUserId: 'u', reviewedAt: NOW, holdCode: 'CROSSES_CUTOVER' }), invoice('s3b')], []],
        ['an amount paid twice', () => [owed(500), paid(500, 'SETTLED'), paid(500, 'ACCEPTED')], ['DUPLICATE_SETTLEMENT']],
        ['an amount paid in two parts after a refusal', () => [owed(500), paid(500, 'REJECTED'), paid(300, 'SETTLED'), paid(200, 'ACCEPTED')], []],
        ['an invoice matched to more than it is worth', () => [item('d', 100), item('c1', -100), item('c2', -100), matched('d', 'c1', 100), matched('d', 'c2', 100)], ['DUPLICATE_SETTLEMENT']],
        ['a match undone and made again', () => [item('d', 100), item('c1', -100), matched('d', 'c1', 100, { reversedAt: NOW, reversedByUserId: w.user.clerk, reversalCode: 'ENTERED_IN_ERROR' }), matched('d', 'c1', 100)], []],
        ['a packet received twice', () => [attempt('ACCEPTED'), attempt('RECEIVED')], ['DUPLICATE_FILING']],
        ['a packet sent again after a rejection, and a correction', () => [attempt('REJECTED'), attempt('ACCEPTED'), attempt('ACCEPTED', { packetHash: 'b'.repeat(64) })], []],
        ['an uncertain filing', () => [attempt('UNKNOWN', { incomingNumber: null, receivedAt: null, settledAt: null })], ['EFFECT_UNSETTLED']],
        ['a restore hold', () => [['ModuleDispatchHold', { tenantId: w.T1, module: 'CRM', holdReason: 'RESTORE' }]], ['RESTORE_HOLD_OPEN']],
        ['a later drill that failed', () => [drill('RESTORE', { drillOutcome: 'FAILED', finishedAt: day('2026-06-03') })], ['RESTORE_DRILL_MISSING']],
        ['a later drill a reviewer refused', () => [drill('RESTORE', { drillOutcome: 'FAILED', finishedAt: day('2026-06-03'), reviewOutcome: 'REFUSED' })], []],
    ])('%s', async (_what, rows, codes) => {
        await rawRows(prisma, rows());
        expect((await gate()).codes).toEqual(codes);
    });

    it('counts an unexplained difference of a run that stands, never of one given up', async () => {
        const run = (name: string, runStatus: string): Rows => [
            ['ErpParallelRun', of({ id: id(name), periodCode: '2026-04', runStatus, ...(runStatus === 'ABANDONED' ? { abandonedAt: NOW } : {}) })],
            ['ErpParallelCheck', of({ id: id(`${name}c`), runId: id(name), checkKind: 'SALES', revision: 1, checkResult: 'DIFFERS', contentHash: hash })],
            ['ErpParallelVariance', { tenantId: w.T1, runId: id(name), checkId: id(`${name}c`), lineCode: 'L1' }],
        ];
        await rawRows(prisma, run('gone', 'ABANDONED'));
        expect((await gate()).codes).toEqual([]);
        await rawRows(prisma, run('open', 'OPEN'));
        expect((await gate()).codes).toEqual(['VARIANCE_UNEXPLAINED']);
    });

    it('asks for each proof: the lock, the parallel month, two payrolls, the drills and the handoff', async () => {
        await wipe(TABLES);
        expect((await gate()).codes).toEqual(['CLOSE_NOT_LOCKED', 'PARALLEL_MONTH_MISSING', 'PAYROLL_COMPARISON_MISSING', 'RESTORE_DRILL_MISSING', 'CORRECTION_DRILL_MISSING', 'CRM_HANDOFF_MISSING', 'ROLLBACK_DRILL_MISSING']);
        // A month locked before the move and a certificate without payroll do not answer.
        await rawRows(prisma, [close('2026-04', 'LOCKED'), certificate('2026-04', ['SALES'])]);
        expect((await gate()).codes).toEqual(expect.arrayContaining(['CLOSE_NOT_LOCKED', 'PAYROLL_COMPARISON_MISSING']));
    });

    it('says nothing about a book of another workspace', async () => {
        const [foreign] = await rawRows(prisma, [['ErpBook', { tenantId: w.T2, code: 'F1', status: 'OPEN', taxpayerId: '123456789', updatedAt: NOW }]]);
        await expect(readErpReleaseGate(owner, foreign, NOW)).rejects.toThrow('Book not found.');
        await expect(readErpReleaseGate(owner, 'nothing', NOW)).rejects.toThrow('Book not found.');
        await prisma.erpBook.delete({ where: { id: foreign } });
    });
});
