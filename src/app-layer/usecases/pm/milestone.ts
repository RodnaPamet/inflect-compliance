/**
 * The PM module's milestones (Islestone module A7a; Islestone's
 * `usecases/milestone.ts`, same licensor; its owner decisions 62 and 72 and
 * ADR 0006 "Milestone"). Islestone's import, calendar sync and
 * field-set check arrive with their own parts of the module.
 *
 * - A milestone belongs to one project: a name (unique in the project), an
 *   optional due date (date-only) and a place in the project's order
 *   (`sortKey`, a fractional index computed under the project's row lock).
 * - Reads take `pm_projects.view`, writes `pm_projects.edit`; an archived
 *   project's milestones are read-only, like its items.
 * - Progress is derived, never stored (`domain/pm/progress.ts`): scope is the
 *   live, visible items not cancelled, done the ones in a Done state. "Late"
 *   is a due date before today (in `NOTIFICATIONS_TZ`, through the module's
 *   clock seam) with open items left.
 * - Aiming an item at a milestone is a single-field change: `If-Match`
 *   optional, the version increases. The milestone must be one of the item's
 *   own project (400; the composite key refuses another project's), and a
 *   move to another project clears it in the same write.
 * - Deleting a milestone takes it off every item first (deleted ones too,
 *   each audited, versions increased), then deletes it.
 * - The cycle rollover never touches milestones.
 *
 * Every write is audited (`logEvent`, with the transaction client).
 */
import type { WorkflowStateCategory } from '@prisma/client';

import { logEvent } from '@/app-layer/events/audit';
import type { RequestContext } from '@/app-layer/types';
import { dayKey, fromDayKey } from '@/app-layer/domain/pm/cycle';
import { keyBetween } from '@/app-layer/domain/pm/fractional-index';
import { isLate, progressByKey } from '@/app-layer/domain/pm/progress';
import { assertCanManageMilestones, assertCanReadMilestones, mayReadMilestones } from '@/app-layer/policies/pm/milestone';
import { seesProject, visibleProjects, type ProjectVisibility } from '@/app-layer/policies/pm/project-visibility';
import { assertCanEditWorkItems } from '@/app-layer/policies/pm/work-item';
import { MilestoneRepository, type MilestoneRow } from '@/app-layer/repositories/pm/MilestoneRepository';
import { ProjectRepository } from '@/app-layer/repositories/pm/ProjectRepository';
import { WorkItemRepository, type WorkItemGateRow } from '@/app-layer/repositories/pm/WorkItemRepository';
import { MILESTONE_NAME_MAX } from '@/app-layer/schemas/pm/milestone.schemas';
import type { PrismaTx } from '@/lib/db-context';
import { ConflictError, badRequest, notFound } from '@/lib/errors/types';
import { watchPhrase } from '@/lib/modules/pm/notification-sentences';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import type { MilestoneData, MilestoneProgress, ViewMilestone } from '@/lib/pm/work-items/types';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { auditWords } from './audit-words';
import { recordWorkItemEvent } from './automation-events';
import { ringWatchers } from './bells';
import { syncCalendars } from './calendar-sync-enqueue';
import { cycleToday } from './cycle';
import { assertFieldWrite } from './field-set';
import { getWorkItem } from './work-item';
import { assertProjectWritable, keyOf, loadWritableItem, throwWriteConflict } from './work-item-shared';

/** The most items one milestone delete clears (far above a real milestone). */
export const MILESTONE_CLEAR_CAP = 5_000;

export function toViewMilestone(m: MilestoneRow): ViewMilestone {
    return { id: m.id, projectId: m.projectId, name: m.name, dueDate: m.dueDate ? dayKey(m.dueDate) : null };
}

/** Group-by rows (milestone × category) into scope and done per milestone. */
export function milestoneProgressOf(rows: ReadonlyArray<{ milestoneId: string | null; stateCategory: WorkflowStateCategory; _count: { _all: number } }>): Map<string, MilestoneProgress> {
    const tallied = progressByKey(rows.map((r) => ({ key: r.milestoneId, stateCategory: r.stateCategory, count: r._count._all })));
    return new Map([...tallied].map(([id, p]) => [id, { scope: p.scope, done: p.done }]));
}

