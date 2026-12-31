import { randomBytes } from 'crypto';

/** One letter for each of the sixteen values of half a byte. */
const LETTERS = 'abcdefghijkmnpqr';

/**
 * The id of a new audit entry: `c` and 24 letters, 96 random bits. Both trails
 * take it from here, a workspace's and an organization's.
 *
 * LETTERS ALONE, so that no id reads as a payment card's number. It was 24
 * hexadecimal digits, and 1 id in about 5,700 held twelve or more decimal ones in
 * a row that pass every check of such a number. The dashboard and the audit log
 * print the ids of the entries they show, so whatever looks for card numbers in
 * what is sent out found one there: our own weekly security scan (#6891), and a
 * customer's filter.
 *
 * Entries written before 28 December 2026 keep the id they have.
 */
export function newAuditEntryId(): string {
    return `c${Array.from(randomBytes(12), (byte) => LETTERS[byte >> 4] + LETTERS[byte & 15]).join('')}`;
}
