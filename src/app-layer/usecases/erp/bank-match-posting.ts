/**
 * Approving a bank match, and undoing one (Inflect Business P20.3).
 *
 * Approval is a DIFFERENT person's act: they hold `accounting_approve` (and
 * `accounting_manage`, which posting takes) and did not propose the match,
 * unless the workspace's administrator let one person do both
 * (`bank-approval-setting.ts`); then the match says one person did. It
 * writes, in ONE transaction under the book's lock, one journal through P15's
 * posting service, the allocation of every open item the money settled, and
 * the match's own approval. The journal is keyed on the match, so approving
 * again, from this session or another, changes nothing.
 *
 *   Dr bank 300.00 / Cr receivable 300.00, the receivable's credit item
 *   allocated to the invoice's €480.00: €180.00 stays due.
 *
 * A payment the bank sent back is a match of its own: its journal is the
 * first one's opposite, the first payment's allocations are reversed, both
 * payments settle each other, and the invoice is open again.
 *
 * A mistake is never edited. One person asks for an unmatch with a closed
 * code, another approves it: the journal is reversed by a linked one, every
 * allocation touching what the match made is reversed (`SOURCE_REVERSED`),
 * and the transaction is unmatched again. A mistaken return, undone, leaves
 * the first payment approved with its money on the counterparty's account.
 *
 * A payment batch's payments (P21.3) follow the match that paid them, in the
 * same transaction (`payment-settlement.ts`).
 *
 * @module usecases/erp/bank-match-posting
 */
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent, type AuditEventDetails } from '@/app-layer/events/audit';
import { badRequest, ConflictError, forbidden } from '@/lib/errors/types';
import { dateAsDay, dayAsDate, isCalendarDay } from '@/lib/erp/books';
import { minorAsText } from '@/lib/erp/ledger';
import { BANK_UNMATCH_CODES } from '@/lib/erp/bank-matching';
import {
    ERP_BANK_SOURCE_SYSTEM,
    journalTriggerReason,
    postBankReversalInTx,
    postErpSourceEvent,
    type ErpAlsoKept,
    type ErpJournalLineInput,
} from './journals';
import { ERP_BANK_ALLOCATION_SOURCE } from './open-items';
import { lockErpBook } from './bank-accounts';
import { holdOnePersonBankRule, onePersonMayDecideBankMatches } from './bank-approval-setting';
import { matchView, paidObligation, readBankMatch, type ErpBankMatchRow } from './bank-matches';
import { settleInstructionsInTx, unsettleInstructionsInTx } from './payment-settlement';
import { assertErpBankPerson, erpFingerprint, erpStaleVersion, recordErpDenial } from './policy';

function audit(event: string, details: Record<string, unknown>): AuditEventDetails {
    return { category: 'custom', event, ...details };
}

function selfApproval() {
    return forbidden('A bank match is decided by somebody other than the person who asked for it.', { reason: 'ERP_BANK_SELF_APPROVAL' });
}

/** The database's refusal as the caller's error, else the error itself. */
function rethrowGuard(err: unknown): never {
    const reason = journalTriggerReason(err);
    if (reason === 'ERP_ALLOCATION_EXCEEDS') throw new ConflictError('That is more than is left open on an item.', { reason });
    if (reason === 'ERP_ALLOCATION_INVALID') throw new ConflictError('Those items cannot be matched.', { reason });
    if (reason === 'ERP_BANK_MOVEMENT_EXCEEDED') throw new ConflictError('The transaction does not hold that much unmatched.', { reason });
    if (reason === 'ERP_BANK_MATCH_FIXED') throw new ConflictError('This match was already decided.', { reason: 'ERP_BANK_MATCH_DECIDED' });
    if (reason === 'ERP_BANK_SELF_APPROVAL') throw selfApproval();
    throw err;
}

interface Item {
    id: string;
    accountId: string;
    signedMinor: number;
    currency: string;
    lineNo: number;
}

