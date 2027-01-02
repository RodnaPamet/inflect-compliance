/**
 * What goes wrong between a month's payroll and НАП, and how it is put right
 * (Inflect Business P24.H). Written against the design, not against the code:
 * wrong numbers half taken, one form answered and the other lost, pay that
 * moves between filings, people nobody could calculate, answers that come a
 * day late, and rows changed behind the usecases.
 */
import type { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { payrollBrakes } from '../helpers/erp-declaration-brakes';
import { cmd, JULY, openFilingShop, results, sha, writeAs, type FilingShop } from '../helpers/erp-declaration-review';
import { reasonOf } from '../helpers/erp-payroll-fixtures';
import { runInTenantContext } from '@/lib/db/rls-middleware';
import { encryptField, hashForLookup } from '@/lib/security/encryption';
import { saveDeclarationName } from '@/app-layer/usecases/erp/hr/declarations/details';
import { readDeclarationPayments } from '@/app-layer/usecases/erp/hr/declarations/payments';
import { readDeclaration } from '@/app-layer/usecases/erp/hr/declarations/views';
import { approveDeclaration, discardDeclaration, submitDeclaration } from '@/app-layer/usecases/erp/hr/declarations/declarations';

jest.mock('@/lib/erp/declarations/brakes', () => require('../helpers/erp-declaration-brakes').mockedBrakes());

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);
afterAll(() => prisma.$disconnect());
afterEach(() => { payrollBrakes.dispatch = true; payrollBrakes.prepare = true; });

async function renumber(s: FilingShop, employeeId: string): Promise<void> {
    const personalIdentifier = `NEW${cmd().slice(0, 7)}`;
    const had = await prisma.erpEmployeeStatutoryRecord.findFirstOrThrow({ where: { tenantId: s.w.tenantId, employeeId } });
    await prisma.erpEmployeeStatutoryRecord.update({
        where: { id: had.id }, data: { personalIdentifier, personalIdentifierHash: hashForLookup(`${s.w.tenantId}:${personalIdentifier}`), version: had.version + 1 },
    });
}
const planned = async (s: FilingShop, id: string) => (await readDeclaration(s.w.clerk, id)).records.map((r) => [s.people.findIndex((p) => p.id === r.employmentId), r.code]);
const states = async (s: FilingShop) => {
    const m = await s.month();
    return { reconciled: m.reconciled, people: s.people.map((p) => m.people.find((x) => x.employmentId === p.id)?.state) };
};

