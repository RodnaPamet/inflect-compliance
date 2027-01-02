/**
 * The yearly statement of pay and tax to НАП (ЗДДФЛ чл. 73, ал. 6; Inflect
 * Business P32.3): made of every approved settlement of the year, approved by
 * a second person, written as НАП's own file, and answered once.
 *
 * It is made only when everybody payroll paid that year is settled and nothing
 * moved since, and only when its sums are payroll's own. A later filing holds
 * only whoever changed against what НАП accepted. Nothing is sent.
 */
import type { Prisma } from '@prisma/client';
import type { PrismaTx } from '@/lib/db-context';
import { runInTenantContext, runInTenantReadContext } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { canonicalJson } from '@/lib/canonical-json';
import { badRequest, ConflictError, internal, notFound } from '@/lib/errors/types';
import { dateAsDay, dayAsDate } from '@/lib/erp/books';
import { YEAR_DISCARD_CODES, type StatementBlocker, type StatementWarning, type YearDiscardCode, type YearRecordStatus } from '@/lib/erp/hr/year-end/contract';
import { yearDays } from '@/lib/erp/hr/year-end/rules';
import { acceptedPeople, movedFits, planStatement, STATEMENT_FILE_NAME, statedOf, statementTotals, writeYearStatement, type StatementFiler, type StatementPerson, type StatementRow } from '@/lib/erp/hr/year-end/statement';
import { isEmployerId } from '@/lib/erp/hr/year-end/settle';
import { assertErpEffectsOpenInTx } from '../../cutover/authority';
import { assertErpCommandId, erpFingerprint, erpStaleVersion, isErpRecordId } from '../../policy';
import { sofiaDay } from '../../tax-support';
import { employerDetailInTx } from '../declarations/details';
import { keepOfficialFileInTx, missingForFile, type OfficialFileView } from '../official-files';
import { holdsHrKey, refuseHr } from '../policy';
import { assertPayrollApprove, assertPayrollPrepare, lockPayrollInTx } from '../payroll/gate';
import { PAY_RUN_PEOPLE_MAX } from '../payroll/inputs';
import { PAY_RUN_TX } from '../payroll/runs';
import { invalidField, readPayrollBookInTx, requireOneOf, requireReference } from '../payroll/setup';
import { actorId, employeeNamesInTx, requireDay } from '../records';
import { assertFormPublished, asYearRefusal, requireAccepted, requireYear, storedJson, wrongContent, yearAltered, yearDigest, yearSourceChanged, yearStep } from './guards';
import { auditYear, movedOf, settlementContent, settlementSelect, type ApproveYearInput, type SettlementRow } from './settlements';
import { yearSourceInTx, type YearSource } from './sources';

/** A year is filed again a few times, never this often. */
export const YEAR_STATEMENTS_MAX = 60;
const WRITER = 'nap-736/1';
export const STATEMENT_RESULTS = ['ACCEPTED', 'REFUSED'] as const;
export type StatementResult = (typeof STATEMENT_RESULTS)[number];

export const statementSelect = {
    id: true, bookId: true, taxYear: true, sequence: true, statementStatus: true, statementRows: true, peopleCount: true, contentHash: true, warningCodes: true, acceptedWarnings: true, preparedByUserId: true,
    preparedAt: true, decidedByUserId: true, decidedAt: true, discardCode: true, statementResult: true, resultReference: true, resultOn: true, resultByUserId: true, commandHash: true, version: true,
} satisfies Prisma.ErpYearStatementSelect;
export type StatementRecord = Prisma.ErpYearStatementGetPayload<{ select: typeof statementSelect }>;

export async function readStatementInTx(db: PrismaTx, ctx: RequestContext, id: string): Promise<StatementRecord> {
    const row = isErpRecordId(id) ? await db.erpYearStatement.findFirst({ where: { id, tenantId: ctx.tenantId }, select: statementSelect }) : null;
    if (!row) throw notFound('Statement not found.', { reason: 'ERP_HR_NOT_FOUND' });
    return row;
}
const hashOf = (taxYear: number, rows: readonly StatementRow[]) => yearDigest('statement', { taxYear, rows });
export function statementContent(row: Pick<StatementRecord, 'statementRows' | 'contentHash' | 'taxYear'>): StatementRow[] {
    const rows = storedJson<StatementRow[]>(row.statementRows);
    if (hashOf(row.taxYear, rows) !== row.contentHash) throw yearAltered();
    return rows;
}

