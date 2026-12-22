/**
 * `V1_ROUTES`: the PM public API's one route table (Islestone module A37b;
 * Islestone's `src/lib/api/v1/routes.ts`, same licensor; its owner decision
 * 644). Three things read it: the OpenAPI builder (`scripts/openapi-pm-v1.ts`),
 * the guard that every file under `pm/v1` is a row and every row has its file
 * with the same scope and key (`tests/unit/pm/api-v1-routes.test.ts`), and the
 * matrix that drives each row with a key limited to one project
 * (`tests/integration/pm-api-v1.test.ts`).
 *
 * A row is a path in OpenAPI's form (`{workItemId}`), a method, the scope the
 * handler names in `withPmApiKey(<scope>, …)`, the key it names in
 * `requirePermission`, the response component, and the query parameters it
 * takes; a write adds its request body's component, its success status,
 * whether it reads `If-Match`, and (every POST) `Idempotency-Key`.
 */
import type { z } from 'zod';

import type { PmPermissionDomain } from '@/lib/modules/pm/contract/roles';

import type { V1Scope } from './context';
import * as S from './schemas';

export interface V1Route {
    path: string;
    method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
    scope: V1Scope;
    /** The module key the route asks by name (`requirePermission`). */
    permission: `${PmPermissionDomain}.${string}`;
    /** The OpenAPI operation id. */
    operationId: string;
    summary: string;
    tag: 'Workspace' | 'Projects' | 'Teams' | 'Work items';
    response: z.ZodType;
    query?: z.ZodObject;
    /** The list answers keyset pages. */
    paged?: boolean;
    /** A path parameter that takes a work item's id or its key. */
    idOrKey?: boolean;
    /** A write's request body. */
    request?: z.ZodType;
    /** A write's success status: 201 for a create, else 200. */
    status?: 200 | 201;
    /** The write takes the version it edited in `If-Match` (`required` for a title or description edit). */
    ifMatch?: 'optional' | 'per-field';
}

/** Every v1 POST takes an optional `Idempotency-Key` (Islestone's decision 643). */
export function isIdempotent(route: Pick<V1Route, 'method'>): boolean {
    return route.method === 'POST';
}

