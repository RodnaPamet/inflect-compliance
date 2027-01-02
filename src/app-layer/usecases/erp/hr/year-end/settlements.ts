/**
 * One person's year: prepared from approved payslips and typed papers by one
 * person, approved by another, and never changed after (Inflect Business
 * P32.3; ЗДДФЛ чл. 49).
 *
 * It moves no money. What has to be withheld, given back and declared is
 * stated, and what really was is recorded once, because the certificate and
 * the yearly statement say it as a fact.
 */
import type { Prisma } from '@prisma/client';
import type { PrismaTx } from '@/lib/db-context';
import { runInTenantContext, runInTenantReadContext } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { logEvent } from '@/app-layer/events/audit';
import { canonicalJson } from '@/lib/canonical-json';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { dateAsDay, dayAsDate } from '@/lib/erp/books';
import { YEAR_DISCARD_CODES, type YearDiscardCode, type YearFacts, type YearFigures, type YearFinding, type YearRecordStatus } from '@/lib/erp/hr/year-end/contract';
import { yearDays } from '@/lib/erp/hr/year-end/rules';
import { settleYear, type Settlement } from '@/lib/erp/hr/year-end/settle';
import { assertErpEffectsOpenInTx } from '../../cutover/authority';
import { assertErpCommandId, erpStaleVersion, isErpRecordId } from '../../policy';
import { sofiaDay } from '../../tax-support';
import { ownEmployeeIdsInTx } from '../own';
import { holdsHrKey, refuseHr } from '../policy';
import { assertPayrollApprove, assertPayrollPrepare, lockPayrollInTx } from '../payroll/gate';
import { PAY_RUN_TX } from '../payroll/runs';
import { invalidField, readPayrollBookInTx, requireOneOf, requireReference } from '../payroll/setup';
import { actorId, requireDay } from '../records';
import { cleanFacts } from './facts';
import { asYearRefusal, requireAccepted, requireYear, rulesOrRefuse, storedJson, wrongContent, yearAltered, yearDigest, yearSourceChanged, yearStep } from './guards';
import { payrollOfSubjectInTx, yearSourceInTx, type YearSource, type YearSubject } from './sources';

/** More corrections of one person's year than anybody makes. */
export const YEAR_REVISIONS_MAX = 40;

export const settlementSelect = {
    id: true, bookId: true, employeeId: true, taxYear: true, revision: true, settlementStatus: true, mainEmployer: true, yearFacts: true, yearFigures: true, sourceHash: true, contentHash: true, rulesCode: true,
    warningCodes: true, acceptedWarnings: true, preparedByUserId: true, preparedAt: true, decidedByUserId: true, decidedAt: true, discardCode: true, differenceDone: true, differenceOn: true, differenceEvidence: true,
    differenceByUserId: true, commandHash: true, version: true,
} satisfies Prisma.ErpYearSettlementSelect;
export type SettlementRow = Prisma.ErpYearSettlementGetPayload<{ select: typeof settlementSelect }>;

/** What was really withheld (above zero) or given back (below), and where that is shown. */
export interface RecordedDifference { readonly movedMinor: number; readonly reference: string }

export async function readSettlementInTx(db: PrismaTx, ctx: RequestContext, id: string): Promise<SettlementRow> {
    const row = isErpRecordId(id) ? await db.erpYearSettlement.findFirst({ where: { id, tenantId: ctx.tenantId }, select: settlementSelect }) : null;
    if (!row) throw notFound('Settlement not found.', { reason: 'ERP_HR_NOT_FOUND' });
    return row;
}

