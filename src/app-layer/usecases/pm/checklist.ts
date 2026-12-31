/**
 * The PM module's checklists (Islestone module A33a; Islestone's
 * `usecases/checklist.ts`, sub-phase 4.5a, same licensor; its owner decisions
 * 466 to 468 and ADR 0018).
 *
 * - A checklist is the workspace's (`projectId` null) or one project's: a
 *   name unique in its scope (archived included), an optional default
 *   recipient list for its records, and its versions.
 * - **Versions never change** (decision 468). A create writes version 1; a save
 *   (`PUT`, with the current version number in `If-Match`) writes version N+1
 *   whole, in one transaction, under the checklist's row lock. A save whose
 *   content equals the current version's writes no version
 *   (`versionSaved: false`). Keys carry "the same section" and "the same check"
 *   across versions (`planChecklistVersion`).
 * - **Keys** (decision 467, `policies/pm/checklist.ts`): the routes are split by
 *   scope so each carries its key literally; a checklist named under the wrong
 *   scope is a 404.
 * - Archived, restored, never deleted. An archived checklist and an archived
 *   project's checklists are read-only.
 * - Text is sanitised before it is stored; the description and guidance are
 *   encrypted (the manifest). Audit entries name ids, numbers and hashes,
 *   never a name, a description or guidance.
 */
import { randomUUID } from 'node:crypto';

import { planChecklistVersion, type PlannedVersion, type PreviousKeys } from '@/app-layer/domain/pm/checklist-version';
import { logEvent } from '@/app-layer/events/audit';
import { assertCanManageChecklistsOf, assertCanReadChecklists } from '@/app-layer/policies/pm/checklist';
import { visibleProjects, type ProjectVisibility } from '@/app-layer/policies/pm/project-visibility';
import { ChecklistRepository, type ChecklistRow, type ChecklistScope, type ChecklistVersionContentRows } from '@/app-layer/repositories/pm/ChecklistRepository';
import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import { ProjectRepository } from '@/app-layer/repositories/pm/ProjectRepository';
import { RecipientListRepository } from '@/app-layer/repositories/pm/RecipientListRepository';
import { WorkItemTypeRepository } from '@/app-layer/repositories/pm/WorkItemTypeRepository';
import type { ProjectTemplateChecklist } from '@/app-layer/schemas/pm/template.schemas';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { ConflictError, badRequest, notFound } from '@/lib/errors/types';
import {
    CHECKLIST_DESCRIPTION_MAX,
    CHECKLIST_NAME_MAX,
    type ChecklistContentInput,
    type ChecklistData,
    type ChecklistSaveResult,
    type ChecklistSectionData,
    type ChecklistSummary,
    type ChecklistVersionData,
    type ChecklistVersionSummary,
} from '@/lib/pm/checklists/types';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import { sanitizePlainText } from '@/lib/security/sanitize';

import { refuseForSeat } from './person-refusal';
import { assertProjectWritable, preconditionRequired } from './work-item-shared';

// ─── Shapes ─────────────────────────────────────────────────────────────────

function toSummary(row: ChecklistRow): ChecklistSummary {
    return {
        id: row.id,
        projectId: row.projectId,
        name: row.name,
        currentVersionNumber: row.currentVersionNumber,
        recipientListId: row.recipientListId,
        archived: row.archivedAt !== null,
        createdByUserId: row.createdByUserId,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
    };
}

function toVersionData(rows: ChecklistVersionContentRows): ChecklistVersionData {
    const bySection = new Map<string, ChecklistSectionData['checks']>();
    for (const c of rows.checks) {
        const list = bySection.get(c.sectionId) ?? [];
        list.push({
            checkKey: c.checkKey,
            title: c.title,
            guidance: c.guidanceText,
            evidenceRequired: c.evidenceRequired,
            failNeedsWorkItem: c.failNeedsWorkItem,
            notApplicableAllowed: c.notApplicableAllowed,
            workItemTypeId: c.workItemTypeId,
        });
        bySection.set(c.sectionId, list);
    }
    return {
        number: rows.version.number,
        name: rows.version.name,
        description: rows.version.description,
        contentHash: rows.version.contentHash,
        createdByUserId: rows.version.createdByUserId,
        createdAt: rows.version.createdAt.toISOString(),
        sections: rows.sections.map((s) => ({
            sectionKey: s.sectionKey,
            title: s.title,
            signOffRequired: s.signOffRequired,
            defaultSignerUserId: s.defaultSignerUserId,
            checks: bySection.get(s.id) ?? [],
        })),
    };
}

