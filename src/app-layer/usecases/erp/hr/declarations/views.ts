/**
 * Reading declarations (Inflect Business P24): a list, one declaration, one
 * person's record, a whole month against what the authority accepted, and the
 * control sheets a person files from. Every read of a figure is recorded.
 */
import type { PrismaTx } from '@/lib/db-context';
import { runInTenantContext } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { logEvent } from '@/app-layer/events/audit';
import { ConflictError, notFound } from '@/lib/errors/types';
import { toCsv } from '@/lib/csv/format-csv';
import { dateAsDay } from '@/lib/erp/books';
import { markedRows } from '@/lib/erp/cutover/test-mark';
import { ERP_DECLARATION_DISPATCH_ACTIVE, ERP_DECLARATION_PREPARE_ACTIVE } from '@/lib/erp/declarations/brakes';
import {
    D6_LIABILITY, DECLARATION_KINDS, FIELDS_OF_KIND, ZERO_D6,
    type ColumnCode, type D1Record, type D6Amounts, type D6Column, type DeclarationFinding, type DeclarationFindingCode, type DeclarationKind, type DeclarationOutcome, type DeclarationStatus, type FiledResult,
    type IncreaseBasis, type PaymentCode, type RecordCode,
} from '@/lib/erp/declarations/contract';
import { acceptedColumns, acceptedRecords, sumD6 } from '@/lib/erp/declarations/plan';
import { contributionsOf } from '@/lib/erp/declarations/record';
import { columnSheet, recordFields, recordSheet, type RecordField, type SheetLocale } from '@/lib/erp/declarations/sheet';
import { minorAsText } from '@/lib/erp/ledger';
import type { PayrollLiability } from '@/lib/erp/payroll/types';
import { isErpRehearsalInTx } from '../../cutover/authority';
import { isErpRecordId } from '../../policy';
import { sofiaDay } from '../../tax-support';
import { readCertificateInTx } from '../benefits/certificate-records';
import { assertPayrollRead } from '../payroll/gate';
import { PAY_RUN_TX } from '../payroll/runs';
import { mayApprovePayroll, mayPreparePayroll, readPayrollBookInTx, requireMonth, requireOneOf } from '../payroll/setup';
import { employeeNamesInTx, memberNamesInTx, pageGone } from '../records';
import { assertMayFile, attemptSelect, attemptView, type AttemptView } from './attempt-support';
import { assertContentIntactInTx, declarationSelect, isDisputedInTx, monthOf, readDeclarationInTx, type DeclarationRow } from './declarations';
import { composeDeclaration, declarationSourceInTx, filedBeforeInTx, type DeclarationMonthKey } from './sources';

async function recordRead(db: PrismaTx, ctx: RequestContext, entityType: 'ErpDeclaration' | 'ErpBook', entityId: string, event: string, facts: Record<string, string> = {}): Promise<void> {
    await logEvent(db, ctx, { action: event.toUpperCase(), entityType, entityId, detailsJson: { category: 'access', event, ...facts } });
}

export interface PersonRef {
    readonly employmentId: string;
    readonly employmentNumber: string;
    readonly name: string | null;
}
async function peopleInTx(db: PrismaTx, tenantId: string, ids: readonly string[]): Promise<(id: string) => PersonRef> {
    const wanted = [...new Set(ids)];
    const rows = wanted.length === 0 ? [] : await db.erpEmployment.findMany({
        where: { tenantId, id: { in: wanted } }, select: { id: true, employmentNumber: true, employeeId: true }, take: wanted.length,
    });
    const names = await employeeNamesInTx(db, tenantId, rows.map((r) => r.employeeId));
    const of = new Map(rows.map((r) => [r.id, { employmentId: r.id, employmentNumber: r.employmentNumber, name: names.get(r.employeeId) ?? null }]));
    return (id) => of.get(id) ?? { employmentId: id, employmentNumber: '', name: null };
}

