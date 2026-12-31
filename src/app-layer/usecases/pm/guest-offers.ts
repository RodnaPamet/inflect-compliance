/**
 * What a guest's page offers them to do (Islestone module 8.4g).
 *
 * A guest's request holds the keys of the level IT asks (`pmGuestPermissions`), and a
 * page and a read ask to read. So what is offered beside what is read cannot be asked of
 * the request, as it is for everybody else: it is asked of the guest's level in the
 * project the thing stands in. This answers with the caller's context holding the keys
 * of that level, FOR A PREDICATE ALONE (`may…`): no read and no write takes it, and the
 * write that follows is judged by its own request, as always.
 *
 * On a page of several projects it is what every one of them gives (`workItemAffordances`),
 * so nothing is offered on a row whose project refuses it.
 */
import { ProjectAccessRepository } from '@/app-layer/repositories/pm/ProjectAccessRepository';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { pmGuestPermissions, type PmGuestLevel } from '@/lib/modules/pm/contract/guest-routes';

/** The caller's context as a predicate may read it in a project of this level. */
export const withKeysOf = (ctx: RequestContext, level: PmGuestLevel): RequestContext => ({ ...ctx, appPermissions: { ...ctx.appPermissions, ...pmGuestPermissions({ needs: level }) } });

/** What is offered in this project: anybody but a guest is offered what their request may do. */
export async function offeredIn(db: PrismaTx, ctx: RequestContext, projectId: string): Promise<RequestContext> {
    if (!ctx.projectGuest) return ctx;
    const level = (await ProjectAccessRepository.levelsOf(db, ctx, ctx.userId)).get(projectId);
    return level ? withKeysOf(ctx, level) : ctx;
}