/** The open items a journal made, by the line that made each. */
async function itemsOf(db: PrismaTx, ctx: RequestContext, journalId: string): Promise<Item[]> {
    const rows = await db.erpOpenItem.findMany({
        where: { tenantId: ctx.tenantId, journalId }, select: { id: true, accountId: true, signedMinor: true, currency: true, line: { select: { lineNo: true } } }, take: 200,
    });
    return rows.map((r) => ({ id: r.id, accountId: r.accountId, signedMinor: r.signedMinor, currency: r.currency, lineNo: r.line.lineNo })).sort((a, b) => a.lineNo - b.lineNo);
}

/** Allocate pairs of items, each a debit with a credit. */
async function allocate(
    db: PrismaTx,
    ctx: RequestContext,
    bookId: string,
    day: string,
    key: string,
    pairs: ReadonlyArray<{ a: { id: string; accountId: string; signedMinor: number; currency: string }; b: { id: string; signedMinor: number }; amountMinor: number }>,
): Promise<number> {
    if (pairs.length === 0) return 0;
    const rows = pairs.map(({ a, b, amountMinor }, i) => {
        const [debit, credit] = a.signedMinor > 0 ? [a.id, b.id] : [b.id, a.id];
        const commandId = `${key}:${i + 1}`;
        return {
            tenantId: ctx.tenantId, bookId, debitItemId: debit, creditItemId: credit, accountId: a.accountId, amountMinor, currency: a.currency,
            allocationDay: dayAsDate(day), allocationSource: ERP_BANK_ALLOCATION_SOURCE, createdByUserId: ctx.userId ?? null, commandId,
            commandHash: erpFingerprint({ commandId, debit, credit, amountMinor, day }),
        };
    });
    await db.erpAllocation.createMany({ data: rows }).catch(rethrowGuard);
    return rows.length;
}

/**
 * Put a payment's money back on the bills it paid once its return is undone. A
 * settled payment beside an open bill would let the bill be paid again. What
 * was paid another way since stays on the supplier's account.
 */
async function coverPaidItems(db: PrismaTx, ctx: RequestContext, first: ErpBankMatchRow, undoneId: string, day: string): Promise<void> {
    const payments = await db.erpPaymentInstruction.findMany({
        where: { tenantId: ctx.tenantId, settledMatchId: first.id, lineState: 'SETTLED', openItemId: { not: null } }, select: { openItemId: true }, distinct: ['openItemId'], take: Math.max(1, first.targets.length),
    });
    const ids = payments.map((p) => p.openItemId as string);
    if (ids.length === 0 || !first.journalId) return;
    const made = new Map((await itemsOf(db, ctx, first.journalId)).map((i) => [i.lineNo, i]));
    const bills = await db.erpOpenItem.findMany({ where: { tenantId: ctx.tenantId, id: { in: ids } }, select: { id: true, accountId: true, signedMinor: true, currency: true }, take: ids.length });
    const covered = await db.erpAllocation.groupBy({
        by: ['creditItemId'], where: { tenantId: ctx.tenantId, creditItemId: { in: ids }, reversedAt: null }, _sum: { amountMinor: true }, orderBy: { creditItemId: 'asc' },
    });
    const open = new Map(bills.map((i) => [i.id, -i.signedMinor - (covered.find((c) => c.creditItemId === i.id)?._sum.amountMinor ?? 0)]));
    const billOf = new Map(bills.map((i) => [i.id, i]));
    const pairs = first.targets.flatMap((t) => {
        const a = billOf.get(t.openItemId ?? '');
        const b = made.get(first.movements.length + t.position);
        if (!a || !b) return [];
        const amountMinor = Math.min(open.get(a.id) ?? 0, Math.abs(t.signedMinor));
        open.set(a.id, (open.get(a.id) ?? 0) - amountMinor);
        return amountMinor > 0 ? [{ a, b, amountMinor }] : [];
    });
    await allocate(db, ctx, first.bookId, day, `bank-return-undone:${undoneId}`, pairs);
}

