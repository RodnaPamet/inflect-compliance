/**
 * P22.3 — ABSENCES, LEAVE AND WHO MAY SEE THEM (Inflect Business), against the
 * real database with row-level security live.
 *
 * What the part carries: a line manager reads dates and nothing else, and only
 * while the HR directory names them (P22.H "a manager sees medical details");
 * HR without `erp.medical_view` reads sickness as RESTRICTED and finds no other
 * way to it; one leave request moves the balance once, whatever is retried or
 * raced, and gives it back once; nobody decides their own.
 */
import { PrismaClient, Role } from '@prisma/client';
import { randomUUID } from 'crypto';
import { prismaTestClient } from '../helpers/db';
import { asDate, openHrWorkspace, type HrWorkspace } from '../helpers/erp-hr-fixtures';
import type { RequestContext } from '@/app-layer/types';
import { ErpAbsenceListQuery, ErpMyLeaveRequestBody } from '@/app-layer/schemas/erp/hr-absences.schemas';
import {
    cancelAbsence, decideAbsence, listAbsences, readMedical, recordAbsence, saveMedical, type RecordAbsenceInput,
} from '@/app-layer/usecases/erp/hr/absences';
import { readTeamAvailability } from '@/app-layer/usecases/erp/hr/availability';
import { readLeaveBalance, readMyLeave, recordOpeningLeave, requestMyLeave } from '@/app-layer/usecases/erp/hr/leave';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);

/** Every rule here is judged on this day, so the figures below never move. */
const NOW = new Date('2026-03-02T09:00:00.000Z');
const START = '2026-01-05';
const CERTIFICATE = 'E20260099887';
const NOTE = 'Synthetic note: seasonal flu';
/** Anything that would tell a manager more than dates. */
// `flu` is asked as a whole word: three letters turn up inside a random id.
const TELLS = /sick|medic|restrict|certif|illness|PAID|leave|kind|status|\bflu\b|E20260099887/i;

let ws: HrWorkspace;
let other: HrWorkspace;
/** HR without the medical key, HR with it, and two line managers. */
let hr: RequestContext;
let medic: RequestContext;
let manager1: Person;
let manager2: Person;

interface Person {
    readonly ctx: RequestContext;
    readonly userId: string;
    readonly employeeId: string;
    readonly employmentId: string;
    readonly employmentNumber: string;
}

/** A person at work with an account of their own. */
async function person(label: string, managerEmployeeId: string | null = null, options: { annualLeaveDays?: number; workDays?: number[] } = {}): Promise<Person> {
    const userId = await ws.addMember(label, Role.EDITOR);
    const employeeId = await ws.addEmployee(`Synthetic ${label}`, managerEmployeeId);
    const e = await ws.employ({ employeeId, startOn: START, accountUserId: userId, ...options });
    return { ctx: await ws.ctxOf(userId), userId, employeeId, employmentId: e.id, employmentNumber: e.employmentNumber };
}

const command = () => `cmd-${randomUUID()}`;
const ask = (who: Person, startsOn: string, endsOn: string, absenceKind: 'PAID_LEAVE' | 'UNPAID_LEAVE' = 'PAID_LEAVE') =>
    requestMyLeave(who.ctx, { absenceKind, startsOn, endsOn, commandId: command() }, NOW);
const record = (ctx: RequestContext, who: Person, startsOn: string, endsOn: string, more: Partial<RecordAbsenceInput> = {}) =>
    recordAbsence(ctx, { employmentId: who.employmentId, absenceKind: 'PAID_LEAVE', startsOn, endsOn, commandId: command(), ...more }, NOW);
const sick = (who: Person, startsOn: string, endsOn: string) =>
    record(medic, who, startsOn, endsOn, { absenceKind: 'SICKNESS', medicalCertificateRef: CERTIFICATE, medicalNote: NOTE });
const available = async (who: Person) => (await readLeaveBalance(hr, who.employmentId, NOW)).available;
const entriesOf = (absenceId: string) =>
    prisma.erpLeaveEntry.findMany({ where: { absenceId }, orderBy: { createdAt: 'asc' }, select: { entryKind: true, days: true } });

interface Refusal { status: number; reason: unknown; text: string }
async function refusalOf(act: Promise<unknown>): Promise<Refusal> {
    try {
        await act;
    } catch (err) {
        const e = err as { status?: number; message?: string; details?: { reason?: unknown } };
        return { status: e.status ?? 0, reason: e.details?.reason, text: `${e.message} ${JSON.stringify(e.details ?? {})}` };
    }
    return { status: 0, reason: 'NOT_REFUSED', text: '' };
}
const reasonOf = async (act: Promise<unknown>) => {
    const { status, reason } = await refusalOf(act);
    return `${status} ${String(reason)}`;
};

beforeAll(async () => {
    ws = await openHrWorkspace(prisma, 'absence');
    other = await openHrWorkspace(prisma, 'absence-other');
    hr = await ws.ctxOf(await ws.addMember('hr', Role.ADMIN));
    medic = await ws.ctxOf(await ws.addMember('medic', Role.ADMIN, ['erp.medical_view']));
    manager1 = await person('manager-one');
    manager2 = await person('manager-two');
});

