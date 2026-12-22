/**
 * Days away from work: paid and unpaid leave, and sickness (Inflect Business
 * P22.3; P22.H "a manager sees medical details").
 *
 * LEAVE is asked for and then decided once, by HR (`erp_hr.approve`) or by
 * the person the HR directory names as the employee's manager at that moment,
 * never by who asked and never by the employee. Paid leave moves the balance
 * at the approval, one ledger entry, and gives it back once when cancelled.
 *
 * SICKNESS is a fact HR records with `erp.medical_view`; nobody decides it.
 * Without that key it reads `RESTRICTED`, and nothing else gives it away:
 * there is no filter by kind, a refusal says the same whatever stood in the
 * way, a manager asking about one gets a 404, and an audit row says ABSENCE.
 * The medical columns are read and written by their own two verbs, whose
 * audit rows name no absence.
 *
 * Every write takes the employer's time lock first (the month guard takes the
 * same), so two decisions, or a decision and a month's approval, take turns.
 *
 * @module usecases/erp/hr/absences
 */
import type { ErpAbsenceKind, Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError } from '@/lib/errors/types';
import { keyedChangeDigest } from '@/lib/security/encryption';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { dateAsDay, dayAsDate } from '@/lib/erp/books';
import { scheduledDaysIn, versionInForce } from '@/lib/erp/hr/contracts';
import type { AbsenceStatus, AbsenceView, HrPage, LeaveRequestInput, MedicalView } from '@/lib/erp/hr/wire';
import { addCalendarDays } from '@/lib/working-days';
import { assertErpCommandId, erpPageSize, erpStaleVersion, isErpRecordId } from '../policy';
import {
    absenceNotFound, absenceSelect, absenceStanding, absenceView, absenceViewInTx, absenceViewsInTx, employmentNotFound, findAbsenceInTx,
    readHrCallerInTx, readHrSubjectsInTx, refuseApprovedMonthInTx, type AbsenceRow,
} from './absence-views';
import { employedFrom, readLeaveLedgerInTx, refuseUncoveredLeave } from './leave-ledger';
import { assertNotOwnRecord } from './own';
import { assertErpHr, assertMedicalView, holdsHrKey, openEmploymentWhere, refuseHr } from './policy';
import { actorId, asHrRefusal, lockTimeMonthsInTx, requireDay, todayIn } from './records';
import { readTimeEmploymentsInTx, type TimeEmployment } from './time-employments';

const KINDS: readonly ErpAbsenceKind[] = ['PAID_LEAVE', 'UNPAID_LEAVE', 'SICKNESS'];
const STATUSES: readonly AbsenceStatus[] = ['REQUESTED', 'APPROVED', 'REJECTED', 'CANCELLED'];
const MAX_SPAN_DAYS = 366;
/** Two years ahead: past any leave year, and well inside the holiday tables. */
const MAX_DAYS_AHEAD = 731;
const CERTIFICATE_MAX = 60;
const NOTE_MAX = 2_000;

// ─── Reading ──────────────────────────────────────────────────────────────

export interface AbsenceListInput {
    readonly from?: string;
    readonly to?: string;
    readonly employmentId?: string;
    readonly status?: AbsenceStatus;
    readonly cursor?: string;
    readonly limit?: number;
}

function cursorWhere(cursor: string): Prisma.ErpAbsenceWhereInput {
    const day = cursor.slice(0, 10);
    const id = cursor.slice(11);
    if (cursor[10] !== '_' || !isErpRecordId(id)) throw badRequest('The page cursor is not valid.', { reason: 'ERP_FIELD_INVALID', field: 'cursor' });
    const startsOn = dayAsDate(requireDay(day, 'cursor'));
    return { OR: [{ startsOn: { lt: startsOn } }, { startsOn, id: { lt: id } }] };
}