describe('one month, filed and refused in parts', () => {
    let s: FilingShop;
    beforeAll(async () => { s = await openFilingShop(prisma, 'fr-a', ['Синтетична Тестова Алфова', 'Синтетична Тестова Браво', 'Синтетична Тестова Чарлиева']); });
    afterAll(() => s.close());

    it('finishes a month whose one form was answered and whose other never arrived, after a name changed', async () => {
        const d = await s.approved(await s.prepare());
        const { NAP_D1, NAP_D6 } = await s.handOff(Object.values(await s.ready(d.id)));
        await s.decide(await s.receipt(NAP_D1, 'A1'), 'ACCEPTED');
        await s.notSent(NAP_D6);
        const { version } = await saveDeclarationName(s.w.clerk, s.people[0].id, { familyName: 'Алфова-Новакова', initials: 'СТ', expectedVersion: null });
        expect(version).toBe(1);

        // It cannot be put aside: half of it stands at the authority. So the other half goes as approved.
        const now = await readDeclaration(s.w.clerk, d.id);
        expect(await reasonOf(discardDeclaration(s.w.clerk, d.id, { expectedVersion: now.version, discardCode: 'SOURCE_CHANGED' }))).toBe('ERP_DECLARATION_ATTEMPT_OPEN');
        expect(await reasonOf(s.prepare())).toBe('ERP_DECLARATION_OPEN');
        await s.accepted(d.id, 'A2');
        expect((await readDeclaration(s.w.clerk, d.id)).outcome).toBe('ACCEPTED');
        // The change is what the next declaration carries, and nothing else.
        const next = await s.approved(await s.prepare());
        expect(await planned(s, next.id)).toEqual([[0, 'CORRECTION']]);
        expect((await readDeclaration(s.w.clerk, next.id)).columns).toEqual([]);
        await s.accepted(next.id, 'A3');
        expect(await states(s)).toEqual({ reconciled: true, people: ['ACCEPTED', 'ACCEPTED', 'ACCEPTED'] });
    });

    it('keeps asking to delete a wrong number whose deletion was refused, though the right one was taken', async () => {
        await renumber(s, s.people[1].employeeId);
        const d = await s.approved(await s.prepare());
        expect(await planned(s, d.id)).toEqual([[1, 'DELETION'], [1, 'INITIAL']]);
        const { records } = await readDeclaration(s.w.clerk, d.id);
        const { NAP_D1 } = await s.filed(d.id, 'B1');
        await s.decide(NAP_D1, 'PARTLY_ACCEPTED', { records: results(records, [records[0].id]) });
        // The authority now holds this person twice, so the records say more than payroll does.
        expect(await states(s)).toEqual({ reconciled: false, people: ['ACCEPTED', 'CHANGED_SINCE', 'ACCEPTED'] });
        const again = await s.approved(await s.prepare());
        expect(await planned(s, again.id)).toEqual([[1, 'DELETION']]);
        await s.accepted(again.id, 'B2');
        expect(await states(s)).toEqual({ reconciled: true, people: ['ACCEPTED', 'ACCEPTED', 'ACCEPTED'] });
        expect(await reasonOf(s.prepare())).toBe('ERP_DECLARATION_NOTHING_TO_DECLARE');
    });

    it('files the right number again when only its deletion was taken', async () => {
        await renumber(s, s.people[2].employeeId);
        const d = await s.approved(await s.prepare());
        const { records } = await readDeclaration(s.w.clerk, d.id);
        const { NAP_D1 } = await s.filed(d.id, 'C1');
        await s.decide(NAP_D1, 'PARTLY_ACCEPTED', { records: results(records, [records[1].id]) });
        expect(await states(s)).toEqual({ reconciled: false, people: ['ACCEPTED', 'ACCEPTED', 'REFUSED'] });
        const again = await s.approved(await s.prepare());
        expect(await planned(s, again.id)).toEqual([[2, 'INITIAL']]);
        await s.accepted(again.id, 'C2');
        expect((await states(s)).reconciled).toBe(true);
    });
});

