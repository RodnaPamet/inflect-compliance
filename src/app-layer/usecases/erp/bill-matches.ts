/**
 * Matching a supplier's bill to its purchase order and what came in on it
 * (Inflect Business P25.3b).
 *
 * A person who buys (`erp_inventory.purchasing`) says which order lines an
 * approved bill asks for, in the units it prints. The figures it is compared
 * with are read here, never sent: ordered, received and kept, and billed
 * already on other bills. `lib/erp/bill-match.ts` decides whether it matches,
 * differs within the workspace's tolerances (kept with the match), or is
 * blocked. A blocked match opens one review task, and its bill does not post
 * until somebody else, holding `erp_inventory.approve`, accepts it. They may
 * dispute a match in any state instead; a dispute ends only when a second
 * person accepts it, so proposing the bill again never lifts one.
 *
 * A match is proposed again when more has arrived or a line was wrong: the
 * new one replaces it, and the old one stays. A bill nobody matched posts only
 * while its supplier has no open order, or once a person said it is not for
 * one (P25.3f, `bill-order-needs.ts`). Nothing here moves stock or posts
 * anything.
 *
 * Every write takes the bill's book lock first, the one its posting takes, so
 * a bill is never blocked between its journal and its stamp, then the order's
 * row, so two bills for one delivery are judged one after the other.
 *
 * @module usecases/erp/bill-matches
 */
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent, type AuditEventDetails } from '@/app-layer/events/audit';
import { createModuleTaskInTx, moduleTaskFingerprint, moduleTasksChanged } from '@/app-layer/usecases/task-module';
import { badRequest, ConflictError, forbidden, notFound } from '@/lib/errors/types';
import { readWorkspaceLocale, workspaceTranslator } from '@/lib/i18n/workspace-text';
import { dateAsDay, ERP_DEFAULT_TIME_ZONE } from '@/lib/erp/books';
import {
    billMatchDecisionAllowed,
    ERP_BILL_MATCH_ACCEPT_CODES,
    ERP_BILL_MATCH_DISPUTE_CODES,
    planBillMatch,
    type BillMatchAsk,
    type BillMatchRefusal,
    type ErpBillMatchStateCode,
} from '@/lib/erp/bill-match';
import { parseAmountOrZero } from '@/lib/erp/bills';
import { ERP_PURCHASE_LINES_MAX, purchaseOrderLabel, type ErpPurchaseOrderStatusCode } from '@/lib/erp/purchasing';
import { assertSeatsInTx } from '@/lib/server/module-seat-people';
import { ERP_BILLS_SOURCE_SYSTEM } from './document-posting';
import { lockPurchaseOrderInTx, memberHoldsErpInventoryKeyInTx, readPurchaseOrderInTx, settleErpTaskInTx } from './purchase-orders';
import { readErpPurchasingPolicyInTx } from './supplier-terms';
import {
    assertErpCommandId,
    assertErpInventory,
    assertErpInventoryPerson,
    erpFingerprint,
    erpPageSize,
    erpStaleVersion,
    isErpRecordId,
    recordErpDenial,
    seesPurchasePrices,
} from './policy';

/** An order whose content is settled: approved, however much of it came. */
const MATCHABLE: readonly ErpPurchaseOrderStatusCode[] = ['APPROVED', 'PARTIALLY_RECEIVED', 'RECEIVED', 'CLOSED'];

export interface ErpBillMatchInput {
    billId: string;
    purchaseOrderId: string;
    /** The bill's latest match that was read, 0 when it has none. */
    expectedRevision: number;
    lines: Array<{
        purchaseOrderLineId: string;
        /** Decimal text in the order line's unit, as the bill prints it. */
        quantity: string;
        /** What the bill asks for it without VAT, as decimal text. */
        net: string;
    }>;
    /** Who reviews it if it is blocked; without one the task waits for anybody. */
    reviewerUserId?: string | null;
    commandId: string;
}

const lineSelect = {
    id: true, lineNo: true, purchaseOrderLineId: true, unitCode: true, billedQuantityText: true, billedQuantity: true, billedNetMinor: true,
    expectedNetMinor: true, orderedQuantity: true, receivedQuantity: true, alreadyBilledQuantity: true, flags: true,
} satisfies Prisma.ErpBillMatchLineSelect;