afterAll(async () => {
    await ws?.cleanup();
    await other?.cleanup();
    await prisma.$disconnect();
});

describe('P22.H: a manager sees medical details', () => {
    it('reads dates only, and follows the reporting line of today, history included', async () => {
        const e = await person('followed', manager1.employeeId);
        const leave = await ask(e, '2026-02-02', '2026-02-06');
        await decideAbsence(manager1.ctx, leave.id, { approve: true, expectedVersion: 1 }, NOW);
        // Sickness straight after the leave, and more of it on its own later.
        await sick(e, '2026-02-07', '2026-02-13');
        const alone = await sick(e, '2026-02-23', '2026-02-25');
        const waiting = await ask(e, '2026-05-11', '2026-05-15', 'UNPAID_LEAVE');

        const of = async (m: Person, from: string, to: string) => {
            const read = await readTeamAvailability(m.ctx, { from, to }, NOW);
            return { members: read.members.filter((x) => x.employmentId === e.employmentId), requests: read.requests, all: read };
        };
        const before = await of(manager1, '2026-02-01', '2026-02-28');
        // One stretch for leave and sickness that touch: where one ends is not shown.
        expect(before.members[0].away).toEqual([
            { startsOn: '2026-02-02', endsOn: '2026-02-13' },
            { startsOn: '2026-02-23', endsOn: '2026-02-25' },
        ]);
        expect(JSON.stringify(before.all.members)).not.toMatch(TELLS);
        expect(before.requests.map((r) => [r.absenceId, r.absenceKind])).toEqual([[waiting.id, 'UNPAID_LEAVE']]);

        // The HR directory names somebody else; nothing in ERP is told.
        await prisma.employee.update({ where: { id: e.employeeId }, data: { managerEmployeeId: manager2.employeeId } });

        for (const [from, to] of [['2026-02-01', '2026-02-28'], ['2026-01-01', '2026-03-31'], ['2026-05-01', '2026-05-31']] as const) {
            const former = await of(manager1, from, to);
            expect(former.members).toEqual([]);
            expect(former.requests).toEqual([]);
            expect(JSON.stringify(former.all)).not.toMatch(/followed|sick|medic|restrict|\bflu\b|E20260099887/i);
        }
        const current = await of(manager2, '2026-01-01', '2026-03-31');
        expect(current.members).toEqual([{ employmentId: e.employmentId, employeeName: 'Synthetic followed', away: before.members[0].away }]);
        expect(JSON.stringify(current.all.members)).not.toMatch(TELLS);
        expect(JSON.stringify(current.all)).not.toMatch(/sick|medic|restrict|certif|\bflu\b|E20260099887/i);

        // Nor through any other door: not the list, the note, the balance or a decision.
        for (const m of [manager1, manager2]) {
            expect(await reasonOf(listAbsences(m.ctx, {}, NOW))).toBe('403 ERP_HR_VIEW_REQUIRED');
            expect(await reasonOf(readMedical(m.ctx, alone.id))).toBe('403 ERP_HR_VIEW_REQUIRED');
            expect(await reasonOf(readLeaveBalance(m.ctx, e.employmentId, NOW))).toBe('403 ERP_HR_VIEW_REQUIRED');
            expect(await reasonOf(decideAbsence(m.ctx, alone.id, { approve: true, expectedVersion: 1 }, NOW))).toBe('404 ERP_HR_NOT_FOUND');
            expect(await reasonOf(cancelAbsence(m.ctx, alone.id, { expectedVersion: 1 }, NOW))).toBe('404 ERP_HR_NOT_FOUND');
        }
        // An id that never existed answers the same, so a guess learns nothing.
        const guess = await refusalOf(decideAbsence(manager2.ctx, 'cm0000000000000000000000x', { approve: true, expectedVersion: 1 }, NOW));
        expect(await refusalOf(decideAbsence(manager2.ctx, alone.id, { approve: true, expectedVersion: 1 }, NOW))).toEqual(guess);
        // What waits is decided by the manager of today, not of the day it was asked.
        expect(await reasonOf(decideAbsence(manager1.ctx, waiting.id, { approve: true, expectedVersion: 1 }, NOW))).toBe('404 ERP_HR_NOT_FOUND');
        expect((await decideAbsence(manager2.ctx, waiting.id, { approve: true, expectedVersion: 1 }, NOW)).absenceStatus).toBe('APPROVED');
    });

    it('bounds the period, and shows nobody to a person who manages nobody', async () => {
        const nobody = await ws.ctxOf(await ws.addMember('no-team', Role.EDITOR));
        expect(await readTeamAvailability(nobody, { from: '2026-03-01', to: '2026-03-31' }, NOW)).toEqual({ from: '2026-03-01', to: '2026-03-31', members: [], requests: [] });
        expect((await readTeamAvailability(manager1.ctx, { from: '2026-01-01', to: '2026-04-02' }, NOW)).to).toBe('2026-04-02');
        expect(await reasonOf(readTeamAvailability(manager1.ctx, { from: '2026-01-01', to: '2026-04-03' }, NOW))).toBe('400 ERP_FIELD_INVALID');
        expect(await reasonOf(readTeamAvailability(manager1.ctx, { from: '2026-04-03', to: '2026-04-02' }, NOW))).toBe('400 ERP_FIELD_INVALID');
    });
});

