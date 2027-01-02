/**
 * The year as a payroll reader sees it (Inflect Business P32.3): who was paid,
 * where each settlement stands, what is owed, and what went to НАП. Every read
 * that shows one person's figures goes on record.
 */
import { runInTenantContext } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { logEvent } from '@/app-layer/events/audit';
import { ConflictError, internal, notFound } from '@/lib/errors/types';
import { dateAsDay, dayAsDate } from '@/lib/erp/books';
import { renderIncomeCertificate } from '@/lib/erp/hr/year-end/certificate';
import type { PayrollYear, YearDiscardCode, YearFacts, YearFigures, YearRecordStatus } from '@/lib/erp/hr/year-end/contract';
import { yearDuties, type YearDuties } from '@/lib/erp/hr/year-end/duties';
import { yearDays, yearRulesOf } from '@/lib/erp/hr/year-end/rules';
import { statementTotals, type StatementCode } from '@/lib/erp/hr/year-end/statement';
import { isErpRehearsalInTx } from '../../cutover/authority';
import { isErpRecordId } from '../../policy';
import { sofiaDay } from '../../tax-support';
import { officialFilesInTx, type OfficialFileView } from '../official-files';
import { ownEmployeeIdsInTx } from '../own';
import { assertPayrollRead } from '../payroll/gate';
import { payTotalsOf, recordPayRead } from '../payroll/run-records';
import { mayApprovePayroll, mayPreparePayroll, readPayrollBookInTx } from '../payroll/setup';
import { actorId, employeeNamesInTx, memberNamesInTx } from '../records';
import { assertFormPublished, requireYear } from './guards';
import { approvedOfPersonInTx, hasDifference, movedOf, readSettlementInTx, recordedDifference, settlementContent, settlementSelect } from './settlements';
import { payrollOfSubjectInTx, RUNS_MAX, yearSourceInTx } from './sources';
import { readStatementInTx, settlementsInForceInTx, statementContent, statementSelect, YEAR_STATEMENTS_MAX, type StatementRecord, type StatementResult } from './statements';

export type YearPersonState = 'NOT_PREPARED' | 'PREPARED' | 'APPROVED' | 'OUTDATED';
export interface YearPersonRow {
    readonly employeeId: string;
    readonly name: string | null;
    readonly state: YearPersonState;
    /** The one waiting for a decision, else the one in force. */
    readonly settlementId: string | null;
    readonly mainEmployer: boolean | null;
    readonly employedAtYearEnd: boolean;
    /** Above zero is withheld, below is given back. Null while nothing is settled. */
    readonly differenceMinor: number | null;
    /** What of it really was. Null while nobody recorded it. */
    readonly movedMinor: number | null;
    readonly own: boolean;
}
export interface YearStatementRow {
    readonly id: string;
    readonly sequence: number;
    readonly status: YearRecordStatus;
    readonly peopleCount: number;
    readonly preparedAt: string;
    readonly result: StatementResult | null;
    readonly resultReference: string | null;
    readonly resultOn: string | null;
}
export interface YearOverview {
    readonly bookId: string;
    readonly taxYear: number;
    /** False: the law's amounts for that year are not in Inflect, so nothing is settled. */
    readonly rulesKnown: boolean;
    /** False: НАП has published no form for that year, so no paper is made. */
    readonly formPublished: boolean;
    readonly days: ReturnType<typeof yearDays>;
    readonly people: readonly YearPersonRow[];
    readonly duties: YearDuties;
    readonly statements: readonly YearStatementRow[];
    readonly can: { readonly prepare: boolean; readonly prepareStatement: boolean };
}

const statementRow = (r: Omit<StatementRecord, 'statementRows'>): YearStatementRow => ({
    id: r.id, sequence: r.sequence, status: r.statementStatus as YearRecordStatus, peopleCount: r.peopleCount, preparedAt: r.preparedAt.toISOString(), result: r.statementResult as StatementResult | null,
    resultReference: r.resultReference, resultOn: r.resultOn === null ? null : dateAsDay(r.resultOn),
});

