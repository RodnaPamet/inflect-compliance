/**
 * The monthly close reads the pay runs (Inflect Business P23), against the
 * real database with synthetic people: a month ERP pays is compared per
 * liability with its payroll journals, and nobody states its balance; a run
 * that has not reached the ledger holds the month; a month with people and no
 * payroll says so; amounts of too few people are never shown without the pay
 * key; and a correction of a locked month goes to the next open one.
 */
import { randomUUID } from 'crypto';
import { Role, type PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { asDate } from '../helpers/erp-hr-fixtures';
import { closeCommand, lockPeriodForTest } from '../helpers/erp-close';
import { amountsIn, openPayrollShop, PAYROLL_CODES, reasonOf, weekDays, type PaidPerson, type PayrollShop } from '../helpers/erp-payroll-fixtures';
import type { RequestContext } from '@/app-layer/types';
import { closeErpFiscalPeriod } from '@/app-layer/usecases/erp/books';
import { decideErpCloseImport, importErpCloseBalances } from '@/app-layer/usecases/erp/close/imports';
import { readCloseReadingsInTx } from '@/app-layer/usecases/erp/close/items';
import { freezeErpCloseRun, getErpCloseSnapshot, lockErpCloseRun } from '@/app-layer/usecases/erp/close/lock';
import { monthHasPayRunInTx } from '@/app-layer/usecases/erp/close/sources/payroll';
import { getErpCloseRun, signErpCloseItem, startErpCloseRun } from '@/app-layer/usecases/erp/close/runs';
import { cancelAbsence } from '@/app-layer/usecases/erp/hr/absences';
import { getTimeMonth, reopenTimeMonth } from '@/app-layer/usecases/erp/hr/months';
import { discardErpPayRun } from '@/app-layer/usecases/erp/hr/payroll/run-decisions';
import { postErpPayRun } from '@/app-layer/usecases/erp/hr/payroll/run-posting';
import { prepareErpPayRunCorrection } from '@/app-layer/usecases/erp/hr/payroll/runs';
import { voidShift } from '@/app-layer/usecases/erp/hr/shifts';
import { postErpJournal, postErpSourceEvent } from '@/app-layer/usecases/erp/journals';
import { figureMatches, type CloseSourceReading } from '@/lib/erp/close/contract';
import { runInTenantContext } from '@/lib/db-context';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);

const [JULY, AUGUST, SEPTEMBER, OCTOBER] = ['2026-07', '2026-08', '2026-09', '2026-10'];
const ACK = { acknowledgeSmallGroup: true, acknowledgeIsolated: true };
const LIABILITIES = ['NET_PAY', 'INCOME_TAX', 'STATE_INSURANCE', 'SUPPLEMENTARY_PENSION', 'PROFESSIONAL_PENSION', 'HEALTH_INSURANCE', 'NET_DEDUCTIONS'] as const;

const shops: PayrollShop[] = [];
async function openShop(label: string, names: readonly string[]): Promise<{ shop: PayrollShop; people: PaidPerson[] }> {
    const shop = await openPayrollShop(prisma, label);
    shops.push(shop);
    const { tenantId } = shop.ws;
    // Every account has its place in the statements, so only payroll can hold a month here.
    await prisma.erpAccount.updateMany({ where: { tenantId, nature: 'DEBIT' }, data: { statementLine: 'PL.13', version: { increment: 1 } } });
    await prisma.erpAccount.updateMany({ where: { tenantId, nature: 'CREDIT' }, data: { statementLine: 'BS.E.8.1', version: { increment: 1 } } });
    const people: PaidPerson[] = [];
    for (const name of names) people.push(await shop.person(name));
    return { shop, people };
}

