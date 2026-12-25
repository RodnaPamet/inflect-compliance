/**
 * What a project reports on (Islestone module 7.4b): a status report's
 * definition, with its name, how often it is due, the sections a new draft
 * starts with and who writes it. Who receives the reports comes with their
 * sending (7.4c).
 *
 * - A definition is one project's, its name unique there. It is archived and
 *   restored, never deleted: its filed reports stay readable. Nobody starts a
 *   draft of an archived one; a draft it already has may be finished, and a
 *   filed report of it corrected.
 * - A change reaches the next draft: a report keeps the name and the sections it
 *   was drafted with.
 * - Whoever is named to write it is an active member who may write the project's
 *   reports; the name is a pointer, never a permission (`policies/pm/status-report.ts`
 *   says who files). A member's removal takes their name off.
 * - `next` proposes the next report's dates (`lib/pm/status/report-period.ts`) in
 *   the project's own calendar.
 *
 * An archived project's definitions are read-only, like its items. Every write is
 * audited (`logEvent`, with the transaction client).
 */
import { logEvent } from '@/app-layer/events/audit';
import { orderedSections } from '@/app-layer/domain/pm/status/report-content';
import { fromEpochDay, todayIn } from '@/app-layer/domain/pm/schedule/calendar';
import { visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { assertCanReadStatusReports, assertCanWriteStatusReports } from '@/app-layer/policies/pm/status-report';
import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import { ProjectRepository } from '@/app-layer/repositories/pm/ProjectRepository';
import { StatusReportRepository, type StatusReportDefinitionRow } from '@/app-layer/repositories/pm/StatusReportRepository';
import type { StatusReportDefinitionInput } from '@/app-layer/schemas/pm/status-report.schemas';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { ConflictError, badRequest, notFound } from '@/lib/errors/types';
import { todayClock } from '@/lib/pm/clock';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import { nextReportPeriod } from '@/lib/pm/status/report-period';
import { STATUS_REPORT_DEFINITIONS_MAX, STATUS_REPORT_NAME_MAX, type StatusReportDefinitionData, type StatusReportDefinitionList } from '@/lib/pm/status/report-types';
import { sanitizePlainText } from '@/lib/security/sanitize';

import { dateOnly, assertProjectWritable, preconditionRequired } from './work-item-shared';
import { resolveWorkingCalendars } from './working-calendar';

/** The project, visible to the caller, or a 404. */
export async function loadReportProject(db: PrismaTx, ctx: RequestContext, projectId: string) {
    const project = await ProjectRepository.getVisible(db, ctx, await visibleProjects(ctx, db), projectId);
    if (!project) throw notFound('Project not found');
    return project;
}

/** Today where the project works, and the zone that says so: its team's calendar, as its Status page reads it. */
export async function projectToday(db: PrismaTx, ctx: RequestContext, project: { teamId: string }, now: Date): Promise<{ today: string; timeZone: string }> {
    const { timeZone } = (await resolveWorkingCalendars(db, ctx, [project.teamId])).forTeam(project.teamId);
    return { today: fromEpochDay(todayIn(timeZone, todayClock(timeZone, now))), timeZone };
}

export function versionConflict(currentVersion: number): ConflictError {
    return new ConflictError('This was changed by someone else. Reload and try again.', { reason: 'VERSION_CONFLICT', currentVersion });
}

export async function loadDefinition(db: PrismaTx, ctx: RequestContext, projectId: string, id: string): Promise<StatusReportDefinitionRow> {
    const row = await StatusReportRepository.definition(db, ctx, projectId, id);
    if (!row) throw notFound('Status report not found');
    return row;
}

async function viewOf(db: PrismaTx, ctx: RequestContext, rows: readonly StatusReportDefinitionRow[], projectId: string, today: string): Promise<StatusReportDefinitionData[]> {
    const lastDays = await StatusReportRepository.lastDays(db, ctx, projectId);
    const people = await PmMemberRepository.partiesOf(db, ctx, rows.flatMap((r) => r.ownerUserId ?? []));
    return rows.map((r) => ({
        id: r.id,
        projectId: r.projectId,
        name: r.name,
        frequency: r.frequency,
        sections: orderedSections(r.sections),
        owner: r.ownerUserId ? { userId: r.ownerUserId, name: people.get(r.ownerUserId)?.name ?? null } : null,
        archived: r.archivedAt !== null,
        version: r.version,
        next: nextReportPeriod(r.frequency, today, dateOnly(lastDays.get(r.id))),
        createdAt: r.createdAt.toISOString(),
        updatedAt: r.updatedAt.toISOString(),
    }));
}

function cleanName(raw: string): string {
    const name = sanitizePlainText(raw).replace(/\s+/g, ' ').trim();
    if (!name) throw badRequest('A status report needs a name.');
    if (name.length > STATUS_REPORT_NAME_MAX) throw badRequest(`A status report's name is at most ${STATUS_REPORT_NAME_MAX} characters.`);
    return name;
}

async function assertNameFree(db: PrismaTx, ctx: RequestContext, projectId: string, name: string, exceptId?: string): Promise<void> {
    if (await StatusReportRepository.nameTaken(db, ctx, projectId, name, exceptId)) {
        throw new ConflictError('This project already has a status report with this name.', { reason: 'STATUS_REPORT_NAME_TAKEN' });
    }
}

/** Their membership is read FOR KEY SHARE, so a removal in flight is waited for and seen. */
async function assertWriter(db: PrismaTx, ctx: RequestContext, projectId: string, userId: string | null): Promise<void> {
    if (userId === null || (await PmMemberRepository.lockStatusReportWriters(db, ctx, projectId, [userId])).has(userId)) return;
    throw badRequest('Only an active member who may edit the project can be named to write its status report.', { reason: 'STATUS_REPORT_WRITER' });
}

/** A project's definitions, archived ones included, with the dates each proposes next. */
export async function listStatusReportDefinitions(ctx: RequestContext, projectId: string, now: Date = new Date()): Promise<StatusReportDefinitionList> {
    await assertCanReadStatusReports(ctx);
    return runInPmReadContext(ctx, async (db) => {
        const project = await loadReportProject(db, ctx, projectId);
        const { today } = await projectToday(db, ctx, project, now);
        return { definitions: await viewOf(db, ctx, await StatusReportRepository.definitionsOf(db, ctx, project.id), project.id, today), today };
    });
}

/** One write of a definition: the project visible and writable, its row held (names are unique in it), the definition as it is after. */
async function writeDefinition(ctx: RequestContext, projectId: string, now: Date, write: (db: PrismaTx, project: { id: string; keyPrefix: string }) => Promise<string>): Promise<StatusReportDefinitionData> {
    await assertCanWriteStatusReports(ctx);
    return runInPmContext(ctx, async (db) => {
        const project = await loadReportProject(db, ctx, projectId);
        assertProjectWritable(project);
        await ProjectRepository.lock(db, ctx, project.id);
        const id = await write(db, project);
        const { today } = await projectToday(db, ctx, project, now);
        return (await viewOf(db, ctx, [await loadDefinition(db, ctx, project.id, id)], project.id, today))[0]!;
    });
}

export async function createStatusReportDefinition(ctx: RequestContext, projectId: string, input: StatusReportDefinitionInput, now: Date = new Date()): Promise<StatusReportDefinitionData> {
    return writeDefinition(ctx, projectId, now, async (db, project) => {
        const name = cleanName(input.name);
        if ((await StatusReportRepository.countDefinitions(db, ctx, project.id)) >= STATUS_REPORT_DEFINITIONS_MAX) {
            throw new ConflictError(`A project holds at most ${STATUS_REPORT_DEFINITIONS_MAX} status reports, archived ones included.`, { reason: 'STATUS_REPORT_LIMIT', max: STATUS_REPORT_DEFINITIONS_MAX });
        }
        await assertNameFree(db, ctx, project.id, name);
        await assertWriter(db, ctx, project.id, input.ownerUserId);
        const sections = orderedSections(input.sections);
        const { id } = await StatusReportRepository.createDefinition(db, ctx, project.id, { name, frequency: input.frequency, sections, ownerUserId: input.ownerUserId });
        await logEvent(db, ctx, {
            action: 'STATUS_REPORT_DEFINITION_CREATED',
            entityType: 'StatusReportDefinition',
            entityId: id,
            details: `Set up status report ${name} in project ${project.keyPrefix}`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'StatusReportDefinition', operation: 'created', summary: 'STATUS_REPORT_DEFINITION_CREATED' },
            metadata: { projectId: project.id, frequency: input.frequency, sections, ownerUserId: input.ownerUserId },
        });
        return id;
    });
}

