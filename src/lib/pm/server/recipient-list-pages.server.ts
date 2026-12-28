/**
 * What a PM project's recipient-lists page reads on the server (Islestone
 * module A12g2; Islestone's `recipient-list-pages.server.ts`, same licensor):
 * the request context (`getTenantCtx`, the gates the API asks), the project by
 * its key, and whether the viewer changes its lists (the predicate the
 * usecases assert; an archived project's are read-only). An unknown or
 * invisible project is a 404.
 */
import { getTenantCtx } from '@/app-layer/context';
import { recipientListAffordances } from '@/app-layer/policies/pm/recipient-list';
import { getPmWorkItemViewConfig } from '@/app-layer/usecases/pm/work-item-views';
import { notFound } from '@/lib/errors/types';

import { orNotFound } from './work-item-pages.server';

export async function projectRecipientListsPageContext(tenantSlug: string, keyPrefix: string): Promise<{ project: { id: string; name: string; isPrivate: boolean; archived: boolean }; canManage: boolean }> {
    return orNotFound(async () => {
        const ctx = await getTenantCtx({ tenantSlug });
        const found = (await getPmWorkItemViewConfig(ctx)).projects.find((p) => p.keyPrefix === keyPrefix.toUpperCase());
        if (!found) throw notFound('Project not found');
        const project = { id: found.id, name: found.name, isPrivate: found.isPrivate === true, archived: Boolean(found.archived) };
        return { project, canManage: recipientListAffordances(ctx).manageProjectLists && !project.archived };
    });
}
