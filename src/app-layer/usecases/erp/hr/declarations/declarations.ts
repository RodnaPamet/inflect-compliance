/**
 * Preparing, submitting, approving and putting aside a month's declaration
 * (Inflect Business P24.1).
 *
 * A declaration holds only what the authority has not accepted yet, frozen as
 * it was prepared. Whoever prepared or submitted it never approves it, and the
 * approval works everything out again: a source that moved meanwhile refuses.
 * Approving writes what the month owes. It files nothing and pays nothing.
 */
import type { Prisma } from '@prisma/client';
import type { PrismaTx } from '@/lib/db-context';
import { runInTenantContext, runInTenantReadContext } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { logEvent } from '@/app-layer/events/audit';
import { ConflictError, notFound } from '@/lib/errors/types';
import { canonicalJson } from '@/lib/canonical-json';
import { dayAsDate } from '@/lib/erp/books';
import { ERP_DECLARATION_PREPARE_ACTIVE } from '@/lib/erp/declarations/brakes';
import type { ComposedDeclaration } from '@/lib/erp/declarations/compose';
import {
    D6_LIABILITY, DECLARATION_DISCARD_CODES, DECLARATION_KINDS, FIELDS_OF_KIND, INCREASE_BASES, warningCodesOf,
    type DeclarationDiscardCode, type DeclarationKind, type DeclarationStatus, type IncreaseBasis,
} from '@/lib/erp/declarations/contract';
import { declarationRulesOf } from '@/lib/erp/declarations/deadlines';
import { DECLARATION_PAYMENT_SOURCE, declarationPaymentKey } from '@/lib/erp/declarations/payments';
import { keyOf } from '@/lib/erp/declarations/record';
import { ERP_PAYROLL_DECLARATIONS_ACTIVE } from '@/lib/erp/payroll/brakes';
import { assertErpCommandId, erpFingerprint, erpStaleVersion, isErpRecordId } from '../../policy';
import { sofiaDay } from '../../tax-support';
import { holdsHrKey, refuseHr } from '../policy';
import { assertPayrollApprove, assertPayrollPrepare, lockPayrollInTx } from '../payroll/gate';
import { PAY_RUN_TX } from '../payroll/runs';
import { readPayrollBookInTx, requireMonth, requireOneOf, requireReference } from '../payroll/setup';
import { actorId } from '../records';
import { asDeclarationRefusal, assertStoredContent, declarationDigest } from './guards';
import { PAY_RUN_PEOPLE_MAX } from '../payroll/inputs';
import { composeDeclaration, contentHashOf, declarationSourceInTx, MONTH_DECLARATIONS_MAX, type DeclarationMonthKey } from './sources';
import { assertErpEffectsOpenInTx } from '../../cutover/authority';

export const declarationSelect = {
    id: true, bookId: true, declarationKind: true, periodLabel: true, sequence: true, declarationStatus: true, settledOutcome: true, settledAt: true, dueOn: true,
    sourceHash: true, contentHash: true, rulesCode: true, sourceRunIds: true, peopleCount: true, recordCount: true, columnCount: true, findingsJson: true, blockerCount: true,
    warningCodes: true, acceptedWarnings: true, increaseBasis: true, permissionReference: true, preparedByUserId: true, submittedByUserId: true, submittedAt: true,
    decidedByUserId: true, decidedAt: true, discardCode: true, commandHash: true, version: true, createdAt: true,
} satisfies Prisma.ErpDeclarationSelect;
export type DeclarationRow = Prisma.ErpDeclarationGetPayload<{ select: typeof declarationSelect }>;

export const monthOf = (d: Pick<DeclarationRow, 'bookId' | 'declarationKind' | 'periodLabel'>): DeclarationMonthKey =>
    ({ bookId: d.bookId, kind: d.declarationKind as DeclarationKind, periodLabel: d.periodLabel });