describe('sickness to HR without erp.medical_view', () => {
    it('reads RESTRICTED, and no filter, refusal or audit row says what it is', async () => {
        const e = await person('unwell', manager1.employeeId);
        const s = await sick(e, '2026-02-09', '2026-02-13');
        const leave = await ask(e, '2026-02-16', '2026-02-20');
        await decideAbsence(manager1.ctx, leave.id, { approve: true, expectedVersion: 1 }, NOW);

        const seenBy = async (ctx: RequestContext) => (await listAbsences(ctx, { employmentId: e.employmentId }, NOW)).items;
        const [paid, restricted] = await seenBy(hr);
        expect([paid.absenceKind, restricted.absenceKind]).toEqual(['PAID_LEAVE', 'RESTRICTED']);
        expect(restricted).toMatchObject({ id: s.id, absenceStatus: 'APPROVED', workingDays: 5, can: { decide: false, cancel: false, readMedical: false } });
        const full = (await seenBy(medic))[1];
        expect(full).toMatchObject({ absenceKind: 'SICKNESS', can: { decide: false, cancel: true, readMedical: true } });
        expect(JSON.stringify([await seenBy(hr), await seenBy(medic)])).not.toMatch(/\bflu\b|E20260099887/);

        // There is no filter by kind to ask with.
        expect(ErpAbsenceListQuery.safeParse({ status: 'APPROVED' }).success).toBe(true);
        expect(ErpAbsenceListQuery.safeParse({ absenceKind: 'SICKNESS' }).success).toBe(false);
        // A refusal is the same words over sickness as over leave.
        const over = (day: string) => refusalOf(record(hr, e, day, day));
        expect(await over('2026-02-10')).toEqual(await over('2026-02-17'));
        expect((await over('2026-02-10')).reason).toBe('ERP_HR_ABSENCE_OVERLAP');
        const decided = await refusalOf(decideAbsence(hr, s.id, { approve: true, expectedVersion: 1 }, NOW));
        const decidedLeave = await refusalOf(decideAbsence(hr, leave.id, { approve: true, expectedVersion: 2 }, NOW));
        expect([decided.status, decided.reason]).toEqual([decidedLeave.status, decidedLeave.reason]);
        const shut = await Promise.all([
            refusalOf(decideAbsence(hr, s.id, { approve: false, expectedVersion: 9 }, NOW)),
            refusalOf(cancelAbsence(hr, s.id, { expectedVersion: 1 }, NOW)),
            refusalOf(readMedical(hr, s.id)),
            refusalOf(saveMedical(hr, s.id, { medicalNote: 'x', expectedVersion: 1 })),
        ]);
        expect(shut.map((r) => `${r.status} ${String(r.reason)}`)).toEqual([
            '409 ERP_HR_ABSENCE_DECIDED', '403 ERP_HR_ABSENCE_RESTRICTED', '403 ERP_MEDICAL_VIEW_REQUIRED', '403 ERP_MEDICAL_VIEW_REQUIRED',
        ]);
        for (const r of [decided, ...shut]) expect(r.text).not.toMatch(/sick|\bflu\b|E20260099887/i);
        // The medical doors refuse before they look: leave and nothing at all answer the same.
        expect(await refusalOf(readMedical(hr, leave.id))).toEqual(await refusalOf(readMedical(hr, s.id)));
        // The key is needed to record sickness too, asked before the employment is looked up.
        expect(await reasonOf(record(hr, e, '2026-02-25', '2026-02-25', { absenceKind: 'SICKNESS' }))).toBe('403 ERP_MEDICAL_VIEW_REQUIRED');

        await saveMedical(medic, s.id, { medicalNote: `${NOTE}, longer`, expectedVersion: 1 });
        await cancelAbsence(medic, s.id, { expectedVersion: 2 }, NOW);
        const audit = await prisma.auditLog.findMany({ where: { tenantId: ws.tenantId } });
        const about = audit.filter((r) => r.entityId === s.id);
        expect(about.length).toBeGreaterThan(0);
        expect(JSON.stringify(about)).not.toMatch(/sick|medic|restrict|certif/i);
        expect(about.map((r) => r.action)).toEqual(expect.arrayContaining(['ERP_HR_ABSENCE_RECORDED', 'ERP_HR_ABSENCE_CANCELLED']));
        // Nowhere in the trail is there the word, the note or the number, and no row about the note names whose it is.
        expect(JSON.stringify(audit)).not.toMatch(/sickness|seasonal|\bflu\b|E20260099887/i);
        const telling = audit.filter((r) => /medical|RESTRICTED/i.test(JSON.stringify(r)));
        expect(telling.length).toBeGreaterThan(0);
        for (const r of telling) expect(JSON.stringify(r)).not.toContain(s.id);
        for (const r of telling) expect(JSON.stringify(r)).not.toContain(e.employmentId);
    });

    it('keeps the certificate and the note encrypted, for the medical key alone', async () => {
        const e = await person('certified', manager1.employeeId);
        const s = await sick(e, '2026-02-09', '2026-02-10');
        expect(await readMedical(medic, s.id)).toEqual({ absenceId: s.id, medicalCertificateRef: CERTIFICATE, medicalNote: NOTE, version: 1 });
        const stored = await prisma.$queryRaw<Array<{ ref: string; note: string }>>`
            SELECT "medicalCertificateRef" AS ref, "medicalNote" AS note FROM "ErpAbsence" WHERE "id" = ${s.id}`;
        expect(stored[0].ref).toMatch(/^v[12]:/);
        expect(stored[0].note).toMatch(/^v[12]:/);

        // Left out keeps, null clears, markup is stripped, and a stale save is refused.
        const saved = await saveMedical(medic, s.id, { medicalNote: '<b>Back on</b> Monday<script>x</script>', expectedVersion: 1 });
        expect(saved).toEqual({ absenceId: s.id, medicalCertificateRef: CERTIFICATE, medicalNote: 'Back on Monday', version: 2 });
        expect(await readMedical(medic, s.id)).toEqual(saved);
        expect((await saveMedical(medic, s.id, { medicalCertificateRef: null, expectedVersion: 2 })).medicalCertificateRef).toBeNull();
        expect(await reasonOf(saveMedical(medic, s.id, { medicalNote: 'late', expectedVersion: 1 }))).toBe('409 ERP_STALE_VERSION');

        // Leave has nothing to read here, and carries no medical words.
        const leave = await ask(e, '2026-03-16', '2026-03-16');
        expect(await reasonOf(readMedical(medic, leave.id))).toBe('404 ERP_HR_NOT_FOUND');
        expect(await reasonOf(record(medic, e, '2026-03-17', '2026-03-17', { medicalNote: NOTE }))).toBe('400 ERP_FIELD_INVALID');
    });
});