async function milestoneDataList(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, rows: readonly MilestoneRow[]): Promise<MilestoneData[]> {
    const on = cycleToday();
    const progress = milestoneProgressOf(await WorkItemRepository.countsByMilestone(db, ctx, v, rows.map((m) => m.id)));
    return rows.map((m) => {
        const p = progress.get(m.id) ?? { scope: 0, done: 0 };
        return { ...toViewMilestone(m), progress: p, late: isLate(m.dueDate, p, on) };
    });
}

/**
 * How many milestones of each project are late (a passed due date
 * with open items), for an initiative's projects table (A16). Projects with
 * none are absent.
 */
export async function lateMilestoneCountsInTx(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, projectIds: readonly string[]): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    if (projectIds.length === 0 || !mayReadMilestones(ctx)) return out;
    for (const m of await milestoneDataList(db, ctx, v, await MilestoneRepository.listForProjects(db, ctx, projectIds))) {
        if (m.late) out.set(m.projectId, (out.get(m.projectId) ?? 0) + 1);
    }
    return out;
}

/** The visible projects' milestones the views name (pickers, filters, lanes); `[]` without `pm_projects.view`. */
export async function viewMilestonesInTx(db: PrismaTx, ctx: RequestContext, projectIds: readonly string[]): Promise<ViewMilestone[]> {
    if (!mayReadMilestones(ctx)) return [];
    return (await MilestoneRepository.listForProjects(db, ctx, projectIds)).map(toViewMilestone);
}

async function loadProject(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, projectId: string) {
    const project = await ProjectRepository.getVisible(db, ctx, v, projectId);
    if (!project) throw notFound('Project not found');
    return project;
}

/** A milestone of the project, or a 404 (another project's milestone is not this project's). */
async function loadMilestone(db: PrismaTx, ctx: RequestContext, projectId: string, milestoneId: string) {
    const m = await MilestoneRepository.getById(db, ctx, milestoneId);
    if (!m || m.projectId !== projectId) throw notFound('Milestone not found');
    return m;
}

function cleanName(raw: string): string {
    const name = sanitizePlainText(raw).replace(/[\r\n\t]+/g, ' ').trim();
    if (!name) throw badRequest('A milestone needs a name.');
    if (name.length > MILESTONE_NAME_MAX) throw badRequest(`A milestone name is at most ${MILESTONE_NAME_MAX} characters.`);
    return name;
}

/** The name a Jira version's milestone takes: a milestone's own rules, cut to its bound, since the source allows longer ones. */
export function importedMilestoneName(raw: string): string {
    return sanitizePlainText(raw).replace(/[\r\n\t]+/g, ' ').trim().slice(0, MILESTONE_NAME_MAX).trim() || 'Version';
}

function nameTaken(name: string): never {
    throw new ConflictError(`This project already has a milestone named ${name}.`, { reason: 'MILESTONE_NAME_TAKEN' });
}

// ─── Reads ────────────────────────────────────────────────────────────────

export async function listMilestones(ctx: RequestContext, projectId: string): Promise<MilestoneData[]> {
    await assertCanReadMilestones(ctx);
    return runInPmReadContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        const project = await loadProject(db, ctx, v, projectId);
        return milestoneDataList(db, ctx, v, await MilestoneRepository.listForProject(db, ctx, project.id));
    });
}

export async function getMilestone(ctx: RequestContext, projectId: string, milestoneId: string): Promise<MilestoneData> {
    await assertCanReadMilestones(ctx, milestoneId);
    return runInPmReadContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        const project = await loadProject(db, ctx, v, projectId);
        const m = await loadMilestone(db, ctx, project.id, milestoneId);
        return (await milestoneDataList(db, ctx, v, [m]))[0]!;
    });
}

// ─── Writes ───────────────────────────────────────────────────────────────

export interface CreateMilestoneInput {
    name: string;
    dueDate?: string | null;
}

/**
 * The create inside a caller's transaction: a person's own, and an approved
 * plan's (7.1a). The caller asked `pm_projects.edit` and that the project may
 * be written.
 */
