/**
 * The sealed state of a Slack round trip (Islestone module A38b; Islestone's
 * `src/lib/chat/oauth-state.ts`, sub-phase 5.4a, same licensor; its owner
 * decisions 701, 703 and 704).
 *
 * Two flows leave for Slack and come back to a fixed callback outside `/t/`:
 * whoever manages integrations installing the app (purpose `connect`), and a
 * member signing in with Slack to link their own account (purpose `link`). The
 * workspace, the person and the purpose travel in a cookie:
 *
 *   <base64url(JSON)>.<base64url(HMAC-SHA256)>
 *   key = deriveSubkey('islestone-chat-oauth-state-v1')
 *
 * with a random nonce (the `state` Slack echoes) and, for a link, a second one
 * sent as OpenID Connect's `nonce` and checked inside the verified ID token. A
 * callback refuses a MAC that does not verify, a cookie past ten minutes, a
 * nonce that is not the returned state, another person's state and a nonce used
 * before (claimed once in Redis, which refuses when it cannot answer). Signed,
 * not encrypted: nothing in it is a secret from the browser that began the flow.
 * Calendar sync's construction (`../calendar-sync/oauth-state.ts`), with its own
 * subkey and cookies. Server-only.
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

import { getRedis } from '@/lib/redis';
import { deriveSubkey } from '@/lib/security/encryption';

const PURPOSE = 'islestone-chat-oauth-state-v1';
export const CHAT_STATE_MAX_AGE_MS = 10 * 60 * 1000;
export const CHAT_CONNECT_STATE_COOKIE = 'isl_chat_connect';
export const CHAT_LINK_STATE_COOKIE = 'isl_chat_link';
export const CHAT_STATE_COOKIE_PATH = '/api/pm-chat/slack';
/** Where Slack returns after an install, and after a member's sign-in: the two redirect URLs of the Slack app. */
export const SLACK_INSTALL_CALLBACK_PATH = '/api/pm-chat/slack/callback';
export const SLACK_IDENTITY_CALLBACK_PATH = '/api/pm-chat/slack/identity-callback';
const NONCE = /^[A-Za-z0-9_-]{32}$/;
const SLUG = /^[a-z0-9-]{1,80}$/;
const ID = /^[A-Za-z0-9_-]{1,64}$/;

export type ChatOAuthPurpose = 'connect' | 'link';

export interface ChatOAuthState {
    v: 1;
    purpose: ChatOAuthPurpose;
    nonce: string;
    tenantSlug: string;
    userId: string;
    /** OpenID Connect's `nonce`; a link's only. */
    oidcNonce?: string;
    issuedAt: number;
}

function mac(payload: string): Buffer {
    return createHmac('sha256', deriveSubkey(PURPOSE)).update(payload).digest();
}

/** A fresh state nonce and an OpenID nonce, each 24 random bytes. */
export function newChatNonces(): { nonce: string; oidcNonce: string } {
    return { nonce: randomBytes(24).toString('base64url'), oidcNonce: randomBytes(24).toString('base64url') };
}

export function sealChatState(state: Omit<ChatOAuthState, 'v' | 'issuedAt'>, now: number = Date.now()): string {
    const payload = Buffer.from(JSON.stringify({ v: 1, ...state, issuedAt: now })).toString('base64url');
    return `${payload}.${mac(payload).toString('base64url')}`;
}

/** The state, when the cookie is Islestone's, whole, of `purpose` and young; null otherwise. */
export function unsealChatState(cookie: string | undefined | null, purpose: ChatOAuthPurpose, now: number = Date.now()): ChatOAuthState | null {
    if (typeof cookie !== 'string' || cookie.length > 2048) return null;
    const dot = cookie.indexOf('.');
    if (dot < 1 || dot !== cookie.lastIndexOf('.')) return null;
    const payload = cookie.slice(0, dot);
    const given = Buffer.from(cookie.slice(dot + 1), 'base64url');
    const expected = mac(payload);
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
    let s: Partial<ChatOAuthState>;
    try {
        s = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Partial<ChatOAuthState>;
    } catch {
        return null;
    }
    if (s.v !== 1 || s.purpose !== purpose) return null;
    if (typeof s.nonce !== 'string' || !NONCE.test(s.nonce)) return null;
    if (typeof s.tenantSlug !== 'string' || !SLUG.test(s.tenantSlug)) return null;
    if (typeof s.userId !== 'string' || !ID.test(s.userId)) return null;
    if (purpose === 'link' && (typeof s.oidcNonce !== 'string' || !NONCE.test(s.oidcNonce))) return null;
    if (purpose === 'connect' && s.oidcNonce !== undefined) return null;
    if (typeof s.issuedAt !== 'number' || now - s.issuedAt < 0 || now - s.issuedAt > CHAT_STATE_MAX_AGE_MS) return null;
    return s as ChatOAuthState;
}

/** Constant-time equality of the returned `state` and the sealed nonce. */
export function chatStateMatches(returned: string | null, sealed: ChatOAuthState): boolean {
    if (!returned) return false;
    const a = Buffer.from(returned);
    const b = Buffer.from(sealed.nonce);
    return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Claim a state's nonce once (Redis `SET NX` for the state's lifetime). False
 * when it was claimed before, or when Redis cannot answer within two seconds:
 * a state that cannot be proved unused is refused.
 */
export async function claimChatStateNonce(nonce: string): Promise<boolean> {
    const redis = getRedis();
    if (!redis) return false;
    try {
        const answer = await Promise.race([
            redis.set(`pm-chat-oauth-state:${nonce}`, '1', 'PX', CHAT_STATE_MAX_AGE_MS, 'NX'),
            new Promise<null>((resolve) => setTimeout(() => resolve(null), 2000).unref()),
        ]);
        return answer === 'OK';
    } catch {
        return false;
    }
}
