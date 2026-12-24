/**
 * The hardening review of the period close (Inflect Business P18.H): what two
 * people pressing at once leave behind, and what the database refuses by
 * itself, across the assets, the close and the annual statements. A race is
 * forced, not hoped for: the book's own lock is held while the acts line up
 * behind it, each having read the state it is about to find changed.
 * Synthetic companies only.
 */
import { Prisma, PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, type LedgerPerson } from '../helpers/erp-ledger-fixture';
import { assetWorld, type AssetBook } from '../helpers/erp-assets-fixture';
import { closeCommand, closeLine, closeWorld, type CloseCompany } from '../helpers/erp-close';
import { command, sha, statementsFixture, type StatementsCompany } from '../helpers/erp-statements-fixture';
import { runInTenantContext } from '@/lib/db-context';
import { ENCRYPTED_FIELDS } from '@/lib/security/encrypted-fields';
import { approveErpAsset } from '@/app-layer/usecases/erp/assets/capitalize';
import { withdrawErpAsset } from '@/app-layer/usecases/erp/assets/assets';
import { approveErpDepreciation, prepareErpDepreciation } from '@/app-layer/usecases/erp/assets/depreciation';
import { approveErpAssetEvent } from '@/app-layer/usecases/erp/assets/events';
import { decideErpCloseAdjustment, proposeErpCloseAdjustment, withdrawErpCloseAdjustment } from '@/app-layer/usecases/erp/close/adjustments';
import { setErpCloseApproverSetting } from '@/app-layer/usecases/erp/close/approver';
import { decideErpCloseImport, importErpCloseBalances } from '@/app-layer/usecases/erp/close/imports';
import { freezeErpCloseRun, lockErpCloseRun } from '@/app-layer/usecases/erp/close/lock';
import { decideErpPeriodReopening, requestErpPeriodReopening, withdrawErpPeriodReopening } from '@/app-layer/usecases/erp/close/reopenings';
import { startErpCloseRun } from '@/app-layer/usecases/erp/close/runs';
import { proposeErpStatementComparative } from '@/app-layer/usecases/erp/statements/comparatives';
import { setErpStatementMapping } from '@/app-layer/usecases/erp/statements/mappings';
import { proposeErpReportingProfile } from '@/app-layer/usecases/erp/statements/profiles';
import { prepareErpPublicationPackage, recordErpPublicationFiled, withdrawErpPublicationPackage } from '@/app-layer/usecases/erp/statements/publication';
import { approveErpStatements, prepareErpStatements, returnErpStatements, submitErpStatements } from '@/app-layer/usecases/erp/statements/sets';
import { recordErpStatementSignature } from '@/app-layer/usecases/erp/statements/signatures';

jest.mock('@/lib/storage/av-scan', () => {
    const actual = jest.requireActual('@/lib/storage/av-scan');
    return { ...actual, scanBuffer: async () => ({ status: 'CLEAN', engine: 'test', durationMs: 1 }) };
});

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);
const w = ledgerWorld(prisma, 'erpprd', { explicitT1: true });
const a = assetWorld(prisma, w);
const cw = closeWorld(prisma, w);
const f = statementsFixture(prisma, w);
const TODAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Sofia' }).format(new Date());

const signature = (signerRole: 'PREPARER' | 'MANAGER', contentHash: string, by = signerRole as string) =>
    ({ signerRole, contentHash, signedOn: TODAY, evidenceReference: `DMS-${by}`, evidenceSha256: sha(by) });
const publication = (setId: string) => ({
    commandId: command(), setId, adoption: { evidenceReference: 'DMS-ADOPT-1', sha256: sha('a'), adoptedOn: TODAY }, representative: { evidenceReference: 'DMS-POWER-1', sha256: sha('p') },
    attachments: [{ component: 'NOTES' as const, evidenceReference: 'DMS-NOTES-1', sha256: sha('n') }, { component: 'ACTIVITY_REPORT' as const, evidenceReference: 'DMS-REPORT-1', sha256: sha('r') }],
});
const accrual = (reversesOn: string) => ({
    adjustmentKind: 'ACCRUAL' as const, lines: [closeLine('602', 'DEBIT', '9.00'), closeLine('498', 'CREDIT', '9.00')], reversesOn, evidenceReference: 'NOTE-1', commandId: closeCommand(),
});
const bankOf = (bookId: string, periodCode: string, asOfDay: string, balance: string) => ({
    bookId, periodCode, sourceCode: 'BANK' as const, asOfDay, balances: [{ accountCode: '503', balance }], pending: [], evidenceReference: `STATEMENT-${periodCode}`, commandId: closeCommand(),
});

beforeAll(() => w.setUp());
afterAll(async () => {
    await cw.tearDown(a.tables());
    await prisma.$disconnect();
});

// ─── Two people at once ───────────────────────────────────────────────────

type Act = () => Promise<unknown>;
/**
 * Every act in turn behind the book's lock. Each has read the book, and waits;
 * `inside` changes something first, as the one already holding the lock would.
 */
async function lineUp(bookId: string, acts: readonly Act[], inside?: (db: Prisma.TransactionClient) => Promise<unknown>): Promise<string[]> {
    const waiting: Array<Promise<string>> = [];
    await prisma.$transaction(async (db) => {
        await db.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `erp-book:${bookId}`);
        for (const act of acts) {
            waiting.push(act().then(() => 'ok', (err: { status?: number; details?: { reason?: string } }) => err.details?.reason ?? `unmapped ${err.status ?? String(err)}`));
            await new Promise((resolve) => setTimeout(resolve, 600));
        }
        if (inside) await inside(db);
    }, { timeout: 30_000 });
    return Promise.all(waiting);
}
const auditOf = (entityId: string, action: string) => prisma.auditLog.count({ where: { tenantId: w.T1, entityId, action } });
/** Close a month as somebody who held the lock would have, its own rules aside. */
const closedMeanwhile = (bookId: string, periodCode: string) => async (db: Prisma.TransactionClient) => {
    await db.$executeRawUnsafe('SET LOCAL session_replication_role = replica');
    await db.erpFiscalPeriod.updateMany({ where: { bookId, periodCode }, data: { status: 'CLOSED', closedAt: new Date(), closedByUserId: w.user.controller, version: { increment: 1 } } });
};