export async function createMilestoneInTx(db: PrismaTx, ctx: RequestContext, project: { id: string; keyPrefix: string }, input: CreateMilestoneInput): Promise<MilestoneRow> {
    const name = cleanName(input.name);
    // The project row lock serialises milestone writes (the name and the order).
    await ProjectRepository.lock(db, ctx, project.id);
    if (await MilestoneRepository.nameTaken(db, ctx, project.id, name)) nameTaken(name);
    const sortKey = keyBetween(await MilestoneRepository.lastSortKey(db, ctx, project.id), null);
    const m = await MilestoneRepository.create(db, ctx, { projectId: project.id, name, dueDate: input.dueDate ? fromDayKey(input.dueDate) : null, sortKey });
    const say = await auditWords(db, ctx, project.id);
    await logEvent(db, ctx, {
        action: 'MILESTONE_CREATED',
        entityType: 'Milestone',
        entityId: m.id,
        details: `Created milestone ${say(name)} in ${project.keyPrefix}`,
        detailsJson: { category: 'entity_lifecycle', entityName: 'Milestone', operation: 'created', summary: 'MILESTONE_CREATED' },
        metadata: { projectId: project.id, dueDate: input.dueDate ?? null },
    });
    return m;
}

export async function createMilestone(ctx: RequestContext, projectId: string, input: CreateMilestoneInput): Promise<MilestoneData> {
    await assertCanManageMilestones(ctx);
    // A name nobody could save is refused before a transaction opens.
    cleanName(input.name);
    return runInPmContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        const project = await loadProject(db, ctx, v, projectId);
        assertProjectWritable(project);
        const m = await createMilestoneInTx(db, ctx, project, input);
        return { ...toViewMilestone(m), progress: { scope: 0, done: 0 }, late: false };
    });
}

/**
 * A milestone an import makes from a Jira version (A39d; Islestone's decision
 * 726), in the import's transaction, as `createMilestone` makes one, audited with
 * `via: 'import'`. A name the project already holds returns that milestone
 * (`created: false`).
 */
export async function createImportedMilestoneInTx(db: PrismaTx, ctx: RequestContext, project: { id: string; keyPrefix: string }, input: { name: string; dueDate: string | null }, importId: string): Promise<{ id: string; created: boolean }> {
    await assertCanManageMilestones(ctx);
    const name = importedMilestoneName(input.name);
    await ProjectRepository.lock(db, ctx, project.id);
    const existing = await MilestoneRepository.idByName(db, ctx, project.id, name);
    if (existing) return { id: existing, created: false };
    const sortKey = keyBetween(await MilestoneRepository.lastSortKey(db, ctx, project.id), null);
    const m = await MilestoneRepository.create(db, ctx, { projectId: project.id, name, dueDate: input.dueDate ? fromDayKey(input.dueDate) : null, sortKey });
    const say = await auditWords(db, ctx, project.id);
    await logEvent(db, ctx, {
        action: 'MILESTONE_CREATED',
        entityType: 'Milestone',
        entityId: m.id,
        details: `Created milestone ${say(name)} in ${project.keyPrefix} from an import`,
        detailsJson: { category: 'entity_lifecycle', entityName: 'Milestone', operation: 'created', summary: 'MILESTONE_CREATED', via: 'import' },
        metadata: { projectId: project.id, dueDate: input.dueDate, importId },
    });
    return { id: m.id, created: true };
}

export interface UpdateMilestoneInput {
    name?: string;
    dueDate?: string | null;
    position?: { afterId?: string; beforeId?: string };
}

