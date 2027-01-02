/**
 * The national statistics' activity report of a year (Inflect Business
 * P35.1): a worksheet by the survey's own codes, made from the approved
 * statements, and the incoming number a person brings back.
 *
 * Inflect sends nothing. One person prepares the worksheet, another approves
 * it, somebody files it in the agency's system and records the number here.
 * A report filed without a worksheet is recorded by its number alone. The
 * corporate tax return waits for that number (`cit/source.ts`).
 */
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent, type AuditEventDetails } from '@/app-layer/events/audit';
import { badRequest, ConflictError, forbidden, notFound } from '@/lib/errors/types';
import { activityCsv } from '@/lib/erp/activity-report/export';
import { activityFormFor, type ActivityForm } from '@/lib/erp/activity-report/form-2026';
import {
    ACTIVITY_COLUMNS, ACTIVITY_CONTENT_CONTRACT, activityFinding, activityWorksheet, proposedDetails, statedCodesOf, wholeThousands,
    type ActivityContent, type ActivityDetails, type ActivityFiguresSource,
} from '@/lib/erp/activity-report/worksheet';
import { dateAsDay, dayAsDate } from '@/lib/erp/books';
import type { StatementLanguage } from '@/lib/erp/statements/export';
import { contentHashOf } from '@/lib/erp/vat/hash';
import { statedNoActivity, storedActivityContent, storedActivityDetails, storedComparatives, storedFindings, storedStatements } from '@/lib/erp/stored-json';
import { approvedAloneInTx, oneClosePersonAllowedInTx } from '../close/approver';
import { isErpRehearsalInTx } from '../cutover/authority';
import { assertErp, assertErpCommandId, assertErpPerson, erpFingerprint, erpStaleVersion, holdsErpKey, isErpPerson, isErpRecordId, recordErpDenial } from '../policy';
import { readStatementSetInTx, statementContentHash, type StatementSetRow } from '../statements/sets';
import { cleanFiscalYear } from '../statements/source';
import { asStored, cleanEvidence, cleanPastDay } from '../statements/support';
import { asJson, cleanTaxRef, lockTaxBook, oneOf, readTaxBook, sofiaDay } from '../tax-support';
import { OPEN_ACTIVITY_STATUSES } from './activity-standing';

export const ACTIVITY_RETURN_CODES = ['FIGURES_WRONG', 'DETAIL_WRONG', 'OTHER'] as const;
export const ACTIVITY_WITHDRAW_CODES = ['PREPARED_IN_ERROR', 'RECORDED_IN_ERROR'] as const;
export const ACTIVITY_KEEP_CODES = ['NO_FIGURE_CHANGED', 'CORRECTION_WINDOW_CLOSED'] as const;

const headSelect = {
    id: true, bookId: true, fiscalYear: true, revision: true, reportKind: true, formVersion: true, setId: true, setHash: true, worksheetHash: true, blockerCount: true, reportStatus: true,
    preparedByUserId: true, submittedByUserId: true, submittedAt: true, approvedByUserId: true, approvedAlone: true, approvedAt: true, incomingNumber: true, filedOn: true,
    filedByUserId: true, proofRef: true, proofSha256: true, correctsReportId: true, correctionRequiredAt: true, keptCode: true, keptByUserId: true, keptAt: true, closedCode: true,
    closedByUserId: true, closedAt: true, commandHash: true, version: true, createdAt: true,
} as const satisfies Prisma.ErpActivityReportSelect;
const reportSelect = { ...headSelect, statedFiguresJson: true, worksheetJson: true, reportFindingsJson: true } as const satisfies Prisma.ErpActivityReportSelect;
type HeadRow = Prisma.ErpActivityReportGetPayload<{ select: typeof headSelect }>;
type ReportRow = Prisma.ErpActivityReportGetPayload<{ select: typeof reportSelect }>;

const contentOf = (row: ReportRow): ActivityContent | null => storedActivityContent(row.worksheetJson);

export function activityHeadView(row: HeadRow) {
    const { commandHash: _commandHash, ...rest } = row;
    return { ...rest, filedOn: row.filedOn ? dateAsDay(row.filedOn) : null, toCorrect: row.reportStatus === 'FILED' && row.correctionRequiredAt !== null && row.keptAt === null };
}

function reportView(row: ReportRow) {
    const { worksheetJson, statedFiguresJson, reportFindingsJson, ...head } = row;
    return {
        ...activityHeadView(head), content: contentOf(row), details: storedActivityDetails(statedFiguresJson), findings: storedFindings(reportFindingsJson),
        integrity: worksheetJson === null || contentHashOf(worksheetJson) === row.worksheetHash ? 'VERIFIED' as const : 'ALTERED' as const,
    };
}
export type ErpActivityReportView = ReturnType<typeof reportView>;