describe('two people at once, on an asset and its charge', () => {
    let book: AssetBook;
    const waiting = async (day: string, cost = 120_000) => {
        const bill = await a.bill(book, day, cost);
        return a.submitted(book, a.draftOf(book, bill.id, day, cost));
    };
    const journals = () => prisma.erpJournal.count({ where: { bookId: book.bookId, status: 'POSTED' } });
    beforeAll(async () => { book = await a.openAssetBook('RACE', '200000661', ['2026-01', '2026-02', '2026-03']); });

    test('two approvers capitalise a purchase once; a withdrawal between the approval and its posting leaves no journal', async () => {
        const [owner, controller, clerk] = [await a.as('owner'), await a.as('controller'), await a.as('clerk')];
        const approve = (ctx: typeof owner, asset: { id: string; version: number }) => () => approveErpAsset(ctx, book.bookId, asset.id, { expectedVersion: asset.version });
        const one = await waiting('2026-01-10');
        const before = await journals();
        expect(await lineUp(book.bookId, [approve(owner, one), approve(controller, one), approve(owner, one)])).toEqual(['ok', 'ERP_ASSET_STATE', 'ok']);
        expect((await journals()) - before).toBe(1);
        expect(await auditOf(one.id, 'ERP_ASSET_APPROVED')).toBe(1);
        // The approval has read the book and waits to post; the preparer takes the asset back first.
        const two = await waiting('2026-01-10', 60_000);
        const posted = await journals();
        const withdraw = () => withdrawErpAsset(clerk, book.bookId, two.id, { expectedVersion: two.version, closedCode: 'DUPLICATE' });
        expect(await lineUp(book.bookId, [approve(owner, two), withdraw])).toEqual(['ERP_ASSET_STATE', 'ok']);
        expect(await journals()).toBe(posted);
        expect(await prisma.fixedAsset.findUniqueOrThrow({ where: { id: two.id } })).toMatchObject({ assetStatus: 'WITHDRAWN', approvedByUserId: null, capitalizationJournalId: null });
    });

    test('one month\'s charge is prepared once and posted once, whoever presses', async () => {
        const [owner, controller, clerk] = [await a.as('owner'), await a.as('controller'), await a.as('clerk')];
        await a.charge(book, '2026-01');
        const prepare = (ctx: typeof owner) => () => prepareErpDepreciation(ctx, book.bookId, { commandId: a.cmd(), periodCode: '2026-02' });
        const prepared = await lineUp(book.bookId, [prepare(clerk), prepare(owner)]);
        expect(prepared).toEqual(['ok', expect.stringMatching(/^ERP_DEPRECIATION/)]);
        const run = await prisma.erpDepreciationRun.findFirstOrThrow({ where: { bookId: book.bookId, runStatus: 'PREPARED' } });
        const before = await journals();
        const approve = (ctx: typeof owner) => () => approveErpDepreciation(ctx, book.bookId, run.id, { expectedVersion: run.version });
        const posted = await lineUp(book.bookId, [approve(owner), approve(controller), approve(owner)]);
        expect([posted[0], posted[2]]).toEqual(['ok', 'ok']);
        expect(posted[1]).toMatch(/^ERP_/);
        expect((await journals()) - before).toBe(1);
        // €1,200 over 12 months: €100 of February, once.
        expect(await a.balance(book, '603')).toBe(10_000);
        expect(await prisma.erpDepreciationLine.count({ where: { tenantId: w.T1, runId: run.id, schedulePurpose: 'BOOK' } })).toBe(1);
    });

    test('an approval that waited while the month closed posts nothing into it', async () => {
        const [controller, clerk] = [await a.as('controller'), await a.as('clerk')];
        const before = await journals();
        const owned = await prisma.fixedAsset.findFirstOrThrow({ where: { bookId: book.bookId, assetStatus: 'ACTIVE' } });
        const loss = await a.propose(book, owned.id, '2026-02-20', { kind: 'IMPAIRMENT', components: [{ componentNo: 1, amountMinor: 11_000 }] });
        const change = () => approveErpAssetEvent(controller, book.bookId, owned.id, loss.id, { expectedVersion: loss.version });
        expect(await lineUp(book.bookId, [change], closedMeanwhile(book.bookId, '2026-02'))).toEqual(['ERP_PERIOD_CLOSED']);
        expect(await journals()).toBe(before);
        const asset = await waiting('2026-03-10');
        const run = await prepareErpDepreciation(clerk, book.bookId, { commandId: a.cmd(), periodCode: '2026-03' });
        const billed = await journals();
        expect(await lineUp(book.bookId, [
            () => approveErpAsset(controller, book.bookId, asset.id, { expectedVersion: asset.version }),
            () => approveErpDepreciation(controller, book.bookId, run.id, { expectedVersion: run.version }),
        ], closedMeanwhile(book.bookId, '2026-03'))).toEqual(['ERP_PERIOD_CLOSED', 'ERP_PERIOD_CLOSED']);
        expect(await journals()).toBe(billed);
    });
});

