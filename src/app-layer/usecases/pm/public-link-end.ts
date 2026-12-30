/**
 * THE END OF A PUBLIC LINK (Islestone module 8.4e): the one function every ending goes
 * through, whoever or whatever causes it. The row is deleted, so the address answers what
 * an address that never was answers, and nothing brings it back: a project taken out of
 * the archive, a page restored and a module that is granted again have no link until
 * somebody makes one.
 *
 * What the people of a workspace do is `public-link.ts`; what somebody who opens an
 * address gets is `public-link-read.ts`, which asks every one of these questions again,
 * so a door that this file was late to close was shut already.
 */
import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { logEvent } from '@/app-layer/events/audit';
import { PublicLinkRepository, type EndedLinks } from '@/app-layer/repositories/pm/PublicLinkRepository';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { runInPmContext } from '@/lib/pm/db-context';

import { withPmRowsVisible } from './pm-rows-visible';

/** Why links ended, as the audit log says it. */
export type PublicLinksEnded =
    | 'BY_HAND'
    | 'REPLACED'
    | 'PROJECT_PRIVATE'
    | 'PROJECT_ARCHIVED'
    | 'PROJECT_DELETED'
    | 'PAGE_DELETED'
    | 'PAGE_MOVED_INTO_PRIVATE_PROJECT'
    | 'SWITCHED_OFF'
    | 'MODULE_LOST'
    | 'MAKER_LEFT';

/**
 * End links in the caller's transaction, with one entry in the audit log that names each
 * by its id and what it showed by id, never by a name. Answers which ended.
 *
 * `{ projectId }` is a project's own link and those of its pages. Whoever makes a project
 * private calls it so, after writing the project's row: the row's lock is what a link
 * being made at the same moment waits for.
 */
export async function endPublicLinks(db: PrismaTx, ctx: RequestContext, of: EndedLinks, because: PublicLinksEnded = 'PROJECT_PRIVATE'): Promise<string[]> {
    const ended = await PublicLinkRepository.end(db, ctx, of);
    if (ended.length === 0) return [];
    await logEvent(db, ctx, {
        action: 'PUBLIC_LINKS_ENDED',
        entityType: 'PublicLink',
        entityId: ended.length === 1 ? ended[0]!.id : ctx.tenantId,
        details: `Ended ${ended.length} public link(s)`,
        detailsJson: { category: 'entity_lifecycle', entityName: 'PublicLink', operation: 'deleted', summary: 'PUBLIC_LINKS_ENDED' },
        metadata: { because, links: ended.map(({ id, projectId, pageId }) => ({ id, ...(projectId ? { projectId } : { pageId }) })) },
    });
    return ended.map((l) => l.id);
}

/**
 * A workspace that no longer holds the module has no public links: its addresses stopped
 * answering the moment it lost it, and this keeps them from coming back by themselves on
 * the day it holds it again.
 */
export async function endPublicLinksOfLostWorkspace(tenantId: string): Promise<number> {
    const ctx = await buildTenantSystemJobContext({ tenantId, job: 'pm-public-links-end' });
    return runInPmContext(ctx, async (db) => (await withPmRowsVisible(db, () => endPublicLinks(db, ctx, 'ALL', 'MODULE_LOST'))).length);
}