/** Every absence HR may see, the latest first. No filter asks what kind one is. */
export async function listAbsences(ctx: RequestContext, input: AbsenceListInput = {}, now: Date = new Date()): Promise<HrPage<AbsenceView>> {
    await assertErpHr(ctx, 'view', 'ErpAbsence');
    const take = erpPageSize(input.limit);
    const where: Prisma.ErpAbsenceWhereInput[] = [{ tenantId: ctx.tenantId, employment: openEmploymentWhere(ctx) }];
    if (input.from !== undefined) where.push({ endsOn: { gte: dayAsDate(requireDay(input.from, 'from')) } });
    if (input.to !== undefined) where.push({ startsOn: { lte: dayAsDate(requireDay(input.to, 'to')) } });
    if (input.employmentId !== undefined) where.push({ employmentId: input.employmentId });
    if (input.status !== undefined) {
        if (!STATUSES.includes(input.status)) throw badRequest('This is not a status an absence can have.', { reason: 'ERP_FIELD_INVALID', field: 'status' });
        where.push({ absenceStatus: input.status });
    }
    if (input.cursor !== undefined) where.push(cursorWhere(input.cursor));
    return runInTenantContext(ctx, async (db) => {
        const rows = await db.erpAbsence.findMany({
            where: { AND: where },
            select: absenceSelect,
            orderBy: [{ startsOn: 'desc' }, { id: 'desc' }],
            take: take + 1,
        });
        const page = rows.slice(0, take);
        const last = page.at(-1);
        return {
            items: await absenceViewsInTx(db, ctx, page, await readHrCallerInTx(db, ctx, now)),
            nextCursor: rows.length > take && last ? `${dateAsDay(last.startsOn)}_${last.id}` : null,
        };
    });
}

// ─── Recording ────────────────────────────────────────────────────────────

export interface MedicalInput {
    readonly medicalCertificateRef?: string | null;
    readonly medicalNote?: string | null;
}

function cleanMedicalText(value: string | null, max: number, field: string): string | null {
    const text = value === null ? '' : sanitizePlainText(value).trim();
    if (text.length > max) throw badRequest('This text is too long.', { reason: 'ERP_FIELD_INVALID', field, max });
    return text === '' ? null : text;
}

const cleanCertificate = (value: string | null) => cleanMedicalText(value, CERTIFICATE_MAX, 'medicalCertificateRef');
const cleanNote = (value: string | null) => cleanMedicalText(value, NOTE_MAX, 'medicalNote');

/** The dates of an absence, bounded before anything counts days over them. */
function requireSpan(startsOn: unknown, endsOn: unknown, now: Date): { from: string; to: string } {
    const from = requireDay(startsOn, 'startsOn');
    const to = requireDay(endsOn, 'endsOn');
    if (to < from) throw badRequest('An absence ends on or after the day it starts.', { reason: 'ERP_FIELD_INVALID', field: 'endsOn' });
    if (to >= addCalendarDays(from, MAX_SPAN_DAYS)) {
        throw badRequest('One absence covers at most 366 days.', { reason: 'ERP_FIELD_INVALID', field: 'endsOn', max: MAX_SPAN_DAYS });
    }
    if (to > addCalendarDays(todayIn('Europe/Sofia', now), MAX_DAYS_AHEAD)) {
        throw badRequest('An absence is planned at most two years ahead.', { reason: 'ERP_FIELD_INVALID', field: 'endsOn' });
    }
    return { from, to };
}

