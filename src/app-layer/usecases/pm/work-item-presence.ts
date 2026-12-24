/**
 * An item's presence room (Islestone module A28c; Islestone's
 * `usecases/work-item-presence.ts`, sub-phase 4.3c, same licensor; its ADR 0005
 * §5, owner decisions 433 to 436).
 *
 *   - `mintPresenceToken`: the presence-token route's usecase. A person who may
 *     read the item gets a 60-second token naming their sign-in session and its
 *     version, the workspace and the item; its access is always `read`, since a
 *     room carries no content. An item the caller cannot read is a 404.
 *   - `authorizeItemPresence`: what the collaboration server asks on every
 *     authentication, every token refresh and every notice that names the room
 *     or its person (a page's is `authorizeCollaboration`). It re-reads the
 *     session, the workspace's hold of PM, the membership with its keys and the
 *     item, and the person's name, which the server writes into their state: so
 *     nobody appears as someone else, and nobody is shown to a person who may
 *     not open the item.
 *
 * Presence is never stored, audited or logged with a person (decision 436):
 * nothing here writes. As for a page, a refusal the server asks for writes no
 * `AUTHZ_DENIED` entry; the token route's refusals are audited like any other
 * route's.
 */
import { resolveInitiatorContext } from '@/app-layer/context-system';
import { visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { assertCanReadWorkItems, mayReadWorkItems } from '@/app-layer/policies/pm/work-item';
import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import type { RequestContext } from '@/app-layer/types';
import { AppError, forbidden, UnauthorizedError } from '@/lib/errors/types';
import { COLLAB_TOKEN_REFRESH_MS, COLLAB_TOKEN_TTL_MS, issuePresenceToken, itemDocumentName, type PresenceTokenClaims } from '@/lib/pm/collab/token';
import { runInPmReadContext } from '@/lib/pm/db-context';
import type { PresenceToken } from '@/lib/pm/work-items/presence-token';
import { sessionIsLive } from '@/lib/security/session-liveness';

import { loadVisibleItem } from './work-item-shared';

/**
 * Mint a presence token for an item the caller may read. `session` is the
 * sign-in session the request's JWT names; without one there is nothing to
 * bind, so the mint is refused (401). An API key or an agent is refused: only a
 * person has an item open.
 */
export async function mintPresenceToken(ctx: RequestContext, workItemId: string, session: { userSessionId: string; sessionVersion: number } | null): Promise<PresenceToken> {
    await assertCanReadWorkItems(ctx, workItemId);
    if (ctx.apiKeyId || ctx.agentId) {
        throw forbidden('Only a signed-in person is shown in "Here now", not an API key or an agent.', { reason: 'NOT_A_PERSON' });
    }
    if (!session) throw new UnauthorizedError('Sign in again to be shown in "Here now".');
    await runInPmReadContext(ctx, async (db) => loadVisibleItem(db, ctx, await visibleProjects(ctx, db), workItemId));
    return {
        token: issuePresenceToken({ tenantId: ctx.tenantId, workItemId, userId: ctx.userId, userSessionId: session.userSessionId, sessionVersion: session.sessionVersion }),
        documentName: itemDocumentName(ctx.tenantId, workItemId),
        expiresInMs: COLLAB_TOKEN_TTL_MS,
        refreshInMs: COLLAB_TOKEN_REFRESH_MS,
    };
}

export type PresenceRefusal = 'SESSION' | 'MODULE' | 'MEMBERSHIP' | 'ITEM';
export type PresenceAuthorization = { ok: true; displayName: string; projectId: string } | { ok: false; reason: PresenceRefusal };

/**
 * May the person the claims name still be present in this item's room? A
 * refusal is an answer, not an error; a database failure throws, and the server
 * asks the client to try again.
 */
export async function authorizeItemPresence(claims: PresenceTokenClaims): Promise<PresenceAuthorization> {
    if (!(await sessionIsLive(claims))) return { ok: false, reason: 'SESSION' };
    const ctx = await resolveInitiatorContext({ tenantId: claims.tenantId, userId: claims.userId, requestId: `pm-presence-${claims.workItemId}` });
    if (!ctx) return { ok: false, reason: 'MEMBERSHIP' };
    if (!(ctx.heldModules ?? []).includes('PM')) return { ok: false, reason: 'MODULE' };
    if (!mayReadWorkItems(ctx)) return { ok: false, reason: 'MEMBERSHIP' };
    try {
        return await runInPmReadContext(ctx, async (db): Promise<PresenceAuthorization> => {
            const item = await loadVisibleItem(db, ctx, await visibleProjects(ctx, db), claims.workItemId);
            const contacts = await PmMemberRepository.contactsOf(db, ctx, [claims.userId]);
            return { ok: true, displayName: contacts.get(claims.userId)?.name ?? '', projectId: item.projectId };
        });
    } catch (err) {
        // A deleted or invisible item (or one in an invisible project) reads as absent.
        if (err instanceof AppError && err.status === 404) return { ok: false, reason: 'ITEM' };
        throw err;
    }
}
