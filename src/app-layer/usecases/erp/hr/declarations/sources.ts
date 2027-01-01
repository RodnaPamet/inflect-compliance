/**
 * Everything one month's declaration is made from (Inflect Business P24.1),
 * read once: the approved payroll as it stands after every correction, who
 * each person is, and what was filed and accepted before.
 *
 * Nothing here decides access: each caller asks its own key first.
 */
import type { PrismaTx } from '@/lib/db-context';
import { internal } from '@/lib/errors/types';
import { dateAsDay, dayAsDate } from '@/lib/erp/books';
import { composeDeclaration, type ComposedDeclaration, type ComposeInput } from '@/lib/erp/declarations/compose';
import {
    D6_FIELDS, D6_LIABILITY, ZERO_D6,
    type ColumnCode, type D1Record, type D6Amounts, type D6Column, type DeclarationKind, type IncreaseBasis, type PaymentCode, type RecordCode,
} from '@/lib/erp/declarations/contract';
import { lastDayOfMonth } from '@/lib/erp/declarations/deadlines';
import { addD6, type FiledRecord } from '@/lib/erp/declarations/plan';
import { buildRecord, type RecordPerson } from '@/lib/erp/declarations/record';
import { runLiabilities } from '@/lib/erp/payroll/posting';
import type { PayrollEmployerProfile, PayrollInput, PayslipFigures } from '@/lib/erp/payroll/types';
import { PAY_RUN_PEOPLE_MAX } from '../payroll/inputs';
import { payslipSelect, readRunContentInTx, storedSlip } from '../payroll/run-records';
import { employerDetailInTx, namePartsInTx } from './details';
import { declarationDigest } from './guards';

/** A month is paid, corrected and withheld for in a few runs; more than this is not read in part. */
const RUNS_MAX = 60;
/** A month is filed again a few times, never this often. */
export const MONTH_DECLARATIONS_MAX = 200;

export interface DeclarationMonthKey {
    readonly bookId: string;
    readonly kind: DeclarationKind;
    readonly periodLabel: string;
}

/** One filed declaration of the month, with every record and column it held. */
export interface FiledDeclaration {
    readonly id: string;
    readonly sequence: number;
    readonly records: ReadonlyArray<FiledRecord & { readonly acceptedReference: string | null }>;
    readonly columns: ReadonlyArray<D6Column & { readonly accepted: boolean; readonly acceptedReference: string | null }>;
}

/** Approved declarations of the month, oldest first. One still waiting for an answer has nothing accepted. */
export async function filedBeforeInTx(db: PrismaTx, tenantId: string, m: DeclarationMonthKey, before?: number): Promise<FiledDeclaration[]> {
    const rows = await db.erpDeclaration.findMany({
        where: {
            tenantId, bookId: m.bookId, declarationKind: m.kind, periodLabel: m.periodLabel, declarationStatus: 'APPROVED',
            ...(before === undefined ? {} : { sequence: { lt: before } }),
        },
        orderBy: { sequence: 'asc' }, take: MONTH_DECLARATIONS_MAX + 1,
        select: {
            id: true, sequence: true,
            records: { orderBy: { recordPosition: 'asc' }, take: PAY_RUN_PEOPLE_MAX * 2, select: { employmentId: true, recordCode: true, recordPayload: true, recordResult: true, acceptedReference: true } },
            columns: { orderBy: { columnPosition: 'asc' }, take: 4, select: { columnCode: true, paymentCode: true, columnMonth: true, columnDay: true, columnPayload: true, columnResult: true, acceptedReference: true } },
        },
    });
    if (rows.length > MONTH_DECLARATIONS_MAX) throw internal('A month holds more declarations than are read at once.');
    return rows.map((d) => ({
        id: d.id, sequence: d.sequence,
        records: d.records.map((r) => ({
            employmentId: r.employmentId, recordCode: r.recordCode as RecordCode, record: JSON.parse(r.recordPayload) as D1Record, accepted: r.recordResult === 'ACCEPTED', acceptedReference: r.acceptedReference,
        })),
        columns: d.columns.map((c) => ({
            columnCode: c.columnCode as ColumnCode, paymentCode: c.paymentCode as PaymentCode, columnMonth: c.columnMonth, columnDay: dateAsDay(c.columnDay), amounts: JSON.parse(c.columnPayload) as D6Amounts,
            accepted: c.columnResult === 'ACCEPTED', acceptedReference: c.acceptedReference,
        })),
    }));
}