const matchSelect = {
    id: true, billId: true, purchaseOrderId: true, revision: true, live: true, state: true, flags: true, currency: true, billNetMinor: true,
    matchedNetMinor: true, lineCount: true, quantityToleranceBp: true, priceToleranceBp: true, amountToleranceMinor: true, policyVersion: true,
    reviewTaskId: true, proposedByUserId: true, reviewedByUserId: true, reviewedAt: true, reviewCode: true, version: true, createdAt: true,
} satisfies Prisma.ErpBillMatchSelect;
type MatchRow = Prisma.ErpBillMatchGetPayload<{ select: typeof matchSelect }>;

function audit(event: string, match: Pick<MatchRow, 'billId' | 'purchaseOrderId' | 'revision'>, details: Record<string, unknown>): AuditEventDetails {
    return { category: 'custom', event, billId: match.billId, purchaseOrderId: match.purchaseOrderId, revision: match.revision, ...details };
}

// ─── Reading ──────────────────────────────────────────────────────────────

async function readMatch(db: PrismaTx, ctx: RequestContext, matchId: string): Promise<MatchRow> {
    const row = isErpRecordId(matchId)
        ? await db.erpBillMatch.findFirst({ where: { id: matchId, tenantId: ctx.tenantId }, select: matchSelect })
        : null;
    if (!row) throw notFound('Bill match not found.');
    return row;
}

/** A match's own amounts, or null and `pricesShown: false` for somebody who reads no purchase price. Its flags still say what differs. */
function matchAmounts(row: MatchRow, pricesShown: boolean) {
    return { ...row, pricesShown, billNetMinor: pricesShown ? row.billNetMinor : null, matchedNetMinor: pricesShown ? row.matchedNetMinor : null };
}

async function matchViewInTx(db: PrismaTx, ctx: RequestContext, matchId: string) {
    const row = await readMatch(db, ctx, matchId);
    const lines = await db.erpBillMatchLine.findMany({
        where: { tenantId: ctx.tenantId, matchId: row.id }, orderBy: { lineNo: 'asc' }, take: ERP_PURCHASE_LINES_MAX, select: lineSelect,
    });
    const pricesShown = seesPurchasePrices(ctx);
    const [bill, order] = [
        await db.erpSupplierBill.findFirst({ where: { id: row.billId, tenantId: ctx.tenantId }, select: { billNumber: true } }),
        await db.erpPurchaseOrder.findFirst({ where: { id: row.purchaseOrderId, tenantId: ctx.tenantId }, select: { orderNumber: true } }),
    ];
    return {
        ...matchAmounts(row, pricesShown), billNumber: bill?.billNumber ?? null, orderLabel: order ? purchaseOrderLabel(order.orderNumber) : null,
        lines: lines.map((l) => ({
            ...l, billedNetMinor: pricesShown ? l.billedNetMinor : null, expectedNetMinor: pricesShown ? l.expectedNetMinor : null,
            billedQuantity: l.billedQuantity.toFixed(), orderedQuantity: l.orderedQuantity.toFixed(),
            receivedQuantity: l.receivedQuantity.toFixed(), alreadyBilledQuantity: l.alreadyBilledQuantity.toFixed(),
        })),
    };
}
export type ErpBillMatchView = Awaited<ReturnType<typeof matchViewInTx>>;

/** One match with its lines and the figures it was judged on. */
export async function getErpBillMatch(ctx: RequestContext, matchId: string): Promise<ErpBillMatchView> {
    await assertErpInventory(ctx, 'view', 'ErpBillMatch', matchId);
    return runInTenantContext(ctx, (db) => matchViewInTx(db, ctx, matchId));
}

export interface ErpBillMatchListQuery {
    billId?: string;
    purchaseOrderId?: string;
    state?: ErpBillMatchStateCode;
    /** The matches a later one replaced too; only those in force otherwise. */
    includeReplaced?: boolean;
    limit?: number;
    cursor?: string;
}

