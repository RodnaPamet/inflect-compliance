/**
 * Who may take a workspace's project data away (Islestone module 8.3a): whoever
 * holds `pm.export`, as a signed-in person.
 *
 * Only the module's OWNER holds the key (`src/lib/modules/pm/contract/roles.ts`):
 * an export holds every project, and private projects are coming (8.4b; question 36
 * of the plan, on its recommended answer). An API key, an agent and a job never ask
 * for one or fetch one, whoever made them; the job that makes it asks this again for
 * the person who asked.
 */
import { isPersonContext } from '@/app-layer/request-context-kind';
import type { RequestContext } from '@/app-layer/types';
import { assertPm, holdsPmKey, refusePm } from '@/app-layer/usecases/pm/policy';

/** The module gate and `pm.export`, then a person; each refusal audited. */
export async function assertCanExportWorkspace(ctx: RequestContext, id = '-'): Promise<void> {
    await assertPm(ctx, ['pm', 'export'], 'WorkspaceExport', id);
    if (!isPersonContext(ctx)) await refusePm(ctx, 'WorkspaceExport', id, 'NOT_A_PERSON', 'An export is asked for and fetched by the signed-in person, never by an API key, an agent or a job.');
}

/** Whether somebody holds the key: what the settings page offers, and what the job asks of the person an export is made for, as it resolved them now. */
export const mayExportWorkspace = (ctx: Pick<RequestContext, 'appPermissions'>) => holdsPmKey(ctx, 'pm', 'export');