/** The declarations whose every form has an incoming number: the authority has them, whatever it decides. */
async function numberedInTx(db: PrismaTx, tenantId: string, rows: readonly DeclarationRow[]): Promise<ReadonlySet<string>> {
    const approved = rows.filter((d) => d.declarationStatus === 'APPROVED');
    if (approved.length === 0) return new Set();
    const numbered = await db.erpDeclarationAttempt.findMany({
        where: { tenantId, declarationId: { in: approved.map((d) => d.id) }, incomingNumber: { not: null } }, distinct: ['declarationId', 'attemptService'],
        select: { declarationId: true }, take: approved.length * 2,
    });
    return new Set(approved.filter((d) => numbered.filter((a) => a.declarationId === d.id).length >= (d.recordCount > 0 ? 1 : 0) + (d.columnCount > 0 ? 1 : 0)).map((d) => d.id));
}

function summaryOf(d: DeclarationRow, names: ReadonlyMap<string, string>, numbered: ReadonlySet<string>) {
    return {
        /** Every form it holds has an incoming number. Not that anything was accepted. */
        numbered: numbered.has(d.id),
        id: d.id, bookId: d.bookId, declarationKind: d.declarationKind as DeclarationKind, periodLabel: d.periodLabel, sequence: d.sequence, status: d.declarationStatus as DeclarationStatus,
        outcome: d.settledOutcome as DeclarationOutcome | null, settledAt: d.settledAt?.toISOString() ?? null, dueOn: dateAsDay(d.dueOn), recordCount: d.recordCount, columnCount: d.columnCount,
        blockerCount: d.blockerCount, warningCodes: d.warningCodes, preparedAt: d.createdAt.toISOString(), preparedBy: names.get(d.preparedByUserId) ?? null,
        submittedBy: d.submittedByUserId ? (names.get(d.submittedByUserId) ?? null) : null, decidedBy: d.decidedByUserId ? (names.get(d.decidedByUserId) ?? null) : null,
        decidedAt: d.decidedAt?.toISOString() ?? null, version: d.version,
    };
}
export type DeclarationSummary = ReturnType<typeof summaryOf>;
const actors = (rows: readonly DeclarationRow[]) => rows.flatMap((d) => [d.preparedByUserId, d.submittedByUserId, d.decidedByUserId]);

const PAGE = 50;
export interface DeclarationsQuery {
    readonly bookId: string;
    readonly declarationKind?: DeclarationKind;
    readonly periodLabel?: string;
    readonly cursor?: string;
}
export interface DeclarationsPage {
    readonly items: readonly DeclarationSummary[];
    readonly nextCursor: string | null;
    readonly can: { readonly prepare: boolean };
}

/** An employer's declarations, the latest month first. No figure, so no read is recorded. */
export async function listDeclarations(ctx: RequestContext, q: DeclarationsQuery): Promise<DeclarationsPage> {
    await assertPayrollRead(ctx, 'ErpDeclaration');
    return runInTenantContext(ctx, async (db) => {
        const book = await readPayrollBookInTx(db, ctx, q.bookId, false);
        if (q.cursor && !(await db.erpDeclaration.findFirst({ where: { id: q.cursor, tenantId: ctx.tenantId, bookId: book.id }, select: { id: true } }))) throw pageGone();
        const rows = await db.erpDeclaration.findMany({
            where: {
                tenantId: ctx.tenantId, bookId: book.id, ...(q.declarationKind ? { declarationKind: requireOneOf(q.declarationKind, DECLARATION_KINDS, 'declarationKind') } : {}),
                ...(q.periodLabel ? { periodLabel: requireMonth(q.periodLabel, 'periodLabel') } : {}),
            },
            orderBy: [{ periodLabel: 'desc' }, { declarationKind: 'asc' }, { sequence: 'desc' }], take: PAGE + 1, ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}), select: declarationSelect,
        });
        const page = rows.slice(0, PAGE);
        const names = await memberNamesInTx(db, ctx.tenantId, actors(page));
        const numbered = await numberedInTx(db, ctx.tenantId, page);
        return {
            items: page.map((d) => summaryOf(d, names, numbered)), nextCursor: rows.length > PAGE ? page[page.length - 1].id : null,
            can: { prepare: mayPreparePayroll(ctx) && book.open && ERP_DECLARATION_PREPARE_ACTIVE },
        };
    });
}

const columnOf = (c: { columnCode: string; paymentCode: string; columnMonth: string; columnDay: Date; columnPayload: string }): D6Column => ({
    columnCode: c.columnCode as ColumnCode, paymentCode: c.paymentCode as PaymentCode, columnMonth: c.columnMonth, columnDay: dateAsDay(c.columnDay), amounts: JSON.parse(c.columnPayload) as D6Amounts,
});
const amountsText = (a: D6Amounts, kind: DeclarationKind) => FIELDS_OF_KIND[kind].map((f) => ({ liability: D6_LIABILITY[f], amount: minorAsText(a[f]) }));