describe('pay that moves between filings', () => {
    let s: FilingShop;
    beforeAll(async () => { s = await openFilingShop(prisma, 'fr-b', ['Синтетична Тестова Делтова', 'Синтетична Тестова Ехова', 'Синтетична Тестова Фокстротова', 'Синтетична Тестова Голфова'], { 'Синтетична Тестова Голфова': { terms: false } }); });
    afterAll(() => s.close());

    it('names somebody left out of payroll, and the month is not whole without them', async () => {
        const d = await s.prepare();
        expect(d.warningCodes).toEqual(['OVERDUE', 'PERSON_LEFT_OUT']);
        expect((await readDeclaration(s.w.clerk, d.id)).findings.find((f) => f.code === 'PERSON_LEFT_OUT')?.person?.employmentId).toBe(s.people[3].id);
        await s.accepted((await s.approved(d)).id, 'D1');
        expect(await states(s)).toEqual({ reconciled: false, people: ['ACCEPTED', 'ACCEPTED', 'ACCEPTED', 'NOT_ACCEPTED'] });
    });

    it('raises, lowers and adds a person over three rounds with one refused each time, and ends at payroll to the cent', async () => {
        await s.w.shop.terms(s.people[3].id);
        await s.raise(s.people[0], '100.00');
        const one = await s.approved(await s.prepare('CONTRIBUTIONS', { increaseBasis: 'PAY_FOR_MONTH' }));
        expect(await planned(s, one.id)).toEqual([[0, 'CORRECTION'], [3, 'INITIAL']].sort((a, b) => s.people[a[0] as number].id.localeCompare(s.people[b[0] as number].id)));
        const first = await readDeclaration(s.w.clerk, one.id);
        expect(first.columns.map((c) => c.code)).toEqual(['REGULAR']);
        // Form 1 loses one record. Form 6 is refused whole.
        const lost = first.records.find((r) => r.employmentId === s.people[3].id)!;
        const a = await s.filed(one.id, 'E1');
        await s.decide(a.NAP_D1, 'PARTLY_ACCEPTED', { records: results(first.records, [lost.id]) });
        await s.decide(a.NAP_D6, 'REJECTED', { codes: ['E-7'] });
        expect((await readDeclaration(s.w.clerk, one.id)).outcome).toBe('PARTLY_ACCEPTED');

        // Pay goes down for somebody else before the second round.
        await s.lower(s.people[1], '2026-07-15');
        const two = await s.approved(await s.prepare('CONTRIBUTIONS', { increaseBasis: 'PAY_FOR_MONTH' }));
        const second = await readDeclaration(s.w.clerk, two.id);
        expect(new Map(second.records.map((r) => [r.employmentId, r.code]))).toEqual(new Map([[s.people[1].id, 'CORRECTION'], [s.people[3].id, 'INITIAL']]));
        const b = await s.filed(two.id, 'E2');
        await s.decide(b.NAP_D6, 'ACCEPTED');
        await s.decide(b.NAP_D1, 'PARTLY_ACCEPTED', { records: results(second.records, [second.records.find((r) => r.employmentId === s.people[1].id)!.id]) });

        const three = await s.approved(await s.prepare('CONTRIBUTIONS', { increaseBasis: 'PAY_FOR_MONTH' }));
        const third = await readDeclaration(s.w.clerk, three.id);
        expect([third.records.map((r) => [r.employmentId, r.code]), third.columns]).toEqual([[[s.people[1].id, 'CORRECTION']], []]);
        await s.accepted(three.id, 'E3');
        const end = await s.month();
        expect(end.reconciled).toBe(true);
        for (const l of end.liabilities) expect([l.acceptedRecords, l.acceptedColumns, l.difference]).toEqual([l.payroll, l.payroll, '0.00']);
        // Whoever was taken first keeps the first number.
        expect(end.people.find((p) => p.employmentId === s.people[2].id)?.acceptedReference).toBe('D1-NAP_D1');
    });
});

