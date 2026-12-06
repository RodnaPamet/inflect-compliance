/**
 * #6032 — A SHARE LINK ALWAYS EXPIRES.
 *
 * A share link is an unauthenticated URL to a frozen audit pack. Owner decision
 * (2026-11-29, #6029 decision 6): a link expires 30 days after it is made unless
 * a shorter or longer date is chosen, and never later than 365 days. There is no
 * "no expiry" any more.
 *
 * One rule, read by the server (`generateShareLink`, which refuses) and by the
 * pack page (which offers only dates the server takes). Client-safe: no server
 * imports.
 */

export const SHARE_EXPIRY_DEFAULT_DAYS = 30;
export const SHARE_EXPIRY_MAX_DAYS = 365;

/**
 * Opening a link is recorded on the share (`lastOpenedAt`, `openCount`) every
 * time, and writes an `AUDIT_PACK_SHARE_OPENED` row at most once in this many
 * minutes per link, so a reader paging through a pack writes one row, not one
 * per request.
 */
export const SHARE_OPEN_LOG_INTERVAL_MINUTES = 15;

export type ShareExpiryRefusal = 'SHARE_EXPIRY_INVALID' | 'SHARE_EXPIRY_IN_PAST' | 'SHARE_EXPIRY_TOO_LONG';

const DAY_MS = 86_400_000;

/**
 * Whether a link with this expiry no longer opens at `now`. A link with NO
 * expiry is expired (#6046): the database refuses one since the CHECK
 * `AuditPackShare_expiresAt_required`, so a NULL can only be a row that
 * predates it, and a link that cannot say when it ends is never served.
 */
export function shareLinkExpired(expiresAt: Date | string | null | undefined, now: Date): boolean {
    if (expiresAt === null || expiresAt === undefined) return true;
    const at = expiresAt instanceof Date ? expiresAt : new Date(expiresAt);
    return Number.isNaN(at.getTime()) || at < now;
}

/** The end (23:59:59.999 UTC) of the day `d` falls on. */
export function endOfUtcDay(d: Date): Date {
    return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 23, 59, 59, 999));
}

/** A link made now, with no date chosen, expires at this instant. */
export function defaultShareExpiry(now: Date): Date {
    return new Date(now.getTime() + SHARE_EXPIRY_DEFAULT_DAYS * DAY_MS);
}

/**
 * The latest instant a link made now may expire: the END of the UTC day 365 days
 * from now, so that picking the last offered day in a date picker (which expires
 * a link at the end of the day picked) is accepted.
 */
export function latestShareExpiry(now: Date): Date {
    return endOfUtcDay(new Date(now.getTime() + SHARE_EXPIRY_MAX_DAYS * DAY_MS));
}

export type ShareExpiryResolution =
    | { readonly ok: true; readonly expiresAt: Date }
    | { readonly ok: false; readonly refusal: ShareExpiryRefusal };

/**
 * The expiry a link requested with `requested` gets, or why it is refused.
 * No date chosen is the default; a date that does not parse, one not after now,
 * and one past `latestShareExpiry` are each refused by name, never clamped.
 */
export function resolveShareExpiry(requested: string | null | undefined, now: Date): ShareExpiryResolution {
    if (requested === undefined || requested === null || requested === '') {
        return { ok: true, expiresAt: defaultShareExpiry(now) };
    }
    const at = new Date(requested);
    if (Number.isNaN(at.getTime())) return { ok: false, refusal: 'SHARE_EXPIRY_INVALID' };
    if (at.getTime() <= now.getTime()) return { ok: false, refusal: 'SHARE_EXPIRY_IN_PAST' };
    if (at.getTime() > latestShareExpiry(now).getTime()) return { ok: false, refusal: 'SHARE_EXPIRY_TOO_LONG' };
    return { ok: true, expiresAt: at };
}
