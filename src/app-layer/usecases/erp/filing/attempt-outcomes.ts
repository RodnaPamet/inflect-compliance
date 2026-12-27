/**
 * What became of an attempt to file, as a person read it (Inflect Business
 * P19).
 *
 * An incoming number says the file arrived and nothing more; only the
 * authority's decision settles a filing. Once it is uncertain whether a file
 * arrived, only a look in the portal closes the attempt as not sent. All of
 * this stays open while handing off is switched off, because a recovery
 * needs it.
 */
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError } from '@/lib/errors/types';
import { dayAsDate, isCalendarDay } from '@/lib/erp/books';
import { effectiveAttemptStatus, notSentCodesFor } from '@/lib/erp/filing/attempt-rules';
import {
    NOT_SENT_CODES, RECEIPT_WITHDRAWN_CODES, SIGNING_REFUSED_CODES, UNCERTAIN_CODES, type NotSentCode, type ReceiptWithdrawnCode, type SigningRefusedCode, type UncertainCode,
} from '@/lib/erp/filing/adapters';
import type { ErpPacketService } from '@/lib/erp/filing/contract';
import { rejectionCorrectionDay } from '@/lib/erp/filing/scope-rules';
import { assertErpPerson } from '../policy';
import { ERP_TAX_ACQUISITIONS } from '../tax-filings';
import { cleanTaxRef, oneOf, sofiaDay } from '../tax-support';
import { answerAdapterOf } from './adapters';
import {
    assertAttemptStep, assertAttemptVersion, attemptCommand, attemptReplayed, attemptView, cleanMomentAfter, cleanSha256, lockAttempt, signedFileRecordedInTx, writeAttemptStep,
    type AttemptCommand, type AttemptRow,
} from './attempt-support';
import { settleFilingPacketInTx } from './packets';
import { scopeInForceInTx } from './support';

/** Take one step a person reports, once: the same command again answers with the attempt as it is. */
async function record(
    ctx: RequestContext, attemptId: string, expectedVersion: number, command: AttemptCommand, now: Date, step: (db: PrismaTx, a: AttemptRow) => Promise<AttemptRow>,
) {
    return runInTenantContext(ctx, async (db) => {
        const a = await lockAttempt(db, ctx, attemptId);
        if (await attemptReplayed(db, ctx, a.id, command)) return { ...attemptView(a, now), replayed: true };
        assertAttemptVersion(a, expectedVersion, now);
        return { ...attemptView(await step(db, a), now), replayed: false };
    });
}

/** A direct channel may still be answering, so nobody says yet that nothing was sent. */
function assertNotInFlight(a: AttemptRow, now: Date): void {
    if (a.attemptChannel !== 'PORTAL_HANDOFF' && effectiveAttemptStatus(a, now) === 'DISPATCHING') {
        throw new ConflictError('The answer to this attempt is still awaited.', { reason: 'ERP_FILING_ATTEMPT_IN_FLIGHT' });
    }
}

/**
 * The file could not be signed, so nothing was sent. After a handoff that is
 * a claim about something that may already have left, so it takes the same
 * evidence as "not sent", and a handoff that named the signed file's hash
 * rules it out: that file was signed.
 */
export async function recordErpFilingSigningRefusal(
    ctx: RequestContext, attemptId: string, input: { expectedVersion: number; code: SigningRefusedCode; evidenceSha256?: string; commandId: string }, now = new Date(),
) {
    await assertErpPerson(ctx, 'filings_manage', 'ErpFilingAttempt', attemptId);
    const code = oneOf(input.code, SIGNING_REFUSED_CODES, 'code');
    const noticeSha256 = cleanSha256(input.evidenceSha256, 'evidenceSha256');
    const command = attemptCommand(ctx, input.commandId, { attemptId, step: 'SIGNING_REFUSED', expectedVersion: input.expectedVersion, code, noticeSha256 });
    return record(ctx, attemptId, input.expectedVersion, command, now, async (db, a) => {
        assertAttemptStep(a, 'SIGNING_REFUSED');
        assertNotInFlight(a, now);
        if (effectiveAttemptStatus(a, now) === 'UNKNOWN') {
            throw new ConflictError('It is not certain whether this was sent. Look in the portal first.', { reason: 'ERP_FILING_ATTEMPT_UNCERTAIN' });
        }
        const handedOff = a.attemptStatus === 'DISPATCHING';
        if (handedOff && (await signedFileRecordedInTx(db, ctx, a.id))) {
            throw new ConflictError('A signed file was recorded at the handoff, so signing was not refused. Say what became of the file.', { reason: 'ERP_FILING_SIGNED_FILE_RECORDED' });
        }
        if (handedOff && !noticeSha256) {
            throw badRequest('Keep what shows that nothing was sent, and give its hash.', { reason: 'ERP_FILING_EVIDENCE_REQUIRED', field: 'evidenceSha256' });
        }
        return writeAttemptStep(db, ctx, a, command, {
            kind: 'SIGNING_REFUSED', occurredAt: now, acquisition: handedOff ? 'PORTAL' : 'INFLECT', codes: [code], noticeSha256, data: { settledAt: now },
        });
    });
}