async function readReportInTx(db: PrismaTx, ctx: RequestContext, bookId: string, reportId: string): Promise<ReportRow> {
    const row = isErpRecordId(bookId) && isErpRecordId(reportId)
        ? await db.erpActivityReport.findFirst({ where: { id: reportId, bookId, tenantId: ctx.tenantId }, select: reportSelect }) : null;
    if (!row) throw notFound('Activity report not found.');
    return row;
}

function audit(event: string, r: Pick<HeadRow, 'bookId' | 'fiscalYear' | 'revision' | 'reportKind' | 'reportStatus' | 'worksheetHash'>, more: Record<string, unknown> = {}): AuditEventDetails {
    return { category: 'custom', event, bookId: r.bookId, fiscalYear: r.fiscalYear, revision: r.revision, reportKind: r.reportKind, reportStatus: r.reportStatus, worksheetHash: r.worksheetHash, ...more };
}

const reused = () => new ConflictError('This command id was used for something else.', { reason: 'ERP_COMMAND_REUSED' });

/** The commonest way two people meet here: one prepares while the other's waits. */
async function refuseOpenInTx(db: PrismaTx, ctx: RequestContext, bookId: string, fiscalYear: number, allowed: readonly string[]): Promise<ReportRow | null> {
    const open = await db.erpActivityReport.findFirst({ where: { tenantId: ctx.tenantId, bookId, fiscalYear, reportStatus: { in: [...OPEN_ACTIVITY_STATUSES] } }, select: reportSelect });
    if (open && !allowed.includes(open.reportStatus)) {
        throw new ConflictError('A worksheet for this year waits for a decision or for its number. Decide or withdraw it first.', { reason: 'ERP_ACTIVITY_IN_REVIEW', reportId: open.id, reportStatus: open.reportStatus });
    }
    return open;
}

/** A year is filed once and corrected once. The report a new one corrects, or null for the first. */
async function correctedReportInTx(db: PrismaTx, ctx: RequestContext, bookId: string, fiscalYear: number, corrects: string | undefined): Promise<ReportRow | null> {
    const filed = await db.erpActivityReport.findFirst({ where: { tenantId: ctx.tenantId, bookId, fiscalYear, reportStatus: 'FILED' }, select: reportSelect });
    if (!filed) {
        if (corrects) throw new ConflictError('No report is filed for this year, so there is nothing to correct.', { reason: 'ERP_ACTIVITY_NOTHING_TO_CORRECT' });
        return null;
    }
    if (corrects !== filed.id) throw new ConflictError('A report is already filed for this year. Say that you correct it.', { reason: 'ERP_ACTIVITY_ALREADY_FILED', reportId: filed.id });
    if (filed.correctsReportId !== null) throw new ConflictError('The report of this year was already corrected once.', { reason: 'ERP_ACTIVITY_CORRECTION_TAKEN', reportId: filed.id });
    return filed;
}

function requireForm(fiscalYear: number): ActivityForm {
    const form = activityFormFor(fiscalYear);
    if (!form) throw new ConflictError('The survey form of this year is not known here. File it in the agency\'s system and record its number.', { reason: 'ERP_ACTIVITY_FORM_UNKNOWN', fiscalYear });
    return form;
}

/** A company with nothing to report owes the survey nothing: the tax return says so instead. */
async function refuseWithoutActivityInTx(db: PrismaTx, ctx: RequestContext, bookId: string, fiscalYear: number): Promise<void> {
    const year = await db.erpCitYear.findFirst({ where: { tenantId: ctx.tenantId, bookId, taxYear: fiscalYear }, select: { citFactsJson: true } });
    if (statedNoActivity(year?.citFactsJson)) {
        throw new ConflictError('This year is stated to have had no activity, so no report is owed.', { reason: 'ERP_ACTIVITY_NOT_OWED' });
    }
}

// ─── The worksheet ────────────────────────────────────────────────────────

async function approvedStatementsInTx(db: PrismaTx, ctx: RequestContext, bookId: string, fiscalYear: number): Promise<StatementSetRow | null> {
    const head = await db.erpStatementSet.findFirst({
        where: { tenantId: ctx.tenantId, bookId, fiscalYear, statementBasis: 'FINAL', setStatus: 'APPROVED', correctionRequiredAt: null }, select: { id: true },
    });
    return head ? readStatementSetInTx(db, ctx, bookId, head.id) : null;
}

