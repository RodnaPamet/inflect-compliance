/**
 * A declared month whose filing is in doubt (Inflect Business P24). While one
 * is open, nothing that month's declarations owe is submitted, approved or
 * released for payment. Opening and closing one moves no payment by itself.
 *
 * Whoever prepares payroll opens it. Somebody who prepared and submitted none
 * of the month's declarations closes it, and says why: they would otherwise
 * settle a doubt about their own figures.
 */
import type { Prisma } from '@prisma/client';
import type { PrismaTx } from '@/lib/db-context';
import { runInTenantContext, runInTenantReadContext } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { DECLARATION_KINDS, DISPUTE_CLOSE_CODES, DISPUTE_OPEN_CODES, type DeclarationKind, type DisputeCloseCode, type DisputeOpenCode } from '@/lib/erp/declarations/contract';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { lockErpBook } from '../../bank-accounts';
import { erpStaleVersion, isErpRecordId } from '../../policy';
import { assertPayrollApprove, assertPayrollPrepare, assertPayrollRead, lockPayrollInTx } from '../payroll/gate';
import { invalidField, mayApprovePayroll, mayPreparePayroll, readPayrollBookInTx, requireMonth, requireOneOf } from '../payroll/setup';
import { actorId, memberNamesInTx } from '../records';
import { refuseHr } from '../policy';

export interface DeclarationMonth {
    readonly bookId: string;
    readonly declarationKind: DeclarationKind;
    /** `YYYY-MM`. */
    readonly periodLabel: string;
}

const disputeSelect = {
    id: true, bookId: true, declarationKind: true, periodLabel: true, openCode: true, openedByUserId: true, openedAt: true,
    closeCode: true, disputeNote: true, closedByUserId: true, closedAt: true, version: true,
} satisfies Prisma.ErpDeclarationDisputeSelect;
type DisputeRow = Prisma.ErpDeclarationDisputeGetPayload<{ select: typeof disputeSelect }>;

/** The newest a list holds. A month is in doubt a few times at most. */
const DISPUTES_MAX = 200;
/** One month is sent again a few times, never this often. */
const MONTH_DECLARATIONS_MAX = 200;

const monthWhere = (tenantId: string, m: DeclarationMonth) => ({ tenantId, bookId: m.bookId, declarationKind: m.declarationKind, periodLabel: m.periodLabel });

export function requireDeclarationMonth(m: DeclarationMonth): DeclarationMonth {
    return { bookId: m.bookId, declarationKind: requireOneOf(m.declarationKind, DECLARATION_KINDS, 'declarationKind'), periodLabel: requireMonth(m.periodLabel, 'periodLabel') };
}

/** Which of these months are in doubt now, as `kind:month`. */
export async function disputedMonthsInTx(db: PrismaTx, tenantId: string, bookId: string, periodLabels: readonly string[]): Promise<ReadonlySet<string>> {
    const months = [...new Set(periodLabels)];
    if (months.length === 0) return new Set();
    const open = await db.erpDeclarationDispute.findMany({
        where: { tenantId, bookId, periodLabel: { in: months }, closedAt: null }, select: { declarationKind: true, periodLabel: true }, take: months.length * DECLARATION_KINDS.length,
    });
    return new Set(open.map((d) => `${d.declarationKind}:${d.periodLabel}`));
}

/**
 * Put a month in doubt, or find it in doubt already. It takes the payroll lock
 * and then the book's, so a payment being released at the same moment is
 * either gone before or stopped. Call it before locking any payment row.
 */
export async function openDisputeInTx(
    db: PrismaTx, ctx: RequestContext, month: DeclarationMonth, openCode: DisputeOpenCode = 'RESULT_UNCLEAR',
): Promise<{ readonly id: string; readonly opened: boolean }> {
    await lockPayrollInTx(db, ctx.tenantId, month.bookId);
    await lockErpBook(db, month.bookId);
    const open = await db.erpDeclarationDispute.findFirst({ where: { ...monthWhere(ctx.tenantId, month), closedAt: null }, select: { id: true } });
    if (open) return { id: open.id, opened: false };
    const made = await db.erpDeclarationDispute.create({ data: { ...monthWhere(ctx.tenantId, month), openCode, openedByUserId: actorId(ctx) }, select: { id: true } });
    await logEvent(db, ctx, {
        action: 'ERP_DECLARATION_DISPUTE_OPENED', entityType: 'ErpDeclarationDispute', entityId: made.id,
        detailsJson: { category: 'custom', event: 'erp_declaration_dispute_opened', bookId: month.bookId, declarationKind: month.declarationKind, periodLabel: month.periodLabel, openCode },
    });
    return { id: made.id, opened: true };
}

