/**
 * What the page of one filing packet decides before it draws anything
 * (Inflect Business P19): what the packet waits for, which step comes first,
 * and which tab holds it. Every step is the server's own `can`.
 *
 * Client-safe and pure.
 */
import { OPEN_ATTEMPT_STATUSES } from './contract';
import type { FilingAttemptDetailWire, FilingPacketDetailWire } from './filing-ui';

/** One sentence per state (`erp.filings.wait.<code>`). */
export const PACKET_WAITS = [
    'BUILDING', 'OUTDATED', 'BLOCKERS', 'STOPPED', 'SUBMIT', 'SUBMIT_OTHER', 'APPROVE', 'APPROVE_OWN', 'APPROVE_OTHER', 'PREPARE_ATTEMPT', 'PREPARE_ATTEMPT_OTHER', 'WRITTEN_NOTICE', 'ATTEMPT', 'CLOSED',
    'ACCEPTED', 'REJECTED',
] as const;
export type PacketWait = (typeof PACKET_WAITS)[number];

export const openAttemptOf = (d: Pick<FilingPacketDetailWire, 'attempts'>) =>
    d.attempts.find((a) => (OPEN_ATTEMPT_STATUSES as readonly string[]).includes(a.attemptStatus)) ?? null;

export function packetWait(d: FilingPacketDetailWire): PacketWait {
    const p = d.packet;
    if (p.settledOutcome === 'ACCEPTED' || p.settledOutcome === 'REJECTED') return p.settledOutcome;
    if (p.packetStatus === 'BUILDING') return 'BUILDING';
    if (p.packetStatus === 'WITHDRAWN' || p.packetStatus === 'INVALIDATED') return 'CLOSED';
    if (openAttemptOf(d)) return 'ATTEMPT';
    if (!d.current) return 'OUTDATED';
    if (p.packetStatus === 'APPROVED' && p.amendmentBasis === 'WRITTEN_NOTICE') return 'WRITTEN_NOTICE';
    // Something decided since the approval keeps it from being filed: the server says what.
    if (p.packetStatus === 'APPROVED' && d.stopped) return 'STOPPED';
    if (p.packetStatus === 'APPROVED') return d.can.prepareAttempt ? 'PREPARE_ATTEMPT' : 'PREPARE_ATTEMPT_OTHER';
    if (p.blockerCount > 0) return 'BLOCKERS';
    if (d.stopped) return 'STOPPED';
    if (p.packetStatus === 'DRAFT') return d.can.submit ? 'SUBMIT' : 'SUBMIT_OTHER';
    return d.can.approve ? 'APPROVE' : d.own ? 'APPROVE_OWN' : 'APPROVE_OTHER';
}

export const PACKET_TABS = ['checks', 'content', 'files', 'submissions', 'history'] as const;
export type PacketTab = (typeof PACKET_TABS)[number];
/** The page opens where the next step is: at the checks until approval, then at the submissions. */
export const packetTabOf = (d: Pick<FilingPacketDetailWire, 'packet' | 'attempts'>): PacketTab =>
    (d.attempts.length > 0 || d.packet.packetStatus === 'APPROVED' ? 'submissions' : 'checks');

/** The header's steps in the order they are taken; the first one offered is the next step. */
export const PACKET_STEPS = ['continueBuild', 'submit', 'approve', 'prepareAttempt', 'correct', 'returnToPreparer', 'withdraw'] as const;
export type PacketStep = (typeof PACKET_STEPS)[number];
const SIDE_STEPS: readonly PacketStep[] = ['returnToPreparer', 'withdraw'];
export function packetSteps(d: Pick<FilingPacketDetailWire, 'can'>): { step: PacketStep; next: boolean }[] {
    const offered = PACKET_STEPS.filter((s) => d.can[s]);
    const next = offered.find((s) => !SIDE_STEPS.includes(s));
    return offered.map((step) => ({ step, next: step === next }));
}

/** Every step of a submission, the one it waits for first (`erp.filings.attempt.step.<code>`). */
export const ATTEMPT_ACTIONS = ['handOff', 'receipt', 'decision', 'uncertain', 'signingRefused', 'notSent', 'receiptWithdrawn', 'owner'] as const;
export type AttemptAction = (typeof ATTEMPT_ACTIONS)[number];
export function attemptActions(can: FilingAttemptDetailWire['can']): AttemptAction[] {
    const offered: Readonly<Record<AttemptAction, boolean>> = {
        handOff: can.handOff, receipt: can.recordReceipt, decision: can.recordAcceptance || can.recordRejection, uncertain: can.markUncertain,
        signingRefused: can.recordSigningRefusal, notSent: can.recordNotSent, receiptWithdrawn: can.withdrawReceipt, owner: can.changeOwner,
    };
    return ATTEMPT_ACTIONS.filter((a) => offered[a]);
}

/** A stored size as people read it. */
export function fileSizeText(bytes: number, locale: string): string {
    const [value, unit] = bytes < 1024 ? [bytes, 'B'] : bytes < 1024 * 1024 ? [bytes / 1024, 'KB'] : [bytes / 1024 / 1024, 'MB'];
    return `${new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(value)} ${unit}`;
}

/** The reasons a person or the portal gives for a step (`erp.filings.attemptCode.<code>`). */
export const ATTEMPT_CODES = [
    'CANCELLED_BEFORE_HANDOFF', 'NOT_SUBMITTED', 'NOT_IN_PORTAL', 'SIGNER_DECLINED', 'CERTIFICATE_EXPIRED', 'CERTIFICATE_REFUSED', 'MANDATE_MISSING', 'PORTAL_NO_ANSWER',
    'CONNECTION_LOST', 'NUMBER_NOT_SHOWN', 'NO_ANSWER', 'UNREADABLE_ANSWER', 'ANSWERED_UNCONFIRMED',
    'MISTYPED_NUMBER', 'ANOTHER_FILING', 'NOT_A_RECEIPT', 'RESTORE_UNCERTAIN',
] as const;
export const attemptCodeKey = (code: string): (typeof ATTEMPT_CODES)[number] | null => ATTEMPT_CODES.find((c) => c === code) ?? null;