function figuresOf(set: StatementSetRow): ActivityFiguresSource {
    const s = storedStatements(set.statementsJson);
    const c = storedComparatives(set.comparativesJson);
    const own = [...s.balanceSheet, ...s.incomeStatement];
    const minor = (lines: readonly { readonly line: string; readonly minor: string }[]): readonly [string, string] =>
        [lines.find((l) => l.line === 'PL.RESULT')?.minor ?? '0', lines.find((l) => l.line === 'BS.C.VI')?.minor ?? '0'];
    const thousands = (lines: readonly { readonly line: string; readonly thousands: string }[]) => Object.fromEntries(lines.map((l) => [l.line, l.thousands]));
    const before = c.source === 'NONE' ? null : c.lines;
    return { now: thousands(own), before: before && thousands(before), resultMinor: { now: minor(own), before: before && minor(before) } };
}

function cleanDetails(form: ActivityForm, value: unknown): ActivityDetails {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) throw badRequest('Figures are stated by code.', { reason: 'ERP_FIELD_INVALID', field: 'details' });
    const allowed = new Set(statedCodesOf(form));
    const signed = new Map(form.rows.map((r) => [r.code, r.signed]));
    const out: Record<string, { now?: string; before?: string }> = {};
    for (const [code, given] of Object.entries(value as Record<string, unknown>)) {
        if (!allowed.has(code) || typeof given !== 'object' || given === null) throw badRequest('This code is not one a person states.', { reason: 'ERP_FIELD_INVALID', field: `details.${code.slice(0, 10)}` });
        const stated: { now?: string; before?: string } = {};
        for (const column of ACTIVITY_COLUMNS) {
            const text = (given as Record<string, unknown>)[column];
            if (text === undefined || text === null || text === '') continue;
            const whole = wholeThousands(text, signed.get(code) ?? false);
            if (whole === null) throw badRequest('A figure is a whole number of thousands.', { reason: 'ERP_FIELD_INVALID', field: `details.${code}.${column}` });
            stated[column] = whole;
        }
        if (Object.keys(stated).length > 0) out[code] = stated;
    }
    return out;
}

export interface PrepareErpActivityReportInput {
    readonly commandId: string;
    readonly fiscalYear: number;
    /** Whole thousands by code, for what the accounts do not say. */
    readonly details: unknown;
    /** The filed report this one corrects. */
    readonly corrects?: string;
}

export async function prepareErpActivityReport(ctx: RequestContext, bookId: string, input: PrepareErpActivityReportInput, now = new Date()) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpActivityReport', bookId);
    const commandId = assertErpCommandId(input.commandId);
    const fiscalYear = cleanFiscalYear(input.fiscalYear);
    const form = requireForm(fiscalYear);
    const details = cleanDetails(form, input.details);
    const commandHash = erpFingerprint({ by: ctx.userId, bookId, fiscalYear, details, corrects: input.corrects ?? null });
    return runInTenantContext(ctx, async (db) => {
        const book = await readTaxBook(db, ctx, bookId);
        await lockTaxBook(db, book.id);
        const earlier = await db.erpActivityReport.findFirst({ where: { tenantId: ctx.tenantId, commandId }, select: reportSelect });
        if (earlier) {
            if (earlier.commandHash !== commandHash) throw reused();
            return { ...reportView(earlier), replayed: true };
        }
        await refuseWithoutActivityInTx(db, ctx, book.id, fiscalYear);
        const draft = await refuseOpenInTx(db, ctx, book.id, fiscalYear, ['DRAFT']);
        await correctedReportInTx(db, ctx, book.id, fiscalYear, input.corrects);
        const set = await approvedStatementsInTx(db, ctx, book.id, fiscalYear);
        if (!set) throw new ConflictError('Approve the final statements of the year first.', { reason: 'ERP_ACTIVITY_STATEMENTS_MISSING', fiscalYear });
        if (statementContentHash(set) !== set.contentHash) throw new ConflictError('The stored statements are not the ones that were approved. Do not use them.', { reason: 'ERP_STATEMENTS_ALTERED' });
        const source = figuresOf(set);
        const sheet = activityWorksheet(form, source, details);
        const counted = await db.erpYearInventory.findFirst({ where: { tenantId: ctx.tenantId, bookId: book.id, fiscalYear, inventoryStatus: 'APPROVED' }, select: { id: true } });
        const findings = asStored([...sheet.findings, ...(counted ? [] : [activityFinding('ACTIVITY_INVENTORY_NOT_RECORDED')])]);
        const content: ActivityContent = asStored({
            contract: ACTIVITY_CONTENT_CONTRACT, form: { version: form.version, formCode: form.formCode, year: form.year, status: form.status }, bookCode: book.code, entity: book.entityLabel, fiscalYear,
            currency: set.currency, statements: { setId: set.id, revision: set.revision, contentHash: set.contentHash }, priorYear: source.before ? 'STATEMENTS' : 'NONE',
            figures: sheet.figures, notIncluded: form.notIncluded,
        });
        if (draft) await closeInTx(db, ctx, draft, 'WITHDRAWN', 'REPLACED', now);
        const last = await db.erpActivityReport.findFirst({ where: { tenantId: ctx.tenantId, bookId: book.id, fiscalYear }, orderBy: { revision: 'desc' }, select: { revision: true } });
        const row = await db.erpActivityReport.create({
            data: {
                tenantId: ctx.tenantId, bookId: book.id, fiscalYear, revision: (last?.revision ?? 0) + 1, reportKind: 'WORKSHEET', formVersion: form.version, setId: set.id, setHash: set.contentHash,
                statedFiguresJson: asJson(details), worksheetJson: asJson(content), worksheetHash: contentHashOf(content), reportFindingsJson: asJson(findings),
                blockerCount: findings.filter((f) => f.severity === 'BLOCKER').length, reportStatus: 'DRAFT', preparedByUserId: ctx.userId as string,
                correctsReportId: input.corrects ?? null, commandId, commandHash,
            },
            select: reportSelect,
        });
        await logEvent(db, ctx, {
            action: 'ERP_ACTIVITY_REPORT_PREPARED', entityType: 'ErpActivityReport', entityId: row.id,
            detailsJson: audit('erp_activity_report_prepared', row, { setId: set.id, blockerCount: row.blockerCount, correctsReportId: row.correctsReportId }),
        });
        return { ...reportView(row), replayed: false };
    });
}