/** Whoever prepared or submitted a declaration of the month. */
async function madeByInTx(db: PrismaTx, tenantId: string, month: DeclarationMonth): Promise<ReadonlySet<string>> {
    const rows = await db.erpDeclaration.findMany({
        where: monthWhere(tenantId, month), select: { preparedByUserId: true, submittedByUserId: true }, take: MONTH_DECLARATIONS_MAX,
    });
    return new Set(rows.flatMap((r) => [r.preparedByUserId, ...(r.submittedByUserId === null ? [] : [r.submittedByUserId])]));
}

async function viewsInTx(db: PrismaTx, ctx: RequestContext, rows: readonly DisputeRow[]) {
    const names = await memberNamesInTx(db, ctx.tenantId, rows.flatMap((r) => [r.openedByUserId, r.closedByUserId]));
    const approver = mayApprovePayroll(ctx);
    // One read per open month: a list holds a few of them.
    const mine = new Set<string>();
    if (approver) {
        const open = rows.filter((r) => r.closedAt === null);
        const made = open.length === 0 ? [] : await db.erpDeclaration.findMany({
            where: {
                tenantId: ctx.tenantId, bookId: { in: [...new Set(open.map((r) => r.bookId))] }, periodLabel: { in: [...new Set(open.map((r) => r.periodLabel))] },
                OR: [{ preparedByUserId: actorId(ctx) }, { submittedByUserId: actorId(ctx) }],
            },
            select: { bookId: true, declarationKind: true, periodLabel: true }, distinct: ['bookId', 'declarationKind', 'periodLabel'], take: DISPUTES_MAX * DECLARATION_KINDS.length,
        });
        for (const m of made) mine.add(`${m.bookId}:${m.declarationKind}:${m.periodLabel}`);
    }
    return rows.map((r) => ({
        id: r.id, bookId: r.bookId, declarationKind: r.declarationKind as DeclarationKind, periodLabel: r.periodLabel,
        openCode: r.openCode as DisputeOpenCode, openedAt: r.openedAt.toISOString(), openedBy: names.get(r.openedByUserId) ?? null, openedByUserId: r.openedByUserId,
        open: r.closedAt === null, closeCode: r.closeCode as DisputeCloseCode | null, note: r.disputeNote, closedAt: r.closedAt?.toISOString() ?? null,
        closedBy: r.closedByUserId === null ? null : (names.get(r.closedByUserId) ?? null), closedByUserId: r.closedByUserId, version: r.version,
        can: { close: r.closedAt === null && approver && !mine.has(`${r.bookId}:${r.declarationKind}:${r.periodLabel}`) },
    }));
}
export type DeclarationDisputeView = Awaited<ReturnType<typeof viewsInTx>>[number];

export interface DeclarationDisputesQuery {
    readonly bookId: string;
    readonly declarationKind?: DeclarationKind;
    readonly periodLabel?: string;
    readonly state?: 'OPEN' | 'CLOSED';
}

/** A book's disputes, newest first. */
export async function listDeclarationDisputes(ctx: RequestContext, q: DeclarationDisputesQuery) {
    await assertPayrollRead(ctx, 'ErpDeclarationDispute');
    return runInTenantReadContext(ctx, async (db) => {
        const book = await readPayrollBookInTx(db, ctx, q.bookId, false);
        const rows = await db.erpDeclarationDispute.findMany({
            where: {
                tenantId: ctx.tenantId, bookId: book.id, ...(q.declarationKind === undefined ? {} : { declarationKind: requireOneOf(q.declarationKind, DECLARATION_KINDS, 'declarationKind') }),
                ...(q.periodLabel === undefined ? {} : { periodLabel: requireMonth(q.periodLabel, 'periodLabel') }),
                ...(q.state === undefined ? {} : { closedAt: q.state === 'OPEN' ? null : { not: null } }),
            },
            orderBy: [{ openedAt: 'desc' }, { id: 'desc' }], select: disputeSelect, take: DISPUTES_MAX + 1,
        });
        return {
            bookId: book.id, items: await viewsInTx(db, ctx, rows.slice(0, DISPUTES_MAX)), truncated: rows.length > DISPUTES_MAX,
            can: { open: book.open && mayPreparePayroll(ctx) },
        };
    });
}

const disputeGone = () => notFound('Dispute not found.', { reason: 'ERP_HR_NOT_FOUND' });

async function readDisputeInTx(db: PrismaTx, ctx: RequestContext, disputeId: string): Promise<DisputeRow> {
    const row = isErpRecordId(disputeId) ? await db.erpDeclarationDispute.findFirst({ where: { id: disputeId, tenantId: ctx.tenantId }, select: disputeSelect }) : null;
    if (!row) throw disputeGone();
    return row;
}

export async function readDeclarationDispute(ctx: RequestContext, disputeId: string): Promise<DeclarationDisputeView> {
    await assertPayrollRead(ctx, 'ErpDeclarationDispute', disputeId);
    return runInTenantReadContext(ctx, async (db) => (await viewsInTx(db, ctx, [await readDisputeInTx(db, ctx, disputeId)]))[0]);
}