export interface DeclarationDetail extends DeclarationSummary {
    readonly book: { readonly code: string; readonly name: string };
    readonly contentHash: string;
    readonly rulesCode: string;
    readonly sourceRunIds: readonly string[];
    readonly increaseBasis: IncreaseBasis | null;
    readonly permissionReference: string | null;
    readonly discardCode: string | null;
    readonly disputed: boolean;
    readonly findings: ReadonlyArray<{ readonly code: DeclarationFindingCode; readonly severity: 'BLOCKER' | 'WARNING'; readonly liability: PayrollLiability | null; readonly person: PersonRef | null }>;
    readonly records: ReadonlyArray<PersonRef & {
        readonly id: string; readonly code: RecordCode; readonly result: FiledResult; readonly resultCodes: readonly string[]; readonly acceptedReference: string | null;
    }>;
    readonly columns: ReadonlyArray<{
        readonly id: string; readonly code: ColumnCode; readonly paymentCode: PaymentCode; readonly month: string; readonly day: string;
        readonly amounts: ReadonlyArray<{ readonly liability: PayrollLiability; readonly amount: string }>;
        readonly result: FiledResult; readonly resultCodes: readonly string[]; readonly acceptedReference: string | null;
    }>;
    readonly attempts: ReadonlyArray<AttemptView & { readonly ownerName: string | null }>;
    /** False while handing filings off is switched off for everybody. */
    readonly dispatchActive: boolean;
    readonly can: {
        readonly submit: boolean; readonly approve: boolean; readonly discard: boolean; readonly prepareAttempt: boolean; readonly handOff: boolean; readonly record: boolean; readonly prepareAgain: boolean;
    };
    /** Why the caller may not approve, when somebody else may. */
    readonly approveBlockedBecause: 'SAME_PERSON' | null;
}