export async function listErpBillMatches(ctx: RequestContext, query: ErpBillMatchListQuery = {}) {
    await assertErpInventory(ctx, 'view', 'ErpBillMatch');
    const take = erpPageSize(query.limit);
    const rows = await runInTenantContext(ctx, (db) => db.erpBillMatch.findMany({
        where: {
            tenantId: ctx.tenantId,
            ...(query.includeReplaced ? {} : { live: true }),
            ...(query.billId ? { billId: query.billId } : {}),
            ...(query.purchaseOrderId ? { purchaseOrderId: query.purchaseOrderId } : {}),
            ...(query.state ? { state: query.state } : {}),
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: take + 1,
        ...(query.cursor && isErpRecordId(query.cursor) ? { cursor: { id: query.cursor }, skip: 1 } : {}),
        select: matchSelect,
    }));
    const page = rows.slice(0, take);
    const pricesShown = seesPurchasePrices(ctx);
    return { items: page.map((row) => matchAmounts(row, pricesShown)), nextCursor: rows.length > take ? page[page.length - 1].id : null };
}

/**
 * The bills among these whose match in force was judged on goods that have
 * since left the order (P25.H): the question their posting asks, for a list.
 */
export async function readOutdatedBillMatchesInTx(db: PrismaTx, ctx: RequestContext, billIds: readonly string[]): Promise<Set<string>> {
    if (billIds.length === 0) return new Set();
    const rows = await db.$queryRawUnsafe<{ billId: string }[]>(
        'SELECT b."billId" FROM unnest($2::text[]) AS b("billId") WHERE erp_bill_match_outdated($1, b."billId") IS NOT NULL', ctx.tenantId, [...new Set(billIds)],
    );
    return new Set(rows.map((r) => r.billId));
}

// ─── What both writes ask first ───────────────────────────────────────────

/**
 * An approved bill under its book's lock, and whether it is in the ledger;
 * null when it is not approved. A posting writes its journal before it stamps
 * the bill, each under this lock, so a journal already written is a posting.
 */
export async function lockBillInTx(db: PrismaTx, ctx: RequestContext, billId: string) {
    const read = () => db.erpSupplierBill.findFirst({
        where: { id: billId, tenantId: ctx.tenantId },
        select: { id: true, bookId: true, supplierId: true, status: true, currency: true, netMinor: true, dueDay: true, journalId: true },
    });
    const named = isErpRecordId(billId) ? await read() : null;
    if (!named) throw notFound('Supplier bill not found.');
    await db.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `erp-book:${named.bookId}`);
    const bill = await read();
    if (!bill || bill.status !== 'APPROVED' || !bill.currency || bill.netMinor === null || !bill.dueDay) return { bill: null, posted: false };
    const posted = bill.journalId !== null || (await db.erpSourceEvent.findFirst({
        where: { tenantId: ctx.tenantId, bookId: bill.bookId, sourceSystem: ERP_BILLS_SOURCE_SYSTEM, sourceId: bill.id, journal: { status: { not: 'DISCARDED' } } },
        select: { id: true },
    })) !== null;
    return {
        bill: { id: bill.id, supplierId: bill.supplierId, currency: bill.currency, netMinor: bill.netMinor, dueDay: bill.dueDay },
        posted,
    };
}

/** The bill a match is written about: approved, and not in the ledger. */
async function lockUnpostedBill(db: PrismaTx, ctx: RequestContext, billId: string) {
    const { bill, posted } = await lockBillInTx(db, ctx, billId);
    if (!bill) throw new ConflictError('Only an approved bill is matched.', { reason: 'ERP_BILL_STATE' });
    if (posted) throw new ConflictError('The bill is posted. Its match does not change any more.', { reason: 'ERP_BILL_POSTED' });
    return bill;
}

/** One task per match that waits for a person, due with the bill. */
async function openReviewTask(
    db: PrismaTx, ctx: RequestContext,
    about: { billId: string; purchaseOrderId: string; orderLabel: string; dueDay: Date; key: string; auditEvent: string; assigneeUserId: string | null },
): Promise<string> {
    const t = await workspaceTranslator(await readWorkspaceLocale(db, ctx.tenantId), 'workspaceText.erpBillMatchReview');
    const { task } = await createModuleTaskInTx(db, ctx, 'ERP', {
        title: t('title', { order: about.orderLabel }),
        assigneeUserId: about.assigneeUserId,
        deadline: { kind: 'DATE', on: dateAsDay(about.dueDay), timeZone: ERP_DEFAULT_TIME_ZONE },
        links: [{ entityType: 'PURCHASE_ORDER', entityId: about.purchaseOrderId }],
        createKey: `erp:bill-match:${about.billId}:${about.key}`,
        createFingerprint: moduleTaskFingerprint([about.billId, about.key, about.assigneeUserId]),
        auditEvent: about.auditEvent,
    });
    return task.id;
}

// ─── Proposing ────────────────────────────────────────────────────────────

