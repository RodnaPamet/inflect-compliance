/**
 * Cash clearing a payment (Inflect Business P21.3). Only an APPROVED bank
 * match settles one, in the match's own transaction: whatever a bank or a
 * provider says, a payment is settled when its money is on the statement and
 * it was matched to what it paid, by two people unless the workspace lets one (P20.3, P20.4).
 *
 * Which payment the money was is decided only when it is certain: the same
 * bank account, booked once the payment had left, the same item, the exact
 * amount, and the payment's own reference where the bank gives it. A tax or a
 * salary is matched to an account and not to an item, so there the reference
 * is always asked for: another debit of the same amount is not the payment.
 * Anything less settles none and is audited, and a person links it. Undoing the match takes the settlement back
 * with it; a payment the bank sent back is returned, and its item is open.
 *
 * @module usecases/erp/payment-settlement
 */
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { ConflictError } from '@/lib/errors/types';
import { minorAsText } from '@/lib/erp/ledger';
import { ERP_LINE_SETTLEABLE, auditMoney } from '@/lib/erp/payments';
import { lockErpBook } from './bank-accounts';
import { readBankMatch, type ErpBankMatchRow } from './bank-matches';
import { assertPaymentKindReadable, paymentLineView, readPaymentLineInTx, retriesOfInTx } from './payment-notices';
import { paymentAudit, rethrowPaymentGuard } from './payment-guards';
import { assertErpTreasuryPerson, erpStaleVersion } from './policy';

/** The most payments read as candidates of one match; more is nobody's certainty. */
const CANDIDATES_MAX = 500;
/** An end-to-end reference as `endToEndRefOf` writes it. */
const OUR_REFERENCE = /P\d+-\d+-[A-Z0-9]{8,12}/g;

interface Candidate {
    id: string;
    batchId: string;
    itemKind: string;
    openItemId: string | null;
    obligationId: string | null;
    amountMinor: number;
    currency: string;
    endToEndRef: string;
    lineState: string;
    version: number;
    batch: { bankAccountId: string; batchKind: string; releasedAt: Date | null };
}
const candidateSelect = {
    id: true, batchId: true, itemKind: true, openItemId: true, obligationId: true, amountMinor: true, currency: true, endToEndRef: true, lineState: true, version: true,
    batch: { select: { bankAccountId: true, batchKind: true, releasedAt: true } },
} as const;

type Uncertain = 'AMOUNT' | 'REFERENCE' | 'SEVERAL';

const DAY_MS = 86_400_000;
/**
 * Whether money left this batch's account no earlier than the batch did. A day
 * is allowed for where the bank keeps its clock.
 */
function bookedAfterRelease(batch: { bankAccountId: string; releasedAt: Date | null }, movements: ErpBankMatchRow['movements']): boolean {
    const released = batch.releasedAt;
    return released !== null && movements.some((m) =>
        m.movement.signedMinor < 0 && m.movement.bankAccountId === batch.bankAccountId && m.movement.bookingDay.getTime() + 2 * DAY_MS > released.getTime());
}

/** The one payment this money was, or why that is not certain. */
function certainOne(candidates: readonly Candidate[], amountMinor: number, currency: string, bankText: string, needsReference: boolean): { one: Candidate } | { why: Uncertain } {
    const named = new Set(bankText.toUpperCase().replace(/\s+/g, '').match(OUR_REFERENCE) ?? []);
    const exact = candidates.filter((c) => c.amountMinor === amountMinor && c.currency === currency);
    if (exact.length === 0) return { why: 'AMOUNT' };
    if (named.size > 0) {
        const told = exact.filter((c) => named.has(c.endToEndRef));
        return told.length === 1 ? { one: told[0] } : { why: 'REFERENCE' };
    }
    if (needsReference) return { why: 'REFERENCE' };
    const live = exact.filter((c) => c.lineState !== 'REJECTED');
    const left = live.length > 0 ? live : exact;
    return left.length === 1 ? { one: left[0] } : { why: 'SEVERAL' };
}

async function settleOne(db: PrismaTx, ctx: RequestContext, c: Candidate, k: { id: string; bookId: string }, journalId: string | null, more: Record<string, unknown> = {}): Promise<void> {
    const moved = await db.erpPaymentInstruction.updateMany({
        where: { id: c.id, tenantId: ctx.tenantId, version: c.version },
        data: { lineState: 'SETTLED', stateCode: null, holdOwnerUserId: null, settledMatchId: k.id, settledAt: new Date(), version: c.version + 1 },
    }).catch(rethrowPaymentGuard);
    if (moved.count !== 1) throw erpStaleVersion('payment', { id: c.id });
    await logEvent(db, ctx, {
        action: 'ERP_PAYMENT_SETTLED', entityType: 'ErpPaymentInstruction', entityId: c.id,
        detailsJson: paymentAudit('erp_payment_settled', { batchId: c.batchId, bookId: k.bookId, matchId: k.id, journalId, from: c.lineState, currency: c.currency, ...auditMoney(c.batch.batchKind, { amount: minorAsText(c.amountMinor) }), ...more }),
    });
}