// ─── Forward, back and out ────────────────────────────────────────────────

async function moveInTx(db: PrismaTx, ctx: RequestContext, from: HeadRow, data: Prisma.ErpActivityReportUncheckedUpdateManyInput): Promise<ReportRow> {
    const moved = await db.erpActivityReport.updateMany({ where: { id: from.id, tenantId: ctx.tenantId, version: from.version }, data: { ...data, version: from.version + 1 } });
    if (moved.count !== 1) throw erpStaleVersion('activity report', { id: from.id, version: from.version });
    return readReportInTx(db, ctx, from.bookId, from.id);
}

async function closeInTx(db: PrismaTx, ctx: RequestContext, row: HeadRow, to: 'WITHDRAWN' | 'RETURNED' | 'SUPERSEDED', closedCode: string, now: Date): Promise<ReportRow> {
    const next = await moveInTx(db, ctx, row, { reportStatus: to, closedCode, closedByUserId: ctx.userId, closedAt: now });
    await logEvent(db, ctx, { action: `ERP_ACTIVITY_REPORT_${to}`, entityType: 'ErpActivityReport', entityId: next.id, detailsJson: audit(`erp_activity_report_${to.toLowerCase()}`, next, { closedCode }) });
    return next;
}

type Outcome = { kind: 'OK'; row: ReportRow; replayed: boolean } | { kind: 'SELF' };
type Work = (db: PrismaTx, row: ReportRow) => Promise<Outcome>;

function assertStep(row: ReportRow, from: readonly string[], expectedVersion: number): void {
    if (!from.includes(row.reportStatus)) throw new ConflictError('The activity report is not at this step.', { reason: 'ERP_ACTIVITY_STATE', reportStatus: row.reportStatus });
    if (row.version !== expectedVersion) throw erpStaleVersion('activity report', reportView(row));
}

async function onReport(ctx: RequestContext, bookId: string, reportId: string, work: Work) {
    const outcome = await runInTenantContext(ctx, async (db) => {
        await lockTaxBook(db, (await readReportInTx(db, ctx, bookId, reportId)).bookId);
        return work(db, await readReportInTx(db, ctx, bookId, reportId));
    });
    if (outcome.kind === 'SELF') {
        await recordErpDenial(ctx, 'ErpActivityReport', reportId, 'ERP_ACTIVITY_SELF_APPROVAL');
        throw forbidden('Another person approves the worksheet you prepared or submitted.', { reason: 'ERP_ACTIVITY_SELF_APPROVAL' });
    }
    return { ...reportView(outcome.row), replayed: outcome.replayed };
}

function assertUnaltered(row: ReportRow): void {
    if (contentHashOf(row.worksheetJson) !== row.worksheetHash) throw new ConflictError('The stored worksheet is not the one that was prepared. Do not use it.', { reason: 'ERP_ACTIVITY_ALTERED' });
}

/** Whether the worksheet still rests on the year's approved statements. They invalidate it themselves, so this answers only a row somebody reached past them. */
async function assertRestsOnApproved(db: PrismaTx, ctx: RequestContext, row: ReportRow): Promise<void> {
    const set = await approvedStatementsInTx(db, ctx, row.bookId, row.fiscalYear);
    if (!set || set.id !== row.setId || set.contentHash !== row.setHash) throw new ConflictError('The statements changed. Prepare the worksheet again.', { reason: 'ERP_ACTIVITY_STATEMENTS_CHANGED' });
}