/** Reverse every live allocation touching these items: what each settled is open again. */
async function releaseItems(db: PrismaTx, ctx: RequestContext, itemIds: readonly string[]): Promise<number> {
    if (itemIds.length === 0) return 0;
    const moved = await db.erpAllocation.updateMany({
        where: { tenantId: ctx.tenantId, reversedAt: null, OR: [{ debitItemId: { in: [...itemIds] } }, { creditItemId: { in: [...itemIds] } }] },
        data: { reversedAt: new Date(), reversedByUserId: ctx.userId ?? null, reversalCode: 'SOURCE_REVERSED', version: { increment: 1 } },
    });
    return moved.count;
}

/** Pair each of these items with the ones that cancel it, line by line of equal and opposite amounts. */
function opposites(first: readonly Item[], second: readonly Item[]) {
    return first.map((a) => {
        const b = second.find((x) => x.lineNo === a.lineNo && x.signedMinor === -a.signedMinor);
        if (!b) throw new ConflictError('The reversal does not mirror the match.', { reason: 'ERP_JOURNAL_REVERSAL_INVALID' });
        return { a, b, amountMinor: Math.abs(a.signedMinor) };
    });
}

// ─── Approval ─────────────────────────────────────────────────────────────

/** The journal of a match: its transactions, line by line, then what each paid. */
async function journalOf(db: PrismaTx, ctx: RequestContext, k: ErpBankMatchRow): Promise<{ lines: ErpJournalLineInput[]; alsoKeeps: ErpAlsoKept[] }> {
    const banks = await db.erpBankAccount.findMany({
        where: { tenantId: ctx.tenantId, id: { in: k.movements.map((m) => m.movement.bankAccountId) } }, select: { id: true, ledgerAccountId: true }, take: 100,
    });
    const ledgerOf = new Map(banks.map((a) => [a.id, a.ledgerAccountId]));
    const accounts = await db.erpAccount.findMany({
        where: { tenantId: ctx.tenantId, id: { in: [...ledgerOf.values(), ...k.targets.map((t) => t.accountId)] } }, select: { id: true, code: true }, take: 200,
    });
    const codeOf = new Map(accounts.map((a) => [a.id, a.code]));
    const lines: ErpJournalLineInput[] = [
        ...k.movements.map((m) => ({
            accountCode: codeOf.get(ledgerOf.get(m.movement.bankAccountId) ?? '') ?? '', side: m.takenMinor > 0 ? 'DEBIT' as const : 'CREDIT' as const,
            amount: minorAsText(Math.abs(m.takenMinor)), currency: m.movement.currency, ...(m.rate === '1' ? {} : { rate: m.rate }),
        })),
        ...k.targets.map((t) => ({
            accountCode: codeOf.get(t.accountId) ?? '', side: t.signedMinor > 0 ? 'CREDIT' as const : 'DEBIT' as const, amount: minorAsText(Math.abs(t.signedMinor)), currency: k.currency,
            customerId: t.customerId, supplierId: t.supplierId, documentRef: t.documentRef,
        })),
    ];
    const alsoKeeps: ErpAlsoKept[] = [];
    if (k.targets.some((t) => t.customerId)) alsoKeeps.push('RECEIVABLE');
    if (k.targets.some((t) => t.supplierId)) alsoKeeps.push('PAYABLE');
    return { lines, alsoKeeps };
}

