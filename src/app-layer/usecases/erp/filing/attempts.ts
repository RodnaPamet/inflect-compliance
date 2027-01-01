/**
 * One try at filing an approved packet (Inflect Business P19).
 *
 * An attempt is prepared, then handed off. The handoff is committed BEFORE
 * anything leaves, so a lost answer leaves a record of what may have been
 * sent, and an attempt in doubt is never repeated: while one is open, no
 * other attempt or packet of the same filing is started. Every attempt has
 * an owner who answers for its outcome, which `attempt-outcomes.ts` records.
 *
 * The register keeps the FIRST handoff of a filing. A filing already handed
 * off or filed stays so when a later attempt follows, because a handoff that
 * happened is not undone by one that came to nothing.
 */
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { ConflictError } from '@/lib/errors/types';
import { filingAdapterFor } from '@/lib/erp/filing/adapters';
import { ERP_FILING_DISPATCH_ACTIVE } from '@/lib/erp/filing/brake';
import { filingDeadline } from '@/lib/erp/filing/calendar';
import { OPEN_ATTEMPT_STATUSES, type ErpPacketService } from '@/lib/erp/filing/contract';
import { assertErpPerson, isErpRecordId } from '../policy';
import { assertNapAuthorityLiveInTx, ensureErpFilingInTx } from '../filings';
import { lockTaxBook, readTaxBook } from '../tax-support';
import { adapterOfAttempt, askTransport, channelOf, transportOfAttempt } from './adapters';
import {
    assertAttemptOwnerInTx, assertAttemptStep, assertAttemptVersion, attemptCommand, attemptReplayed, attemptView, cleanSha256, isOpenAttempt, lockAttempt, readAttempt,
    writeAttemptStep, type AttemptRow,
} from './attempt-support';
import { correctionBasisRefusalInTx, rulesRefusalInTx } from './amendments';
import { filingPacketIsCurrentInTx, readApprovedPacketInTx, readFilingPacketInTx } from './packets';
import { packetServiceOf } from './services';
import { scopeInForceInTx } from './support';
import { assertErpEffectsOpenInTx } from '../cutover/authority';
import { assertHandOffNotLostInTx } from '../cutover/lost-effects';

/** The approved packet, still true to its sources and still owed. Asked when an attempt starts and when it leaves. */
async function fileablePacketInTx(db: PrismaTx, ctx: RequestContext, packetId: string, now: Date) {
    const p = await readApprovedPacketInTx(db, ctx, packetId);
    if (p.amendmentBasis === 'WRITTEN_NOTICE') {
        throw new ConflictError('НАП is told of this correction in writing. The packet holds the figures for that letter, and nothing is uploaded from it.', { reason: 'ERP_FILING_WRITTEN_NOTICE_NEEDED' });
    }
    if (!(await filingPacketIsCurrentInTx(db, ctx, p))) {
        throw new ConflictError('A record this was prepared from changed. Prepare it again.', { reason: 'ERP_FILING_SOURCE_CHANGED' });
    }
    const scope = await scopeInForceInTx(db, ctx, p.bookId, p.filingService as ErpPacketService, p.periodLabel);
    if (scope?.scopeDecision !== 'IN_SCOPE') throw new ConflictError('It is no longer approved that this filing is owed for the period.', { reason: 'ERP_FILING_OUT_OF_SCOPE' });
    const refusal = (await correctionBasisRefusalInTx(db, ctx, packetServiceOf(p.filingService), p, now)) ?? (await rulesRefusalInTx(db, ctx, p));
    if (refusal) throw refusal;
    return p;
}

function assertStillRequired(filing: { readonly status: string }): void {
    if (filing.status === 'NOT_REQUIRED') {
        throw new ConflictError('The register says this filing is not required. Open it again first, if it is owed after all.', { reason: 'ERP_FILING_NOT_REQUIRED' });
    }
}