export interface StatementReceipt {
    readonly id: string;
    readonly sequence: number;
    readonly status: YearRecordStatus;
    readonly version: number;
    readonly contentHash: string;
    readonly warningCodes: readonly string[];
    readonly replayed: boolean;
}
const receipt = (r: StatementRecord, replayed = false): StatementReceipt =>
    ({ id: r.id, sequence: r.sequence, status: r.statementStatus as YearRecordStatus, version: r.version, contentHash: r.contentHash, warningCodes: r.warningCodes, replayed });
const named = (r: StatementRecord) => ({ bookId: r.bookId, taxYear: r.taxYear, sequence: r.sequence });

/** Each person's settlement in force, by person: the newest approved one. */
export async function settlementsInForceInTx(db: PrismaTx, tenantId: string, bookId: string, taxYear: number): Promise<Map<string, SettlementRow>> {
    const rows = await db.erpYearSettlement.findMany({
        where: { tenantId, bookId, taxYear, settlementStatus: 'APPROVED' }, distinct: ['employeeId'], orderBy: [{ employeeId: 'asc' }, { revision: 'desc' }], take: PAY_RUN_PEOPLE_MAX * 2 + 1, select: settlementSelect,
    });
    if (rows.length > PAY_RUN_PEOPLE_MAX * 2) throw internal('A year holds more people than one statement reads.');
    return new Map(rows.map((r) => [r.employeeId, r]));
}

export interface StatementGap { readonly code: StatementBlocker; readonly employeeId: string; readonly name: string | null }

/** What the statement would hold now: everybody paid, as their settlement in force states them. */
async function wantedInTx(db: PrismaTx, tenantId: string, source: YearSource): Promise<{ readonly wanted: Map<string, StatementPerson>; readonly gaps: StatementGap[] }> {
    const settled = await settlementsInForceInTx(db, tenantId, source.bookId, source.taxYear);
    const wanted = new Map<string, StatementPerson>();
    const gaps: Array<Omit<StatementGap, 'name'>> = [];
    for (const [employeeId, subject] of source.subjects) {
        const row = settled.get(employeeId);
        if (!row) { gaps.push({ code: 'NOT_SETTLED', employeeId }); continue; }
        if (row.sourceHash !== subject.sourceHash) { gaps.push({ code: 'SETTLEMENT_OUTDATED', employeeId }); continue; }
        const { figures } = settlementContent(row);
        const moved = movedOf(row, figures);
        if (moved === null) { gaps.push({ code: 'DIFFERENCE_NOT_RECORDED', employeeId }); continue; }
        const stated = statedOf(figures, moved);
        if (movedFits(stated)) wanted.set(employeeId, stated);
        else gaps.push({ code: 'MOVED_BEYOND_DIFFERENCE', employeeId });
    }
    const names = await employeeNamesInTx(db, tenantId, gaps.map((g) => g.employeeId));
    return { wanted, gaps: gaps.map((g) => ({ ...g, name: names.get(g.employeeId) ?? null })) };
}

/** What НАП accepted, out of every filing it did not refuse, oldest first. */
async function heldInTx(db: PrismaTx, tenantId: string, bookId: string, taxYear: number): Promise<Map<string, StatementPerson>> {
    const rows = await db.erpYearStatement.findMany({ where: { tenantId, bookId, taxYear, statementStatus: 'APPROVED', statementResult: 'ACCEPTED' }, orderBy: { sequence: 'asc' }, take: YEAR_STATEMENTS_MAX + 1, select: statementSelect });
    if (rows.length > YEAR_STATEMENTS_MAX) throw internal('A year holds more statements than are read at once.');
    return acceptedPeople(rows.map(statementContent));
}