export async function readDeclaration(ctx: RequestContext, declarationId: string, now = new Date()): Promise<DeclarationDetail> {
    await assertPayrollRead(ctx, 'ErpDeclaration', declarationId);
    return runInTenantContext(ctx, async (db) => {
        const d = await readDeclarationInTx(db, ctx, declarationId);
        const where = { tenantId: ctx.tenantId, declarationId: d.id };
        const book = await readPayrollBookInTx(db, ctx, d.bookId, false);
        const records = await db.erpDeclarationRecord.findMany({
            where, orderBy: { recordPosition: 'asc' }, take: 20_000, select: { id: true, employmentId: true, recordCode: true, recordResult: true, resultCodes: true, acceptedReference: true },
        });
        const columns = await db.erpDeclarationColumn.findMany({ where, orderBy: { columnPosition: 'asc' }, take: 4 });
        const attempts = await db.erpDeclarationAttempt.findMany({ where, orderBy: [{ attemptService: 'asc' }, { attemptNo: 'desc' }], take: 100, select: attemptSelect });
        const findings = d.findingsJson as unknown as DeclarationFinding[];
        const person = await peopleInTx(db, ctx.tenantId, [...records.map((r) => r.employmentId), ...findings.flatMap((f) => f.employmentId ?? [])]);
        const inDoubt = await isDisputedInTx(db, ctx.tenantId, monthOf(d));
        const [prepares, approves] = [mayPreparePayroll(ctx), mayApprovePayroll(ctx)];
        const made = d.preparedByUserId === ctx.userId || d.submittedByUserId === ctx.userId;
        const newest = await db.erpDeclaration.findFirst({
            where: { tenantId: ctx.tenantId, bookId: d.bookId, declarationKind: d.declarationKind, periodLabel: d.periodLabel }, orderBy: { sequence: 'desc' }, select: { id: true },
        });
        const views = attempts.map((a) => attemptView(a, now));
        const last = [...new Map([...views].reverse().map((v) => [v.service, v])).values()];
        const filed = last.some((v) => v.status !== 'NOT_SENT');
        const unsettled = d.declarationStatus === 'APPROVED' && d.settledOutcome === null;
        const forms = (d.recordCount > 0 ? 1 : 0) + (d.columnCount > 0 ? 1 : 0);
        const names = await memberNamesInTx(db, ctx.tenantId, [...actors([d]), ...views.map((v) => v.ownerUserId)]);
        await recordRead(db, ctx, 'ErpDeclaration', d.id, 'erp_declaration_read');
        return {
            ...summaryOf(d, names, await numberedInTx(db, ctx.tenantId, [d])),
            book: { code: book.code, name: book.name }, contentHash: d.contentHash, rulesCode: d.rulesCode, sourceRunIds: d.sourceRunIds, increaseBasis: d.increaseBasis as IncreaseBasis | null,
            permissionReference: d.permissionReference, discardCode: d.discardCode, disputed: inDoubt,
            findings: findings.map((f) => ({ code: f.code, severity: f.severity, liability: f.liability ?? null, person: f.employmentId ? person(f.employmentId) : null })),
            records: records.map((r) => ({
                ...person(r.employmentId), id: r.id, code: r.recordCode as RecordCode, result: r.recordResult as FiledResult, resultCodes: r.resultCodes, acceptedReference: r.acceptedReference,
            })),
            columns: columns.map((c) => {
                const column = columnOf(c);
                return {
                    id: c.id, code: column.columnCode, paymentCode: column.paymentCode, month: column.columnMonth, day: column.columnDay, amounts: amountsText(column.amounts, d.declarationKind as DeclarationKind),
                    result: c.columnResult as FiledResult, resultCodes: c.resultCodes, acceptedReference: c.acceptedReference,
                };
            }),
            attempts: views.map((v) => ({ ...v, ownerName: names.get(v.ownerUserId) ?? null })), dispatchActive: ERP_DECLARATION_DISPATCH_ACTIVE,
            can: {
                submit: prepares && d.declarationStatus === 'DRAFT' && d.blockerCount === 0,
                approve: approves && !made && d.declarationStatus === 'PENDING_APPROVAL' && !inDoubt,
                discard: (prepares || approves) && d.declarationStatus !== 'DISCARDED' && d.settledOutcome === null && !filed,
                prepareAttempt: prepares && unsettled && !inDoubt && last.filter((v) => v.status !== 'NOT_SENT').length < forms,
                handOff: prepares && !inDoubt && ERP_DECLARATION_DISPATCH_ACTIVE && last.some((v) => v.status === 'READY'),
                record: prepares && last.some((v) => ['READY', 'DISPATCHING', 'UNKNOWN', 'RECEIVED'].includes(v.status)),
                prepareAgain: prepares && !inDoubt && book.open && ERP_DECLARATION_PREPARE_ACTIVE && newest?.id === d.id && (d.settledOutcome !== null || d.declarationStatus === 'DISCARDED'),
            },
            approveBlockedBecause: approves && made && d.declarationStatus === 'PENDING_APPROVAL' ? 'SAME_PERSON' : null,
        };
    });
}

/** One person's record as the form lists it, with what the authority said of it. */
export async function readDeclarationRecord(ctx: RequestContext, declarationId: string, recordId: string, locale: SheetLocale): Promise<PersonRef & { readonly id: string; readonly code: RecordCode; readonly result: FiledResult; readonly resultCodes: readonly string[]; readonly acceptedReference: string | null; readonly fields: readonly RecordField[] }> {
    await assertPayrollRead(ctx, 'ErpDeclaration', declarationId);
    return runInTenantContext(ctx, async (db) => {
        const d = await readDeclarationInTx(db, ctx, declarationId);
        const r = isErpRecordId(recordId) ? await db.erpDeclarationRecord.findFirst({ where: { id: recordId, declarationId: d.id, tenantId: ctx.tenantId } }) : null;
        if (!r) throw notFound('Record not found.', { reason: 'ERP_HR_NOT_FOUND' });
        await recordRead(db, ctx, 'ErpDeclaration', d.id, 'erp_declaration_record_read', { recordId: r.id });
        return {
            ...(await peopleInTx(db, ctx.tenantId, [r.employmentId]))(r.employmentId), id: r.id, code: r.recordCode as RecordCode, result: r.recordResult as FiledResult, resultCodes: r.resultCodes,
            acceptedReference: r.acceptedReference, fields: recordFields(JSON.parse(r.recordPayload) as D1Record, r.recordCode as RecordCode, locale),
        };
    });
}