describe('one request, one movement of the balance', () => {
    it('takes the days once under concurrent decisions and retries, and gives them back once', async () => {
        const e = await person('balanced', manager1.employeeId);
        expect(await readLeaveBalance(hr, e.employmentId, NOW)).toMatchObject({
            employmentId: e.employmentId, through: '2026-12-31', opening: 0, earned: 20, taken: 0, requested: 0, lapsed: 0, available: 20, openingRecorded: false,
        });
        const input = { absenceKind: 'PAID_LEAVE' as const, startsOn: '2026-03-09', endsOn: '2026-03-13', commandId: command() };
        const asked = await Promise.all([1, 2, 3].map(() => requestMyLeave(e.ctx, input, NOW)));
        expect(new Set(asked.map((a) => a.id)).size).toBe(1);
        expect(asked.filter((a) => !a.replayed)).toHaveLength(1);
        expect(await reasonOf(requestMyLeave(e.ctx, { ...input, endsOn: '2026-03-12' }, NOW))).toBe('409 ERP_HR_COMMAND_REUSED');
        expect(await readLeaveBalance(hr, e.employmentId, NOW)).toMatchObject({ taken: 0, requested: 5, available: 15 });

        const id = asked[0].id;
        const answers = await Promise.allSettled([
            ...[1, 2, 3].map(() => decideAbsence(manager1.ctx, id, { approve: true, expectedVersion: 1 }, NOW)),
            ...[1, 2].map(() => decideAbsence(hr, id, { approve: true, expectedVersion: 1 }, NOW)),
        ]);
        const won = answers.flatMap((a) => (a.status === 'fulfilled' ? [a.value] : []));
        expect(won.filter((a) => !a.replayed)).toHaveLength(1);
        for (const a of answers) if (a.status === 'rejected') expect(a.reason.details.reason).toBe('ERP_HR_ABSENCE_DECIDED');
        expect(await entriesOf(id)).toEqual([{ entryKind: 'TAKEN', days: -5 }]);
        expect(await readLeaveBalance(hr, e.employmentId, NOW)).toMatchObject({ taken: 5, requested: 0, available: 15 });

        // The employee asks HR; HR cancels, once.
        expect(await reasonOf(cancelAbsence(e.ctx, id, { expectedVersion: 2 }, NOW))).toBe('409 ERP_HR_ABSENCE_APPROVED');
        const cancels = await Promise.all([1, 2, 3].map(() => cancelAbsence(hr, id, { expectedVersion: 2 }, NOW)));
        expect(cancels.filter((c) => !c.replayed)).toHaveLength(1);
        expect(await entriesOf(id)).toEqual([{ entryKind: 'TAKEN', days: -5 }, { entryKind: 'RETURNED', days: 5 }]);
        expect(await available(e)).toBe(20);
        expect(await reasonOf(cancelAbsence(medic, id, { expectedVersion: 3 }, NOW))).toBe('409 ERP_HR_ABSENCE_CLOSED');
        expect(await reasonOf(decideAbsence(manager1.ctx, id, { approve: true, expectedVersion: 3 }, NOW))).toBe('409 ERP_HR_ABSENCE_DECIDED');
    });

    it('moves nothing for a refusal, a withdrawal or unpaid leave, and refuses a stale decision', async () => {
        const e = await person('unmoved', manager1.employeeId);
        const refused = await ask(e, '2026-03-09', '2026-03-10');
        expect(await reasonOf(decideAbsence(manager1.ctx, refused.id, { approve: false, expectedVersion: 2 }, NOW))).toBe('409 ERP_STALE_VERSION');
        expect((await decideAbsence(manager1.ctx, refused.id, { approve: false, expectedVersion: 1 }, NOW)).absenceStatus).toBe('REJECTED');
        // Refused days are free to ask for again.
        const withdrawn = await ask(e, '2026-03-09', '2026-03-10');
        expect(withdrawn.can).toEqual({ decide: false, cancel: true, readMedical: false, changeRecord: false });
        expect((await cancelAbsence(e.ctx, withdrawn.id, { expectedVersion: 1 }, NOW)).absenceStatus).toBe('CANCELLED');
        const unpaid = await ask(e, '2026-03-09', '2026-03-10', 'UNPAID_LEAVE');
        await decideAbsence(manager1.ctx, unpaid.id, { approve: true, expectedVersion: 1 }, NOW);
        expect(await prisma.erpLeaveEntry.count({ where: { employmentId: e.employmentId } })).toBe(0);
        expect(await available(e)).toBe(20);
    });

    it('refuses more than there is, counting what waits, and lets next year stand apart', async () => {
        const e = await person('short', manager1.employeeId);
        const first = await ask(e, '2026-03-09', '2026-03-20');
        const second = await ask(e, '2026-03-23', '2026-04-03');
        expect(await available(e)).toBe(0);
        expect(await reasonOf(ask(e, '2026-05-11', '2026-05-11'))).toBe('409 ERP_HR_LEAVE_INSUFFICIENT');
        // Next year's leave is next year's days, and does not lower this year's figure.
        const next = await ask(e, '2027-02-01', '2027-02-05');
        expect(await available(e)).toBe(0);
        for (const a of [first, second, next]) await decideAbsence(manager1.ctx, a.id, { approve: true, expectedVersion: 1 }, NOW);
        expect(await readLeaveBalance(hr, e.employmentId, NOW)).toMatchObject({ earned: 20, taken: 20, available: 0 });
        expect((await readLeaveBalance(hr, e.employmentId, new Date('2027-01-10T09:00:00Z'))).available).toBe(15);
        // Unpaid leave needs no balance.
        expect((await ask(e, '2026-05-11', '2026-05-11', 'UNPAID_LEAVE')).absenceStatus).toBe('REQUESTED');
    });

    it('refuses an approval the balance no longer covers', async () => {
        const e = await person('overtaken', manager1.employeeId, { annualLeaveDays: 25 });
        const a = await ask(e, '2026-03-09', '2026-04-08');
        expect(a.workingDays).toBe(23);
        // A correction lowers the yearly days while the request waits.
        const former = await prisma.erpEmploymentContractVersion.findFirstOrThrow({ where: { employmentId: e.employmentId } });
        const { id, createdAt, ...terms } = former;
        void createdAt;
        await prisma.erpEmploymentContractVersion.create({
            data: { ...terms, revision: 2, changeKind: 'CORRECTION', correctsVersionId: id, annualLeaveDays: 20, contentHash: 'f'.repeat(64) },
        });
        expect(await reasonOf(decideAbsence(manager1.ctx, a.id, { approve: true, expectedVersion: 1 }, NOW))).toBe('409 ERP_HR_LEAVE_INSUFFICIENT');
        expect(await entriesOf(a.id)).toEqual([]);
        expect((await decideAbsence(manager1.ctx, a.id, { approve: false, expectedVersion: 1 }, NOW)).absenceStatus).toBe('REJECTED');
    });

    it('records what a person brings in once, and counts what is earned from then', async () => {
        const e = await person('opened', manager1.employeeId);
        const open = (openingDays: number, asOf: string) => recordOpeningLeave(hr, e.employmentId, { openingDays, asOf }, NOW);
        expect(await reasonOf(open(5, '2026-01-01'))).toBe('409 ERP_HR_OPENING_DAY');
        expect(await reasonOf(open(5, '2026-04-01'))).toBe('409 ERP_HR_OPENING_DAY');
        expect(await reasonOf(open(2.5, '2026-01-05'))).toBe('400 ERP_FIELD_INVALID');
        const both = await Promise.all([open(7, '2026-01-05'), open(7, '2026-01-05')]);
        expect(both.filter((b) => !b.replayed)).toHaveLength(1);
        expect(both[0]).toMatchObject({ opening: 7, earned: 20, available: 27, openingRecorded: true });
        expect(await reasonOf(open(8, '2026-01-05'))).toBe('409 ERP_HR_OPENING_RECORDED');

        // Paid leave taken before the day would be counted twice.
        const late = await person('opened-late', manager1.employeeId);
        await ask(late, '2026-02-02', '2026-02-03');
        expect(await reasonOf(recordOpeningLeave(hr, late.employmentId, { openingDays: 3, asOf: '2026-02-20' }, NOW))).toBe('409 ERP_HR_OPENING_TOO_LATE');
        const mid = await person('opened-mid', manager1.employeeId);
        await recordOpeningLeave(hr, mid.employmentId, { openingDays: 3, asOf: '2026-03-02' }, NOW);
        // 305 of 365 days at 20 a year.
        expect(await readLeaveBalance(hr, mid.employmentId, NOW)).toMatchObject({ opening: 3, earned: 17, available: 20 });
        expect(await reasonOf(ask(mid, '2026-02-26', '2026-03-04'))).toBe('409 ERP_HR_LEAVE_BEFORE_OPENING');
    });
});