/** The dates inside the employment, on no approved working day; answers the working days they take. */
async function workingDaysInTx(db: PrismaTx, tenantId: string, e: TimeEmployment, from: string, to: string): Promise<number> {
    const start = employedFrom(e);
    const last = e.endedOn ?? versionInForce(e.versions, to)?.termEndsOn ?? null;
    if (!['READY_TO_START', 'ACTIVE', 'ENDED'].includes(e.status) || start === null || from < start || (last !== null && to > last)) {
        throw new ConflictError('These dates are outside the employment.', { reason: 'ERP_HR_ABSENCE_OUTSIDE_EMPLOYMENT' });
    }
    const worked = await db.erpShift.findFirst({
        where: {
            tenantId, employmentId: e.id, shiftKind: 'WORKED', shiftStatus: 'APPROVED',
            workedOn: { gte: dayAsDate(from), lte: dayAsDate(to) },
        },
        select: { id: true },
    });
    if (worked) {
        throw new ConflictError('Approved working time is recorded on one of these days.', { reason: 'ERP_HR_ABSENCE_WORKED_DAYS' });
    }
    const days = scheduledDaysIn(e.versions, from, to);
    if (days === 0) {
        throw new ConflictError('The contract has no working day in these dates.', { reason: 'ERP_HR_ABSENCE_NO_WORKING_DAYS' });
    }
    return days;
}

const commandReused = () =>
    new ConflictError('This command id was already used for something else.', { reason: 'ERP_HR_COMMAND_REUSED' });

/**
 * An audit row says an absence changed, never whose or when. Sickness has no
 * decision row, so a name or a date here would tell a reader of the audit log
 * who was ill. HR finds the record by its id.
 */
async function logAbsence(db: PrismaTx, ctx: RequestContext, action: string, row: AbsenceRow): Promise<void> {
    await logEvent(db, ctx, {
        action,
        entityType: 'ErpAbsence',
        entityId: row.id,
        detailsJson: { category: 'custom', event: action.toLowerCase(), kind: 'ABSENCE' },
    });
}

/** What the two ways of asking share: HR for anybody, and a person for themselves. */
export interface CreateAbsenceInput extends LeaveRequestInput {
    readonly employmentId: string;
    readonly medical: { readonly medicalCertificateRef: string | null; readonly medicalNote: string | null } | null;
}

export async function createAbsence(ctx: RequestContext, input: CreateAbsenceInput, now: Date): Promise<AbsenceView & { replayed: boolean }> {
    if (!KINDS.includes(input.absenceKind)) {
        throw badRequest('This is not a kind of absence.', { reason: 'ERP_FIELD_INVALID', field: 'absenceKind' });
    }
    const commandId = assertErpCommandId(input.commandId);
    const { from, to } = requireSpan(input.startsOn, input.endsOn, now);
    if (!isErpRecordId(input.employmentId)) throw employmentNotFound();
    const sickness = input.absenceKind === 'SICKNESS';
    const outcome = await asHrRefusal(() =>
        runInTenantContext(ctx, async (db) => {
            const mine = { id: input.employmentId, ...openEmploymentWhere(ctx) };
            const [found] = await readTimeEmploymentsInTx(db, ctx.tenantId, mine, 1);
            if (!found) throw employmentNotFound();
            await lockTimeMonthsInTx(db, ctx.tenantId, found.bookId);
            const caller = await readHrCallerInTx(db, ctx, now);

            const before = await db.erpAbsence.findFirst({ where: { tenantId: ctx.tenantId, commandId }, select: absenceSelect });
            if (before) {
                const same =
                    before.employmentId === found.id && before.absenceKind === input.absenceKind && before.requestedByUserId === caller.userId &&
                    dateAsDay(before.startsOn) === from && dateAsDay(before.endsOn) === to;
                if (!same || !(await sameMedicalInTx(db, ctx.tenantId, before, input.medical))) throw commandReused();
                return { ...(await absenceViewInTx(db, ctx, before, caller)), replayed: true };
            }
            // Recording sickness is the approval itself, and nobody approves their own.
            if (sickness && caller.selfIds.has(found.employeeId)) return 'SELF' as const;

            // Read again under the lock: the contract may have changed while waiting.
            const [e] = await readTimeEmploymentsInTx(db, ctx.tenantId, mine, 1);
            if (!e) throw employmentNotFound();
            await refuseApprovedMonthInTx(db, ctx.tenantId, e.bookId, from, to);
            const workingDays = await workingDaysInTx(db, ctx.tenantId, e, from, to);
            const overlap = await db.erpAbsence.findFirst({
                where: {
                    tenantId: ctx.tenantId, employmentId: e.id, absenceStatus: { in: ['REQUESTED', 'APPROVED'] },
                    startsOn: { lte: dayAsDate(to) }, endsOn: { gte: dayAsDate(from) },
                },
                select: { id: true },
            });
            if (overlap) {
                throw new ConflictError('Another absence already covers one of these days.', { reason: 'ERP_HR_ABSENCE_OVERLAP' });
            }
            if (input.absenceKind === 'PAID_LEAVE') {
                const ledger = await readLeaveLedgerInTx(db, ctx.tenantId, e.id);
                refuseUncoveredLeave(e, ledger, { days: workingDays, startsOn: from, endsOn: to }, 'KEEP_ROOM');
            }
            const row = await db.erpAbsence.create({
                data: {
                    tenantId: ctx.tenantId, employmentId: e.id, absenceKind: input.absenceKind, startsOn: dayAsDate(from), endsOn: dayAsDate(to),
                    workingDays, requestedByUserId: caller.userId, commandId,
                    ...(sickness ? { absenceStatus: 'APPROVED', decidedByUserId: caller.userId, decidedAt: now, ...input.medical } : {}),
                },
                select: absenceSelect,
            });
            await logAbsence(db, ctx, 'ERP_HR_ABSENCE_RECORDED', row);
            return { ...(await absenceViewInTx(db, ctx, row, caller)), replayed: false };
        }),
    );
    if (outcome === 'SELF') return refuseHr(ctx, 'ErpAbsence', '-', 'ERP_HR_SELF_DECISION');
    return outcome;
}