export interface MonthReconciliation {
    readonly bookId: string;
    readonly declarationKind: DeclarationKind;
    readonly periodLabel: string;
    readonly disputed: boolean;
    /** Each liability four ways: what payroll owes, what the accepted records give, what the accepted columns state, and the payroll less the columns. */
    readonly liabilities: ReadonlyArray<{ readonly liability: PayrollLiability; readonly payroll: string; readonly acceptedRecords: string | null; readonly acceptedColumns: string; readonly difference: string }>;
    /** Every person payroll holds for the month, and whether the authority holds them. Empty for withheld tax. */
    readonly people: ReadonlyArray<PersonRef & { readonly state: 'ACCEPTED' | 'CHANGED_SINCE' | 'REFUSED' | 'NOT_ACCEPTED'; readonly acceptedReference: string | null; readonly resultCodes: readonly string[] }>;
    /** Everything payroll says was accepted, and nobody and nothing is left. False over a month with nothing in it. */
    readonly reconciled: boolean;
    readonly declarations: readonly DeclarationSummary[];
}

/** A month as payroll has it against both views of what was filed. */
export async function readDeclarationMonth(ctx: RequestContext, q: { readonly bookId: string; readonly declarationKind: DeclarationKind; readonly periodLabel: string }, now = new Date()): Promise<MonthReconciliation> {
    await assertPayrollRead(ctx, 'ErpDeclaration');
    const kind = requireOneOf(q.declarationKind, DECLARATION_KINDS, 'declarationKind');
    const periodLabel = requireMonth(q.periodLabel, 'periodLabel');
    return runInTenantContext(ctx, async (db) => {
        const book = await readPayrollBookInTx(db, ctx, q.bookId, false);
        const month: DeclarationMonthKey = { bookId: book.id, kind, periodLabel };
        const source = await declarationSourceInTx(db, ctx.tenantId, month, { increaseBasis: null, permitted: true }, sofiaDay(now));
        const filed = await filedBeforeInTx(db, ctx.tenantId, month);
        const rows = await db.erpDeclaration.findMany({ where: { tenantId: ctx.tenantId, bookId: book.id, declarationKind: kind, periodLabel }, orderBy: { sequence: 'desc' }, take: 200, select: declarationSelect });
        const held = acceptedRecords(filed.flatMap((f) => f.records));
        const inRecords = sumD6([...held.values()].flat().map(contributionsOf));
        const inColumns = sumD6(acceptedColumns(filed.flatMap((f) => f.columns)).map((c) => c.amounts));
        const owed = source?.compose.payroll ?? ZERO_D6;
        const left = source ? composeDeclaration(source.compose) : null;
        const waiting = new Set(left?.records.map((r) => r.employmentId) ?? []);
        const ids = [...new Set([...(source?.compose.people.map((p) => p.employmentId) ?? []), ...(source?.compose.leftOut ?? []), ...held.keys()])];
        const person = await peopleInTx(db, ctx.tenantId, ids);
        const newest = new Map(filed.flatMap((f) => f.records).map((r) => [r.employmentId, r]));
        const refused = new Map(ids.length === 0 ? [] : (await db.erpDeclarationRecord.findMany({
            where: { tenantId: ctx.tenantId, declarationId: { in: filed.map((f) => f.id) }, recordResult: 'REJECTED' }, orderBy: { createdAt: 'asc' }, select: { employmentId: true, resultCodes: true }, take: 20_000,
        })).map((r) => [r.employmentId, r.resultCodes]));
        const people = ids.map((id) => {
            const reference = filed.flatMap((f) => f.records).filter((r) => r.employmentId === id && r.accepted).at(-1)?.acceptedReference ?? null;
            const state = held.has(id) ? (waiting.has(id) ? 'CHANGED_SINCE' as const : 'ACCEPTED' as const) : newest.has(id) && refused.has(id) ? 'REFUSED' as const : 'NOT_ACCEPTED' as const;
            return { ...person(id), state, acceptedReference: held.has(id) ? reference : null, resultCodes: state === 'REFUSED' ? (refused.get(id) ?? []) : [] };
        }).sort((a, b) => a.employmentNumber.localeCompare(b.employmentNumber));
        const fields = FIELDS_OF_KIND[kind];
        const numbered = await numberedInTx(db, ctx.tenantId, rows);
        await recordRead(db, ctx, 'ErpBook', book.id, 'erp_declaration_month_read', { declarationKind: kind, periodLabel });
        return {
            bookId: book.id, declarationKind: kind, periodLabel, disputed: await isDisputedInTx(db, ctx.tenantId, month),
            liabilities: fields.map((f) => ({
                liability: D6_LIABILITY[f], payroll: minorAsText(owed[f]), acceptedRecords: kind === 'TAX' ? null : minorAsText(inRecords[f]), acceptedColumns: minorAsText(inColumns[f]),
                difference: minorAsText(owed[f] - inColumns[f]),
            })),
            people: kind === 'TAX' ? [] : people,
            reconciled: source !== null && fields.every((f) => owed[f] === inColumns[f] && (kind === 'TAX' || owed[f] === inRecords[f]))
                && (kind === 'TAX' ? owed.incomeTaxMinor > 0 : people.length > 0 && people.every((p) => p.state === 'ACCEPTED')),
            declarations: rows.map((d) => summaryOf(d, new Map(), numbered)),
        };
    }, PAY_RUN_TX);
}

