/** Reading filing attempts and the ones still waiting for an answer (Inflect Business P19). */
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext } from '@/lib/db-context';
import { ATTEMPT_STEPS, ERP_ATTEMPT_STATUSES, ERP_PACKET_SERVICES, OPEN_ATTEMPT_STATUSES, type ErpAttemptStatus, type ErpPacketService } from '@/lib/erp/filing/contract';
import { ERP_FILING_DISPATCH_ACTIVE } from '@/lib/erp/filing/brake';
import { filingAdapterFor } from '@/lib/erp/filing/adapters';
import { assertErp, erpPageSize, holdsErpKey, isErpPerson, isErpRecordId } from '../policy';
import { oneOf, readTaxBook } from '../tax-support';
import { attemptSelect, attemptView, isOpenAttempt, readAttempt } from './attempt-support';
import { packetServiceOf } from './services';
import { standingsInTx } from './standing';

const DAY_MS = 86_400_000;
const mayFile = (ctx: RequestContext) => isErpPerson(ctx) && holdsErpKey(ctx, 'filings_manage');

export async function listErpFilingAttempts(
    ctx: RequestContext, query: { bookId: string; service?: string; packetId?: string; status?: string; cursor?: string; limit?: number }, now = new Date(),
) {
    await assertErp(ctx, 'view', 'ErpFilingAttempt', query.bookId);
    const take = erpPageSize(query.limit);
    return runInTenantContext(ctx, async (db) => {
        const book = await readTaxBook(db, ctx, query.bookId);
        const rows = await db.erpFilingAttempt.findMany({
            where: {
                tenantId: ctx.tenantId, bookId: book.id, ...(query.packetId ? { packetId: query.packetId } : {}),
                ...(query.service ? { filingService: oneOf(query.service, ERP_PACKET_SERVICES, 'service') } : {}),
                ...(query.status ? { attemptStatus: oneOf(query.status, ERP_ATTEMPT_STATUSES, 'status') } : {}),
            },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: take + 1, select: attemptSelect,
            ...(query.cursor && isErpRecordId(query.cursor) ? { cursor: { id: query.cursor }, skip: 1 } : {}),
        });
        const page = rows.slice(0, take).map((a) => attemptView(a, now));
        return { rows: page, nextCursor: rows.length > take ? page[page.length - 1].id : null, can: { prepare: mayFile(ctx) } };
    });
}

/** One attempt with its whole history, and which steps this person may take on it now. */
export async function getErpFilingAttempt(ctx: RequestContext, attemptId: string, now = new Date()) {
    await assertErp(ctx, 'view', 'ErpFilingAttempt', attemptId);
    return runInTenantContext(ctx, async (db) => {
        const a = await readAttempt(db, ctx, attemptId);
        const events = await db.erpFilingAttemptEvent.findMany({
            where: { tenantId: ctx.tenantId, attemptId: a.id }, orderBy: { attemptVersion: 'asc' }, take: 200,
            select: {
                id: true, attemptVersion: true, eventKind: true, fromStatus: true, toStatus: true, occurredAt: true, acquisition: true, incomingNumber: true, signedSha256: true,
                timestampSha256: true, noticeSha256: true, outcomeCodes: true, ownerUserId: true, recordedByUserId: true, createdAt: true,
            },
        });
        const attempt = attemptView(a, now);
        const files = mayFile(ctx);
        const step = (kind: keyof typeof ATTEMPT_STEPS) => files && ATTEMPT_STEPS[kind].from.includes(attempt.status);
        const handoff = packetServiceOf(a.filingService).handoffRefusal(a.packet.periodLabel);
        // While a direct channel may still answer, nobody says that nothing was sent.
        const inFlight = a.attemptChannel !== 'PORTAL_HANDOFF' && attempt.status === 'DISPATCHING';
        const adapter = filingAdapterFor(a.filingService);
        const signed = events.some((e) => e.eventKind === 'HANDED_OFF' && e.signedSha256 !== null);
        return {
            attempt, events, handoffStopped: ERP_FILING_DISPATCH_ACTIVE ? handoff?.reason ?? null : 'ERP_FILING_DISPATCH_PAUSED',
            codes: { signingRefused: adapter?.signingRefusedCodes ?? [], uncertain: adapter?.uncertainCodes ?? [], notSent: attempt.notSentCodes, receiptWithdrawn: adapter?.receiptWithdrawnCodes ?? [] },
            can: {
                handOff: step('HANDED_OFF') && ERP_FILING_DISPATCH_ACTIVE && !handoff, recordSigningRefusal: step('SIGNING_REFUSED') && !inFlight && !signed,
                markUncertain: step('UNCERTAIN') && !inFlight, recordNotSent: step('NOT_SENT') && !inFlight, recordReceipt: step('RECEIPT'), withdrawReceipt: step('RECEIPT_WITHDRAWN'), recordAcceptance: step('ACCEPTED'),
                recordRejection: step('REJECTED'), changeOwner: files && isOpenAttempt(a.attemptStatus),
            },
        };
    });
}

const UNRESOLVED_MAX = 500;

/**
 * Every attempt somebody still has to do something about, oldest first: one
 * with no outcome, one НАП refused that nobody replaced, and one that turned
 * out never to have been sent while its filing is still owed.
 */
export async function listUnresolvedErpFilingAttempts(ctx: RequestContext, query: { bookId: string }, now = new Date()) {
    await assertErp(ctx, 'view', 'ErpFilingAttempt', query.bookId);
    return runInTenantContext(ctx, async (db) => {
        const book = await readTaxBook(db, ctx, query.bookId);
        const waiting: ErpAttemptStatus[] = [...OPEN_ATTEMPT_STATUSES, 'REJECTED', 'NOT_SENT'];
        const found = await db.erpFilingAttempt.findMany({
            where: { tenantId: ctx.tenantId, bookId: book.id, attemptStatus: { in: waiting } }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: UNRESOLVED_MAX + 1, select: attemptSelect,
        });
        // An attempt another one followed is history: its successor is the one to act on.
        const followed = await db.erpFilingAttempt.findMany({
            where: { tenantId: ctx.tenantId, bookId: book.id, replacesAttemptId: { in: found.map((a) => a.id) } }, take: UNRESOLVED_MAX + 1, select: { replacesAttemptId: true },
        });
        const past = new Set(followed.map((a) => a.replacesAttemptId));
        const last = found.slice(0, UNRESOLVED_MAX).filter((a) => !past.has(a.id));
        const standing = await standingsInTx(db, ctx, book.id, [...new Set(last.map((a) => a.packet.periodLabel))], now);
        const rows = last.flatMap((a) => {
            const view = attemptView(a, now);
            const { nextStep, packet } = standing(a.filingService as ErpPacketService, a.packet.periodLabel);
            // Nothing more to do: the filing turned out not to be owed, or was settled another way.
            if (nextStep === 'NONE') return [];
            return [{ ...view, nextStep, ageDays: Math.max(0, Math.floor((now.getTime() - view.waitingSince.getTime()) / DAY_MS)), newestPacket: packet, open: isOpenAttempt(a.attemptStatus) }];
        }).sort((x, y) => x.waitingSince.getTime() - y.waitingSince.getTime());
        return { bookId: book.id, rows, truncated: found.length > UNRESOLVED_MAX };
    });
}
