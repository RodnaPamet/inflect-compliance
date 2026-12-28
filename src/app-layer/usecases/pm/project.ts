/**
 * The PM module's projects (Islestone module A2; Islestone's `project.ts`,
 * same licensor; project templates joined with A7c2, due dates with A14 and
 * the initiative with A16; pages and calendar sync join with their areas).
 *
 *   - A project's key prefix is unique in the workspace and never reused:
 *     every prefix it has had stays in `ProjectKeyPrefix`, so old keys keep
 *     resolving.
 *   - A project belongs to one team for life (`PROJECT_TEAM_FIXED`).
 *   - Deleting a project sets its `deletedAt` and nothing on its items: the
 *     visibility predicate hides them everywhere, and every write to them is
 *     a 404. A restore brings every item back as it was, for `DELETED_DAYS` days
 *     (f5): after them the nightly purge may have taken part of it.
 *   - Archiving keeps the items readable but out of the default list, and
 *     refuses writes with `PROJECT_ARCHIVED` (409).
 *   - Archiving and deleting end the public links of the project and of its
 *     pages (8.4e); neither unarchiving nor a restore brings one back.
 *   - A project's due date (A14; Islestone's decision 188) is optional and
 *     date-only: a deadline for the schedule and nothing else. It moves no
 *     item or milestone, is never refused against their dates, and rings
 *     nothing. Set on create (`pm_projects.create`) and on edit
 *     (`pm_projects.edit`); audited by naming the field. Returned as
 *     `YYYY-MM-DD`.
 *   - A project may be private from its first moment (8.4d): to whoever makes it and
 *     the people they name. Of one that stands, `project-access.ts` alone says who sees
 *     it: no other field of a create or an edit does.
 *   - A project names at most one initiative (A16): on create here, which
 *     also asks `pm_goals.view`, and later through `setProjectInitiative`
 *     (`initiative.ts`).
 */
