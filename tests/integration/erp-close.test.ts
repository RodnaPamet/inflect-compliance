/**
 * A month's controlled close (Inflect Business P18.2) against the real
 * database: started once, signed only where a source agrees, frozen by one
 * person and locked by another, with every rule held for a direct write too.
 */
import { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { closeCommand, closeLine, closeWorld, type CloseCompany } from '../helpers/erp-close';
import { withSeatsFor } from '../helpers/module-seats';
import { closeErpFiscalPeriod } from '@/app-layer/usecases/erp/books';
import { draftErpJournal, postErpJournal } from '@/app-layer/usecases/erp/journals';
import { freezeErpCloseRun, getErpCloseSnapshot, lockErpCloseRun } from '@/app-layer/usecases/erp/close/lock';
import { getErpCloseRun, listErpCloseRuns, refreshErpCloseRun, signErpCloseItem, startErpCloseRun } from '@/app-layer/usecases/erp/close/runs';
import { decideErpCloseImport, importErpCloseBalances, listErpCloseImports } from '@/app-layer/usecases/erp/close/imports';
import { readYearClosesInTx } from '@/app-layer/usecases/erp/close/year';
import { readProvisionalCloseInTx } from '@/app-layer/usecases/erp/close/snapshot';
import { runInTenantContext } from '@/lib/db-context';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);
const w = ledgerWorld(prisma, 'erpclose', { explicitT1: true });
const cw = closeWorld(prisma, w);

type Run = Awaited<ReturnType<typeof getErpCloseRun>>;
const item = (run: Run, code: string) => run.items.find((i) => i.itemCode === code) as Run['items'][number];
const sale = (amount: string) => [closeLine('501', 'DEBIT', amount), closeLine('702', 'CREDIT', amount)];
const start = (c: CloseCompany, periodCode: string) => startErpCloseRun(c.owner, { bookId: c.bookId, periodCode, commandId: closeCommand() });

beforeAll(async () => w.setUp());
afterAll(async () => {
    await cw.tearDown();
    await prisma.$disconnect();
});

