/**
 * What every step of a filing attempt shares (Inflect Business P19): reading
 * it under its book's lock, answering a repeated command with its first
 * answer, and writing the history row before the attempt moves.
 */
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { permissionsForMembership } from '@/lib/permissions';
import { dateAsDay } from '@/lib/erp/books';
import { ATTEMPT_STEPS, OPEN_ATTEMPT_STATUSES, type ErpAttemptEventKind, type ErpAttemptStatus } from '@/lib/erp/filing/contract';
import { attemptNextStep, attemptWaitingSince, effectiveAttemptStatus, notSentCodesFor } from '@/lib/erp/filing/attempt-rules';
import { assertSeatsInTx } from '@/lib/server/module-seat-people';
import { assertErpCommandId, erpFingerprint, erpStaleVersion, isErpRecordId } from '../policy';
import { lockTaxBook } from '../tax-support';

export const attemptSelect = {
    id: true, bookId: true, filingId: true, packetId: true, packetHash: true, filingService: true, adapterCode: true, attemptChannel: true, attemptNo: true, attemptStatus: true,
    ownerUserId: true, authorityId: true, dispatchedAt: true, dispatchedByUserId: true, incomingNumber: true, receivedAt: true, settledAt: true, correctionDueDay: true,
    replacesAttemptId: true, version: true, createdByUserId: true, createdAt: true, packet: { select: { periodLabel: true, revision: true } },
} satisfies Prisma.ErpFilingAttemptSelect;
export type AttemptRow = Prisma.ErpFilingAttemptGetPayload<{ select: typeof attemptSelect }>;

/** Clock differences a person's own moment is allowed. */
const SKEW_MS = 5 * 60 * 1000;

export const isOpenAttempt = (status: string): boolean => (OPEN_ATTEMPT_STATUSES as readonly string[]).includes(status);

/** An attempt as a screen reads it: with what it reads as today, and the one thing to do next. */
export function attemptView(a: AttemptRow, now: Date) {
    const { packet, ...row } = a;
    const status = effectiveAttemptStatus(a, now);
    return {
        ...row, periodLabel: packet.periodLabel, packetRevision: packet.revision, correctionDueDay: a.correctionDueDay ? dateAsDay(a.correctionDueDay) : null, status,
        nextStep: attemptNextStep(status), waitingSince: attemptWaitingSince(a), notSentCodes: notSentCodesFor(status),
    };
}

export async function readAttempt(db: PrismaTx, ctx: RequestContext, attemptId: string): Promise<AttemptRow> {
    if (!isErpRecordId(attemptId)) throw notFound('Filing attempt not found.');
    const row = await db.erpFilingAttempt.findFirst({ where: { id: attemptId, tenantId: ctx.tenantId }, select: attemptSelect });
    if (!row) throw notFound('Filing attempt not found.');
    return row;
}

/** The attempt as it stands once every other step of its book has finished. */
export async function lockAttempt(db: PrismaTx, ctx: RequestContext, attemptId: string): Promise<AttemptRow> {
    await lockTaxBook(db, (await readAttempt(db, ctx, attemptId)).bookId);
    return readAttempt(db, ctx, attemptId);
}

export interface AttemptCommand {
    readonly commandId: string;
    readonly commandHash: string;
}

/** What a command asked for, by whom. The same id with anything else in it is refused. */
export function attemptCommand(ctx: RequestContext, commandId: unknown, asked: Record<string, unknown>): AttemptCommand {
    return { commandId: assertErpCommandId(commandId), commandHash: erpFingerprint({ ...asked, by: ctx.userId }) };
}

/** Whether this command was already carried out on this attempt. */
export async function attemptReplayed(db: PrismaTx, ctx: RequestContext, attemptId: string, c: AttemptCommand): Promise<boolean> {
    const before = await db.erpFilingAttemptEvent.findFirst({ where: { tenantId: ctx.tenantId, commandId: c.commandId }, select: { attemptId: true, commandHash: true } });
    if (!before) return false;
    if (before.commandHash !== c.commandHash || before.attemptId !== attemptId) throw new ConflictError('This command id was used for something else.', { reason: 'ERP_COMMAND_REUSED' });
    return true;
}

export function assertAttemptStep(a: AttemptRow, kind: keyof typeof ATTEMPT_STEPS): void {
    if (!ATTEMPT_STEPS[kind].from.includes(a.attemptStatus as ErpAttemptStatus)) {
        throw new ConflictError('The attempt is not at this step.', { reason: 'ERP_FILING_ATTEMPT_STATE', attemptStatus: a.attemptStatus });
    }
}

export function assertAttemptVersion(a: AttemptRow, expectedVersion: number, now: Date): void {
    if (a.version !== expectedVersion) throw erpStaleVersion('filing attempt', attemptView(a, now));
}

export function cleanSha256(value: string | undefined, field: string): string | null {
    if (value === undefined || value === null || value === '') return null;
    if (!/^[0-9a-f]{64}$/.test(value)) throw badRequest('A document\'s hash is 64 hexadecimal characters.', { reason: 'ERP_FIELD_INVALID', field });
    return value;
}

