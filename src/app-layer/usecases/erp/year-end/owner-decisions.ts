/**
 * The owner's decision that adopts a year's statements and says where the
 * profit goes or how the loss is covered (Inflect Business P35.3).
 *
 * It records what the signed decision says and posts nothing: the entry that
 * moves the result is a journal of the day it was decided, and a dividend
 * owes a tax of its own that somebody declares. A decision entered wrong is
 * removed and another is recorded; both stay readable.
 */
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent, type AuditEventDetails } from '@/app-layer/events/audit';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { dateAsDay, dayAsDate } from '@/lib/erp/books';
import { storedMinors } from '@/lib/erp/statements/content';
import { allocationsFor, checkAllocations } from '@/lib/erp/year-end/rules';
import { storedAllocations, storedStatements } from '@/lib/erp/stored-json';
import { assertErpCommandId, assertErpPerson, erpFingerprint, erpStaleVersion, holdsErpKey, isErpPerson, isErpRecordId } from '../policy';
import { readStatementSetInTx, statementContentHash } from '../statements/sets';
import { cleanFiscalYear } from '../statements/source';
import { cleanEvidence, cleanPastDay } from '../statements/support';
import { asJson, lockTaxBook, readTaxBook, sofiaDay } from '../tax-support';

const decisionSelect = {
    id: true, bookId: true, fiscalYear: true, decisionNo: true, setId: true, setHash: true, resultMinor: true, allocationsJson: true, decidedOn: true, proofRef: true, proofSha256: true,
    decisionStatus: true, statedByUserId: true, removedByUserId: true, removedAt: true, commandHash: true, version: true, createdAt: true,
} as const satisfies Prisma.ErpOwnerDecisionSelect;
type DecisionRow = Prisma.ErpOwnerDecisionGetPayload<{ select: typeof decisionSelect }>;

export function ownerDecisionView(row: DecisionRow) {
    const { commandHash: _commandHash, allocationsJson, ...rest } = row;
    return { ...rest, decidedOn: dateAsDay(row.decidedOn), allocations: storedAllocations(allocationsJson) };
}

const audit = (event: string, r: DecisionRow): AuditEventDetails =>
    ({ category: 'custom', event, bookId: r.bookId, fiscalYear: r.fiscalYear, decisionNo: r.decisionNo, decisionStatus: r.decisionStatus, setId: r.setId });

/** The approved final statements a decision adopts, and the result they show. */
async function adoptableInTx(db: PrismaTx, ctx: RequestContext, bookId: string, fiscalYear: number) {
    const head = await db.erpStatementSet.findFirst({
        where: { tenantId: ctx.tenantId, bookId, fiscalYear, statementBasis: 'FINAL', setStatus: 'APPROVED', correctionRequiredAt: null }, select: { id: true, contentHash: true, createdAt: true, statementsJson: true, currency: true },
    });
    return head && { ...head, resultMinor: storedMinors(storedStatements(head.statementsJson)).get('PL.RESULT') ?? BigInt(0) };
}

export interface RecordErpOwnerDecisionInput {
    readonly commandId: string;
    readonly fiscalYear: number;
    readonly decidedOn: string;
    readonly allocations: readonly { readonly code: string; readonly minor: string }[];
    readonly proof: { readonly evidenceReference: string; readonly sha256: string };
}