export async function readDeclarationInTx(db: PrismaTx, ctx: RequestContext, declarationId: string): Promise<DeclarationRow> {
    const row = isErpRecordId(declarationId) ? await db.erpDeclaration.findFirst({ where: { id: declarationId, tenantId: ctx.tenantId }, select: declarationSelect }) : null;
    if (!row) throw notFound('Declaration not found.', { reason: 'ERP_HR_NOT_FOUND' });
    return row;
}

/** What a write answers: where the declaration stands, never a figure. */
export interface DeclarationReceipt {
    readonly id: string;
    readonly sequence: number;
    readonly status: DeclarationStatus;
    readonly version: number;
    readonly contentHash: string;
    readonly blockerCount: number;
    readonly warningCodes: readonly string[];
    readonly replayed: boolean;
}
export function declarationReceipt(d: DeclarationRow, replayed = false): DeclarationReceipt {
    return {
        id: d.id, sequence: d.sequence, status: d.declarationStatus as DeclarationStatus, version: d.version, contentHash: d.contentHash, blockerCount: d.blockerCount,
        warningCodes: d.warningCodes, replayed,
    };
}

export async function isDisputedInTx(db: PrismaTx, tenantId: string, m: DeclarationMonthKey): Promise<boolean> {
    return (await db.erpDeclarationDispute.count({ where: { tenantId, bookId: m.bookId, declarationKind: m.kind, periodLabel: m.periodLabel, closedAt: null } })) > 0;
}
export const disputed = () =>
    new ConflictError('This month\'s filing is in doubt. A payroll approver reviews it before anything more is filed.', { reason: 'ERP_DECLARATION_DISPUTED' });

export interface PrepareDeclarationInput {
    readonly bookId: string;
    readonly declarationKind: DeclarationKind;
    /** The service month, or the month the tax was withheld in. */
    readonly periodLabel: string;
    /** What more pay accrued after the 25th is. Asked for only when there is some. */
    readonly increaseBasis?: IncreaseBasis | null;
    /** The authority's permission to correct after the last free day. */
    readonly permissionReference?: string | null;
    readonly commandId: string;
}

const choicesOf = (d: { readonly increaseBasis: string | null; readonly permissionReference: string | null }) =>
    ({ increaseBasis: d.increaseBasis as IncreaseBasis | null, permitted: d.permissionReference !== null });