afterAll(async () => {
    for (const { ws } of shops) {
        const mine = { where: { tenantId: ws.tenantId } };
        await prisma.taskLink.deleteMany(mine);
        await prisma.erpCloseImport.deleteMany(mine);
        await prisma.erpCloseItem.deleteMany(mine);
        await prisma.erpCloseSnapshot.deleteMany(mine);
        await prisma.erpCloseRun.deleteMany(mine);
    }
    for (const shop of shops) await shop.close();
    await prisma.$disconnect();
});

type Code = 'PAYROLL' | 'UNPOSTED';
async function readings(ctx: RequestContext, bookId: string, periodCode: string): Promise<Record<Code, CloseSourceReading>> {
    const all = await runInTenantContext(ctx, (db) => readCloseReadingsInTx(db, ctx.tenantId, bookId, periodCode));
    return { PAYROLL: all.byCode.get('PAYROLL') as CloseSourceReading, UNPOSTED: all.byCode.get('UNPOSTED') as CloseSourceReading };
}
const read = (shop: PayrollShop, periodCode: string) => readings(shop.preparer, shop.ws.bookId, periodCode);
const waits = (r: CloseSourceReading) => r.blockers.map((b) => (b.ref ? `${b.code} ${b.ref}` : b.code));
const periodOf = (shop: PayrollShop, periodCode: string) => prisma.erpFiscalPeriod.findFirstOrThrow({ where: { tenantId: shop.ws.tenantId, periodCode } });
/** The database's own answer to whether the month closes only through a close run. */
async function databaseHolds(shop: PayrollShop, periodCode: string): Promise<boolean> {
    const { id } = await periodOf(shop, periodCode);
    const [row] = await prisma.$queryRaw<Array<{ holds: boolean }>>`SELECT erp_period_needs_close_run(p) AS holds FROM "ErpFiscalPeriod" p WHERE p."id" = ${id}`;
    return row.holds;
}
const plainClose = async (shop: PayrollShop, periodCode: string) => {
    const { id, version } = await periodOf(shop, periodCode);
    return reasonOf(closeErpFiscalPeriod(shop.approver, id, { expectedVersion: version }));
};
/** Whether ERP itself runs the month's payroll, asked as the statement of a balance asks it. */
const paidByErp = async (shop: PayrollShop, periodCode: string) => {
    const { tenantId, bookId } = shop.ws;
    const { startsOn, endsOn } = await periodOf(shop, periodCode);
    return runInTenantContext(shop.preparer, (db) => monthHasPayRunInTx(db, { tenantId, bookId, periodCode, startsOn, endsOn }));
};
const start = (ctx: RequestContext, bookId: string, periodCode: string) => startErpCloseRun(ctx, { bookId, periodCode, commandId: closeCommand() });
const lineOf = (run: Awaited<ReturnType<typeof getErpCloseRun>>, code: string) => {
    const line = run.items.find((i) => i.itemCode === code) as (typeof run)['items'][number];
    return { ...line, reading: line.reading as unknown as CloseSourceReading };
};
async function signAll(ctx: RequestContext, bookId: string, runId: string) {
    for (const i of (await getErpCloseRun(ctx, bookId, runId)).items) {
        if (i.itemStatus !== 'NOT_APPLICABLE' && !i.current) await signErpCloseItem(ctx, bookId, runId, i.itemCode, { expectedVersion: i.version });
    }
}
const state = (shop: PayrollShop, periodCode: string, balance: string) => {
    const days = new Date(Date.UTC(Number(periodCode.slice(0, 4)), Number(periodCode.slice(5)), 0)).toISOString().slice(0, 10);
    return importErpCloseBalances(shop.preparer, {
        bookId: shop.ws.bookId, periodCode, sourceCode: 'PAYROLL', asOfDay: days, balances: [{ accountCode: PAYROLL_CODES.NET_PAY, balance }], pending: [], evidenceReference: 'SYN-PAYROLL', commandId: closeCommand(),
    });
};
const owedBy = (runId: string) => prisma.erpPayrollObligation.findMany({ where: { runId } });