export async function submitErpActivityReport(ctx: RequestContext, bookId: string, reportId: string, input: { readonly expectedVersion: number }, now = new Date()) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpActivityReport', reportId);
    return onReport(ctx, bookId, reportId, async (db, row) => {
        if (row.reportStatus === 'PENDING_APPROVAL' && row.version === input.expectedVersion + 1 && row.submittedByUserId === ctx.userId) return { kind: 'OK', row, replayed: true };
        assertStep(row, ['DRAFT'], input.expectedVersion);
        if (row.blockerCount > 0) {
            throw new ConflictError('This worksheet has open points. State what is missing and prepare it again.', {
                reason: 'ERP_ACTIVITY_BLOCKED', findings: reportView(row).findings.filter((f) => f.severity === 'BLOCKER').map((f) => f.subject ?? f.code),
            });
        }
        assertUnaltered(row);
        await assertRestsOnApproved(db, ctx, row);
        const next = await moveInTx(db, ctx, row, { reportStatus: 'PENDING_APPROVAL', submittedByUserId: ctx.userId, submittedAt: now });
        await logEvent(db, ctx, { action: 'ERP_ACTIVITY_REPORT_SUBMITTED', entityType: 'ErpActivityReport', entityId: next.id, detailsJson: audit('erp_activity_report_submitted', next) });
        return { kind: 'OK', row: next, replayed: false };
    });
}

export async function decideErpActivityReport(
    ctx: RequestContext, bookId: string, reportId: string,
    input: { readonly expectedVersion: number; readonly decision: 'APPROVE' } | { readonly expectedVersion: number; readonly decision: 'RETURN'; readonly code: (typeof ACTIVITY_RETURN_CODES)[number] }, now = new Date(),
) {
    await assertErpPerson(ctx, 'accounting_approve', 'ErpActivityReport', reportId);
    return onReport(ctx, bookId, reportId, async (db, row) => {
        const again = row.version === input.expectedVersion + 1;
        if (input.decision === 'RETURN') {
            const code = oneOf(input.code, ACTIVITY_RETURN_CODES, 'code');
            if (again && row.reportStatus === 'RETURNED' && row.closedByUserId === ctx.userId && row.closedCode === code) return { kind: 'OK', row, replayed: true };
            assertStep(row, ['PENDING_APPROVAL'], input.expectedVersion);
            return { kind: 'OK', row: await closeInTx(db, ctx, row, 'RETURNED', code, now), replayed: false };
        }
        if (again && row.reportStatus === 'APPROVED' && row.approvedByUserId === ctx.userId) return { kind: 'OK', row, replayed: true };
        const approvedAlone = await approvedAloneInTx(db, ctx, row.bookId, row.preparedByUserId, row.submittedByUserId);
        if (approvedAlone === null) return { kind: 'SELF' };
        assertStep(row, ['PENDING_APPROVAL'], input.expectedVersion);
        assertUnaltered(row);
        await assertRestsOnApproved(db, ctx, row);
        const next = await moveInTx(db, ctx, row, { reportStatus: 'APPROVED', approvedByUserId: ctx.userId, approvedAlone, approvedAt: now });
        await logEvent(db, ctx, { action: 'ERP_ACTIVITY_REPORT_APPROVED', entityType: 'ErpActivityReport', entityId: next.id, detailsJson: audit('erp_activity_report_approved', next, { approvedAlone }) });
        return { kind: 'OK', row: next, replayed: false };
    });
}

/** Take a worksheet out, or a number that was recorded in error. The row and its number stay readable. */
export async function withdrawErpActivityReport(
    ctx: RequestContext, bookId: string, reportId: string, input: { readonly expectedVersion: number; readonly code: (typeof ACTIVITY_WITHDRAW_CODES)[number] }, now = new Date(),
) {
    const code = oneOf(input.code, ACTIVITY_WITHDRAW_CODES, 'code');
    const filed = code === 'RECORDED_IN_ERROR';
    await assertErpPerson(ctx, filed ? 'filings_manage' : 'accounting_manage', 'ErpActivityReport', reportId);
    return onReport(ctx, bookId, reportId, async (db, row) => {
        if (row.reportStatus === 'WITHDRAWN' && row.version === input.expectedVersion + 1 && row.closedByUserId === ctx.userId && row.closedCode === code) return { kind: 'OK', row, replayed: true };
        assertStep(row, filed ? ['FILED'] : OPEN_ACTIVITY_STATUSES, input.expectedVersion);
        return { kind: 'OK', row: await closeInTx(db, ctx, row, 'WITHDRAWN', code, now), replayed: false };
    });
}