/** Nobody can say whether the file arrived. The attempt waits for a look in the portal and is never repeated. */
export async function recordErpFilingUncertain(ctx: RequestContext, attemptId: string, input: { expectedVersion: number; code: UncertainCode; commandId: string }, now = new Date()) {
    await assertErpPerson(ctx, 'filings_manage', 'ErpFilingAttempt', attemptId);
    const code = oneOf(input.code, UNCERTAIN_CODES, 'code');
    const command = attemptCommand(ctx, input.commandId, { attemptId, step: 'UNCERTAIN', expectedVersion: input.expectedVersion, code });
    return record(ctx, attemptId, input.expectedVersion, command, now, async (db, a) => {
        assertAttemptStep(a, 'UNCERTAIN');
        assertNotInFlight(a, now);
        return writeAttemptStep(db, ctx, a, command, { kind: 'UNCERTAIN', occurredAt: now, acquisition: 'PORTAL', codes: [code] });
    });
}

/**
 * Close an attempt that reached nobody, so the filing can be tried again.
 * After a handoff it takes evidence, such as a picture of the portal's list,
 * and after a doubt only that list counts.
 */
export async function recordErpFilingNotSent(
    ctx: RequestContext, attemptId: string, input: { expectedVersion: number; code: NotSentCode; evidenceSha256?: string; commandId: string }, now = new Date(),
) {
    await assertErpPerson(ctx, 'filings_manage', 'ErpFilingAttempt', attemptId);
    const code = oneOf(input.code, NOT_SENT_CODES, 'code');
    const noticeSha256 = cleanSha256(input.evidenceSha256, 'evidenceSha256');
    const command = attemptCommand(ctx, input.commandId, { attemptId, step: 'NOT_SENT', expectedVersion: input.expectedVersion, code, noticeSha256 });
    return record(ctx, attemptId, input.expectedVersion, command, now, async (db, a) => {
        assertAttemptStep(a, 'NOT_SENT');
        assertNotInFlight(a, now);
        const allowed = notSentCodesFor(effectiveAttemptStatus(a, now));
        if (!allowed.includes(code)) {
            throw new ConflictError('This does not show that nothing was sent.', { reason: 'ERP_FILING_NOT_SENT_CODE', allowed });
        }
        if (a.attemptStatus !== 'READY' && !noticeSha256) {
            throw badRequest('Keep what shows that nothing was sent, and give its hash.', { reason: 'ERP_FILING_EVIDENCE_REQUIRED', field: 'evidenceSha256' });
        }
        return writeAttemptStep(db, ctx, a, command, {
            kind: 'NOT_SENT', occurredAt: now, acquisition: a.attemptStatus === 'READY' ? 'INFLECT' : 'PORTAL', codes: [code], noticeSha256, data: { settledAt: now },
        });
    });
}

/** One number stands for one submission in the whole workspace, whichever service it was for. */
async function assertIncomingNumberFree(db: PrismaTx, ctx: RequestContext, a: AttemptRow, incomingNumber: string): Promise<void> {
    // The lock a VAT receipt takes, so one number is never given to both at once.
    await db.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `erp-tax-incoming:${ctx.tenantId}:${incomingNumber}`);
    const where = { tenantId: ctx.tenantId, incomingNumber };
    const used = (await db.erpFilingAttempt.findFirst({ where: { ...where, id: { not: a.id } }, select: { id: true } }))
        ?? (await db.erpTaxPackage.findFirst({ where, select: { id: true } }))
        ?? (await db.erpFilingObligation.findFirst({ where: { tenantId: ctx.tenantId, filingReference: incomingNumber }, select: { id: true } }));
    if (used) throw new ConflictError('Another filing has this incoming number.', { reason: 'ERP_TAX_INCOMING_NUMBER_USED' });
}

