/**
 * Collaboration on a PM page's body (Islestone module A25; Islestone's
 * `src/app-layer/usecases/page-collaboration.ts`, sub-phase 4.1b, same
 * licensor; its ADR 0005 §6 and ADR 0015 §2 and §9, owner decisions 345, 346
 * and 357 to 363).
 *
 *   - `mintCollaborationToken`: the token route's usecase. A person who may
 *     read the page gets a 60-second token naming their sign-in session and
 *     its version, the page and the access level: `write` when they hold
 *     `pm_pages.edit` and the page's tree takes writes (not an archived
 *     project's), else `read`. A page they cannot read is a 404.
 *   - `authorizeCollaboration`: what the collaboration server asks on every
 *     authentication, every token refresh and every change notice. It re-reads
 *     the session (live, its version current), the workspace's hold of PM,
 *     the membership (ACTIVE in a live workspace, holding `pm_pages.view`)
 *     and the page (live, in a tree the person may read), and answers the
 *     access the person has NOW, never more than the token's.
 *   - `getStoredPageContent`: the stored projection, for a reader whose
 *     browser cannot reach the collaboration server; a canvas's is its shapes'
 *     texts as a list (A29a).
 *   - `authorizeServerWrite` and `loadPageVersionForRestore` (A27a): what the
 *     server's private port asks before a person's save or restore.
 *   - `loadPageContentState`: the stored state, as the workspace's system user.
 *     Writing it back is `storePageContent` (`page-content-store.ts`) for a text
 *     page and `storeCanvasContent` (`canvas-content-store.ts`) for a canvas.
 *
 * A refusal in `authorizeCollaboration` writes no `AUTHZ_DENIED` entry: it is
 * asked again every 45 seconds of every open page, and what took the access
 * away has its own entry. The token route's refusals are audited like every
 * other route's.
 */
import type { PageKind } from '@prisma/client';