import { logEvent } from '@/app-layer/events/audit';
import type { RequestContext } from '@/app-layer/types';
import { toEpochDay } from '@/app-layer/domain/pm/schedule/calendar';
import { isValidKeyPrefix, normaliseKeyPrefix } from '@/app-layer/domain/pm/work-item-key';
import { seesProject, visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { assertCanReadGoals } from '@/app-layer/policies/pm/goal';
import { assertCanArchiveProject, assertCanCreateProject, assertCanEditProject, assertCanReadWorkConfig, mayManageWhoSees } from '@/app-layer/policies/pm/work-config';
import { PageRepository } from '@/app-layer/repositories/pm/PageRepository';
import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import { ProjectAccessRepository } from '@/app-layer/repositories/pm/ProjectAccessRepository';
import { DELETED_PROJECTS_TAKE, ProjectRepository } from '@/app-layer/repositories/pm/ProjectRepository';
import { TeamRepository } from '@/app-layer/repositories/pm/TeamRepository';
import type { PrismaTx } from '@/lib/db-context';
import { ConflictError, badRequest, notFound } from '@/lib/errors/types';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import { DELETED_DAYS, restorableUntil, type DeletedProjects } from '@/lib/pm/work-items/deleted-projects';
import { sanitizePlainText } from '@/lib/security/sanitize';

import { auditWords } from './audit-words';
import { syncCalendars } from './calendar-sync-enqueue';
import { lockLinkableInitiative } from './initiative';
import { refusePm } from './policy';
import { holdPeopleOfNewProjectInTx, peopleOfImportedProject } from './project-access';
import { askCleanupIfPrivate } from './project-outsiders';
import { applyProjectTemplateInTx } from './project-template';
import { endPublicLinks } from './public-link-end';
import { dateOnly } from './work-item-shared';
import { ensureDefaultWorkItemTypes } from './work-item-type';

/** A project as the API returns it: the due date as `YYYY-MM-DD` (never through a time zone). */
function toProjectDto<T extends { dueDate: Date | null }>(row: T): Omit<T, 'dueDate'> & { dueDate: string | null } {
    return { ...row, dueDate: dateOnly(row.dueDate) };
}

/**
 * The same for whoever asks. A guest (8.4f) is told neither the initiative a project
 * stands under nor how its time is billed: goals and time are closed to them.
 */
function toProjectDtoFor<T extends { dueDate: Date | null; initiativeId: string | null; timeBillableByDefault: boolean }>(ctx: RequestContext, row: T) {
    const project = toProjectDto(row);
    return ctx.projectGuest ? { ...project, initiativeId: null, timeBillableByDefault: undefined } : project;
}

/** A request's `YYYY-MM-DD` as the date-only column's value; a non-date is a 400. */
function parseProjectDueDate(raw: string | null): Date | null {
    if (raw === null) return null;
    try {
        return new Date(toEpochDay(raw) * 86_400_000);
    } catch {
        throw badRequest(`${raw} is not a date.`, { reason: 'DUE_DATE_INVALID' });
    }
}

function checkedPrefix(raw: string): string {
    const prefix = normaliseKeyPrefix(raw);
    if (!isValidKeyPrefix(prefix)) {
        throw badRequest('A key prefix is 2 to 10 letters or digits, starting with a letter.', { reason: 'KEY_PREFIX_INVALID' });
    }
    return prefix;
}

async function assertPrefixFree(db: PrismaTx, ctx: RequestContext, prefix: string) {
    if (await ProjectRepository.prefixTaken(db, ctx, prefix)) {
        throw new ConflictError(`The key prefix ${prefix} is or was used in this workspace; prefixes are never reused.`, {
            reason: 'KEY_PREFIX_TAKEN',
        });
    }
}

function checkedName(raw: string): string {
    const name = sanitizePlainText(raw).trim();
    if (!name) throw badRequest('A project needs a name.');
    return name;
}

export async function listProjects(ctx: RequestContext, opts: { teamId?: string; includeArchived?: boolean } = {}) {
    await assertCanReadWorkConfig(ctx);
    return runInPmReadContext(ctx, async (db) => (await ProjectRepository.list(db, ctx, await visibleProjects(ctx, db), opts)).map((p) => toProjectDtoFor(ctx, p)));
}

export async function getProject(ctx: RequestContext, projectId: string) {
    await assertCanReadWorkConfig(ctx);
    return runInPmReadContext(ctx, async (db) => {
        const project = await ProjectRepository.getVisible(db, ctx, await visibleProjects(ctx, db), projectId);
        if (!project) throw notFound('Project not found');
        return toProjectDtoFor(ctx, project);
    });
}

/**
 * A project template applies fields, milestones, item templates and up to
 * hundreds of starter items in the create's one transaction; the default
 * interactive-transaction timeout (5 s) is for single writes.
 */
const TEMPLATE_TX = { timeout: 60_000 };

export async function createProject(
    ctx: RequestContext,
    input: { teamId: string; name: string; keyPrefix: string; templateId?: string; dueDate?: string | null; initiativeId?: string | null; isPrivate?: boolean; userIds?: readonly string[] },
) {
    await assertCanCreateProject(ctx);
    // 8.4d: a person alone says who sees a project, and a template never does.
    if (input.isPrivate && !mayManageWhoSees(ctx, true)) return refusePm(ctx, 'Project', '-', 'PROJECT_PEOPLE_DENIED', 'You may not make a private project.');
    if (input.initiativeId) await assertCanReadGoals(ctx, 'Initiative', input.initiativeId);
    const name = checkedName(input.name);
    const keyPrefix = checkedPrefix(input.keyPrefix);
    const dueDate = input.dueDate !== undefined ? parseProjectDueDate(input.dueDate) : undefined;
    return runInPmContext(
        ctx,
        async (db) => {
            if (!(await TeamRepository.getById(db, ctx, input.teamId))) throw notFound('Team not found');
            await assertPrefixFree(db, ctx, keyPrefix);
            // Live and unarchived, read FOR KEY SHARE; one project's initiative moves no item.
            const initiative = input.initiativeId ? await lockLinkableInitiative(db, ctx, input.initiativeId) : null;
            await ensureDefaultWorkItemTypes(db, ctx);
            const people = input.isPrivate ? await holdPeopleOfNewProjectInTx(db, ctx, input.userIds ?? []) : null;
            const created = await ProjectRepository.create(db, ctx, { teamId: input.teamId, name, keyPrefix, dueDate, initiativeId: initiative?.id ?? null, isPrivate: people !== null });
            // Before anything of a template, whose items may name people.
            if (people) await ProjectAccessRepository.putIn(db, ctx, created.id, people);
            // A project template (A7c2) is applied in this transaction: a failure
            // part-way leaves no project. What it named and the workspace does not
            // hold is reported in the response and in the PROJECT_CREATED entry.
            // The project is new and seen by no one else, so its starter items'
            // parent links need no graph lock. Its due-date offset (decision 188)
            // applies unless the request names a due date.
            const fromTemplate = input.templateId
                ? await applyProjectTemplateInTx(db, ctx, { id: created.id, teamId: input.teamId, keyPrefix, dueDateNamed: dueDate !== undefined }, input.templateId)
                : null;
            const project = toProjectDto(fromTemplate?.projectDueDate !== undefined ? { ...created, dueDate: fromTemplate.projectDueDate } : created);
            const say = await auditWords(db, ctx, project.id);
            await logEvent(db, ctx, {
                action: 'PROJECT_CREATED',
                entityType: 'Project',
                entityId: project.id,
                details: `Created project ${say(name)} (${keyPrefix})`,
                detailsJson: {
                    category: 'entity_lifecycle',
                    entityName: 'Project',
                    operation: 'created',
                    ...(project.dueDate || initiative ? { changedFields: [...(project.dueDate ? ['dueDate'] : []), ...(initiative ? ['initiativeId'] : [])] } : {}),
                },
                metadata: {
                    teamId: input.teamId,
                    keyPrefix,
                    ...(initiative ? { initiativeId: initiative.id } : {}),
                    ...(people ? { isPrivate: true, userIds: people } : {}),
                    ...(fromTemplate ? { projectTemplateId: fromTemplate.projectTemplateId, ...fromTemplate.counts, templateSkipped: fromTemplate.skipped } : {}),
                },
            });
            return { ...project, ...(fromTemplate ? { fromTemplate: { counts: fromTemplate.counts, skipped: fromTemplate.skipped } } : {}) };
        },
        input.templateId ? TEMPLATE_TX : undefined,
    );
}

/** The prefix a deleted project takes when it gives up its own: the same with the first free number after it, cut to ten characters. */
function sparePrefix(prefix: string, taken: ReadonlySet<string>): string {
    for (let n = 2; ; n++) {
        const spare = `${prefix.slice(0, 10 - String(n).length)}${n}`;
        if (!taken.has(spare)) return spare;
    }
}

/**
 * An import's project (A39a; Islestone's decisions 724 and 725): created in the
 * import's own transaction with the prefix its mapping chose (never one the
 * workspace has held), audited `via: 'import'`. The caller asserted
 * `pm_projects.create`.
 *
 * `prefixFrom` (f4): the deleted project of the same source, whose import was
 * undone, that held the prefix. It is taken back from there, so `APP-12` names
 * the same issue as before: the deleted project, while it waits in Recently
 * deleted, reads another prefix.
 *
 * `privateLike` (8.4d): the earlier project of the same source, which was private. The
 * new one is private from its first moment, to the same people as far as they are still
 * members, and to whoever imports. An import never makes a project private otherwise,
 * and never opens one.
 */
export async function createImportedProjectInTx(
    db: PrismaTx,
    ctx: RequestContext,
    input: { teamId: string; name: string; keyPrefix: string; prefixFrom?: string | null; privateLike?: string | null },
    importId: string,
) {
    const name = checkedName(input.name);
    const keyPrefix = checkedPrefix(input.keyPrefix);
    const prefixFrom = input.prefixFrom ?? null;
    if (!(await TeamRepository.getById(db, ctx, input.teamId))) throw notFound('Team not found');
    if (prefixFrom) {
        const spare = sparePrefix(keyPrefix, new Set(await ProjectRepository.prefixesFrom(db, ctx, keyPrefix.slice(0, 7))));
        if (await ProjectRepository.releasePrefix(db, ctx, prefixFrom, keyPrefix, spare)) {
            await logEvent(db, ctx, {
                action: 'PROJECT_UPDATED',
                entityType: 'Project',
                entityId: prefixFrom,
                details: `Gave the key prefix ${keyPrefix} of a deleted project to the import that makes it again`,
                detailsJson: { category: 'entity_lifecycle', entityName: 'Project', operation: 'updated', changedFields: ['keyPrefix'], via: 'import' },
                metadata: { fromPrefix: keyPrefix, toPrefix: spare, importId },
            });
        }
    } else {
        await assertPrefixFree(db, ctx, keyPrefix);
    }
    await ensureDefaultWorkItemTypes(db, ctx);
    const people = input.privateLike ? await holdPeopleOfNewProjectInTx(db, ctx, await peopleOfImportedProject(db, ctx, input.privateLike)) : null;
    const created = await ProjectRepository.create(db, ctx, { teamId: input.teamId, name, keyPrefix, prefixFrom, isPrivate: people !== null });
    if (people) await ProjectAccessRepository.putIn(db, ctx, created.id, people);
    const say = await auditWords(db, ctx, created.id);
    await logEvent(db, ctx, {
        action: 'PROJECT_CREATED',
        entityType: 'Project',
        entityId: created.id,
        details: `Created project ${say(name)} (${keyPrefix}) from an import`,
        detailsJson: { category: 'entity_lifecycle', entityName: 'Project', operation: 'created', via: 'import' },
        metadata: { teamId: input.teamId, keyPrefix, importId, ...(prefixFrom ? { prefixFrom } : {}), ...(people ? { isPrivate: true, userIds: people } : {}) },
    });
    return toProjectDto(created);
}

/**
 * The sample project's row (8.2), marked as one, in the transaction that fills it.
 * The caller asserted `pm_projects.create`, made the team and chose a prefix the
 * workspace has never held.
 */
export async function createSampleProjectRowInTx(db: PrismaTx, ctx: RequestContext, input: { teamId: string; name: string; keyPrefix: string }) {
    const keyPrefix = checkedPrefix(input.keyPrefix);
    const created = await ProjectRepository.create(db, ctx, { ...input, keyPrefix, isSample: true });
    const say = await auditWords(db, ctx, created.id);
    await logEvent(db, ctx, {
        action: 'PROJECT_CREATED',
        entityType: 'Project',
        entityId: created.id,
        details: `Created project ${say(input.name)} (${keyPrefix}) as the workspace's sample`,
        detailsJson: { category: 'entity_lifecycle', entityName: 'Project', operation: 'created' },
        metadata: { teamId: input.teamId, keyPrefix, sample: true },
    });
    return created;
}

/**
 * An import's project deleted by its undo, or, deleted by hand, restored by a
 * later import of the same source (A39a; Islestone's decision 733). Whether it
 * changed. No calendar push: the quarter-hourly sync reads what changed.
 */
export async function setImportedProjectDeletedInTx(db: PrismaTx, ctx: RequestContext, projectId: string, deleted: boolean, importId: string): Promise<boolean> {
    const project = await ProjectRepository.getAny(db, ctx, projectId);
    if (!project || Boolean(project.deletedAt) === deleted) return false;
    if (deleted) {
        await ProjectRepository.softDelete(db, ctx, projectId);
        await endPublicLinks(db, ctx, { projectId }, 'PROJECT_DELETED');
    } else {
        await ProjectRepository.restore(db, ctx, projectId);
        await askCleanupIfPrivate(db, ctx, projectId);
    }
    await PageRepository.recordProjectScopeNotices(db, ctx, projectId);
    const say = await auditWords(db, ctx, projectId);
    await logEvent(db, ctx, {
        action: deleted ? 'PROJECT_DELETED' : 'PROJECT_RESTORED',
        entityType: 'Project',
        entityId: projectId,
        details: deleted ? `Deleted project ${say(project.name)} with its import's undo` : `Restored project ${say(project.name)} with an import`,
        detailsJson: { category: 'entity_lifecycle', entityName: 'Project', operation: deleted ? 'deleted' : 'restored', via: 'import' },
        metadata: { importId },
    });
    return true;
}

export async function updateProject(
    ctx: RequestContext,
    projectId: string,
    input: { name?: string; keyPrefix?: string; teamId?: string; dueDate?: string | null },
) {
    await assertCanEditProject(ctx, projectId);
    const requestedDue = input.dueDate !== undefined ? parseProjectDueDate(input.dueDate) : undefined;
    return runInPmContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        const project = await ProjectRepository.getVisible(db, ctx, v, projectId);
        if (!project) throw notFound('Project not found');
        if (input.teamId !== undefined && input.teamId !== project.teamId) {
            throw new ConflictError('A project stays with its team.', { reason: 'PROJECT_TEAM_FIXED' });
        }
        const name = input.name !== undefined ? checkedName(input.name) : undefined;
        let keyPrefix: string | undefined;
        if (input.keyPrefix !== undefined) {
            const next = checkedPrefix(input.keyPrefix);
            if (next !== project.keyPrefix) {
                await assertPrefixFree(db, ctx, next);
                keyPrefix = next;
            }
        }
        const dueDate =
            requestedDue !== undefined && (requestedDue?.getTime() ?? null) !== (project.dueDate?.getTime() ?? null) ? requestedDue : undefined;
        if ((name === undefined || name === project.name) && keyPrefix === undefined && dueDate === undefined) return toProjectDto(project);
        await ProjectRepository.lock(db, ctx, projectId);
        await ProjectRepository.update(db, ctx, projectId, { name, keyPrefix, previousPrefix: project.keyPrefix, dueDate });
        const say = await auditWords(db, ctx, projectId);
        await logEvent(db, ctx, {
            action: 'PROJECT_UPDATED',
            entityType: 'Project',
            entityId: projectId,
            details: `Updated project ${say(project.name)}`,
            detailsJson: {
                category: 'entity_lifecycle',
                entityName: 'Project',
                operation: 'updated',
                changedFields: [
                    ...(name !== undefined && name !== project.name ? ['name'] : []),
                    ...(keyPrefix ? ['keyPrefix'] : []),
                    ...(dueDate !== undefined ? ['dueDate'] : []),
                ],
            },
            metadata: keyPrefix ? { fromPrefix: project.keyPrefix, toPrefix: keyPrefix } : undefined,
        });
        return toProjectDto((await ProjectRepository.getVisible(db, ctx, v, projectId))!);
    });
}

