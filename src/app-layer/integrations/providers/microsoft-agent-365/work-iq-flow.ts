/**
 * Binds a "Connect Microsoft for Work IQ" round trip to the browser, the
 * member and the PKCE verifier that started it (Microsoft Agent 365, Step 5).
 *
 * The shape is the calendar connect flow's (`../calendar/oauth-flow.ts`), which
 * took it from the SSO flow cookie: the flow is sealed into an HttpOnly cookie,
 * signed with a key derived from `AUTH_SECRET`, sent only to the one callback
 * path, and Microsoft is given only a random id as `state`. The callback
 * refuses unless the cookie is present, ours, unexpired and names the id
 * Microsoft returned. The verifier is read from the cookie, never from the URL.
 *
 * It is a sibling module, not a call into the calendar one, for the reason the
 * calendar module gives about SSO: a change to one sign-in must not be a change
 * to another. Its HKDF label is its own, so a sealed calendar flow can never
 * verify as a Work IQ flow, nor the reverse.
 *
 * The member's id is in the flow because the callback stores the token under
 * the SESSION's user: a browser that changed session between connect and
 * callback must not file one person's Microsoft token under another.
 *
 * @module integrations/providers/microsoft-agent-365/work-iq-flow
 */
import { createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'crypto';
import type { NextRequest, NextResponse } from 'next/server';

import { env } from '@/env';

export const WORK_IQ_FLOW_COOKIE = 'inflect_wiq_flow';

/** The only path the flow cookie is sent to, and the sign-in app's redirect URI. */
export const WORK_IQ_CALLBACK_PATH = '/api/integrations/agent-365/work-iq/callback';

/** Time allowed at Microsoft: a sign-in, perhaps with MFA. */
export const WORK_IQ_FLOW_TTL_SECONDS = 10 * 60;

/** Nothing outside this set reaches a redirect path. */
const SLUG_SHAPE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const ID_SHAPE = /^[A-Za-z0-9_-]{1,64}$/;
const PKCE_VERIFIER_SHAPE = /^[A-Za-z0-9\-._~]{43,128}$/;

export interface WorkIqOAuthFlow {
    id: string;
    tenantSlug: string;
    /** The member who started the flow; the callback refuses anybody else. */
    userId: string;
    /** The agent page the member started from, to send them back to. */
    agentId: string | null;
    /**
     * What the sign-in is for. `RUN`: a member's token for their next run
     * (5a). `TOOL_REVIEW`: a reviewer reading a Work IQ server's tools (5b2),
     * for the connection in `connectionId`. `APPROVE_WRITE`: a person
     * approving a Work IQ write, which is sent on their own token (5b4b), for
     * the proposal in `proposalId`. One callback serves all three, so the
     * customer's sign-in app needs one redirect URI. A cookie written before
     * the field existed reads as `RUN`.
     */
    purpose: WorkIqFlowPurpose;
    /** The Work IQ server connection a `TOOL_REVIEW` reads; null otherwise. */
    connectionId: string | null;
    /** The proposal an `APPROVE_WRITE` approves; null otherwise. */
    proposalId: string | null;
    codeVerifier: string;
    exp: number;
}

export type WorkIqFlowPurpose = 'RUN' | 'TOOL_REVIEW' | 'APPROVE_WRITE';

export type WorkIqFlowRefusal = 'ABSENT' | 'FORGED' | 'MALFORMED' | 'EXPIRED' | 'STATE_MISMATCH' | 'VERIFIER_INVALID';

export type WorkIqFlowRead =
    | { ok: true; flow: WorkIqOAuthFlow }
    /** `tenantSlug` only when the cookie was signed by us. */
    | { ok: false; reason: WorkIqFlowRefusal; tenantSlug: string | null; agentId: string | null };

function signingKey(): Buffer {
    return Buffer.from(hkdfSync('sha256', env.AUTH_SECRET, '', 'inflect-agent365-work-iq-flow-v1', 32));
}

function sign(body: string): string {
    return createHmac('sha256', signingKey()).update(body).digest('base64url');
}

function cookieOptions(maxAge: number) {
    return {
        httpOnly: true,
        secure: env.NODE_ENV === 'production',
        sameSite: 'lax' as const,
        path: WORK_IQ_CALLBACK_PATH,
        maxAge,
    };
}

/** `BASE64URL(SHA256(ASCII(code_verifier)))` (RFC 7636 §4.2). */
export function workIqPkceChallengeFor(codeVerifier: string): string {
    return createHash('sha256').update(codeVerifier, 'ascii').digest('base64url');
}

/**
 * Start a flow. `state` and `codeChallenge` go on the authorize URL; `bind`
 * sets the sealed cookie on the response that hands that URL to the browser.
 */
export function prepareWorkIqOAuthFlow(
    input: {
        tenantSlug: string;
        userId: string;
        agentId?: string | null;
        purpose?: WorkIqFlowPurpose;
        connectionId?: string | null;
        proposalId?: string | null;
    },
    now: () => number = Date.now,
): { state: string; codeChallenge: string; bind(res: NextResponse): void } {
    if (!SLUG_SHAPE.test(input.tenantSlug)) throw new Error('work iq flow: invalid tenant slug');
    const agentId = input.agentId && ID_SHAPE.test(input.agentId) ? input.agentId : null;
    const purpose: WorkIqFlowPurpose = input.purpose ?? 'RUN';
    const connectionId = purpose === 'TOOL_REVIEW' ? (input.connectionId ?? '') : null;
    if (connectionId !== null && !ID_SHAPE.test(connectionId)) throw new Error('work iq flow: invalid connection id');
    const proposalId = purpose === 'APPROVE_WRITE' ? (input.proposalId ?? '') : null;
    if (proposalId !== null && !ID_SHAPE.test(proposalId)) throw new Error('work iq flow: invalid proposal id');
    const codeVerifier = randomBytes(32).toString('base64url');
    const flow: WorkIqOAuthFlow = {
        id: randomBytes(24).toString('base64url'),
        tenantSlug: input.tenantSlug,
        userId: input.userId,
        agentId,
        purpose,
        connectionId,
        proposalId,
        codeVerifier,
        exp: Math.floor(now() / 1000) + WORK_IQ_FLOW_TTL_SECONDS,
    };
    const body = Buffer.from(JSON.stringify(flow)).toString('base64url');
    const value = `${body}.${sign(body)}`;
    return {
        state: flow.id,
        codeChallenge: workIqPkceChallengeFor(codeVerifier),
        bind(res) {
            res.cookies.set(WORK_IQ_FLOW_COOKIE, value, cookieOptions(WORK_IQ_FLOW_TTL_SECONDS));
        },
    };
}

/**
 * The flow this browser started, if it is the one Microsoft answered. The
 * signature is checked before anything in the body is believed.
 */
export function readWorkIqOAuthFlow(
    req: Pick<NextRequest, 'cookies'>,
    returnedState: string | null,
    now: () => number = Date.now,
): WorkIqFlowRead {
    const refuse = (reason: WorkIqFlowRefusal, tenantSlug: string | null = null, agentId: string | null = null) =>
        ({ ok: false, reason, tenantSlug, agentId }) as const;

    const raw = req.cookies.get(WORK_IQ_FLOW_COOKIE)?.value;
    if (!raw) return refuse('ABSENT');

    const [body, mac, ...rest] = raw.split('.');
    if (!body || !mac || rest.length > 0) return refuse('MALFORMED');

    const expected = Buffer.from(sign(body));
    const given = Buffer.from(mac);
    if (expected.length !== given.length || !timingSafeEqual(expected, given)) return refuse('FORGED');

    let parsed: Partial<WorkIqOAuthFlow>;
    try {
        parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    } catch {
        return refuse('MALFORMED');
    }
    const slug = typeof parsed.tenantSlug === 'string' && SLUG_SHAPE.test(parsed.tenantSlug) ? parsed.tenantSlug : null;
    const agentId = typeof parsed.agentId === 'string' && ID_SHAPE.test(parsed.agentId) ? parsed.agentId : null;
    if (
        !slug ||
        typeof parsed.id !== 'string' ||
        typeof parsed.userId !== 'string' ||
        !parsed.userId ||
        typeof parsed.exp !== 'number' ||
        (parsed.agentId !== null && agentId === null)
    ) {
        return refuse('MALFORMED', slug, agentId);
    }
    // Absent on a cookie written before tool reviews existed: a run sign-in.
    const purpose: WorkIqFlowPurpose | null =
        parsed.purpose === undefined || parsed.purpose === 'RUN'
            ? 'RUN'
            : parsed.purpose === 'TOOL_REVIEW' || parsed.purpose === 'APPROVE_WRITE'
              ? parsed.purpose
              : null;
    const connectionId =
        purpose === 'TOOL_REVIEW' && typeof parsed.connectionId === 'string' && ID_SHAPE.test(parsed.connectionId)
            ? parsed.connectionId
            : null;
    const proposalId =
        purpose === 'APPROVE_WRITE' && typeof parsed.proposalId === 'string' && ID_SHAPE.test(parsed.proposalId)
            ? parsed.proposalId
            : null;
    if (
        purpose === null ||
        (purpose === 'TOOL_REVIEW' && connectionId === null) ||
        (purpose === 'APPROVE_WRITE' && proposalId === null)
    ) {
        return refuse('MALFORMED', slug, agentId);
    }
    if (parsed.exp < Math.floor(now() / 1000)) return refuse('EXPIRED', slug, agentId);

    const idOk =
        typeof returnedState === 'string' &&
        returnedState.length === parsed.id.length &&
        timingSafeEqual(Buffer.from(returnedState), Buffer.from(parsed.id));
    if (!idOk) return refuse('STATE_MISMATCH', slug, agentId);

    if (typeof parsed.codeVerifier !== 'string' || !PKCE_VERIFIER_SHAPE.test(parsed.codeVerifier)) {
        return refuse('VERIFIER_INVALID', slug, agentId);
    }
    return { ok: true, flow: { ...(parsed as WorkIqOAuthFlow), agentId, purpose, connectionId, proposalId } };
}

/** Spend the flow: a callback answers once, whatever it answers. */
export function clearWorkIqOAuthFlow(res: NextResponse): void {
    res.cookies.set(WORK_IQ_FLOW_COOKIE, '', cookieOptions(0));
}
