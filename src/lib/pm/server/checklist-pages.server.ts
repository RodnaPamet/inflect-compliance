/**
 * What the PM checklist pages read on the server (Islestone module A33c; Islestone's
 * `checklist-pages.server.ts`, same licensor): the request context (`getTenantCtx`, the
 * gates the API asks), whether the viewer reads checklists at all (a 404 otherwise, as
 * every refused page), the writes the page offers (the predicates the usecases assert),
 * the visible projects, and for the editor the checklist itself and the failure item
 * types it may name. Nothing here is decided in a component.
 */
import { getTenantCtx } from '@/app-layer/context';
import { checklistAffordances, mayManageChecklistsOf, mayReadChecklists } from '@/app-layer/policies/pm/checklist';
import type { RequestContext } from '@/app-layer/types';
import { getChecklist, listChecklistProjects, type ChecklistProjectRef } from '@/app-layer/usecases/pm/checklist';
import { getChecklistRecord } from '@/app-layer/usecases/pm/checklist-record';
import { holdsPmKey } from '@/app-layer/usecases/pm/policy';
import { getPmWorkItemViewConfig, workItemAffordances } from '@/app-layer/usecases/pm/work-item-views';
import { listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { isAppError, notFound } from '@/lib/errors/types';
import type { ChecklistRecordData } from '@/lib/pm/checklists/record-types';
import type { ChecklistAffordances, ChecklistData } from '@/lib/pm/checklists/types';
import { isPmFilesOpen } from '@/lib/pm/files/config';
import type { WorkItemAffordances, WorkItemViewConfig } from '@/lib/pm/work-items/types';

import { orNotFound } from './work-item-pages.server';

/** A failure item type the editor offers. */
export interface ChecklistTypeOption {
    id: string;
    name: string;
}

async function readerContext(tenantSlug: string): Promise<RequestContext> {
    const ctx = await getTenantCtx({ tenantSlug });
    if (!mayReadChecklists(ctx)) throw notFound('Page not found');
    return ctx;
}

/** `read`, or `fallback` for a viewer who may not. */
async function orRefused<T>(read: () => Promise<T>, fallback: T): Promise<T> {
    try {
        return await read();
    } catch (err) {
        if (isAppError(err) && err.status === 403) return fallback;
        throw err;
    }
}

/** The live types a check's failure item may take; none for a viewer who may not read the configuration. */
const typeOptions = (ctx: RequestContext): Promise<ChecklistTypeOption[]> => orRefused(async () => (await listWorkItemTypes(ctx)).map((t) => ({ id: t.id, name: t.name })), []);

/** The page's project by its key; an unknown or invisible one is a 404. */
async function projectOf(ctx: RequestContext, keyPrefix: string): Promise<ChecklistProjectRef> {
    const project = (await listChecklistProjects(ctx)).find((p) => p.keyPrefix === keyPrefix.toUpperCase());
    if (!project) throw notFound('Project not found');
    return project;
}

/** The Checklists page: the viewer's affordances and the visible projects (the scope column). */
export function checklistsPageContext(tenantSlug: string): Promise<{ affordances: ChecklistAffordances; projects: ChecklistProjectRef[] }> {
    return orNotFound(async () => {
        const ctx = await readerContext(tenantSlug);
        return { affordances: checklistAffordances(ctx), projects: await listChecklistProjects(ctx) };
    });
}

/** A project's checklists page: the project, and whether the viewer may change its checklists. */
export function projectChecklistsPageContext(tenantSlug: string, keyPrefix: string): Promise<{ project: ChecklistProjectRef; canManage: boolean }> {
    return orNotFound(async () => {
        const ctx = await readerContext(tenantSlug);
        const project = await projectOf(ctx, keyPrefix);
        return { project, canManage: mayManageChecklistsOf(ctx, project.id) && !project.archived };
    });
}

export interface ChecklistEditorContext {
    /** `null` for a new checklist. */
    checklist: ChecklistData | null;
    /** The project a project checklist belongs to; `null` for a workspace checklist. */
    project: ChecklistProjectRef | null;
    canManage: boolean;
    /** Whether this deployment attaches files (`PM_FILES`): a check may ask for evidence. */
    files: boolean;
    types: ChecklistTypeOption[];
}

/** The editor of one checklist (either scope): read by everyone who reads checklists, written per its scope. */
export function checklistEditorContext(tenantSlug: string, checklistId: string): Promise<ChecklistEditorContext> {
    return orNotFound(async () => {
        const ctx = await readerContext(tenantSlug);
        const checklist = await getChecklist(ctx, checklistId);
        const project = checklist.projectId ? ((await listChecklistProjects(ctx)).find((p) => p.id === checklist.projectId) ?? null) : null;
        if (checklist.projectId && !project) throw notFound('Project not found');
        const canManage = mayManageChecklistsOf(ctx, checklist.projectId) && !(project?.archived ?? false);
        return { checklist, project, canManage, files: isPmFilesOpen(), types: await typeOptions(ctx) };
    });
}

/** A new checklist's editor: the workspace's (`keyPrefix` null) or a project's; a 404 for a viewer who may not create it. */
export function newChecklistContext(tenantSlug: string, keyPrefix: string | null): Promise<ChecklistEditorContext> {
    return orNotFound(async () => {
        const ctx = await readerContext(tenantSlug);
        const project = keyPrefix === null ? null : await projectOf(ctx, keyPrefix);
        if (project?.archived || !mayManageChecklistsOf(ctx, project?.id ?? null)) throw notFound('Page not found');
        return { checklist: null, project, canManage: true, files: isPmFilesOpen(), types: await typeOptions(ctx) };
    });
}

/** The Records tab: every visible project's records, and whether the viewer may start one (`pm_checklists.record`). */
export function recordsPageContext(tenantSlug: string): Promise<{ projects: ChecklistProjectRef[]; canStart: boolean }> {
    return orNotFound(async () => {
        const ctx = await readerContext(tenantSlug);
        return { projects: await listChecklistProjects(ctx), canStart: checklistAffordances(ctx).record };
    });
}

/** A project's Records tab: nothing is started in an archived project. */
export function projectChecklistRecordsPageContext(tenantSlug: string, keyPrefix: string): Promise<{ project: ChecklistProjectRef; canStart: boolean }> {
    return orNotFound(async () => {
        const ctx = await readerContext(tenantSlug);
        const project = await projectOf(ctx, keyPrefix);
        return { project, canStart: checklistAffordances(ctx).record && !project.archived };
    });
}

/**
 * One record's page: the record with its viewer's affordances (decided by its own read),
 * and the work-item view configuration of its project for the failure item's dialog, read
 * only for a viewer who reads work items.
 */
export function recordPageContext(tenantSlug: string, recordId: string): Promise<{ record: ChecklistRecordData; config: WorkItemViewConfig | null; workItemAffordances: WorkItemAffordances }> {
    return orNotFound(async () => {
        const ctx = await readerContext(tenantSlug);
        const record = await getChecklistRecord(ctx, recordId);
        const config = holdsPmKey(ctx, 'pm_work_items', 'view') ? await orRefused(() => getPmWorkItemViewConfig(ctx, { projectKeyPrefix: record.project.keyPrefix }), null) : null;
        return { record, config, workItemAffordances: workItemAffordances(ctx) };
    });
}