async function loadVersion(db: PrismaTx, ctx: RequestContext, checklistId: string, number: number): Promise<ChecklistVersionData> {
    const rows = await ChecklistRepository.getVersionContent(db, ctx, checklistId, number);
    if (!rows) throw notFound('Checklist version not found');
    return toVersionData(rows);
}

// ─── Text ───────────────────────────────────────────────────────────────────

function oneLine(raw: string): string {
    return sanitizePlainText(raw).replace(/[\r\n\t]+/g, ' ').trim();
}

function cleanName(raw: string): string {
    const name = oneLine(raw);
    if (!name) throw badRequest('A checklist needs a name.', { reason: 'CHECKLIST_NAME_REQUIRED' });
    if (name.length > CHECKLIST_NAME_MAX) throw badRequest(`A checklist name is at most ${CHECKLIST_NAME_MAX} characters.`, { reason: 'CHECKLIST_NAME_TOO_LONG' });
    return name;
}

function cleanText(raw: string | null | undefined): string | null {
    if (raw === null || raw === undefined) return null;
    const text = sanitizePlainText(raw).trim();
    return text || null;
}

/** The editor's content, every text sanitised. */
function cleanContent(input: ChecklistContentInput): ChecklistContentInput & { description: string | null } {
    const description = cleanText(input.description);
    if (description && description.length > CHECKLIST_DESCRIPTION_MAX) {
        throw badRequest(`A description is at most ${CHECKLIST_DESCRIPTION_MAX} characters.`, { reason: 'DESCRIPTION_TOO_LONG' });
    }
    return {
        name: cleanName(input.name),
        description,
        recipientListId: input.recipientListId ?? null,
        sections: input.sections.map((s) => ({
            ...s,
            title: oneLine(s.title),
            checks: s.checks.map((c) => ({ ...c, title: oneLine(c.title), guidance: cleanText(c.guidance) })),
        })),
    };
}

// ─── Scope ──────────────────────────────────────────────────────────────────

/** The project of a project scope, visible, or a 404. `null` is the workspace. */
async function loadScope(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, projectId: string | null) {
    if (projectId === null) return null;
    const project = await ProjectRepository.getVisible(db, ctx, v, projectId);
    if (!project) throw notFound('Project not found');
    return project;
}

/** A checklist the caller may read (a project's only while the project is visible), or a 404. */
async function loadReadable(db: PrismaTx, ctx: RequestContext, checklistId: string): Promise<ChecklistRow> {
    const row = await ChecklistRepository.getById(db, ctx, checklistId);
    if (!row) throw notFound('Checklist not found');
    if (row.projectId !== null && !(await ProjectRepository.getVisible(db, ctx, await visibleProjects(ctx, db), row.projectId))) {
        throw notFound('Checklist not found');
    }
    return row;
}

/** Open a write on one scope: the project (visible, not archived) and the scope's lock. */
async function openScopeWrite(db: PrismaTx, ctx: RequestContext, projectId: string | null) {
    const project = await loadScope(db, ctx, await visibleProjects(ctx, db), projectId);
    if (project) assertProjectWritable(project);
    await ChecklistRepository.lockScope(db, ctx, projectId);
    return project;
}

/** A checklist of this scope, locked, or a 404 (one of another scope is not this scope's). */
async function lockChecklist(db: PrismaTx, ctx: RequestContext, projectId: string | null, checklistId: string): Promise<ChecklistRow> {
    if (!(await ChecklistRepository.lockById(db, ctx, checklistId))) throw notFound('Checklist not found');
    const row = await ChecklistRepository.getById(db, ctx, checklistId);
    if (!row || row.projectId !== projectId) throw notFound('Checklist not found');
    return row;
}

