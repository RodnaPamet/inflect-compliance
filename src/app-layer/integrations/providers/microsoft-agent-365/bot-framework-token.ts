/**
 * THE TOKEN ON A MESSAGE MICROSOFT DELIVERS TO AN AGENT (Agent 365 Step 6b).
 *
 * Teams and Outlook reach an agent through the Bot Framework Connector, which
 * signs each request to the messaging endpoint with a bearer JWT. Microsoft's
 * rules for it ("Authentication with the Bot Connector API", step 4) are what
 * this module checks, every one of them, with no way to switch a check off:
 *
 *   1. `Authorization: Bearer <token>`;
 *   2. issuer exactly `https://api.botframework.com`;
 *   3. RS256, signed by a key from the key set the fixed OpenID document names,
 *      read through `safeFetch` and kept at most a day;
 *   4. not expired, not used before its time, with five minutes of clock skew;
 *   5. a `serviceUrl` claim equal to the activity's `serviceUrl`;
 *   6. when the signing key lists `endorsements`, the activity's channel is one
 *      of them (Microsoft: a key a channel did not endorse is a 403).
 *
 * THE AUDIENCE IS THE CALLER'S. Microsoft does not document whether the token
 * names the blueprint's app id or the agent identity's for an Agent 365 agent,
 * so the owner decided (2026-12-13, #6341) to accept either OF OURS: the caller
 * passes the identity it found from the activity's `recipient.agenticAppId`,
 * and this module accepts exactly that identity's two ids, nothing else.
 *
 * Fixed hosts, no host a tenant can name. Nothing Microsoft writes is returned
 * beyond the verified claims; each failure is a code of ours.
 *
 * @module app-layer/integrations/providers/microsoft-agent-365/bot-framework-token
 */
import { decodeProtectedHeader, importJWK, jwtVerify, type JWK, type JWTPayload } from 'jose';
import { z } from 'zod';

import { safeFetch } from '@/app-layer/automation/webhook-safety';
import { readCappedJson } from './graph-http';

/** The issuer Microsoft names for a Connector-to-agent token. */
export const BOT_FRAMEWORK_ISSUER = 'https://api.botframework.com';

/** Microsoft's fixed OpenID document for the Connector ("a static URL that you can hardcode"). */
export const BOT_FRAMEWORK_OPENID_CONFIG_URL = 'https://login.botframework.com/v1/.well-known/openidconfiguration';

/** The only origin a key set may be read from. */
const BOT_FRAMEWORK_KEYS_ORIGIN = 'https://login.botframework.com';

/** Microsoft: "Industry-standard clock-skew is 5 minutes." */
export const CLOCK_SKEW_SECONDS = 5 * 60;

/** Microsoft: refresh the document "at least once every 24 hours". */
const KEYS_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** An unknown key id refetches the set, at most this often. */
const UNKNOWN_KID_REFETCH_MS = 5 * 60 * 1000;

const FETCH_TIMEOUT_MS = 10_000;
const MAX_DOC_BYTES = 256 * 1024;

/** A bearer token longer than this is not one Microsoft sent. */
const MAX_TOKEN_CHARS = 16 * 1024;

export type BotTokenRefusal =
    /** No `Authorization: Bearer …`, or not a JWT. */
    | 'NO_BEARER_TOKEN'
    /** The key set could not be read; nothing was decided about the token. */
    | 'KEYS_UNAVAILABLE'
    /** No key in the set has the token's key id, or the key is not RS256. */
    | 'UNKNOWN_SIGNING_KEY'
    /** The signing key lists endorsements and the activity's channel is not one. */
    | 'CHANNEL_NOT_ENDORSED'
    /** Signature, issuer, algorithm or time window failed. */
    | 'TOKEN_INVALID'
    /** The token's audience is neither of the identity's ids. */
    | 'AUDIENCE_NOT_OURS'
    /** The token's `serviceUrl` claim is not the activity's. */
    | 'SERVICE_URL_MISMATCH';

export type BotTokenVerification =
    | { readonly ok: true; readonly audience: string; readonly claims: JWTPayload }
    | { readonly ok: false; readonly refusal: BotTokenRefusal };

const OpenIdDoc = z.object({ jwks_uri: z.string().url() });

const JwkSchema = z
    .object({
        kty: z.literal('RSA'),
        kid: z.string().min(1).max(256),
        n: z.string().min(1),
        e: z.string().min(1),
        alg: z.string().optional(),
        use: z.string().optional(),
        endorsements: z.array(z.string()).optional(),
    })
    .passthrough();
type BotJwk = z.infer<typeof JwkSchema>;

const KeySet = z.object({ keys: z.array(z.unknown()).max(200) });

interface CachedKeys {
    readonly keys: ReadonlyMap<string, BotJwk>;
    readonly fetchedAt: number;
}

let cached: CachedKeys | null = null;
let lastUnknownKidRefetch = 0;

/** Test seam: forget the key set. */
export function resetBotFrameworkKeyCacheForTests(): void {
    cached = null;
    lastUnknownKidRefetch = 0;
}