/** A retry carries the same medical words. Once they were edited there is nothing to compare with. */
async function sameMedicalInTx(db: PrismaTx, tenantId: string, before: AbsenceRow, medical: CreateAbsenceInput['medical']): Promise<boolean> {
    if (medical === null || before.version > 1) return true;
    const kept = await db.erpAbsence.findFirst({
        where: { id: before.id, tenantId },
        select: { medicalCertificateRef: true, medicalNote: true },
    });
    return kept?.medicalCertificateRef === medical.medicalCertificateRef && kept?.medicalNote === medical.medicalNote;
}

export interface RecordAbsenceInput extends LeaveRequestInput, MedicalInput {
    readonly employmentId: string;
}

/** HR records leave to be decided, or sickness, which stands at once. */
export async function recordAbsence(ctx: RequestContext, input: RecordAbsenceInput, now: Date = new Date()): Promise<AbsenceView & { replayed: boolean }> {
    await assertErpHr(ctx, 'manage', 'ErpAbsence');
    const sickness = input.absenceKind === 'SICKNESS';
    if (sickness) await assertMedicalView(ctx);
    else if (input.medicalCertificateRef || input.medicalNote) {
        throw badRequest('Only sickness carries a certificate or a medical note.', { reason: 'ERP_FIELD_INVALID', field: 'medicalNote' });
    }
    const medical = sickness
        ? { medicalCertificateRef: cleanCertificate(input.medicalCertificateRef ?? null), medicalNote: cleanNote(input.medicalNote ?? null) }
        : null;
    const { absenceKind, startsOn, endsOn, commandId, employmentId } = input;
    return createAbsence(ctx, { absenceKind, startsOn, endsOn, commandId, employmentId, medical }, now);
}

// ─── Deciding and cancelling ──────────────────────────────────────────────

/** Read an absence for a change: first the lock, then the row as it stands. */
async function lockAbsenceInTx(db: PrismaTx, ctx: RequestContext, absenceId: string, now: Date) {
    const seen = await findAbsenceInTx(db, ctx, absenceId);
    await lockTimeMonthsInTx(db, ctx.tenantId, seen.employment.bookId);
    const row = await findAbsenceInTx(db, ctx, absenceId);
    const caller = await readHrCallerInTx(db, ctx, now);
    const subject = (await readHrSubjectsInTx(db, ctx.tenantId, [row.employment.employeeId])).get(row.employment.employeeId);
    return { row, caller, subject, standing: absenceStanding(ctx, row, caller, subject) };
}