// ─── The number ───────────────────────────────────────────────────────────

export interface ActivityFiling {
    readonly incomingNumber: string;
    readonly filedOn: string;
    readonly proof: { readonly evidenceReference: string; readonly sha256: string };
}

function cleanFiling(input: ActivityFiling, fiscalYear: number, now: Date) {
    const incomingNumber = cleanTaxRef(input.incomingNumber, 'incomingNumber');
    if (incomingNumber.length > 60) throw badRequest('An incoming number is at most 60 characters.', { reason: 'ERP_FIELD_INVALID', field: 'incomingNumber' });
    const proof = cleanEvidence(input.proof, 'proof');
    return { incomingNumber, filedOn: cleanPastDay(input.filedOn, 'filedOn', now, `${fiscalYear + 1}-01-01`), proofRef: proof.evidenceReference, proofSha256: proof.sha256 };
}

const sameFiling = (row: ReportRow, f: ReturnType<typeof cleanFiling>) =>
    row.incomingNumber === f.incomingNumber && row.filedOn !== null && dateAsDay(row.filedOn) === f.filedOn && row.proofRef === f.proofRef && row.proofSha256 === f.proofSha256;

/** The filed report leaves before its correction takes its place: a year has one filed report. */
async function supersedeInTx(db: PrismaTx, ctx: RequestContext, filed: ReportRow | null, filedOn: string, now: Date): Promise<void> {
    if (!filed) return;
    if (filed.filedOn && filedOn < dateAsDay(filed.filedOn)) throw badRequest('A correction is filed after the report it corrects.', { reason: 'ERP_FIELD_INVALID', field: 'filedOn' });
    const form = activityFormFor(filed.fiscalYear);
    if (form && filedOn > form.correctableUntil) {
        throw new ConflictError('The last day for correcting this report has passed.', { reason: 'ERP_ACTIVITY_CORRECTION_CLOSED', correctableUntil: form.correctableUntil });
    }
    await closeInTx(db, ctx, filed, 'SUPERSEDED', 'CORRECTED', now);
}

/** Record the number of an approved worksheet that a person filed. */
export async function recordErpActivityReportFiled(ctx: RequestContext, bookId: string, reportId: string, input: ActivityFiling & { readonly expectedVersion: number }, now = new Date()) {
    await assertErpPerson(ctx, 'filings_manage', 'ErpActivityReport', reportId);
    return onReport(ctx, bookId, reportId, async (db, row) => {
        const filing = cleanFiling(input, row.fiscalYear, now);
        if (row.reportStatus === 'FILED' && row.version === input.expectedVersion + 1 && row.filedByUserId === ctx.userId && sameFiling(row, filing)) return { kind: 'OK', row, replayed: true };
        assertStep(row, ['APPROVED'], input.expectedVersion);
        cleanPastDay(filing.filedOn, 'filedOn', now, sofiaDay(row.createdAt));
        await refuseWithoutActivityInTx(db, ctx, row.bookId, row.fiscalYear);
        await supersedeInTx(db, ctx, await correctedReportInTx(db, ctx, row.bookId, row.fiscalYear, row.correctsReportId ?? undefined), filing.filedOn, now);
        const next = await moveInTx(db, ctx, row, { reportStatus: 'FILED', ...filing, filedOn: dayAsDate(filing.filedOn), filedByUserId: ctx.userId });
        await logEvent(db, ctx, {
            action: 'ERP_ACTIVITY_REPORT_FILED', entityType: 'ErpActivityReport', entityId: next.id,
            detailsJson: audit('erp_activity_report_filed', next, { incomingNumber: next.incomingNumber, filedOn: filing.filedOn, correctsReportId: next.correctsReportId }),
        });
        return { kind: 'OK', row: next, replayed: false };
    });
}

export interface RecordErpActivityNumberInput extends ActivityFiling { readonly commandId: string; readonly fiscalYear: number; readonly corrects?: string }