/** Settle what the match paid with the items its journal made, and mark it approved. */
async function settleMatch(db: PrismaTx, ctx: RequestContext, k: ErpBankMatchRow, journalId: string): Promise<void> {
    const decidedAlone = await actsAlone(db, ctx, k.proposedByUserId);
    const made = new Map((await itemsOf(db, ctx, journalId)).map((i) => [i.lineNo, i]));
    const entryDay = dateAsDay(k.entryDay);
    const paid = k.targets.filter((t) => t.targetKind === 'OPEN_ITEM');
    const settled = paid.length === 0 ? [] : await db.erpOpenItem.findMany({
        where: { tenantId: ctx.tenantId, id: { in: paid.map((t) => t.openItemId as string) } }, select: { id: true, accountId: true, signedMinor: true, currency: true }, take: paid.length,
    });
    const itemOf = new Map(settled.map((i) => [i.id, i]));
    let allocations = await allocate(db, ctx, k.bookId, entryDay, `bank-match:${k.id}`, paid.map((t) => {
        const a = itemOf.get(t.openItemId as string);
        const b = made.get(k.movements.length + t.position);
        if (!a || !b) throw new ConflictError('Those items cannot be matched.', { reason: 'ERP_ALLOCATION_INVALID' });
        return { a, b, amountMinor: Math.abs(t.signedMinor) };
    }));
    const returned = k.targets.find((t) => t.targetKind === 'RETURN');
    if (returned) {
        const first = await readBankMatch(db, ctx, returned.returnsMatchId as string);
        if (first.matchStatus !== 'APPROVED' || !first.journalId) throw new ConflictError('Only an approved match is returned.', { reason: 'ERP_BANK_RETURN_STATE', status: first.matchStatus });
        // It names no party only while the first is still the payment of a
        // salary or a tax: that payment, and what it was for, come back with it.
        if (returned.customerId === null && returned.supplierId === null && !(await paidObligation(db, ctx, first))) {
            throw new ConflictError('That payment is not this one sent back whole. Match it to an open item or an account instead.', { reason: 'ERP_BANK_RETURN_NOT_WHOLE' });
        }
        const paidIn = await itemsOf(db, ctx, first.journalId);
        await releaseItems(db, ctx, paidIn.map((i) => i.id));
        const back = made.get(k.movements.length + returned.position) as Item;
        allocations += await allocate(db, ctx, k.bookId, entryDay, `bank-return:${k.id}`, paidIn.map((a) => ({ a, b: back, amountMinor: Math.abs(a.signedMinor) })));
        const sentBack = await db.erpBankMatch.updateMany({
            where: { id: first.id, tenantId: ctx.tenantId, matchStatus: 'APPROVED', version: first.version }, data: { matchStatus: 'RETURNED', returnedByMatchId: k.id, version: first.version + 1 },
        });
        // Undone, or asked to be, since it was read: taking it back here too
        // would take its cash out of the books twice.
        if (sentBack.count !== 1) throw new ConflictError('Only an approved match is returned.', { reason: 'ERP_BANK_RETURN_STATE' });
        await unsettleInstructionsInTx(db, ctx, first.id, 'RETURNED');
        await logEvent(db, ctx, { action: 'ERP_BANK_MATCH_RETURNED', entityType: 'ErpBankMatch', entityId: first.id, detailsJson: audit('erp_bank_match_returned', { bookId: k.bookId, returnedByMatchId: k.id }) });
    }
    const moved = await db.erpBankMatch.updateMany({
        where: { id: k.id, tenantId: ctx.tenantId, matchStatus: 'PROPOSED', version: k.version },
        data: { matchStatus: 'APPROVED', journalId, decidedByUserId: ctx.userId as string, decidedAt: new Date(), decidedAlone, version: k.version + 1 },
    }).catch(rethrowGuard);
    if (moved.count !== 1) throw new ConflictError('This match was already decided.', { reason: 'ERP_BANK_MATCH_DECIDED' });
    await settleInstructionsInTx(db, ctx, k, journalId);
    await logEvent(db, ctx, {
        action: 'ERP_BANK_MATCH_APPROVED', entityType: 'ErpBankMatch', entityId: k.id,
        detailsJson: audit('erp_bank_match_approved', { bookId: k.bookId, journalId, cash: minorAsText(k.bookMinor), currency: k.currency, allocations, proposedByUserId: k.proposedByUserId, decidedAlone }),
    });
}