/** A refusal about who acts is written after its transaction, on a connection of its own. */
type Refused = { readonly refused: string };
const isRefused = (v: object): v is Refused => 'refused' in v;

export async function decideAbsence(
    ctx: RequestContext,
    absenceId: string,
    input: { readonly approve: boolean; readonly expectedVersion: number },
    now: Date = new Date(),
): Promise<AbsenceView & { replayed: boolean }> {
    await assertErpHr(ctx, 'team_view', 'ErpAbsence');
    const outcome = await asHrRefusal(() =>
        runInTenantContext(ctx, async (db): Promise<Refused | (AbsenceView & { replayed: boolean })> => {
            const { row, caller, subject, standing } = await lockAbsenceInTx(db, ctx, absenceId, now);
            const hr = holdsHrKey(ctx, 'view');
            // Sickness is no request, so a manager is not told there is one.
            if (!standing.own && !hr && !(standing.manager && row.absenceKind !== 'SICKNESS')) throw absenceNotFound();
            if (standing.self || row.requestedByUserId === caller.userId) return { refused: 'ERP_HR_SELF_DECISION' };
            if (!standing.manager && !holdsHrKey(ctx, 'approve')) return { refused: 'ERP_HR_APPROVE_REQUIRED' };

            const decision: AbsenceStatus = input.approve ? 'APPROVED' : 'REJECTED';
            const view = () => absenceView(ctx, row, caller, subject);
            if (row.absenceStatus === decision && row.decidedByUserId === caller.userId && row.absenceKind !== 'SICKNESS') {
                return { ...view(), replayed: true };
            }
            if (row.absenceStatus !== 'REQUESTED') {
                throw new ConflictError('This absence is not waiting for a decision.', { reason: 'ERP_HR_ABSENCE_DECIDED', latest: view() });
            }
            if (row.version !== input.expectedVersion) throw erpStaleVersion('absence', view());

            // No month is asked about: one with leave still waiting cannot be approved (guard).
            if (input.approve) await assertStillFitsInTx(db, ctx, row);
            const decided = await db.erpAbsence.update({
                where: { id: row.id },
                data: { absenceStatus: decision, decidedByUserId: caller.userId, decidedAt: now, version: row.version + 1 },
                select: absenceSelect,
            });
            if (input.approve && row.absenceKind === 'PAID_LEAVE') await writeLeaveEntryInTx(db, ctx, row, 'TAKEN');
            await logAbsence(db, ctx, 'ERP_HR_ABSENCE_DECIDED', decided);
            return { ...absenceView(ctx, decided, caller, subject), replayed: false };
        }),
    );
    return isRefused(outcome) ? refuseHr(ctx, 'ErpAbsence', '-', outcome.refused) : outcome;
}

/** What was true when the leave was asked for is asked again when it is approved. */
async function assertStillFitsInTx(db: PrismaTx, ctx: RequestContext, row: AbsenceRow): Promise<void> {
    const from = dateAsDay(row.startsOn);
    const to = dateAsDay(row.endsOn);
    const [e] = await readTimeEmploymentsInTx(db, ctx.tenantId, { id: row.employmentId }, 1);
    if (!e) throw absenceNotFound();
    if ((await workingDaysInTx(db, ctx.tenantId, e, from, to)) !== row.workingDays) {
        throw new ConflictError('The contract changed and these dates now take another number of working days. Ask for the leave again.', {
            reason: 'ERP_HR_ABSENCE_DAYS_CHANGED',
        });
    }
    if (row.absenceKind !== 'PAID_LEAVE') return;
    const ledger = await readLeaveLedgerInTx(db, ctx.tenantId, e.id);
    refuseUncoveredLeave(e, ledger, { days: row.workingDays, startsOn: from, endsOn: to }, 'IGNORE');
}