/** When something happened outside, as a person states it: never before `notBefore` and never still to come. */
export function cleanMomentAfter(value: string, notBefore: Date | null, now: Date): Date {
    const at = new Date(value);
    if (Number.isNaN(at.getTime())) throw badRequest('Say when it happened.', { reason: 'ERP_FIELD_INVALID', field: 'occurredAt' });
    if (at.getTime() > now.getTime() + SKEW_MS || (notBefore && at.getTime() < notBefore.getTime() - SKEW_MS)) {
        throw new ConflictError('The time follows the step before it, and is not in the future.', { reason: 'ERP_FILING_EVENT_TIME' });
    }
    return at;
}

export interface AttemptStepWrite {
    readonly kind: Exclude<ErpAttemptEventKind, 'PREPARED'>;
    readonly occurredAt: Date;
    readonly acquisition: 'INFLECT' | 'PORTAL' | 'EMAIL_NOTICE' | 'PAPER';
    readonly codes?: readonly string[];
    readonly incomingNumber?: string | null;
    readonly signedSha256?: string | null;
    readonly timestampSha256?: string | null;
    readonly noticeSha256?: string | null;
    readonly ownerUserId?: string;
    readonly data?: Pick<Prisma.ErpFilingAttemptUncheckedUpdateManyInput, 'dispatchedAt' | 'dispatchedByUserId' | 'incomingNumber' | 'receivedAt' | 'settledAt' | 'correctionDueDay'>;
}

/** Take one step: the history row first, then the attempt, then the audit row. */
export async function writeAttemptStep(db: PrismaTx, ctx: RequestContext, a: AttemptRow, c: AttemptCommand, s: AttemptStepWrite): Promise<AttemptRow> {
    const to = s.kind === 'OWNER_CHANGED' ? a.attemptStatus : ATTEMPT_STEPS[s.kind].to;
    const ownerUserId = s.ownerUserId ?? a.ownerUserId;
    await db.erpFilingAttemptEvent.create({
        data: {
            tenantId: ctx.tenantId, attemptId: a.id, attemptVersion: a.version + 1, eventKind: s.kind, fromStatus: a.attemptStatus, toStatus: to, occurredAt: s.occurredAt,
            acquisition: s.acquisition, incomingNumber: s.incomingNumber ?? null, signedSha256: s.signedSha256 ?? null, timestampSha256: s.timestampSha256 ?? null,
            noticeSha256: s.noticeSha256 ?? null, outcomeCodes: [...(s.codes ?? [])], ownerUserId, recordedByUserId: ctx.userId as string, ...c,
        },
    });
    const moved = await db.erpFilingAttempt.updateMany({
        where: { id: a.id, tenantId: ctx.tenantId, version: a.version }, data: { ...s.data, attemptStatus: to, ownerUserId, version: a.version + 1 },
    });
    if (moved.count !== 1) throw erpStaleVersion('filing attempt', attemptView(a, s.occurredAt));
    const row = await readAttempt(db, ctx, a.id);
    await logEvent(db, ctx, {
        action: `ERP_FILING_ATTEMPT_${s.kind}`, entityType: 'ErpFilingAttempt', entityId: row.id,
        detailsJson: {
            category: 'custom', event: `erp_filing_attempt_${s.kind.toLowerCase()}`, bookId: row.bookId, service: row.filingService, periodLabel: row.packet.periodLabel,
            attemptNo: row.attemptNo, packetId: row.packetId, from: a.attemptStatus, to, outcomeCodes: [...(s.codes ?? [])], incomingNumber: row.incomingNumber ?? s.incomingNumber ?? null, ownerUserId,
        },
    });
    return row;
}

/** Whether the handoff of an attempt named the signed file it sent. */
export async function signedFileRecordedInTx(db: PrismaTx, ctx: RequestContext, attemptId: string): Promise<boolean> {
    const handoff = await db.erpFilingAttemptEvent.findFirst({
        where: { tenantId: ctx.tenantId, attemptId, eventKind: 'HANDED_OFF', signedSha256: { not: null } }, select: { id: true },
    });
    return handoff !== null;
}

/**
 * Somebody always answers for an attempt: an active member who may file. Whoever is `chosen`
 * for it needs a seat too, where seats are counted; whoever answers for it already does not.
 */
export async function assertAttemptOwnerInTx(db: PrismaTx, ctx: RequestContext, userId: string, as: 'chosen' | 'already'): Promise<void> {
    const member = isErpRecordId(userId)
        ? await db.tenantMembership.findFirst({
            where: { tenantId: ctx.tenantId, userId, status: 'ACTIVE' }, select: { role: true, customRole: { select: { permissionsJson: true, baseRole: true } } },
        })
        : null;
    const notEligible = new ConflictError('The owner of an attempt is an active member who may file.', { reason: 'ERP_FILING_OWNER_NOT_ELIGIBLE' });
    if (!member || !permissionsForMembership(member).erp_accounting.filings_manage) throw notEligible;
    if (as === 'chosen') await assertSeatsInTx(db, ctx, 'ERP', [userId], notEligible);
}