function nameTaken(projectId: string | null): never {
    throw new ConflictError(
        projectId ? 'This project already has a checklist with that name.' : 'The workspace already has a checklist with that name.',
        { reason: 'CHECKLIST_NAME_TAKEN' },
    );
}

function assertOpen(row: ChecklistRow) {
    if (row.archivedAt) throw new ConflictError('The checklist is archived; restore it to change it.', { reason: 'CHECKLIST_ARCHIVED' });
}

// ─── What a version may name ──────────────────────────────────────────────

/** Islestone's rule 14: a workspace checklist names a workspace list; a project's, the workspace's or its own project's. */
async function assertListUsable(db: PrismaTx, ctx: RequestContext, projectId: string | null, listId: string) {
    const list = await RecipientListRepository.getById(db, ctx, listId);
    const usable = list !== null && list.archivedAt === null && (list.projectId === null || list.projectId === projectId);
    if (!usable) {
        throw badRequest(
            projectId === null
                ? 'A workspace checklist names a live recipient list of the workspace.'
                : 'A project checklist names a live recipient list of the workspace or of its project.',
            { reason: 'RECIPIENT_LIST_NOT_USABLE' },
        );
    }
}

/** Every failure-item type a version names is a live type of the workspace. */
async function assertTypesExist(db: PrismaTx, ctx: RequestContext, typeIds: readonly string[]) {
    if (typeIds.length === 0) return;
    const live = new Set((await WorkItemTypeRepository.list(db, ctx)).map((t) => t.id));
    const missing = typeIds.filter((id) => !live.has(id));
    if (missing.length > 0) throw badRequest('A check names a work item type that does not exist or is archived.', { reason: 'CHECKLIST_TYPE_NOT_FOUND', typeIds: missing });
}

/**
 * A suggested signer (a project checklist only): an ACTIVE member who reads
 * checklists and sees the project, their membership read `FOR KEY SHARE` so a
 * removal in flight is waited for. Only one who is newly named is asked about: a
 * signer the version before names stays until somebody chooses another (8.1d), and is
 * asked about again as a record starts.
 */
async function assertSignersEligible(db: PrismaTx, ctx: RequestContext, projectId: string | null, signerIds: readonly string[]) {
    if (signerIds.length === 0) return;
    if (projectId === null) {
        throw badRequest('A suggested signer is named only on a project checklist.', { reason: 'SIGNER_PROJECT_ONLY' });
    }
    const eligible = await PmMemberRepository.checklistReadersAmong(db, ctx, projectId, signerIds, true);
    const refused = signerIds.filter((id) => !eligible.has(id));
    if (refused.length > 0) {
        await refuseForSeat(db, ctx, refused, { reason: 'SIGNER_NOT_ELIGIBLE', userIds: refused });
        throw badRequest('A suggested signer must be an active member who reads checklists and sees the project.', { reason: 'SIGNER_NOT_ELIGIBLE', userIds: refused });
    }
}

async function planFor(db: PrismaTx, ctx: RequestContext, projectId: string | null, content: ChecklistContentInput & { description: string | null }, previous: PreviousKeys | null, signersBefore: ReadonlySet<string> = new Set()): Promise<PlannedVersion> {
    const plan = planChecklistVersion(content, previous, () => randomUUID());
    await assertTypesExist(db, ctx, plan.workItemTypeIds);
    // Whoever stays is locked too, so a removal in flight is waited for and seen.
    const staying = await PmMemberRepository.lockMembers(db, ctx, plan.signerUserIds.filter((id) => signersBefore.has(id)));
    await assertSignersEligible(db, ctx, projectId, plan.signerUserIds.filter((id) => !staying.has(id)));
    return plan;
}

// ─── Reads ──────────────────────────────────────────────────────────────────

