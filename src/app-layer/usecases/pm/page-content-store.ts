/**
 * Storing a PM page's body (Islestone module A25; Islestone's
 * `storePageContent` in `src/app-layer/usecases/page-collaboration.ts`,
 * sub-phase 4.1b, same licensor; its ADR 0005 §6, owner decisions 357 to 363):
 * the one writer of `PageContent`, as the workspace's system user.
 *
 * A store writes the state (base64, encrypted by the manifest), its size and,
 * when the state projects over the shared schema, `contentJson` and
 * `plainText` at `PAGE_SCHEMA_REVISION`; a state that does not project keeps
 * the stored projections. Then one `PAGE_EDITED` entry per person the
 * server's ten-minute window says is due, written as that person when they
 * still resolve, else by the system user naming them by id; never what they
 * wrote.
 *
 * It is a file of its own because it loads the editor's schema. That is
 * Tiptap through `@tiptap/react`, a client module `next build` refuses in a
 * route's graph, even behind a dynamic import; so only the collaboration
 * server imports this file, and no route may
 * (`tests/guards/pm-page-content-write-seam.test.ts`).
 */
import { buildTenantSystemJobContext, resolveMemberContext } from '@/app-layer/context-system';
import { logEvent } from '@/app-layer/events/audit';
import { PageContentRepository } from '@/app-layer/repositories/pm/PageContentRepository';
import { runInPmContext } from '@/lib/pm/db-context';
import { projectState, type ProjectionDrops } from '@/lib/pm/pages/projection';
import { PAGE_SCHEMA_REVISION } from '@/lib/pm/pages/schema';

export interface StoreOutcome {
    /** False when the page was gone (purged), or the workspace no longer holds PM, and nothing was written. */
    stored: boolean;
    /** False when the state did not project and the stored projections were kept. */
    projected: boolean;
    drops: ProjectionDrops;
}

/**
 * The store path: write `state` and its projections, then the `PAGE_EDITED`
 * entries for the people in `auditFor`, in one transaction. The caller (the
 * collaboration server) has already refused a state past the cap.
 */
export async function storePageContent(input: {
    tenantId: string;
    pageId: string;
    state: Uint8Array;
    auditFor: readonly string[];
    now?: Date;
}): Promise<StoreOutcome> {
    const projection = projectState(input.state);
    const sys = await buildTenantSystemJobContext({ tenantId: input.tenantId, job: 'pm-collab-store', discriminator: input.pageId });
    const editors = await Promise.all(
        [...new Set(input.auditFor)].map(async (userId) => ({
            userId,
            ctx: await resolveMemberContext({ tenantId: input.tenantId, userId, job: 'pm-collab-store', discriminator: input.pageId }),
        })),
    );
    const stored = await runInPmContext(sys, async (db) => {
        const ok = await PageContentRepository.store(db, sys, input.pageId, {
            yjsState: Buffer.from(input.state).toString('base64'),
            stateBytes: input.state.byteLength,
            projections: projection.ok
                ? { contentJson: JSON.stringify(projection.contentJson), plainText: projection.plainText, schemaRevision: PAGE_SCHEMA_REVISION }
                : null,
            at: input.now ?? new Date(),
        });
        if (!ok) return false;
        for (const editor of editors) {
            await logEvent(db, editor.ctx ?? sys, {
                action: 'PAGE_EDITED',
                entityType: 'Page',
                entityId: input.pageId,
                details: 'Edited the page',
                detailsJson: { category: 'entity_lifecycle', entityName: 'Page', operation: 'updated', changedFields: ['content'] },
                // A contributor who no longer resolves is named by id in the
                // system user's entry, never made the actor.
                metadata: editor.ctx ? undefined : { editorUserId: editor.userId },
            });
        }
        return true;
    });
    return { stored, projected: projection.ok, drops: projection.drops };
}