export async function setProjectArchived(ctx: RequestContext, projectId: string, archived: boolean) {
    await assertCanArchiveProject(ctx, projectId);
    return runInPmContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        const project = await ProjectRepository.getVisible(db, ctx, v, projectId);
        if (!project) throw notFound('Project not found');
        if (Boolean(project.archivedAt) === archived) return toProjectDto(project);
        await ProjectRepository.setArchived(db, ctx, projectId, archived ? new Date() : null);
        if (archived) await endPublicLinks(db, ctx, { projectId }, 'PROJECT_ARCHIVED');
        syncCalendars(db, ctx, 'workspace');
        await PageRepository.recordProjectScopeNotices(db, ctx, projectId);
        const say = await auditWords(db, ctx, projectId);
        await logEvent(db, ctx, {
            action: archived ? 'PROJECT_ARCHIVED' : 'PROJECT_UNARCHIVED',
            entityType: 'Project',
            entityId: projectId,
            details: `${archived ? 'Archived' : 'Unarchived'} project ${say(project.name)}`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'Project', operation: 'updated', changedFields: ['archivedAt'] },
        });
        return toProjectDto((await ProjectRepository.getVisible(db, ctx, v, projectId))!);
    });
}

export async function deleteProject(ctx: RequestContext, projectId: string) {
    await assertCanArchiveProject(ctx, projectId);
    return runInPmContext(ctx, async (db) => {
        const project = await ProjectRepository.getVisible(db, ctx, await visibleProjects(ctx, db), projectId);
        if (!project) throw notFound('Project not found');
        await ProjectRepository.softDelete(db, ctx, projectId);
        await endPublicLinks(db, ctx, { projectId }, 'PROJECT_DELETED');
        syncCalendars(db, ctx, 'workspace');
        await PageRepository.recordProjectScopeNotices(db, ctx, projectId);
        const say = await auditWords(db, ctx, projectId);
        await logEvent(db, ctx, {
            action: 'PROJECT_DELETED',
            entityType: 'Project',
            entityId: projectId,
            details: `Deleted project ${say(project.name)}`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'Project', operation: 'deleted' },
        });
        return { deleted: true };
    });
}