describe('one month from start to lock', () => {
    let c: CloseCompany;
    let runId = '';

    beforeAll(async () => {
        c = await cw.company(['2026-01', '2026-02', '2026-03']);
        await c.post('2026-01-10', sale('500.00'));
        await c.post('2026-01-20', [closeLine('601', 'DEBIT', '120.00'), closeLine('501', 'CREDIT', '120.00')]);
    });

    it('starts one close with a line and a task for everything the month holds', async () => {
        const commandId = closeCommand();
        const input = { bookId: c.bookId, periodCode: '2026-01', commandId, assigneeUserId: w.user.clerk };
        const run = await startErpCloseRun(c.owner, input);
        runId = run.id;
        expect([run.closeStatus, run.revision, run.yearEnd, run.version, run.replayed]).toEqual(['OPEN', 1, false, 1, false]);
        expect(run.items.filter((i) => i.itemStatus === 'OPEN').map((i) => i.itemCode)).toEqual(['UNPOSTED', 'TRIAL_BALANCE', 'ACCRUALS']);
        expect(item(run, 'UNPOSTED').task?.assigneeUserId).toBe(w.user.clerk);
        expect(item(run, 'BANK').task).toBeNull();
        const task = await prisma.task.findFirstOrThrow({ where: { id: item(run, 'UNPOSTED').task?.id } });
        expect([task.sourceModule, task.status, task.title]).toEqual(['ERP', 'OPEN', 'Close 2026-01: post or clear everything still waiting']);

        expect(await startErpCloseRun(c.owner, input)).toMatchObject({ id: runId, replayed: true });
        expect(await reasonOf(startErpCloseRun(c.owner, { ...input, periodCode: '2026-02' }))).toBe('ERP_COMMAND_REUSED');
        expect(await reasonOf(start(c, '2026-01'))).toBe('ERP_CLOSE_RUN_OPEN');
        expect(await reasonOf(start(c, '2026-02'))).toBe('ERP_PERIOD_EARLIER_OPEN');
        expect(await reasonOf(startErpCloseRun(c.owner, { ...input, commandId: closeCommand(), periodCode: '2026-09' }))).toBe('status-404');
    });

    it('signs what agrees, at the version read, and finishes the line\'s task', async () => {
        const signed = await signErpCloseItem(c.clerk, c.bookId, runId, 'UNPOSTED', { expectedVersion: 1 });
        expect([signed.itemStatus, signed.version, signed.current, signed.signedByUserId]).toEqual(['SIGNED', 2, true, w.user.clerk]);
        expect(await signErpCloseItem(c.clerk, c.bookId, runId, 'UNPOSTED', { expectedVersion: 1 })).toMatchObject({ replayed: true, version: 2 });
        expect(await reasonOf(signErpCloseItem(c.owner, c.bookId, runId, 'UNPOSTED', { expectedVersion: 1 }))).toBe('ERP_STALE_VERSION');
        const task = item(await getErpCloseRun(c.reader, c.bookId, runId), 'UNPOSTED').task;
        expect((await prisma.task.findUniqueOrThrow({ where: { id: task?.id } })).status).toBe('CLOSED');
        expect(await reasonOf(signErpCloseItem(c.clerk, c.bookId, runId, 'BANK', { expectedVersion: 1 }))).toBe('ERP_CLOSE_ITEM_NOT_APPLICABLE');
        expect(await reasonOf(signErpCloseItem(c.clerk, c.bookId, runId, 'CLOSING_TRANSFER', { expectedVersion: 1 }))).toBe('status-404');
    });

    it('does not sign a line that something still holds, and reopens the task of one that went stale', async () => {
        const draft = await draftErpJournal(c.clerk, c.bookId, { commandId: closeCommand(), entryDate: '2026-01-25', lines: sale('30.00') });
        const read = await getErpCloseRun(c.clerk, c.bookId, runId);
        expect(item(read, 'UNPOSTED')).toMatchObject({ itemStatus: 'SIGNED', current: false });
        const refreshed = await refreshErpCloseRun(c.clerk, c.bookId, runId);
        const line = item(refreshed, 'UNPOSTED');
        expect(line.itemStatus).toBe('STALE');
        expect((await prisma.task.findUniqueOrThrow({ where: { id: line.task?.id } })).status).toBe('OPEN');
        const refusal = await signErpCloseItem(c.clerk, c.bookId, runId, 'UNPOSTED', { expectedVersion: line.version }).catch((e) => e);
        expect(refusal.details).toMatchObject({ reason: 'ERP_CLOSE_SOURCE_UNRESOLVED', blockers: [{ code: 'DRAFT_JOURNAL', ref: '2026-01-25', count: 1 }] });
        await postErpJournal(c.clerk, draft.id, { expectedVersion: 1 });
        await c.signAll(runId);
        expect((await getErpCloseRun(c.owner, c.bookId, runId)).items.every((i) => i.current)).toBe(true);
    });

    it('is frozen by one person and locked by another, and closes its month', async () => {
        expect(await reasonOf(lockErpCloseRun(c.controller, c.bookId, runId, { expectedVersion: 1 }))).toBe('ERP_CLOSE_NOT_FROZEN');
        const frozen = await freezeErpCloseRun(c.owner, c.bookId, runId, { expectedVersion: 1 });
        expect([frozen.closeStatus, frozen.snapshotNo, frozen.version, frozen.frozenIsCurrent, frozen.replayed]).toEqual(['PROVISIONAL', 1, 2, true, false]);
        expect(await freezeErpCloseRun(c.owner, c.bookId, runId, { expectedVersion: 1 })).toMatchObject({ replayed: true, version: 2 });
        expect(await freezeErpCloseRun(c.owner, c.bookId, runId, { expectedVersion: 2 })).toMatchObject({ unchanged: true, version: 2, snapshotNo: 1 });
        const packet = await runInTenantContext(c.owner, (db) => readProvisionalCloseInTx(db, w.T1, c.bookId, '2026-01'));
        expect(packet).toMatchObject({ frozenHash: frozen.frozenHash });
        expect((await getErpCloseSnapshot(c.reader, c.bookId, runId, 1)).frozen).toMatchObject({ resultBeforeTaxMinor: '41000', unresolved: [] });

        expect(await reasonOf(lockErpCloseRun(c.owner, c.bookId, runId, { expectedVersion: 2 }))).toBe('ERP_CLOSE_SELF_APPROVAL');
        expect(await prisma.auditLog.count({ where: { tenantId: w.T1, action: 'AUTHZ_DENIED', entityId: runId } })).toBe(1);
        expect(await reasonOf(lockErpCloseRun(c.controller, c.bookId, runId, { expectedVersion: 1 }))).toBe('ERP_STALE_VERSION');
        const locked = await lockErpCloseRun(c.controller, c.bookId, runId, { expectedVersion: 2 });
        expect([locked.closeStatus, locked.version, locked.lockedByUserId, locked.lockedPeriodVersion]).toEqual(['LOCKED', 3, w.user.controller, 2]);
        expect(await lockErpCloseRun(c.controller, c.bookId, runId, { expectedVersion: 2 })).toMatchObject({ replayed: true, version: 3 });
        expect(await c.period('2026-01')).toMatchObject({ status: 'CLOSED', version: 2 });
        expect(await reasonOf(c.post('2026-01-31', sale('1.00')))).toBe('ERP_PERIOD_CLOSED');
        expect(await reasonOf(refreshErpCloseRun(c.owner, c.bookId, runId))).toBe('ERP_CLOSE_RUN_FINISHED');
    });

    it('leaves a trail of ids, codes and hashes, and no person\'s name', async () => {
        const rows = await prisma.auditLog.findMany({ where: { tenantId: w.T1, entityId: runId, action: { startsWith: 'ERP_CLOSE' } }, orderBy: { createdAt: 'asc' } });
        expect(new Set(rows.map((r) => r.action))).toEqual(new Set(['ERP_CLOSE_STARTED', 'ERP_CLOSE_ITEM_SIGNED', 'ERP_CLOSE_REFRESHED', 'ERP_CLOSE_FROZEN', 'ERP_CLOSE_LOCKED']));
        expect(JSON.stringify(rows.map((r) => r.detailsJson))).not.toContain('@');
    });

    it('says which months of a year are closed', async () => {
        const year = await runInTenantContext(c.owner, (db) => readYearClosesInTx(db, w.T1, c.bookId, 2026));
        expect(JSON.stringify(year)).toContain(runId);
    });
});

