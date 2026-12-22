/**
 * Storing a canvas's body (Islestone module A29a, A30a; Islestone's
 * `storeCanvasContent` in `src/app-layer/usecases/page-collaboration.ts`,
 * sub-phases 4.2b to 4.2d, same licensor; its ADR 0016 §3, owner decisions 387
 * to 389, 392 and 396):
 * the store path of a page of kind `CANVAS`, as the workspace's system user.
 * Only the collaboration server calls it, from its store hook
 * (`tests/guards/pm-page-content-write-seam.test.ts`).
 *
 * The document is projected over the canvas schema (`projectCanvasDoc`):
 * records the schema refuses are left out of the projection and counted; past a
 * cap (2,000 shapes, 4,000 bindings, 500 work item shapes) NOTHING is written and the outcome names
 * the cap, so the server can tell the editors and refuse later changes.
 * Otherwise one transaction locks the content row, checks that the page is a
 * canvas, and writes the state (base64, encrypted by the manifest),
 * `contentJson` (the validated records), `plainText` (each shape's text
 * sanitised, in reading order) at `CANVAS_SCHEMA_REVISION`, the page's
 * `contentUpdatedAt` when the document changed, and one `PAGE_EDITED` per person
 * the ten-minute window says is due, never what they wrote.
 *
 * The same transaction brings what the canvas names to its work item shapes'
 * items, behind "Mentioned in pages and canvases" (`PageItemMention`), and,
 * when the content changed, its text to page search. A canvas names no person.
 */
import * as Y from 'yjs';

import { buildTenantSystemJobContext, resolveMemberContext } from '@/app-layer/context-system';
import { logEvent } from '@/app-layer/events/audit';
import { PageContentRepository } from '@/app-layer/repositories/pm/PageContentRepository';
import { PageItemMentionRepository } from '@/app-layer/repositories/pm/PageItemMentionRepository';
import { PageRepository } from '@/app-layer/repositories/pm/PageRepository';
import { PageSearchVectorRepository } from '@/app-layer/repositories/pm/PageSearchVectorRepository';
import { projectCanvasDoc, type CanvasDrops, type CanvasOverCap, type CanvasProjection } from '@/lib/pm/canvas/projection';
import { CANVAS_SCHEMA_REVISION } from '@/lib/pm/canvas/schema';
import { runInPmContext } from '@/lib/pm/db-context';
import { sanitizePlainText } from '@/lib/security/sanitize';

export interface CanvasStoreOutcome {
    /** False when the page was gone or is no canvas, the workspace no longer holds PM, or the canvas is past a cap. */
    stored: boolean;
    drops: CanvasDrops;
    /** The cap the canvas is past: nothing was written. */
    over: CanvasOverCap | null;
}

function projectCanvasState(state: Uint8Array): CanvasProjection {
    const doc = new Y.Doc();
    try {
        Y.applyUpdate(doc, state);
        return projectCanvasDoc(doc);
    } finally {
        doc.destroy();
    }
}

export async function storeCanvasContent(input: {
    tenantId: string;
    pageId: string;
    state: Uint8Array;
    auditFor: readonly string[];
    /** False when the document is the last store's: the page's `contentUpdatedAt` stays. */
    contentChanged?: boolean;
    now?: Date;
}): Promise<CanvasStoreOutcome> {
    const { content, texts, workItemIds, drops, over } = projectCanvasState(input.state);
    if (over) return { stored: false, drops, over };
    const contentJson = JSON.stringify(content);
    const plainText = texts.map((text) => sanitizePlainText(text)).filter((text) => text !== '').join('\n');
    const sys = await buildTenantSystemJobContext({ tenantId: input.tenantId, job: 'pm-collab-store', discriminator: input.pageId });
    const editors = await Promise.all(
        [...new Set(input.auditFor)].map(async (userId) => ({
            userId,
            ctx: await resolveMemberContext({ tenantId: input.tenantId, userId, job: 'pm-collab-store', discriminator: input.pageId }),
        })),
    );
    const stored = await runInPmContext(sys, async (db) => {
        const locked = await PageContentRepository.lockForStore(db, sys, input.pageId);
        if (!locked || locked.kind !== 'CANVAS') return false;
        const ok = await PageContentRepository.store(db, sys, input.pageId, {
            yjsState: Buffer.from(input.state).toString('base64'),
            stateBytes: input.state.byteLength,
            projections: { contentJson, plainText, schemaRevision: CANVAS_SCHEMA_REVISION },
            at: input.now ?? new Date(),
            touchPage: input.contentChanged !== false,
            versioning: null,
        });
        if (!ok) return false;
        // The body's search vector (A11d), as a text page's store writes it: only when the content changed.
        if (contentJson !== locked.contentJson) await PageSearchVectorRepository.replaceForSource(db, sys, { pageId: input.pageId, commentId: null }, plainText);
        // A deleted page keeps what it names for a restore.
        const page = await PageRepository.getAny(db, sys, input.pageId);
        if (page && !page.deletedAt) await PageItemMentionRepository.replaceForPage(db, sys, page.id, workItemIds);
        for (const editor of editors) {
            await logEvent(db, editor.ctx ?? sys, {
                action: 'PAGE_EDITED',
                entityType: 'Page',
                entityId: input.pageId,
                details: 'Edited the canvas',
                detailsJson: { category: 'entity_lifecycle', entityName: 'Page', operation: 'updated', changedFields: ['content'] },
                // A contributor who no longer resolves is named by id in the
                // system user's entry, never made the actor.
                metadata: editor.ctx ? undefined : { editorUserId: editor.userId },
            });
        }
        return true;
    });
    return { stored, drops, over: null };
}
