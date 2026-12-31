/**
 * What every step of an attempt shares (Inflect Business P24): who may take
 * it, reading it under its subject's lock, answering a repeated command with
 * its first answer, and writing the history row before the attempt moves.
 */
import type { Prisma } from '@prisma/client';
import { runInTenantReadContext, type PrismaTx } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { dateAsDay } from '@/lib/erp/books';
import { ATTEMPT_STEPS, OPEN_ATTEMPTS, type AttemptEventKind, type AttemptService, type AttemptStatus } from '@/lib/erp/declarations/contract';
import { attemptWaitingSince, effectiveAttemptStatus, notSentCodesFor } from '@/lib/erp/filing/attempt-rules';
import type { ErpAttemptStatus } from '@/lib/erp/filing/contract';
import { permissionsForMembership } from '@/lib/permissions';
import { assertSeatsInTx } from '@/lib/server/module-seat-people';
import { assertErpCommandId, erpFingerprint, erpStaleVersion, isErpRecordId } from '../../policy';
import { certificateForAttemptInTx } from '../benefits/settle';
import { assertNotOwnRecord } from '../own';
import { assertPayrollPrepare, lockPayrollInTx } from '../payroll/gate';
import { invalidField } from '../payroll/setup';
import { assertErpHr, assertMedicalView } from '../policy';
import { actorId } from '../records';
import { mayOwnFiling } from './choices';

export const attemptSelect = {
    id: true, bookId: true, attemptService: true, declarationId: true, certificateId: true, attemptNo: true, attemptStatus: true, contentHash: true, adapterCode: true, attemptChannel: true,
    ownerUserId: true, authorityId: true, dispatchedAt: true, dispatchedByUserId: true, incomingNumber: true, receivedAt: true, settledAt: true, refileDueDay: true, replacesAttemptId: true,
    version: true, createdByUserId: true, createdAt: true,
    protocols: { select: { id: true, protocolSha256: true, protocolMediaType: true, byteLength: true, createdAt: true }, orderBy: { createdAt: 'asc' as const }, take: 50 },
} satisfies Prisma.ErpDeclarationAttemptSelect;
export type AttemptRow = Prisma.ErpDeclarationAttemptGetPayload<{ select: typeof attemptSelect }>;

/** Clock differences a person's own moment is allowed. */
const SKEW_MS = 5 * 60 * 1000;

export const isOpen = (status: string): boolean => (OPEN_ATTEMPTS as readonly string[]).includes(status);

/** Who may take a step of a filing: payroll's own key for НАП, the medical one for НОИ. */
export async function assertMayFile(ctx: RequestContext, authority: 'NAP' | 'NOI', entity: string, entityId: string): Promise<void> {
    if (authority === 'NAP') return assertPayrollPrepare(ctx, entity, entityId);
    await assertErpHr(ctx, 'manage', entity, entityId);
    await assertMedicalView(ctx, entity, entityId);
}
export const authorityOf = (service: string): 'NAP' | 'NOI' => (service.startsWith('NOI') ? 'NOI' : 'NAP');

/** The person taking a step: allowed for this authority, and for НОИ never about themselves. An unknown attempt passes, and its reading answers 404. */
export async function assertMayRecord(ctx: RequestContext, attemptId: string): Promise<void> {
    const peek = await runInTenantReadContext(ctx, async (db) => (isErpRecordId(attemptId)
        ? db.erpDeclarationAttempt.findFirst({ where: { id: attemptId, tenantId: ctx.tenantId }, select: { attemptService: true, certificateId: true } }) : null));
    await assertMayFile(ctx, authorityOf(peek?.attemptService ?? 'NAP'), 'ErpDeclarationAttempt', attemptId);
    if (peek?.certificateId) await assertNotOwnRecord(ctx, 'certificate', peek.certificateId);
}

export type AttemptNextStep = 'HAND_OFF' | 'RECORD_RECEIPT' | 'FIND_OUT' | 'RECORD_DECISION' | 'CORRECT_AND_FILE_AGAIN' | 'TRY_AGAIN' | 'NONE';
const NEXT: Readonly<Record<AttemptStatus, AttemptNextStep>> = {
    READY: 'HAND_OFF', DISPATCHING: 'RECORD_RECEIPT', UNKNOWN: 'FIND_OUT', RECEIVED: 'RECORD_DECISION', ACCEPTED: 'NONE', PARTLY_ACCEPTED: 'CORRECT_AND_FILE_AGAIN',
    REJECTED: 'CORRECT_AND_FILE_AGAIN', NOT_SENT: 'TRY_AGAIN',
};