async function fetchJson(url: string): Promise<unknown> {
    const res = await safeFetch(url, {
        method: 'GET',
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!res.ok) {
        await res.body?.cancel().catch(() => undefined);
        return null;
    }
    return readCappedJson(res, MAX_DOC_BYTES);
}

/**
 * Read the key set the fixed OpenID document names. The key set's own URL comes
 * from Microsoft's document, so it is held to Microsoft's host before it is
 * read: the document is fixed, what it says is checked.
 */
async function loadKeys(): Promise<CachedKeys | null> {
    try {
        const doc = OpenIdDoc.safeParse(await fetchJson(BOT_FRAMEWORK_OPENID_CONFIG_URL));
        if (!doc.success) return null;
        const jwksUri = new URL(doc.data.jwks_uri);
        if (jwksUri.origin !== BOT_FRAMEWORK_KEYS_ORIGIN) return null;
        const set = KeySet.safeParse(await fetchJson(jwksUri.toString()));
        if (!set.success) return null;
        const keys = new Map<string, BotJwk>();
        for (const raw of set.data.keys) {
            const key = JwkSchema.safeParse(raw);
            if (key.success) keys.set(key.data.kid, key.data);
        }
        if (keys.size === 0) return null;
        return { keys, fetchedAt: Date.now() };
    } catch {
        return null;
    }
}

async function keyFor(kid: string): Promise<{ key: BotJwk } | { refusal: 'KEYS_UNAVAILABLE' | 'UNKNOWN_SIGNING_KEY' }> {
    const now = Date.now();
    if (!cached || now - cached.fetchedAt > KEYS_MAX_AGE_MS) {
        const fresh = await loadKeys();
        if (fresh) cached = fresh;
        else if (!cached || now - cached.fetchedAt > KEYS_MAX_AGE_MS) return { refusal: 'KEYS_UNAVAILABLE' };
    }
    let key = cached.keys.get(kid);
    if (!key && now - lastUnknownKidRefetch > UNKNOWN_KID_REFETCH_MS) {
        // A key Microsoft rotated in since the last read. Bounded, so a stream
        // of made-up key ids cannot turn every request into a fetch.
        lastUnknownKidRefetch = now;
        const fresh = await loadKeys();
        if (fresh) {
            cached = fresh;
            key = fresh.keys.get(kid);
        }
    }
    return key ? { key } : { refusal: 'UNKNOWN_SIGNING_KEY' };
}

/** The bearer token in an `Authorization` header, or null. */
export function bearerTokenOf(authorization: string | null): string | null {
    if (!authorization) return null;
    const m = /^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/.exec(authorization.trim());
    if (!m || m[1].length > MAX_TOKEN_CHARS) return null;
    return m[1];
}

/**
 * Verify a Connector token against the activity it came with and the identity
 * the activity addressed.
 *
 * `acceptedAudiences` is the addressed identity's two ids (the blueprint's app
 * id and the identity's own), which the caller read from Inflect's own record:
 * never from the token or the activity.
 */
export async function verifyBotFrameworkToken(input: {
    readonly authorization: string | null;
    readonly activityServiceUrl: string;
    readonly activityChannelId: string;
    readonly acceptedAudiences: readonly string[];
}): Promise<BotTokenVerification> {
    const token = bearerTokenOf(input.authorization);
    if (!token) return { ok: false, refusal: 'NO_BEARER_TOKEN' };

    let kid: string | undefined;
    let alg: string | undefined;
    try {
        ({ kid, alg } = decodeProtectedHeader(token));
    } catch {
        return { ok: false, refusal: 'NO_BEARER_TOKEN' };
    }
    if (alg !== 'RS256' || !kid) return { ok: false, refusal: 'TOKEN_INVALID' };

    const found = await keyFor(kid);
    if ('refusal' in found) return { ok: false, refusal: found.refusal };
    const { key } = found;
    if (key.alg !== undefined && key.alg !== 'RS256') return { ok: false, refusal: 'UNKNOWN_SIGNING_KEY' };
    if (key.endorsements && key.endorsements.length > 0 && !key.endorsements.includes(input.activityChannelId)) {
        return { ok: false, refusal: 'CHANNEL_NOT_ENDORSED' };
    }

    const audiences = input.acceptedAudiences.filter((a) => a.length > 0);
    if (audiences.length === 0) return { ok: false, refusal: 'AUDIENCE_NOT_OURS' };

    let payload: JWTPayload;
    try {
        const publicKey = await importJWK({ kty: 'RSA', n: key.n, e: key.e } as JWK, 'RS256');
        ({ payload } = await jwtVerify(token, publicKey, {
            issuer: BOT_FRAMEWORK_ISSUER,
            algorithms: ['RS256'],
            clockTolerance: CLOCK_SKEW_SECONDS,
            requiredClaims: ['exp', 'aud'],
        }));
    } catch {
        return { ok: false, refusal: 'TOKEN_INVALID' };
    }

    // The audience, case-insensitively: both are GUIDs, which Microsoft writes
    // in either case. Exactly one string, never an array naming others too.
    const aud = typeof payload.aud === 'string' ? payload.aud : Array.isArray(payload.aud) && payload.aud.length === 1 ? payload.aud[0] : null;
    const matched = aud ? audiences.find((a) => a.toLowerCase() === aud.toLowerCase()) : undefined;
    if (!matched) return { ok: false, refusal: 'AUDIENCE_NOT_OURS' };

    if (typeof payload.serviceUrl !== 'string' || !sameServiceUrl(payload.serviceUrl, input.activityServiceUrl)) {
        return { ok: false, refusal: 'SERVICE_URL_MISMATCH' };
    }
    return { ok: true, audience: matched, claims: payload };
}

/**
 * The claim and the activity name the same service URL. A trailing slash is
 * the one difference the Bot Framework SDKs forgive; anything else is a
 * different URL.
 */
export function sameServiceUrl(claim: string, activity: string): boolean {
    const strip = (s: string) => s.replace(/\/+$/, '');
    return strip(claim) === strip(activity);
}
