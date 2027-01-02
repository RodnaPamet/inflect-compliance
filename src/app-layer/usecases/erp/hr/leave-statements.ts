/**
 * What somebody has to state about a person's leave, because no record of
 * ERP's says it (Inflect Business P32.3): the service before a first job
 * (КТ чл. 155, ал. 2), which years the days brought in are from, and leave
 * that was postponed (чл. 176, ал. 1), whose two years begin later.
 *
 * Each is written once and a change is the next record. They move what has
 * lapsed and never a ledger entry. Nobody records their own.
 */
import { runInTenantContext, runInTenantReadContext, type PrismaTx } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { LEAVE_POSTPONED_FOR } from '@/lib/erp/hr/leave-years';
import type { LeaveStatementInput, LeaveStatements } from '@/lib/erp/hr/labour-wire';
import { addCalendarDays } from '@/lib/working-days';
import { isErpRecordId } from '../policy';
import { labourText, writeLabourRecordInTx, type LabourFacts, type LabourRecordKind } from './labour-records';
import { employedFrom, readLeaveLedgerInTx, type LeaveLedger } from './leave-ledger';
import { assertNotOwnRecord, ownEmployeeIdsInTx } from './own';
import { assertErpHr, holdsHrKey, openEmploymentWhere } from './policy';
import { asHrRefusal, lockTimeMonthsInTx } from './records';
import { readTimeEmploymentsInTx, type TimeEmployment } from './time-employments';

const invalid = (field: string) => ({ reason: 'ERP_FIELD_INVALID', field });
const isYear = (n: number) => Number.isInteger(n) && n >= 1990 && n <= 2100;
const isDays = (n: number, max: number) => Number.isInteger(n) && n >= 0 && n <= max;

async function findInTx(db: PrismaTx, ctx: RequestContext, employmentId: string): Promise<TimeEmployment> {
    const [e] = isErpRecordId(employmentId) ? await readTimeEmploymentsInTx(db, ctx.tenantId, { id: employmentId, ...openEmploymentWhere(ctx) }, 1) : [];
    if (!e) throw notFound('Employment not found.', { reason: 'ERP_HR_NOT_FOUND' });
    return e;
}

async function viewInTx(db: PrismaTx, ctx: RequestContext, e: TimeEmployment, ledger: LeaveLedger): Promise<LeaveStatements> {
    const { service, openingYears } = ledger;
    return {
        service: { recordNo: service?.recordNo ?? 0, months: service?.facts.months ?? null, evidence: service?.facts.evidence ?? null },
        openingYears: { recordNo: openingYears?.recordNo ?? 0, years: openingYears?.facts.years ?? null, evidence: openingYears?.facts.evidence ?? null },
        postponed: [...ledger.postponed].map(([year, p]) => ({ year: Number(year), recordNo: p.recordNo, ...p.facts })),
        canRecord: holdsHrKey(ctx, 'manage') && e.status !== 'CANCELLED' && !(await ownEmployeeIdsInTx(db, ctx)).has(e.employeeId),
    };
}

export async function readLeaveStatements(ctx: RequestContext, employmentId: string): Promise<LeaveStatements> {
    await assertErpHr(ctx, 'view', 'ErpLeaveEntry');
    return runInTenantReadContext(ctx, async (db) => {
        const e = await findInTx(db, ctx, employmentId);
        return viewInTx(db, ctx, e, await readLeaveLedgerInTx(db, ctx.tenantId, e.id));
    });
}