/** Refuse a person deciding what they asked for, recorded. */
async function refuseSelf(ctx: RequestContext, matchId: string): Promise<never> {
    await recordErpDenial(ctx, 'ErpBankMatch', matchId, 'ERP_BANK_SELF_APPROVAL');
    throw selfApproval();
}

/**
 * Whether this act is one person's alone, asked in the transaction that
 * writes it: refused unless the workspace allows it, and the setting stays
 * as it is until the act commits.
 */
async function actsAlone(db: PrismaTx, ctx: RequestContext, askedByUserId: string | null): Promise<boolean> {
    if (askedByUserId !== ctx.userId) return false;
    if (!(await holdOnePersonBankRule(db, ctx))) throw selfApproval();
    return true;
}

/**
 * Approve a proposed match: post it and settle what it paid, once. The match,
 * its allocations and its journal commit together or not at all.
 */
export async function approveErpBankMatch(ctx: RequestContext, matchId: string, input: { expectedVersion: number }) {
    await assertErpBankPerson(ctx, 'accounting_approve', 'ErpBankMatch', matchId);
    const { k, mayDecide, lines, alsoKeeps } = await runInTenantContext(ctx, async (db) => {
        const row = await readBankMatch(db, ctx, matchId);
        const mine = row.proposedByUserId === ctx.userId && !row.decidedAlone;
        return { k: row, mayDecide: !mine || (await onePersonMayDecideBankMatches(db, ctx)), ...(await journalOf(db, ctx, row)) };
    });
    if (!mayDecide) await refuseSelf(ctx, matchId);
    const approvedAlready = k.matchStatus !== 'PROPOSED' && k.matchStatus !== 'REJECTED' && k.decidedByUserId === ctx.userId && k.version >= input.expectedVersion + 1;
    if (!approvedAlready) {
        if (k.matchStatus !== 'PROPOSED') throw new ConflictError('This match was already decided.', { reason: 'ERP_BANK_MATCH_DECIDED', status: k.matchStatus });
        if (k.version !== input.expectedVersion) throw erpStaleVersion('bank match', { id: k.id, version: k.version });
    }
    let replayed = approvedAlready;
    if (!approvedAlready) {
        const journal = await postErpSourceEvent(ctx, k.bookId, {
            eventId: `erp_bank:${k.id}:settlement`, sourceSystem: ERP_BANK_SOURCE_SYSTEM, documentType: 'BANK_MATCH', sourceId: k.id, revision: 1, effectType: 'SETTLEMENT',
            subledger: 'BANK', alsoKeeps, entryDate: dateAsDay(k.entryDay), memo: 'Bank match', lines,
            precondition: async (db) => {
                const now = await readBankMatch(db, ctx, k.id);
                if (now.matchStatus !== 'PROPOSED' || now.version !== k.version) throw new ConflictError('This match was already decided.', { reason: 'ERP_BANK_MATCH_DECIDED', status: now.matchStatus });
            },
            settle: (db, journalId) => settleMatch(db, ctx, k, journalId),
        });
        replayed = journal.replayed;
    }
    return runInTenantContext(ctx, async (db) => ({ match: await matchView(db, ctx, await readBankMatch(db, ctx, matchId)), replayed }));
}

// ─── Unmatching ───────────────────────────────────────────────────────────