describe('answers that come late, twice, or to the wrong filing', () => {
    let s: FilingShop;
    beforeAll(async () => { s = await openFilingShop(prisma, 'fr-c', ['Синтетична Тестова Хотелова', 'Синтетична Тестова Индиева', 'Синтетична Тестова Жулиетова']); });
    afterAll(() => s.close());
    const count = () => prisma.erpDeclarationAttemptEvent.count({ where: { tenantId: s.w.tenantId } });

    it('reads as unknown a day after it left, takes the late answer, and is never sent again', async () => {
        const d = await s.approved(await s.prepare());
        const { NAP_D1, NAP_D6 } = await s.handOff(Object.values(await s.ready(d.id)));
        const tomorrow = new Date(Date.now() + 25 * 3_600_000);
        const later = await readDeclaration(s.w.clerk, d.id, tomorrow);
        expect(later.attempts.map((a) => a.status)).toEqual(['UNKNOWN', 'UNKNOWN']);
        // Two people both ask again at once. Nothing new is made.
        expect(await Promise.all([reasonOf(s.ready(d.id)), reasonOf(s.ready(d.id))])).toEqual(['ERP_DECLARATION_ATTEMPT_OPEN', 'ERP_DECLARATION_ATTEMPT_OPEN']);
        expect(await reasonOf(s.handOff([NAP_D1, NAP_D6]))).toBe('ERP_DECLARATION_ATTEMPT_STATE');

        // A number belongs to one attempt, whoever records it first.
        const got = await s.receipt(NAP_D1, 'F-1');
        const events = await count();
        const again = await s.receipt({ ...NAP_D1 }, 'F-1');
        expect([again.replayed, again.version, await count()]).toEqual([true, got.version, events]);
        expect(await reasonOf(s.receipt(got, 'F-9'))).toBe('ERP_DECLARATION_ATTEMPT_STATE');
        // Two people record the answer to form 6 at once.
        const both = await Promise.allSettled([s.receipt(NAP_D6, 'F-2'), s.receipt(NAP_D6, 'F-2')]);
        expect(both.map((r) => r.status === 'fulfilled' && r.value.replayed).sort()).toEqual([false, true]);
        const d6 = (both[0] as PromiseFulfilledResult<Awaited<ReturnType<FilingShop['receipt']>>>).value;

        // Form 1 refused whole, form 6 taken: two people decide at once, and one decides.
        const decided = await Promise.all([reasonOf(s.decide(got, 'REJECTED', { codes: ['E-1'] })), reasonOf(s.decide(got, 'ACCEPTED'))]);
        expect(decided.filter((r) => r === 'accepted')).toHaveLength(1);
        await s.decide(d6, 'ACCEPTED');
        const settled = await readDeclaration(s.w.clerk, d.id);
        const refused = decided[0] === 'accepted';
        expect(settled.outcome).toBe(refused ? 'PARTLY_ACCEPTED' : 'ACCEPTED');
        expect(await s.payments()).toEqual([]);
    });

    it('takes no answer from before it left, nor one from tomorrow', async () => {
        const d = await s.approved(await s.prepare('TAX'));
        expect(d.warningCodes).toEqual(['OVERDUE']);
        const { NAP_D6 } = await s.handOff(Object.values(await s.ready(d.id)));
        expect(await reasonOf(s.receipt(NAP_D6, 'G-1', new Date(Date.now() - 86_400_000)))).toBe('ERP_DECLARATION_EVENT_TIME');
        expect(await reasonOf(s.receipt(NAP_D6, 'G-1', new Date(Date.now() + 86_400_000)))).toBe('ERP_DECLARATION_EVENT_TIME');
        // Contributions and tax number their form 6 in one series: a number used there is not used here.
        const used = await prisma.erpDeclarationAttempt.findFirstOrThrow({ where: { tenantId: s.w.tenantId, attemptService: 'NAP_D6', incomingNumber: 'F-2' } });
        expect(used.declarationId).not.toBe(d.id);
        expect(await reasonOf(s.receipt(NAP_D6, 'F-2'))).toBe('ERP_DECLARATION_NUMBER_USED');
        await s.decide(await s.receipt(NAP_D6, 'G-1'), 'ACCEPTED');
        expect((await s.month('TAX')).reconciled).toBe(true);
    });
});