describe('who may do what', () => {
    let c: CloseCompany;
    let runId = '';
    beforeAll(async () => {
        c = await cw.company(['2026-01', '2026-02']);
        await c.post('2026-01-10', sale('10.00'));
        runId = (await start(c, '2026-01')).id;
    });

    it('lets a reader read and nobody without the key write', async () => {
        expect((await listErpCloseRuns(c.reader, c.bookId, {})).runs.map((r) => r.id)).toEqual([runId]);
        await expect(startErpCloseRun(c.reader, { bookId: c.bookId, periodCode: '2026-01', commandId: closeCommand() })).rejects.toMatchObject({ status: 403 });
        await expect(signErpCloseItem(c.reader, c.bookId, runId, 'UNPOSTED', { expectedVersion: 1 })).rejects.toMatchObject({ status: 403 });
        await expect(lockErpCloseRun(c.clerk, c.bookId, runId, { expectedVersion: 1 })).rejects.toMatchObject({ status: 403 });
    });

    it('never says that another workspace\'s or another book\'s close exists', async () => {
        const stranger = await w.ctxOf(w.T2, 'owner2');
        const other = await cw.company(['2026-01']);
        await expect(getErpCloseRun(stranger, c.bookId, runId)).rejects.toMatchObject({ status: 404 });
        await expect(getErpCloseRun(c.owner, other.bookId, runId)).rejects.toMatchObject({ status: 404 });
        await expect(freezeErpCloseRun(c.owner, other.bookId, runId, { expectedVersion: 1 })).rejects.toMatchObject({ status: 404 });
        await expect(getErpCloseSnapshot(c.owner, c.bookId, runId, 1)).rejects.toMatchObject({ status: 404 });
    });

    it('gives tasks only to an active member', async () => {
        const other = await cw.company(['2026-01']);
        expect(await reasonOf(startErpCloseRun(other.owner, { bookId: other.bookId, periodCode: '2026-01', assigneeUserId: w.user.owner2, commandId: closeCommand() })))
            .toBe('ERP_CLOSE_ASSIGNEE_UNKNOWN');
        // With a seat, where ERP is bought by the seat (#6939).
        const start = () => startErpCloseRun(other.owner, { bookId: other.bookId, periodCode: '2026-01', assigneeUserId: w.user.controller, commandId: closeCommand() });
        expect(await withSeatsFor(prisma, other.owner.tenantId, 'ERP', [other.owner.userId as string], () => reasonOf(start()))).toBe('ERP_PERSON_WITHOUT_SEAT');
    });

    it('closes a month without a close only while it is empty', async () => {
        const empty = await cw.company(['2026-01']);
        const p = await c.period('2026-01');
        expect(await reasonOf(closeErpFiscalPeriod(c.controller, p.id, { expectedVersion: p.version }))).toBe('ERP_PERIOD_NEEDS_CLOSE_RUN');
        const e = await empty.period('2026-01');
        await closeErpFiscalPeriod(empty.controller, e.id, { expectedVersion: e.version });
        expect((await empty.period('2026-01')).status).toBe('CLOSED');
    });
});

