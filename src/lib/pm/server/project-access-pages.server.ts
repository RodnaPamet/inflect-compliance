/**
 * What the page of a project's people reads on the server (Islestone module 8.4d): the
 * request context (`getTenantCtx`, the gates the API asks), the project by its key among
 * those the reader sees, archived ones too, who sees it, and its guests (8.4g). A project
 * the reader does not see is a 404, as one that does not exist.
 */
import { getTenantCtx } from '@/app-layer/context';
import { seesEveryPrivateProject } from '@/app-layer/policies/pm/project-visibility';
import { getProjectAccess } from '@/app-layer/usecases/pm/project-access';
import { getProjectGuests } from '@/app-layer/usecases/pm/project-guests';
import { getPmWorkItemViewConfig } from '@/app-layer/usecases/pm/work-item-views';
import { notFound } from '@/lib/errors/types';
import { moduleRoleOf } from '@/lib/permissions';
import { isPmGuestsOpen } from '@/lib/pm/guests/switch';
import type { ProjectGuestsData } from '@/lib/pm/guests/types';
import type { ProjectAccessData } from '@/lib/pm/projects/access';

import { orNotFound } from './work-item-pages.server';

export async function projectPeoplePageContext(tenantSlug: string, keyPrefix: string): Promise<{ project: { id: string; name: string; keyPrefix: string }; access: ProjectAccessData; guests: ProjectGuestsData | null; guestsOpen: boolean; isOwner: boolean }> {
    return orNotFound(async () => {
        const ctx = await getTenantCtx({ tenantSlug });
        const found = (await getPmWorkItemViewConfig(ctx)).projects.find((p) => p.keyPrefix === keyPrefix.toUpperCase());
        if (!found) throw notFound('Project not found');
        const guests = await getProjectGuests(ctx, found.id);
        const guestsOpen = isPmGuestsOpen();
        return {
            project: { id: found.id, name: found.name, keyPrefix: found.keyPrefix },
            access: await getProjectAccess(ctx, found.id),
            guests: guestsOpen || guests.guests.length > 0 ? guests : null,
            guestsOpen,
            isOwner: seesEveryPrivateProject(moduleRoleOf(ctx, 'PM')),
        };
    });
}