function refuseLines(refusal: BillMatchRefusal): never {
    if (refusal.code === 'NO_LINES') throw badRequest('A match has 1 to 100 lines.', { reason: 'ERP_FIELD_INVALID', field: 'lines' });
    const details = { reason: `ERP_BILL_MATCH_${refusal.code}`, purchaseOrderLineId: refusal.purchaseOrderLineId };
    switch (refusal.code) {
        case 'LINE_UNKNOWN': throw badRequest('Every line names a line of this purchase order.', details);
        case 'LINE_REPEATED': throw badRequest('Name each order line once.', details);
        case 'QUANTITY_INVALID': throw badRequest('A billed quantity is a positive number with at most six decimals.', details);
        case 'QUANTITY_TOO_FINE': throw badRequest('The quantity is finer than the unit or the item’s own unit allows.', details);
        case 'AMOUNT_INVALID': throw badRequest('A billed amount is not negative, with at most two decimals.', details);
    }
}

function cleanAsk(input: ErpBillMatchInput): BillMatchAsk[] {
    if (!Array.isArray(input.lines) || input.lines.length < 1 || input.lines.length > ERP_PURCHASE_LINES_MAX) refuseLines({ code: 'NO_LINES' });
    return input.lines.map((l) => {
        const netMinor = typeof l.net === 'string' ? parseAmountOrZero(l.net) : null;
        if (netMinor === null) refuseLines({ code: 'AMOUNT_INVALID', purchaseOrderLineId: l.purchaseOrderLineId });
        return { purchaseOrderLineId: l.purchaseOrderLineId, quantity: l.quantity, netMinor };
    });
}

/** What every other bill's match in force already asks for, by order line. */
async function billedElsewhere(db: PrismaTx, ctx: RequestContext, billId: string, orderLineIds: string[]): Promise<Map<string, string>> {
    const sums = await db.erpBillMatchLine.groupBy({
        by: ['purchaseOrderLineId'],
        where: { tenantId: ctx.tenantId, purchaseOrderLineId: { in: orderLineIds }, match: { live: true, billId: { not: billId } } },
        _sum: { billedQuantity: true },
    });
    return new Map(sums.map((s) => [s.purchaseOrderLineId, s._sum.billedQuantity?.toFixed() ?? '0']));
}

/**
 * Match an approved bill to its order. The same command answers with the
 * match it wrote. A blocked match is an answer, not a refusal: it is kept,
 * with what it was judged on, and its bill waits for a review.
 */