/** Ask for an approved match to be undone on a day in an open period. Changes no balance. */
export async function requestErpBankUnmatch(ctx: RequestContext, matchId: string, input: { expectedVersion: number; unmatchCode: string; unmatchDay: string }) {
    await assertErpBankPerson(ctx, 'accounting_manage', 'ErpBankMatch', matchId);
    if (!(BANK_UNMATCH_CODES as readonly string[]).includes(input.unmatchCode)) throw badRequest('Unknown unmatch code.', { reason: 'ERP_FIELD_INVALID', field: 'unmatchCode' });
    if (!isCalendarDay(input.unmatchDay)) throw badRequest('A day is YYYY-MM-DD.', { reason: 'ERP_FIELD_INVALID', field: 'unmatchDay' });
    return runInTenantContext(ctx, async (db) => {
        // The book's lock first, so a return being approved and this request
        // take turns and never both act on the match.
        await lockErpBook(db, (await readBankMatch(db, ctx, matchId)).bookId);
        const k = await readBankMatch(db, ctx, matchId);
        if (k.matchStatus === 'UNMATCH_REQUESTED' && k.version === input.expectedVersion + 1 && k.unmatchRequestedByUserId === ctx.userId && k.unmatchCode === input.unmatchCode) {
            return { match: await matchView(db, ctx, k), replayed: true };
        }
        if (k.matchStatus !== 'APPROVED') throw new ConflictError('Only an approved match is undone.', { reason: 'ERP_BANK_UNMATCH_STATE', status: k.matchStatus });
        if (k.version !== input.expectedVersion) throw erpStaleVersion('bank match', await matchView(db, ctx, k));
        if (input.unmatchDay < dateAsDay(k.entryDay)) throw badRequest('A match is undone on or after the day it posted.', { reason: 'ERP_BANK_ENTRY_DAY', field: 'unmatchDay' });
        const moved = await db.erpBankMatch.updateMany({
            where: { id: k.id, tenantId: ctx.tenantId, matchStatus: 'APPROVED', version: k.version },
            data: {
                matchStatus: 'UNMATCH_REQUESTED', unmatchCode: input.unmatchCode, unmatchDay: dayAsDate(input.unmatchDay), unmatchRequestedByUserId: ctx.userId as string,
                unmatchRequestedAt: new Date(), version: k.version + 1,
            },
        });
        const now = await readBankMatch(db, ctx, matchId);
        if (moved.count !== 1) throw erpStaleVersion('bank match', await matchView(db, ctx, now));
        await logEvent(db, ctx, {
            action: 'ERP_BANK_UNMATCH_REQUESTED', entityType: 'ErpBankMatch', entityId: k.id, detailsJson: audit('erp_bank_unmatch_requested', { bookId: k.bookId, unmatchCode: input.unmatchCode, unmatchDay: input.unmatchDay }),
        });
        return { match: await matchView(db, ctx, now), replayed: false };
    });
}

/**
 * Decide an unmatch: approve it, which reverses the journal and reopens what
 * the match settled in one transaction, or decline it, which leaves the match
 * as it stood.
 */
