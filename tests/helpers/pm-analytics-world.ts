/**
 * The workspace the PM analytics suites read (Islestone module A22): an
 * organization holding PM, one workspace, one member per module role, two
 * teams with a project each, and a way to replace an item's record with
 * planted, back-dated rows (the test client's login role writes them;
 * `app_user` holds SELECT alone). The items themselves are made through the
 * usecases.
 */
import type { PrismaClient, Role, WorkflowStateCategory } from '@prisma/client';
import { randomUUID } from 'crypto';

import type { RequestContext } from '@/app-layer/types';
import { createProject } from '@/app-layer/usecases/pm/project';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { createWorkItem } from '@/app-layer/usecases/pm/work-item';
import { listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { setWorkspaceWorkingCalendar } from '@/app-layer/usecases/pm/working-calendar';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { hashForLookup } from '@/lib/security/encryption';

import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from './audit-cleanup';
import { makeRequestContext } from './make-context';

/** The module roles, each with the inflect role that maps to it (owner decision 817); a guest of a project has one of their own (8.4f). */
const INFLECT_ROLE: Record<string, Role> = { OWNER: 'OWNER', ADMIN: 'ADMIN', MEMBER: 'EDITOR', VIEWER: 'READER', GUEST: 'PROJECT_GUEST' };
export type PmRoleName = 'OWNER' | 'ADMIN' | 'MEMBER' | 'VIEWER' | 'GUEST';
export const PM_ROLES: readonly PmRoleName[] = ['OWNER', 'ADMIN', 'MEMBER', 'VIEWER', 'GUEST'];

/** One planted row of an item's record: its picture after a change. */
export interface PlantedRow {
    at: Date;
    category: WorkflowStateCategory;
    projectId?: string;
    teamId?: string;
    deleted?: boolean;
    cycleId?: string | null;
    points?: number | null;
    waitingOn?: string | null;
    /** A firm in a person's place (8.4h). */
    waitingOnFirm?: string;
    /** The due date after the change (7.0). A row that gives none is from before the dates were kept. */
    due?: string | null;
    /** The row of a change of dates alone. */
    datesOnly?: boolean;
}

const dateOf = (day: string | null) => (day === null ? null : new Date(`${day}T00:00:00.000Z`));

export class PmAnalyticsWorld {
    readonly tenantId: string;
    readonly suite = randomUUID().slice(0, 8);
    readonly users: Record<string, string> = {};
    readonly ids: Record<string, string> = {};
    readonly states = {} as Record<WorkflowStateCategory, string>;
    teamId = '';
    otherTeamId = '';
    projectId = '';
    otherProjectId = '';
    typeId = '';
    private organizationId = '';
    private readonly savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;

    constructor(
        readonly prisma: PrismaClient,
        prefix: string,
    ) {
        this.tenantId = `${prefix}-${this.suite}`;
    }

    /** A context of `key` holding `role`'s keys in the module. */
    as(key: string, role: PmRoleName = key.toUpperCase() as PmRoleName): RequestContext {
        const moduleRoles = { PM: role };
        const inflectRole = INFLECT_ROLE[role]!;
        return makeRequestContext(inflectRole, {
            tenantId: this.tenantId,
            tenantSlug: this.tenantId,
            userId: this.users[key],
            heldModules: ['PM'],
            moduleRoles,
            appPermissions: withModuleRoles(getPermissionsForRole(inflectRole), moduleRoles as never),
        });
    }

    async addMember(key: string, role: Role, name?: string): Promise<string> {
        const email = `${key}-${this.tenantId}@example.com`;
        this.users[key] = (await this.prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: name ?? key } })).id;
        await this.prisma.tenantMembership.create({ data: { tenantId: this.tenantId, userId: this.users[key]!, role } });
        return this.users[key]!;
    }

    async open(): Promise<void> {
        const { prisma, tenantId } = this;
        process.env.MODULE_PREVIEW_PM_TENANTS = tenantId;
        this.organizationId = (await prisma.organization.create({ data: { name: `${tenantId}-org`, slug: `${tenantId}-org` } })).id;
        await prisma.tenant.create({ data: { id: tenantId, name: tenantId, slug: tenantId, organizationId: this.organizationId } });
        await prisma.organizationModuleGrant.create({ data: { organizationId: this.organizationId, module: 'PM' } });
        for (const role of PM_ROLES) await this.addMember(role.toLowerCase(), INFLECT_ROLE[role]!);
        const owner = this.as('owner');
        await setWorkspaceWorkingCalendar(owner, { timeZone: 'UTC', workingWeekdays: [1, 2, 3, 4, 5] });
        this.teamId = (await createTeam(owner, { name: 'Core' })).id;
        this.otherTeamId = (await createTeam(owner, { name: 'Edge' })).id;
        for (const s of await prisma.workflowState.findMany({ where: { tenantId, teamId: this.teamId }, orderBy: { sortKey: 'asc' } })) this.states[s.category] ??= s.id;
        this.typeId = (await listWorkItemTypes(owner))[0]!.id;
        this.projectId = (await createProject(owner, { teamId: this.teamId, name: 'Platform', keyPrefix: 'PLT' })).id;
        this.otherProjectId = (await createProject(owner, { teamId: this.otherTeamId, name: 'Mobile', keyPrefix: 'MOB' })).id;
    }

    /** An item of `projectId` whose row now is in `category`, by title. */
    async item(title: string, category: WorkflowStateCategory, projectId = this.projectId): Promise<string> {
        const id = (await createWorkItem(this.as('owner'), { projectId, typeId: this.typeId, title })).id;
        this.ids[title] = id;
        const { teamId } = await this.prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { teamId: true } });
        const state = await this.prisma.workflowState.findFirstOrThrow({ where: { tenantId: this.tenantId, teamId: teamId!, category, archivedAt: null } });
        await this.prisma.workItem.update({ where: { id }, data: { stateId: state.id, stateCategory: category } });
        return id;
    }

    /** Replace an item's record with `rows`, in order. */
    async history(title: string, rows: readonly PlantedRow[]): Promise<void> {
        const workItemId = this.ids[title]!;
        await this.prisma.workItemTransition.deleteMany({ where: { tenantId: this.tenantId, workItemId } });
        let previous: WorkflowStateCategory | null = null;
        let previousDue: string | null = null;
        for (const r of rows) {
            await this.prisma.workItemTransition.create({
                data: {
                    tenantId: this.tenantId,
                    workItemId,
                    projectId: r.projectId ?? this.projectId,
                    teamId: r.teamId ?? this.teamId,
                    stateId: this.states[r.category],
                    stateCategory: r.category,
                    fromStateCategory: previous,
                    cycleId: r.cycleId ?? null,
                    waitingOnUserId: r.waitingOn ?? null,
                    waitingOnFirmId: r.waitingOnFirm ?? null,
                    deleted: r.deleted ?? false,
                    estimatePoints: r.points ?? null,
                    ...(r.due === undefined ? {} : { datesRecorded: true, dueDate: dateOf(r.due), fromDueDate: dateOf(previousDue), datesOnly: r.datesOnly ?? false }),
                    at: r.at,
                },
            });
            previous = r.category;
            previousDue = r.due ?? null;
        }
    }

    async close(): Promise<void> {
        const { prisma, tenantId } = this;
        if (this.savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
        else process.env.MODULE_PREVIEW_PM_TENANTS = this.savedFlag;
        await deleteAuditRowsForTenants(prisma, [tenantId]);
        await prisma.tenant.updateMany({ where: { id: tenantId }, data: { deletedAt: new Date() } });
        await prisma.workItem.updateMany({ where: { tenantId }, data: { assigneeId: null, waitingOnUserId: null, cycleId: null, milestoneId: null } });
        await prisma.notification.deleteMany({ where: { tenantId } });
        await prisma.notificationOutbox.deleteMany({ where: { tenantId } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId } });
        await prisma.tenant.deleteMany({ where: { id: tenantId } });
        await deleteOrgAuditRowsForOrganizations(prisma, [this.organizationId]);
        await prisma.organization.deleteMany({ where: { id: this.organizationId } });
        await deleteAuditRowsForUsers(prisma, Object.values(this.users));
        await prisma.user.deleteMany({ where: { id: { in: Object.values(this.users) } } });
        await prisma.$disconnect();
    }
}
