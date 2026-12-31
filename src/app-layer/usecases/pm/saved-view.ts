/**
 * The PM module's saved views (Islestone module A5a; Islestone's
 * `saved-view.ts`, same licensor; its ADR 0006 "View"): a scope (the
 * workspace's Work items page or one project), the filters, the board's
 * swimlanes, the sort, the layout and the visible columns, PERSONAL (its
 * creator's) or SHARED (every reader of views who sees its scope).
 *
 * Who may do what is `policies/pm/saved-view.ts` (the `pm_views` keys). A
 * project-scoped view needs a visible, live project; reading never shows
 * another person's personal view (the repository's own `where`). The
 * configuration is validated by `PmSavedViewConfigSchema` on every write and
 * its search text sanitised. A filter that names a project its reader does not see
 * reads as naming one that is not there (8.4b, `domain/pm/unseen-projects.ts`).
 * Every write is audited; a module Admin's delete
 * of someone else's shared view is `SAVED_VIEW_MODERATED`. A refusal decided
 * here, past the route's key (a VIEWER saving or switching to a shared view;
 * anyone changing a view not theirs), writes the same `AUTHZ_DENIED` entry a
 * key refusal writes.
 */
import type { Prisma, SavedViewVisibility, ViewLayout } from '@prisma/client';

import { withUnseenBack, withoutUnseen } from '@/app-layer/domain/pm/unseen-projects';
import { logEvent } from '@/app-layer/events/audit';
import type { RequestContext } from '@/app-layer/types';
import { unseenProjects, visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import {
    assertCanReadSavedViews,
    mayChangeSavedView,
    maySaveSavedView,
    savedViewDeleteBasis,
} from '@/app-layer/policies/pm/saved-view';
import { ProjectRepository } from '@/app-layer/repositories/pm/ProjectRepository';
import { SAVED_VIEW_LIST_CAP, SavedViewRepository, type SavedViewRow, type SavedViewScopeFilter } from '@/app-layer/repositories/pm/SavedViewRepository';
import { badRequest, notFound } from '@/lib/errors/types';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import { PmSavedViewConfigSchema, type PmSavedViewConfig } from '@/lib/pm/work-items/saved-view';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { auditWords } from './audit-words';
import { assertPm, refusePm } from './policy';

function toSavedViewDto(row: SavedViewRow, ctx: Pick<RequestContext, 'userId'>, unseen: ReadonlySet<string>) {
    const config = PmSavedViewConfigSchema.safeParse(row.configJson);
    return {
        id: row.id,
        name: row.name,
        visibility: row.visibility,
        projectId: row.projectId,
        project: row.project ? { keyPrefix: row.project.keyPrefix, name: row.project.name, ...(row.project.isPrivate ? { isPrivate: true } : {}) } : null,
        layout: row.layout,
        // A stored config that no longer parses (a later or narrower schema)
        // reads as the defaults rather than failing the whole list.
        config: config.success ? withoutUnseen(config.data, unseen) : PmSavedViewConfigSchema.parse({}),
        createdByUserId: row.createdByUserId,
        mine: row.createdByUserId === ctx.userId,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
    };
}

export type SavedViewDto = ReturnType<typeof toSavedViewDto>;

function cleanName(raw: string): string {
    const name = sanitizePlainText(raw).replace(/[\r\n\t]+/g, ' ').trim();
    if (!name) throw badRequest('A view needs a name.');
    return name.slice(0, 64);
}

/** The config as stored: parsed, the search text sanitised. */
function cleanConfig(config: PmSavedViewConfig): Prisma.InputJsonValue {
    const parsed = PmSavedViewConfigSchema.parse(config);
    const out: PmSavedViewConfig = { ...parsed };
    const q = parsed.q ? sanitizePlainText(parsed.q).trim() : '';
    if (q) out.q = q;
    else delete out.q;
    if (out.direction === undefined) delete out.direction;
    if (out.columns === undefined) delete out.columns;
    return out as Prisma.InputJsonValue;
}

/**
 * The views the caller can see: `projectId` for one project's, `null` for
 * the workspace's, `undefined` for every scope (the Views page). Capped; one
 * past the cap marks truncation.
 */
export async function listSavedViews(ctx: RequestContext, scope: SavedViewScopeFilter) {
    await assertCanReadSavedViews(ctx);
    return runInPmReadContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        const rows = await SavedViewRepository.list(db, ctx, v, scope);
        const unseen = await unseenProjects(ctx, db, v);
        return {
            views: rows.slice(0, SAVED_VIEW_LIST_CAP).map((r) => toSavedViewDto(r, ctx, unseen)),
            truncated: rows.length > SAVED_VIEW_LIST_CAP,
        };
    });
}

export async function getSavedView(ctx: RequestContext, id: string) {
    await assertCanReadSavedViews(ctx, id);
    return runInPmReadContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        const view = await SavedViewRepository.getReadable(db, ctx, v, id);
        if (!view) throw notFound('View not found');
        return toSavedViewDto(view, ctx, await unseenProjects(ctx, db, v));
    });
}

export interface CreateSavedViewInput {
    name: string;
    visibility: SavedViewVisibility;
    projectId?: string | null;
    layout: ViewLayout;
    config: PmSavedViewConfig;
}