describe('a company of three, paid by ERP', () => {
    let shop: PayrollShop;
    let people: PaidPerson[];
    let bookId = '';
    let julyRun = '';

    beforeAll(async () => {
        ({ shop, people } = await openShop('close-three', ['Synthetic A', 'Synthetic B', 'Synthetic C']));
        bookId = shop.ws.bookId;
        await shop.work(people, JULY);
        await shop.approveMonth(JULY);
    });

    it('names the payroll of a month somebody worked, and closes nothing around it', async () => {
        const { PAYROLL } = await read(shop, JULY);
        expect(PAYROLL).toMatchObject({ applies: true, agrees: false });
        expect(waits(PAYROLL)).toEqual(['PAYROLL_MISSING']);
        expect(await plainClose(shop, JULY)).toBe('ERP_PERIOD_NEEDS_CLOSE_RUN');
    });

    it('takes no stated balance once ERP has a pay run of the month', async () => {
        const stated = await state(shop, JULY, '-1.00');
        expect(await databaseHolds(shop, JULY)).toBe(true);
        await decideErpCloseImport(shop.approver, bookId, stated.id, { decision: 'REJECT', rejectionCode: 'WRONG_FIGURES', expectedVersion: stated.version });
        expect(await databaseHolds(shop, JULY)).toBe(false);
        const waiting = await state(shop, JULY, '-2.00');

        expect(await paidByErp(shop, JULY)).toBe(false);
        const discarded = await shop.prepare(JULY);
        expect([await paidByErp(shop, JULY), await paidByErp(shop, AUGUST)]).toEqual([true, false]);
        expect(await reasonOf(state(shop, JULY, '-1.00'))).toBe('ERP_CLOSE_PAYROLL_IN_ERP');
        expect(await reasonOf(decideErpCloseImport(shop.approver, bookId, waiting.id, { decision: 'APPROVE', expectedVersion: waiting.version }))).toBe('ERP_CLOSE_PAYROLL_IN_ERP');
        await decideErpCloseImport(shop.approver, bookId, waiting.id, { decision: 'REJECT', rejectionCode: 'WRONG_FIGURES', expectedVersion: waiting.version });
        const { PAYROLL } = await read(shop, JULY);
        expect(PAYROLL.readFrom).toBe('PAY_RUNS');
        expect(waits(PAYROLL)).toEqual(['PAYROLL_MISSING', expect.stringMatching(/^PAY_RUN_NOT_APPROVED 2026-07\/\d+$/)]);
        expect(await databaseHolds(shop, JULY)).toBe(true);
        // A discarded run is no run: the company may still say it is paid elsewhere.
        await discardErpPayRun(shop.preparer, discarded.id, { expectedVersion: discarded.version, discardCode: 'SOURCE_CHANGED' });
        expect(await paidByErp(shop, JULY)).toBe(false);
        expect((await read(shop, JULY)).PAYROLL.readFrom).toBeUndefined();
        expect(await databaseHolds(shop, JULY)).toBe(false);
    });

    it('holds the month while the approved run has not reached the ledger', async () => {
        const run = await shop.decide(await shop.prepare(JULY));
        julyRun = run.id;
        const { PAYROLL, UNPOSTED } = await read(shop, JULY);
        expect(waits(UNPOSTED)).toEqual([expect.stringMatching(/^PAY_RUN_NOT_POSTED 2026-07\/\d+$/)]);
        expect(UNPOSTED.agrees).toBe(false);
        expect(PAYROLL).toMatchObject({ applies: true, agrees: false, blockers: [] });
        expect(PAYROLL.figures.map((f) => f.figure)).toEqual(LIABILITIES.map((l) => `PAYROLL_${l}`));
        const net = (await owedBy(run.id)).find((o) => o.liability === 'NET_PAY');
        expect(PAYROLL.figures[0]).toMatchObject({ accountCode: PAYROLL_CODES.NET_PAY, ledgerMinor: '0', sourceMinor: String(0 - Number(net?.amountMinor)) });
        // No journal, no close run and no import: the database holds it for the run alone.
        expect(await prisma.erpJournal.count({ where: { bookId } })).toBe(0);
        expect(await databaseHolds(shop, JULY)).toBe(true);
        expect(await plainClose(shop, JULY)).toBe('ERP_PERIOD_NEEDS_CLOSE_RUN');
    });

    it('agrees with the posted run liability by liability, and locks', async () => {
        await postErpPayRun(shop.preparer, julyRun);
        const { PAYROLL, UNPOSTED } = await read(shop, JULY);
        expect(waits(UNPOSTED)).toEqual([]);
        expect(PAYROLL).toMatchObject({ applies: true, agrees: true, blockers: [] });
        const owed = new Map((await owedBy(julyRun)).map((o) => [o.liability as string, o.amountMinor]));
        expect(PAYROLL.figures.map((f) => [f.figure, f.ledgerMinor, f.sourceMinor, f.differenceMinor])).toEqual(
            LIABILITIES.map((l) => [`PAYROLL_${l}`, String(0 - Number(owed.get(l))), String(0 - Number(owed.get(l))), '0']),
        );
        const said = JSON.stringify(PAYROLL);
        for (const p of people) expect(said).not.toContain(p.name);
        expect(said).not.toMatch(/people|employment|head/i);

        const run = await start(shop.preparer, bookId, JULY);
        await signAll(shop.preparer, bookId, run.id);
        const frozen = await freezeErpCloseRun(shop.preparer, bookId, run.id, { expectedVersion: 1 });
        expect((await lockErpCloseRun(shop.approver, bookId, run.id, { expectedVersion: frozen.version })).closeStatus).toBe('LOCKED');
        expect((await periodOf(shop, JULY)).status).toBe('CLOSED');
    });

    const reopen = async () => {
        const { version } = await getTimeMonth(shop.preparer, JULY, { bookId });
        await reopenTimeMonth(shop.preparer, JULY, { bookId, expectedVersion: version as number, reopenCause: 'LATE_ABSENCE' });
    };
    /** A day of July the person turns out not to have been paid for. */
    const loseADay = async (person: PaidPerson, day: string) => {
        const { tenantId } = shop.ws;
        const shift = await prisma.erpShift.findFirstOrThrow({ where: { employmentId: person.id, workedOn: asDate(day), shiftStatus: 'APPROVED' } });
        await voidShift(shop.hr, shift.id, { expectedVersion: shift.version });
        const absence = await prisma.erpAbsence.create({
            data: { tenantId, employmentId: person.id, absenceKind: 'UNPAID_LEAVE', startsOn: asDate(day), endsOn: asDate(day), workingDays: 1, requestedByUserId: shop.hr.userId as string },
        });
        await prisma.erpAbsence.update({ where: { id: absence.id }, data: { absenceStatus: 'APPROVED', decidedByUserId: shop.preparer.userId as string, decidedAt: new Date(), version: 2 } });
        return absence.id;
    };
    const correct = (accrualOn: string) =>
        prepareErpPayRunCorrection(shop.preparer, { bookId, periodCode: JULY, paymentOn: accrualOn, withholdingOn: accrualOn, accrualOn, commandId: randomUUID() });
    const DAY = '2026-07-15';

    it('corrects the locked month in the next open one, and shows no amount of one person', async () => {
        await reopen();
        const lost = await loseADay(people[0], DAY);
        await shop.approveMonth(JULY);
        const run = await shop.decide(await correct('2026-08-31'), ACK);
        expect(waits((await read(shop, AUGUST)).UNPOSTED)).toEqual([`PAY_RUN_NOT_POSTED 2026-07/${(await prisma.erpPayRun.findUniqueOrThrow({ where: { id: run.id } })).runNumber}`]);
        await postErpPayRun(shop.preparer, run.id);
        const journal = await prisma.erpJournal.findFirstOrThrow({ where: { bookId, source: { is: { sourceId: run.id } } } });
        expect(journal.entryDate).toEqual(asDate('2026-08-31'));

        // It accrued in August, so August is a month ERP pays.
        expect(await paidByErp(shop, AUGUST)).toBe(true);
        const { PAYROLL } = await read(shop, AUGUST);
        // August's own payroll is still missing: a correction of July is not it.
        expect(waits(PAYROLL)).toEqual(['PAYROLL_MISSING']);
        expect(PAYROLL.figures.every((f) => figureMatches(f) && f.withheld === 'TOO_FEW_PEOPLE' && f.ledgerMinor === null && f.sourceMinor === null && f.differenceMinor === null)).toBe(true);
        expect(amountsIn(JSON.stringify(PAYROLL), (await owedBy(run.id)).map((o) => o.amountMinor).filter((n) => n !== 0).map(Math.abs))).toEqual([]);

        // The day comes back to one person and leaves another who earns the same: nothing is owed, so no journal is.
        await reopen();
        await cancelAbsence(shop.hr, lost, { expectedVersion: 2 });
        await shop.work([people[0]], JULY, weekDays(JULY).filter((d) => d !== DAY));
        await loseADay(people[1], DAY);
        await shop.approveMonth(JULY);
        const even = await shop.decide(await correct('2026-10-31'), ACK);
        expect((await owedBy(even.id)).map((o) => o.amountMinor)).toEqual(LIABILITIES.map(() => 0));
        const october = await read(shop, OCTOBER);
        expect(waits(october.UNPOSTED)).toEqual([]);
        expect(await databaseHolds(shop, OCTOBER)).toBe(false);
        expect(october.PAYROLL.figures.every(figureMatches)).toBe(true);
        expect(waits(october.PAYROLL)).toEqual(['PAYROLL_MISSING']);
    });

    it('says that a payroll journal no run explains differs', async () => {
        const [september, october] = [(await read(shop, SEPTEMBER)).PAYROLL, (await read(shop, OCTOBER)).PAYROLL];
        // Nobody has stated September's balance, so there is no figure to set beside the ledger's.
        expect([waits(september), september.figures]).toEqual([['PAYROLL_MISSING'], []]);
        await postErpSourceEvent(shop.preparer, bookId, {
            eventId: randomUUID(), sourceSystem: 'TEST', documentType: 'ENTRY', sourceId: randomUUID(), revision: 1, effectType: 'POST', subledger: 'PAYROLL', entryDate: '2026-08-20',
            lines: [{ accountCode: '604', side: 'DEBIT', amount: '5.00' }, { accountCode: PAYROLL_CODES.INCOME_TAX, side: 'CREDIT', amount: '5.00' }],
        });
        const { PAYROLL } = await read(shop, AUGUST);
        expect(PAYROLL.agrees).toBe(false);
        expect(PAYROLL.figures.filter((f) => !figureMatches(f)).map((f) => f.figure)).toEqual(['PAYROLL_INCOME_TAX']);
        // Another month is not moved by it.
        expect((await read(shop, OCTOBER)).PAYROLL.watermark).toBe(october.watermark);
    });

    it('posts nothing into a locked month: the run stays approved and holds the next close', async () => {
        await shop.work(people, AUGUST);
        await shop.approveMonth(AUGUST);
        const run = await shop.decide(await shop.prepare(AUGUST));
        const journals = await prisma.erpJournal.count({ where: { bookId } });
        await lockPeriodForTest(prisma, (await periodOf(shop, AUGUST)).id, shop.approverId);
        expect(await reasonOf(postErpPayRun(shop.preparer, run.id))).toBe('ERP_PERIOD_CLOSED');
        expect(await prisma.erpPayRun.findUniqueOrThrow({ where: { id: run.id } })).toMatchObject({ runStatus: 'APPROVED', postedAt: null, postedJournalId: null, version: run.version });
        expect(await prisma.erpJournal.count({ where: { bookId } })).toBe(journals);
        expect(waits((await read(shop, SEPTEMBER)).UNPOSTED)).toEqual([expect.stringMatching(/^PAY_RUN_NOT_POSTED 2026-08\/\d+$/)]);
    });
});

