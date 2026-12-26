/**
 * The module's projects, as the Platform's own pages ask about them (Islestone
 * module 8.4c): the queue of what agents proposed, and the pages of their runs. Both
 * stand outside the module and are read by people who need no role in it, so a
 * private project has to be kept from them there too.
 *
 * Nothing is decided here: who sees a private project is the one policy's
 * (`policies/pm/project-visibility.ts`). The Platform hears ids of projects, never a
 * name, and reads no table of the module.
 */
import { unseenProjects, visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { WorkItemRepository } from '@/app-layer/repositories/pm/WorkItemRepository';
import { proposalSubject } from '@/lib/modules/pm/agent-proposals';
import type { ModuleRecordScopes } from '@/lib/modules/record-scope-types';

export const pmRecordScopes: ModuleRecordScopes = {
    hiddenFrom: async (db, ctx) => unseenProjects(ctx, db, await visibleProjects(ctx, db)),
    async placeOf(db, ctx, stored) {
        const subject = proposalSubject(stored);
        // An item that would be made names the one it would stand beneath, whose title goes where that goes.
        const itemId = 'projectId' in subject ? subject.parentId : subject.workItemId;
        if (itemId) return { recordId: itemId, moduleScopeId: await WorkItemRepository.projectIdHeld(db, ctx, itemId) };
        // Beneath none, and a plan: about their project alone, and a project does not move.
        return { recordId: null, moduleScopeId: ('projectId' in subject && subject.projectId) || null };
    },
};