/** Change a definition; `expectedVersion` is the one the form was opened with. */
export async function updateStatusReportDefinition(ctx: RequestContext, projectId: string, id: string, input: StatusReportDefinitionInput, expectedVersion: number | undefined, now: Date = new Date()): Promise<StatusReportDefinitionData> {
    return writeDefinition(ctx, projectId, now, async (db, project) => {
        if (expectedVersion === undefined) throw preconditionRequired();
        await StatusReportRepository.lockDefinition(db, ctx, id);
        const row = await loadDefinition(db, ctx, project.id, id);
        if (row.archivedAt) throw new ConflictError('The status report is archived; restore it to change it.', { reason: 'STATUS_REPORT_ARCHIVED' });
        if (row.version !== expectedVersion) throw versionConflict(row.version);
        const next = { name: cleanName(input.name), frequency: input.frequency, sections: orderedSections(input.sections), ownerUserId: input.ownerUserId };
        const changedFields = (Object.keys(next) as Array<keyof typeof next>).filter((k) => JSON.stringify(next[k]) !== JSON.stringify(row[k]));
        if (changedFields.length === 0) return id;
        if (next.name !== row.name) await assertNameFree(db, ctx, project.id, next.name, id);
        if (next.ownerUserId !== row.ownerUserId) await assertWriter(db, ctx, project.id, next.ownerUserId);
        await StatusReportRepository.updateDefinition(db, ctx, id, next);
        await logEvent(db, ctx, {
            action: 'STATUS_REPORT_DEFINITION_UPDATED',
            entityType: 'StatusReportDefinition',
            entityId: id,
            details: `Changed status report ${next.name} in project ${project.keyPrefix}`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'StatusReportDefinition', operation: 'updated', changedFields, summary: 'STATUS_REPORT_DEFINITION_UPDATED' },
            metadata: { projectId: project.id, changedFields },
        });
        return id;
    });
}