/**
 * Settle the payments an approved match paid, inside its own transaction. A
 * match of money that no payment of ours was changes nothing.
 */
export async function settleInstructionsInTx(db: PrismaTx, ctx: RequestContext, k: ErpBankMatchRow, journalId: string): Promise<number> {
    const out = k.targets.filter((t) => t.signedMinor < 0 && ((t.targetKind === 'OPEN_ITEM' && t.openItemId) || t.targetKind === 'OTHER'));
    const accounts = [...new Set(k.movements.filter((m) => m.movement.signedMinor < 0).map((m) => m.movement.bankAccountId))];
    if (out.length === 0 || accounts.length === 0) return 0;
    const itemIds = out.flatMap((t) => (t.targetKind === 'OPEN_ITEM' && t.openItemId ? [t.openItemId] : []));
    const others = out.filter((t) => t.targetKind === 'OTHER');
    const read: Candidate[] = await db.erpPaymentInstruction.findMany({
        where: {
            tenantId: ctx.tenantId, bookId: k.bookId, lineState: { in: [...ERP_LINE_SETTLEABLE] }, batch: { bankAccountId: { in: accounts } },
            OR: [
                ...(itemIds.length > 0 ? [{ openItemId: { in: itemIds } }] : []),
                ...(others.length > 0 ? [{ itemKind: 'OBLIGATION', amountMinor: { in: others.map((t) => Math.abs(t.signedMinor)) } }] : []),
            ],
        },
        select: candidateSelect, orderBy: { id: 'asc' }, take: CANDIDATES_MAX + 1,
    });
    const candidates = read.filter((c) => bookedAfterRelease(c.batch, k.movements));
    if (candidates.length === 0) return 0;
    const obligationIds = candidates.flatMap((c) => (c.obligationId ? [c.obligationId] : []));
    const obligations = obligationIds.length === 0 ? [] : await db.erpPaymentObligation.findMany({
        where: { tenantId: ctx.tenantId, id: { in: obligationIds } }, select: { id: true, ledgerAccountId: true }, take: obligationIds.length,
    });
    const accountOf = new Map(obligations.map((o) => [o.id, o.ledgerAccountId]));
    const retries = await retriesOfInTx(db, ctx, candidates.map((c) => c.id));
    const bankText = k.movements.map((m) => m.movement.paymentReference ?? '').join('\n');
    const taken = new Set<string>();
    let settled = 0;
    for (const t of out) {
        const mine = candidates.filter((c) => !taken.has(c.id) && (t.targetKind === 'OPEN_ITEM' ? c.openItemId === t.openItemId : accountOf.get(c.obligationId ?? '') === t.accountId));
        if (mine.length === 0) continue;
        const said = read.length > CANDIDATES_MAX ? { why: 'SEVERAL' as const } : certainOne(mine, Math.abs(t.signedMinor), k.currency, bankText, t.targetKind === 'OTHER');
        if ('why' in said) {
            await logEvent(db, ctx, {
                action: 'ERP_PAYMENT_SETTLEMENT_AMBIGUOUS', entityType: 'ErpBankMatch', entityId: k.id,
                detailsJson: paymentAudit('erp_payment_settlement_ambiguous', { bookId: k.bookId, position: t.position, reason: said.why, candidates: mine.length, instructionIds: mine.slice(0, 20).map((c) => c.id) }),
            });
            continue;
        }
        taken.add(said.one.id);
        const retry = retries.get(said.one.id);
        await settleOne(db, ctx, said.one, k, journalId, retry ? { retryInstructionId: retry.id, retryState: retry.lineState } : {});
        settled += 1;
    }
    return settled;
}

/** How a payment's settlement follows its bank match when that changes. */
const FOLLOWS = {
    /** The match was undone: the cash was not this payment's. */
    UNMATCHED: { from: 'SETTLED', data: { lineState: 'ACCEPTED', settledMatchId: null, settledAt: null }, action: 'ERP_PAYMENT_UNSETTLED' },
    /** The bank sent the money back. */
    RETURNED: { from: 'SETTLED', data: { lineState: 'RETURNED' }, action: 'ERP_PAYMENT_RETURNED' },
    /** The return was a mistake and was undone. */
    RETURN_UNDONE: { from: 'RETURNED', data: { lineState: 'SETTLED' }, action: 'ERP_PAYMENT_SETTLED' },
} as const;

