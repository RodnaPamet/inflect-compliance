/**
 * #6032 — a share link always expires: 30 days by default, never later than
 * the end of the UTC day 365 days out, and a date the rule refuses is refused
 * by name rather than clamped.
 */
import {
    defaultShareExpiry,
    endOfUtcDay,
    latestShareExpiry,
    resolveShareExpiry,
    SHARE_EXPIRY_DEFAULT_DAYS,
    SHARE_EXPIRY_MAX_DAYS,
} from '@/lib/audit-share-expiry';

const NOW = new Date('2026-11-29T16:00:00.000Z');
const DAY = 86_400_000;

describe('resolveShareExpiry', () => {
    it.each([undefined, null, ''])('gives no chosen date (%p) the 30-day default', (requested) => {
        expect(resolveShareExpiry(requested, NOW)).toEqual({ ok: true, expiresAt: new Date(NOW.getTime() + 30 * DAY) });
        expect(SHARE_EXPIRY_DEFAULT_DAYS).toBe(30);
    });

    it('keeps a chosen date inside the window exactly', () => {
        const at = '2027-02-01T12:00:00.000Z';
        expect(resolveShareExpiry(at, NOW)).toEqual({ ok: true, expiresAt: new Date(at) });
    });

    it('accepts the last offered day, to its end, and refuses a millisecond past it', () => {
        const last = latestShareExpiry(NOW);
        expect(last.toISOString()).toBe('2027-11-29T23:59:59.999Z');
        expect(SHARE_EXPIRY_MAX_DAYS).toBe(365);
        expect(resolveShareExpiry(last.toISOString(), NOW)).toEqual({ ok: true, expiresAt: last });
        expect(resolveShareExpiry(new Date(last.getTime() + 1).toISOString(), NOW)).toEqual({ ok: false, refusal: 'SHARE_EXPIRY_TOO_LONG' });
    });

    it.each([
        ['now itself', NOW.toISOString(), 'SHARE_EXPIRY_IN_PAST'],
        ['a minute ago', new Date(NOW.getTime() - 60_000).toISOString(), 'SHARE_EXPIRY_IN_PAST'],
        ['text that is not a date', 'soon', 'SHARE_EXPIRY_INVALID'],
    ])('refuses %s', (_label, requested, refusal) => {
        expect(resolveShareExpiry(requested, NOW)).toEqual({ ok: false, refusal });
    });

    it('gives the default inside the window it enforces', () => {
        const dflt = defaultShareExpiry(NOW);
        expect(dflt.getTime()).toBeGreaterThan(NOW.getTime());
        expect(dflt.getTime()).toBeLessThanOrEqual(latestShareExpiry(NOW).getTime());
    });

    it('ends a day at its last millisecond, in UTC', () => {
        expect(endOfUtcDay(new Date('2026-12-31T00:00:00.000Z')).toISOString()).toBe('2026-12-31T23:59:59.999Z');
    });
});