export async function prepareDeclaration(ctx: RequestContext, input: PrepareDeclarationInput, now = new Date()): Promise<DeclarationReceipt> {
    await assertPayrollPrepare(ctx, 'ErpDeclaration');
    const kind = requireOneOf(input.declarationKind, DECLARATION_KINDS, 'declarationKind');
    const periodLabel = requireMonth(input.periodLabel, 'periodLabel');
    const increaseBasis = input.increaseBasis == null ? null : requireOneOf(input.increaseBasis, INCREASE_BASES, 'increaseBasis');
    const permissionReference = input.permissionReference == null ? null : requireReference(input.permissionReference, 'permissionReference');
    const commandId = assertErpCommandId(input.commandId);
    const commandHash = erpFingerprint({ bookId: input.bookId, kind, periodLabel, increaseBasis, permissionReference, by: ctx.userId });
    return asDeclarationRefusal(() => runInTenantContext(ctx, async (db) => {
        const book = await readPayrollBookInTx(db, ctx, input.bookId, true);
        await lockPayrollInTx(db, ctx.tenantId, book.id);
        const before = await db.erpDeclaration.findFirst({ where: { tenantId: ctx.tenantId, commandId }, select: declarationSelect });
        if (before) {
            if (before.commandHash !== commandHash) throw new ConflictError('This command id was used for something else.', { reason: 'ERP_COMMAND_REUSED' });
            return declarationReceipt(before, true);
        }
        if (!ERP_DECLARATION_PREPARE_ACTIVE || !ERP_PAYROLL_DECLARATIONS_ACTIVE) {
            throw new ConflictError('Preparing declarations is paused. Those already prepared stay readable.', { reason: 'ERP_DECLARATION_PREPARE_PAUSED' });
        }
        const month: DeclarationMonthKey = { bookId: book.id, kind, periodLabel };
        const last = await db.erpDeclaration.findFirst({
            where: { tenantId: ctx.tenantId, bookId: book.id, declarationKind: kind, periodLabel }, orderBy: { sequence: 'desc' }, select: { id: true, sequence: true, declarationStatus: true, settledOutcome: true },
        });
        if (last && last.declarationStatus !== 'DISCARDED' && last.settledOutcome === null) {
            throw new ConflictError('A declaration of this month is not settled yet. Finish it first.', { reason: 'ERP_DECLARATION_OPEN', declarationId: last.id });
        }
        if (await isDisputedInTx(db, ctx.tenantId, month)) throw disputed();
        // What was accepted decides what is declared now.
        await assertContentIntactInTx(db, ctx.tenantId, { bookId: book.id, declarationKind: kind, periodLabel, declarationStatus: 'APPROVED' });
        const source = await declarationSourceInTx(db, ctx.tenantId, month, { increaseBasis, permitted: permissionReference !== null }, sofiaDay(now));
        if (!source) throw new ConflictError('No approved pay run says anything about this month.', { reason: 'ERP_DECLARATION_NO_PAYROLL' });
        const made = composeDeclaration(source.compose);
        const blockers = made.findings.filter((f) => f.severity === 'BLOCKER');
        if (made.records.length + made.columns.length + blockers.length === 0) {
            throw new ConflictError('Everything of this month was already accepted. There is nothing to declare.', { reason: 'ERP_DECLARATION_NOTHING_TO_DECLARE' });
        }
        const { id } = await db.erpDeclaration.create({
            data: {
                tenantId: ctx.tenantId, bookId: book.id, declarationKind: kind, periodLabel, sequence: (last?.sequence ?? 0) + 1, declarationStatus: 'DRAFT', dueOn: dayAsDate(made.dueOn),
                sourceHash: source.sourceHash, contentHash: contentHashOf(month, made), rulesCode: declarationRulesOf(periodLabel).code, rulesHash: erpFingerprint(declarationRulesOf(periodLabel)),
                sourceRunIds: [...source.runIds], peopleCount: source.peopleCount, recordCount: made.records.length, columnCount: made.columns.length,
                findingsJson: made.findings as unknown as Prisma.InputJsonValue, blockerCount: blockers.length, warningCodes: warningCodesOf(made.findings), acceptedWarnings: [],
                increaseBasis, permissionReference, preparedByUserId: actorId(ctx), commandId, commandHash,
            },
            select: { id: true },
        });
        await writeContentInTx(db, ctx.tenantId, id, made);
        await auditDeclaration(db, ctx, 'PREPARED', id, month, { recordCount: made.records.length, columnCount: made.columns.length, blockerCount: blockers.length });
        return declarationReceipt(await readDeclarationInTx(db, ctx, id));
    }, PAY_RUN_TX));
}

async function writeContentInTx(db: PrismaTx, tenantId: string, declarationId: string, made: ComposedDeclaration): Promise<void> {
    if (made.records.length > 0) {
        await db.erpDeclarationRecord.createMany({
            data: made.records.map((r, i) => ({
                tenantId, declarationId, employmentId: r.employmentId, recordPosition: i + 1, recordCode: r.recordCode, recordPayload: canonicalJson(r.record),
                recordHash: declarationDigest('record', r), recordKeyHash: declarationDigest('record-key', keyOf(r.record)), resultCodes: [],
            })),
        });
    }
    if (made.columns.length > 0) {
        await db.erpDeclarationColumn.createMany({
            data: made.columns.map((c, i) => ({
                tenantId, declarationId, columnPosition: i + 1, columnCode: c.columnCode, paymentCode: c.paymentCode, columnMonth: c.columnMonth, columnDay: dayAsDate(c.columnDay),
                columnPayload: canonicalJson(c.amounts), columnHash: declarationDigest('column', c), resultCodes: [],
            })),
        });
    }
}