/** The rows to file now, or a refusal that says what is missing. `again`: somebody's entry is deleted here and stated anew by the next filing. */
async function planInTx(db: PrismaTx, ctx: RequestContext, bookId: string, taxYear: number): Promise<{ readonly rows: StatementRow[]; readonly again: boolean }> {
    const source = await yearSourceInTx(db, ctx.tenantId, bookId, taxYear);
    const { wanted, gaps } = await wantedInTx(db, ctx.tenantId, source);
    if (gaps.length > 0) throw new ConflictError('Some people\'s years are not ready for the statement.', { reason: 'ERP_YEAR_STATEMENT_BLOCKED', gaps: gaps.slice(0, 200), count: gaps.length });
    // Sick pay taken out of the taxed income is the one amount a settlement may change; tax and contributions are payroll's own.
    const sums = statementTotals(wanted.values());
    if (sums.taxMinor !== source.payroll.incomeTaxMinor || sums.contributionsMinor !== source.payroll.contributionsMinor) {
        throw new ConflictError('The sums of the statement are not those of the approved pay runs. Nothing is made from it.', { reason: 'ERP_YEAR_TOTALS_DIFFER' });
    }
    const rows = planStatement(wanted, await heldInTx(db, ctx.tenantId, bookId, taxYear));
    return { rows, again: rows.some((r) => r.code === 8 && wanted.has(r.employeeId)) };
}

export interface PrepareStatementInput { readonly bookId: string; readonly taxYear: number; readonly commandId: string }

export async function prepareYearStatement(ctx: RequestContext, input: PrepareStatementInput, now = new Date()): Promise<StatementReceipt> {
    await assertPayrollPrepare(ctx, 'ErpYearStatement');
    const taxYear = requireYear(input.taxYear);
    assertFormPublished(taxYear);
    const commandId = assertErpCommandId(input.commandId);
    const commandHash = erpFingerprint({ bookId: input.bookId, taxYear, by: ctx.userId });
    return asYearRefusal(() => runInTenantContext(ctx, async (db) => {
        const book = await readPayrollBookInTx(db, ctx, input.bookId, true);
        await lockPayrollInTx(db, ctx.tenantId, book.id);
        const before = await db.erpYearStatement.findFirst({ where: { tenantId: ctx.tenantId, commandId }, select: statementSelect });
        if (before) {
            if (before.commandHash !== commandHash) throw new ConflictError('This command id was used for something else.', { reason: 'ERP_COMMAND_REUSED' });
            return receipt(before, true);
        }
        const last = await db.erpYearStatement.findFirst({ where: { tenantId: ctx.tenantId, bookId: book.id, taxYear }, orderBy: { sequence: 'desc' }, select: { id: true, sequence: true, statementStatus: true, statementResult: true } });
        if (last && last.statementStatus !== 'DISCARDED' && last.statementResult === null) {
            throw new ConflictError('A statement of that year waits for a decision or for НАП\'s answer. Finish it first.', { reason: 'ERP_YEAR_STATEMENT_OPEN', statementId: last.id });
        }
        const today = sofiaDay(now);
        const days = yearDays(taxYear);
        if (today <= days.yearEnd) throw new ConflictError('The statement is made after the year ends.', { reason: 'ERP_YEAR_NOT_OVER' });
        const { rows, again } = await planInTx(db, ctx, book.id, taxYear);
        if (rows.length === 0) throw new ConflictError('НАП accepted everything of this year already. There is nothing to file.', { reason: 'ERP_YEAR_STATEMENT_NOTHING_NEW' });
        const warnings: StatementWarning[] = ['FORM_NOT_CONFIRMED', ...(again ? ['SECOND_FILING_NEEDED' as const] : []), ...(today > days.correctBy ? ['AFTER_30_SEPTEMBER' as const] : today > days.statementBy ? ['AFTER_28_FEBRUARY' as const] : [])];
        const row = await db.erpYearStatement.create({
            data: {
                tenantId: ctx.tenantId, bookId: book.id, taxYear, sequence: (last?.sequence ?? 0) + 1, statementStatus: 'PREPARED', statementRows: canonicalJson(rows), peopleCount: rows.length,
                contentHash: hashOf(taxYear, rows), warningCodes: [...warnings].sort(), acceptedWarnings: [], preparedByUserId: actorId(ctx), preparedAt: now, commandId, commandHash,
            },
            select: statementSelect,
        });
        await auditYear(db, ctx, 'ErpYearStatement', 'PREPARED', row.id, named(row));
        return receipt(row);
    }, PAY_RUN_TX));
}