export const V1_ROUTES: readonly V1Route[] = [
    { path: '/workspace', method: 'GET', scope: 'any', permission: 'pm.view', operationId: 'getWorkspace', summary: 'The workspace, and the calling key\'s scopes, expiry and projects', tag: 'Workspace', response: S.Workspace },
    { path: '/members', method: 'GET', scope: 'pm:read', permission: 'pm_projects.view', operationId: 'listMembers', summary: 'The workspace\'s active members with their role', tag: 'Workspace', response: S.MemberList },
    { path: '/projects', method: 'GET', scope: 'pm:read', permission: 'pm_projects.view', operationId: 'listProjects', summary: 'The projects the key may see', tag: 'Projects', response: S.ProjectList, query: S.ProjectListQuery },
    { path: '/projects/{projectId}', method: 'GET', scope: 'pm:read', permission: 'pm_projects.view', operationId: 'getProject', summary: 'One project', tag: 'Projects', response: S.Project },
    { path: '/projects/{projectId}/milestones', method: 'GET', scope: 'pm:read', permission: 'pm_projects.view', operationId: 'listMilestones', summary: 'A project\'s milestones with their progress', tag: 'Projects', response: S.MilestoneList },
    { path: '/projects/{projectId}/custom-fields', method: 'GET', scope: 'pm:read', permission: 'pm_projects.view', operationId: 'listCustomFields', summary: 'A project\'s custom fields with their options', tag: 'Projects', response: S.CustomFieldList, query: S.ArchivedQuery },
    { path: '/teams', method: 'GET', scope: 'pm:read', permission: 'pm_projects.view', operationId: 'listTeams', summary: 'The workspace\'s teams', tag: 'Teams', response: S.TeamList },
    { path: '/teams/{teamId}/statuses', method: 'GET', scope: 'pm:read', permission: 'pm_projects.view', operationId: 'listStatuses', summary: 'A team\'s statuses, in its workflow order', tag: 'Teams', response: S.StatusList, query: S.ArchivedQuery },
    { path: '/work-item-types', method: 'GET', scope: 'pm:read', permission: 'pm_projects.view', operationId: 'listWorkItemTypes', summary: 'The workspace\'s work item types', tag: 'Workspace', response: S.WorkItemTypeList, query: S.ArchivedQuery },
    { path: '/labels', method: 'GET', scope: 'pm:read', permission: 'pm_projects.view', operationId: 'listLabels', summary: 'The workspace\'s and the teams\' labels', tag: 'Workspace', response: S.LabelList, query: S.LabelListQuery },
    { path: '/cycles', method: 'GET', scope: 'pm:read', permission: 'pm_cycles.view', operationId: 'listCycles', summary: 'The teams\' cycles', tag: 'Teams', response: S.CycleList, query: S.CycleListQuery },
    { path: '/work-items', method: 'GET', scope: 'pm_work_items:read', permission: 'pm_work_items.view', operationId: 'listWorkItems', summary: 'Work items, filtered and ordered, one page at a time', tag: 'Work items', response: S.WorkItemPage, query: S.WorkItemListQuery, paged: true },
    { path: '/work-items/{workItemId}', method: 'GET', scope: 'pm_work_items:read', permission: 'pm_work_items.view', operationId: 'getWorkItem', summary: 'One work item, by its id or its key', tag: 'Work items', response: S.WorkItem, idOrKey: true },
    { path: '/work-items/{workItemId}/relations', method: 'GET', scope: 'pm_work_items:read', permission: 'pm_work_items.view', operationId: 'listRelations', summary: 'A work item\'s relations', tag: 'Work items', response: S.RelationList, idOrKey: true },
    { path: '/work-items/{workItemId}/links', method: 'GET', scope: 'pm_work_items:read', permission: 'pm_work_items.view', operationId: 'listLinks', summary: 'A work item\'s links', tag: 'Work items', response: S.LinkList, idOrKey: true },
    { path: '/work-items/{workItemId}/comments', method: 'GET', scope: 'pm_work_items:read', permission: 'pm_work_items.view', operationId: 'listComments', summary: 'A work item\'s comments, oldest first, one page at a time', tag: 'Work items', response: S.CommentPage, query: S.PageQuery, paged: true, idOrKey: true },
    // ─── Writes ───
    { path: '/work-items', method: 'POST', scope: 'pm_work_items:write', permission: 'pm_work_items.create', operationId: 'createWorkItem', summary: 'Create a work item', tag: 'Work items', response: S.WorkItem, request: S.CreateWorkItemRequest, status: 201 },
    { path: '/work-items/{workItemId}', method: 'PATCH', scope: 'pm_work_items:write', permission: 'pm_work_items.edit', operationId: 'updateWorkItem', summary: 'Change a work item\'s title, description, priority, type or dates, or its status alone', tag: 'Work items', response: S.WorkItem, request: S.UpdateWorkItemRequest, idOrKey: true, ifMatch: 'per-field' },
    { path: '/work-items/{workItemId}', method: 'DELETE', scope: 'pm_work_items:delete', permission: 'pm_work_items.delete', operationId: 'deleteWorkItem', summary: 'Delete a work item and its sub-items', tag: 'Work items', response: S.WorkItemDeleted, idOrKey: true },
    { path: '/work-items/{workItemId}/restore', method: 'POST', scope: 'pm_work_items:delete', permission: 'pm_work_items.delete', operationId: 'restoreWorkItem', summary: 'Restore a deleted work item, by its id, with what was deleted with it', tag: 'Work items', response: S.WorkItem },
    { path: '/work-items/{workItemId}/assignee', method: 'PUT', scope: 'pm_work_items:write', permission: 'pm_work_items.assign', operationId: 'setAssignee', summary: 'Assign a work item, or clear its assignee', tag: 'Work items', response: S.WorkItem, request: S.SetAssigneeRequest, idOrKey: true, ifMatch: 'optional' },
    { path: '/work-items/{workItemId}/waiting-on', method: 'PUT', scope: 'pm_work_items:write', permission: 'pm_work_items.edit', operationId: 'setWaitingOn', summary: 'Name the member an open work item waits on, or nobody', tag: 'Work items', response: S.WorkItem, request: S.SetWaitingOnRequest, idOrKey: true, ifMatch: 'optional' },
    { path: '/work-items/{workItemId}/cycle', method: 'PUT', scope: 'pm_work_items:write', permission: 'pm_work_items.edit', operationId: 'setCycle', summary: 'Put a work item in a cycle, or take it out', tag: 'Work items', response: S.WorkItem, request: S.SetCycleRequest, idOrKey: true, ifMatch: 'optional' },
    { path: '/work-items/{workItemId}/milestone', method: 'PUT', scope: 'pm_work_items:write', permission: 'pm_work_items.edit', operationId: 'setMilestone', summary: 'Put a work item in a milestone, or take it out', tag: 'Work items', response: S.WorkItem, request: S.SetMilestoneRequest, idOrKey: true, ifMatch: 'optional' },
    { path: '/work-items/{workItemId}/labels', method: 'PUT', scope: 'pm_work_items:write', permission: 'pm_work_items.edit', operationId: 'setLabels', summary: 'Replace a work item\'s labels', tag: 'Work items', response: S.WorkItem, request: S.SetLabelsRequest, idOrKey: true, ifMatch: 'optional' },
    { path: '/work-items/{workItemId}/custom-fields/{fieldId}', method: 'PUT', scope: 'pm_work_items:write', permission: 'pm_work_items.edit', operationId: 'setCustomFieldValue', summary: 'Set or clear one custom field\'s value on a work item', tag: 'Work items', response: S.WorkItem, request: S.SetCustomFieldValueRequest, idOrKey: true, ifMatch: 'optional' },
    { path: '/work-items/{workItemId}/relations', method: 'POST', scope: 'pm_work_items:write', permission: 'pm_work_items.edit', operationId: 'createRelation', summary: 'Relate a work item to another', tag: 'Work items', response: S.Relation, request: S.CreateRelationRequest, idOrKey: true, status: 201 },
    { path: '/work-items/{workItemId}/relations/{relationId}', method: 'DELETE', scope: 'pm_work_items:write', permission: 'pm_work_items.edit', operationId: 'deleteRelation', summary: 'Remove one of a work item\'s relations', tag: 'Work items', response: S.Deleted, idOrKey: true },
    { path: '/work-items/{workItemId}/links', method: 'POST', scope: 'pm_work_items:write', permission: 'pm_work_items.edit', operationId: 'createLink', summary: 'Link a URL, pull request or commit to a work item', tag: 'Work items', response: S.Link, request: S.CreateLinkRequest, idOrKey: true, status: 201 },
    { path: '/work-items/{workItemId}/links/{linkId}', method: 'DELETE', scope: 'pm_work_items:write', permission: 'pm_work_items.edit', operationId: 'deleteLink', summary: 'Remove one of a work item\'s links', tag: 'Work items', response: S.Deleted, idOrKey: true },
    { path: '/work-items/{workItemId}/comments', method: 'POST', scope: 'pm_comments:write', permission: 'pm_work_items.comment', operationId: 'createComment', summary: 'Comment on a work item', tag: 'Work items', response: S.Comment, request: S.CommentRequest, idOrKey: true, status: 201 },
    { path: '/work-items/{workItemId}/comments/{commentId}', method: 'PATCH', scope: 'pm_comments:write', permission: 'pm_work_items.comment', operationId: 'updateComment', summary: 'Change the key\'s person\'s own comment', tag: 'Work items', response: S.Comment, request: S.CommentRequest, idOrKey: true },
    { path: '/work-items/{workItemId}/comments/{commentId}', method: 'DELETE', scope: 'pm_comments:write', permission: 'pm_work_items.comment', operationId: 'deleteComment', summary: 'Delete the key\'s person\'s own comment', tag: 'Work items', response: S.Deleted, idOrKey: true },
];

/** Where the public API's route files live. */
export const PM_V1_ROUTE_ROOT = 'src/app/api/t/[tenantSlug]/pm/v1';

/** The route file a row is served by, relative to the repository root. */
export function routeFileOf(path: string): string {
    return `${PM_V1_ROUTE_ROOT}${path.replace(/\{([^}]+)\}/g, '[$1]')}/route.ts`;
}