export interface ListChecklistsQuery {
    /** One project's own checklists. */
    projectId?: string;
    /** The workspace's own checklists. */
    workspaceOnly?: boolean;
    includeArchived?: boolean;
}

/** The workspace's checklists and every visible project's (the Checklists tab), or one scope's. */
export async function listChecklists(ctx: RequestContext, query: ListChecklistsQuery = {}): Promise<ChecklistSummary[]> {
    await assertCanReadChecklists(ctx);
    return runInPmReadContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        let scope: ChecklistScope;
        if (query.projectId) {
            const project = await loadScope(db, ctx, v, query.projectId);
            scope = { kind: 'project', projectId: project!.id };
        } else if (query.workspaceOnly) {
            scope = { kind: 'workspace' };
        } else {
            const projects = await ProjectRepository.list(db, ctx, v, { includeArchived: true });
            scope = { kind: 'readable', projectIds: projects.map((p) => p.id) };
        }
        return (await ChecklistRepository.list(db, ctx, scope, { includeArchived: query.includeArchived })).map(toSummary);
    });
}

/** A project a checklist may belong to, as the pages name it. */
export interface ChecklistProjectRef {
    id: string;
    name: string;
    keyPrefix: string;
    archived: boolean;
    isPrivate: boolean;
}

/** The visible projects (archived included), for the pages' scope column and project lookups. */
export async function listChecklistProjects(ctx: RequestContext): Promise<ChecklistProjectRef[]> {
    await assertCanReadChecklists(ctx);
    return runInPmReadContext(ctx, async (db) =>
        (await ProjectRepository.list(db, ctx, await visibleProjects(ctx, db), { includeArchived: true })).map((p) => ({
            id: p.id,
            name: p.name,
            keyPrefix: p.keyPrefix,
            archived: p.archivedAt !== null,
            isPrivate: p.isPrivate,
        })),
    );
}

/** One checklist (either scope) with its current version. */
export async function getChecklist(ctx: RequestContext, checklistId: string): Promise<ChecklistData> {
    await assertCanReadChecklists(ctx);
    return runInPmReadContext(ctx, async (db) => {
        const row = await loadReadable(db, ctx, checklistId);
        return { ...toSummary(row), current: await loadVersion(db, ctx, row.id, row.currentVersionNumber) };
    });
}

/** A checklist's versions, newest first (read-only). */
export async function listChecklistVersions(ctx: RequestContext, checklistId: string): Promise<ChecklistVersionSummary[]> {
    await assertCanReadChecklists(ctx);
    return runInPmReadContext(ctx, async (db) => {
        const row = await loadReadable(db, ctx, checklistId);
        return (await ChecklistRepository.listVersions(db, ctx, row.id)).map((v) => ({
            number: v.number,
            name: v.name,
            contentHash: v.contentHash,
            sectionCount: v.sectionCount,
            checkCount: v.checkCount,
            createdByUserId: v.createdByUserId,
            createdAt: v.createdAt.toISOString(),
        }));
    });
}

/** One version of a checklist, whole. */
export async function getChecklistVersion(ctx: RequestContext, checklistId: string, number: number): Promise<ChecklistVersionData> {
    await assertCanReadChecklists(ctx);
    return runInPmReadContext(ctx, async (db) => {
        const row = await loadReadable(db, ctx, checklistId);
        return loadVersion(db, ctx, row.id, number);
    });
}

// ─── Writes ─────────────────────────────────────────────────────────────────