/** Get an approved packet ready to file, under a live authority and with a named owner. Nothing leaves. */
export async function prepareErpFilingAttempt(ctx: RequestContext, input: { packetId: string; authorityId: string; ownerUserId: string; commandId: string }, now = new Date()) {
    await assertErpPerson(ctx, 'filings_manage', 'ErpFilingPacket', input.packetId);
    const command = attemptCommand(ctx, input.commandId, { packetId: input.packetId, authorityId: input.authorityId, ownerUserId: input.ownerUserId });
    return runInTenantContext(ctx, async (db) => {
        const book = await readTaxBook(db, ctx, (await readFilingPacketInTx(db, ctx, input.packetId)).bookId);
        await lockTaxBook(db, book.id);
        const before = await db.erpFilingAttempt.findFirst({ where: { tenantId: ctx.tenantId, commandId: command.commandId }, select: { id: true, commandHash: true } });
        if (before) {
            if (before.commandHash !== command.commandHash) throw new ConflictError('This command id was used for something else.', { reason: 'ERP_COMMAND_REUSED' });
            return { ...attemptView(await readAttempt(db, ctx, before.id), now), replayed: true };
        }
        const p = await fileablePacketInTx(db, ctx, input.packetId, now);
        const service = p.filingService as ErpPacketService;
        const due = filingDeadline(service, p.periodLabel);
        const filing = await ensureErpFilingInTx(db, ctx, { bookId: book.id, service, periodLabel: p.periodLabel, deadline: due?.dueDay ?? null });
        // The day of a file asked for by НАП is in its request, which only a person has read.
        if (!filing) throw new ConflictError('Add this filing to the register with the day НАП named, then prepare the attempt.', { reason: 'ERP_FILING_DEADLINE_NEEDED' });
        assertStillRequired(filing);
        const last = await db.erpFilingAttempt.findFirst({
            where: { tenantId: ctx.tenantId, filingId: filing.id }, orderBy: { attemptNo: 'desc' }, select: { id: true, attemptNo: true, attemptStatus: true },
        });
        if (last && isOpenAttempt(last.attemptStatus)) {
            throw new ConflictError('An attempt to file this is not settled. Record what happened to it first.', { reason: 'ERP_FILING_ATTEMPT_OPEN', attemptId: last.id });
        }
        if (!isErpRecordId(input.authorityId)) throw new ConflictError('This authority cannot be used now.', { reason: 'ERP_NAP_AUTHORITY_UNKNOWN' });
        await assertNapAuthorityLiveInTx(db, ctx.tenantId, input.authorityId, { service, taxpayerId: book.taxpayerId }, now);
        await assertAttemptOwnerInTx(db, ctx, input.ownerUserId, 'chosen');
        const { id } = await db.erpFilingAttempt.create({
            data: {
                tenantId: ctx.tenantId, bookId: book.id, filingId: filing.id, packetId: p.id, packetHash: p.packetHash as string, filingService: service,
                adapterCode: filingAdapterFor(service).adapterCode, attemptChannel: channelOf(service), attemptNo: (last?.attemptNo ?? 0) + 1, attemptStatus: 'READY',
                ownerUserId: input.ownerUserId, authorityId: input.authorityId, replacesAttemptId: last?.id ?? null, createdByUserId: ctx.userId as string, ...command,
            },
            select: { id: true },
        });
        await db.erpFilingAttemptEvent.create({
            data: {
                tenantId: ctx.tenantId, attemptId: id, attemptVersion: 1, eventKind: 'PREPARED', fromStatus: null, toStatus: 'READY', occurredAt: now, acquisition: 'INFLECT',
                outcomeCodes: [], ownerUserId: input.ownerUserId, recordedByUserId: ctx.userId as string, ...command,
            },
        });
        const row = await readAttempt(db, ctx, id);
        await logEvent(db, ctx, {
            action: 'ERP_FILING_ATTEMPT_PREPARED', entityType: 'ErpFilingAttempt', entityId: id,
            detailsJson: {
                category: 'custom', event: 'erp_filing_attempt_prepared', bookId: book.id, service, periodLabel: p.periodLabel, attemptNo: row.attemptNo, packetId: p.id,
                packetHash: row.packetHash, authorityId: row.authorityId, ownerUserId: row.ownerUserId, adapterCode: row.adapterCode, replacesAttemptId: row.replacesAttemptId,
            },
        });
        return { ...attemptView(row, now), replayed: false };
    });
}

