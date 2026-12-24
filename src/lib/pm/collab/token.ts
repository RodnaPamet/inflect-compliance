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
 * An item's presence token (A28c; Islestone's sub-phase 4.3c, its ADR 0005 §5
 * and owner decision 434) is the same format of another kind (`i1`) naming the
 * item instead of the page: minted by
 * `POST /pm/work-items/:workItemId/presence-token`, always `read`, checked by
 * `authorizeItemPresence` (`src/app-layer/usecases/pm/work-item-presence.ts`).
 * The kind is inside what is signed, so neither opens the other's document.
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

/** The first part: the token's kind and version, a page's and an item's presence room's. */
const PAGE_KIND = 'v1';
const ITEM_KIND = 'i1';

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
    const read = readToken(token, PAGE_KIND, now);
    if (!read.ok) return read;
    const { tenantId, targetId: pageId, userId, userSessionId, sessionVersion, access, issuedAt } = read.parts;
    return { ok: true, claims: { tenantId, pageId, userId, userSessionId, sessionVersion, access, issuedAt } };
}

interface TokenParts {
    tenantId: string;
    targetId: string;
    userId: string;
    userSessionId: string;
    sessionVersion: number;
    access: CollabAccess;
    issuedAt: number;
}

/** Both spellings' one reader: the kind, every part's one spelling, the MAC and the age. */
function readToken(token: unknown, kind: string, now: number): { ok: true; parts: TokenParts } | { ok: false; reason: CollabTokenRefusal } {
    if (typeof token !== 'string' || token.length > MAX_LENGTH) return { ok: false, reason: 'MALFORMED' };
    const parts = token.split('.');
    if (parts.length !== 10 || parts[0] !== kind) return { ok: false, reason: 'MALFORMED' };
    const [, tenantId, targetId, userId, userSessionId, versionRaw, access, issuedRaw, nonce, macRaw] = parts as [
        string, string, string, string, string, string, string, string, string, string,
    ];
    if (
        !ID.test(tenantId) || !ID.test(targetId) || !ID.test(userId) || !ID.test(userSessionId) ||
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
    return { ok: true, parts: { tenantId, targetId, userId, userSessionId, sessionVersion: Number(versionRaw), access, issuedAt } };
}

/** What an item's presence token binds: always `read`, a room carries no content. */
export interface PresenceTokenClaims {
    tenantId: string;
    workItemId: string;
    userId: string;
    userSessionId: string;
    sessionVersion: number;
    issuedAt: number;
}

export type PresenceTokenCheck = { ok: true; claims: PresenceTokenClaims } | { ok: false; reason: CollabTokenRefusal };

/** Mint an item's presence token for these claims (the route checks the caller first). */
export function issuePresenceToken(claims: Omit<PresenceTokenClaims, 'issuedAt'>, now: number = Date.now()): string {
    for (const id of [claims.tenantId, claims.workItemId, claims.userId, claims.userSessionId]) {
        if (!ID.test(id)) throw new Error('issuePresenceToken: an id is not a token-safe string');
    }
    if (!Number.isInteger(claims.sessionVersion) || claims.sessionVersion < 0) throw new Error('issuePresenceToken: bad session version');
    const payload = [
        ITEM_KIND,
        claims.tenantId,
        claims.workItemId,
        claims.userId,
        claims.userSessionId,
        String(claims.sessionVersion),
        'read',
        String(now),
        randomBytes(16).toString('base64url'),
    ].join('.');
    return `${payload}.${mac(payload).toString('base64url')}`;
}

/** Verify an item's presence token: its spelling, MAC and age, and that it says `read`. */
export function verifyPresenceToken(token: unknown, now: number = Date.now()): PresenceTokenCheck {
    const read = readToken(token, ITEM_KIND, now);
    if (!read.ok) return read;
    const { tenantId, targetId: workItemId, userId, userSessionId, sessionVersion, access, issuedAt } = read.parts;
    if (access !== 'read') return { ok: false, reason: 'MALFORMED' };
    return { ok: true, claims: { tenantId, workItemId, userId, userSessionId, sessionVersion, issuedAt } };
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

/** An item's presence room on the collaboration server (Islestone's ADR 0005 §5): `<tenantId>/item/<workItemId>`. */
export function itemDocumentName(tenantId: string, workItemId: string): string {
    return `${tenantId}/item/${workItemId}`;
}

/** The workspace and item a presence room's name names, or `null` for any other spelling. */
export function parseItemDocumentName(name: string): { tenantId: string; workItemId: string } | null {
    const m = /^([A-Za-z0-9_-]{1,64})\/item\/([A-Za-z0-9_-]{1,64})$/.exec(name);
    return m ? { tenantId: m[1]!, workItemId: m[2]! } : null;
}
