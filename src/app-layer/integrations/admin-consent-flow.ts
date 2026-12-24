/**
 * Binds a provider's consent round trip to the browser, the workspace, the
 * connection and the administrator who started it.
 *
 * A provider redirects to ONE fixed URI outside `/t/[tenantSlug]`, so what the
 * flow is about has to be carried across. It is sealed into an HttpOnly cookie
 * signed with a key derived from `AUTH_SECRET`, sent only to the one callback
 * path, and the provider is given only a random id as `state`. The callback
 * refuses unless the cookie is present, signed by us, unexpired, and names the
 * id the provider returned.
 *
 * `defineAdminConsentFlow` makes one flow per callback, each with its own
 * cookie, path and HKDF label, so a flow sealed for one callback never verifies
 * at another. The instances are `connection-consent-flows.ts` and the
 * calendar's `providers/calendar/admin-consent-flow.ts`.
 *
 * What this binds is who STARTED the flow. The callback still asks whether the
 * session is that person and still holds the start route's permission.
 *
 * @module integrations/admin-consent-flow
 */
import { createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'crypto';
import type { NextRequest, NextResponse } from 'next/server';
import { env } from '@/env';

/** Time allowed at the provider: an administrator's sign-in, perhaps with MFA. */
export const ADMIN_CONSENT_FLOW_TTL_SECONDS = 10 * 60;

/** Nothing in an accepted slug can change a redirect's path. */
const SLUG_SHAPE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const ID_SHAPE = /^[A-Za-z0-9_-]{1,64}$/;

export interface AdminConsentFlow {
    id: string;
    tenantSlug: string;
    /** The administrator who started the flow; the callback refuses anybody else. */
    userId: string;
    /** The connection being authorized, for a flow that attaches to one. */
    connectionId: string | null;
    exp: number;
}

export type AdminConsentFlowRefusal = 'ABSENT' | 'FORGED' | 'MALFORMED' | 'EXPIRED' | 'STATE_MISMATCH';

export type AdminConsentFlowRead =
    | { ok: true; flow: AdminConsentFlow }
    /**
     * `tenantSlug` is set only when the cookie was signed by us, so a refusal
     * may send the administrator back to their own workspace; an unsigned
     * cookie's slug is never trusted, even for a redirect.
     */
    | { ok: false; reason: AdminConsentFlowRefusal; tenantSlug: string | null };

export interface AdminConsentFlowDefinition {
    /** For error messages only. */
    name: string;
    cookie: string;
    /** The only path the cookie is sent to: where the provider returns. */
    callbackPath: string;
    /** The HKDF label. Its own for every flow. */
    keyLabel: string;
    /** The unsigned cookie an earlier build set at `/`; cleared on every response. */
    legacyCookie: string;
    /** Whether the flow attaches to an existing connection, which it then names. */
    namesConnection: boolean;
}

export function defineAdminConsentFlow(def: AdminConsentFlowDefinition) {
    function sign(body: string): string {
        const key = Buffer.from(hkdfSync('sha256', env.AUTH_SECRET, '', def.keyLabel, 32));
        return createHmac('sha256', key).update(body).digest('base64url');
    }

    function cookieOptions(maxAge: number) {
        return {
            // The provider's redirect back is a top-level GET, which Lax admits.
            httpOnly: true,
            secure: env.NODE_ENV === 'production',
            sameSite: 'lax' as const,
            path: def.callbackPath,
            maxAge,
        };
    }

    /**
     * The legacy cookie lived at `/`. A bare `cookies.delete(name)` names no
     * path, so the browser would scope the expiry to the responding route's
     * directory and keep the cookie at `/`; the path is stated.
     */
    function clearLegacyCookie(res: NextResponse): void {
        res.cookies.set(def.legacyCookie, '', { path: '/', maxAge: 0 });
    }

    return {
        cookie: def.cookie,
        callbackPath: def.callbackPath,

        /**
         * Start a flow. `state` goes on the authorize URL; `bind` sets the
         * sealed cookie on the response that hands that URL to the browser.
         */
        prepare(
            input: { tenantSlug: string; userId: string; connectionId?: string },
            now: () => number = Date.now,
        ): { state: string; bind(res: NextResponse): void } {
            if (!SLUG_SHAPE.test(input.tenantSlug)) throw new Error(`${def.name}: invalid tenant slug`);
            if (!input.userId) throw new Error(`${def.name}: no administrator`);
            if (def.namesConnection && !ID_SHAPE.test(input.connectionId ?? '')) {
                throw new Error(`${def.name}: invalid connection id`);
            }
            const flow = {
                id: randomBytes(24).toString('base64url'),
                tenantSlug: input.tenantSlug,
                userId: input.userId,
                ...(def.namesConnection ? { connectionId: input.connectionId } : {}),
                exp: Math.floor(now() / 1000) + ADMIN_CONSENT_FLOW_TTL_SECONDS,
            };
            const body = Buffer.from(JSON.stringify(flow)).toString('base64url');
            const value = `${body}.${sign(body)}`;
            return {
                state: flow.id,
                bind(res) {
                    res.cookies.set(def.cookie, value, cookieOptions(ADMIN_CONSENT_FLOW_TTL_SECONDS));
                    clearLegacyCookie(res);
                },
            };
        },

        /**
         * The flow this browser started, if it is the one the provider
         * answered. The signature is checked before anything in the body is
         * believed, including the slug a refusal redirects to.
         */
        read(
            req: Pick<NextRequest, 'cookies'>,
            returnedState: string | null,
            now: () => number = Date.now,
        ): AdminConsentFlowRead {
            const refuse = (reason: AdminConsentFlowRefusal, tenantSlug: string | null = null) =>
                ({ ok: false, reason, tenantSlug }) as const;

            const raw = req.cookies.get(def.cookie)?.value;
            if (!raw) return refuse('ABSENT');

            const [body, mac, ...rest] = raw.split('.');
            if (!body || !mac || rest.length > 0) return refuse('MALFORMED');

            const expected = Buffer.from(sign(body));
            const given = Buffer.from(mac);
            if (expected.length !== given.length || !timingSafeEqual(expected, given)) return refuse('FORGED');

            let parsed: Partial<AdminConsentFlow>;
            try {
                parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
            } catch {
                return refuse('MALFORMED');
            }
            const slug =
                typeof parsed.tenantSlug === 'string' && SLUG_SHAPE.test(parsed.tenantSlug) ? parsed.tenantSlug : null;
            const connectionId =
                def.namesConnection && typeof parsed.connectionId === 'string' && ID_SHAPE.test(parsed.connectionId)
                    ? parsed.connectionId
                    : null;
            if (
                !slug ||
                typeof parsed.id !== 'string' ||
                !parsed.id ||
                typeof parsed.userId !== 'string' ||
                !parsed.userId ||
                typeof parsed.exp !== 'number' ||
                (def.namesConnection && connectionId === null)
            ) {
                return refuse('MALFORMED', slug);
            }
            if (parsed.exp < Math.floor(now() / 1000)) return refuse('EXPIRED', slug);

            const returned = Buffer.from(returnedState ?? '');
            const issued = Buffer.from(parsed.id);
            if (returned.length !== issued.length || !timingSafeEqual(returned, issued)) return refuse('STATE_MISMATCH', slug);

            return {
                ok: true,
                flow: { id: parsed.id, tenantSlug: slug, userId: parsed.userId, connectionId, exp: parsed.exp },
            };
        },

        /** Spend the flow: a callback answers once, whatever it answers. */
        clear(res: NextResponse): void {
            res.cookies.set(def.cookie, '', cookieOptions(0));
            clearLegacyCookie(res);
        },
    };
}