describe('rows changed behind the usecases', () => {
    let s: FilingShop;
    beforeAll(async () => { s = await openFilingShop(prisma, 'fr-d', ['Синтетична Тестова Килова', 'Синтетична Тестова Лимова', 'Синтетична Тестова Майкова']); });
    afterAll(() => s.close());

    const wrote = (sql: string, as: 'owner' | 'app_user' = 'owner') => writeAs(prisma, s.w.tenantId, sql, as);

    it('refuses a cent, a person, a result or a status moved by hand, as either role', async () => {
        const draft = await s.prepare();
        const [record] = await prisma.erpDeclarationRecord.findMany({ where: { declarationId: draft.id }, orderBy: { recordPosition: 'asc' } });
        const [column] = await prisma.erpDeclarationColumn.findMany({ where: { declarationId: draft.id } });
        const at = (id: string) => `WHERE "id" = '${id}'`;
        const tries: Array<[string, string]> = [
            [`UPDATE "ErpDeclarationRecord" SET "recordPayload" = '{"forged":1}' ${at(record.id)}`, 'payload'],
            [`UPDATE "ErpDeclarationRecord" SET "recordHash" = '${sha('x')}' ${at(record.id)}`, 'hash'],
            [`UPDATE "ErpDeclarationRecord" SET "recordResult" = 'ACCEPTED', "acceptedReference" = 'X', "resultAt" = now() ${at(record.id)}`, 'result'],
            [`UPDATE "ErpDeclarationRecord" SET "employmentId" = '${s.people[2].id}' ${at(record.id)}`, 'person'],
            [`UPDATE "ErpDeclarationColumn" SET "columnPayload" = '{"forged":1}' ${at(column.id)}`, 'column'],
            [`UPDATE "ErpDeclarationColumn" SET "columnResult" = 'ACCEPTED', "acceptedReference" = 'X', "resultAt" = now() ${at(column.id)}`, 'column result'],
            [`UPDATE "ErpDeclaration" SET "contentHash" = '${sha('x')}', "version" = 2 ${at(draft.id)}`, 'content'],
            [`UPDATE "ErpDeclaration" SET "dueOn" = "dueOn" + 30, "version" = 2 ${at(draft.id)}`, 'due day'],
            [`UPDATE "ErpDeclaration" SET "blockerCount" = 0, "peopleCount" = 9, "version" = 2 ${at(draft.id)}`, 'count'],
            [`UPDATE "ErpDeclaration" SET "declarationStatus" = 'APPROVED', "decidedByUserId" = 'x', "decidedAt" = now(), "version" = 2 ${at(draft.id)}`, 'status'],
            [`UPDATE "ErpDeclaration" SET "settledOutcome" = 'ACCEPTED', "settledAt" = now(), "version" = 2 ${at(draft.id)}`, 'settled'],
        ];
        for (const as of ['owner', 'app_user'] as const) {
            for (const [sql, what] of tries) expect([as, what, await wrote(sql, as)]).toEqual([as, what, expect.not.stringMatching(/^changed [1-9]/)]);
        }
        expect(await wrote(`DELETE FROM "ErpDeclarationRecord" ${at(record.id)}`, 'app_user')).toBe('denied');
        // A record slipped in, or taken out, does not reach an approval.
        await prisma.$transaction(async (tx) => {
            await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = replica`);
            await tx.$executeRawUnsafe(`DELETE FROM "ErpDeclarationRecord" ${at(record.id)}`);
        });
        expect(await reasonOf(submitDeclaration(s.w.clerk, draft.id, { expectedVersion: 1 }))).not.toBe('accepted');
        await discardDeclaration(s.w.clerk, draft.id, { expectedVersion: 1, discardCode: 'PREPARED_IN_ERROR' });
    });

    it('does not approve, file or settle on content that was changed under it', async () => {
        const d = await s.prepare();
        const sent = await submitDeclaration(s.w.clerk, d.id, { expectedVersion: 1 });
        const [column] = await prisma.erpDeclarationColumn.findMany({ where: { declarationId: d.id } });
        const { columnPayload } = column;
        const read = await runInTenantContext(s.w.clerk, (db) => db.erpDeclarationColumn.findFirstOrThrow({ where: { id: column.id } }));
        const amounts = JSON.parse(read.columnPayload) as Record<string, number>;
        const field = Object.keys(amounts).find((k) => amounts[k] > 0)!;
        const tamper = (value: string) => prisma.$transaction(async (tx) => {
            await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = replica`);
            await tx.erpDeclarationColumn.update({ where: { id: column.id }, data: { columnPayload: value } });
        });
        await tamper(encryptField(JSON.stringify({ ...amounts, [field]: amounts[field] + 1 })));
        const ask = { expectedVersion: sent.version, contentHash: sent.contentHash, acceptedWarnings: sent.warningCodes };
        // One cent more in form 6 than was shown to the approver.
        expect(await reasonOf(approveDeclaration(s.w.approver, d.id, ask))).toBe('ERP_DECLARATION_CONTENT_ALTERED');
        await tamper(columnPayload);
        const ok = await approveDeclaration(s.w.approver, d.id, ask);
        await tamper(encryptField(JSON.stringify({ ...amounts, [field]: amounts[field] - 1 })));
        expect(await reasonOf(s.ready(d.id))).toBe('ERP_DECLARATION_CONTENT_ALTERED');
        await tamper(columnPayload);
        await s.accepted(ok.id, 'H1');
        expect((await s.month()).reconciled).toBe(true);
    });
});