describe('two people at once, on a close', () => {
    let c: CloseCompany;
    /** A month signed and frozen by the owner, its bank agreeing. */
    async function frozen(periodCode: string, asOfDay: string, balance: string) {
        const brought = await importErpCloseBalances(c.owner, bankOf(c.bookId, periodCode, asOfDay, balance));
        await decideErpCloseImport(c.controller, c.bookId, brought.id, { decision: 'APPROVE', expectedVersion: 1 });
        const run = await startErpCloseRun(c.owner, { bookId: c.bookId, periodCode, commandId: closeCommand() });
        await c.signAll(run.id);
        return freezeErpCloseRun(c.owner, c.bookId, run.id, { expectedVersion: 1 });
    }
    const sale = (day: string) => () => c.post(day, [closeLine('501', 'DEBIT', '5.00'), closeLine('702', 'CREDIT', '5.00')]);
    beforeAll(async () => {
        c = await cw.company(['2026-01', '2026-02', '2026-03']);
        await c.post('2026-01-10', [closeLine('503', 'DEBIT', '75.00'), closeLine('702', 'CREDIT', '75.00')], 'BANK');
    });

    test('an entry that reached the book first stops the lock; one behind the lock is refused, and the lock is made once', async () => {
        const run = await frozen('2026-01', '2026-01-31', '75.00');
        const lock = (version: number) => () => lockErpCloseRun(c.controller, c.bookId, run.id, { expectedVersion: version });
        expect(await lineUp(c.bookId, [sale('2026-01-20'), lock(run.version)])).toEqual(['ok', 'ERP_CLOSE_NOT_CURRENT']);
        expect((await c.period('2026-01')).status).toBe('OPEN');
        await c.signAll(run.id);
        const now = await prisma.erpCloseRun.findUniqueOrThrow({ where: { id: run.id } });
        const again = await freezeErpCloseRun(c.owner, c.bookId, run.id, { expectedVersion: now.version });
        const late = [
            sale('2026-01-21'), () => importErpCloseBalances(c.owner, bankOf(c.bookId, '2026-01', '2026-01-31', '75.00')),
            () => proposeErpCloseAdjustment(c.owner, c.bookId, run.id, accrual('2026-02-01')), () => freezeErpCloseRun(c.owner, c.bookId, run.id, { expectedVersion: again.version }),
        ];
        const seen = await lineUp(c.bookId, [lock(again.version), lock(again.version), ...late]);
        expect(seen.slice(0, 3)).toEqual(['ok', 'ok', 'ERP_PERIOD_CLOSED']);
        expect(seen.slice(3)).toEqual(Array(3).fill(expect.stringMatching(/^ERP_/)));
        expect(await auditOf(run.id, 'ERP_CLOSE_LOCKED')).toBe(1);
        expect(await prisma.erpJournal.count({ where: { bookId: c.bookId } })).toBe(2);
        expect((await c.period('2026-01')).version).toBe(2);
    });

    test('a month is asked open once, opened once, and an entry goes in only behind the opening', async () => {
        const request = (ctx: typeof c.owner) => () => requestErpPeriodReopening(ctx, {
            bookId: c.bookId, periodCode: '2026-01', periodVersion: 2, requestCode: 'LATE_DOCUMENT', evidenceReference: 'MEMO-1', commandId: closeCommand(),
        });
        expect(await lineUp(c.bookId, [request(c.owner), request(c.clerk)])).toEqual(['ok', 'ERP_REOPENING_WAITING']);
        const first = await prisma.erpPeriodReopening.findFirstOrThrow({ where: { bookId: c.bookId, reopeningStatus: 'REQUESTED' } });
        const decide = (id: string) => () => decideErpPeriodReopening(c.controller, c.bookId, id, { decision: 'APPROVE', expectedVersion: 1 });
        const withdraw = (id: string) => () => withdrawErpPeriodReopening(c.owner, c.bookId, id, { expectedVersion: 1 });
        expect(await lineUp(c.bookId, [withdraw(first.id), decide(first.id)])).toEqual(['ok', expect.stringMatching(/^ERP_(REOPENING_STATE|STALE_VERSION)$/)]);
        expect((await c.period('2026-01')).status).toBe('CLOSED');
        await request(c.owner)();
        const second = await prisma.erpPeriodReopening.findFirstOrThrow({ where: { bookId: c.bookId, reopeningStatus: 'REQUESTED' } });
        const seen = await lineUp(c.bookId, [sale('2026-01-22'), decide(second.id), decide(second.id), sale('2026-01-23'), withdraw(second.id)]);
        expect(seen).toEqual(['ERP_PERIOD_CLOSED', 'ok', 'ok', 'ok', expect.stringMatching(/^ERP_(REOPENING_STATE|STALE_VERSION)$/)]);
        expect(await prisma.erpPeriodReopening.count({ where: { bookId: c.bookId, reopeningStatus: 'APPROVED' } })).toBe(1);
        expect((await c.period('2026-01'))).toMatchObject({ status: 'OPEN', version: 3 });
        // The close it opened is kept as it was locked, marked reopened.
        expect(await prisma.erpCloseRun.count({ where: { bookId: c.bookId, closeStatus: 'REOPENED', lockedByUserId: w.user.controller } })).toBe(1);
    });

    test('an accrual two people decide is posted once', async () => {
        const run = await startErpCloseRun(c.owner, { bookId: c.bookId, periodCode: '2026-01', commandId: closeCommand() });
        const entry = await proposeErpCloseAdjustment(c.clerk, c.bookId, run.id, accrual('2026-02-01'));
        const before = await prisma.erpJournal.count({ where: { bookId: c.bookId } });
        const decide = (ctx: typeof c.owner, decision: 'APPROVE', id = entry.id) => () => decideErpCloseAdjustment(ctx, c.bookId, id, { decision, expectedVersion: 1 });
        const seen = await lineUp(c.bookId, [decide(c.owner, 'APPROVE'), decide(c.controller, 'APPROVE'), decide(c.owner, 'APPROVE')]);
        // Whoever comes second is answered with the entry as it was posted, not a second one.
        expect(seen).toEqual(['ok', 'ok', 'ok']);
        expect((await prisma.erpJournal.count({ where: { bookId: c.bookId } })) - before).toBe(1);
        expect(await auditOf(entry.id, 'ERP_CLOSE_ADJUSTMENT_POSTED')).toBe(1);
        expect(await prisma.erpCloseAdjustment.findUniqueOrThrow({ where: { id: entry.id } })).toMatchObject({ adjustmentStatus: 'POSTED', version: 2 });
        // A withdrawal that arrived first leaves the approval behind it nothing to post.
        const other = await proposeErpCloseAdjustment(c.clerk, c.bookId, run.id, { ...accrual('2026-02-01'), evidenceReference: 'NOTE-2' });
        const withdrawn = await lineUp(c.bookId, [() => withdrawErpCloseAdjustment(c.clerk, c.bookId, other.id, { expectedVersion: 1 }), decide(c.owner, 'APPROVE', other.id)]);
        expect(withdrawn).toEqual(['ok', 'ERP_CLOSE_ADJUSTMENT_STATE']);
        expect((await prisma.erpJournal.count({ where: { bookId: c.bookId } })) - before).toBe(1);
    });
});