export async function createSavedView(ctx: RequestContext, input: CreateSavedViewInput): Promise<SavedViewDto> {
    await assertPm(ctx, ['pm_views', 'create'], 'SavedView');
    if (!maySaveSavedView(ctx, input.visibility)) {
        await refusePm(ctx, 'SavedView', 'new', 'SAVED_VIEW_SHARE_NOT_PERMITTED', 'You do not have permission to share views.');
    }
    const name = cleanName(input.name);
    const configJson = cleanConfig(input.config);
    return runInPmContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        const projectId = input.projectId ?? null;
        if (projectId) {
            const project = await ProjectRepository.getVisible(db, ctx, v, projectId);
            if (!project) throw notFound('Project not found');
        }
        const view = await SavedViewRepository.create(db, ctx, { name, visibility: input.visibility, projectId, layout: input.layout, configJson });
        const say = await auditWords(db, ctx, projectId);
        await logEvent(db, ctx, {
            action: 'SAVED_VIEW_CREATED',
            entityType: 'SavedView',
            entityId: view.id,
            details: `Saved ${input.visibility === 'SHARED' ? 'shared' : 'personal'} view ${say(name)}`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'SavedView', operation: 'created' },
            metadata: { visibility: input.visibility, projectId, layout: input.layout },
        });
        return toSavedViewDto(view, ctx, await unseenProjects(ctx, db, v));
    });
}

export interface UpdateSavedViewInput {
    name?: string;
    visibility?: SavedViewVisibility;
    layout?: ViewLayout;
    config?: PmSavedViewConfig;
}

export async function updateSavedView(ctx: RequestContext, id: string, input: UpdateSavedViewInput): Promise<SavedViewDto> {
    await assertCanReadSavedViews(ctx, id);
    return runInPmContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        const view = await SavedViewRepository.getReadable(db, ctx, v, id);
        if (!view) throw notFound('View not found');
        if (!mayChangeSavedView(ctx, view, input.visibility)) {
            const own = view.createdByUserId === ctx.userId;
            await refusePm(
                ctx,
                'SavedView',
                view.id,
                own ? 'SAVED_VIEW_CHANGE_NOT_PERMITTED' : 'SAVED_VIEW_CHANGE_CREATOR_ONLY',
                own ? 'You do not have permission to change this view.' : 'Only the person who saved a view can change it.',
            );
        }
        const unseen = await unseenProjects(ctx, db, v);
        const data: { name?: string; visibility?: SavedViewVisibility; layout?: ViewLayout; configJson?: Prisma.InputJsonValue } = {};
        if (input.name !== undefined) data.name = cleanName(input.name);
        if (input.visibility !== undefined && input.visibility !== view.visibility) data.visibility = input.visibility;
        if (input.layout !== undefined) data.layout = input.layout;
        if (input.config !== undefined) data.configJson = cleanConfig(withUnseenBack(input.config, view.configJson, unseen));
        const changedFields = Object.keys(data);
        if (changedFields.length > 0) {
            await SavedViewRepository.update(db, ctx, view, data);
            const say = await auditWords(db, ctx, view.projectId);
            await logEvent(db, ctx, {
                action: 'SAVED_VIEW_UPDATED',
                entityType: 'SavedView',
                entityId: view.id,
                details: `Changed view ${say(view.name)}`,
                detailsJson: { category: 'entity_lifecycle', entityName: 'SavedView', operation: 'updated', changedFields },
                metadata: { visibility: data.visibility ?? view.visibility, projectId: view.projectId },
            });
        }
        const after = await SavedViewRepository.getReadable(db, ctx, v, view.id);
        return toSavedViewDto(after!, ctx, unseen);
    });
}

export async function deleteSavedView(ctx: RequestContext, id: string) {
    await assertCanReadSavedViews(ctx, id);
    return runInPmContext(ctx, async (db) => {
        const view = await SavedViewRepository.getReadable(db, ctx, await visibleProjects(ctx, db), id);
        if (!view) throw notFound('View not found');
        const basis = savedViewDeleteBasis(ctx, view);
        if (!basis) {
            await refusePm(
                ctx,
                'SavedView',
                view.id,
                'SAVED_VIEW_DELETE_CREATOR_OR_ADMIN',
                'Only the person who saved a view, or an Islestone admin for a shared view, can delete it.',
            );
        }
        await SavedViewRepository.delete(db, ctx, view);
        const say = await auditWords(db, ctx, view.projectId);
        await logEvent(db, ctx, {
            action: basis === 'moderation' ? 'SAVED_VIEW_MODERATED' : 'SAVED_VIEW_DELETED',
            entityType: 'SavedView',
            entityId: view.id,
            details: basis === 'moderation' ? `Removed a shared view, ${say(view.name)}, saved by another member` : `Deleted view ${say(view.name)}`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'SavedView', operation: 'deleted' },
            // The creator, by id only (#5950).
            metadata: { visibility: view.visibility, projectId: view.projectId, createdByUserId: view.createdByUserId },
        });
        return { deleted: true, moderated: basis === 'moderation' };
    });
}