/** What it says, and a refusal when the stored text is not what was prepared. */
export function settlementContent(row: Pick<SettlementRow, 'yearFacts' | 'yearFigures' | 'contentHash' | 'rulesCode'>): { readonly facts: YearFacts; readonly figures: YearFigures } {
    const content = { facts: storedJson<YearFacts>(row.yearFacts), figures: storedJson<YearFigures>(row.yearFigures) };
    if (yearDigest('settlement', { ...content, rules: row.rulesCode }) !== row.contentHash) throw yearAltered();
    return content;
}
export const recordedDifference = (row: Pick<SettlementRow, 'differenceEvidence'>): RecordedDifference | null => (row.differenceEvidence === null ? null : storedJson<RecordedDifference>(row.differenceEvidence));
/** Money of this year moved, or has to. An earlier settlement may have moved some though this one finds no difference. */
export const hasDifference = (row: Pick<SettlementRow, 'warningCodes'>, figures: YearFigures): boolean => (figures.settled?.differenceMinor ?? 0) !== 0 || row.warningCodes.includes('DIFFERENCE_ALREADY_SETTLED');
/** Nothing to withhold or give back, or somebody recorded what was. Null while that is not known. */
export function movedOf(row: SettlementRow, figures: YearFigures): number | null {
    if (row.differenceDone === null && !hasDifference(row, figures)) return 0;
    return recordedDifference(row)?.movedMinor ?? null;
}

/** What a write answers: where the settlement stands, never a figure. */
export interface SettlementReceipt {
    readonly id: string;
    readonly revision: number;
    readonly status: YearRecordStatus;
    readonly version: number;
    readonly contentHash: string;
    readonly warningCodes: readonly string[];
    readonly replayed: boolean;
}
const receipt = (r: SettlementRow, replayed = false): SettlementReceipt =>
    ({ id: r.id, revision: r.revision, status: r.settlementStatus as YearRecordStatus, version: r.version, contentHash: r.contentHash, warningCodes: r.warningCodes, replayed });

/** The approved settlements of one person's year, oldest first. The last is in force. */
export const approvedOfPersonInTx = (db: PrismaTx, tenantId: string, m: Pick<SettlementRow, 'bookId' | 'taxYear' | 'employeeId'>): Promise<SettlementRow[]> =>
    db.erpYearSettlement.findMany({ where: { tenantId, bookId: m.bookId, taxYear: m.taxYear, employeeId: m.employeeId, settlementStatus: 'APPROVED' }, orderBy: { revision: 'asc' }, take: YEAR_REVISIONS_MAX, select: settlementSelect });

/** The papers state what became of an approved difference, so it is said before a newer settlement takes that one's place. */
function assertMoneyRecorded(approved: readonly SettlementRow[]): void {
    const last = approved.at(-1);
    if (last && movedOf(last, settlementContent(last).figures) === null) {
        throw new ConflictError('Record first what became of the difference of the approved settlement. A new one is prepared after that.', { reason: 'ERP_YEAR_DIFFERENCE_OPEN', settlementId: last.id });
    }
}

async function settleInTx(db: PrismaTx, ctx: RequestContext, source: YearSource, subject: YearSubject, facts: YearFacts, today: string): Promise<Settlement> {
    const before = await approvedOfPersonInTx(db, ctx.tenantId, { bookId: source.bookId, taxYear: source.taxYear, employeeId: subject.employeeId });
    assertMoneyRecorded(before);
    return settleYear({
        rules: rulesOrRefuse(source.taxYear), today, facts, payroll: await payrollOfSubjectInTx(db, ctx.tenantId, subject), employer: source.employer, person: subject.person,
        employedAtYearEnd: subject.employedAtYearEnd, runs: subject.runs, settledBefore: before.some((r) => r.differenceDone === true),
    });
}

/** Who did what to which year. Never whose it is beyond an id, and never how much. */
export async function auditYear(db: PrismaTx, ctx: RequestContext, entityType: 'ErpYearSettlement' | 'ErpYearStatement', verb: string, id: string, facts: Record<string, string | number | boolean | null>): Promise<void> {
    const name = entityType === 'ErpYearSettlement' ? 'SETTLEMENT' : 'STATEMENT';
    await logEvent(db, ctx, { action: `ERP_YEAR_${name}_${verb}`, entityType, entityId: id, detailsJson: { category: 'custom', event: `erp_year_${name.toLowerCase()}_${verb.toLowerCase()}`, ...facts } });
}
const named = (r: SettlementRow) => ({ bookId: r.bookId, taxYear: r.taxYear, revision: r.revision });

/** Nobody settles, approves or records their own year. Asked before the write, so the refusal stays on record. */
async function assertNotOwnYear(ctx: RequestContext, employeeId: string, entityId: string): Promise<void> {
    if ((await runInTenantReadContext(ctx, (db) => ownEmployeeIdsInTx(db, ctx))).has(employeeId)) await refuseHr(ctx, 'ErpYearSettlement', entityId, 'ERP_HR_OWN_RECORD');
}