describe('balances another system states', () => {
    let c: CloseCompany;
    let runId = '';
    const state = (balance: string, over: Record<string, unknown> = {}) => importErpCloseBalances(c.owner, {
        bookId: c.bookId, periodCode: '2026-01', sourceCode: 'BANK', asOfDay: '2026-01-31', balances: [{ accountCode: '503', balance }], pending: [],
        evidenceReference: 'STATEMENT-01', commandId: closeCommand(), ...over,
    });

    beforeAll(async () => {
        c = await cw.company(['2026-01']);
        await c.post('2026-01-10', [closeLine('503', 'DEBIT', '75.00'), closeLine('702', 'CREDIT', '75.00')], 'BANK');
        runId = (await start(c, '2026-01')).id;
    });

    it('holds the bank until a second person approves balances equal to the ledger', async () => {
        const blockers = async () => (item(await getErpCloseRun(c.owner, c.bookId, runId), 'BANK').reading as { blockers: Array<{ code: string }> }).blockers.map((b) => b.code);
        expect(await blockers()).toEqual(['IMPORT_MISSING']);
        const commandId = closeCommand();
        const first = await state('74.00', { commandId });
        expect(await state('74.00', { commandId })).toMatchObject({ id: first.id, replayed: true });
        expect(await reasonOf(state('75.00', { commandId }))).toBe('ERP_COMMAND_REUSED');
        expect(await blockers()).toEqual(['IMPORT_NOT_REVIEWED']);
        expect(await reasonOf(decideErpCloseImport(c.owner, c.bookId, first.id, { decision: 'APPROVE', expectedVersion: 1 }))).toBe('ERP_CLOSE_IMPORT_SELF_APPROVAL');
        await expect(decideErpCloseImport(c.clerk, c.bookId, first.id, { decision: 'APPROVE', expectedVersion: 1 })).rejects.toMatchObject({ status: 403 });
        await decideErpCloseImport(c.controller, c.bookId, first.id, { decision: 'APPROVE', expectedVersion: 1 });
        const wrong = await signErpCloseItem(c.owner, c.bookId, runId, 'BANK', { expectedVersion: 1 }).catch((e) => e);
        expect(wrong.details).toMatchObject({ reason: 'ERP_CLOSE_SOURCE_UNRESOLVED', figures: [{ accountCode: '503', ledgerMinor: '7500', sourceMinor: '7400', differenceMinor: '100' }] });
        const second = await state('75.00');
        expect(second.revision).toBe(2);
        await decideErpCloseImport(c.controller, c.bookId, second.id, { decision: 'APPROVE', expectedVersion: 1 });
        expect((await signErpCloseItem(c.owner, c.bookId, runId, 'BANK', { expectedVersion: 1 })).itemStatus).toBe('SIGNED');
        expect((await listErpCloseImports(c.reader, c.bookId, { sourceCode: 'BANK' })).imports.map((i) => i.importStatus)).toEqual(['APPROVED', 'SUPERSEDED']);
    });

    it('takes only the month\'s last day, its own control accounts and one decision', async () => {
        expect(await reasonOf(state('75.00', { asOfDay: '2026-01-30' }))).toBe('ERP_CLOSE_IMPORT_DAY');
        expect(await reasonOf(state('75.00', { balances: [{ accountCode: '501', balance: '1' }] }))).toBe('ERP_CLOSE_IMPORT_ACCOUNT');
        const next = await state('75.00');
        const reject = { decision: 'REJECT' as const, rejectionCode: 'WRONG_FIGURES', expectedVersion: 1 };
        expect((await decideErpCloseImport(c.controller, c.bookId, next.id, reject)).importStatus).toBe('REJECTED');
        expect(await reasonOf(decideErpCloseImport(c.controller, c.bookId, next.id, { decision: 'APPROVE', expectedVersion: 2 }))).toBe('ERP_CLOSE_IMPORT_STATE');
    });
});