describe('two people at once, on the annual statements', () => {
    let c: StatementsCompany;
    beforeAll(async () => {
        c = await f.companyYear();
        await f.closeYear(c);
        await f.profile(c);
    });
    const submitted = async () => {
        const set = await prepareErpStatements(c.clerk, c.bookId, { commandId: command(), fiscalYear: 2026, basis: 'FINAL' });
        return submitErpStatements(c.clerk, c.bookId, set.id, { expectedVersion: 1 });
    };

    test('a mapping changed first stops the approval; two approvers approve once', async () => {
        const stale = await submitted();
        const approve = (ctx: typeof c.owner, id: string) => () => approveErpStatements(ctx, c.bookId, id, { expectedVersion: 2 });
        const moved = await lineUp(c.bookId, [
            () => setErpStatementMapping(c.owner, c.bookId, { accountCode: '602', cashFlowLine: 'CF.A.8', equityColumn: null, expectedRevision: 0 }),
            approve(c.controller, stale.id),
        ]);
        expect(moved).toEqual(['ok', expect.stringMatching(/^ERP_STATEMENTS_/)]);
        expect(await prisma.erpStatementSet.count({ where: { bookId: c.bookId, setStatus: 'APPROVED' } })).toBe(0);
        const set = await submitted();
        const seen = await lineUp(c.bookId, [
            approve(c.owner, set.id), approve(c.controller, set.id), approve(c.owner, set.id),
            () => returnErpStatements(c.controller, c.bookId, set.id, { expectedVersion: 2, code: 'FIGURES_WRONG' }),
        ]);
        expect([seen[0], seen[2]]).toEqual(['ok', 'ok']);
        expect([seen[1], seen[3]]).toEqual([expect.stringMatching(/^ERP_/), expect.stringMatching(/^ERP_/)]);
        expect(await auditOf(set.id, 'ERP_STATEMENTS_APPROVED')).toBe(1);
    });

    test('one signature per role, one package per set, and it is filed or withdrawn, never both', async () => {
        const set = await prisma.erpStatementSet.findFirstOrThrow({ where: { bookId: c.bookId, setStatus: 'APPROVED' } });
        const sign = (ctx: typeof c.owner, role: 'PREPARER' | 'MANAGER', by: string) => () => recordErpStatementSignature(ctx, c.bookId, set.id, signature(role, set.contentHash, by));
        const publish = (ctx: typeof c.owner) => () => prepareErpPublicationPackage(ctx, c.bookId, publication(set.id));
        // The package that arrived before the manager's signature is refused; the one behind it is made.
        const seen = await lineUp(c.bookId, [sign(c.owner, 'PREPARER', 'P'), publish(c.owner), sign(c.owner, 'MANAGER', 'M'), sign(c.controller, 'MANAGER', 'OTHER'), publish(c.owner), publish(c.controller)]);
        expect(seen).toEqual(['ok', 'ERP_PUBLICATION_UNSIGNED', 'ok', expect.stringMatching(/^ERP_/), 'ok', 'ERP_PUBLICATION_EXISTS']);
        const pack = await prisma.erpPublicationPackage.findFirstOrThrow({ where: { setId: set.id } });
        const ended = await lineUp(c.bookId, [
            () => withdrawErpPublicationPackage(c.owner, c.bookId, pack.id, { expectedVersion: 1, code: 'ATTACHMENT_WRONG' }),
            () => recordErpPublicationFiled(c.controller, c.bookId, pack.id, { expectedVersion: 1, externalReference: '20270315100000', filedOn: TODAY }),
        ]);
        expect(ended).toEqual(['ok', 'ERP_PUBLICATION_STATE']);
        expect(await prisma.erpPublicationPackage.count({ where: { setId: set.id, packageStatus: 'FILED' } })).toBe(0);
    });
});

// ─── The database, asked directly ─────────────────────────────────────────

const messageOf = async (p: Promise<unknown>) => p.then((n) => `admitted ${String(n)}`, (err: Error) => String(err.message));
/** The same statement as the application's own role, inside the workspace. */
const asApp = async (person: LedgerPerson, sql: string, ...args: unknown[]) => {
    const ctx = await w.ctxOf(w.T1, person);
    return messageOf(runInTenantContext(ctx, (db) => db.$executeRawUnsafe(sql, ...args)));
};
const raw = (sql: string, ...args: unknown[]) => messageOf(prisma.$executeRawUnsafe(sql, ...args));
/** Constraints alone, the triggers aside, and nothing kept. */
const byCheck = (sql: string, ...args: unknown[]) => messageOf(prisma.$transaction(async (db) => {
    await db.$executeRawUnsafe('SET LOCAL session_replication_role = replica');
    const n = await db.$executeRawUnsafe(sql, ...args);
    throw new Error(`admitted ${n}`);
}));