export interface PrepareSettlementInput {
    readonly bookId: string;
    readonly taxYear: number;
    readonly employeeId: string;
    readonly facts: YearFacts;
    readonly commandId: string;
}
const nobodyPaid = () => notFound('Payroll paid this person nothing in that year.', { reason: 'ERP_YEAR_NOT_PAID' });
const blocked = (findings: readonly YearFinding[]) => new ConflictError('This year cannot be settled yet. Put right what is listed first.', { reason: 'ERP_YEAR_BLOCKED', findings: [...findings] });

export async function prepareYearSettlement(ctx: RequestContext, input: PrepareSettlementInput, now = new Date()): Promise<SettlementReceipt> {
    await assertPayrollPrepare(ctx, 'ErpYearSettlement');
    const taxYear = requireYear(input.taxYear);
    const commandId = assertErpCommandId(input.commandId);
    if (!isErpRecordId(input.employeeId)) throw nobodyPaid();
    await assertNotOwnYear(ctx, input.employeeId, '-');
    const rules = rulesOrRefuse(taxYear);
    const facts = cleanFacts(input.facts);
    // Keyed: the facts are somebody's family and health.
    const commandHash = yearDigest('settlement', { command: { bookId: input.bookId, taxYear, employeeId: input.employeeId, facts, by: ctx.userId } });
    return asYearRefusal(() => runInTenantContext(ctx, async (db) => {
        const book = await readPayrollBookInTx(db, ctx, input.bookId, true);
        await lockPayrollInTx(db, ctx.tenantId, book.id);
        const before = await db.erpYearSettlement.findFirst({ where: { tenantId: ctx.tenantId, commandId }, select: settlementSelect });
        if (before) {
            if (before.commandHash !== commandHash) throw new ConflictError('This command id was used for something else.', { reason: 'ERP_COMMAND_REUSED' });
            return receipt(before, true);
        }
        const source = await yearSourceInTx(db, ctx.tenantId, book.id, taxYear, input.employeeId);
        const subject = source.subjects.get(input.employeeId);
        if (!subject) throw nobodyPaid();
        const last = await db.erpYearSettlement.findFirst({
            where: { tenantId: ctx.tenantId, bookId: book.id, taxYear, employeeId: input.employeeId }, orderBy: { revision: 'desc' }, select: { id: true, revision: true, settlementStatus: true },
        });
        if (last?.settlementStatus === 'PREPARED') throw new ConflictError('This person\'s year is already prepared and waits for a decision.', { reason: 'ERP_YEAR_SETTLEMENT_OPEN', settlementId: last.id });
        const { findings, figures } = await settleInTx(db, ctx, source, subject, facts, sofiaDay(now));
        if (figures === null) throw blocked(findings);
        // Only the id comes back: the audit row of a write holds what it returned, and a warning says what sort of relief or sick pay somebody has.
        const { id } = await db.erpYearSettlement.create({
            data: {
                tenantId: ctx.tenantId, bookId: book.id, employeeId: input.employeeId, taxYear, revision: (last?.revision ?? 0) + 1, settlementStatus: 'PREPARED', mainEmployer: facts.mainEmployer,
                yearFacts: canonicalJson(facts), yearFigures: canonicalJson(figures), sourceHash: subject.sourceHash, contentHash: yearDigest('settlement', { facts, figures, rules: rules.code }), rulesCode: rules.code,
                warningCodes: [...new Set(findings.map((f) => f.code))].sort(), acceptedWarnings: [], preparedByUserId: actorId(ctx), preparedAt: now, commandId, commandHash,
            },
            select: { id: true },
        });
        const row = await readSettlementInTx(db, ctx, id);
        await auditYear(db, ctx, 'ErpYearSettlement', 'PREPARED', row.id, { ...named(row), mainEmployer: row.mainEmployer });
        return receipt(row);
    }, PAY_RUN_TX));
}

