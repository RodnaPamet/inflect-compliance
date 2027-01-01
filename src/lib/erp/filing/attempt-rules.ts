/**
 * What an attempt to file reads as, and what a person does about it next
 * (Inflect Business P19). Pure and client-safe, so a screen and the server
 * never disagree.
 */
import type { ErpAttemptStatus, ErpPacketStatus } from './contract';
import type { NotSentCode } from './adapters';

/** A handoff nobody reported on for this long is uncertain, whatever was meant to happen. */
export const ATTEMPT_ANSWER_GRACE_MS = 24 * 60 * 60 * 1000;

export interface AttemptState {
    readonly attemptStatus: string;
    readonly dispatchedAt: Date | string | null;
}

/** An unreported handoff reads `UNKNOWN`. It is never read as not sent. */
export function effectiveAttemptStatus(a: AttemptState, now: Date): ErpAttemptStatus {
    const status = a.attemptStatus as ErpAttemptStatus;
    if (status !== 'DISPATCHING' || !a.dispatchedAt) return status;
    return now.getTime() - new Date(a.dispatchedAt).getTime() > ATTEMPT_ANSWER_GRACE_MS ? 'UNKNOWN' : status;
}

/**
 * Which reasons may close an attempt as never sent. Once it is uncertain only
 * a look in the portal proves that, because a file may have arrived that
 * nobody saw arrive.
 */
export function notSentCodesFor(status: ErpAttemptStatus): readonly NotSentCode[] {
    if (status === 'READY') return ['CANCELLED_BEFORE_HANDOFF'];
    if (status === 'DISPATCHING') return ['NOT_SUBMITTED', 'NOT_IN_PORTAL'];
    return status === 'UNKNOWN' ? ['NOT_IN_PORTAL'] : [];
}

export const FILING_NEXT_STEPS = [
    'DECIDE_SCOPE', 'WAIT_FOR_PERIOD_END', 'PREPARE_PACKET', 'CONTINUE_PACKET', 'SUBMIT_PACKET', 'APPROVE_PACKET', 'PREPARE_ATTEMPT', 'HAND_OFF', 'RECORD_RECEIPT',
    'FIND_OUT', 'RECORD_DECISION', 'CORRECT_REJECTION', 'TELL_NAP_IN_WRITING', 'REOPEN_FILING', 'USE_TAX_PACKAGES', 'CHECK_CHANGED', 'NONE',
] as const;
export type FilingNextStep = (typeof FILING_NEXT_STEPS)[number];

/** The one thing to do about an attempt as it stands. */
export function attemptNextStep(status: ErpAttemptStatus): FilingNextStep {
    const steps: Record<ErpAttemptStatus, FilingNextStep> = {
        READY: 'HAND_OFF', DISPATCHING: 'RECORD_RECEIPT', UNKNOWN: 'FIND_OUT', RECEIVED: 'RECORD_DECISION', REJECTED: 'CORRECT_REJECTION', NOT_SENT: 'PREPARE_ATTEMPT', ACCEPTED: 'NONE',
    };
    return steps[status];
}

/** Since when an attempt has waited for that step. */
export function attemptWaitingSince(a: AttemptState & { readonly createdAt: Date; readonly receivedAt: Date | null; readonly settledAt: Date | null }): Date {
    if (a.settledAt) return a.settledAt;
    return a.receivedAt ?? (a.dispatchedAt ? new Date(a.dispatchedAt) : a.createdAt);
}

export interface FilingStanding {
    readonly position: 'IN_SCOPE' | 'OUT_OF_SCOPE' | 'UNDECIDED';
    readonly periodEnded: boolean;
    /** The packet that decides: see `decidingPacket`. */
    readonly packet: { readonly packetStatus: string; readonly settledOutcome: string | null; readonly amendmentBasis: string | null } | null;
    /** The newest attempt of that packet, as it reads now. */
    readonly attemptStatus: ErpAttemptStatus | null;
}

/**
 * The packet a period's filing is judged by: the newest one, unless that was
 * withdrawn or invalidated after an earlier one was decided. A correction
 * that came to nothing leaves the authority's last decision standing.
 */
export function decidingPacket<P extends { readonly packetStatus: string }>(newest: P | null, newestSettled: P | null): P | null {
    if (!newest || (newest.packetStatus !== 'WITHDRAWN' && newest.packetStatus !== 'INVALIDATED')) return newest;
    return newestSettled ?? newest;
}

/** Marked not required in the register, while it is approved that the filing is owed. */
export function owedDespiteRegister(filingStatus: string | null | undefined, position: string): boolean {
    return filingStatus === 'NOT_REQUIRED' && position === 'IN_SCOPE';
}

/** The one thing to do about a period's filing. What was sent outranks everything still being prepared. */
export function filingNextStep(s: FilingStanding): FilingNextStep {
    if (s.attemptStatus && s.attemptStatus !== 'NOT_SENT' && s.attemptStatus !== 'REJECTED') return attemptNextStep(s.attemptStatus);
    if (s.packet?.settledOutcome === 'ACCEPTED') return 'NONE';
    if (s.packet?.settledOutcome === 'REJECTED') return 'CORRECT_REJECTION';
    if (s.position === 'OUT_OF_SCOPE') return 'NONE';
    if (s.position === 'UNDECIDED') return 'DECIDE_SCOPE';
    // These figures are told to НАП in a letter, so nothing is uploaded from them.
    if (s.packet?.packetStatus === 'APPROVED' && s.packet.amendmentBasis === 'WRITTEN_NOTICE') return 'TELL_NAP_IN_WRITING';
    const steps: Partial<Record<ErpPacketStatus, FilingNextStep>> = {
        BUILDING: 'CONTINUE_PACKET', DRAFT: 'SUBMIT_PACKET', PENDING_APPROVAL: 'APPROVE_PACKET', APPROVED: 'PREPARE_ATTEMPT',
    };
    const step = s.packet ? steps[s.packet.packetStatus as ErpPacketStatus] : undefined;
    // A draft may be written early; it is sent forward only once the period is over.
    if (!s.periodEnded && (step === undefined || step === 'SUBMIT_PACKET' || step === 'APPROVE_PACKET')) return 'WAIT_FOR_PERIOD_END';
    return step ?? 'PREPARE_PACKET';
}