export interface ErpFilingReceiptInput {
    expectedVersion: number;
    incomingNumber: string;
    receivedAt: string;
    acquisition: string;
    noticeSha256?: string;
    commandId: string;
}

/** Record the incoming number. The filing stays open: a receipt is not an acceptance. */
export async function recordErpFilingReceipt(ctx: RequestContext, attemptId: string, input: ErpFilingReceiptInput, now = new Date()) {
    await assertErpPerson(ctx, 'filings_manage', 'ErpFilingAttempt', attemptId);
    const acquisition = oneOf(input.acquisition, ERP_TAX_ACQUISITIONS, 'acquisition');
    const incomingNumber = cleanTaxRef(input.incomingNumber, 'incomingNumber');
    const noticeSha256 = cleanSha256(input.noticeSha256, 'noticeSha256');
    const command = attemptCommand(ctx, input.commandId, {
        attemptId, step: 'RECEIPT', expectedVersion: input.expectedVersion, incomingNumber, receivedAt: input.receivedAt, acquisition, noticeSha256,
    });
    return record(ctx, attemptId, input.expectedVersion, command, now, async (db, a) => {
        assertAttemptStep(a, 'RECEIPT');
        const receivedAt = cleanMomentAfter(input.receivedAt, a.dispatchedAt, now);
        await assertIncomingNumberFree(db, ctx, a, incomingNumber);
        return writeAttemptStep(db, ctx, a, command, {
            kind: 'RECEIPT', occurredAt: receivedAt, acquisition, incomingNumber, noticeSha256, data: { incomingNumber, receivedAt },
        });
    });
}

/**
 * Take a wrongly recorded incoming number off an attempt. The number stays in
 * the history and is free for the filing it belongs to. The attempt is then
 * uncertain again, because the only thing that said the file arrived is gone.
 */
export async function withdrawErpFilingReceipt(
    ctx: RequestContext, attemptId: string, input: { expectedVersion: number; code: ReceiptWithdrawnCode; acquisition: string; evidenceSha256: string; commandId: string }, now = new Date(),
) {
    await assertErpPerson(ctx, 'filings_manage', 'ErpFilingAttempt', attemptId);
    const code = oneOf(input.code, RECEIPT_WITHDRAWN_CODES, 'code');
    const acquisition = oneOf(input.acquisition, ERP_TAX_ACQUISITIONS, 'acquisition');
    const noticeSha256 = cleanSha256(input.evidenceSha256, 'evidenceSha256');
    if (!noticeSha256) throw badRequest('Keep what shows the mistake, and give its hash.', { reason: 'ERP_FILING_EVIDENCE_REQUIRED', field: 'evidenceSha256' });
    const command = attemptCommand(ctx, input.commandId, { attemptId, step: 'RECEIPT_WITHDRAWN', expectedVersion: input.expectedVersion, code, acquisition, noticeSha256 });
    return record(ctx, attemptId, input.expectedVersion, command, now, async (db, a) => {
        assertAttemptStep(a, 'RECEIPT_WITHDRAWN');
        return writeAttemptStep(db, ctx, a, command, {
            kind: 'RECEIPT_WITHDRAWN', occurredAt: now, acquisition, codes: [code], incomingNumber: a.incomingNumber, noticeSha256, data: { incomingNumber: null, receivedAt: null },
        });
    });
}

export interface ErpFilingDecisionInput {
    expectedVersion: number;
    outcome: 'ACCEPTED' | 'REJECTED';
    decidedAt: string;
    acquisition: string;
    /** The notice the decision was read in. */
    noticeSha256: string;
    /** НАП's own codes: at least one for a rejection, none for an acceptance. */
    rejectionCodes?: string[];
    /** As the notice says it. Left out, it is counted by the service's rules. */
    correctionDueDay?: string;
    commandId: string;
}

/** By when a rejected filing is replaced: the notice's own day, or the one the rules give. */
async function correctionDueDayInTx(db: PrismaTx, ctx: RequestContext, a: AttemptRow, stated: string | undefined, decidedOn: string): Promise<string> {
    if (stated !== undefined) {
        if (stated < decidedOn) throw badRequest('A correction is due after the decision.', { reason: 'ERP_FIELD_INVALID', field: 'correctionDueDay' });
        return stated;
    }
    const service = a.filingService as ErpPacketService;
    const scope = await scopeInForceInTx(db, ctx, a.bookId, service, a.packet.periodLabel);
    const basis = scope ? await db.erpFilingScope.findFirst({ where: { id: scope.id, tenantId: ctx.tenantId }, select: { basisCode: true } }) : null;
    return rejectionCorrectionDay(service, a.packet.periodLabel, decidedOn, basis?.basisCode ?? null);
}