/** One entry a kind and absence (unique), so an approval counts once and a cancel gives back once. */
async function writeLeaveEntryInTx(db: PrismaTx, ctx: RequestContext, row: AbsenceRow, entryKind: 'TAKEN' | 'RETURNED'): Promise<void> {
    await db.erpLeaveEntry.create({
        data: {
            tenantId: ctx.tenantId, employmentId: row.employmentId, absenceId: row.id, entryKind,
            days: entryKind === 'TAKEN' ? -row.workingDays : row.workingDays,
            entryOn: row.endsOn, createdByUserId: actorId(ctx),
        },
        select: { id: true },
    });
}

/** The employee withdraws a request; HR withdraws a request or an approved absence, never their own approved one. */
export async function cancelAbsence(
    ctx: RequestContext,
    absenceId: string,
    input: { readonly expectedVersion: number },
    now: Date = new Date(),
): Promise<AbsenceView & { replayed: boolean }> {
    await assertErpHr(ctx, 'team_view', 'ErpAbsence');
    const outcome = await asHrRefusal(() =>
        runInTenantContext(ctx, async (db): Promise<Refused | (AbsenceView & { replayed: boolean })> => {
            const { row, caller, subject, standing } = await lockAbsenceInTx(db, ctx, absenceId, now);
            if (!standing.own) {
                if (!holdsHrKey(ctx, 'view')) throw absenceNotFound();
                if (!holdsHrKey(ctx, 'manage')) return { refused: 'ERP_HR_MANAGE_REQUIRED' };
                // The audit trail names no record here: it would say which absence is restricted.
                if (standing.restricted) return { refused: 'ERP_HR_ABSENCE_RESTRICTED' };
                if (standing.self && row.absenceStatus === 'APPROVED') return { refused: 'ERP_HR_OWN_RECORD' };
            }
            const view = () => absenceView(ctx, row, caller, subject);
            if (row.absenceStatus === 'CANCELLED' && row.cancelledByUserId === caller.userId) return { ...view(), replayed: true };
            if (row.absenceStatus !== 'REQUESTED' && row.absenceStatus !== 'APPROVED') {
                throw new ConflictError('This absence is already closed.', { reason: 'ERP_HR_ABSENCE_CLOSED', latest: view() });
            }
            if (standing.own && row.absenceStatus === 'APPROVED') {
                throw new ConflictError('An approved absence is withdrawn by HR. Ask them to cancel it.', { reason: 'ERP_HR_ABSENCE_APPROVED', latest: view() });
            }
            if (row.version !== input.expectedVersion) throw erpStaleVersion('absence', view());
            await refuseApprovedMonthInTx(db, ctx.tenantId, row.employment.bookId, dateAsDay(row.startsOn), dateAsDay(row.endsOn));

            const cancelled = await db.erpAbsence.update({
                where: { id: row.id },
                data: { absenceStatus: 'CANCELLED', cancelledByUserId: caller.userId, cancelledAt: now, version: row.version + 1 },
                select: absenceSelect,
            });
            if (row.absenceStatus === 'APPROVED' && row.absenceKind === 'PAID_LEAVE') await writeLeaveEntryInTx(db, ctx, row, 'RETURNED');
            await logAbsence(db, ctx, 'ERP_HR_ABSENCE_CANCELLED', cancelled);
            return { ...absenceView(ctx, cancelled, caller, subject), replayed: false };
        }),
    );
    return isRefused(outcome) ? refuseHr(ctx, 'ErpAbsence', '-', outcome.refused) : outcome;
}

// ─── Why somebody is ill ──────────────────────────────────────────────────

const medicalSelect = {
    id: true, absenceKind: true, absenceStatus: true, medicalCertificateRef: true, medicalNote: true, version: true,
    employment: { select: { bookId: true } },
} satisfies Prisma.ErpAbsenceSelect;