/** An attempt as a screen reads it: a handoff nobody reported on for a day reads as unknown. */
export function attemptView(a: AttemptRow, now: Date) {
    const status = effectiveAttemptStatus(a, now) as AttemptStatus;
    return {
        id: a.id, bookId: a.bookId, service: a.attemptService as AttemptService, declarationId: a.declarationId, certificateId: a.certificateId, attemptNo: a.attemptNo, status,
        ownerUserId: a.ownerUserId, authorityId: a.authorityId, dispatchedAt: a.dispatchedAt?.toISOString() ?? null, incomingNumber: a.incomingNumber,
        receivedAt: a.receivedAt?.toISOString() ?? null, settledAt: a.settledAt?.toISOString() ?? null, refileDueOn: a.refileDueDay ? dateAsDay(a.refileDueDay) : null,
        protocols: a.protocols.map((p) => ({ id: p.id, sha256: p.protocolSha256, mediaType: p.protocolMediaType, byteLength: p.byteLength, recordedAt: p.createdAt.toISOString() })),
        nextStep: NEXT[status], waitingSince: attemptWaitingSince(a).toISOString(), notSentCodes: notSentCodesFor(status as ErpAttemptStatus), version: a.version,
    };
}
export type AttemptView = ReturnType<typeof attemptView>;

export async function readAttemptInTx(db: PrismaTx, ctx: RequestContext, attemptId: string): Promise<AttemptRow> {
    const row = isErpRecordId(attemptId) ? await db.erpDeclarationAttempt.findFirst({ where: { id: attemptId, tenantId: ctx.tenantId }, select: attemptSelect }) : null;
    if (!row) throw notFound('Filing attempt not found.', { reason: 'ERP_HR_NOT_FOUND' });
    return row;
}

/** The attempt as it stands once every other step of its subject has finished. */
export async function lockAttemptInTx(db: PrismaTx, ctx: RequestContext, attemptId: string): Promise<AttemptRow> {
    const a = await readAttemptInTx(db, ctx, attemptId);
    if (a.certificateId) await certificateForAttemptInTx(db, ctx, a.certificateId);
    else await lockPayrollInTx(db, ctx.tenantId, a.bookId);
    return readAttemptInTx(db, ctx, attemptId);
}

export interface AttemptCommand {
    readonly commandId: string;
    readonly commandHash: string;
}

export function attemptCommand(ctx: RequestContext, commandId: unknown, asked: Record<string, unknown>): AttemptCommand {
    return { commandId: assertErpCommandId(commandId), commandHash: erpFingerprint({ ...asked, by: ctx.userId }) };
}

export async function attemptReplayedInTx(db: PrismaTx, ctx: RequestContext, attemptId: string, c: AttemptCommand): Promise<boolean> {
    const before = await db.erpDeclarationAttemptEvent.findFirst({ where: { tenantId: ctx.tenantId, commandId: c.commandId }, select: { attemptId: true, commandHash: true } });
    if (!before) return false;
    if (before.commandHash !== c.commandHash || before.attemptId !== attemptId) throw new ConflictError('This command id was used for something else.', { reason: 'ERP_COMMAND_REUSED' });
    return true;
}

export function assertStep(a: AttemptRow, kind: keyof typeof ATTEMPT_STEPS): void {
    if (!ATTEMPT_STEPS[kind].from.includes(a.attemptStatus as AttemptStatus)) {
        throw new ConflictError('The attempt is not at this step.', { reason: 'ERP_DECLARATION_ATTEMPT_STATE', attemptStatus: a.attemptStatus });
    }
}

export function assertVersion(a: AttemptRow, expectedVersion: number, now: Date): void {
    if (a.version !== expectedVersion) throw erpStaleVersion('filing attempt', attemptView(a, now));
}

/** When something happened outside, as a person states it: never before `notBefore` and never still to come. */
export function cleanMoment(value: string, notBefore: Date | null, now: Date, field: string): Date {
    const at = new Date(value);
    if (Number.isNaN(at.getTime())) throw badRequest('Say when it happened.', invalidField(field));
    if (at.getTime() > now.getTime() + SKEW_MS || (notBefore && at.getTime() < notBefore.getTime() - SKEW_MS)) {
        throw new ConflictError('The time follows the step before it, and is not in the future.', { reason: 'ERP_DECLARATION_EVENT_TIME', field });
    }
    return at;
}