describe('a company of two', () => {
    let shop: PayrollShop;
    let bookId = '';
    let reader: RequestContext;
    let runId = '';
    let closeId = '';
    let amounts: number[] = [];

    beforeAll(async () => {
        const made = await openShop('close-two', ['Synthetic D', 'Synthetic E']);
        shop = made.shop;
        bookId = shop.ws.bookId;
        await prisma.erpAccount.updateMany({ where: { bookId, code: PAYROLL_CODES.INCOME_TAX }, data: { restricted: true, version: { increment: 1 } } });
        reader = await shop.ws.ctxOf(await shop.ws.addMember('reader', Role.READER));
        await shop.work(made.people, JULY);
        await shop.approveMonth(JULY);
        const run = await shop.decide(await shop.prepare(JULY), ACK);
        runId = run.id;
        amounts = [...new Set((await owedBy(runId)).map((o) => o.amountMinor))].filter((n) => n > 0);
        expect(amounts.length).toBeGreaterThan(3);
        closeId = (await start(shop.hr, bookId, JULY)).id;
    });

    it('says only that it differs, also in the refusal, while a draft waits for a second person', async () => {
        const posted = await postErpPayRun(shop.preparer, runId);
        expect(posted).toMatchObject({ journalStatus: 'DRAFT', posted: false });
        const now = await getErpCloseRun(reader, bookId, closeId);
        expect(waits(lineOf(now, 'UNPOSTED').reading)).toEqual(['DRAFT_JOURNAL 2026-07-31', expect.stringMatching(/^PAY_RUN_NOT_POSTED 2026-07\/\d+$/)]);
        const line = lineOf(now, 'PAYROLL');
        expect(line.reading.agrees).toBe(false);
        expect(line.reading.figures.find((f) => f.figure === 'PAYROLL_NET_PAY')).toMatchObject({ matches: false, withheld: 'TOO_FEW_PEOPLE', ledgerMinor: null, sourceMinor: null, differenceMinor: null });
        expect(amountsIn(JSON.stringify(now), amounts)).toEqual([]);
        const refused = await signErpCloseItem(shop.preparer, bookId, closeId, 'PAYROLL', { expectedVersion: line.version }).catch((e) => e);
        expect(refused.details.reason).toBe('ERP_CLOSE_SOURCE_UNRESOLVED');
        expect(refused.details.figures.length).toBeGreaterThan(0);
        expect(amountsIn(JSON.stringify(refused.details), amounts)).toEqual([]);

        // The second person posts the journal; the run needs no second call to count as posted.
        const draft = await prisma.erpJournal.findUniqueOrThrow({ where: { id: posted.journalId as string } });
        await postErpJournal(shop.approver, draft.id, { expectedVersion: draft.version });
        const after = await readings(shop.preparer, bookId, JULY);
        expect([waits(after.UNPOSTED), after.UNPOSTED.agrees, after.PAYROLL.agrees]).toEqual([[], true, true]);
    });

    it('shows the amounts to a holder of the pay key, on record, and to nobody else', async () => {
        const audits = () => prisma.auditLog.count({ where: { tenantId: shop.ws.tenantId, action: 'ERP_PAY_READ', entityId: runId, userId: shop.approver.userId as string } });
        const before = await audits();
        const open = lineOf(await getErpCloseRun(shop.approver, bookId, closeId), 'PAYROLL').reading;
        expect(open.figures[0].sourceMinor).toBe(String(0 - Number((await owedBy(runId)).find((o) => o.liability === 'NET_PAY')?.amountMinor)));
        expect(open.figures.some((f) => f.withheld)).toBe(false);
        expect(await audits()).toBe(before + 1);
        for (const ctx of [reader, shop.hr]) {
            const closed = lineOf(await getErpCloseRun(ctx, bookId, closeId), 'PAYROLL').reading;
            expect(closed.figures.every((f) => f.matches === true && f.sourceMinor === null)).toBe(true);
            expect(closed.watermark).toBe(open.watermark);
        }
    });

    it('keeps no amount in what is signed, frozen or written to the trail, whoever did it', async () => {
        await signAll(shop.preparer, bookId, closeId);
        const frozen = await freezeErpCloseRun(shop.preparer, bookId, closeId, { expectedVersion: 1 });
        const item = await prisma.erpCloseItem.findFirstOrThrow({ where: { closeRunId: closeId, itemCode: 'PAYROLL' } });
        expect(item.itemStatus).toBe('SIGNED');
        const snapshot = await getErpCloseSnapshot(shop.approver, bookId, closeId, frozen.snapshotNo as number);
        const sources = (snapshot.frozen as unknown as { sources: CloseSourceReading[] }).sources;
        const trail = await prisma.auditLog.findMany({ where: { tenantId: shop.ws.tenantId, action: { startsWith: 'ERP_CLOSE' } } });
        expect(trail.length).toBeGreaterThan(2);
        for (const kept of [item.signedReadingJson, sources.find((s) => s.code === 'PAYROLL'), trail.map((r) => r.detailsJson)]) {
            expect(kept).toBeTruthy();
            expect(amountsIn(JSON.stringify(kept), amounts)).toEqual([]);
        }
        expect((await lockErpCloseRun(shop.hr, bookId, closeId, { expectedVersion: frozen.version })).closeStatus).toBe('LOCKED');
    });
});