describe('one form taken and the other refused', () => {
    let s: FilingShop;
    beforeAll(async () => { s = await openFilingShop(prisma, 'fr-e', ['Синтетична Тестова Папова', 'Синтетична Тестова Квебекова', 'Синтетична Тестова Ромеова']); });
    afterAll(() => s.close());
    const sent = async (id: string) => { const d = await readDeclaration(s.w.clerk, id); return [d.records.length, d.columns.length]; };
    const services = async (id: string) => (await readDeclaration(s.w.clerk, id)).attempts.map((a) => a.service).sort();

    it('sends form 6 again alone, then form 1 alone, and answers while handing off is stopped', async () => {
        // Form 1 taken, form 6 refused.
        const first = await s.approved(await s.prepare());
        const one = await s.filed(first.id, 'P1');
        payrollBrakes.dispatch = false;
        await s.decide(one.NAP_D1, 'ACCEPTED');
        await s.decide(one.NAP_D6, 'REJECTED', { codes: ['E-6'] });
        const between = await s.month();
        expect(between.reconciled).toBe(false);
        expect(between.people.map((p) => p.state)).toEqual(['ACCEPTED', 'ACCEPTED', 'ACCEPTED']);
        const second = await s.approved(await s.prepare());
        expect(await sent(second.id)).toEqual([0, 1]);
        // Made ready, not handed off, and nothing of it is written.
        const ready = Object.values(await s.ready(second.id));
        expect(ready.map((a) => a.service)).toEqual(['NAP_D6']);
        expect(await reasonOf(s.handOff(ready))).toBe('ERP_DECLARATION_DISPATCH_PAUSED');
        expect((await readDeclaration(s.w.clerk, second.id)).attempts[0]).toMatchObject({ status: 'READY', version: 1 });
        payrollBrakes.dispatch = true;
        const [handed] = Object.values(await s.handOff(ready));
        await s.decide(await s.receipt(handed, 'P2'), 'ACCEPTED');
        const whole = await s.month();
        expect([whole.reconciled, [...new Set(whole.people.map((p) => p.acceptedReference))]]).toEqual([true, ['P1-NAP_D1']]);

        // The reverse, on a rise of one person: form 6 taken, form 1 refused.
        await s.raise(s.people[1], '80.00');
        const third = await s.approved(await s.prepare('CONTRIBUTIONS', { increaseBasis: 'ADDITIONAL_INCOME' }));
        expect(await services(third.id)).toEqual([]);
        const two = await s.filed(third.id, 'P3');
        await s.decide(two.NAP_D6, 'ACCEPTED');
        await s.decide(two.NAP_D1, 'REJECTED', { codes: ['E-1'] });
        const fourth = await s.approved(await s.prepare('CONTRIBUTIONS', { increaseBasis: 'ADDITIONAL_INCOME' }));
        const [records, columns] = await sent(fourth.id);
        expect(columns).toBe(0);
        expect(records).toBeGreaterThan(0);
        await s.accepted(fourth.id, 'P4');
        const end = await s.month();
        expect(end.reconciled).toBe(true);
        expect(s.people.map((p) => end.people.find((x) => x.employmentId === p.id)?.acceptedReference)).toEqual(['P1-NAP_D1', 'P4-NAP_D1', 'P1-NAP_D1']);
        expect(await s.payments()).toEqual([]);
    });

    it('keeps the day to file apart from the day to pay', async () => {
        const rows = await prisma.erpDeclaration.findMany({
            where: { tenantId: s.w.tenantId }, orderBy: { sequence: 'asc' }, select: { dueOn: true, liabilities: { select: { dueOn: true } } },
        });
        const day = (d: Date) => d.toISOString().slice(0, 10);
        const august = ['2026-08-25', ['2026-08-25']];
        // More pay found in September is filed by its end, and paid by the 25th after it.
        const september = ['2026-09-30', ['2026-10-25']];
        expect(rows.map((r) => [day(r.dueOn), [...new Set(r.liabilities.map((l) => day(l.dueOn)))]])).toEqual([august, august, september, september]);
        // Nobody asked for July's payment yet. It is as late as it was, whatever was declared since.
        const view = await readDeclarationPayments(s.w.clerk, { bookId: s.w.bookId, declarationKind: 'CONTRIBUTIONS', periodLabel: JULY });
        expect([...new Set(view.liabilities.filter((l) => l.outcome === 'TO_PROPOSE').map((l) => l.dueOn))]).toEqual(['2026-08-25']);
    });
});