export async function getYearOverview(ctx: RequestContext, input: { readonly bookId: string; readonly taxYear: number }, now = new Date()): Promise<YearOverview> {
    await assertPayrollRead(ctx, 'ErpYearSettlement');
    const taxYear = requireYear(input.taxYear);
    return runInTenantContext(ctx, async (db) => {
        const book = await readPayrollBookInTx(db, ctx, input.bookId, false);
        const source = await yearSourceInTx(db, ctx.tenantId, book.id, taxYear);
        const inForce = await settlementsInForceInTx(db, ctx.tenantId, book.id, taxYear);
        const where = { tenantId: ctx.tenantId, bookId: book.id, taxYear };
        const waiting = new Map((await db.erpYearSettlement.findMany({ where: { ...where, settlementStatus: 'PREPARED' }, orderBy: { id: 'asc' }, take: source.subjects.size + 1, select: settlementSelect })).map((r) => [r.employeeId, r]));
        const ids = [...new Set([...source.subjects.keys(), ...inForce.keys()])];
        const names = await employeeNamesInTx(db, ctx.tenantId, ids);
        const own = await ownEmployeeIdsInTx(db, ctx);
        const people = ids.map((employeeId): YearPersonRow => {
            const subject = source.subjects.get(employeeId);
            const held = inForce.get(employeeId);
            const row = waiting.get(employeeId) ?? held ?? null;
            const figures = row === null ? null : settlementContent(row).figures;
            return {
                employeeId, name: names.get(employeeId) ?? null, settlementId: row?.id ?? null, mainEmployer: row?.mainEmployer ?? null, employedAtYearEnd: subject?.employedAtYearEnd ?? false,
                state: row === null ? 'NOT_PREPARED' : row.sourceHash !== subject?.sourceHash ? 'OUTDATED' : row.settlementStatus === 'PREPARED' ? 'PREPARED' : 'APPROVED',
                differenceMinor: figures?.settled?.differenceMinor ?? null, movedMinor: row === null || figures === null || row.settlementStatus !== 'APPROVED' ? null : movedOf(row, figures), own: own.has(employeeId),
            };
        }).sort((a, b) => (a.name ?? '').localeCompare(b.name ?? '', 'bg'));
        const differences = [...inForce.values()].map((r) => {
            const { figures } = settlementContent(r);
            return movedOf(r, figures) ?? figures.settled?.differenceMinor ?? 0;
        });
        const statements = await db.erpYearStatement.findMany({ where, orderBy: { sequence: 'desc' }, take: YEAR_STATEMENTS_MAX, select: { ...statementSelect, statementRows: false } });
        const rules = yearRulesOf(taxYear);
        // It shows what each person owes or is owed.
        await recordPayRead(db, ctx, 'ErpYearSettlement', book.id);
        const prepares = mayPreparePayroll(ctx) && book.open;
        const settledStatement = statements.every((s) => s.statementStatus === 'DISCARDED' || s.statementResult !== null);
        return {
            bookId: book.id, taxYear, rulesKnown: rules !== null, formPublished: rules !== null && rules.form !== null, days: yearDays(taxYear), people,
            duties: yearDuties(taxYear, differences, await laterTaxInTx(db, ctx.tenantId, book.id, taxYear)), statements: statements.map(statementRow),
            can: { prepare: prepares && rules !== null, prepareStatement: prepares && rules !== null && rules.form !== null && settledStatement && sofiaDay(now) > yearDays(taxYear).yearEnd },
        };
    });
}