describe('payroll kept outside ERP', () => {
    it('keeps the stated balance for a month with no pay run', async () => {
        const { shop } = await openShop('close-outside', ['Synthetic F']);
        const { bookId } = shop.ws;
        await postErpSourceEvent(shop.preparer, bookId, {
            eventId: randomUUID(), sourceSystem: 'TEST', documentType: 'ENTRY', sourceId: randomUUID(), revision: 1, effectType: 'POST', subledger: 'PAYROLL', entryDate: '2026-07-31',
            lines: [{ accountCode: '604', side: 'DEBIT', amount: '900.00' }, { accountCode: PAYROLL_CODES.NET_PAY, side: 'CREDIT', amount: '900.00' }],
        });
        expect(waits((await read(shop, JULY)).PAYROLL)).toEqual(['PAYROLL_MISSING']);
        const stated = await state(shop, JULY, '-900.00');
        expect(waits((await read(shop, JULY)).PAYROLL)).toEqual(['IMPORT_NOT_REVIEWED 1']);
        await decideErpCloseImport(shop.approver, bookId, stated.id, { decision: 'APPROVE', expectedVersion: stated.version });
        const { PAYROLL } = await read(shop, JULY);
        expect(PAYROLL).toMatchObject({ applies: true, agrees: true, blockers: [], figures: [{ figure: 'ACCOUNT_BALANCE', ledgerMinor: '-90000', sourceMinor: '-90000' }] });
        expect(PAYROLL.readFrom).toBeUndefined();
    });

    it('never says that a month with nobody and nothing in it matches', async () => {
        const { shop } = await openShop('close-nobody', []);
        const { PAYROLL } = await read(shop, JULY);
        expect(PAYROLL).toMatchObject({ applies: false, agrees: false, figures: [], blockers: [] });
        expect(await databaseHolds(shop, JULY)).toBe(false);
        expect(await plainClose(shop, JULY)).toBe('accepted');
    });
});