export async function recordErpOwnerDecision(ctx: RequestContext, bookId: string, input: RecordErpOwnerDecisionInput, now = new Date()) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpOwnerDecision', bookId);
    const commandId = assertErpCommandId(input.commandId);
    const fiscalYear = cleanFiscalYear(input.fiscalYear);
    const decidedOn = cleanPastDay(input.decidedOn, 'decidedOn', now, `${fiscalYear + 1}-01-01`);
    const proof = cleanEvidence(input.proof, 'proof');
    const commandHash = erpFingerprint({ by: ctx.userId, bookId, fiscalYear, decidedOn, proof, allocations: input.allocations });
    return runInTenantContext(ctx, async (db) => {
        const book = await readTaxBook(db, ctx, bookId);
        await lockTaxBook(db, book.id);
        const earlier = await db.erpOwnerDecision.findFirst({ where: { tenantId: ctx.tenantId, commandId }, select: decisionSelect });
        if (earlier) {
            if (earlier.commandHash !== commandHash) throw new ConflictError('This command id was used for something else.', { reason: 'ERP_COMMAND_REUSED' });
            return { ...ownerDecisionView(earlier), replayed: true };
        }
        const standing = await db.erpOwnerDecision.findFirst({ where: { tenantId: ctx.tenantId, bookId: book.id, fiscalYear, decisionStatus: 'ACTIVE' }, select: { id: true } });
        if (standing) throw new ConflictError('This year already has a decision. Remove it first if it was entered wrong.', { reason: 'ERP_OWNER_DECISION_EXISTS', decisionId: standing.id });
        const head = await adoptableInTx(db, ctx, book.id, fiscalYear);
        if (!head) throw new ConflictError('Approve the final statements of the year first.', { reason: 'ERP_OWNER_DECISION_STATEMENTS_MISSING', fiscalYear });
        if (statementContentHash(await readStatementSetInTx(db, ctx, book.id, head.id)) !== head.contentHash) {
            throw new ConflictError('The stored statements are not the ones that were approved. Do not use them.', { reason: 'ERP_STATEMENTS_ALTERED' });
        }
        cleanPastDay(decidedOn, 'decidedOn', now, sofiaDay(head.createdAt));
        const parts = checkAllocations(head.resultMinor, input.allocations);
        if ('wrong' in parts) {
            throw badRequest('Say where the whole result goes, each place once.', { reason: 'ERP_OWNER_DECISION_PARTS', problem: parts.wrong, leftMinor: parts.leftMinor, resultMinor: head.resultMinor.toString() });
        }
        const last = await db.erpOwnerDecision.findFirst({ where: { tenantId: ctx.tenantId, bookId: book.id, fiscalYear }, orderBy: { decisionNo: 'desc' }, select: { decisionNo: true } });
        const row = await db.erpOwnerDecision.create({
            data: {
                tenantId: ctx.tenantId, bookId: book.id, fiscalYear, decisionNo: (last?.decisionNo ?? 0) + 1, setId: head.id, setHash: head.contentHash, resultMinor: head.resultMinor.toString(),
                allocationsJson: asJson(parts.ok), decidedOn: dayAsDate(decidedOn), proofRef: proof.evidenceReference, proofSha256: proof.sha256, statedByUserId: ctx.userId as string, commandId, commandHash,
            },
            select: decisionSelect,
        });
        await logEvent(db, ctx, { action: 'ERP_OWNER_DECISION_RECORDED', entityType: 'ErpOwnerDecision', entityId: row.id, detailsJson: audit('erp_owner_decision_recorded', row) });
        return { ...ownerDecisionView(row), replayed: false };
    });
}

export async function removeErpOwnerDecision(ctx: RequestContext, bookId: string, decisionId: string, input: { readonly expectedVersion: number }, now = new Date()) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpOwnerDecision', decisionId);
    const read = async (db: PrismaTx): Promise<DecisionRow> => {
        const row = isErpRecordId(bookId) && isErpRecordId(decisionId)
            ? await db.erpOwnerDecision.findFirst({ where: { id: decisionId, bookId, tenantId: ctx.tenantId }, select: decisionSelect }) : null;
        if (!row) throw notFound('Decision not found.');
        return row;
    };
    return runInTenantContext(ctx, async (db) => {
        await lockTaxBook(db, (await read(db)).bookId);
        const row = await read(db);
        if (row.decisionStatus === 'REMOVED' && row.version === input.expectedVersion + 1 && row.removedByUserId === ctx.userId) return { ...ownerDecisionView(row), replayed: true };
        if (row.decisionStatus !== 'ACTIVE') throw new ConflictError('This decision was already removed.', { reason: 'ERP_OWNER_DECISION_STATE' });
        if (row.version !== input.expectedVersion) throw erpStaleVersion('decision', ownerDecisionView(row));
        await db.erpOwnerDecision.updateMany({ where: { id: row.id, tenantId: ctx.tenantId, version: row.version }, data: { decisionStatus: 'REMOVED', removedByUserId: ctx.userId, removedAt: now, version: row.version + 1 } });
        const next = await read(db);
        await logEvent(db, ctx, { action: 'ERP_OWNER_DECISION_REMOVED', entityType: 'ErpOwnerDecision', entityId: next.id, detailsJson: audit('erp_owner_decision_removed', next) });
        return { ...ownerDecisionView(next), replayed: false };
    });
}

/** A year's decisions, and the result a new one has to place. */
export async function readOwnerDecisionYearInTx(db: PrismaTx, ctx: RequestContext, bookId: string, fiscalYear: number) {
    const rows = await db.erpOwnerDecision.findMany({ where: { tenantId: ctx.tenantId, bookId, fiscalYear }, select: decisionSelect, orderBy: { decisionNo: 'desc' }, take: 21 });
    const head = await adoptableInTx(db, ctx, bookId, fiscalYear);
    const manages = isErpPerson(ctx) && holdsErpKey(ctx, 'accounting_manage');
    return {
        items: rows.slice(0, 20).map((r) => ({
            ...ownerDecisionView(r),
            /** It adopted statements that are no longer the approved ones. */
            outdated: r.decisionStatus === 'ACTIVE' && r.setId !== head?.id, can: { remove: manages && r.decisionStatus === 'ACTIVE' },
        })),
        truncated: rows.length > 20,
        result: head && { setId: head.id, currency: head.currency, minor: head.resultMinor.toString(), places: allocationsFor(head.resultMinor), from: sofiaDay(head.createdAt) },
        can: { record: manages && head !== null && rows.every((r) => r.decisionStatus !== 'ACTIVE') },
    };
}
