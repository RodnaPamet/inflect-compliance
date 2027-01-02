/**
 * The cancellation protocol of a wrong invoice or note (ЗДДС чл. 116 ал. 4).
 * Client-safe.
 *
 * A wrong document is voided and a new one issued. When either side has it in
 * its VAT registers, the two also hold a protocol that says why it was
 * cancelled, which document it was and which one replaced it. The customer
 * needs theirs to deduct the tax on the new document (ППЗДДС чл. 58). From
 * 1 July 2028 a credit note takes the protocol's place (ДВ 110/2026 § 35).
 */

/** The last day a protocol is drawn up. */
export const CANCELLATION_PROTOCOL_LAST_DAY = '2028-06-30';

export const cancellationProtocolEnded = (day: string): boolean => day > CANCELLATION_PROTOCOL_LAST_DAY;

/** Issued on the same day as the wrong one, its replacement makes the protocol optional (ППЗДДС чл. 81 ал. 4). */
export const protocolOptional = (voidedIssueDay: string, replacementIssueDay: string | null): boolean => replacementIssueDay === voidedIssueDay;