async function lockedInTx(db: PrismaTx, ctx: RequestContext, id: string, expectedVersion: number, inEffect: (r: StatementRecord) => boolean) {
    await lockPayrollInTx(db, ctx.tenantId, (await readStatementInTx(db, ctx, id)).bookId);
    const row = await readStatementInTx(db, ctx, id);
    if (row.version === expectedVersion + 1 && inEffect(row)) return { row, replayed: true };
    if (row.version !== expectedVersion) throw erpStaleVersion('statement', receipt(row));
    return { row, replayed: false };
}
const moveInTx = (db: PrismaTx, row: StatementRecord, tenantId: string, data: Prisma.ErpYearStatementUncheckedUpdateInput): Promise<StatementRecord> =>
    db.erpYearStatement.update({ where: { id: row.id, tenantId, version: row.version }, data: { ...data, version: row.version + 1 }, select: statementSelect });

export async function approveYearStatement(ctx: RequestContext, id: string, input: ApproveYearInput, now = new Date()): Promise<StatementReceipt> {
    await assertPayrollApprove(ctx, 'ErpYearStatement', id);
    const peek = await runInTenantReadContext(ctx, (db) => readStatementInTx(db, ctx, id));
    if (peek.preparedByUserId === ctx.userId) await refuseHr(ctx, 'ErpYearStatement', id, 'ERP_YEAR_SAME_PERSON');
    return asYearRefusal(() => runInTenantContext(ctx, async (db) => {
        const { row, replayed } = await lockedInTx(db, ctx, id, input.expectedVersion, (r) => r.statementStatus === 'APPROVED' && r.decidedByUserId === ctx.userId && r.contentHash === input.contentHash);
        if (replayed) return receipt(row, true);
        if (row.statementStatus !== 'PREPARED') throw yearStep();
        if (row.contentHash !== input.contentHash) throw wrongContent();
        statementContent(row);
        const acceptedWarnings = requireAccepted(input.acceptedWarnings, row.warningCodes);
        if (hashOf(row.taxYear, (await planInTx(db, ctx, row.bookId, row.taxYear)).rows) !== row.contentHash) throw yearSourceChanged();
        await assertErpEffectsOpenInTx(db, ctx, { bookId: row.bookId, domain: 'PAYROLL', act: 'ISSUE' });
        const done = await moveInTx(db, row, ctx.tenantId, { statementStatus: 'APPROVED', decidedByUserId: actorId(ctx), decidedAt: now, acceptedWarnings });
        await auditYear(db, ctx, 'ErpYearStatement', 'APPROVED', id, named(row));
        return receipt(done);
    }, PAY_RUN_TX));
}

/** Put a prepared statement aside. An approved one may have been filed: its answer is recorded instead. */
export async function discardYearStatement(ctx: RequestContext, id: string, input: { readonly expectedVersion: number; readonly discardCode: YearDiscardCode }, now = new Date()): Promise<StatementReceipt> {
    await (holdsHrKey(ctx, 'payroll_approve') ? assertPayrollApprove : assertPayrollPrepare)(ctx, 'ErpYearStatement', id);
    const discardCode = requireOneOf(input.discardCode, YEAR_DISCARD_CODES, 'discardCode');
    return asYearRefusal(() => runInTenantContext(ctx, async (db) => {
        const { row, replayed } = await lockedInTx(db, ctx, id, input.expectedVersion, (r) => r.statementStatus === 'DISCARDED' && r.decidedByUserId === ctx.userId && r.discardCode === discardCode);
        if (replayed) return receipt(row, true);
        if (row.statementStatus !== 'PREPARED') throw yearStep();
        const done = await moveInTx(db, row, ctx.tenantId, { statementStatus: 'DISCARDED', decidedByUserId: actorId(ctx), decidedAt: now, discardCode });
        await auditYear(db, ctx, 'ErpYearStatement', 'DISCARDED', id, { ...named(row), discardCode });
        return receipt(done);
    }));
}