/** Who did what to which month. Never how much, and never how many a small month pays. */
export async function auditDeclaration(db: PrismaTx, ctx: RequestContext, verb: string, id: string, m: DeclarationMonthKey, facts: Record<string, string | number | boolean | null> = {}): Promise<void> {
    await logEvent(db, ctx, {
        action: `ERP_DECLARATION_${verb}`, entityType: 'ErpDeclaration', entityId: id,
        detailsJson: { category: 'custom', event: `erp_declaration_${verb.toLowerCase()}`, bookId: m.bookId, declarationKind: m.kind, periodLabel: m.periodLabel, ...facts },
    });
}

/** The stored records and columns of these declarations are the ones that were prepared. */
export async function assertContentIntactInTx(db: PrismaTx, tenantId: string, where: Prisma.ErpDeclarationWhereInput): Promise<void> {
    const held = await db.erpDeclaration.findMany({
        where: { ...where, tenantId }, orderBy: { sequence: 'asc' }, take: MONTH_DECLARATIONS_MAX,
        select: {
            recordCount: true, columnCount: true,
            records: { select: { employmentId: true, recordCode: true, recordPayload: true, recordHash: true }, take: PAY_RUN_PEOPLE_MAX * 2 },
            columns: { select: { columnCode: true, paymentCode: true, columnMonth: true, columnDay: true, columnPayload: true, columnHash: true }, take: 4 },
        },
    });
    for (const d of held) assertStoredContent(d, d.records, d.columns);
}

/** Whether the declaration still says what its sources do. */
export async function isCurrentInTx(db: PrismaTx, ctx: RequestContext, d: DeclarationRow, now: Date): Promise<boolean> {
    const month = monthOf(d);
    const source = await declarationSourceInTx(db, ctx.tenantId, month, choicesOf(d), sofiaDay(now), d.sequence);
    if (!source || source.sourceHash !== d.sourceHash) return false;
    const again = composeDeclaration(source.compose);
    return contentHashOf(month, again) === d.contentHash && !again.findings.some((f) => f.severity === 'BLOCKER');
}
export const sourceChanged = () => new ConflictError('The payroll or a person\'s details changed since this was prepared. Put it aside and prepare it again.', { reason: 'ERP_DECLARATION_SOURCE_CHANGED' });
const wrongStep = () => new ConflictError('This declaration is not at that step.', { reason: 'ERP_DECLARATION_STEP' });

/** The declaration under its payroll's lock, at the version the caller read, or as this very act by them left it. */
async function lockedInTx(db: PrismaTx, ctx: RequestContext, declarationId: string, expectedVersion: number, inEffect: (d: DeclarationRow) => boolean) {
    await lockPayrollInTx(db, ctx.tenantId, (await readDeclarationInTx(db, ctx, declarationId)).bookId);
    const d = await readDeclarationInTx(db, ctx, declarationId);
    if (d.version === expectedVersion + 1 && inEffect(d)) return { d, replayed: true };
    if (d.version !== expectedVersion) throw erpStaleVersion('declaration', declarationReceipt(d));
    return { d, replayed: false };
}

async function moveInTx(db: PrismaTx, ctx: RequestContext, d: DeclarationRow, data: Prisma.ErpDeclarationUncheckedUpdateInput): Promise<DeclarationRow> {
    await db.erpDeclaration.update({ where: { id: d.id, version: d.version }, data: { ...data, version: d.version + 1 }, select: { id: true } });
    return readDeclarationInTx(db, ctx, d.id);
}

