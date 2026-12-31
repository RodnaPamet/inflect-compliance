/**
 * Whether the credential that opened a stream would still open it.
 *
 * What a long-lived stream asks through `guardStream`
 * (`@/lib/http/stream-guard`) while it is open. It reads the same facts the
 * request path reads, fresh, and writes nothing about a session: an open tab
 * is not a person at work, so it must not move `lastActiveAt`.
 *
 *   - A PERSON: this session's row neither revoked nor expired, no
 *     revoke-everything since the token was minted (`User.sessionVersion`), an
 *     ACTIVE membership, and a workspace that is not deleted.
 *   - AN API KEY: the key's own tail (`resolveApiKeyForJob`: revoked, expired,
 *     the workspace deleted, narrowed to its scopes and its agent's
 *     principal), and the agent it speaks for neither killed nor inactive.
 *
 * `permits` is the permission the route asked for, for a route that asks for
 * more than membership; it is judged on a context resolved now, and may read
 * what a context does not carry.
 *
 * What only a sign-in or a request decides (a second factor, an identity
 * provider's rule, the address a key may call from) is asked again when the
 * stream's lifetime ends and the reader opens a new one.
 *
 * COST, for a person without `permits` (the bell): the session row by its
 * unique id, and the membership by its unique pair with the user's version
 * beside it. Three single-row indexed reads.
 */
import type { NextRequest } from 'next/server';

import { resolveApiKeyForJob } from '@/lib/auth/api-key-auth';
import { assertAgentKeyMayActAtRest } from '@/lib/agentic/agent-key-rest-gate';
import { ForbiddenError } from '@/lib/errors/types';
import { prisma } from '@/lib/prisma';
import { currentSessionClaimsOf, isSessionLive } from '@/lib/security/session-tracker';

import { resolveMemberContext } from './context-system';
import type { RequestContext } from './types';

export async function streamAuthority(
    ctx: RequestContext,
    req: NextRequest,
    permits?: (current: RequestContext) => boolean | Promise<boolean>,
): Promise<() => Promise<boolean>> {
    const { tenantId, userId, apiKeyId } = ctx;
    if (apiKeyId) {
        const surface = { method: req.method, path: req.nextUrl.pathname };
        return async () => {
            const key = await resolveApiKeyForJob({ apiKeyId, tenantId });
            if (!key.valid) return false;
            try {
                await assertAgentKeyMayActAtRest(key.ctx, surface);
            } catch (err) {
                if (err instanceof ForbiddenError) return false;
                throw err;
            }
            return permits?.(key.ctx) ?? true;
        };
    }

    const session = await currentSessionClaimsOf(req);
    return async () => {
        // A session that cannot be named cannot be asked about.
        if (!session) return false;
        const [live, member] = await Promise.all([
            session.sessionId ? isSessionLive(session.sessionId) : true,
            prisma.tenantMembership.findFirst({
                where: { tenantId, userId, status: 'ACTIVE', tenant: { deletedAt: null } },
                select: { user: { select: { sessionVersion: true } } },
            }),
        ]);
        if (!live || !member) return false;
        if (session.sessionVersion !== null && member.user.sessionVersion > session.sessionVersion) return false;
        if (!permits) return true;
        const current = await resolveMemberContext({ tenantId, userId, job: 'stream-authority' });
        return current !== null && (await permits(current));
    };
}