export async function proposeErpBillMatch(ctx: RequestContext, input: ErpBillMatchInput): Promise<{ match: ErpBillMatchView; replayed: boolean }> {
    await assertErpInventoryPerson(ctx, 'purchasing', 'ErpSupplierBill', input.billId);
    const commandId = assertErpCommandId(input.commandId);
    const asked = cleanAsk(input);
    const reviewerUserId = input.reviewerUserId ?? null;
    const commandHash = erpFingerprint({
        act: 'PROPOSE_BILL_MATCH', billId: input.billId, purchaseOrderId: input.purchaseOrderId, expectedRevision: input.expectedRevision, lines: asked, reviewerUserId,
    });
    const answer = await runInTenantContext(ctx, async (db) => {
        // A repeated command waits for its first, whichever bill it names.
        await db.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `erp-bill-match:${ctx.tenantId}:${commandId}`);
        const prior = await db.erpBillMatch.findFirst({ where: { tenantId: ctx.tenantId, commandId }, select: { id: true, commandHash: true } });
        if (prior) {
            if (prior.commandHash !== commandHash) {
                throw new ConflictError('This command id was used for another bill match.', { reason: 'ERP_BILL_MATCH_COMMAND_REUSED' });
            }
            return { match: await matchViewInTx(db, ctx, prior.id), replayed: true };
        }

        const bill = await lockUnpostedBill(db, ctx, input.billId);
        await lockPurchaseOrderInTx(db, ctx, input.purchaseOrderId);
        const { order, lines } = await readPurchaseOrderInTx(db, ctx, input.purchaseOrderId);
        if (!MATCHABLE.includes(order.status)) {
            throw new ConflictError('A bill is matched to an approved purchase order.', { reason: 'ERP_PURCHASE_ORDER_STATE', status: order.status });
        }
        if (order.supplierId !== bill.supplierId) {
            throw new ConflictError('The bill and the purchase order name different suppliers.', { reason: 'ERP_BILL_MATCH_SUPPLIER' });
        }
        if (order.currency !== bill.currency) {
            throw new ConflictError('The bill and the purchase order are in different currencies.', { reason: 'ERP_BILL_MATCH_CURRENCY' });
        }
        const last = await db.erpBillMatch.findFirst({
            where: { tenantId: ctx.tenantId, billId: bill.id }, orderBy: { revision: 'desc' },
            select: { id: true, revision: true, state: true, flags: true, version: true, reviewTaskId: true },
        });
        if ((last?.revision ?? 0) !== input.expectedRevision) {
            throw erpStaleVersion('bill match', last ? await matchViewInTx(db, ctx, last.id) : null);
        }
        if (last?.state === 'ACCEPTED') {
            throw new ConflictError('This match was accepted. Dispute it before matching the bill again.', { reason: 'ERP_BILL_MATCH_STATE', state: last.state });
        }
        if (reviewerUserId !== null) {
            const ineligible = badRequest('Choose a reviewer who may approve purchases and does not propose this match.', {
                reason: 'ERP_BILL_MATCH_REVIEWER_INELIGIBLE', field: 'reviewerUserId',
            });
            if (!isErpRecordId(reviewerUserId) || reviewerUserId === ctx.userId || !(await memberHoldsErpInventoryKeyInTx(db, ctx, reviewerUserId, 'approve'))) throw ineligible;
            await assertSeatsInTx(db, ctx, 'ERP', [reviewerUserId], ineligible);
        }

        const policy = await readErpPurchasingPolicyInTx(db, ctx.tenantId);
        const elsewhere = await billedElsewhere(db, ctx, bill.id, lines.map((l) => l.id));
        const priorDispute = last !== null && (last.state === 'DISPUTED' || last.flags.includes('PRIOR_DISPUTE'));
        const plan = planBillMatch(bill, asked, lines.map((l) => ({
            id: l.id, lineNo: l.lineNo, unitCode: l.unitCode, quantityText: l.quantityText, unitPrice: l.unitPrice,
            baseQuantity: l.baseQuantity.toFixed(), receivedQuantity: l.receivedQuantity.toFixed(), returnedQuantity: l.returnedQuantity.toFixed(),
            alreadyBilledQuantity: elsewhere.get(l.id) ?? '0',
        })), policy, priorDispute);
        if ('refusal' in plan) refuseLines(plan.refusal);

        if (last) {
            await db.erpBillMatch.updateMany({ where: { id: last.id, tenantId: ctx.tenantId, version: last.version }, data: { live: false, version: { increment: 1 } } });
            await settleErpTaskInTx(db, ctx, last.reviewTaskId, 'CANCELED');
        }
        const revision = (last?.revision ?? 0) + 1;
        const orderLabel = purchaseOrderLabel(order.orderNumber);
        const { lines: matched, ...figures } = plan.match;
        const reviewTaskId = figures.state !== 'BLOCKED' ? null : await openReviewTask(db, ctx, {
            billId: bill.id, purchaseOrderId: order.id, orderLabel, dueDay: bill.dueDay, key: `r${revision}`,
            auditEvent: 'erp_bill_match_blocked', assigneeUserId: reviewerUserId,
        });
        const row = await db.erpBillMatch.create({
            data: {
                tenantId: ctx.tenantId, billId: bill.id, purchaseOrderId: order.id, revision, ...figures, currency: bill.currency, billNetMinor: bill.netMinor,
                lineCount: matched.length, quantityToleranceBp: policy.quantityToleranceBp, priceToleranceBp: policy.priceToleranceBp,
                amountToleranceMinor: policy.amountToleranceMinor, policyVersion: policy.version, reviewTaskId,
                proposedByUserId: ctx.userId, commandId, commandHash,
            },
            select: { id: true },
        });
        await db.erpBillMatchLine.createMany({ data: matched.map((l) => ({ tenantId: ctx.tenantId, matchId: row.id, ...l })) });
        await logEvent(db, ctx, {
            action: 'ERP_BILL_MATCH_PROPOSED', entityType: 'ErpBillMatch', entityId: row.id,
            detailsJson: audit('erp_bill_match_proposed', { billId: bill.id, purchaseOrderId: order.id, revision }, {
                state: figures.state, flags: figures.flags, billNetMinor: bill.netMinor, matchedNetMinor: figures.matchedNetMinor,
                currency: bill.currency, lineCount: matched.length, policyVersion: policy.version, replacesMatchId: last?.id ?? null, taskId: reviewTaskId,
            }),
        });
        return { match: await matchViewInTx(db, ctx, row.id), replayed: false };
    });
    if (!answer.replayed) await moduleTasksChanged(ctx);
    return answer;
}