/** Archive a definition, or restore it. */
export async function setStatusReportDefinitionArchived(ctx: RequestContext, projectId: string, id: string, archived: boolean, now: Date = new Date()): Promise<StatusReportDefinitionData> {
    return writeDefinition(ctx, projectId, now, async (db, project) => {
        await StatusReportRepository.lockDefinition(db, ctx, id);
        const row = await loadDefinition(db, ctx, project.id, id);
        if ((row.archivedAt !== null) === archived) return id;
        await StatusReportRepository.updateDefinition(db, ctx, id, { archivedAt: archived ? now : null, archivedByUserId: archived ? ctx.userId : null });
        const action = archived ? 'STATUS_REPORT_DEFINITION_ARCHIVED' : 'STATUS_REPORT_DEFINITION_RESTORED';
        await logEvent(db, ctx, {
            action,
            entityType: 'StatusReportDefinition',
            entityId: id,
            details: `${archived ? 'Archived' : 'Restored'} status report ${row.name} in project ${project.keyPrefix}`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'StatusReportDefinition', operation: 'updated', changedFields: ['archivedAt'], summary: action },
            metadata: { projectId: project.id },
        });
        return id;
    });
}

/** A member's removal: the definitions they were named to write name nobody, one entry by count. In the removal's transaction. */
export async function clearStatusReportsOfRemovedMemberInTx(db: PrismaTx, ctx: RequestContext, member: { userId: string; membershipId: string }): Promise<void> {
    const cleared = await StatusReportRepository.clearOwner(db, ctx, member.userId);
    if (cleared.length === 0) return;
    await logEvent(db, ctx, {
        action: 'STATUS_REPORT_WRITERS_CLEARED_ON_MEMBER_REMOVAL',
        entityType: 'TenantMembership',
        entityId: member.membershipId,
        details: `Took a removed member's name off ${cleared.length} status report(s)`,
        detailsJson: { category: 'entity_lifecycle', entityName: 'StatusReportDefinition', operation: 'updated', changedFields: ['ownerUserId'] },
        // The person, by id only (#5950).
        metadata: { targetUserId: member.userId, definitionIds: cleared.slice(0, 50).map((d) => d.id) },
    });
}
