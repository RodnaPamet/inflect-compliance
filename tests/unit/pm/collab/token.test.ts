/**
 * The PM collaboration token (Islestone module A25; Islestone's
 * `tests/unit/collab/token.test.ts`, sub-phase 4.1b, same licensor): one
 * spelling of every part, its MAC, its 60-second life, and the document name
 * it binds; and since A28c the presence token, its own kind, always read, never
 * taken where a page's is and the other way round.
 */
import {
    COLLAB_TOKEN_TTL_MS,
    issueCollabToken,
    issuePresenceToken,
    itemDocumentName,
    pageDocumentName,
    parseItemDocumentName,
    parsePageDocumentName,
    verifyCollabToken,
    verifyPresenceToken,
} from '@/lib/pm/collab/token';

const claims = { tenantId: 'tenant1', pageId: 'page1', userId: 'user1', userSessionId: 'abc123', sessionVersion: 2, access: 'write' as const };
const NOW = 1_800_000_000_000;

describe('the collaboration token', () => {
    it('round-trips its claims', () => {
        const token = issueCollabToken(claims, NOW);
        expect(verifyCollabToken(token, NOW + 1_000)).toEqual({ ok: true, claims: { ...claims, issuedAt: NOW } });
    });

    it('lives 60 seconds and refuses one from the future', () => {
        const token = issueCollabToken(claims, NOW);
        expect(verifyCollabToken(token, NOW + COLLAB_TOKEN_TTL_MS).ok).toBe(true);
        expect(verifyCollabToken(token, NOW + COLLAB_TOKEN_TTL_MS + 1)).toEqual({ ok: false, reason: 'EXPIRED' });
        expect(verifyCollabToken(token, NOW - 6_000)).toEqual({ ok: false, reason: 'FROM_THE_FUTURE' });
    });

    it('refuses any changed part, by its MAC', () => {
        const token = issueCollabToken(claims, NOW);
        const parts = token.split('.');
        for (const [i, value] of [[1, 'tenant2'], [2, 'page2'], [3, 'user2'], [4, 'other'], [5, '3'], [6, 'read'], [7, String(NOW + 1)]] as const) {
            const changed = [...parts];
            changed[i] = value;
            expect(verifyCollabToken(changed.join('.'), NOW)).toEqual({ ok: false, reason: 'BAD_SIGNATURE' });
        }
    });

    it('takes one spelling: a re-spelled MAC, version or time is malformed', () => {
        const token = issueCollabToken(claims, NOW);
        const parts = token.split('.');
        const mac = parts[9]!;
        // Node's base64url decoder ignores a stray character and the last character's spare bits.
        expect(verifyCollabToken(`${token}A`, NOW).ok).toBe(false);
        const last = mac.at(-1)!;
        const sibling = String.fromCharCode(last.charCodeAt(0) + 1);
        expect(verifyCollabToken([...parts.slice(0, 9), mac.slice(0, -1) + sibling].join('.'), NOW).ok).toBe(false);
        expect(verifyCollabToken([...parts.slice(0, 5), '02', ...parts.slice(6)].join('.'), NOW)).toEqual({ ok: false, reason: 'MALFORMED' });
        expect(verifyCollabToken([...parts.slice(0, 7), `0${NOW}`, ...parts.slice(8)].join('.'), NOW)).toEqual({ ok: false, reason: 'MALFORMED' });
        expect(verifyCollabToken('v2.' + token.slice(3), NOW)).toEqual({ ok: false, reason: 'MALFORMED' });
        expect(verifyCollabToken(42, NOW)).toEqual({ ok: false, reason: 'MALFORMED' });
        expect(verifyCollabToken('x'.repeat(700), NOW)).toEqual({ ok: false, reason: 'MALFORMED' });
    });

    it('refuses to mint for an id that could break the spelling', () => {
        expect(() => issueCollabToken({ ...claims, pageId: 'a.b' }, NOW)).toThrow();
        expect(() => issueCollabToken({ ...claims, sessionVersion: -1 }, NOW)).toThrow();
    });

    it('names a page document as <tenantId>/page/<pageId>, and parses nothing else', () => {
        expect(pageDocumentName('t1', 'p1')).toBe('t1/page/p1');
        expect(parsePageDocumentName('t1/page/p1')).toEqual({ tenantId: 't1', pageId: 'p1' });
        for (const name of ['t1/canvas/p1', 't1/page/p1/x', '../page/p1', 't1/page/', 't 1/page/p1']) expect(parsePageDocumentName(name)).toBeNull();
    });

    describe('the presence token (A28c)', () => {
        const item = { tenantId: 'tenant1', workItemId: 'item1', userId: 'user1', userSessionId: 'abc123', sessionVersion: 2 };

        it('round-trips its claims, read only, for 60 seconds', () => {
            const token = issuePresenceToken(item, NOW);
            expect(token.startsWith('i1.')).toBe(true);
            expect(verifyPresenceToken(token, NOW + 1_000)).toEqual({ ok: true, claims: { ...item, issuedAt: NOW } });
            expect(verifyPresenceToken(token, NOW + COLLAB_TOKEN_TTL_MS + 1)).toEqual({ ok: false, reason: 'EXPIRED' });
        });

        it('is never read as a page token, nor a page token as it', () => {
            const presence = issuePresenceToken(item, NOW);
            const page = issueCollabToken({ ...claims, pageId: 'item1' }, NOW);
            expect(verifyCollabToken(presence, NOW)).toEqual({ ok: false, reason: 'MALFORMED' });
            expect(verifyPresenceToken(page, NOW)).toEqual({ ok: false, reason: 'MALFORMED' });
            // Re-labelling the kind breaks the MAC, since the kind is inside what it signs.
            expect(verifyCollabToken('v1.' + presence.slice(3), NOW)).toEqual({ ok: false, reason: 'BAD_SIGNATURE' });
        });

        it('refuses any changed part, by its MAC', () => {
            const parts = issuePresenceToken(item, NOW).split('.');
            const changed = ([[1, 'tenant2'], [2, 'item2'], [3, 'user2'], [4, 'other'], [5, '3'], [6, 'write']] as const).map(([i, value]) =>
                verifyPresenceToken(parts.map((part, at) => (at === i ? value : part)).join('.'), NOW).ok,
            );
            expect(changed).toEqual([false, false, false, false, false, false]);
        });

        it('names a room as <tenantId>/item/<workItemId>, and parses nothing else', () => {
            expect(itemDocumentName('t1', 'w1')).toBe('t1/item/w1');
            expect(parseItemDocumentName('t1/item/w1')).toEqual({ tenantId: 't1', workItemId: 'w1' });
            expect(parsePageDocumentName('t1/item/w1')).toBeNull();
            expect(['t1/page/w1', 't1/item/w1/x', '../item/w1', 't1/item/', 't 1/item/w1'].filter((name) => parseItemDocumentName(name) !== null)).toEqual([]);
        });
    });
});