/** The facts of a statement, checked against what ERP holds. */
function checked(e: TimeEmployment, ledger: LeaveLedger, input: LeaveStatementInput): { [K in LabourRecordKind]: { recordKind: K; subjectKey: string; facts: LabourFacts[K] } }[LabourRecordKind] {
    if (input.statement === 'SERVICE_BEFORE') {
        if (!isDays(input.months, 720)) throw badRequest('Service before is a whole number of months, 0 for a first job.', invalid('months'));
        return { recordKind: 'SERVICE_BEFORE', subjectKey: '-', facts: { months: input.months, evidence: labourText(input.evidence, 'evidence') } };
    }
    if (input.statement === 'OPENING_YEARS') {
        if (ledger.openedOn === null) throw new ConflictError('No opening balance is recorded, so it has no years.', { reason: 'ERP_LABOUR_NO_OPENING' });
        const years = [...input.years].filter((y) => y.days !== 0).sort((a, b) => a.year - b.year);
        const last = Number(addCalendarDays(ledger.openedOn, -1).slice(0, 4));
        const distinct = new Set(years.map((y) => y.year)).size === years.length;
        if (!distinct || years.some((y) => !isYear(y.year) || y.year > last || !isDays(y.days, 365))) {
            throw badRequest('Write each year once, none after the day of the opening balance.', invalid('years'));
        }
        const opening = ledger.entries.filter((m) => m.entryKind === 'OPENING').reduce((n, m) => n + m.days, 0);
        if (years.reduce((n, y) => n + y.days, 0) !== opening) {
            throw badRequest('The years add up to the days of the opening balance.', { ...invalid('years'), opening });
        }
        return { recordKind: 'OPENING_YEARS', subjectKey: '-', facts: { years: years.map((y) => ({ year: y.year, days: y.days })), evidence: labourText(input.evidence, 'evidence') } };
    }
    const start = employedFrom(e);
    if (!isYear(input.year) || start === null || (ledger.openedOn === null && input.year < Number(start.slice(0, 4)))) throw badRequest('There is no leave of this year here.', invalid('year'));
    if (!isDays(input.days, 365)) throw badRequest('Postponed leave is a whole number of days.', invalid('days'));
    if (!LEAVE_POSTPONED_FOR.includes(input.postponedFor)) throw badRequest('Choose one of the offered values.', invalid('postponedFor'));
    if (input.reasonEndedIn !== null && (!isYear(input.reasonEndedIn) || input.reasonEndedIn < input.year)) {
        throw badRequest('The reason fell away in the year of the leave or later.', invalid('reasonEndedIn'));
    }
    return { recordKind: 'LEAVE_POSTPONED', subjectKey: String(input.year), facts: { days: input.days, reasonEndedIn: input.reasonEndedIn, postponedFor: input.postponedFor } };
}

export async function recordLeaveStatement(
    ctx: RequestContext, employmentId: string, input: LeaveStatementInput,
): Promise<LeaveStatements & { readonly replayed: boolean }> {
    await assertErpHr(ctx, 'manage', 'ErpLeaveEntry');
    await assertNotOwnRecord(ctx, 'employment', employmentId);
    return asHrRefusal(() => runInTenantContext(ctx, async (db) => {
        const seen = await findInTx(db, ctx, employmentId);
        await lockTimeMonthsInTx(db, ctx.tenantId, seen.bookId);
        const e = await findInTx(db, ctx, employmentId);
        if (e.status === 'CANCELLED') throw new ConflictError('This employment is finished.', { reason: 'ERP_HR_EMPLOYMENT_FINISHED' });
        const { recordKind, subjectKey, facts } = checked(e, await readLeaveLedgerInTx(db, ctx.tenantId, e.id), input);
        const wrote = await writeLabourRecordInTx(db, ctx, { recordKind, employmentId: e.id, subjectKey }, facts, input.expectedNo);
        if (!wrote.replayed) {
            await logEvent(db, ctx, {
                action: 'ERP_LEAVE_STATED', entityType: 'ErpEmployment', entityId: e.id,
                detailsJson: { category: 'custom', event: 'erp_leave_stated', statement: recordKind, recordId: wrote.id, recordNo: wrote.recordNo },
            });
        }
        return { ...(await viewInTx(db, ctx, e, await readLeaveLedgerInTx(db, ctx.tenantId, e.id))), replayed: wrote.replayed };
    }));
}
