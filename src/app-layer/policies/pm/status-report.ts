/**
 * Who may read, write and file a project's status reports (Islestone module
 * 7.4b), on keys the module has:
 *
 *   - **reading** asks what the project's Status page asks, since a report shows
 *     the same figures: `pm_analytics.view` and `pm_work_items.view`, and
 *     `pm_projects.view` for the project. The module's Viewers and up hold all
 *     three, a Guest none;
 *   - **writing**, from a definition to filing a report and correcting one, asks
 *     `pm_projects.edit` as well: whoever may edit the project files it. The
 *     owner's question 2 of phase 7 stands on its recommended answer HERE; another
 *     answer (the report's owner alone, say) changes {@link writesStatusReports}
 *     and {@link assertCanWriteStatusReports} and nothing else.
 *
 * Both are for the signed-in person alone. An API key, an agent, an automation or
 * a job is refused whatever keys it holds: a report tells what people wrote about
 * their project, and is filed in a person's name. The project's visibility is
 * asked by the usecases (`visibleProjects`).
 *
 * The schedule has one door of its own (7.4c), {@link assertScheduledDraft}: it
 * starts a draft for the person a definition names, with that person's own rights,
 * and opens nothing else.
 */
import { isPersonContext } from '@/app-layer/request-context-kind';
import type { RequestContext } from '@/app-layer/types';
import { assertPm, holdsPmKey, refusePm, type PmKey } from '@/app-layer/usecases/pm/policy';
import type { PmPermissionSet } from '@/lib/modules/pm/contract/roles';

export type StatusReportViewer = Pick<RequestContext, 'appPermissions'>;

const READ_KEYS: readonly PmKey[] = [
    ['pm_projects', 'view'],
    ['pm_work_items', 'view'],
    ['pm_analytics', 'view'],
];

/** Whether a module role with these keys reads status reports: whom a filed one may be sent to (7.4c). */
export const readsStatusReports = (p: PmPermissionSet) => p.pm_projects.view && p.pm_work_items.view && p.pm_analytics.view;
/** Whether it writes them: who may be named to. */
export const writesStatusReports = (p: PmPermissionSet) => readsStatusReports(p) && p.pm_projects.edit;

export const mayReadStatusReports = (ctx: StatusReportViewer) => READ_KEYS.every((key) => holdsPmKey(ctx, ...key));
export const mayWriteStatusReports = (ctx: StatusReportViewer) => ctx.appPermissions !== undefined && writesStatusReports(ctx.appPermissions);

export async function assertCanReadStatusReports(ctx: RequestContext, id = '-'): Promise<void> {
    // guardrail-allow: n+1 — three fixed keys; a held one costs no query.
    for (const key of READ_KEYS) await assertPm(ctx, key, 'StatusReport', id);
    if (!isPersonContext(ctx)) await refusePm(ctx, 'StatusReport', id, 'NOT_A_PERSON', 'Status reports are read and written by the signed-in person, never by an API key, an agent or a job.');
}

export async function assertCanWriteStatusReports(ctx: RequestContext, id = '-'): Promise<void> {
    await assertCanReadStatusReports(ctx, id);
    await assertPm(ctx, ['pm_projects', 'edit'], 'StatusReport', id);
}

/**
 * The schedule's door (7.4c): the job `pm-status-report-draft` with the rights of
 * the person a definition names to write its reports, who must write reports
 * themselves. It is asked by the scheduled draft alone
 * (`usecases/pm/status-report-schedule.ts`); every other act above refuses the same
 * context, since a job is no person.
 */
export async function assertScheduledDraft(ctx: RequestContext, id: string): Promise<void> {
    if (ctx.actorType !== 'JOB' || ctx.apiKeyId || ctx.agentId) await refusePm(ctx, 'StatusReport', id, 'NOT_THE_SCHEDULE', 'Only the schedule starts a draft this way.');
    // guardrail-allow: n+1 — four fixed keys; a held one costs no query.
    for (const key of [...READ_KEYS, ['pm_projects', 'edit'] as PmKey]) await assertPm(ctx, key, 'StatusReport', id);
}