describe('two people at once', () => {
    it('starts one close, whoever asks', async () => {
        const c = await cw.company(['2026-01']);
        const all = await Promise.all([c.owner, c.controller, c.clerk].map((ctx) =>
            startErpCloseRun(ctx, { bookId: c.bookId, periodCode: '2026-01', commandId: closeCommand() }).then(() => 'started', (e) => e.details?.reason)));
        expect(all.sort()).toEqual(['ERP_CLOSE_RUN_OPEN', 'ERP_CLOSE_RUN_OPEN', 'started']);
        expect(await prisma.erpCloseRun.count({ where: { bookId: c.bookId } })).toBe(1);
    });

    it('never closes a month over a posting it did not read', async () => {
        const c = await cw.company(['2026-01']);
        await c.post('2026-01-10', sale('10.00'));
        const run = await start(c, '2026-01');
        await c.signAll(run.id);
        const frozen = await freezeErpCloseRun(c.owner, c.bookId, run.id, { expectedVersion: 1 });
        const [locked, posted] = await Promise.all([
            lockErpCloseRun(c.controller, c.bookId, run.id, { expectedVersion: frozen.version }).then(() => 'ok', (e) => e.details?.reason),
            c.post('2026-01-31', sale('5.00')).then(() => 'ok', (e) => e.details?.reason),
        ]);
        expect([['ok', 'ERP_PERIOD_CLOSED'], ['ERP_CLOSE_NOT_CURRENT', 'ok']]).toContainEqual([locked, posted]);
        expect((await c.period('2026-01')).status).toBe(locked === 'ok' ? 'CLOSED' : 'OPEN');
    });
});

describe('the database, asked directly', () => {
    let c: CloseCompany;
    let runId = '';
    // Prisma prints the lines around the call first, so the database's own words are the last ones.
    const refused = async (p: Promise<unknown>) => p.then(() => 'accepted', (e: Error) => e.message.match(/ERP_[A-Z_]+/g)?.pop() ?? e.message.slice(-200));

    beforeAll(async () => {
        c = await cw.company(['2026-01']);
        await c.post('2026-01-10', sale('10.00'));
        runId = (await start(c, '2026-01')).id;
    });

    it('refuses to close, lock or sign around the rules', async () => {
        const p = await c.period('2026-01');
        expect(await refused(prisma.erpFiscalPeriod.update({ where: { id: p.id }, data: { status: 'CLOSED', version: 2, closedAt: new Date(), closedByUserId: w.user.owner } })))
            .toBe('ERP_PERIOD_NEEDS_CLOSE_RUN');
        expect(await refused(prisma.erpCloseRun.update({ where: { id: runId }, data: { closeStatus: 'LOCKED', lockedByUserId: w.user.owner, lockedAt: new Date(), lockedPeriodVersion: 2, version: 2 } })))
            .toBe('ERP_CLOSE_RUN_STEP');
        const line = await prisma.erpCloseItem.findFirstOrThrow({ where: { closeRunId: runId, itemCode: 'UNPOSTED' } });
        expect(await refused(prisma.erpCloseItem.update({ where: { id: line.id }, data: { signedWatermark: 'x', version: 2 } }))).toBe('ERP_CLOSE_ITEM_SIGNATURE');
    });

    it('never rewrites a snapshot', async () => {
        await freezeErpCloseRun(c.owner, c.bookId, runId, { expectedVersion: 1 });
        const snap = await prisma.erpCloseSnapshot.findFirstOrThrow({ where: { closeRunId: runId } });
        expect(await refused(prisma.erpCloseSnapshot.update({ where: { id: snap.id }, data: { frozenHash: 'a'.repeat(64) } }))).toBe('ERP_CLOSE_SNAPSHOT_FIXED');
        expect(await refused(prisma.erpCloseRun.update({ where: { id: runId }, data: { startedByUserId: w.user.clerk, version: 3 } }))).toBe('ERP_CLOSE_RUN_FIXED');
    });
});
