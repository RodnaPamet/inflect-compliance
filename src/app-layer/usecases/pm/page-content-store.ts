/**
 * Storing a PM page's body (Islestone module A25, A26a, A27a; Islestone's
 * `storePageContent` in `src/app-layer/usecases/page-collaboration.ts`,
 * sub-phases 4.1b, 4.1c and 4.1e, same licensor; its ADR 0005 §6, owner
 * decisions 348, 349, 353, 354 and 357 to 363):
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
 * It locks the content row first and writes the page's versions in the same
 * transaction (A27a, `planPageVersions`): the automatic ones by the quiet and
 * hourly rules, and the saved and before-restore ones the collaboration
 * server's private port asked for, each audited as the person who asked
 * (`PAGE_VERSION_SAVED`, `PAGE_VERSION_RESTORED`: ids and numbers, never a
 * name or text). A changed body's search vector is replaced in the same
 * transaction (A11d, `PageSearchVectorRepository`; its decision 347).
 *
 * It is a file of its own because it loads the editor's schema. That is
 * Tiptap through `@tiptap/react`, a client module `next build` refuses in a
 * route's graph, even behind a dynamic import; so only the collaboration
 * server imports this file, and no route may
 * (`tests/guards/pm-page-content-write-seam.test.ts`).
 */
import { buildTenantSystemJobContext, resolveMemberContext } from '@/app-layer/context-system';
import { planPageVersions, type PageVersionPlan, type PageVersionRequest } from '@/app-layer/domain/pm/page-version';
import type { RequestContext } from '@/app-layer/types';
import { logEvent } from '@/app-layer/events/audit';
import { PageContentRepository, type LockedPageContent } from '@/app-layer/repositories/pm/PageContentRepository';
import { PageItemMentionRepository } from '@/app-layer/repositories/pm/PageItemMentionRepository';
import { PageRepository } from '@/app-layer/repositories/pm/PageRepository';
import { PageSearchVectorRepository } from '@/app-layer/repositories/pm/PageSearchVectorRepository';
import { PageVersionRepository } from '@/app-layer/repositories/pm/PageVersionRepository';
import type { PrismaTx } from '@/lib/db-context';
import { runInPmContext } from '@/lib/pm/db-context';
import { pageReferences, projectState, type ProjectionDrops } from '@/lib/pm/pages/projection';
import { PAGE_SCHEMA_REVISION } from '@/lib/pm/pages/schema';
import type { PageVersionOrigin } from '@/lib/pm/pages/versions';

import { recordPageMentionsInTx, type PageMentionInput } from './page-mention';

export interface StoreOutcome {
    /** False when the page was gone (purged) or is a canvas, or the workspace no longer holds PM, and nothing was written. */
    stored: boolean;
    /** False when the state did not project and the stored projections were kept. */
    projected: boolean;
    drops: ProjectionDrops;
    /** The versions this store wrote (A27a); `request` is the index in `versionRequests` a version answers. */
    versions: StoredPageVersion[];
}

interface StoredPageVersion {
    id: string;
    number: number;
    origin: PageVersionOrigin;
    request?: number;
}

