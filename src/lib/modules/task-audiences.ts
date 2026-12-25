/**
 * The groups a module task can be shown to (Inflect Business P22; owner
 * decision 2026-12-22: everybody who manages employment sees the steps of a
 * hire or a leaver).
 *
 * A module task is read by everybody who may read the module's tasks, by one
 * named person (`Task.visibleToUserId`), or by an AUDIENCE: a code from this
 * closed list, on `Task.visibleToAudience`. `runInTenantContext` binds the
 * audiences a request belongs to as `app.task_audiences`, and the RESTRICTIVE
 * row policy `task_audience` hides every other one's tasks. The CHECK
 * `Task_visible_to_audience_known` holds the same list, so a new audience is a
 * migration and an arm here.
 *
 * Membership is decided from the permissions the request already carries,
 * which are the person's own, read fresh and masked by the modules the
 * workspace holds. An API key and an agent belong to none. A job acting as a
 * named member belongs to that member's: the reminder pass reads a task as
 * the person it is about to tell.
 */

export const TASK_AUDIENCES = ['ERP_HR', 'ERP_HR_RESTRICTED'] as const;
export type TaskAudience = (typeof TASK_AUDIENCES)[number];

/** The part of a request context an audience is decided from. */
export interface TaskAudienceSubject {
    userId?: string | null;
    apiKeyId?: string | null;
    agentId?: string | null;
    heldModules?: readonly string[] | null;
    appPermissions?: object | null;
}

function holdsKey(subject: TaskAudienceSubject, domain: string, key: string): boolean {
    const keys = (subject.appPermissions as Record<string, unknown> | null | undefined)?.[domain];
    return keys !== null && typeof keys === 'object' && (keys as Record<string, unknown>)[key] === true;
}

/** The audiences this request belongs to; none for a key, an agent or nobody. */
export function taskAudiencesOf(subject: TaskAudienceSubject): TaskAudience[] {
    if (!subject.userId || subject.apiKeyId || subject.agentId) return [];
    if (!(subject.heldModules ?? []).includes('ERP') || !holdsKey(subject, 'erp_hr', 'manage')) return [];
    return holdsKey(subject, 'erp', 'payroll_view') ? ['ERP_HR', 'ERP_HR_RESTRICTED'] : ['ERP_HR'];
}

/** The `app.task_audiences` value: the codes in the list's own order, comma-separated. */
export function taskAudiencesSetting(audiences: readonly TaskAudience[]): string {
    return TASK_AUDIENCES.filter((a) => audiences.includes(a)).join(',');
}