export async function submitDeclaration(ctx: RequestContext, declarationId: string, input: { readonly expectedVersion: number }, now = new Date()): Promise<DeclarationReceipt> {
    await assertPayrollPrepare(ctx, 'ErpDeclaration', declarationId);
    return asDeclarationRefusal(() => runInTenantContext(ctx, async (db) => {
        const { d, replayed } = await lockedInTx(db, ctx, declarationId, input.expectedVersion, (x) => x.declarationStatus === 'PENDING_APPROVAL' && x.submittedByUserId === ctx.userId);
        if (replayed) return declarationReceipt(d, true);
        if (d.declarationStatus !== 'DRAFT') throw wrongStep();
        if (d.blockerCount > 0) throw new ConflictError('Settle every blocking point first, then prepare the declaration again.', { reason: 'ERP_DECLARATION_BLOCKED' });
        await assertContentIntactInTx(db, ctx.tenantId, { id: d.id });
        if (!(await isCurrentInTx(db, ctx, d, now))) throw sourceChanged();
        const row = await moveInTx(db, ctx, d, { declarationStatus: 'PENDING_APPROVAL', submittedByUserId: actorId(ctx), submittedAt: now });
        await auditDeclaration(db, ctx, 'SUBMITTED', d.id, monthOf(d));
        return declarationReceipt(row);
    }, PAY_RUN_TX));
}

export interface ApproveDeclarationInput {
    readonly expectedVersion: number;
    /** The hash of the content the approver was shown. */
    readonly contentHash: string;
    /** Every warning, accepted by its code. */
    readonly acceptedWarnings: readonly string[];
}

export async function approveDeclaration(ctx: RequestContext, declarationId: string, input: ApproveDeclarationInput, now = new Date()): Promise<DeclarationReceipt> {
    await assertPayrollApprove(ctx, 'ErpDeclaration', declarationId);
    const peek = await runInTenantReadContext(ctx, (db) => readDeclarationInTx(db, ctx, declarationId));
    if (peek.preparedByUserId === ctx.userId || peek.submittedByUserId === ctx.userId) await refuseHr(ctx, 'ErpDeclaration', declarationId, 'ERP_DECLARATION_SAME_PERSON');
    return asDeclarationRefusal(() => runInTenantContext(ctx, async (db) => {
        const { d, replayed } = await lockedInTx(db, ctx, declarationId, input.expectedVersion, (x) =>
            x.declarationStatus === 'APPROVED' && x.decidedByUserId === ctx.userId && x.contentHash === input.contentHash);
        if (replayed) return declarationReceipt(d, true);
        if (d.declarationStatus !== 'PENDING_APPROVAL') throw wrongStep();
        const month = monthOf(d);
        if (await isDisputedInTx(db, ctx.tenantId, month)) throw disputed();
        if (d.contentHash !== input.contentHash) throw new ConflictError('These are not the figures you were shown. Read the declaration again.', { reason: 'ERP_DECLARATION_CONTENT_HASH' });
        await assertContentIntactInTx(db, ctx.tenantId, { id: d.id });
        const accepted = [...new Set(input.acceptedWarnings)].sort();
        if (canonicalJson(accepted) !== canonicalJson(d.warningCodes)) {
            throw new ConflictError('Accept each warning by name first.', { reason: 'ERP_DECLARATION_WARNINGS_NOT_ACCEPTED', warnings: d.warningCodes });
        }
        const source = await declarationSourceInTx(db, ctx.tenantId, month, choicesOf(d), sofiaDay(now), d.sequence);
        if (!source || source.sourceHash !== d.sourceHash) throw sourceChanged();
        const again = composeDeclaration(source.compose);
        if (contentHashOf(month, again) !== d.contentHash || again.findings.some((f) => f.severity === 'BLOCKER')) throw sourceChanged();
        await assertErpEffectsOpenInTx(db, ctx, { bookId: d.bookId, domain: 'PAYROLL', act: 'ISSUE' });
        const row = await moveInTx(db, ctx, d, { declarationStatus: 'APPROVED', decidedByUserId: actorId(ctx), decidedAt: now, acceptedWarnings: accepted });
        // The month's whole, not this filing's part: a later filing of the same totals owes nothing more.
        await db.erpDeclarationLiability.createMany({
            data: FIELDS_OF_KIND[month.kind].map((f) => ({ tenantId: ctx.tenantId, declarationId: d.id, liability: D6_LIABILITY[f], amountMinor: again.owed[f], dueOn: dayAsDate(again.payBy) })),
        });
        await auditDeclaration(db, ctx, 'APPROVED', d.id, month);
        return declarationReceipt(row);
    }, PAY_RUN_TX));
}

