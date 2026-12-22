/**
 * Storing a PM page's body (Islestone module A25, A26a; Islestone's
 * `storePageContent` in `src/app-layer/usecases/page-collaboration.ts`,
 * sub-phases 4.1b and 4.1c, same licensor; its ADR 0005 §6, owner decisions 353,
 * 354 and 357 to 363):
 * the one writer of `PageContent`, as the workspace's system user.
 *
 * A store writes the state (base64, encrypted by the manifest), its size and,
 * when the state projects over the shared schema, `contentJson` and
 * `plainText` at `PAGE_SCHEMA_REVISION`; a state that does not project keeps
 * the stored projections. The same transaction brings what the page names to
 * what the validated content names: the work items behind "Mentioned in pages"
 * (`PageItemMention`), and the person mentions, each new one as the write of
 * whoever typed it (`recordPageMentionsInTx`). A content that did not project
 * leaves both as they were, and a deleted page keeps them for a restore. Then
 * one `PAGE_EDITED` entry per person the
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
import type { RequestContext } from '@/app-layer/types';
import { logEvent } from '@/app-layer/events/audit';
import { PageContentRepository } from '@/app-layer/repositories/pm/PageContentRepository';
import { PageItemMentionRepository } from '@/app-layer/repositories/pm/PageItemMentionRepository';
import { PageRepository } from '@/app-layer/repositories/pm/PageRepository';
import { runInPmContext } from '@/lib/pm/db-context';
import { pageReferences, projectState, type ProjectionDrops } from '@/lib/pm/pages/projection';
import { PAGE_SCHEMA_REVISION } from '@/lib/pm/pages/schema';

import { recordPageMentionsInTx, type PageMentionInput } from './page-mention';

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
    /** The page's person mentions as the server attributed them; absent: left as stored. */
    mentions?: PageMentionInput;
    now?: Date;
}): Promise<StoreOutcome> {
    const projection = projectState(input.state);
    const references = projection.ok ? pageReferences(projection.contentJson) : null;
    const sys = await buildTenantSystemJobContext({ tenantId: input.tenantId, job: 'pm-collab-store', discriminator: input.pageId });
    const editors = await Promise.all(
        [...new Set(input.auditFor)].map(async (userId) => ({
            userId,
            ctx: await resolveMemberContext({ tenantId: input.tenantId, userId, job: 'pm-collab-store', discriminator: input.pageId }),
        })),
    );
    const authors = new Map<string, RequestContext | null>();
    for (const userId of new Set(references ? input.mentions?.added.map((a) => a.authorUserId) : [])) {
        // guardrail-allow: n+1 — one resolve per person who typed a mention since the last store.
        authors.set(userId, await resolveMemberContext({ tenantId: input.tenantId, userId, job: 'pm-collab-store', discriminator: input.pageId }));
    }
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
        const page = references ? await PageRepository.getAny(db, sys, input.pageId) : null;
        if (references && page && !page.deletedAt) {
            await PageItemMentionRepository.replaceForPage(db, sys, page.id, references.workItems);
            if (input.mentions) {
                // Only the people the validated content names: a node the schema dropped mentions nobody.
                const people = new Set(references.people);
                await recordPageMentionsInTx(
                    db,
                    sys,
                    page,
                    { named: input.mentions.named.filter((id) => people.has(id)), added: input.mentions.added.filter((a) => people.has(a.userId)) },
                    authors,
                );
            }
        }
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
