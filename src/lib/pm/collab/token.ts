/**
 * The collaboration token (Islestone module A25; Islestone's
 * `src/lib/collab/token.ts`, sub-phase 4.1b, same licensor; its ADR 0005 §6.2).
 *
 *   v1.<tenantId>.<pageId>.<userId>.<userSessionId>.<sessionVersion>.<access>.<issuedAtMs>.<nonce>.<mac>
 *   mac = HMAC-SHA256(deriveSubkey('inflect-pm-collaboration-token-v1'), everything before `.<mac>`)
 *
 * Minted by `POST /api/t/:slug/pm/pages/:pageId/collaboration-token` for a
 * person who may read the page, and presented by the editor's provider when
 * it connects to the collaboration server and every 45 seconds after
 * (`COLLAB_TOKEN_REFRESH_MS`). It binds the person, their sign-in session and
 * its version, the workspace, the page and the access level (`write` or
 * `read`), and lives 60 seconds (`COLLAB_TOKEN_TTL_MS`). A token proves only
 * that the app minted it: the collaboration server re-reads the session, the
 * workspace's grant of PM, the membership and its keys and the page on every
 * authentication and refresh (`authorizeCollaboration`,
 * `src/app-layer/usecases/pm/page-collaboration.ts`).
 *
 * One spelling of every part (the lesson of `form-token.ts`): ids are short
 * tokens with no dot, the version and the time plain decimals without a
 * leading zero, and the MAC exactly the 43 base64url characters
 * `createHmac(...).digest('base64url')` writes, its last character one of the
 * sixteen that carry no stray bits.
 *
 * An item's presence room and its own kind of token arrive with A28.
 * Server-only.
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

import { deriveSubkey } from '@/lib/security/encryption';

const PURPOSE = 'inflect-pm-collaboration-token-v1';

/** A token lives 60 seconds (ADR 0005 §6.2, open question 10). */
export const COLLAB_TOKEN_TTL_MS = 60_000;
/** The editor sends a fresh token over the open connection every 45 seconds. */
export const COLLAB_TOKEN_REFRESH_MS = 45_000;
/** A token minted this far in the future is refused (clock skew between the app and the server). */
const FUTURE_SKEW_MS = 5_000;

export type CollabAccess = 'write' | 'read';

export interface CollabTokenClaims {
    tenantId: string;
    pageId: string;
    userId: string;
    userSessionId: string;
    sessionVersion: number;
    access: CollabAccess;
    issuedAt: number;
}

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const DECIMAL = /^(0|[1-9]\d{0,14})$/;
const NONCE = /^[A-Za-z0-9_-]{22}$/;
const MAC = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
const MAX_LENGTH = 600;

/** The first part: the token's kind and version. */
const PAGE_KIND = 'v1';

function mac(payload: string): Buffer {
    return createHmac('sha256', deriveSubkey(PURPOSE)).update(payload).digest();
}

/** Mint a token for these claims (the route checks the caller first). */
export function issueCollabToken(claims: Omit<CollabTokenClaims, 'issuedAt'>, now: number = Date.now()): string {
    for (const id of [claims.tenantId, claims.pageId, claims.userId, claims.userSessionId]) {
        if (!ID.test(id)) throw new Error('issueCollabToken: an id is not a token-safe string');
    }
    if (!Number.isInteger(claims.sessionVersion) || claims.sessionVersion < 0) throw new Error('issueCollabToken: bad session version');
    const payload = [
        PAGE_KIND,
        claims.tenantId,
        claims.pageId,
        claims.userId,
        claims.userSessionId,
        String(claims.sessionVersion),
        claims.access,
        String(now),
        randomBytes(16).toString('base64url'),
    ].join('.');
    return `${payload}.${mac(payload).toString('base64url')}`;
}

export type CollabTokenRefusal = 'MALFORMED' | 'BAD_SIGNATURE' | 'EXPIRED' | 'FROM_THE_FUTURE';
export type CollabTokenCheck = { ok: true; claims: CollabTokenClaims } | { ok: false; reason: CollabTokenRefusal };

/** Verify a token's spelling, MAC and age. What it names is checked by the caller. */
export function verifyCollabToken(token: unknown, now: number = Date.now()): CollabTokenCheck {
    if (typeof token !== 'string' || token.length > MAX_LENGTH) return { ok: false, reason: 'MALFORMED' };
    const parts = token.split('.');
    if (parts.length !== 10 || parts[0] !== PAGE_KIND) return { ok: false, reason: 'MALFORMED' };
    const [, tenantId, pageId, userId, userSessionId, versionRaw, access, issuedRaw, nonce, macRaw] = parts as [
        string, string, string, string, string, string, string, string, string, string,
    ];
    if (
        !ID.test(tenantId) || !ID.test(pageId) || !ID.test(userId) || !ID.test(userSessionId) ||
        !DECIMAL.test(versionRaw) || (access !== 'write' && access !== 'read') ||
        !DECIMAL.test(issuedRaw) || !NONCE.test(nonce) || !MAC.test(macRaw)
    ) {
        return { ok: false, reason: 'MALFORMED' };
    }
    const given = Buffer.from(macRaw, 'base64url');
    const expected = mac(parts.slice(0, 9).join('.'));
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return { ok: false, reason: 'BAD_SIGNATURE' };
    const issuedAt = Number(issuedRaw);
    if (issuedAt - now > FUTURE_SKEW_MS) return { ok: false, reason: 'FROM_THE_FUTURE' };
    if (now - issuedAt > COLLAB_TOKEN_TTL_MS) return { ok: false, reason: 'EXPIRED' };
    return { ok: true, claims: { tenantId, pageId, userId, userSessionId, sessionVersion: Number(versionRaw), access, issuedAt } };
}

/** A page's document name on the collaboration server (ADR 0005 §6.2): `<tenantId>/page/<pageId>`. */
export function pageDocumentName(tenantId: string, pageId: string): string {
    return `${tenantId}/page/${pageId}`;
}

/** The workspace and page a document name names, or `null` for any other spelling. */
export function parsePageDocumentName(name: string): { tenantId: string; pageId: string } | null {
    const m = /^([A-Za-z0-9_-]{1,64})\/page\/([A-Za-z0-9_-]{1,64})$/.exec(name);
    return m ? { tenantId: m[1]!, pageId: m[2]! } : null;
}