/** Create a checklist and its version 1, in one transaction. */
export async function createChecklist(ctx: RequestContext, projectId: string | null, input: ChecklistContentInput): Promise<ChecklistSaveResult> {
    await assertCanManageChecklistsOf(ctx, projectId);
    const content = cleanContent(input);
    return runInPmContext(ctx, async (db) => {
        await openScopeWrite(db, ctx, projectId);
        if (await ChecklistRepository.nameTaken(db, ctx, projectId, content.name)) nameTaken(projectId);
        if (content.recipientListId) await assertListUsable(db, ctx, projectId, content.recipientListId);
        const plan = await planFor(db, ctx, projectId, content, null);
        const row = await ChecklistRepository.create(db, ctx, { projectId, name: content.name, recipientListId: content.recipientListId ?? null });
        await ChecklistRepository.insertVersion(db, ctx, row.id, 1, plan);
        await logEvent(db, ctx, {
            action: 'CHECKLIST_CREATED',
            entityType: 'Checklist',
            entityId: row.id,
            details: projectId ? 'Created a project checklist' : 'Created a workspace checklist',
            detailsJson: { category: 'entity_lifecycle', entityName: 'Checklist', operation: 'created', summary: 'CHECKLIST_CREATED' },
            metadata: { projectId, versionNumber: 1, contentHash: plan.contentHash, recipientListId: row.recipientListId },
        });
        return { checklist: { ...toSummary(row), current: await loadVersion(db, ctx, row.id, 1) }, versionSaved: true };
    });
}

/**
 * Save a checklist: version N+1 when the content changed (`expectedVersion`
 * must be the current number, 409 `VERSION_CONFLICT` otherwise, 428 when it
 * is missing), and the default recipient list, which is the checklist's and
 * not a version's. Checklist records started on an older version stay on it
 * until a person moves them.
 */
export async function saveChecklistVersion(
    ctx: RequestContext,
    projectId: string | null,
    checklistId: string,
    input: ChecklistContentInput,
    expectedVersion: number | undefined,
): Promise<ChecklistSaveResult> {
    await assertCanManageChecklistsOf(ctx, projectId, checklistId);
    if (expectedVersion === undefined) throw preconditionRequired();
    const content = cleanContent(input);
    return runInPmContext(ctx, async (db) => {
        await openScopeWrite(db, ctx, projectId);
        const row = await lockChecklist(db, ctx, projectId, checklistId);
        assertOpen(row);
        if (row.currentVersionNumber !== expectedVersion) {
            throw new ConflictError('The checklist was saved by someone else since you opened it.', {
                reason: 'VERSION_CONFLICT',
                version: row.currentVersionNumber,
            });
        }
        if (content.name !== row.name && (await ChecklistRepository.nameTaken(db, ctx, projectId, content.name, row.id))) nameTaken(projectId);
        const listChanged = (content.recipientListId ?? null) !== row.recipientListId;
        if (listChanged && content.recipientListId) await assertListUsable(db, ctx, projectId, content.recipientListId);

        const current = await ChecklistRepository.getVersionContent(db, ctx, row.id, row.currentVersionNumber);
        const previous: PreviousKeys = current
            ? { sectionKeys: new Set(current.sections.map((s) => s.sectionKey)), checkKeys: new Set(current.checks.map((c) => c.checkKey)) }
            : { sectionKeys: new Set(), checkKeys: new Set() };
        const signersBefore = new Set((current?.sections ?? []).flatMap((s) => (s.defaultSignerUserId ? [s.defaultSignerUserId] : [])));
        const plan = await planFor(db, ctx, projectId, content, previous, signersBefore);
        const versionSaved = !current || plan.contentHash !== current.version.contentHash;

        const number = versionSaved ? row.currentVersionNumber + 1 : row.currentVersionNumber;
        if (versionSaved) await ChecklistRepository.insertVersion(db, ctx, row.id, number, plan);
        let after = row;
        if (versionSaved || listChanged) {
            after = await ChecklistRepository.update(db, ctx, row.id, {
                ...(versionSaved ? { currentVersionNumber: number, name: plan.name } : {}),
                ...(listChanged ? { recipientListId: content.recipientListId ?? null } : {}),
            });
        }
        if (versionSaved) {
            await logEvent(db, ctx, {
                action: 'CHECKLIST_VERSION_SAVED',
                entityType: 'Checklist',
                entityId: row.id,
                details: `Saved version ${number} of a checklist`,
                detailsJson: { category: 'entity_lifecycle', entityName: 'ChecklistVersion', operation: 'created', summary: 'CHECKLIST_VERSION_SAVED' },
                metadata: { projectId, versionNumber: number, previousVersionNumber: row.currentVersionNumber, contentHash: plan.contentHash },
            });
        }
        if (listChanged) {
            await logEvent(db, ctx, {
                action: 'CHECKLIST_UPDATED',
                entityType: 'Checklist',
                entityId: row.id,
                details: 'Changed a checklist\'s default recipient list',
                detailsJson: { category: 'entity_lifecycle', entityName: 'Checklist', operation: 'updated', changedFields: ['recipientListId'] },
                metadata: { projectId, recipientListId: after.recipientListId, previousRecipientListId: row.recipientListId },
            });
        }
        return { checklist: { ...toSummary(after), current: await loadVersion(db, ctx, row.id, after.currentVersionNumber) }, versionSaved };
    });
}