/** Mark the register's filing as handed off. One that was before keeps its first handoff. */
async function handOffRegisterInTx(db: PrismaTx, ctx: RequestContext, a: AttemptRow, now: Date): Promise<void> {
    const filing = await db.erpFilingObligation.findFirstOrThrow({ where: { id: a.filingId, tenantId: ctx.tenantId }, select: { id: true, status: true, version: true } });
    if (filing.status !== 'OPEN') return;
    await db.erpFilingObligation.update({
        where: { id: filing.id, version: filing.version },
        data: { status: 'HANDED_OFF', authorityId: a.authorityId, handedOffAt: now, handedOffByUserId: ctx.userId, version: filing.version + 1 },
    });
    await logEvent(db, ctx, {
        action: 'ERP_FILING_HANDED_OFF', entityType: 'ErpFilingObligation', entityId: filing.id,
        detailsJson: { category: 'custom', event: 'erp_filing_handed_off', authorityId: a.authorityId, service: a.filingService, attemptId: a.id },
    });
}

/**
 * Hand an attempt off. For the portal this is a person's own act: from here
 * on, Inflect assumes the file may have arrived until somebody says what
 * happened. Were a direct channel ever approved, it is asked once, after the
 * commit and outside any transaction. A hand-off that records a filing made
 * before a restore (`recordsLostEffectId`) asks no channel: it is there already.
 */