describe('which days', () => {
    it('counts the contract\'s working days, less weekends and public holidays', async () => {
        const e = await person('counted', manager1.employeeId);
        // 3 March is a Tuesday; Good Friday 10 April and Easter Monday 13 April.
        expect((await ask(e, '2026-03-02', '2026-03-08')).workingDays).toBe(4);
        expect((await ask(e, '2026-04-09', '2026-04-14')).workingDays).toBe(2);
        expect(await reasonOf(ask(e, '2026-03-14', '2026-03-15'))).toBe('409 ERP_HR_ABSENCE_NO_WORKING_DAYS');
        const weekend = await person('weekend', manager1.employeeId, { workDays: [6, 7] });
        expect((await ask(weekend, '2026-03-09', '2026-03-15')).workingDays).toBe(2);
    });

    it('refuses days outside the employment, days already away and days already worked', async () => {
        const e = await person('bounded', manager1.employeeId);
        expect(await reasonOf(ask(e, '2026-01-01', '2026-01-09'))).toBe('409 ERP_HR_ABSENCE_OUTSIDE_EMPLOYMENT');
        const preparing = await ws.employ({ employeeId: await ws.addEmployee('Synthetic preparing'), startOn: START, until: 'PREPARING' });
        expect(await reasonOf(record(hr, { ...e, employmentId: preparing.id }, '2026-03-09', '2026-03-09'))).toBe('409 ERP_HR_ABSENCE_OUTSIDE_EMPLOYMENT');
        await ask(e, '2026-03-09', '2026-03-11');
        expect(await reasonOf(ask(e, '2026-03-11', '2026-03-12'))).toBe('409 ERP_HR_ABSENCE_OVERLAP');
        expect(await reasonOf(ask(e, '2026-03-12', '2026-03-11'))).toBe('400 ERP_FIELD_INVALID');
        expect(await reasonOf(ask(e, '2026-03-12', '2027-03-13'))).toBe('400 ERP_FIELD_INVALID');

        const shift = await prisma.erpShift.create({
            data: {
                tenantId: ws.tenantId, employmentId: e.employmentId, shiftKind: 'WORKED', workedOn: asDate('2026-02-10'),
                startsAt: new Date('2026-02-10T07:00:00Z'), endsAt: new Date('2026-02-10T16:00:00Z'), breakMinutes: 60, recordedByUserId: medic.userId as string,
            },
        });
        await prisma.erpShift.update({
            where: { id: shift.id },
            data: { shiftStatus: 'APPROVED', approvedByUserId: hr.userId, approvedAt: NOW, version: 2 },
        });
        expect(await reasonOf(ask(e, '2026-02-09', '2026-02-11'))).toBe('409 ERP_HR_ABSENCE_WORKED_DAYS');
    });

    it('changes nothing in a month approved for payroll, except the certificate', async () => {
        const e = await person('settled', manager1.employeeId);
        const approved = await ask(e, '2026-06-08', '2026-06-09');
        await decideAbsence(manager1.ctx, approved.id, { approve: true, expectedVersion: 1 }, NOW);
        const s = await sick(e, '2026-06-22', '2026-06-23');
        const month = await prisma.erpTimeMonthApproval.create({
            data: { tenantId: ws.tenantId, bookId: ws.bookId, periodCode: '2026-06', revision: 1, contentHash: 'a'.repeat(64), approvedByUserId: hr.userId as string },
        });
        const shut = '409 ERP_TIME_MONTH_APPROVED';
        expect(await reasonOf(ask(e, '2026-05-29', '2026-06-01'))).toBe(shut);
        expect(await reasonOf(cancelAbsence(hr, approved.id, { expectedVersion: 2 }, NOW))).toBe(shut);
        expect(await reasonOf(cancelAbsence(medic, s.id, { expectedVersion: 1 }, NOW))).toBe(shut);
        expect(await reasonOf(sick(e, '2026-06-24', '2026-06-24'))).toBe(shut);
        // The balance moved with nothing.
        expect(await entriesOf(approved.id)).toEqual([{ entryKind: 'TAKEN', days: -2 }]);
        expect((await saveMedical(medic, s.id, { medicalCertificateRef: 'E20260012345', expectedVersion: 1 })).version).toBe(2);

        await prisma.erpTimeMonthApproval.update({
            where: { id: month.id },
            data: { approvalStatus: 'REOPENED', reopenCause: 'LATE_ABSENCE', reopenedByUserId: hr.userId, reopenedAt: NOW, version: 2 },
        });
        expect((await cancelAbsence(hr, approved.id, { expectedVersion: 2 }, NOW)).absenceStatus).toBe('CANCELLED');
    });
});