const TABLES = [
    'ErpCloseApproverSetting',
    'ErpAssetClass', 'FixedAsset', 'FixedAssetComponent', 'FixedAssetSchedule', 'FixedAssetAllocation', 'FixedAssetEvent', 'ErpDepreciationRun', 'ErpDepreciationLine',
    'ErpCloseRun', 'ErpCloseSnapshot', 'ErpCloseItem', 'ErpCloseImport', 'ErpCloseAdjustment', 'ErpPeriodReopening',
    'ErpReportingProfile', 'ErpStatementMapping', 'ErpStatementComparative', 'ErpStatementSet', 'ErpStatementSignature', 'ErpPublicationPackage',
];

describe('the database refuses it without the application', () => {
    /** One row of each table, each in the state its rule is about. */
    const id: Record<string, string> = {};
    let close: CloseCompany;
    let year: StatementsCompany;
    let unsignedSet = '';

    beforeAll(async () => {
        const book = await a.openAssetBook('RAW', '200000662', ['2026-01', '2026-02', '2026-03']);
        const owned = await a.owned(book, '2026-01-10', 120_000);
        await a.charge(book, '2026-01');
        const bill = await a.bill(book, '2026-01-11', 50_000);
        id.FixedAsset = (await a.submitted(book, a.draftOf(book, bill.id, '2026-01-11', 50_000))).id;
        id.ActiveAsset = owned.id;
        id.ErpAssetClass = book.classId;
        id.FixedAssetEvent = (await a.propose(book, owned.id, '2026-02-01', { kind: 'TRANSFER', shares: [{ costCenter: 'CC-A', shareBp: 10_000 }] })).id;
        id.ErpDepreciationRun = (await prepareErpDepreciation(await a.as('clerk'), book.bookId, { commandId: a.cmd(), periodCode: '2026-02' })).id;
        const of = { where: { tenantId: w.T1, assetId: owned.id }, select: { id: true } };
        id.FixedAssetComponent = (await prisma.fixedAssetComponent.findFirstOrThrow(of)).id;
        id.FixedAssetSchedule = (await prisma.fixedAssetSchedule.findFirstOrThrow(of)).id;
        id.FixedAssetAllocation = (await prisma.fixedAssetAllocation.findFirstOrThrow(of)).id;
        id.ErpDepreciationLine = (await prisma.erpDepreciationLine.findFirstOrThrow(of)).id;

        close = await cw.company(['2026-01', '2026-02', '2026-03']);
        await close.post('2026-01-10', [closeLine('501', 'DEBIT', '75.00'), closeLine('702', 'CREDIT', '75.00')]);
        id.LockedRun = await close.closeMonth('2026-01');
        id.ErpCloseSnapshot = (await prisma.erpCloseSnapshot.findFirstOrThrow({ where: { closeRunId: id.LockedRun }, select: { id: true } })).id;
        id.ErpPeriodReopening = (await requestErpPeriodReopening(close.owner, {
            bookId: close.bookId, periodCode: '2026-01', periodVersion: 2, requestCode: 'LATE_DOCUMENT', evidenceReference: 'MEMO-1', commandId: closeCommand(),
        })).id;
        const run = await startErpCloseRun(close.owner, { bookId: close.bookId, periodCode: '2026-02', commandId: closeCommand() });
        await close.signAll(run.id);
        id.ErpCloseRun = run.id;
        await freezeErpCloseRun(close.owner, close.bookId, run.id, { expectedVersion: 1 });
        id.ErpCloseItem = (await prisma.erpCloseItem.findFirstOrThrow({ where: { closeRunId: id.LockedRun, itemStatus: 'SIGNED' }, select: { id: true } })).id;
        id.ErpCloseImport = (await importErpCloseBalances(close.owner, bankOf(close.bookId, '2026-02', '2026-02-28', '0.00'))).id;
        id.ErpCloseAdjustment = (await proposeErpCloseAdjustment(close.owner, close.bookId, run.id, accrual('2026-03-01'))).id;

        year = await f.companyYear();
        await f.closeYear(year);
        const profile = await f.profile(year);
        const set = await f.approved(year);
        for (const role of ['PREPARER', 'MANAGER'] as const) id.ErpStatementSignature = (await recordErpStatementSignature(year.owner, year.bookId, set.id, signature(role, set.contentHash))).id;
        id.ErpPublicationPackage = (await prepareErpPublicationPackage(year.owner, year.bookId, publication(set.id))).id;
        id.ApprovedProfile = profile;
        id.ApprovedSet = set.id;
        const facts = await prisma.erpReportingProfile.findUniqueOrThrow({ where: { id: profile } });
        id.ErpReportingProfile = (await proposeErpReportingProfile(year.owner, year.bookId, {
            commandId: command(), fiscalYear: 2026, framework: 'NAS', entitySize: 'SMALL', auditRequired: false, activityStatus: 'ACTIVE', groupPosition: 'NONE',
            components: facts.componentsJson as unknown as Parameters<typeof proposeErpReportingProfile>[2]['components'], evidenceReference: 'DMS-PROFILE-3',
        })).id;
        id.ErpStatementComparative = (await proposeErpStatementComparative(year.owner, year.bookId, {
            commandId: command(), fiscalYear: 2025, currency: 'BGN', statedIn: 'EXACT', evidenceReference: 'DMS-FS-2025', lines: [{ line: 'BS.B.IV.2', amount: '0.00' }, { line: 'BS.C.I', amount: '0.00' }],
        })).id;
        await setErpStatementMapping(year.owner, year.bookId, { accountCode: '603', cashFlowLine: 'CF.A.8', equityColumn: null, expectedRevision: 0 });
        id.ErpStatementMapping = (await prisma.erpStatementMapping.findFirstOrThrow({ where: { bookId: year.bookId }, select: { id: true } })).id;
        // A book of its own, so no other record here may be approved by one person.
        const { bookId } = await cw.company(['2026-01']);
        await setErpCloseApproverSetting(year.owner, { bookId, secondApprover: false, expectedRevision: 0 });
        id.ErpCloseApproverSetting = (await prisma.erpCloseApproverSetting.findFirstOrThrow({ where: { bookId }, select: { id: true } })).id;
        const other = await f.companyYear();
        await f.closeYear(other);
        await f.profile(other);
        unsignedSet = (await f.approved(other)).id;
        const next = await f.companyYear();
        await f.closeYear(next);
        await f.profile(next);
        const pending = await prepareErpStatements(next.owner, next.bookId, { commandId: command(), fiscalYear: 2026, basis: 'FINAL' });
        id.ErpStatementSet = (await submitErpStatements(next.clerk, next.bookId, pending.id, { expectedVersion: 1 })).id;
    });

    /** The approval of each kind of record: who may not, what is written, and the CHECK that holds it without a trigger. */
    const APPROVALS: ReadonlyArray<[table: string, sets: string, check: string, maker: LedgerPerson, checker: LedgerPerson]> = [
        ['FixedAsset', `"assetStatus" = 'ACTIVE', "approvedByUserId" = $2, "approvedAt" = now()`, 'FixedAsset_two_people', 'clerk', 'controller'],
        ['FixedAssetEvent', `"eventStatus" = 'APPROVED', "decidedByUserId" = $2, "decidedAt" = now()`, 'FixedAssetEvent_two_people', 'clerk', 'controller'],
        ['ErpDepreciationRun', `"runStatus" = 'POSTED', "approvedByUserId" = $2, "approvedAt" = now()`, 'ErpDepreciationRun_two_people', 'clerk', 'controller'],
        ['ErpCloseRun', `"closeStatus" = 'LOCKED', "lockedByUserId" = $2, "lockedAt" = now(), "lockedPeriodVersion" = 2`, 'ErpCloseRun_two_people', 'owner', 'controller'],
        ['ErpCloseImport', `"importStatus" = 'APPROVED', "decidedByUserId" = $2, "decidedAt" = now()`, 'ErpCloseImport_two_people', 'owner', 'controller'],
        ['ErpCloseAdjustment', `"adjustmentStatus" = 'POSTED', "journalId" = 'j-1', "decidedByUserId" = $2, "decidedAt" = now()`, 'ErpCloseAdjustment_two_people', 'owner', 'controller'],
        ['ErpPeriodReopening', `"reopeningStatus" = 'APPROVED', "effectsJson" = '{}'::jsonb, "decidedByUserId" = $2, "decidedAt" = now()`, 'ErpPeriodReopening_two_people', 'owner', 'controller'],
        ['ErpReportingProfile', `"profileStatus" = 'APPROVED', "fiscalYear" = 2031, "decidedByUserId" = $2, "decidedAt" = now()`, 'ErpReportingProfile_two_people', 'owner', 'controller'],
        ['ErpStatementComparative', `"comparativeStatus" = 'APPROVED', "decidedByUserId" = $2, "decidedAt" = now()`, 'ErpStatementComparative_two_people', 'owner', 'controller'],
        ['ErpStatementSet', `"setStatus" = 'APPROVED', "approvedByUserId" = $2, "approvedAt" = now()`, 'ErpStatementSet_two_people', 'owner', 'controller'],
    ];

    test('nobody approves what they prepared: a CHECK of its own holds each, and a second person passes it', async () => {
        for (const [table, sets, check, maker, checker] of APPROVALS) {
            const sql = `UPDATE "${table}" SET ${sets}, "version" = "version" + 1 WHERE "id" = $1`;
            expect([table, await byCheck(sql, id[table], w.user[maker])]).toEqual([table, expect.stringContaining(check)]);
            expect([table, await byCheck(sql, id[table], w.user[checker])]).toEqual([table, 'admitted 1']);
            expect([table, await asApp(maker, sql, id[table], w.user[maker])]).toEqual([table, expect.stringMatching(/_two_people|ERP_[A-Z_]+/)]);
            // Marked as one person's own it passes the CHECK, and only the book's setting admits it: none is recorded here.
            const alone = sql.replace(' WHERE', ', "approvedAlone" = true WHERE');
            expect([table, await byCheck(alone, id[table], w.user[maker])]).toEqual([table, 'admitted 1']);
            expect([table, await byCheck(alone, id[table], w.user[checker])]).toEqual([table, expect.stringContaining(check)]);
            expect([table, await asApp(maker, alone, id[table], w.user[maker])]).toEqual([table, expect.stringMatching(/ERP_[A-Z_]+/)]);
        }
        // Statements are neither the preparer's (owner) nor the submitter's (clerk) to approve.
        const approve = `UPDATE "ErpStatementSet" SET "setStatus" = 'APPROVED', "approvedByUserId" = $2, "approvedAt" = now(), "version" = "version" + 1 WHERE "id" = $1`;
        expect(await asApp('clerk', approve, id.ErpStatementSet, w.user.clerk)).toContain('ErpStatementSet_two_people');
    });

    test('what was recorded is never rewritten, by the application\'s role or the owner of the tables', async () => {
        const v = `, "version" = "version" + 1`;
        const REWRITES: ReadonlyArray<[row: string, table: string, sets: readonly string[], code: string]> = [
            ['ErpAssetClass', 'ErpAssetClass', [`"code" = 'OTHER'${v}`], 'ERP_ASSET_CLASS_FIXED'],
            ['ActiveAsset', 'FixedAsset', [`"costMinor" = 1${v}`, `"sourceReference" = 'x'${v}`, `"contentHash" = '${sha('x')}'${v}`, `"approvedByUserId" = '${w.user.owner}'${v}`, `"assetStatus" = 'WITHDRAWN'${v}`], 'ERP_ASSET_FIXED'],
            ['FixedAssetComponent', 'FixedAssetComponent', [`"costMinor" = 1`, `"label" = 'x'`], 'ERP_ASSET_WRITTEN_ONCE'],
            ['FixedAssetSchedule', 'FixedAssetSchedule', [`"lifeMonths" = 6`, `"residualMinor" = 1`, `"firstPeriod" = '2026-03'`], 'ERP_ASSET_WRITTEN_ONCE'],
            ['FixedAssetAllocation', 'FixedAssetAllocation', [`"sharesJson" = '[]'::jsonb`], 'ERP_ASSET_WRITTEN_ONCE'],
            ['FixedAssetEvent', 'FixedAssetEvent', [`"contentJson" = '{}'::jsonb${v}`, `"effectiveOn" = '2026-03-01'${v}`], 'ERP_ASSET_CHANGE_FIXED'],
            ['ErpDepreciationLine', 'ErpDepreciationLine', [`"amountMinor" = 1`, `"periodCode" = '2026-03'`], 'ERP_DEPRECIATION_FIXED'],
            ['ErpDepreciationRun', 'ErpDepreciationRun', [`"bookTotalMinor" = 1${v}`, `"contentHash" = '${sha('x')}'${v}`], 'ERP_DEPRECIATION_FIXED'],
            ['LockedRun', 'ErpCloseRun', [`"frozenHash" = '${sha('x')}'${v}`, `"lockedByUserId" = '${w.user.clerk}'${v}`, `"closeStatus" = 'OPEN'${v}`], 'ERP_CLOSE_RUN_'],
            ['LockedRun', 'ErpCloseRun', [`"closeStatus" = 'REOPENED', "closedCode" = 'REOPENED', "closedAt" = now(), "closedByUserId" = '${w.user.owner}'${v}`], 'ERP_CLOSE_RUN_REOPENING'],
            ['ErpCloseSnapshot', 'ErpCloseSnapshot', [`"frozenJson" = '{}'::jsonb`, `"frozenHash" = '${sha('x')}'`, `"differencesJson" = '[]'::jsonb, "frozenByUserId" = '${w.user.clerk}'`], 'ERP_CLOSE_SNAPSHOT_FIXED'],
            ['ErpCloseItem', 'ErpCloseItem', [`"signedByUserId" = '${w.user.clerk}'${v}`, `"itemStatus" = 'OPEN'${v}`], 'ERP_CLOSE_ITEM_RUN'],
            ['ErpCloseImport', 'ErpCloseImport', [`"balancesJson" = '[]'::jsonb${v}`, `"evidenceReference" = 'x'${v}`], 'ERP_CLOSE_IMPORT_FIXED'],
            ['ErpCloseAdjustment', 'ErpCloseAdjustment', [`"contentJson" = '{}'::jsonb${v}`, `"proposedByUserId" = '${w.user.clerk}'${v}`], 'ERP_CLOSE_ADJUSTMENT_FIXED'],
            ['ErpPeriodReopening', 'ErpPeriodReopening', [`"requestCode" = 'ERROR_FOUND'${v}`, `"requestedByUserId" = '${w.user.clerk}'${v}`], 'ERP_PERIOD_REOPENING_FIXED'],
            ['ApprovedProfile', 'ErpReportingProfile', [`"framework" = 'IFRS'${v}`, `"auditRequired" = true${v}`], 'ERP_REPORTING_PROFILE_FROZEN'],
            ['ErpStatementMapping', 'ErpStatementMapping', [`"cashFlowLine" = 'CF.B.1'`], 'ERP_STATEMENT_MAPPING_WRITTEN_ONCE'],
            ['ErpStatementComparative', 'ErpStatementComparative', [`"linesJson" = '[]'::jsonb${v}`, `"sourceCurrency" = 'EUR'${v}`], 'ERP_STATEMENT_COMPARATIVE_FROZEN'],
            ['ApprovedSet', 'ErpStatementSet', [`"statementsJson" = '{}'::jsonb${v}`, `"contentHash" = '${sha('x')}'${v}`, `"blockerCount" = 1${v}`], 'ERP_STATEMENT_SET_FROZEN'],
            ['ApprovedSet', 'ErpStatementSet', [`"setStatus" = 'DRAFT'${v}`], 'ERP_STATEMENT_SET_STEP'],
            ['ErpStatementSignature', 'ErpStatementSignature', [`"evidenceSha256" = '${sha('x')}'`, `"signedOn" = '2026-01-01'`], 'ERP_STATEMENT_SIGNATURE_WRITTEN_ONCE'],
            ['ErpPublicationPackage', 'ErpPublicationPackage', [`"manifestJson" = '{}'::jsonb${v}`, `"manifestHash" = '${sha('x')}'${v}`], 'ERP_PUBLICATION_PACKAGE_FROZEN'],
            ['ErpCloseApproverSetting', 'ErpCloseApproverSetting', [`"secondApprover" = true`, `"changedByUserId" = '${w.user.clerk}'`], 'ERP_CLOSE_APPROVER_SETTING_FIXED'],
        ];
        expect(new Set(REWRITES.map(([, table]) => table))).toEqual(new Set(TABLES));
        for (const [row, table, sets, code] of REWRITES) {
            for (const set of sets) {
                const sql = `UPDATE "${table}" SET ${set} WHERE "id" = $1`;
                expect([table, set, await asApp('owner', sql, id[row])]).toEqual([table, set, expect.stringContaining(code)]);
                expect([table, set, await raw(sql, id[row])]).toEqual([table, set, expect.stringContaining(code)]);
            }
        }
    });

    test('a closed month, an unfinished one and an unsigned year stay as they are', async () => {
        const period = async (code: string) => (await close.period(code)).id;
        const move = (status: 'OPEN' | 'CLOSED') => `UPDATE "ErpFiscalPeriod" SET "status" = '${status}', "closedAt" = ${status === 'OPEN' ? 'NULL' : 'now()'}, "closedByUserId" = ${status === 'OPEN' ? 'NULL' : '$2'}, "version" = "version" + 1 WHERE "id" = $1`;
        expect(await asApp('owner', move('OPEN'), await period('2026-01'))).toContain('ERP_PERIOD_NEEDS_REOPENING');
        expect(await asApp('owner', move('CLOSED'), await period('2026-02'), w.user.owner)).toContain('ERP_PERIOD_NEEDS_CLOSE_RUN');
        // A package copied onto approved statements nobody signed.
        const columns = Object.values(Prisma.ErpPublicationPackageScalarFieldEnum).filter((c) => !['id', 'commandId', 'setId', 'bookId'].includes(c)).map((c) => `p."${c}"`).join(', ');
        const names = columns.replace(/p\./g, '');
        const insert = `INSERT INTO "ErpPublicationPackage" ("id", "commandId", "setId", "bookId", ${names}) SELECT 'unsigned-1', 'unsigned-1', s."id", s."bookId", ${columns} FROM "ErpPublicationPackage" p, "ErpStatementSet" s WHERE p."id" = $1 AND s."id" = $2`;
        expect(await asApp('owner', insert, id.ErpPublicationPackage, unsignedSet)).toContain('ERP_PUBLICATION_PACKAGE_UNSIGNED');
    });

    test('the application\'s role deletes none of the tables, and another workspace changes none', async () => {
        const foreign = await w.ctxOf(w.T2, 'owner2');
        const without = { ...(await w.ctxOf(w.T1, 'owner')), heldModules: [] };
        for (const table of TABLES) {
            expect([table, await asApp('owner', `DELETE FROM "${table}" WHERE "tenantId" = $1`, w.T1)]).toEqual([table, expect.stringContaining('permission denied')]);
            const touch = (ctx: typeof foreign) => runInTenantContext(ctx, (db) => db.$executeRawUnsafe(`UPDATE "${table}" SET "tenantId" = "tenantId" WHERE "tenantId" = $1`, w.T1));
            expect([table, await touch(foreign), await touch(without)]).toEqual([table, 0, 0]);
        }
    });

    test('no table of a close is encrypted, so a key rotation has nothing to re-wrap and no rewrite passes as one', async () => {
        expect(TABLES.filter((table) => table in ENCRYPTED_FIELDS)).toEqual([]);
        // Writes outside the manifest are encrypted by field NAME: a shared name would turn these columns into ciphertext.
        const encrypted = new Set(Object.values(ENCRYPTED_FIELDS).flat());
        const columns = await prisma.$queryRawUnsafe<Array<{ t: string; c: string; kind: string }>>(
            `SELECT table_name AS t, column_name AS c, data_type AS kind FROM information_schema.columns WHERE table_schema = 'public' AND data_type IN ('text', 'jsonb') AND table_name = ANY($1)`, TABLES);
        expect(new Set(columns.map((x) => x.t)).size).toBe(TABLES.length);
        const shared = columns.filter((x) => encrypted.has(x.c));
        expect(shared.filter((x) => x.kind === 'text')).toEqual([]);
        // Only a string is ever encrypted, so a shared name on a JSON column is safe while the column holds an object.
        expect(shared.map((x) => `${x.t}.${x.c}`).sort()).toEqual(['ErpCloseAdjustment.contentJson', 'FixedAssetEvent.contentJson']);
        for (const { t, c } of shared) {
            const kinds = await prisma.$queryRawUnsafe<Array<{ kind: string }>>(`SELECT DISTINCT jsonb_typeof("${c}") AS kind FROM "${t}"`);
            expect([t, kinds]).toEqual([t, [{ kind: 'object' }]]);
        }
        const TEXT: ReadonlyArray<[string, string, string]> = [
            ['ActiveAsset', 'FixedAsset', 'sourceReference'], ['FixedAssetEvent', 'FixedAssetEvent', 'evidenceReference'], ['ErpCloseImport', 'ErpCloseImport', 'evidenceReference'],
            ['ErpCloseAdjustment', 'ErpCloseAdjustment', 'evidenceReference'], ['ErpPeriodReopening', 'ErpPeriodReopening', 'evidenceReference'],
            ['ApprovedProfile', 'ErpReportingProfile', 'evidenceReference'], ['ErpStatementComparative', 'ErpStatementComparative', 'evidenceReference'], ['ErpStatementSignature', 'ErpStatementSignature', 'evidenceReference'],
        ];
        for (const [row, table, column] of TEXT) {
            const [{ text }] = await prisma.$queryRawUnsafe<Array<{ text: string }>>(`SELECT "${column}" AS text FROM "${table}" WHERE "id" = $1`, id[row]);
            expect([table, text]).toEqual([table, expect.not.stringMatching(/^v[12]:/)]);
            for (const wrap of ['v1:rewrapped', 'v2:rewrapped']) {
                expect([table, wrap, await raw(`UPDATE "${table}" SET "${column}" = $2 WHERE "id" = $1`, id[row], wrap)]).toEqual([table, wrap, expect.stringMatching(/ERP_[A-Z_]+(FIXED|FROZEN|WRITTEN_ONCE)/)]);
            }
        }
    });
});