export interface DeclarationSource {
    readonly compose: ComposeInput;
    readonly runIds: readonly string[];
    /** Keyed digest of the payroll, the people and the filings it reads. */
    readonly sourceHash: string;
    /** Everybody whose figures the totals cover. */
    readonly peopleCount: number;
}

export interface DeclarationChoices {
    readonly increaseBasis: IncreaseBasis | null;
    readonly permitted: boolean;
}

/** Read the month. Null when no approved pay run says anything about it. */
export async function declarationSourceInTx(
    db: PrismaTx, tenantId: string, m: DeclarationMonthKey, choices: DeclarationChoices, today: string, before?: number,
): Promise<DeclarationSource | null> {
    const tax = m.kind === 'TAX';
    const month = tax
        ? { withholdingOn: { gte: dayAsDate(`${m.periodLabel}-01`), lte: dayAsDate(lastDayOfMonth(m.periodLabel)) } }
        : { periodCode: m.periodLabel };
    const runs = await db.erpPayRun.findMany({
        where: { tenantId, bookId: m.bookId, runStatus: { not: 'DISCARDED' }, ...month },
        orderBy: [{ periodCode: 'asc' }, { sequence: 'asc' }], take: RUNS_MAX + 1,
        select: { id: true, runKind: true, runStatus: true, accrualOn: true, resultsHash: true },
    });
    if (runs.length > RUNS_MAX) throw internal('A month holds more pay runs than one declaration reads.');
    const approved = runs.filter((r) => r.runStatus === 'APPROVED');
    if (approved.length === 0) return null;

    let payroll = ZERO_D6;
    let voucherTax = false;
    const profiles = new Map<string, PayrollEmployerProfile>();
    for (const r of approved) {
        // One read a run: a run's content is whole, and a month has a few.
        const { totals, rules } = await readRunContentInTx(db, tenantId, r.id);
        const owed = new Map(runLiabilities(totals).map((l) => [l.liability, l.amountMinor]));
        payroll = addD6(payroll, Object.fromEntries(D6_FIELDS.map((f) => [f, owed.get(D6_LIABILITY[f]) ?? 0])) as unknown as D6Amounts);
        voucherTax ||= (owed.get('VOUCHER_TAX') ?? 0) !== 0;
        profiles.set(r.id, rules.profile);
    }

    const people = tax ? null : await peopleInTx(db, tenantId, m, approved.map((r) => r.id), profiles);
    const peopleCount = people
        ? people.people.length
        : (await db.erpPayslip.findMany({
            where: { tenantId, runId: { in: approved.map((r) => r.id) }, slipStatus: 'CALCULATED' }, distinct: ['employmentId'], select: { employmentId: true }, take: PAY_RUN_PEOPLE_MAX * RUNS_MAX,
        })).length;
    const filed = await filedBeforeInTx(db, tenantId, m, before);
    return {
        runIds: approved.map((r) => r.id), peopleCount,
        sourceHash: declarationDigest('source', {
            month: m, runs: approved.map((r) => [r.id, r.resultsHash]), people: people?.identity ?? null, activityRow: people?.activityRow ?? null,
            filed: filed.map((f) => [f.id, f.records.map((r) => r.accepted), f.columns.map((c) => c.accepted)]),
        }),
        compose: {
            kind: m.kind, periodLabel: m.periodLabel, today, payroll, voucherTax, runWaiting: runs.length > approved.length,
            runs: approved.map((r) => ({ runKind: r.runKind, accrualOn: dateAsDay(r.accrualOn) })),
            people: people?.people ?? [], leftOut: people?.leftOut ?? [],
            filedRecords: filed.flatMap((f) => f.records), filedColumns: filed.flatMap((f) => f.columns), ...choices,
        },
    };
}