/** Record what the authority decided. An acceptance closes the filing; a rejection asks for a corrected one. */
export async function recordErpFilingDecision(ctx: RequestContext, attemptId: string, input: ErpFilingDecisionInput, now = new Date()) {
    await assertErpPerson(ctx, 'filings_manage', 'ErpFilingAttempt', attemptId);
    const outcome = oneOf(input.outcome, ['ACCEPTED', 'REJECTED'] as const, 'outcome');
    const acquisition = oneOf(input.acquisition, ERP_TAX_ACQUISITIONS, 'acquisition');
    const noticeSha256 = cleanSha256(input.noticeSha256, 'noticeSha256');
    if (!noticeSha256) throw badRequest('Keep the authority\'s notice, and give its hash.', { reason: 'ERP_FILING_EVIDENCE_REQUIRED', field: 'noticeSha256' });
    const codes = [...new Set((input.rejectionCodes ?? []).map((c) => cleanTaxRef(c, 'rejectionCodes')))].sort();
    if (outcome === 'REJECTED' ? codes.length === 0 || codes.length > 50 : codes.length > 0) {
        throw badRequest('A rejection names 1 to 50 error codes, and an acceptance none.', { reason: 'ERP_FIELD_INVALID', field: 'rejectionCodes' });
    }
    if (input.correctionDueDay !== undefined && (outcome === 'ACCEPTED' || !isCalendarDay(input.correctionDueDay))) {
        throw badRequest('A correction deadline belongs to a rejection and is written YYYY-MM-DD.', { reason: 'ERP_FIELD_INVALID', field: 'correctionDueDay' });
    }
    const command = attemptCommand(ctx, input.commandId, {
        attemptId, step: outcome, expectedVersion: input.expectedVersion, decidedAt: input.decidedAt, acquisition, noticeSha256, codes, correctionDueDay: input.correctionDueDay ?? null,
    });
    return record(ctx, attemptId, input.expectedVersion, command, now, async (db, a) => {
        if (outcome === 'ACCEPTED' && a.attemptStatus !== 'RECEIVED') {
            throw new ConflictError('Record the incoming number before the decision.', { reason: 'ERP_FILING_ATTEMPT_STATE', attemptStatus: a.attemptStatus });
        }
        assertAttemptStep(a, outcome);
        const adapter = answerAdapterOf(a);
        if (codes.some((c) => !adapter.rejectionCode.test(c))) throw badRequest('This is not one of the listed codes.', { reason: 'ERP_FIELD_INVALID', field: 'rejectionCodes' });
        const decidedAt = cleanMomentAfter(input.decidedAt, a.receivedAt ?? a.dispatchedAt, now);
        const due = outcome === 'REJECTED' ? await correctionDueDayInTx(db, ctx, a, input.correctionDueDay, sofiaDay(decidedAt)) : null;
        const row = await writeAttemptStep(db, ctx, a, command, {
            kind: outcome, occurredAt: decidedAt, acquisition, incomingNumber: a.incomingNumber, noticeSha256, codes,
            data: { settledAt: decidedAt, correctionDueDay: due ? dayAsDate(due) : null },
        });
        await settleFilingPacketInTx(db, ctx, row.packetId, outcome, now);
        if (outcome === 'ACCEPTED') await fileRegisterInTx(db, ctx, row);
        return row;
    });
}

/** Close the register's filing with the accepted number. A corrected filing keeps the number it was first filed under. */
async function fileRegisterInTx(db: PrismaTx, ctx: RequestContext, a: AttemptRow): Promise<void> {
    const filing = await db.erpFilingObligation.findFirstOrThrow({ where: { id: a.filingId, tenantId: ctx.tenantId }, select: { id: true, status: true, version: true } });
    if (filing.status !== 'HANDED_OFF') return;
    await db.erpFilingObligation.update({
        where: { id: filing.id, version: filing.version },
        data: {
            status: 'FILED', filingReference: a.incomingNumber, filedOn: dayAsDate(sofiaDay(a.receivedAt as Date)), recordedByUserId: ctx.userId, version: filing.version + 1,
        },
    });
    await logEvent(db, ctx, {
        action: 'ERP_FILING_FILED', entityType: 'ErpFilingObligation', entityId: filing.id,
        detailsJson: { category: 'custom', event: 'erp_filing_filed', service: a.filingService, attemptId: a.id, packetId: a.packetId },
    });
}