export interface StatementResultInput {
    readonly expectedVersion: number;
    readonly result: StatementResult;
    /** НАП's incoming number, or where its refusal is kept. */
    readonly reference: string;
    readonly resultOn: string;
}

/** What НАП answered to the whole file. Recorded once; a refused file changes nothing it holds. */
export async function recordStatementResult(ctx: RequestContext, id: string, input: StatementResultInput, now = new Date()): Promise<StatementReceipt> {
    await assertPayrollPrepare(ctx, 'ErpYearStatement', id);
    const result = requireOneOf(input.result, STATEMENT_RESULTS, 'result');
    const reference = requireReference(input.reference, 'reference');
    const resultOn = requireDay(input.resultOn, 'resultOn');
    return asYearRefusal(() => runInTenantContext(ctx, async (db) => {
        const { row, replayed } = await lockedInTx(db, ctx, id, input.expectedVersion, (r) =>
            r.resultByUserId === ctx.userId && r.statementResult === result && r.resultReference === reference && r.resultOn !== null && dateAsDay(r.resultOn) === resultOn);
        if (replayed) return receipt(row, true);
        if (row.statementStatus !== 'APPROVED' || row.statementResult !== null) throw yearStep();
        if (resultOn < sofiaDay(row.decidedAt!) || resultOn > sofiaDay(now)) throw badRequest('НАП answers after the statement was approved, and not on a day to come.', invalidField('resultOn'));
        // An answer is to a file, so there is one.
        const files = await db.erpOfficialFile.count({ where: { tenantId: ctx.tenantId, fileSubject: 'YEAR_STATEMENT', subjectId: row.id } });
        if (files === 0) throw new ConflictError('No file was written from this statement, so НАП has nothing to answer.', { reason: 'ERP_YEAR_STATEMENT_NOT_WRITTEN' });
        const done = await moveInTx(db, row, ctx.tenantId, { statementResult: result, resultReference: reference, resultOn: dayAsDate(resultOn), resultByUserId: actorId(ctx) });
        await auditYear(db, ctx, 'ErpYearStatement', 'ANSWERED', id, { ...named(row), result });
        return receipt(done);
    }));
}

/** НАП's own file of an approved statement. The same statement gives the same bytes again. */
export async function writeStatementFile(ctx: RequestContext, id: string): Promise<OfficialFileView> {
    await assertPayrollPrepare(ctx, 'ErpYearStatement', id);
    return runInTenantContext(ctx, async (db) => {
        const row = await readStatementInTx(db, ctx, id);
        if (row.statementStatus !== 'APPROVED') throw new ConflictError('A file is written only from an approved statement.', { reason: 'ERP_YEAR_NOT_APPROVED' });
        assertFormPublished(row.taxYear);
        const rows = statementContent(row);
        const book = await db.erpBook.findFirstOrThrow({ where: { id: row.bookId, tenantId: ctx.tenantId }, select: { taxpayerId: true, entityLabel: true } });
        if (!isEmployerId(book.taxpayerId)) throw missingForFile(['taxpayerId']);
        const { filing } = await employerDetailInTx(db, ctx.tenantId, row.bookId);
        const r = filing?.representative;
        const filer: StatementFiler = {
            employerId: book.taxpayerId, name: book.entityLabel, phone: filing?.phone || null, email: filing?.email || null,
            representative: r ? [r.firstName, r.middleName, r.familyName].filter(Boolean).join(' ') || null : null,
        };
        return keepOfficialFileInTx(db, ctx, {
            bookId: row.bookId, subject: 'YEAR_STATEMENT', subjectId: row.id, layout: 'NAP_ART_73_6', writerCode: WRITER, name: STATEMENT_FILE_NAME, content: { statement: row.contentHash, filer },
            write: () => ({ xml: writeYearStatement(row.taxYear, filer, rows) }),
        });
    }, PAY_RUN_TX);
}