/** The tax withheld in each month of the year after, out of approved runs. */
async function laterTaxInTx(db: Parameters<typeof yearSourceInTx>[0], tenantId: string, bookId: string, taxYear: number): Promise<Array<{ month: string; taxMinor: number }>> {
    const runs = await db.erpPayRun.findMany({
        where: { tenantId, bookId, runStatus: 'APPROVED', withholdingOn: { gte: dayAsDate(`${taxYear + 1}-01-01`), lte: dayAsDate(`${taxYear + 1}-12-31`) } }, orderBy: { withholdingOn: 'asc' }, take: RUNS_MAX + 1,
        select: { withholdingOn: true, totalsJson: true },
    });
    if (runs.length > RUNS_MAX) throw internal('A year holds more pay runs than one settlement reads.');
    const months = new Map<string, number>();
    for (const r of runs) {
        const month = dateAsDay(r.withholdingOn).slice(0, 7);
        months.set(month, (months.get(month) ?? 0) + payTotalsOf(r.totalsJson).totals.incomeTaxMinor);
    }
    return [...months].map(([month, taxMinor]) => ({ month, taxMinor }));
}

/** What payroll knows of one person's year, for whoever fills in the rest. */
export interface YearPersonView {
    readonly employeeId: string;
    readonly name: string | null;
    readonly taxYear: number;
    /** As their document names them; null until payroll records it. */
    readonly statutoryName: string | null;
    readonly employedAtYearEnd: boolean;
    readonly payroll: PayrollYear;
    /** What was typed the last time. */
    readonly lastFacts: YearFacts | null;
    readonly can: { readonly prepare: boolean };
}

export async function getYearPerson(ctx: RequestContext, employeeId: string, input: { readonly bookId: string; readonly taxYear: number }): Promise<YearPersonView> {
    await assertPayrollRead(ctx, 'ErpYearSettlement');
    const taxYear = requireYear(input.taxYear);
    return runInTenantContext(ctx, async (db) => {
        const book = await readPayrollBookInTx(db, ctx, input.bookId, false);
        const subject = isErpRecordId(employeeId) ? (await yearSourceInTx(db, ctx.tenantId, book.id, taxYear, employeeId)).subjects.get(employeeId) : undefined;
        if (!subject) throw notFound('Payroll paid this person nothing in that year.', { reason: 'ERP_YEAR_NOT_PAID' });
        const last = await db.erpYearSettlement.findFirst({ where: { tenantId: ctx.tenantId, bookId: book.id, taxYear, employeeId }, orderBy: { revision: 'desc' }, select: settlementSelect });
        await logEvent(db, ctx, { action: 'ERP_PAY_READ', entityType: 'ErpYearSettlement', entityId: last?.id ?? '-', detailsJson: { category: 'access', event: 'erp_pay_read', bookId: book.id, taxYear, employeeId } });
        return {
            employeeId, name: (await employeeNamesInTx(db, ctx.tenantId, [employeeId])).get(employeeId) ?? null, taxYear, statutoryName: subject.person?.statutoryName ?? null, employedAtYearEnd: subject.employedAtYearEnd,
            payroll: await payrollOfSubjectInTx(db, ctx.tenantId, subject), lastFacts: last === null ? null : settlementContent(last).facts,
            can: { prepare: mayPreparePayroll(ctx) && book.open && yearRulesOf(taxYear) !== null && last?.settlementStatus !== 'PREPARED' && !(await ownEmployeeIdsInTx(db, ctx)).has(employeeId) },
        };
    });
}

export interface YearSettlementView {
    readonly id: string;
    readonly bookId: string;
    readonly employeeId: string;
    readonly name: string | null;
    readonly taxYear: number;
    readonly revision: number;
    readonly status: YearRecordStatus;
    readonly version: number;
    readonly contentHash: string;
    readonly facts: YearFacts;
    /** Everything but the personal identifier. */
    readonly figures: Omit<YearFigures, 'person'>;
    readonly warningCodes: readonly string[];
    readonly acceptedWarnings: readonly string[];
    readonly preparedByName: string | null;
    readonly preparedAt: string;
    readonly decidedByName: string | null;
    readonly decidedAt: string | null;
    readonly discardCode: YearDiscardCode | null;
    /** Payroll or the person's details moved since. */
    readonly outdated: boolean;
    readonly difference: { readonly movedMinor: number; readonly movedOn: string | null; readonly reference: string } | null;
    readonly can: { readonly approve: boolean; readonly discard: boolean; readonly recordDifference: boolean; readonly certificate: boolean };
}