/** Write the versions a store planned, and audit the ones a person asked for. */
async function writePlannedVersions(
    db: PrismaTx,
    sys: RequestContext,
    input: {
        pageId: string;
        plan: PageVersionPlan;
        requests: readonly PageVersionRequest[];
        requesters: ReadonlyMap<string, RequestContext | null>;
        locked: LockedPageContent;
        after: number;
    },
): Promise<StoredPageVersion[]> {
    const { plan, requests, requesters, locked } = input;
    const rows = await PageVersionRepository.insert(
        db,
        sys,
        input.pageId,
        input.after,
        plan.versions.map(({ request: _request, ...version }) => ({
            ...version,
            // What the previous store left keeps its own revision; everything else was projected now.
            schemaRevision: version.contentJson === locked.contentJson && locked.schemaRevision > 0 ? locked.schemaRevision : PAGE_SCHEMA_REVISION,
        })),
    );
    const written = plan.versions.map((v, i): StoredPageVersion => ({ ...rows[i]!, origin: v.origin, ...(v.request !== undefined ? { request: v.request } : {}) }));
    for (const version of written) {
        if (version.request === undefined) continue;
        const request = requests[version.request]!;
        const actor = requesters.get(request.actorUserId) ?? null;
        // A person who no longer resolves is named by id in the system user's entry, never made the actor.
        const metadata = actor ? {} : { requestedByUserId: request.actorUserId };
        if (request.origin === 'SAVED') {
            await logEvent(db, actor ?? sys, {
                action: 'PAGE_VERSION_SAVED',
                entityType: 'Page',
                entityId: input.pageId,
                details: `Saved version ${version.number}`,
                detailsJson: { category: 'entity_lifecycle', entityName: 'PageVersion', operation: 'created', summary: 'PAGE_VERSION_SAVED' },
                metadata: { ...metadata, versionId: version.id, versionNumber: version.number, named: request.name !== null },
            });
        } else {
            await logEvent(db, actor ?? sys, {
                action: 'PAGE_VERSION_RESTORED',
                entityType: 'Page',
                entityId: input.pageId,
                details: `Restored version ${request.restored.number}`,
                detailsJson: { category: 'entity_lifecycle', entityName: 'Page', operation: 'updated', changedFields: ['content'] },
                metadata: {
                    ...metadata,
                    versionId: request.restored.id,
                    versionNumber: request.restored.number,
                    beforeRestoreVersionId: version.id,
                    beforeRestoreVersionNumber: version.number,
                },
            });
        }
    }
    return written;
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
    /** Who changed the document since the last store (A27a: a version's contributors). */
    contributors?: readonly string[];
    /** The versions people asked for through the private port (A27a). */
    versionRequests?: readonly PageVersionRequest[];
    /** False when the document is the last store's (a save): the page's `contentUpdatedAt` stays. */
    contentChanged?: boolean;
    now?: Date;
}): Promise<StoreOutcome> {
    const at = input.now ?? new Date();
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
    const requests = input.versionRequests ?? [];
    const requesters = new Map<string, RequestContext | null>();
    for (const userId of new Set(requests.map((r) => r.actorUserId))) {
        // guardrail-allow: n+1 — one resolve per person who asked for a version since the last store.
        requesters.set(userId, await resolveMemberContext({ tenantId: input.tenantId, userId, job: 'pm-collab-store', discriminator: input.pageId }));
    }
    const newContentJson = projection.ok ? JSON.stringify(projection.contentJson) : null;
    let versions: StoredPageVersion[] = [];
    const stored = await runInPmContext(sys, async (db) => {
        // The content row first: the versions are planned from what it holds.
        const locked = await PageContentRepository.lockForStore(db, sys, input.pageId);
        // A canvas is stored through its own schema (`canvas-content-store.ts`).
        if (!locked || locked.kind !== 'TEXT') return false;
        const newest = await PageVersionRepository.newest(db, sys, input.pageId);
        const plan = planPageVersions({
            now: at,
            prevStoreAt: locked.prevStoreAt,
            prevContentJson: locked.contentJson,
            newContentJson,
            editingSince: locked.editingSince,
            accumulated: locked.contributorIds,
            storeContributors: input.contributors ?? input.auditFor,
            newest,
            requests,
        });
        const ok = await PageContentRepository.store(db, sys, input.pageId, {
            yjsState: Buffer.from(input.state).toString('base64'),
            stateBytes: input.state.byteLength,
            projections:
                projection.ok && newContentJson !== null
                    ? { contentJson: newContentJson, plainText: projection.plainText, schemaRevision: PAGE_SCHEMA_REVISION }
                    : null,
            at,
            touchPage: input.contentChanged !== false,
            versioning: { editingSince: plan.editingSince, contributorIds: plan.contributorIds },
        });
        if (!ok) return false;
        // The body's search vector (A11d), from the validated projection and in this transaction. Only when the content
        // changed, so its time stays when a person last wrote the text; a state that does not project keeps it.
        if (projection.ok && newContentJson !== null && newContentJson !== locked.contentJson) {
            await PageSearchVectorRepository.replaceForSource(db, sys, { pageId: input.pageId, commentId: null }, projection.plainText);
        }
        versions = await writePlannedVersions(db, sys, { pageId: input.pageId, plan, requests, requesters, locked, after: newest?.number ?? 0 });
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
    return { stored, projected: projection.ok, drops: projection.drops, versions: stored ? versions : [] };
}