/** Each person's newest approved payslip, as a declaration 1 record. */
async function peopleInTx(db: PrismaTx, tenantId: string, m: DeclarationMonthKey, runIds: readonly string[], profiles: ReadonlyMap<string, PayrollEmployerProfile>) {
    const max = PAY_RUN_PEOPLE_MAX * RUNS_MAX;
    const rows = await db.erpPayslip.findMany({
        where: { tenantId, runId: { in: [...runIds] } }, take: max,
        select: { ...payslipSelect, employment: { select: { employeeId: true } } }, orderBy: [{ run: { sequence: 'asc' } }, { employmentId: 'asc' }],
    });
    const newest = new Map<string, { runId: string; employeeId: string; input: PayrollInput; figures: PayslipFigures }>();
    const leftOut = new Set<string>();
    for (const row of rows) {
        const slip = storedSlip(row);
        if (slip.figures === null || slip.input === null) { leftOut.add(slip.employmentId); continue; }
        leftOut.delete(slip.employmentId);
        newest.set(slip.employmentId, { runId: slip.runId, employeeId: row.employment.employeeId, input: slip.input, figures: slip.figures });
    }
    const employmentIds = [...newest.keys()].sort();
    const [employer, names] = [await employerDetailInTx(db, tenantId, m.bookId), await namePartsInTx(db, tenantId, employmentIds)];
    const book = await db.erpBook.findFirstOrThrow({ where: { id: m.bookId, tenantId }, select: { taxpayerId: true } });
    const employeeIds = [...new Set([...newest.values()].map((s) => s.employeeId))];
    const statutory = new Map((employeeIds.length === 0 ? [] : await db.erpEmployeeStatutoryRecord.findMany({
        where: { tenantId, employeeId: { in: employeeIds } }, select: { employeeId: true, statutoryName: true, identifierKind: true, personalIdentifier: true }, take: employeeIds.length,
    })).map((s) => [s.employeeId, s]));
    const personOf = (employmentId: string, employeeId: string): RecordPerson | null => {
        const s = statutory.get(employeeId);
        return s ? { statutoryName: s.statutoryName, identifierKind: s.identifierKind, personalIdentifier: s.personalIdentifier, nameParts: names.get(employmentId) ?? null } : null;
    };
    const people = employmentIds.flatMap((employmentId) => {
        const s = newest.get(employmentId)!;
        // Corrected down to nothing: nobody insured, so no record is wanted.
        if (s.input.segments.every((g) => g.scheduledDays === 0) && s.figures.totals.insurableBaseMinor === 0) return [];
        return [{
            employmentId,
            outcome: buildRecord({
                periodLabel: m.periodLabel, employerId: book.taxpayerId, activityRow: employer.activityRow, profile: profiles.get(s.runId)!, input: s.input, figures: s.figures,
                person: personOf(employmentId, s.employeeId),
            }),
        }];
    });
    return { people, leftOut: [...leftOut].sort(), activityRow: employer.activityRow, identity: employmentIds.map((id) => [id, personOf(id, newest.get(id)!.employeeId)]) };
}

/** What a declaration says, as one keyed hash an approval names. */
export function contentHashOf(m: DeclarationMonthKey, c: ComposedDeclaration): string {
    return declarationDigest('content', { month: m, records: c.records, columns: c.columns, owed: c.owed, dueOn: c.dueOn, payBy: c.payBy });
}

export { composeDeclaration };