/** Record the number of a report filed without a worksheet of Inflect's, such as one the accountant made. */
export async function recordErpActivityNumber(ctx: RequestContext, bookId: string, input: RecordErpActivityNumberInput, now = new Date()) {
    await assertErpPerson(ctx, 'filings_manage', 'ErpActivityReport', bookId);
    const commandId = assertErpCommandId(input.commandId);
    const fiscalYear = cleanFiscalYear(input.fiscalYear);
    const filing = cleanFiling(input, fiscalYear, now);
    const commandHash = erpFingerprint({ by: ctx.userId, bookId, fiscalYear, filing, corrects: input.corrects ?? null });
    return runInTenantContext(ctx, async (db) => {
        const book = await readTaxBook(db, ctx, bookId);
        await lockTaxBook(db, book.id);
        const earlier = await db.erpActivityReport.findFirst({ where: { tenantId: ctx.tenantId, commandId }, select: reportSelect });
        if (earlier) {
            if (earlier.commandHash !== commandHash) throw reused();
            return { ...reportView(earlier), replayed: true };
        }
        await refuseWithoutActivityInTx(db, ctx, book.id, fiscalYear);
        await refuseOpenInTx(db, ctx, book.id, fiscalYear, []);
        await supersedeInTx(db, ctx, await correctedReportInTx(db, ctx, book.id, fiscalYear, input.corrects), filing.filedOn, now);
        const last = await db.erpActivityReport.findFirst({ where: { tenantId: ctx.tenantId, bookId: book.id, fiscalYear }, orderBy: { revision: 'desc' }, select: { revision: true } });
        const row = await db.erpActivityReport.create({
            data: {
                tenantId: ctx.tenantId, bookId: book.id, fiscalYear, revision: (last?.revision ?? 0) + 1, reportKind: 'OUTSIDE', reportStatus: 'FILED', preparedByUserId: ctx.userId as string,
                ...filing, filedOn: dayAsDate(filing.filedOn), filedByUserId: ctx.userId, correctsReportId: input.corrects ?? null, commandId, commandHash,
            },
            select: reportSelect,
        });
        await logEvent(db, ctx, {
            action: 'ERP_ACTIVITY_REPORT_FILED', entityType: 'ErpActivityReport', entityId: row.id,
            detailsJson: audit('erp_activity_report_filed', row, { incomingNumber: row.incomingNumber, filedOn: filing.filedOn, correctsReportId: row.correctsReportId }),
        });
        return { ...reportView(row), replayed: false };
    });
}

/** Whether the corrected statements give the same figure at every code of the filed worksheet. */
function sameFigures(form: ActivityForm, filed: ReportRow, set: StatementSetRow): boolean {
    const was = contentOf(filed);
    if (!was) return false;
    const now = activityWorksheet(form, figuresOf(set), storedActivityDetails(filed.statedFiguresJson));
    return now.findings.every((f) => f.severity !== 'BLOCKER') && now.figures.every((f, i) => was.figures[i]?.code === f.code && was.figures[i].now === f.now && was.figures[i].before === f.before);
}

/**
 * Say that a filed report stands although the statements moved: none of its
 * figures changed, or the law no longer takes a correction. A report filed
 * without a worksheet holds no figures to compare, so the first answer is a
 * worksheet's alone.
 */
export async function keepErpActivityReport(
    ctx: RequestContext, bookId: string, reportId: string, input: { readonly expectedVersion: number; readonly code: (typeof ACTIVITY_KEEP_CODES)[number] }, now = new Date(),
) {
    await assertErpPerson(ctx, 'accounting_approve', 'ErpActivityReport', reportId);
    const code = oneOf(input.code, ACTIVITY_KEEP_CODES, 'code');
    return onReport(ctx, bookId, reportId, async (db, row) => {
        if (row.reportStatus === 'FILED' && row.version === input.expectedVersion + 1 && row.keptByUserId === ctx.userId && row.keptCode === code) return { kind: 'OK', row, replayed: true };
        assertStep(row, ['FILED'], input.expectedVersion);
        if (row.correctionRequiredAt === null || row.keptAt !== null) throw new ConflictError('This report is not waiting for a correction.', { reason: 'ERP_ACTIVITY_NOTHING_TO_CORRECT' });
        const set = await approvedStatementsInTx(db, ctx, row.bookId, row.fiscalYear);
        if (!set) throw new ConflictError('Approve the corrected statements of the year first.', { reason: 'ERP_ACTIVITY_STATEMENTS_MISSING', fiscalYear: row.fiscalYear });
        const form = activityFormFor(row.fiscalYear);
        if (code === 'NO_FIGURE_CHANGED' && !(form && sameFigures(form, row, set))) {
            throw new ConflictError('At least one figure differs from the filed report, or its figures are not kept here. File a correction.', { reason: 'ERP_ACTIVITY_FIGURES_DIFFER' });
        }
        if (code === 'CORRECTION_WINDOW_CLOSED' && row.correctsReportId === null && sofiaDay(now) <= (form?.correctableUntil ?? `${row.fiscalYear + 1}-09-30`)) {
            throw new ConflictError('This report can still be corrected.', { reason: 'ERP_ACTIVITY_STILL_CORRECTABLE' });
        }
        const next = await moveInTx(db, ctx, row, { keptCode: code, keptByUserId: ctx.userId, keptAt: now });
        await logEvent(db, ctx, { action: 'ERP_ACTIVITY_REPORT_KEPT', entityType: 'ErpActivityReport', entityId: next.id, detailsJson: audit('erp_activity_report_kept', next, { keptCode: code, setId: set.id }) });
        return { kind: 'OK', row: next, replayed: false };
    });
}