/** The settlement under its payroll's lock, at the version the caller read, or as this very act by them left it. */
async function lockedInTx(db: PrismaTx, ctx: RequestContext, id: string, expectedVersion: number, inEffect: (r: SettlementRow) => boolean) {
    await lockPayrollInTx(db, ctx.tenantId, (await readSettlementInTx(db, ctx, id)).bookId);
    const row = await readSettlementInTx(db, ctx, id);
    if (row.version === expectedVersion + 1 && inEffect(row)) return { row, replayed: true };
    if (row.version !== expectedVersion) throw erpStaleVersion('settlement', receipt(row));
    return { row, replayed: false };
}
async function moveInTx(db: PrismaTx, ctx: RequestContext, row: SettlementRow, data: Prisma.ErpYearSettlementUncheckedUpdateInput): Promise<SettlementRow> {
    await db.erpYearSettlement.update({ where: { id: row.id, tenantId: ctx.tenantId, version: row.version }, data: { ...data, version: row.version + 1 }, select: { id: true } });
    return readSettlementInTx(db, ctx, row.id);
}

export interface ApproveYearInput {
    readonly expectedVersion: number;
    /** The hash of the content the approver was shown. */
    readonly contentHash: string;
    readonly acceptedWarnings: readonly string[];
}

export async function approveYearSettlement(ctx: RequestContext, id: string, input: ApproveYearInput, now = new Date()): Promise<SettlementReceipt> {
    await assertPayrollApprove(ctx, 'ErpYearSettlement', id);
    const peek = await runInTenantReadContext(ctx, (db) => readSettlementInTx(db, ctx, id));
    if (peek.preparedByUserId === ctx.userId) await refuseHr(ctx, 'ErpYearSettlement', id, 'ERP_YEAR_SAME_PERSON');
    await assertNotOwnYear(ctx, peek.employeeId, id);
    return asYearRefusal(() => runInTenantContext(ctx, async (db) => {
        const { row, replayed } = await lockedInTx(db, ctx, id, input.expectedVersion, (r) => r.settlementStatus === 'APPROVED' && r.decidedByUserId === ctx.userId && r.contentHash === input.contentHash);
        if (replayed) return receipt(row, true);
        if (row.settlementStatus !== 'PREPARED') throw yearStep();
        if (row.contentHash !== input.contentHash) throw wrongContent();
        const { facts, figures } = settlementContent(row);
        const acceptedWarnings = requireAccepted(input.acceptedWarnings, row.warningCodes);
        // Worked out again: what was approved is what payroll says now.
        const source = await yearSourceInTx(db, ctx.tenantId, row.bookId, row.taxYear, row.employeeId);
        const subject = source.subjects.get(row.employeeId);
        if (!subject || subject.sourceHash !== row.sourceHash) throw yearSourceChanged();
        const again = await settleInTx(db, ctx, source, subject, facts, sofiaDay(now));
        // A point nobody was shown is accepted by nobody: the term that passed meanwhile, or money an earlier settlement moved.
        const shown = new Set(row.warningCodes);
        if (canonicalJson(again.figures) !== canonicalJson(figures) || again.findings.some((f) => !shown.has(f.code))) throw yearSourceChanged();
        await assertErpEffectsOpenInTx(db, ctx, { bookId: row.bookId, domain: 'PAYROLL', act: 'ISSUE' });
        const done = await moveInTx(db, ctx, row, { settlementStatus: 'APPROVED', decidedByUserId: actorId(ctx), decidedAt: now, acceptedWarnings });
        await auditYear(db, ctx, 'ErpYearSettlement', 'APPROVED', id, named(row));
        return receipt(done);
    }, PAY_RUN_TX));
}

/** Put a prepared settlement aside. An approved one is corrected by the next. */
export async function discardYearSettlement(ctx: RequestContext, id: string, input: { readonly expectedVersion: number; readonly discardCode: YearDiscardCode }, now = new Date()): Promise<SettlementReceipt> {
    await (holdsHrKey(ctx, 'payroll_approve') ? assertPayrollApprove : assertPayrollPrepare)(ctx, 'ErpYearSettlement', id);
    const discardCode = requireOneOf(input.discardCode, YEAR_DISCARD_CODES, 'discardCode');
    await assertNotOwnYear(ctx, (await runInTenantReadContext(ctx, (db) => readSettlementInTx(db, ctx, id))).employeeId, id);
    return asYearRefusal(() => runInTenantContext(ctx, async (db) => {
        const { row, replayed } = await lockedInTx(db, ctx, id, input.expectedVersion, (r) => r.settlementStatus === 'DISCARDED' && r.decidedByUserId === ctx.userId && r.discardCode === discardCode);
        if (replayed) return receipt(row, true);
        if (row.settlementStatus !== 'PREPARED') throw yearStep();
        const done = await moveInTx(db, ctx, row, { settlementStatus: 'DISCARDED', decidedByUserId: actorId(ctx), decidedAt: now, discardCode });
        await auditYear(db, ctx, 'ErpYearSettlement', 'DISCARDED', id, { ...named(row), discardCode });
        return receipt(done);
    }));
}