// ─── The second person ────────────────────────────────────────────────────

export type ErpBillMatchDecisionInput = { expectedVersion: number; decision: 'ACCEPT' | 'DISPUTE'; reviewCode: string };

/**
 * Accept what was held, so the bill may post, or dispute a match, so it may
 * not. Accepting is somebody else's than the proposer's; disputing only holds
 * a bill back, so the proposer may do it.
 */
export async function decideErpBillMatch(ctx: RequestContext, matchId: string, input: ErpBillMatchDecisionInput): Promise<ErpBillMatchView> {
    await assertErpInventoryPerson(ctx, 'approve', 'ErpBillMatch', matchId);
    const accepting = input.decision === 'ACCEPT';
    const codes: readonly string[] = accepting ? ERP_BILL_MATCH_ACCEPT_CODES : ERP_BILL_MATCH_DISPUTE_CODES;
    if (!codes.includes(input.reviewCode)) throw badRequest('Choose a reason from the list.', { reason: 'ERP_FIELD_INVALID', field: 'reviewCode' });
    const view = await runInTenantContext(ctx, async (db) => {
        const named = await readMatch(db, ctx, matchId);
        if (accepting && named.proposedByUserId === ctx.userId) {
            await recordErpDenial(ctx, 'ErpBillMatch', matchId, 'ERP_BILL_MATCH_SECOND_PERSON');
            throw forbidden('A bill match is accepted by a person who did not propose it.', { reason: 'ERP_BILL_MATCH_SECOND_PERSON' });
        }
        const bill = await lockUnpostedBill(db, ctx, named.billId);
        const match = await readMatch(db, ctx, matchId);
        if (match.version !== input.expectedVersion) throw erpStaleVersion('bill match', await matchViewInTx(db, ctx, match.id));
        if (!match.live || !billMatchDecisionAllowed(input.decision, match.state)) {
            throw new ConflictError('The bill match cannot take that decision now.', { reason: 'ERP_BILL_MATCH_STATE', state: match.state, live: match.live });
        }
        let { reviewTaskId } = match;
        // A dispute of a match nobody had to review, or that was accepted, is work for somebody again.
        if (!accepting && match.state !== 'BLOCKED') {
            const { order } = await readPurchaseOrderInTx(db, ctx, match.purchaseOrderId);
            reviewTaskId = await openReviewTask(db, ctx, {
                billId: match.billId, purchaseOrderId: match.purchaseOrderId, orderLabel: purchaseOrderLabel(order.orderNumber), dueDay: bill.dueDay,
                key: `r${match.revision}:v${match.version}`, auditEvent: 'erp_bill_match_disputed', assigneeUserId: null,
            });
        }
        const state = accepting ? 'ACCEPTED' : 'DISPUTED';
        const moved = await db.erpBillMatch.updateMany({
            where: { id: match.id, tenantId: ctx.tenantId, live: true, state: match.state, version: match.version },
            data: { state, reviewTaskId, reviewedByUserId: ctx.userId, reviewedAt: new Date(), reviewCode: input.reviewCode, version: { increment: 1 } },
        });
        if (moved.count !== 1) throw erpStaleVersion('bill match', await matchViewInTx(db, ctx, match.id));
        if (accepting) await settleErpTaskInTx(db, ctx, match.reviewTaskId, 'CLOSED');
        await logEvent(db, ctx, {
            action: accepting ? 'ERP_BILL_MATCH_ACCEPTED' : 'ERP_BILL_MATCH_DISPUTED', entityType: 'ErpBillMatch', entityId: match.id,
            detailsJson: audit(accepting ? 'erp_bill_match_accepted' : 'erp_bill_match_disputed', match, {
                fromState: match.state, flags: match.flags, reviewCode: input.reviewCode, billNetMinor: match.billNetMinor,
                matchedNetMinor: match.matchedNetMinor, currency: match.currency, taskId: reviewTaskId,
            }),
        });
        return matchViewInTx(db, ctx, match.id);
    });
    await moduleTasksChanged(ctx);
    return view;
}