export async function getYearSettlement(ctx: RequestContext, id: string): Promise<YearSettlementView> {
    await assertPayrollRead(ctx, 'ErpYearSettlement', id);
    return runInTenantContext(ctx, async (db) => {
        const row = await readSettlementInTx(db, ctx, id);
        const { facts, figures } = settlementContent(row);
        const { person: _person, ...shown } = figures;
        const subject = (await yearSourceInTx(db, ctx.tenantId, row.bookId, row.taxYear, row.employeeId)).subjects.get(row.employeeId);
        const names = await memberNamesInTx(db, ctx.tenantId, [row.preparedByUserId, row.decidedByUserId]);
        const inForce = (await approvedOfPersonInTx(db, ctx.tenantId, row)).pop()?.id === row.id;
        const outdated = subject?.sourceHash !== row.sourceHash;
        const own = (await ownEmployeeIdsInTx(db, ctx)).has(row.employeeId);
        const recorded = recordedDifference(row);
        const [prepares, approves] = [mayPreparePayroll(ctx), mayApprovePayroll(ctx)];
        const waits = row.settlementStatus === 'PREPARED';
        await recordPayRead(db, ctx, 'ErpYearSettlement', row.id);
        return {
            id: row.id, bookId: row.bookId, employeeId: row.employeeId, name: (await employeeNamesInTx(db, ctx.tenantId, [row.employeeId])).get(row.employeeId) ?? null, taxYear: row.taxYear, revision: row.revision,
            status: row.settlementStatus as YearRecordStatus, version: row.version, contentHash: row.contentHash, facts, figures: shown, warningCodes: row.warningCodes, acceptedWarnings: row.acceptedWarnings,
            preparedByName: names.get(row.preparedByUserId) ?? null, preparedAt: row.preparedAt.toISOString(), decidedByName: row.decidedByUserId === null ? null : (names.get(row.decidedByUserId) ?? null),
            decidedAt: row.decidedAt?.toISOString() ?? null, discardCode: row.discardCode as YearDiscardCode | null, outdated,
            difference: recorded === null ? null : { ...recorded, movedOn: row.differenceOn === null ? null : dateAsDay(row.differenceOn) },
            can: {
                approve: approves && waits && !outdated && !own && row.preparedByUserId !== actorId(ctx), discard: (prepares || approves) && waits && !own,
                recordDifference: prepares && inForce && !own && row.differenceDone === null && hasDifference(row, figures),
                certificate: inForce && !outdated && movedOf(row, figures) !== null && yearRulesOf(row.taxYear)?.form != null,
            },
        };
    });
}

/** The certificate of чл. 45, ал. 1, out of the settlement in force. Every copy taken goes on record. */
export async function getIncomeCertificate(ctx: RequestContext, id: string): Promise<{ readonly fileName: string; readonly bytes: Buffer }> {
    await assertPayrollRead(ctx, 'ErpYearSettlement', id);
    return runInTenantContext(ctx, async (db) => {
        const row = await readSettlementInTx(db, ctx, id);
        if (row.settlementStatus !== 'APPROVED' || row.decidedAt === null) throw new ConflictError('A certificate is made only from an approved settlement.', { reason: 'ERP_YEAR_NOT_APPROVED' });
        assertFormPublished(row.taxYear);
        if ((await approvedOfPersonInTx(db, ctx.tenantId, row)).pop()?.id !== row.id) throw new ConflictError('A newer settlement replaced this one. Take the certificate from it.', { reason: 'ERP_YEAR_REPLACED' });
        const subject = (await yearSourceInTx(db, ctx.tenantId, row.bookId, row.taxYear, row.employeeId)).subjects.get(row.employeeId);
        if (subject?.sourceHash !== row.sourceHash) throw new ConflictError('Payroll or this person\'s details changed after the settlement was approved. Prepare a new one and take the certificate from it.', { reason: 'ERP_YEAR_SETTLEMENT_OUTDATED' });
        const { figures } = settlementContent(row);
        const movedMinor = movedOf(row, figures);
        if (movedMinor === null) throw new ConflictError('Record first what became of the difference: the certificate states it.', { reason: 'ERP_YEAR_DIFFERENCE_NOT_RECORDED' });
        const bytes = await renderIncomeCertificate({ taxYear: row.taxYear, figures, movedMinor, contentHash: row.contentHash, approvedAt: row.decidedAt, rehearsal: await isErpRehearsalInTx(db, ctx.tenantId) });
        await recordPayRead(db, ctx, 'ErpYearSettlement', row.id);
        return { fileName: `income-certificate-${row.taxYear}-${row.id}.pdf`, bytes };
    });
}