/** Every try at filing one certificate, the newest first. It says nothing of the illness. */
export async function listCertificateAttempts(ctx: RequestContext, certificateId: string, now = new Date()): Promise<{ readonly attempts: readonly AttemptView[]; readonly dispatchActive: boolean }> {
    await assertMayFile(ctx, 'NOI', 'ErpNoiCertificate', certificateId);
    return runInTenantContext(ctx, async (db) => {
        await readCertificateInTx(db, ctx, certificateId);
        const rows = await db.erpDeclarationAttempt.findMany({ where: { tenantId: ctx.tenantId, certificateId }, orderBy: { attemptNo: 'desc' }, take: 100, select: attemptSelect });
        return { attempts: rows.map((a) => attemptView(a, now)), dispatchActive: ERP_DECLARATION_DISPATCH_ACTIVE };
    });
}

/** What a person files from. Only an approved declaration has one. */
export async function exportDeclarationSheet(ctx: RequestContext, declarationId: string, form: 'D1' | 'D6', locale: SheetLocale): Promise<{ readonly csv: string; readonly filename: string }> {
    await assertPayrollRead(ctx, 'ErpDeclaration', declarationId);
    return runInTenantContext(ctx, async (db) => {
        const d = await readDeclarationInTx(db, ctx, declarationId);
        if (d.declarationStatus !== 'APPROVED') throw new ConflictError('Only an approved declaration is filed.', { reason: 'ERP_DECLARATION_NOT_APPROVED' });
        await assertContentIntactInTx(db, ctx.tenantId, { id: d.id });
        const where = { tenantId: ctx.tenantId, declarationId: d.id };
        const rows = form === 'D1'
            ? recordSheet((await db.erpDeclarationRecord.findMany({ where, orderBy: { recordPosition: 'asc' }, take: 20_000, select: { recordCode: true, recordPayload: true } }))
                .map((r) => ({ recordCode: r.recordCode as RecordCode, record: JSON.parse(r.recordPayload) as D1Record })), locale)
            : columnSheet((await db.erpDeclarationColumn.findMany({ where, orderBy: { columnPosition: 'asc' }, take: 4 })).map(columnOf), locale);
        if (rows.length === 1) throw new ConflictError('This declaration holds nothing for that form.', { reason: 'ERP_DECLARATION_FORM_EMPTY' });
        await recordRead(db, ctx, 'ErpDeclaration', d.id, 'erp_declaration_sheet_exported', { form });
        return { csv: toCsv(markedRows(rows, await isErpRehearsalInTx(db, ctx.tenantId))), filename: `declaration-${form === 'D1' ? '1' : '6'}-${d.periodLabel}-${d.sequence}.csv` };
    });
}

/** The file НАП's program would read. Refused by name until its layout can be checked. */
export async function exportDeclarationFile(ctx: RequestContext, declarationId: string): Promise<never> {
    await assertPayrollRead(ctx, 'ErpDeclaration', declarationId);
    throw new ConflictError('ERP writes no file for НАП yet: its layout could not be checked. File from the control sheet.', { reason: 'ERP_DECLARATION_LAYOUT_NOT_PINNED' });
}