export async function decideErpBankUnmatch(ctx: RequestContext, matchId: string, input: { expectedVersion: number; decision: 'APPROVE' | 'DECLINE' }) {
    await assertErpBankPerson(ctx, 'accounting_approve', 'ErpBankMatch', matchId);
    if (input.decision !== 'APPROVE' && input.decision !== 'DECLINE') throw badRequest('Say APPROVE or DECLINE.', { reason: 'ERP_FIELD_INVALID', field: 'decision' });
    const { before, mayDecide } = await runInTenantContext(ctx, async (db) => {
        const row = await readBankMatch(db, ctx, matchId);
        const mine = row.unmatchRequestedByUserId === ctx.userId && row.matchStatus === 'UNMATCH_REQUESTED';
        return { before: row, mayDecide: !mine || (await onePersonMayDecideBankMatches(db, ctx)) };
    });
    if (!mayDecide) await refuseSelf(ctx, matchId);
    return runInTenantContext(ctx, async (db) => {
        await lockErpBook(db, before.bookId);
        const k = await readBankMatch(db, ctx, matchId);
        if (input.decision === 'APPROVE' && k.matchStatus === 'UNMATCHED' && k.version === input.expectedVersion + 1 && k.unmatchedByUserId === ctx.userId) {
            return { match: await matchView(db, ctx, k), replayed: true };
        }
        if (k.matchStatus !== 'UNMATCH_REQUESTED') throw new ConflictError('No unmatch is waiting for a decision.', { reason: 'ERP_BANK_UNMATCH_STATE', status: k.matchStatus });
        if (k.version !== input.expectedVersion) throw erpStaleVersion('bank match', await matchView(db, ctx, k));
        const unmatchedAlone = await actsAlone(db, ctx, k.unmatchRequestedByUserId);
        if (input.decision === 'DECLINE') {
            await db.erpBankMatch.updateMany({
                where: { id: k.id, tenantId: ctx.tenantId, matchStatus: 'UNMATCH_REQUESTED', version: k.version },
                data: { matchStatus: 'APPROVED', unmatchCode: null, unmatchDay: null, unmatchRequestedByUserId: null, unmatchRequestedAt: null, version: k.version + 1 },
            });
            await logEvent(db, ctx, { action: 'ERP_BANK_UNMATCH_DECLINED', entityType: 'ErpBankMatch', entityId: k.id, detailsJson: audit('erp_bank_unmatch_declined', { bookId: k.bookId, unmatchCode: k.unmatchCode }) });
            return { match: await matchView(db, ctx, await readBankMatch(db, ctx, matchId)), replayed: false };
        }
        const unmatchDay = dateAsDay(k.unmatchDay as Date);
        const made = await itemsOf(db, ctx, k.journalId as string);
        const released = await releaseItems(db, ctx, made.map((i) => i.id));
        const reversalJournalId = await postBankReversalInTx(db, ctx, k.journalId as string, { matchId: k.id, entryDate: unmatchDay, requestedByUserId: k.unmatchRequestedByUserId as string, alone: unmatchedAlone });
        // What the match made and what undoes it settle each other, so neither
        // shows as something a counterparty owes.
        await allocate(db, ctx, k.bookId, unmatchDay, `bank-unmatch:${k.id}`, opposites(made, await itemsOf(db, ctx, reversalJournalId)));
        await db.erpBankMatch.updateMany({
            where: { id: k.id, tenantId: ctx.tenantId, matchStatus: 'UNMATCH_REQUESTED', version: k.version },
            data: { matchStatus: 'UNMATCHED', reversalJournalId, unmatchedByUserId: ctx.userId as string, unmatchedAt: new Date(), unmatchedAlone, version: k.version + 1 },
        }).catch(rethrowGuard);
        await unsettleInstructionsInTx(db, ctx, k.id, 'UNMATCHED');
        const returned = k.targets.find((t) => t.targetKind === 'RETURN');
        if (returned) {
            const first = await readBankMatch(db, ctx, returned.returnsMatchId as string);
            const restored = await db.erpBankMatch.updateMany({
                where: { id: first.id, tenantId: ctx.tenantId, matchStatus: 'RETURNED', returnedByMatchId: k.id, version: first.version }, data: { matchStatus: 'APPROVED', returnedByMatchId: null, version: first.version + 1 },
            });
            if (restored.count === 1 && await unsettleInstructionsInTx(db, ctx, first.id, 'RETURN_UNDONE') > 0) await coverPaidItems(db, ctx, first, k.id, unmatchDay);
        }
        await logEvent(db, ctx, {
            action: 'ERP_BANK_MATCH_UNMATCHED', entityType: 'ErpBankMatch', entityId: k.id,
            detailsJson: audit('erp_bank_match_unmatched', { bookId: k.bookId, journalId: k.journalId, reversalJournalId, unmatchCode: k.unmatchCode, allocationsReversed: released, requestedByUserId: k.unmatchRequestedByUserId, decidedAlone: unmatchedAlone }),
        });
        return { match: await matchView(db, ctx, await readBankMatch(db, ctx, matchId)), replayed: false };
    });
}