/** Rename, re-date (or clear the date) and reorder by neighbour. */
export async function updateMilestone(ctx: RequestContext, projectId: string, milestoneId: string, input: UpdateMilestoneInput): Promise<MilestoneData> {
    await assertCanManageMilestones(ctx, milestoneId);
    return runInPmContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        const project = await loadProject(db, ctx, v, projectId);
        assertProjectWritable(project);
        await ProjectRepository.lock(db, ctx, project.id);
        const m = await loadMilestone(db, ctx, project.id, milestoneId);
        const data: { name?: string; dueDate?: Date | null; sortKey?: string } = {};
        const changedFields: string[] = [];
        if (input.name !== undefined) {
            const name = cleanName(input.name);
            if (name !== m.name) {
                if (await MilestoneRepository.nameTaken(db, ctx, project.id, name, m.id)) nameTaken(name);
                data.name = name;
                changedFields.push('name');
            }
        }
        if (input.dueDate !== undefined) {
            const dueDate = input.dueDate ? fromDayKey(input.dueDate) : null;
            if ((dueDate?.getTime() ?? null) !== (m.dueDate?.getTime() ?? null)) {
                data.dueDate = dueDate;
                changedFields.push('dueDate');
            }
        }
        if (input.position) {
            const anchorId = (input.position.afterId ?? input.position.beforeId)!;
            if (anchorId === m.id) throw badRequest('A milestone cannot be placed next to itself.');
            const anchor = await MilestoneRepository.getById(db, ctx, anchorId);
            if (!anchor || anchor.projectId !== project.id) throw badRequest('The position names a milestone that is not in this project.');
            const side = input.position.afterId ? 'after' : 'before';
            const neighbour = await MilestoneRepository.neighbour(db, ctx, project.id, anchor, side, m.id);
            data.sortKey = side === 'after' ? keyBetween(anchor.sortKey, neighbour?.sortKey ?? null) : keyBetween(neighbour?.sortKey ?? null, anchor.sortKey);
            changedFields.push('sortKey');
        }
        if (changedFields.length > 0) {
            await MilestoneRepository.update(db, ctx, m, data);
            syncCalendars(db, ctx, 'workspace');
            const say = await auditWords(db, ctx, project.id);
            await logEvent(db, ctx, {
                action: 'MILESTONE_UPDATED',
                entityType: 'Milestone',
                entityId: m.id,
                details: `Changed milestone ${say(data.name ?? m.name)} in ${project.keyPrefix}`,
                detailsJson: { category: 'entity_lifecycle', entityName: 'Milestone', operation: 'updated', changedFields },
                metadata: {
                    projectId: project.id,
                    changedFields,
                    ...(data.dueDate !== undefined ? { fromDueDate: m.dueDate ? dayKey(m.dueDate) : null, toDueDate: data.dueDate ? dayKey(data.dueDate) : null } : {}),
                },
            });
        }
        return (await milestoneDataList(db, ctx, v, [(await MilestoneRepository.getById(db, ctx, m.id))!]))[0]!;
    });
}

/**
 * Delete a milestone. Its items leave it first (their versions increase,
 * each audited), deleted items included, or the foreign key would refuse
 * the delete.
 */
export async function deleteMilestone(ctx: RequestContext, projectId: string, milestoneId: string): Promise<{ deleted: true; clearedItems: number }> {
    await assertCanManageMilestones(ctx, milestoneId);
    return runInPmContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        const project = await loadProject(db, ctx, v, projectId);
        assertProjectWritable(project);
        await ProjectRepository.lock(db, ctx, project.id);
        const m = await loadMilestone(db, ctx, project.id, milestoneId);
        const rows = await WorkItemRepository.idsInMilestoneIncludingDeleted(db, ctx, m.id, MILESTONE_CLEAR_CAP + 1);
        if (rows.length > MILESTONE_CLEAR_CAP) {
            throw new ConflictError('This milestone holds too many work items to delete in one step. Move some to another milestone first.', {
                reason: 'MILESTONE_TOO_LARGE',
            });
        }
        // Locked in id order before the write (Islestone's decision 173).
        const locked = await WorkItemRepository.lockForWrite(db, ctx, rows.map((r) => r.id));
        const cleared = await WorkItemRepository.clearMilestoneIncludingDeleted(db, ctx, locked, m.id);
        const say = await auditWords(db, ctx, project.id);
        for (const r of rows) {
            // guardrail-allow: n+1 — one audit entry per item the milestone's delete cleared, at most MILESTONE_CLEAR_CAP.
            await logEvent(db, ctx, {
                action: 'WORK_ITEM_MILESTONE_CHANGED',
                entityType: 'WorkItem',
                entityId: r.id,
                details: `Took ${keyOf(r)} off milestone ${say(m.name)}`,
                detailsJson: { category: 'custom', event: 'milestone_changed', fromMilestoneId: m.id, toMilestoneId: null, reason: 'milestone_deleted' },
                metadata: { fromMilestoneId: m.id, toMilestoneId: null, reason: 'milestone_deleted' },
            });
            if (!r.deletedAt) recordWorkItemEvent(db, ctx, 'WORK_ITEM_MILESTONE_CHANGED', r, { fromMilestoneId: m.id, toMilestoneId: null });
        }
        await MilestoneRepository.delete(db, ctx, m);
        syncCalendars(db, ctx, 'workspace');
        await logEvent(db, ctx, {
            action: 'MILESTONE_DELETED',
            entityType: 'Milestone',
            entityId: m.id,
            details: `Deleted milestone ${say(m.name)} in ${project.keyPrefix}`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'Milestone', operation: 'deleted', summary: 'MILESTONE_DELETED' },
            metadata: { projectId: project.id, clearedItems: cleared },
        });
        return { deleted: true as const, clearedItems: cleared };
    });
}