/** Move every payment this match settled with it, inside the match's own transaction. */
export async function unsettleInstructionsInTx(db: PrismaTx, ctx: RequestContext, matchId: string, how: keyof typeof FOLLOWS): Promise<number> {
    const { from, data, action } = FOLLOWS[how];
    const rows = await db.erpPaymentInstruction.findMany({
        where: { tenantId: ctx.tenantId, settledMatchId: matchId, lineState: from }, select: { id: true, batchId: true, amountMinor: true, currency: true, batch: { select: { batchKind: true } } }, take: CANDIDATES_MAX,
    });
    if (rows.length === 0) return 0;
    const ids = rows.map((r) => r.id);
    const moved = await db.erpPaymentInstruction.updateMany({
        where: { tenantId: ctx.tenantId, id: { in: ids }, settledMatchId: matchId, lineState: from }, data: { ...data, version: { increment: 1 } },
    }).catch(rethrowPaymentGuard);
    if (moved.count !== rows.length) throw erpStaleVersion('payment', { matchId });
    const retries = await retriesOfInTx(db, ctx, ids);
    for (const r of rows) {
        const retry = retries.get(r.id);
        await logEvent(db, ctx, {
            action, entityType: 'ErpPaymentInstruction', entityId: r.id,
            detailsJson: paymentAudit('erp_payment_settlement_followed', {
                batchId: r.batchId, matchId, how, from, to: data.lineState, currency: r.currency, ...auditMoney(r.batch.batchKind, { amount: minorAsText(r.amountMinor) }),
                ...(retry ? { retryInstructionId: retry.id, retryState: retry.lineState } : {}),
            }),
        });
    }
    return rows.length;
}

/**
 * Say which payment an approved match's money was, where that was not
 * certain. The match must have paid this very item from the batch's account,
 * and hold the amount beside what it already settled.
 */
export async function linkErpPaymentSettlement(ctx: RequestContext, instructionId: string, input: { expectedVersion: number; matchId: string }) {
    await assertErpTreasuryPerson(ctx, 'accounting_manage', 'ErpPaymentInstruction', instructionId);
    const before = await runInTenantContext(ctx, (db) => readPaymentLineInTx(db, ctx, instructionId));
    await assertPaymentKindReadable(ctx, before.batch.batchKind, 'ErpPaymentInstruction', instructionId);
    return runInTenantContext(ctx, async (db) => {
        await lockErpBook(db, before.bookId);
        const line = await readPaymentLineInTx(db, ctx, instructionId);
        if (line.lineState === 'SETTLED' && line.settledMatchId === input.matchId) return { payment: paymentLineView(line), replayed: true };
        if (line.version !== input.expectedVersion) throw erpStaleVersion('payment', paymentLineView(line));
        if (!(ERP_LINE_SETTLEABLE as readonly string[]).includes(line.lineState)) {
            throw new ConflictError('Only a payment that left and is not settled is linked.', { reason: 'ERP_PAYMENT_SETTLEMENT_STATE', state: line.lineState });
        }
        const k = await readBankMatch(db, ctx, input.matchId);
        const doesNot = (why: string): never => { throw new ConflictError('That bank match did not pay this.', { reason: 'ERP_PAYMENT_SETTLEMENT_UNPROVEN', why }); };
        if (k.bookId !== line.bookId || k.matchStatus !== 'APPROVED') doesNot('NOT_APPROVED');
        if (!k.movements.some((m) => m.movement.signedMinor < 0 && m.movement.bankAccountId === line.batch.bankAccountId)) doesNot('OTHER_ACCOUNT');
        if (!bookedAfterRelease(line.batch, k.movements)) doesNot('BEFORE_RELEASE');
        const obligation = line.obligationId === null ? null : await db.erpPaymentObligation.findFirst({ where: { id: line.obligationId, tenantId: ctx.tenantId }, select: { ledgerAccountId: true } });
        const paid = k.targets.filter((t) => t.signedMinor < 0 && (line.openItemId !== null
            ? t.targetKind === 'OPEN_ITEM' && t.openItemId === line.openItemId
            : t.targetKind === 'OTHER' && t.accountId === obligation?.ledgerAccountId));
        if (paid.length === 0 || k.currency !== line.currency) doesNot('OTHER_ITEM');
        const already = await db.erpPaymentInstruction.findMany({
            where: { tenantId: ctx.tenantId, settledMatchId: k.id }, select: { amountMinor: true, openItemId: true, obligationId: true }, take: CANDIDATES_MAX,
        });
        const besides = already.flatMap((a) => (a.obligationId ? [a.obligationId] : []));
        const sameAccount = line.openItemId !== null || besides.length === 0 ? new Set<string>() : new Set((await db.erpPaymentObligation.findMany({
            where: { tenantId: ctx.tenantId, id: { in: besides }, ledgerAccountId: obligation?.ledgerAccountId }, select: { id: true }, take: besides.length,
        })).map((o) => o.id));
        const used = already.filter((a) => (line.openItemId !== null ? a.openItemId === line.openItemId : sameAccount.has(a.obligationId ?? ''))).reduce((n, a) => n + a.amountMinor, 0);
        if (paid.reduce((n, t) => n + Math.abs(t.signedMinor), 0) - used < line.amountMinor) doesNot('AMOUNT');
        await settleOne(db, ctx, line, k, k.journalId, { linkedByHand: true });
        return { payment: paymentLineView(await readPaymentLineInTx(db, ctx, instructionId)), replayed: false };
    });
}