/** Put a declaration aside. An approved one only while nothing of it was ever sent. */
export async function discardDeclaration(ctx: RequestContext, declarationId: string, input: { readonly expectedVersion: number; readonly discardCode: DeclarationDiscardCode }, now = new Date()): Promise<DeclarationReceipt> {
    await (holdsHrKey(ctx, 'payroll_approve') ? assertPayrollApprove : assertPayrollPrepare)(ctx, 'ErpDeclaration', declarationId);
    const discardCode = requireOneOf(input.discardCode, DECLARATION_DISCARD_CODES, 'discardCode');
    return asDeclarationRefusal(() => runInTenantContext(ctx, async (db) => {
        const { d, replayed } = await lockedInTx(db, ctx, declarationId, input.expectedVersion, (x) =>
            x.declarationStatus === 'DISCARDED' && x.decidedByUserId === ctx.userId && x.discardCode === discardCode);
        if (replayed) return declarationReceipt(d, true);
        if (d.declarationStatus === 'DISCARDED' || d.settledOutcome !== null) throw wrongStep();
        const sent = await db.erpDeclarationAttempt.findFirst({ where: { tenantId: ctx.tenantId, declarationId: d.id, attemptStatus: { not: 'NOT_SENT' } }, select: { id: true } });
        if (sent) throw new ConflictError('An attempt to file this was made. Record what became of it.', { reason: 'ERP_DECLARATION_ATTEMPT_OPEN', attemptId: sent.id });
        if (d.declarationStatus === 'APPROVED') await refuseOrphanedPaymentsInTx(db, ctx, d);
        const row = await moveInTx(db, ctx, d, { declarationStatus: 'DISCARDED', decidedByUserId: actorId(ctx), decidedAt: now, discardCode });
        await auditDeclaration(db, ctx, 'DISCARDED', d.id, monthOf(d), { discardCode, wasApproved: d.declarationStatus === 'APPROVED' });
        return declarationReceipt(row);
    }));
}

/** Amounts to pay that only this declaration stands for are withdrawn before it goes. */
async function refuseOrphanedPaymentsInTx(db: PrismaTx, ctx: RequestContext, d: DeclarationRow): Promise<void> {
    const m = monthOf(d);
    const other = await db.erpDeclaration.count({
        where: { tenantId: ctx.tenantId, bookId: m.bookId, declarationKind: m.kind, periodLabel: m.periodLabel, declarationStatus: 'APPROVED', id: { not: d.id } },
    });
    if (other > 0) return;
    const live = await db.erpPaymentObligation.count({
        where: {
            tenantId: ctx.tenantId, bookId: m.bookId, obligationSource: DECLARATION_PAYMENT_SOURCE, obligationStatus: { in: ['PROPOSED', 'APPROVED'] },
            sourceKey: { in: FIELDS_OF_KIND[m.kind].map((f) => declarationPaymentKey(m.kind, m.periodLabel, D6_LIABILITY[f])) },
        },
    });
    if (live > 0) throw new ConflictError('Amounts to pay were proposed from this declaration. Withdraw them first.', { reason: 'ERP_DECLARATION_PAYMENTS_LIVE' });
}