// ─── Reads ────────────────────────────────────────────────────────────────

/** What the caller may do with a report now, decided as the commands decide it. */
export function activityAffordances(ctx: RequestContext, row: HeadRow, onePerson: boolean) {
    const person = isErpPerson(ctx);
    const manage = person && holdsErpKey(ctx, 'accounting_manage');
    const approve = person && holdsErpKey(ctx, 'accounting_approve');
    const file = person && holdsErpKey(ctx, 'filings_manage');
    const waits = row.reportStatus === 'PENDING_APPROVAL';
    return {
        submit: manage && row.reportStatus === 'DRAFT' && row.blockerCount === 0,
        approve: approve && waits && (onePerson || (row.preparedByUserId !== ctx.userId && row.submittedByUserId !== ctx.userId)), return: approve && waits,
        withdraw: manage && (OPEN_ACTIVITY_STATUSES as readonly string[]).includes(row.reportStatus), recordFiled: file && row.reportStatus === 'APPROVED',
        withdrawNumber: file && row.reportStatus === 'FILED', keep: approve && row.reportStatus === 'FILED' && row.correctionRequiredAt !== null && row.keptAt === null,
    };
}

export async function getErpActivityReport(ctx: RequestContext, bookId: string, reportId: string) {
    await assertErp(ctx, 'view', 'ErpActivityReport', reportId);
    return runInTenantContext(ctx, async (db) => {
        const row = await readReportInTx(db, ctx, bookId, reportId);
        return { ...reportView(row), can: activityAffordances(ctx, row, await oneClosePersonAllowedInTx(db, ctx, row.bookId)) };
    });
}

/** A worksheet by the survey's codes. A rehearsal's says so in every row. The download is audited. */
export async function getErpActivityReportCsv(ctx: RequestContext, bookId: string, reportId: string, lang: StatementLanguage) {
    await assertErp(ctx, 'view', 'ErpActivityReport', reportId);
    return runInTenantContext(ctx, async (db) => {
        const row = await readReportInTx(db, ctx, bookId, reportId);
        const content = contentOf(row);
        if (!content) throw notFound('This report was filed without a worksheet.');
        assertUnaltered(row);
        const bytes = Buffer.from(activityCsv(content, lang, await isErpRehearsalInTx(db, ctx.tenantId)), 'utf8');
        await logEvent(db, ctx, { action: 'ERP_ACTIVITY_REPORT_DOWNLOADED', entityType: 'ErpActivityReport', entityId: row.id, detailsJson: audit('erp_activity_report_downloaded', row) });
        return { fileName: `activity-report-${row.fiscalYear}-r${row.revision}.csv`, bytes };
    });
}

/** A year's reports and what a new worksheet would start from. */
export async function readActivityYearInTx(db: PrismaTx, ctx: RequestContext, bookId: string, fiscalYear: number) {
    const rows = await db.erpActivityReport.findMany({ where: { tenantId: ctx.tenantId, bookId, fiscalYear }, select: headSelect, orderBy: { revision: 'desc' }, take: 51 });
    const onePerson = await oneClosePersonAllowedInTx(db, ctx, bookId);
    const form = activityFormFor(fiscalYear);
    const set = form ? await approvedStatementsInTx(db, ctx, bookId, fiscalYear) : null;
    const source = set ? figuresOf(set) : null;
    const filed = rows.find((r) => r.reportStatus === 'FILED') ?? null;
    return {
        form: form && { version: form.version, status: form.status, formCode: form.formCode, dueOn: form.dueOn, correctableUntil: form.correctableUntil, basis: form.basis },
        items: rows.slice(0, 50).map((r) => ({ ...activityHeadView(r), can: activityAffordances(ctx, r, onePerson) })), truncated: rows.length > 50,
        statementsReady: set !== null,
        /** The codes a person states with what each divides, and the answers the statements give by themselves. */
        proposal: form && source ? { details: proposedDetails(source), empty: activityWorksheet(form, source, {}).figures } : null,
        can: {
            prepare: isErpPerson(ctx) && holdsErpKey(ctx, 'accounting_manage') && set !== null && filed?.correctsReportId == null,
            recordNumber: isErpPerson(ctx) && holdsErpKey(ctx, 'filings_manage') && filed?.correctsReportId == null,
        },
    };
}