import { buildTenantSystemJobContext, resolveInitiatorContext } from '@/app-layer/context-system';
import { assertCanReadPages, mayEditPages, mayReadPages } from '@/app-layer/policies/pm/page';
import { visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { PageContentRepository } from '@/app-layer/repositories/pm/PageContentRepository';
import { PageVersionRepository } from '@/app-layer/repositories/pm/PageVersionRepository';
import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import type { RequestContext } from '@/app-layer/types';
import { AppError, forbidden, notFound, UnauthorizedError } from '@/lib/errors/types';
import {
    COLLAB_TOKEN_REFRESH_MS,
    COLLAB_TOKEN_TTL_MS,
    issueCollabToken,
    pageDocumentName,
    type CollabAccess,
    type CollabTokenClaims,
} from '@/lib/pm/collab/token';
import { canvasKindOf, type CanvasKind } from '@/lib/pm/canvas/kind';
import { storedDocumentOf } from '@/lib/pm/canvas/text-document';
import { runInPmReadContext } from '@/lib/pm/db-context';
import type { CollaborationToken, PageScope, StoredPageContentData } from '@/lib/pm/pages/types';
import { sessionIsLive } from '@/lib/security/session-liveness';

import { loadReadablePage } from './page';

const isArchived = (scope: PageScope): boolean => scope.kind === 'project' && scope.archived;

/** Does the person's context hold PM now? Its keys are all off where the workspace does not, and this says so by name. */
const holdsPm = (ctx: RequestContext): boolean => (ctx.heldModules ?? []).includes('PM');

/**
 * Mint a collaboration token for a page the caller may read. `session` is the
 * sign-in session the request's JWT names; without one there is nothing to
 * bind, so the mint is refused (401). An API key or an agent is refused: a
 * person opens a page in the editor.
 */
export async function mintCollaborationToken(
    ctx: RequestContext,
    pageId: string,
    session: { userSessionId: string; sessionVersion: number } | null,
): Promise<CollaborationToken> {
    await assertCanReadPages(ctx, pageId);
    if (ctx.apiKeyId || ctx.agentId) {
        throw forbidden('A page is opened in the editor by a signed-in person, not by an API key or an agent.', { reason: 'NOT_A_PERSON' });
    }
    if (!session) throw new UnauthorizedError('Sign in again to open this page in the editor.');
    const access = await runInPmReadContext(ctx, async (db): Promise<CollabAccess> => {
        const { scope } = await loadReadablePage(db, ctx, await visibleProjects(ctx, db), pageId);
        return mayEditPages(ctx) && !isArchived(scope) ? 'write' : 'read';
    });
    const token = issueCollabToken({
        tenantId: ctx.tenantId,
        pageId,
        userId: ctx.userId,
        userSessionId: session.userSessionId,
        sessionVersion: session.sessionVersion,
        access,
    });
    return {
        token,
        documentName: pageDocumentName(ctx.tenantId, pageId),
        access,
        expiresInMs: COLLAB_TOKEN_TTL_MS,
        refreshInMs: COLLAB_TOKEN_REFRESH_MS,
    };
}

/**
 * A page's stored content for a reader: the validated projection, never the
 * Yjs state. `null` while nothing was ever stored. It is at most as old as the
 * last store.
 */
export async function getStoredPageContent(ctx: RequestContext, pageId: string): Promise<StoredPageContentData> {
    await assertCanReadPages(ctx, pageId);
    return runInPmReadContext(ctx, async (db) => {
        const { page } = await loadReadablePage(db, ctx, await visibleProjects(ctx, db), pageId);
        const row = await PageContentRepository.readProjection(db, ctx, page.id);
        return {
            content: storedDocumentOf(page.kind, row?.contentJson ?? null),
            contentUpdatedAt: page.contentUpdatedAt?.toISOString() ?? null,
        };
    });
}

export type CollaborationRefusal = 'SESSION' | 'MODULE' | 'MEMBERSHIP' | 'PAGE';
export type CollaborationAuthorization =
    | { ok: true; access: CollabAccess; displayName: string }
    | { ok: false; reason: CollaborationRefusal };

/**
 * May the person the claims name still hold a connection to this page, and
 * with which access? Never more than the claims' access. A refusal is an
 * answer, not an error: the server closes the connection with a generic
 * reason. A database failure throws, and the server refuses on it too.
 */
export async function authorizeCollaboration(claims: CollabTokenClaims): Promise<CollaborationAuthorization> {
    if (!(await sessionIsLive(claims))) return { ok: false, reason: 'SESSION' };
    const ctx = await resolveInitiatorContext({ tenantId: claims.tenantId, userId: claims.userId, requestId: `pm-collab-${claims.pageId}` });
    if (!ctx) return { ok: false, reason: 'MEMBERSHIP' };
    if (!holdsPm(ctx)) return { ok: false, reason: 'MODULE' };
    if (!mayReadPages(ctx)) return { ok: false, reason: 'MEMBERSHIP' };
    try {
        return await runInPmReadContext(ctx, async (db): Promise<CollaborationAuthorization> => {
            const { scope } = await loadReadablePage(db, ctx, await visibleProjects(ctx, db), claims.pageId);
            const writable = claims.access === 'write' && mayEditPages(ctx) && !isArchived(scope);
            // The name carets show is read here, from the person's id, never
            // taken from what a client puts in its awareness state.
            return { ok: true, access: writable ? 'write' : 'read', displayName: (await PmMemberRepository.contactsOf(db, ctx, [claims.userId])).get(claims.userId)?.name ?? '' };
        });
    } catch (err) {
        // A deleted or invisible page (or one in an invisible project) reads as absent.
        if (err instanceof AppError && err.status === 404) return { ok: false, reason: 'PAGE' };
        throw err;
    }
}

/**
 * May this person change the page's content through the server-side write path
 * (Islestone's decision 361: a version's save and restore, A27a)? They must be
 * an ACTIVE member of a workspace holding PM, hold `pm_pages.edit`, and the
 * page must be live in a tree they may write. Their context and the page's
 * kind (a text change is never applied to a canvas, nor a canvas's operations
 * to a text page) with a canvas's own (A34d: what its operations and restores
 * are checked against), or `null`: a refusal, never a fallback to the system user.
 */
export async function authorizeServerWrite(input: { tenantId: string; userId: string; pageId: string }): Promise<{ ctx: RequestContext; kind: PageKind; canvasKind: CanvasKind } | null> {
    const ctx = await resolveInitiatorContext({ tenantId: input.tenantId, userId: input.userId, requestId: `pm-collab-apply-${input.pageId}` });
    if (!ctx || !holdsPm(ctx) || !mayEditPages(ctx)) return null;
    try {
        return await runInPmReadContext(ctx, async (db) => {
            const { page, scope } = await loadReadablePage(db, ctx, await visibleProjects(ctx, db), input.pageId);
            return isArchived(scope) ? null : { ctx, kind: page.kind, canvasKind: canvasKindOf(page.canvasKind) };
        });
    } catch (err) {
        if (err instanceof AppError && err.status === 404) return null;
        throw err;
    }
}

/** The version a restore puts back, read as the person restoring; `null` when the page holds no such version. */
export function loadPageVersionForRestore(ctx: RequestContext, pageId: string, versionId: string): Promise<{ id: string; number: number; contentJson: string; yjsState: string | null } | null> {
    return runInPmReadContext(ctx, (db) => PageVersionRepository.getForRestore(db, ctx, pageId, versionId));
}

/** The stored Yjs state of a page, decoded from base64 (`null` while it was never stored), and the page's kind. */
export async function loadPageContentState(tenantId: string, pageId: string): Promise<{ state: Uint8Array | null; stateBytes: number; kind: PageKind }> {
    const ctx = await buildTenantSystemJobContext({ tenantId, job: 'pm-collab-load' });
    const row = await runInPmReadContext(ctx, (db) => PageContentRepository.read(db, ctx, pageId));
    // A page that is gone, or a workspace that no longer holds PM: never an
    // empty document, which the next store would write over what is there.
    if (!row) throw notFound('Page not found', { reason: 'PAGE_NOT_FOUND' });
    if (!row.yjsState) return { state: null, stateBytes: 0, kind: row.kind };
    return { state: new Uint8Array(Buffer.from(row.yjsState, 'base64')), stateBytes: row.stateBytes, kind: row.kind };
}