/** A sickness, for somebody who may read what is written about it. Leave has nothing here to read: a 404. */
async function findSicknessInTx(db: PrismaTx, ctx: RequestContext, absenceId: string) {
    const row = isErpRecordId(absenceId)
        ? await db.erpAbsence.findFirst({
              where: { id: absenceId, tenantId: ctx.tenantId, absenceKind: 'SICKNESS', employment: openEmploymentWhere(ctx) },
              select: medicalSelect,
          })
        : null;
    if (!row) throw absenceNotFound();
    return row;
}

type MedicalRow = Pick<Prisma.ErpAbsenceGetPayload<{ select: typeof medicalSelect }>, 'id' | 'medicalCertificateRef' | 'medicalNote' | 'version'>;
const medicalView = (r: MedicalRow): MedicalView => ({
    absenceId: r.id, medicalCertificateRef: r.medicalCertificateRef, medicalNote: r.medicalNote, version: r.version,
});

export async function readMedical(ctx: RequestContext, absenceId: string): Promise<MedicalView> {
    await assertErpHr(ctx, 'view', 'ErpAbsence');
    // Before the record is looked up, so the refusal says nothing about it.
    await assertMedicalView(ctx);
    return runInTenantContext(ctx, async (db) => {
        const row = await findSicknessInTx(db, ctx, absenceId);
        // As a save is recorded: that somebody read one, not which absence is sickness.
        await logEvent(db, ctx, {
            action: 'ERP_HR_RESTRICTED_NOTE_READ',
            entityType: 'ErpAbsence',
            entityId: 'restricted',
            detailsJson: {
                category: 'custom', event: 'erp_hr_restricted_note_read',
                recordRef: keyedChangeDigest('erp-hr-restricted-note', row.id),
            },
        });
        return medicalView(row);
    });
}

/** Save the certificate and the note; a field left out keeps what is there. A month approved for payroll does not stop it. */
export async function saveMedical(ctx: RequestContext, absenceId: string, input: MedicalInput & { readonly expectedVersion: number }): Promise<MedicalView> {
    await assertErpHr(ctx, 'manage', 'ErpAbsence');
    await assertMedicalView(ctx);
    await assertNotOwnRecord(ctx, 'absence', absenceId);
    const change = {
        ...(input.medicalCertificateRef !== undefined && { medicalCertificateRef: cleanCertificate(input.medicalCertificateRef) }),
        ...(input.medicalNote !== undefined && { medicalNote: cleanNote(input.medicalNote) }),
    };
    return asHrRefusal(() =>
        runInTenantContext(ctx, async (db) => {
            const seen = await findSicknessInTx(db, ctx, absenceId);
            await lockTimeMonthsInTx(db, ctx.tenantId, seen.employment.bookId);
            const row = await findSicknessInTx(db, ctx, absenceId);
            if (row.absenceStatus === 'CANCELLED') {
                throw new ConflictError('This absence is already closed.', { reason: 'ERP_HR_ABSENCE_CLOSED' });
            }
            if (row.version !== input.expectedVersion) throw erpStaleVersion('absence', medicalView(row));
            // `updateMany`, not `update`: the audit trail lists the columns an update
            // changed beside the record's id, which would say this absence is sickness.
            await db.erpAbsence.updateMany({
                where: { id: row.id, tenantId: ctx.tenantId, version: row.version },
                data: { ...change, version: row.version + 1 },
            });
            await logEvent(db, ctx, {
                action: 'ERP_HR_RESTRICTED_NOTE_SAVED',
                entityType: 'ErpAbsence',
                entityId: 'restricted',
                detailsJson: {
                    category: 'custom', event: 'erp_hr_restricted_note_saved',
                    // Two saves of one record can be told apart; which record it is cannot.
                    recordRef: keyedChangeDigest('erp-hr-restricted-note', row.id),
                },
            });
            return medicalView({ ...row, ...change, version: row.version + 1 });
        }),
    );
}