describe('who decides', () => {
    it('never the employee, never who asked, and only HR or the manager', async () => {
        const e = await person('asked', manager1.employeeId);
        const mine = await ask(e, '2026-03-09', '2026-03-10');
        expect(await reasonOf(decideAbsence(e.ctx, mine.id, { approve: true, expectedVersion: 1 }, NOW))).toBe('403 ERP_HR_SELF_DECISION');
        const colleague = await person('colleague', manager1.employeeId);
        expect(await reasonOf(decideAbsence(colleague.ctx, mine.id, { approve: true, expectedVersion: 1 }, NOW))).toBe('404 ERP_HR_NOT_FOUND');
        expect(await reasonOf(cancelAbsence(colleague.ctx, mine.id, { expectedVersion: 1 }, NOW))).toBe('404 ERP_HR_NOT_FOUND');
        // Keeping the records is not deciding about them.
        const keeper = { ...hr, appPermissions: { ...hr.appPermissions, erp_hr: { ...hr.appPermissions.erp_hr, approve: false } } };
        expect(await reasonOf(decideAbsence(keeper, mine.id, { approve: true, expectedVersion: 1 }, NOW))).toBe('403 ERP_HR_APPROVE_REQUIRED');

        // HR asked on the person's behalf: another person decides.
        const byHr = await record(hr, e, '2026-03-16', '2026-03-17');
        expect(byHr).toMatchObject({ absenceStatus: 'REQUESTED', can: { decide: false, cancel: true } });
        expect(await reasonOf(decideAbsence(hr, byHr.id, { approve: true, expectedVersion: 1 }, NOW))).toBe('403 ERP_HR_SELF_DECISION');
        expect((await decideAbsence(medic, byHr.id, { approve: true, expectedVersion: 1 }, NOW)).absenceStatus).toBe('APPROVED');
    });

    it('holds HR people to the same rule about themselves', async () => {
        const userId = await ws.addMember('hr-employed', Role.ADMIN, ['erp.medical_view']);
        const employeeId = await ws.addEmployee('Synthetic hr-employed', manager1.employeeId);
        const { id: employmentId } = await ws.employ({ employeeId, startOn: START, accountUserId: userId });
        const ctx = await ws.ctxOf(userId);
        const self = { employmentId } as Person;
        // Recording sickness is approving it.
        expect(await reasonOf(record(ctx, self, '2026-03-09', '2026-03-09', { absenceKind: 'SICKNESS' }))).toBe('403 ERP_HR_SELF_DECISION');
        const leave = await record(hr, self, '2026-03-09', '2026-03-10');
        expect(await reasonOf(decideAbsence(ctx, leave.id, { approve: true, expectedVersion: 1 }, NOW))).toBe('403 ERP_HR_SELF_DECISION');
        await decideAbsence(manager1.ctx, leave.id, { approve: true, expectedVersion: 1 }, NOW);
        expect(await reasonOf(cancelAbsence(ctx, leave.id, { expectedVersion: 2 }, NOW))).toBe('409 ERP_HR_ABSENCE_APPROVED');
        const denied = await prisma.auditLog.count({ where: { tenantId: ws.tenantId, userId, action: 'AUTHZ_DENIED' } });
        expect(denied).toBeGreaterThanOrEqual(2);
    });
});