export interface YearStatementPersonRow {
    readonly employeeId: string;
    readonly name: string;
    readonly code: StatementCode;
    readonly mainEmployer: boolean;
    readonly incomeMinor: number;
    readonly contributionsMinor: number;
    readonly taxMinor: number;
    readonly differenceMinor: number | null;
    readonly movedMinor: number;
}
export interface YearStatementView extends YearStatementRow {
    readonly bookId: string;
    readonly taxYear: number;
    readonly version: number;
    readonly contentHash: string;
    readonly warningCodes: readonly string[];
    readonly acceptedWarnings: readonly string[];
    readonly preparedByName: string | null;
    readonly decidedByName: string | null;
    readonly people: readonly YearStatementPersonRow[];
    readonly totals: ReturnType<typeof statementTotals>;
    readonly files: readonly OfficialFileView[];
    readonly can: { readonly approve: boolean; readonly discard: boolean; readonly writeFile: boolean; readonly recordResult: boolean };
}

export async function getYearStatement(ctx: RequestContext, id: string): Promise<YearStatementView> {
    await assertPayrollRead(ctx, 'ErpYearStatement', id);
    return runInTenantContext(ctx, async (db) => {
        const row = await readStatementInTx(db, ctx, id);
        const rows = statementContent(row);
        const names = await memberNamesInTx(db, ctx.tenantId, [row.preparedByUserId, row.decidedByUserId]);
        const files = await officialFilesInTx(db, ctx.tenantId, 'YEAR_STATEMENT', row.id);
        const [prepares, approves] = [mayPreparePayroll(ctx), mayApprovePayroll(ctx)];
        const waits = row.statementStatus === 'PREPARED';
        await recordPayRead(db, ctx, 'ErpYearStatement', row.id);
        return {
            ...statementRow(row), bookId: row.bookId, taxYear: row.taxYear, version: row.version, contentHash: row.contentHash, warningCodes: row.warningCodes, acceptedWarnings: row.acceptedWarnings,
            preparedByName: names.get(row.preparedByUserId) ?? null, decidedByName: row.decidedByUserId === null ? null : (names.get(row.decidedByUserId) ?? null),
            people: rows.map(({ employeeId, code, stated }) => ({
                employeeId, code, name: [stated.person.firstName, stated.person.middleName, stated.person.familyName].filter(Boolean).join(' '), mainEmployer: stated.mainEmployer, incomeMinor: stated.incomes[0].taxableMinor,
                contributionsMinor: stated.incomes[0].contributionsMinor, taxMinor: stated.incomes[0].taxMinor, differenceMinor: stated.settled?.differenceMinor ?? null, movedMinor: stated.movedMinor,
            })),
            totals: statementTotals(rows.filter((r) => r.code !== 8).map((r) => r.stated)), files,
            can: {
                approve: approves && waits && row.preparedByUserId !== actorId(ctx), discard: (prepares || approves) && waits, writeFile: prepares && row.statementStatus === 'APPROVED',
                recordResult: prepares && row.statementStatus === 'APPROVED' && row.statementResult === null && files.length > 0,
            },
        };
    });
}