/** Archive a checklist, which then starts no record, or restore it: never deleted. */
export async function setChecklistArchived(ctx: RequestContext, projectId: string | null, checklistId: string, archived: boolean): Promise<ChecklistSummary> {
    await assertCanManageChecklistsOf(ctx, projectId, checklistId);
    return runInPmContext(ctx, async (db) => {
        await openScopeWrite(db, ctx, projectId);
        const row = await lockChecklist(db, ctx, projectId, checklistId);
        if ((row.archivedAt !== null) === archived) return toSummary(row);
        const after = await ChecklistRepository.update(db, ctx, row.id, archived ? { archivedAt: new Date(), archivedByUserId: ctx.userId } : { archivedAt: null, archivedByUserId: null });
        await logEvent(db, ctx, {
            action: archived ? 'CHECKLIST_ARCHIVED' : 'CHECKLIST_RESTORED',
            entityType: 'Checklist',
            entityId: row.id,
            details: archived ? 'Archived a checklist' : 'Restored a checklist',
            detailsJson: { category: 'entity_lifecycle', entityName: 'Checklist', operation: archived ? 'updated' : 'restored', changedFields: ['archivedAt'] },
            metadata: { projectId },
        });
        return toSummary(after);
    });
}

// ─── Project templates ──────────────────────────────────────────────────────

/** A template's checklist with every text sanitised, before it is serialised. */
export function sanitizedTemplateChecklist(c: ProjectTemplateChecklist): ProjectTemplateChecklist {
    return {
        name: oneLine(c.name) || 'Untitled',
        description: cleanText(c.description),
        recipientListName: c.recipientListName ? oneLine(c.recipientListName) || null : null,
        sections: c.sections.map((s) => ({
            title: oneLine(s.title) || 'Untitled',
            signOffRequired: s.signOffRequired,
            checks: s.checks.map((k) => ({
                title: oneLine(k.title) || 'Untitled',
                guidance: cleanText(k.guidance),
                evidenceRequired: k.evidenceRequired,
                failNeedsWorkItem: k.failNeedsWorkItem,
                notApplicableAllowed: k.notApplicableAllowed,
                workItemTypeName: k.workItemTypeName ? oneLine(k.workItemTypeName) || null : null,
            })),
        })),
    };
}

/**
 * A project's live checklists as a template carries them (Islestone's rule 13): each
 * current version by value, failure-item types by name, the default list by
 * name only when it is a workspace list; no keys and no suggested signer
 * (a template names no member). At most `limit`, by name.
 */