describe('my leave', () => {
    it('is for the account HR linked, and shows a person their own sickness without the note', async () => {
        const unlinked = await ws.ctxOf(await ws.addMember('unlinked', Role.EDITOR));
        expect(await readMyLeave(unlinked, NOW)).toEqual({ employment: null, balance: null, absences: [] });
        expect(await reasonOf(requestMyLeave(unlinked, { absenceKind: 'PAID_LEAVE', startsOn: '2026-03-09', endsOn: '2026-03-09', commandId: command() }, NOW))).toBe(
            '404 ERP_HR_NO_LINKED_EMPLOYMENT',
        );

        const e = await person('self', manager1.employeeId);
        const s = await sick(e, '2026-02-09', '2026-02-10');
        const mine = await readMyLeave(e.ctx, NOW);
        expect(mine.employment).toEqual({ id: e.employmentId, employmentNumber: e.employmentNumber });
        expect(mine.balance?.available).toBe(20);
        expect(mine.absences).toHaveLength(1);
        expect(mine.absences[0]).toMatchObject({ id: s.id, absenceKind: 'SICKNESS', can: { decide: false, cancel: false, readMedical: false } });
        expect(JSON.stringify(mine)).not.toMatch(/\bflu\b|E20260099887/);
        expect(await reasonOf(readMedical(e.ctx, s.id))).toBe('403 ERP_HR_VIEW_REQUIRED');

        // Sickness is not asked for, by the schema or by the usecase.
        const body = { absenceKind: 'SICKNESS' as const, startsOn: '2026-03-09', endsOn: '2026-03-09', commandId: command() };
        expect(ErpMyLeaveRequestBody.safeParse(body).success).toBe(false);
        expect(await reasonOf(requestMyLeave(e.ctx, body, NOW))).toBe('400 ERP_FIELD_INVALID');
    });
});

