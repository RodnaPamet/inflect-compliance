/**
 * What ERP asks of a bank feed provider, and what it is told (Inflect
 * Business P20.1b). Pure types and the strict reader of a page; no I/O.
 *
 * The adapter READS one account under a consent and nothing else. It has no
 * method that starts, signs or changes a payment, and takes no bank user's
 * credentials: a unit test holds the method set. Every answer is a RESULT,
 * never a throw: `ok` with a value, or a closed failure code. A failure is
 * never read as "nothing new".
 */
import { isCalendarDay } from '../books';
import { parseSignedMinor } from '../ledger';
import type { BankStatementEntry } from '../bank-file';

export const BANK_FEED_PROVIDERS = ['SYNTHETIC'] as const;
export type BankFeedProviderName = (typeof BANK_FEED_PROVIDERS)[number];

/** The only access a feed ever holds. */
export const BANK_FEED_SCOPE = 'TRANSACTIONS_READ';

/** The longest a consent to read lasts, in days. */
export const BANK_CONSENT_MAX_DAYS = 180;

export const BANK_FEED_FAILURES = [
    /** The provider could not serve the request now, or did not answer in time. */
    'UNAVAILABLE',
    'TIMEOUT',
    /** The bank refused the consent. */
    'REFUSED',
    /** The consent was withdrawn at the bank. */
    'GRANT_REVOKED',
    /** The provider can no longer resume from the cursor. */
    'CURSOR_EXPIRED',
] as const;
export type BankFeedFailure = (typeof BANK_FEED_FAILURES)[number];

export type BankFeedResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly failure: BankFeedFailure };

export interface BankFeedAnswer {
    /** One statement page as the provider sent it, or null when nothing is new. */
    readonly page: unknown;
    /** Where the next read resumes. */
    readonly nextCursor: string;
    readonly more: boolean;
}

export interface BankFeedAdapter {
    /** Exchange a consent for a token that reads ONE account until its last day. */
    authorize(input: { identifier: string; currency: string; scope: typeof BANK_FEED_SCOPE; consentReference: string; validUntil: string }): Promise<BankFeedResult<{ token: string; scope: string }>>;
    /** The page after `cursor`, or from the start. */
    readPage(token: string, cursor: string | null): Promise<BankFeedResult<BankFeedAnswer>>;
    /** Give the consent back. */
    revoke(token: string): Promise<BankFeedResult<null>>;
}

/** The methods an adapter has, and no other. */
export const BANK_FEED_ADAPTER_METHODS = ['authorize', 'readPage', 'revoke'] as const;

/** The most transactions one page carries. */
export const BANK_FEED_PAGE_MAX = 1000;

export interface BankFeedPage {
    readonly accountIdentifier: string;
    readonly currency: string;
    readonly fromDay: string;
    readonly toDay: string;
    readonly openingMinor: number;
    readonly closingMinor: number;
    readonly entries: BankStatementEntry[];
}

function text(v: unknown, max: number): string | null | undefined {
    if (v === null || v === undefined || v === '') return null;
    return typeof v === 'string' && v.length <= max ? v : undefined;
}

/** A page read strictly, or null: a shape ERP does not know is never guessed at. */
export function readFeedPage(raw: unknown): BankFeedPage | null {
    if (typeof raw !== 'object' || raw === null) return null;
    const p = raw as Record<string, unknown>;
    const openingMinor = parseSignedMinor(p.opening);
    const closingMinor = parseSignedMinor(p.closing);
    if (typeof p.accountIdentifier !== 'string' || typeof p.currency !== 'string' || !isCalendarDay(p.fromDay) || !isCalendarDay(p.toDay)
        || openingMinor === null || closingMinor === null || !Array.isArray(p.transactions) || p.transactions.length > BANK_FEED_PAGE_MAX) return null;
    const entries: BankStatementEntry[] = [];
    for (const row of p.transactions) {
        if (typeof row !== 'object' || row === null) return null;
        const t = row as Record<string, unknown>;
        const signedMinor = parseSignedMinor(t.amount);
        const valueDay = t.valueDay ?? t.bookingDay;
        const externalId = text(t.id, 120);
        const reference = text(t.reference, 200);
        const narrative = text(t.narrative, 1000);
        const payer = text(t.payer, 300);
        const payerAccount = text(t.payerAccount, 60);
        if (!isCalendarDay(t.bookingDay) || !isCalendarDay(valueDay) || signedMinor === null || signedMinor === 0
            || (t.currency !== undefined && t.currency !== p.currency)
            || externalId === undefined || reference === undefined || narrative === undefined || payer === undefined || payerAccount === undefined) return null;
        entries.push({
            lineNo: entries.length + 1, bookingDay: t.bookingDay, valueDay, signedMinor, externalId, reference, narrative, payer, payerAccount,
            balanceAfterMinor: null, original: JSON.stringify(row).slice(0, 4000),
        });
    }
    return { accountIdentifier: p.accountIdentifier, currency: p.currency, fromDay: p.fromDay, toDay: p.toDay, openingMinor, closingMinor, entries };
}