export interface StepWrite {
    readonly kind: Exclude<AttemptEventKind, 'PREPARED'>;
    readonly occurredAt: Date;
    readonly acquisition: 'INFLECT' | 'PORTAL' | 'EMAIL_NOTICE' | 'PAPER';
    readonly codes?: readonly string[];
    readonly incomingNumber?: string | null;
    readonly signedSha256?: string | null;
    readonly noticeSha256?: string | null;
    readonly ownerUserId?: string;
    readonly data?: Pick<Prisma.ErpDeclarationAttemptUncheckedUpdateManyInput, 'dispatchedAt' | 'dispatchedByUserId' | 'incomingNumber' | 'receivedAt' | 'settledAt' | 'refileDueDay'>;
}

/** Take one step: the history row first, then the attempt, then the audit row. */
export async function writeStepInTx(db: PrismaTx, ctx: RequestContext, a: AttemptRow, c: AttemptCommand, s: StepWrite): Promise<AttemptRow> {
    const to = s.kind === 'OWNER_CHANGED' ? a.attemptStatus : ATTEMPT_STEPS[s.kind].to;
    const ownerUserId = s.ownerUserId ?? a.ownerUserId;
    await db.erpDeclarationAttemptEvent.create({
        data: {
            tenantId: ctx.tenantId, attemptId: a.id, attemptVersion: a.version + 1, eventKind: s.kind, fromStatus: a.attemptStatus, toStatus: to, occurredAt: s.occurredAt,
            acquisition: s.acquisition, incomingNumber: s.incomingNumber ?? null, signedSha256: s.signedSha256 ?? null, noticeSha256: s.noticeSha256 ?? null, outcomeCodes: [...(s.codes ?? [])],
            ownerUserId, recordedByUserId: actorId(ctx), ...c,
        },
    });
    const moved = await db.erpDeclarationAttempt.updateMany({
        where: { id: a.id, tenantId: ctx.tenantId, version: a.version }, data: { ...s.data, attemptStatus: to, ownerUserId, version: a.version + 1 },
    });
    if (moved.count !== 1) throw erpStaleVersion('filing attempt', attemptView(a, s.occurredAt));
    const row = await readAttemptInTx(db, ctx, a.id);
    await auditAttempt(db, ctx, row, s.kind, a.attemptStatus, s.codes ?? []);
    return row;
}

/** What happened to which attempt. A certificate's says nothing of whose illness it is about. */
export async function auditAttempt(db: PrismaTx, ctx: RequestContext, a: AttemptRow, kind: AttemptEventKind, from: string | null, codes: readonly string[]): Promise<void> {
    await logEvent(db, ctx, {
        action: `ERP_DECLARATION_ATTEMPT_${kind}`, entityType: 'ErpDeclarationAttempt', entityId: a.id,
        detailsJson: {
            category: 'custom', event: `erp_declaration_attempt_${kind.toLowerCase()}`, bookId: a.bookId, service: a.attemptService, declarationId: a.declarationId, certificateId: a.certificateId,
            attemptNo: a.attemptNo, from, to: a.attemptStatus, outcomeCodes: [...codes], ownerUserId: a.ownerUserId,
        },
    });
}

/** Whether the handoff of an attempt named the signed file it sent. */
export async function signedFileRecordedInTx(db: PrismaTx, ctx: RequestContext, attemptId: string): Promise<boolean> {
    return (await db.erpDeclarationAttemptEvent.count({ where: { tenantId: ctx.tenantId, attemptId, eventKind: 'HANDED_OFF', signedSha256: { not: null } } })) > 0;
}

/**
 * Somebody always answers for an attempt: an active member who prepares payroll and may see it.
 * Whoever is `chosen` for it needs a seat too, where seats are counted; whoever answers for it already does not.
 */
export async function assertOwnerInTx(db: PrismaTx, ctx: RequestContext, userId: string, as: 'chosen' | 'already'): Promise<void> {
    const member = isErpRecordId(userId)
        ? await db.tenantMembership.findFirst({
            where: { tenantId: ctx.tenantId, userId, status: 'ACTIVE' },
            select: { role: true, restrictedAccess: true, customRole: { select: { permissionsJson: true, baseRole: true } } },
        })
        : null;
    const notEligible = new ConflictError('The owner of an attempt is an active member who prepares payroll.', { reason: 'ERP_DECLARATION_OWNER_NOT_ELIGIBLE' });
    if (!member || !mayOwnFiling(permissionsForMembership(member))) throw notEligible;
    if (as === 'chosen') await assertSeatsInTx(db, ctx, 'ERP', [userId], notEligible);
}