describe('what stays closed', () => {
    it('hides a restricted employment from everybody without the payroll key', async () => {
        const e = await person('hidden', manager1.employeeId);
        const leave = await ask(e, '2026-03-09', '2026-03-10');
        await prisma.erpEmployment.update({
            where: { id: e.employmentId },
            data: { restrictedAt: NOW, restrictionBasis: 'DSAR_ERASURE', version: { increment: 1 } },
        });
        expect(await reasonOf(decideAbsence(manager1.ctx, leave.id, { approve: true, expectedVersion: 1 }, NOW))).toBe('404 ERP_HR_NOT_FOUND');
        expect(await reasonOf(readLeaveBalance(hr, e.employmentId, NOW))).toBe('404 ERP_HR_NOT_FOUND');
        expect((await listAbsences(hr, { employmentId: e.employmentId }, NOW)).items).toEqual([]);
        expect((await readMyLeave(e.ctx, NOW)).employment).toBeNull();
        const payroll = await ws.ctxOf(await ws.addMember('payroll', Role.ADMIN, ['erp.payroll_view']));
        expect((await listAbsences(payroll, { employmentId: e.employmentId }, NOW)).items).toHaveLength(1);
    });

    it('keeps another workspace out, in the usecases and in the rows', async () => {
        const e = await person('ours', manager1.employeeId);
        const leave = await ask(e, '2026-03-09', '2026-03-10');
        const s = await sick(e, '2026-02-09', '2026-02-10');
        const theirs = await other.ctxOf(await other.addMember('hr', Role.OWNER, ['erp.medical_view', 'erp.payroll_view']));
        expect((await listAbsences(theirs, {}, NOW)).items).toEqual([]);
        expect((await listAbsences(theirs, { employmentId: e.employmentId }, NOW)).items).toEqual([]);
        for (const act of [
            decideAbsence(theirs, leave.id, { approve: true, expectedVersion: 1 }, NOW),
            cancelAbsence(theirs, leave.id, { expectedVersion: 1 }, NOW),
            readMedical(theirs, s.id),
            saveMedical(theirs, s.id, { medicalNote: 'x', expectedVersion: 1 }),
            readLeaveBalance(theirs, e.employmentId, NOW),
            recordOpeningLeave(theirs, e.employmentId, { openingDays: 1, asOf: START }, NOW),
            record(theirs, e, '2026-03-16', '2026-03-16'),
        ]) {
            expect(await reasonOf(act)).toBe('404 ERP_HR_NOT_FOUND');
        }
        const { runInTenantContext } = await import('@/lib/db-context');
        const seen = await runInTenantContext(theirs, async (db) => [
            await db.erpAbsence.count({ where: { tenantId: ws.tenantId } }),
            await db.erpLeaveEntry.count({ where: { tenantId: ws.tenantId } }),
        ]);
        expect(seen).toEqual([0, 0]);
    });

    it('answers a workspace without ERP as if there were none, and pages the list in order', async () => {
        const off = { ...hr, heldModules: [] };
        expect((await refusalOf(listAbsences({ ...off, tenantId: 'hr-none' }, {}, NOW))).status).toBe(404);

        const e = await person('paged', manager1.employeeId);
        for (const day of ['2026-03-09', '2026-03-11', '2026-03-13']) await ask(e, day, day, 'UNPAID_LEAVE');
        const all = (await listAbsences(hr, { employmentId: e.employmentId }, NOW)).items.map((a) => a.startsOn);
        expect(all).toEqual(['2026-03-13', '2026-03-11', '2026-03-09']);
        const first = await listAbsences(hr, { employmentId: e.employmentId, limit: 2 }, NOW);
        const rest = await listAbsences(hr, { employmentId: e.employmentId, limit: 2, cursor: first.nextCursor as string }, NOW);
        expect([...first.items, ...rest.items].map((a) => a.startsOn)).toEqual(all);
        expect(rest.nextCursor).toBeNull();
        expect((await listAbsences(hr, { employmentId: e.employmentId, from: '2026-03-10', to: '2026-03-12' }, NOW)).items.map((a) => a.startsOn)).toEqual(['2026-03-11']);
        expect(await reasonOf(listAbsences(hr, { cursor: 'nonsense' }, NOW))).toBe('400 ERP_FIELD_INVALID');
    });
});
