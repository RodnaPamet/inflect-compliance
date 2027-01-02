/**
 * What the Labour Code asks about one person and no other record says
 * (Inflect Business P32.3): the case an overtime shift was for, who answered
 * for a month past a limit, the service before a first job, the years of the
 * leave brought in, and leave that was postponed.
 *
 * A record is written once and a change is the next number about the same
 * subject; the highest decides. The facts are encrypted together, because a
 * reason or a consent is personal, and no audit row or refusal repeats them.
 */
import type { PrismaTx } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { canonicalJson } from '@/lib/canonical-json';
import { badRequest, internal } from '@/lib/errors/types';
import { sanitizePlainText } from '@/lib/security/sanitize';
import type { OvertimeCase, OvertimePersonStatement } from '@/lib/erp/hr/labour-limits';
import type { YearDays } from '@/lib/erp/hr/leave';
import type { LeavePostponedFor } from '@/lib/erp/hr/leave-years';
import { erpStaleVersion } from '../policy';
import { actorId } from './records';

export interface LabourFacts {
    /** About one worked shift. */
    readonly OVERTIME_CASE: {
        readonly overtimeCase: OvertimeCase;
        /** The written order of НРВПО чл. 15, ал. 1, and its day. */
        readonly orderNumber: string;
        readonly orderedOn: string;
        readonly person: OvertimePersonStatement;
        /** The day of the written consent, when the person gave one. */
        readonly agreedOn: string | null;
        /** The day of rest given for work on both days of the weekly rest (КТ чл. 153, ал. 4). */
        readonly restDayOn: string | null;
    };
    /** About one month. */
    readonly OVERTIME_ACKNOWLEDGED: { readonly findingsHash: string; readonly reason: string };
    /** Whole months of service before this employment, which a first job's leave waits for. */
    readonly SERVICE_BEFORE: { readonly months: number; readonly evidence: string };
    /** Which years the days brought in are from. */
    readonly OPENING_YEARS: { readonly years: readonly YearDays[]; readonly evidence: string };
    /** About one year's leave. `days` 0 takes the postponement back. */
    readonly LEAVE_POSTPONED: { readonly days: number; readonly reasonEndedIn: number | null; readonly postponedFor: LeavePostponedFor };
}
export type LabourRecordKind = keyof LabourFacts;

/** More than any month or person has; a read past it is refused, never cut. */
const RECORDS_MAX = 20_000;
/** Subjects one `in` may name: a statement takes only so many parameters, and a year of an employer's shifts is many more. */
const SUBJECTS_NAMED_MAX = 5_000;
const tooMany = () => internal('More labour records than one read covers.');

export interface LabourRecord<K extends LabourRecordKind> {
    readonly employmentId: string;
    readonly subjectKey: string;
    readonly recordNo: number;
    readonly facts: LabourFacts[K];
    readonly recordedByUserId: string;
    readonly recordedAt: Date;
}

/** One line a person typed, kept as plain text. */
export function labourText(value: string, field: string, max = 500): string {
    const text = sanitizePlainText(value).trim();
    if (text.length < 1 || text.length > max) throw badRequest(`Write between 1 and ${max} characters.`, { reason: 'ERP_FIELD_INVALID', field, max });
    return text;
}

/** The ids of the last record about each of very many subjects, which travel as one parameter. The facts are sealed, so they are read by id. */
async function lastRecordIdsInTx(db: PrismaTx, tenantId: string, recordKind: string, employmentIds: readonly string[], keys: readonly string[]): Promise<string[]> {
    const last = await db.$queryRaw<{ id: string }[]>`
        SELECT DISTINCT ON ("employmentId", "subjectKey") "id" FROM "ErpLabourRecord"
        WHERE "tenantId" = ${tenantId} AND "recordKind" = ${recordKind}
          AND "employmentId" = ANY(${[...employmentIds]}::text[]) AND "subjectKey" = ANY(${[...keys]}::text[])
        ORDER BY "employmentId", "subjectKey", "recordNo" DESC
        LIMIT ${RECORDS_MAX + 1}`;
    if (last.length > RECORDS_MAX) throw tooMany();
    return last.map((r) => r.id);
}

/** The record in force about each subject, by `employmentId` and then subject. Name the subjects where they can be many, as shifts are. */
export async function labourRecordsInTx<K extends LabourRecordKind>(
    db: PrismaTx, tenantId: string, recordKind: K, employmentIds: readonly string[], subjectKeys?: readonly string[],
): Promise<Map<string, Map<string, LabourRecord<K>>>> {
    const found = new Map<string, Map<string, LabourRecord<K>>>();
    if (employmentIds.length === 0) return found;
    const keys = subjectKeys && [...new Set(subjectKeys)];
    if (keys?.length === 0) return found;
    const about = { tenantId, employmentId: { in: [...employmentIds] }, recordKind };
    const rows = await db.erpLabourRecord.findMany({
        where: keys && keys.length > SUBJECTS_NAMED_MAX
            ? { ...about, id: { in: await lastRecordIdsInTx(db, tenantId, recordKind, employmentIds, keys) } }
            : { ...about, ...(keys ? { subjectKey: { in: keys } } : {}) },
        distinct: ['employmentId', 'subjectKey'],
        orderBy: [{ employmentId: 'asc' }, { subjectKey: 'asc' }, { recordNo: 'desc' }],
        select: { employmentId: true, subjectKey: true, recordNo: true, labourFacts: true, recordedByUserId: true, recordedAt: true },
        take: RECORDS_MAX + 1,
    });
    if (rows.length > RECORDS_MAX) throw tooMany();
    for (const { labourFacts, ...row } of rows) {
        const of = found.get(row.employmentId) ?? new Map<string, LabourRecord<K>>();
        // Written by this module alone, from facts its callers checked.
        of.set(row.subjectKey, { ...row, facts: JSON.parse(labourFacts) as LabourFacts[K] });
        found.set(row.employmentId, of);
    }
    return found;
}

/**
 * Write the next record about a subject. Writing the facts in force again
 * changes nothing; `expectedNo` is the number on screen, 0 before the first.
 * The caller holds the book's time lock.
 */
export async function writeLabourRecordInTx<K extends LabourRecordKind>(
    db: PrismaTx, ctx: RequestContext,
    about: { readonly recordKind: K; readonly employmentId: string; readonly subjectKey: string },
    facts: LabourFacts[K], expectedNo: number,
): Promise<{ readonly id: string | null; readonly recordNo: number; readonly replayed: boolean }> {
    const last = (await labourRecordsInTx(db, ctx.tenantId, about.recordKind, [about.employmentId], [about.subjectKey])).get(about.employmentId)?.get(about.subjectKey);
    const labourFacts = canonicalJson(facts);
    if (last && canonicalJson(last.facts) === labourFacts) return { id: null, recordNo: last.recordNo, replayed: true };
    if ((last?.recordNo ?? 0) !== expectedNo) throw erpStaleVersion('record', { recordNo: last?.recordNo ?? 0 });
    const made = await db.erpLabourRecord.create({
        data: { tenantId: ctx.tenantId, ...about, recordNo: expectedNo + 1, labourFacts, recordedByUserId: actorId(ctx) },
        select: { id: true },
    });
    return { id: made.id, recordNo: expectedNo + 1, replayed: false };
}
