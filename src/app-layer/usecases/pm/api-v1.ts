/**
 * What the PM public API needs that has no in-app twin (Islestone module A37b;
 * Islestone's `usecases/api-v1.ts`, same licensor; its owner decision 642): the
 * workspace with the calling key's own scopes, expiry and projects, the members
 * with their role in the module, and one comment as it now reads.
 *
 * Every other v1 route calls the usecase a person's route calls. Two writes need
 * a word of their own: a change that names a status is the state change's write
 * (`setWorkItemState`), the rest the edit's (`updateWorkItem`), never both in
 * one request. The roster is the in-app one's people, read under
 * `pm_projects.view` (the `pm:read` scope's key), because v1 files it with the
 * workspace's configuration.
 */
import { parseKey } from '@/app-layer/domain/pm/work-item-key';
import { visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { assertCanReadWorkConfig } from '@/app-layer/policies/pm/work-config';
import { assertCanReadWorkItems } from '@/app-layer/policies/pm/work-item';
import { ApiKeyLimitRepository } from '@/app-layer/repositories/pm/ApiKeyLimitRepository';
import { MentionRepository } from '@/app-layer/repositories/pm/MentionRepository';
import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import { CommentRepository } from '@/app-layer/repositories/pm/WorkItemCollabRepository';
import type { RequestContext } from '@/app-layer/types';
import { badRequest, notFound } from '@/lib/errors/types';
import { isPmApiKeyScope } from '@/lib/modules/pm/contract/api-keys';
import { runInPmReadContext } from '@/lib/pm/db-context';

import { writingAgentsOf } from './comment-agents';
import { itemTextFromStored } from './item-text';
import { assertPm } from './policy';
import { getWorkItemByKey, setWorkItemState, updateWorkItem, type UpdateWorkItemInput } from './work-item';
import { loadVisibleItem } from './work-item-shared';

export async function getApiWorkspace(ctx: RequestContext) {
    await assertPm(ctx, ['pm', 'view']);
    const apiKeyId = ctx.apiKeyId;
    const key = apiKeyId ? await runInPmReadContext(ctx, (db) => ApiKeyLimitRepository.callingKey(db, ctx, apiKeyId)) : null;
    if (!key) throw notFound('API key not found.');
    const projectIds = ctx.apiKeyModuleLimits?.PM?.projectIds ?? null;
    return {
        slug: key.tenant.slug,
        name: key.tenant.name,
        key: {
            id: key.id,
            scopes: (ctx.apiKeyScopes ?? []).filter(isPmApiKeyScope),
            expiresAt: key.expiresAt?.toISOString() ?? null,
            projectIds: projectIds ? [...projectIds] : null,
        },
    };
}

export async function listApiMembers(ctx: RequestContext) {
    await assertCanReadWorkConfig(ctx);
    return runInPmReadContext(ctx, async (db) =>
        (await PmMemberRepository.roster(db, ctx, null)).map(({ user, role }) => ({ id: user.id, name: user.name, email: user.email, role })),
    );
}

/**
 * A work item named by its id or its key (`ENG-12`, an old key included): the
 * id the module's usecases take. A key that is not found, or not visible, is
 * the same 404 a person gets.
 */
export async function resolveApiWorkItemId(ctx: RequestContext, idOrKey: string): Promise<string> {
    if (!parseKey(idOrKey)) return idOrKey;
    const { item } = await getWorkItemByKey(ctx, idOrKey);
    return item.id;
}

/** 400 `STATUS_CHANGED_ALONE`: a change names a status and other fields; send them as two requests. */
export const STATUS_CHANGED_ALONE = 'STATUS_CHANGED_ALONE' as const;

/**
 * `PATCH …/work-items/{id}`: the edit's fields through `updateWorkItem` (428
 * for a title or description without `If-Match`, 409 on a stale version, the
 * field set), or a status through `setWorkItemState` (its review check, its
 * closing effects), each the write a person's route makes. A request naming
 * both is refused: they are two writes with two versions, and a status refused
 * after the fields were written would leave half a change.
 */
export async function updateApiWorkItem(ctx: RequestContext, id: string, change: { fields: UpdateWorkItemInput; stateId: string | undefined }, expectedVersion: number | undefined) {
    const named = Object.entries(change.fields).flatMap(([field, value]) => (value === undefined ? [] : [field]));
    if (change.stateId !== undefined) {
        if (named.length > 0) {
            throw badRequest('A status change is a write of its own: send statusId alone, then the other fields.', { reason: STATUS_CHANGED_ALONE, fields: named });
        }
        return setWorkItemState(ctx, id, { stateId: change.stateId }, expectedVersion);
    }
    if (named.length === 0) throw badRequest('Name at least one field to change.', { reason: 'NOTHING_TO_CHANGE' });
    return updateWorkItem(ctx, id, change.fields, expectedVersion);
}

/** One comment of a visible item as it reads now (the answer to a v1 comment change). */
export async function getApiComment(ctx: RequestContext, workItemId: string, commentId: string) {
    await assertCanReadWorkItems(ctx, workItemId);
    return runInPmReadContext(ctx, async (db) => {
        await loadVisibleItem(db, ctx, await visibleProjects(ctx, db), workItemId);
        const c = await CommentRepository.getWithBody(db, ctx, workItemId, commentId);
        if (!c) throw notFound('Comment not found');
        const mentioned = await MentionRepository.listForSource(db, ctx, { workItemId, commentId });
        const byAgent = (await writingAgentsOf(db, ctx, [commentId])).get(commentId) ?? null;
        return { ...c, byAgent, body: itemTextFromStored(c.body, c.bodyJson, [...mentioned]) };
    });
}
