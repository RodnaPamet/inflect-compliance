/**
 * Writing the versions a store planned (Islestone module A27a, A30b;
 * Islestone's `writePlannedVersions` in
 * `src/app-layer/usecases/page-collaboration.ts`, sub-phases 4.1e and 4.2d,
 * same licensor; its owner decisions 348, 349, 361 and 395).
 *
 * The two store paths share it: a text page's (`page-content-store.ts`) and a
 * canvas's (`canvas-content-store.ts`), each in its own transaction, under the
 * content row's lock, with the plan `planPageVersions` made. It is a file of
 * its own because the text page's loads the editor's schema, which a canvas has
 * no use for. A text page's version keeps its validated content; a canvas's
 * also keeps the Yjs state that content was projected from (`stateFrom`).
 *
 * A saved and a before-restore version is audited as the person who asked
 * (`PAGE_VERSION_SAVED`, `PAGE_VERSION_RESTORED`: ids and numbers, never a name
 * or text); one who no longer resolves is named by id in the system user's
 * entry, never made the actor. Nothing else calls this
 * (`tests/guards/pm-page-version-write-seam.test.ts`).
 */
import { resolveMemberContext } from '@/app-layer/context-system';
import type { PageVersionPlan, PageVersionRequest, PlannedPageVersion } from '@/app-layer/domain/pm/page-version';
import { logEvent } from '@/app-layer/events/audit';
import type { LockedPageContent } from '@/app-layer/repositories/pm/PageContentRepository';
import { PageVersionRepository } from '@/app-layer/repositories/pm/PageVersionRepository';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import type { PageVersionOrigin } from '@/lib/pm/pages/versions';

export interface StoredPageVersion {
    id: string;
    number: number;
    origin: PageVersionOrigin;
    /** The index in the store's requests this version answers. */
    request?: number;
}

/** The people who asked for a version since the last store, as they resolve now. */
export async function resolveRequesters(tenantId: string, pageId: string, requests: readonly PageVersionRequest[]): Promise<Map<string, RequestContext | null>> {
    const requesters = new Map<string, RequestContext | null>();
    for (const userId of new Set(requests.map((r) => r.actorUserId))) {
        // guardrail-allow: n+1 — one resolve per person who asked for a version since the last store.
        requesters.set(userId, await resolveMemberContext({ tenantId, userId, job: 'pm-collab-store', discriminator: pageId }));
    }
    return requesters;
}

/** Write the versions a store planned, and audit the ones a person asked for. */
export async function writePlannedVersions(
    db: PrismaTx,
    sys: RequestContext,
    input: {
        pageId: string;
        plan: PageVersionPlan;
        requests: readonly PageVersionRequest[];
        requesters: ReadonlyMap<string, RequestContext | null>;
        locked: LockedPageContent;
        /** The page's newest version's number. */
        after: number;
        /** The schema revision this store projected with. */
        revision: number;
        /** This store's state, base64, on a canvas; null on a text page, whose versions keep none. */
        newState: string | null;
    },
): Promise<StoredPageVersion[]> {
    const { plan, requests, requesters, locked } = input;
    const stateOf = ({ stateFrom, request }: PlannedPageVersion): string | null => {
        if (input.newState === null) return null;
        if (stateFrom === 'new') return input.newState;
        if (stateFrom === 'previous') return locked.state;
        const asked = request === undefined ? undefined : requests[request];
        return asked?.origin === 'BEFORE_RESTORE' ? (asked.beforeState ?? null) : null;
    };
    const rows = await PageVersionRepository.insert(
        db,
        sys,
        input.pageId,
        input.after,
        plan.versions.map((planned) => {
            const { request: _request, stateFrom: _stateFrom, ...version } = planned;
            return {
                ...version,
                yjsState: stateOf(planned),
                // What the previous store left keeps its own revision; everything else was projected now.
                schemaRevision: version.contentJson === locked.contentJson && locked.schemaRevision > 0 ? locked.schemaRevision : input.revision,
            };
        }),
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