export async function handOffErpFilingAttempt(
    ctx: RequestContext, attemptId: string,
    input: { expectedVersion: number; commandId: string; signedSha256?: string; timestampSha256?: string; recordsLostEffectId?: string }, now = new Date(),
) {
    await assertErpPerson(ctx, 'filings_manage', 'ErpFilingAttempt', attemptId);
    const signedSha256 = cleanSha256(input.signedSha256, 'signedSha256');
    const timestampSha256 = cleanSha256(input.timestampSha256, 'timestampSha256');
    const records = input.recordsLostEffectId ? { recordsLostEffectId: input.recordsLostEffectId } : {};
    const command = attemptCommand(ctx, input.commandId, { attemptId, step: 'HANDED_OFF', expectedVersion: input.expectedVersion, signedSha256, timestampSha256, ...records });
    const left = await runInTenantContext(ctx, async (db) => {
        const a = await lockAttempt(db, ctx, attemptId);
        // A repeated click learns what happened. It never sends again.
        if (await attemptReplayed(db, ctx, a.id, command)) return { row: a, transport: null, replayed: true };
        if (!ERP_FILING_DISPATCH_ACTIVE) throw new ConflictError('Handing filings off is switched off.', { reason: 'ERP_FILING_DISPATCH_PAUSED' });
        assertAttemptStep(a, 'HANDED_OFF');
        assertAttemptVersion(a, input.expectedVersion, now);
        adapterOfAttempt(a);
        const p = await fileablePacketInTx(db, ctx, a.packetId, now);
        const refusal = packetServiceOf(p.filingService).handoffRefusal(p.periodLabel);
        if (refusal) throw new ConflictError(refusal.message, { reason: refusal.reason });
        const transport = transportOfAttempt(a);
        const book = await readTaxBook(db, ctx, a.bookId);
        await assertNapAuthorityLiveInTx(db, ctx.tenantId, a.authorityId, { service: a.filingService as ErpPacketService, taxpayerId: book.taxpayerId }, now);
        await assertAttemptOwnerInTx(db, ctx, a.ownerUserId, 'already');
        assertStillRequired(await db.erpFilingObligation.findFirstOrThrow({ where: { id: a.filingId, tenantId: ctx.tenantId }, select: { status: true } }));
        await assertErpEffectsOpenInTx(db, ctx, { bookId: a.bookId, domain: 'FILINGS', act: 'SEND' });
        await assertHandOffNotLostInTx(db, ctx, { bookId: a.bookId, kind: 'FILING', sourceReference: a.filingId, recordId: a.id, ...records });
        const row = await writeAttemptStep(db, ctx, a, command, {
            kind: 'HANDED_OFF', occurredAt: now, acquisition: 'INFLECT', signedSha256, timestampSha256, data: { dispatchedAt: now, dispatchedByUserId: ctx.userId },
        });
        await handOffRegisterInTx(db, ctx, row, now);
        return { row, transport: input.recordsLostEffectId ? null : transport, replayed: false };
    });
    if (!left.transport) return { ...attemptView(left.row, now), replayed: left.replayed };
    const { row } = left;
    const outcome = await askTransport(left.transport, {
        service: row.filingService as ErpPacketService, attemptId: row.id, adapterCode: row.adapterCode, packetId: row.packetId, packetHash: row.packetHash, periodLabel: row.packet.periodLabel,
    });
    return runInTenantContext(ctx, async (db) => {
        const a = await lockAttempt(db, ctx, row.id);
        // Somebody already recorded what they saw, and a person's word stands.
        if (a.attemptStatus !== 'DISPATCHING') return { ...attemptView(a, now), replayed: false };
        const answer = attemptCommand(ctx, `${row.id}:answer`, { attemptId: row.id, outcome });
        const at = new Date(Math.max(now.getTime(), Date.now()));
        const settled = outcome.kind === 'NOT_SENT'
            ? await writeAttemptStep(db, ctx, a, answer, { kind: 'NOT_SENT', occurredAt: at, acquisition: 'INFLECT', codes: ['NOT_SUBMITTED'], data: { settledAt: at } })
            : await writeAttemptStep(db, ctx, a, answer, { kind: 'UNCERTAIN', occurredAt: at, acquisition: 'INFLECT', codes: [outcome.code] });
        return { ...attemptView(settled, now), replayed: false };
    });
}

/** Give an unsettled attempt to somebody else to answer for. */
export async function changeErpFilingAttemptOwner(ctx: RequestContext, attemptId: string, input: { expectedVersion: number; ownerUserId: string; commandId: string }, now = new Date()) {
    await assertErpPerson(ctx, 'filings_manage', 'ErpFilingAttempt', attemptId);
    const command = attemptCommand(ctx, input.commandId, { attemptId, step: 'OWNER_CHANGED', expectedVersion: input.expectedVersion, ownerUserId: input.ownerUserId });
    return runInTenantContext(ctx, async (db) => {
        const a = await lockAttempt(db, ctx, attemptId);
        if (await attemptReplayed(db, ctx, a.id, command)) return { ...attemptView(a, now), replayed: true };
        if (!(OPEN_ATTEMPT_STATUSES as readonly string[]).includes(a.attemptStatus)) {
            throw new ConflictError('The attempt is not at this step.', { reason: 'ERP_FILING_ATTEMPT_STATE', attemptStatus: a.attemptStatus });
        }
        assertAttemptVersion(a, input.expectedVersion, now);
        if (a.ownerUserId === input.ownerUserId) return { ...attemptView(a, now), replayed: true };
        await assertAttemptOwnerInTx(db, ctx, input.ownerUserId, 'chosen');
        const row = await writeAttemptStep(db, ctx, a, command, { kind: 'OWNER_CHANGED', occurredAt: now, acquisition: 'INFLECT', ownerUserId: input.ownerUserId });
        return { ...attemptView(row, now), replayed: false };
    });
}