export async function captureProjectChecklists(db: PrismaTx, ctx: RequestContext, projectId: string, limit: number): Promise<ProjectTemplateChecklist[]> {
    const rows = (await ChecklistRepository.list(db, ctx, { kind: 'project', projectId })).slice(0, limit);
    if (rows.length === 0) return [];
    const [types, lists] = await Promise.all([
        WorkItemTypeRepository.list(db, ctx, { includeArchived: true }),
        RecipientListRepository.list(db, ctx, { kind: 'workspace' }),
    ]);
    const typeName = new Map(types.map((t) => [t.id, t.name]));
    const listName = new Map(lists.map((l) => [l.id, l.name]));
    const out: ProjectTemplateChecklist[] = [];
    for (const row of rows) {
        // guardrail-allow: n+1 — a template's checklists, at most TEMPLATE_LIMITS.checklists (20), three bounded reads each.
        const version = await loadVersion(db, ctx, row.id, row.currentVersionNumber);
        out.push({
            name: version.name,
            description: version.description,
            recipientListName: row.recipientListId ? listName.get(row.recipientListId) ?? null : null,
            sections: version.sections.map((s) => ({
                title: s.title,
                signOffRequired: s.signOffRequired,
                checks: s.checks.map((k) => ({
                    title: k.title,
                    guidance: k.guidance,
                    evidenceRequired: k.evidenceRequired,
                    failNeedsWorkItem: k.failNeedsWorkItem,
                    notApplicableAllowed: k.notApplicableAllowed,
                    workItemTypeName: k.workItemTypeId ? typeName.get(k.workItemTypeId) ?? null : null,
                })),
            })),
        });
    }
    return out;
}

/**
 * Make a template's checklists in the project just created, in the create's
 * transaction (Islestone's rule 13), each its version 1. A name taken twice, a type or a
 * list the workspace no longer holds, and a checklist that no longer plans
 * (an empty section) are skipped and named (`checklist:<name>`,
 * `type:<name>`, `recipientList:<name>`), never silently dropped. Using a
 * template takes `pm_projects.create`, which is what this asks.
 */
export async function applyTemplateChecklistsInTx(
    db: PrismaTx,
    ctx: RequestContext,
    projectId: string,
    /** Null: the built-in sample project's (8.2). */
    projectTemplateId: string | null,
    checklists: readonly ProjectTemplateChecklist[],
    liveTypes: ReadonlyArray<{ id: string; name: string }>,
    skipped: string[],
): Promise<number> {
    if (checklists.length === 0) return 0;
    const typeByName = new Map(liveTypes.map((t) => [t.name, t.id]));
    const listByName = new Map((await RecipientListRepository.list(db, ctx, { kind: 'workspace' })).map((l) => [l.name, l.id]));
    const names = new Set<string>();
    let made = 0;
    for (const c of checklists) {
        if (names.has(c.name)) {
            skipped.push(`checklist:${c.name}`);
            continue;
        }
        names.add(c.name);
        const content: ChecklistContentInput & { description: string | null } = {
            name: c.name,
            description: c.description,
            sections: c.sections.map((s) => ({
                title: s.title,
                signOffRequired: s.signOffRequired,
                checks: s.checks.map((k) => {
                    let workItemTypeId: string | null = null;
                    if (k.workItemTypeName) {
                        workItemTypeId = typeByName.get(k.workItemTypeName) ?? null;
                        if (!workItemTypeId) skipped.push(`type:${k.workItemTypeName}`);
                    }
                    return { ...k, workItemTypeId };
                }),
            })),
        };
        let plan: PlannedVersion;
        try {
            plan = planChecklistVersion(content, null, () => randomUUID());
        } catch {
            skipped.push(`checklist:${c.name}`);
            continue;
        }
        let recipientListId: string | null = null;
        if (c.recipientListName) {
            recipientListId = listByName.get(c.recipientListName) ?? null;
            if (!recipientListId) skipped.push(`recipientList:${c.recipientListName}`);
        }
        // guardrail-allow: n+1 — a template's checklists, at most TEMPLATE_LIMITS.checklists (20).
        const row = await ChecklistRepository.create(db, ctx, { projectId, name: c.name, recipientListId });
        await ChecklistRepository.insertVersion(db, ctx, row.id, 1, plan);
        await logEvent(db, ctx, {
            action: 'CHECKLIST_CREATED',
            entityType: 'Checklist',
            entityId: row.id,
            details: projectTemplateId ? 'Created a project checklist from a project template' : 'Created the checklist of the sample project',
            detailsJson: { category: 'entity_lifecycle', entityName: 'Checklist', operation: 'created', summary: 'CHECKLIST_CREATED' },
            metadata: { projectId, projectTemplateId, versionNumber: 1, contentHash: plan.contentHash, recipientListId },
        });
        made++;
    }
    return made;
}