// ─── An item's milestone ──────────────────────────────────────────────────

/** A milestone an item of `projectId` may be aimed at: one of that project. Another project's is a 400 that names it to whoever sees that project, and a 404 to anybody else (8.4b). */
export async function assertMilestoneOfProject(db: PrismaTx, ctx: RequestContext, milestoneId: string, projectId: string): Promise<MilestoneRow> {
    const m = await MilestoneRepository.getById(db, ctx, milestoneId);
    if (!m) throw notFound('Milestone not found');
    if (m.projectId === projectId) return m;
    if (!seesProject(await visibleProjects(ctx, db), m.projectId)) throw notFound('Milestone not found');
    throw badRequest(`The milestone ${m.name} belongs to another project.`);
}

/** What aiming an item at this milestone, or at none, refuses, read and never written; answers the milestone. Asked by the write, and by an agent's proposal of one (6.2c). */
export async function assertMilestoneFits(db: PrismaTx, ctx: RequestContext, item: WorkItemGateRow, milestoneId: string | null): Promise<MilestoneRow | null> {
    await assertFieldWrite(db, ctx, item, { milestoneId });
    return milestoneId ? assertMilestoneOfProject(db, ctx, milestoneId, item.projectId) : null;
}

/**
 * Aim an item at a milestone of its own project, or clear it (`null`). A
 * single-field change: `If-Match` optional, the version increases.
 */
export async function setWorkItemMilestone(ctx: RequestContext, id: string, input: { milestoneId: string | null }, expectedVersion?: number) {
    await assertCanEditWorkItems(ctx, id);
    await runInPmContext(ctx, (db) => setMilestoneInTx(db, ctx, id, input, expectedVersion));
    return getWorkItem(ctx, id);
}

/** The same write in the caller's transaction, which has asked the key (an approved proposal, 6.2c). */
export async function setMilestoneInTx(db: PrismaTx, ctx: RequestContext, id: string, input: { milestoneId: string | null }, expectedVersion?: number): Promise<void> {
    const v = await visibleProjects(ctx, db);
    await loadWritableItem(db, ctx, v, id);
    await WorkItemRepository.lockForWrite(db, ctx, [id]);
    const item = await loadWritableItem(db, ctx, v, id);
    if (item.milestoneId === input.milestoneId) return;
    const to = await assertMilestoneFits(db, ctx, item, input.milestoneId);
    const count = await WorkItemRepository.updateVersioned(db, ctx, v, id, expectedVersion, { milestoneId: to?.id ?? null });
    if (count === 0) await throwWriteConflict(db, ctx, v, id);
    const say = await auditWords(db, ctx, item.projectId);
    await logEvent(db, ctx, {
        action: 'WORK_ITEM_MILESTONE_CHANGED',
        entityType: 'WorkItem',
        entityId: id,
        details: to ? `Aimed ${keyOf(item)} at milestone ${say(to.name)}` : `Took ${keyOf(item)} off its milestone`,
        detailsJson: { category: 'custom', event: 'milestone_changed', fromMilestoneId: item.milestoneId, toMilestoneId: to?.id ?? null },
        metadata: { fromMilestoneId: item.milestoneId, toMilestoneId: to?.id ?? null },
    });
    recordWorkItemEvent(db, ctx, 'WORK_ITEM_MILESTONE_CHANGED', item, { fromMilestoneId: item.milestoneId, toMilestoneId: to?.id ?? null });
    ringWatchers(db, ctx, id, 'updated', to ? watchPhrase('milestone', { name: to.name }) : watchPhrase('milestoneCleared'));
}