export interface RecordDifferenceInput {
    readonly expectedVersion: number;
    /** What was withheld (above zero) or given back (below); zero when none of it was. */
    readonly movedMinor: number;
    /** The day it was. Null when none of it was. */
    readonly movedOn: string | null;
    /** The payslip, the bank order or the signed receipt that shows it. */
    readonly reference: string;
}

/** What became of an approved difference by 31 January. Recorded once: the papers state it. */
export async function recordYearDifference(ctx: RequestContext, id: string, input: RecordDifferenceInput, now = new Date()): Promise<SettlementReceipt> {
    await assertPayrollPrepare(ctx, 'ErpYearSettlement', id);
    const reference = requireReference(input.reference, 'reference');
    const movedOn = input.movedOn === null ? null : requireDay(input.movedOn, 'movedOn');
    if (!Number.isSafeInteger(input.movedMinor)) throw badRequest('Write the amount in whole cents.', invalidField('movedMinor'));
    if ((input.movedMinor === 0) !== (movedOn === null)) throw badRequest('Write the day the money was withheld or given back, or that none of it was.', invalidField('movedOn'));
    await assertNotOwnYear(ctx, (await runInTenantReadContext(ctx, (db) => readSettlementInTx(db, ctx, id))).employeeId, id);
    const differenceEvidence = canonicalJson({ movedMinor: input.movedMinor, reference } satisfies RecordedDifference);
    return asYearRefusal(() => runInTenantContext(ctx, async (db) => {
        const { row, replayed } = await lockedInTx(db, ctx, id, input.expectedVersion, (r) => r.differenceByUserId === ctx.userId && r.differenceEvidence === differenceEvidence && (r.differenceOn === null ? null : dateAsDay(r.differenceOn)) === movedOn);
        if (replayed) return receipt(row, true);
        const settled = settlementContent(row).figures.settled;
        const approved = await approvedOfPersonInTx(db, ctx.tenantId, row);
        if (row.settlementStatus !== 'APPROVED' || settled === null || row.differenceDone !== null || approved[approved.length - 1]?.id !== row.id) throw yearStep();
        // No more than the difference, or than an earlier settlement of this year had moved already.
        const reach = [0, settled.differenceMinor, ...approved.map((r) => recordedDifference(r)?.movedMinor ?? 0)];
        if (input.movedMinor < Math.min(...reach) || input.movedMinor > Math.max(...reach)) {
            throw badRequest('That is more than the difference, or the other way round. Write what was withheld as plus and what was given back as minus.', { reason: 'ERP_YEAR_DIFFERENCE_TOO_LARGE', field: 'movedMinor' });
        }
        const days = yearDays(row.taxYear);
        // Чл. 49, ал. 5 and 6: by 31 January. Later, the person settles it with a return of their own.
        if (movedOn !== null && (movedOn < days.yearEnd || movedOn > days.settleBy || movedOn > sofiaDay(now))) {
            throw badRequest('The difference is withheld or given back from 31 December to 31 January, and not on a day to come.', { reason: 'ERP_YEAR_DIFFERENCE_DAY', field: 'movedOn' });
        }
        const done = await moveInTx(db, ctx, row, {
            differenceDone: input.movedMinor !== 0, differenceOn: movedOn === null ? null : dayAsDate(movedOn), differenceEvidence, differenceByUserId: actorId(ctx), differenceRecordedAt: now,
        });
        await auditYear(db, ctx, 'ErpYearSettlement', 'DIFFERENCE_RECORDED', id, { ...named(row), moved: input.movedMinor !== 0 });
        return receipt(done);
    }));
}