export interface DisputeReceipt {
    readonly dispute: DeclarationDisputeView;
    readonly replayed: boolean;
}

/** Say that a month's filing is in doubt. One already in doubt stays as it is. */
export async function openDeclarationDispute(ctx: RequestContext, input: DeclarationMonth & { readonly openCode: DisputeOpenCode }): Promise<DisputeReceipt> {
    await assertPayrollPrepare(ctx, 'ErpDeclarationDispute');
    const month = requireDeclarationMonth(input);
    const openCode = requireOneOf(input.openCode, DISPUTE_OPEN_CODES, 'openCode');
    return runInTenantContext(ctx, async (db) => {
        await readPayrollBookInTx(db, ctx, month.bookId, true);
        const declared = await db.erpDeclaration.findFirst({ where: { ...monthWhere(ctx.tenantId, month), declarationStatus: { not: 'DISCARDED' } }, select: { id: true } });
        if (!declared) throw new ConflictError('This month has no declaration to dispute.', { reason: 'ERP_DECLARATION_MISSING' });
        const { id, opened } = await openDisputeInTx(db, ctx, month, openCode);
        return { dispute: (await viewsInTx(db, ctx, [await readDisputeInTx(db, ctx, id)]))[0], replayed: !opened };
    });
}

export interface CloseDisputeInput {
    readonly expectedVersion: number;
    readonly closeCode: DisputeCloseCode;
    /** What settled it. Kept encrypted, and in no audit row. */
    readonly note: string;
}

export async function closeDeclarationDispute(ctx: RequestContext, disputeId: string, input: CloseDisputeInput): Promise<DisputeReceipt> {
    await assertPayrollApprove(ctx, 'ErpDeclarationDispute', disputeId);
    const closeCode = requireOneOf(input.closeCode, DISPUTE_CLOSE_CODES, 'closeCode');
    const note = sanitizePlainText(input.note ?? '').trim();
    if (note.length < 3 || note.length > 2000) throw badRequest('Say what settled it, in 3 to 2000 characters.', invalidField('note'));
    const first = await runInTenantReadContext(ctx, (db) => readDisputeInTx(db, ctx, disputeId));
    const month: DeclarationMonth = { bookId: first.bookId, declarationKind: first.declarationKind as DeclarationKind, periodLabel: first.periodLabel };
    const done = await runInTenantContext(ctx, async (db): Promise<DisputeReceipt | null> => {
        await lockPayrollInTx(db, ctx.tenantId, month.bookId);
        await lockErpBook(db, month.bookId);
        const now = await readDisputeInTx(db, ctx, disputeId);
        const view = async (row: DisputeRow) => (await viewsInTx(db, ctx, [row]))[0];
        if (now.version === input.expectedVersion + 1 && now.closedByUserId === ctx.userId && now.closeCode === closeCode) return { dispute: await view(now), replayed: true };
        if (now.version !== input.expectedVersion) throw erpStaleVersion('dispute', await view(now));
        if (now.closedAt !== null) throw new ConflictError('This dispute was already closed.', { reason: 'ERP_DECLARATION_DISPUTE_CLOSED' });
        if ((await madeByInTx(db, ctx.tenantId, month)).has(actorId(ctx))) return null;
        if (closeCode === 'RECONCILED') {
            const newest = await db.erpDeclaration.findFirst({
                where: { ...monthWhere(ctx.tenantId, month), declarationStatus: 'APPROVED' }, orderBy: { sequence: 'desc' }, select: { settledOutcome: true },
            });
            if (newest?.settledOutcome !== 'ACCEPTED') {
                throw new ConflictError('The newest declaration of this month was not accepted. Close the dispute with another reason.', { reason: 'ERP_DECLARATION_NOT_ACCEPTED', field: 'closeCode' });
            }
        }
        await db.erpDeclarationDispute.update({
            where: { id: now.id, version: now.version },
            data: { closeCode, disputeNote: note, closedByUserId: actorId(ctx), closedAt: new Date(), version: { increment: 1 } }, select: { id: true },
        });
        await logEvent(db, ctx, {
            action: 'ERP_DECLARATION_DISPUTE_CLOSED', entityType: 'ErpDeclarationDispute', entityId: now.id,
            detailsJson: { category: 'custom', event: 'erp_declaration_dispute_closed', ...month, closeCode },
        });
        return { dispute: await view(await readDisputeInTx(db, ctx, disputeId)), replayed: false };
    });
    // Refused outside, so the denial is recorded.
    return done ?? refuseHr(ctx, 'ErpDeclarationDispute', disputeId, 'ERP_DECLARATION_SECOND_PERSON');
}