/** The oldest deletion that can still be taken back. */
const restorableSince = (now: Date): Date => new Date(now.getTime() - DELETED_DAYS * 86_400_000);

/**
 * The deleted projects somebody may restore (f5), with who deleted each and until
 * when it can come back. It asks the key a restore asks, and names no project the
 * reader could not see once it is restored.
 */
export async function listDeletedProjects(ctx: RequestContext): Promise<DeletedProjects> {
    await assertCanArchiveProject(ctx);
    return runInPmReadContext(ctx, async (db) => {
        const rows = await ProjectRepository.listDeleted(db, ctx, await visibleProjects(ctx, db), restorableSince(new Date()));
        const shown = rows.slice(0, DELETED_PROJECTS_TAKE);
        const people = await PmMemberRepository.contactsOf(db, ctx, shown.flatMap((r) => r.deletedByUserId ?? []));
        return {
            projects: shown.map((r) => {
                const by = r.deletedByUserId ? people.get(r.deletedByUserId) : undefined;
                return {
                    id: r.id,
                    name: r.name,
                    keyPrefix: r.keyPrefix,
                    isPrivate: r.isPrivate,
                    deletedAt: r.deletedAt!.toISOString(),
                    deletedBy: by ? (by.name ?? by.email) : null,
                    restorableUntil: restorableUntil(r.deletedAt!).toISOString(),
                };
            }),
            truncated: rows.length > shown.length,
        };
    });
}

export async function restoreProject(ctx: RequestContext, projectId: string) {
    await assertCanArchiveProject(ctx, projectId);
    return runInPmContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        const project = await ProjectRepository.getAny(db, ctx, projectId);
        // Nobody restores what they could not see once restored, nor what the purge may have begun to take.
        if (!project || !project.deletedAt || project.deletedAt < restorableSince(new Date()) || !seesProject(v, projectId)) {
            throw notFound('Deleted project not found');
        }
        await ProjectRepository.restore(db, ctx, projectId);
        await askCleanupIfPrivate(db, ctx, projectId);
        syncCalendars(db, ctx, 'workspace');
        await PageRepository.recordProjectScopeNotices(db, ctx, projectId);
        const say = await auditWords(db, ctx, projectId);
        await logEvent(db, ctx, {
            action: 'PROJECT_RESTORED',
            entityType: 'Project',
            entityId: projectId,
            details: `Restored project ${say(project.name)}`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'Project', operation: 'restored' },
        });
        return toProjectDto((await ProjectRepository.getVisible(db, ctx, v, projectId))!);
    });
}
