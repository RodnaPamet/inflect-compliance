/**
 * Two workspaces for the PM public API's suites (Islestone module A37b): each
 * with a team, a project, a second project, a cycle, a milestone, a label and a
 * custom field; the keys are made through `createApiKey`, and a call goes
 * through the route file `V1_ROUTES` names.
 */
import { randomUUID } from 'node:crypto';
import path from 'node:path';

import type { PrismaClient, Role } from '@prisma/client';
import { NextRequest } from 'next/server';

import type { RequestContext } from '@/app-layer/types';
import { createApiKey } from '@/app-layer/usecases/api-keys';
import { createCustomField } from '@/app-layer/usecases/pm/custom-field';
import { createCycle } from '@/app-layer/usecases/pm/cycle';
import { createLabel } from '@/app-layer/usecases/pm/label';
import { createMilestone } from '@/app-layer/usecases/pm/milestone';
import { createProject } from '@/app-layer/usecases/pm/project';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { routeFileOf, V1_ROUTES, type V1Route } from '@/lib/pm/api/v1/routes';
import { hashForLookup } from '@/lib/security/encryption';

import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from './audit-cleanup';
import { makeRequestContext } from './make-context';

/** One workspace of the pair, and what its owner made. */
export interface ApiSide {
    ctx: RequestContext;
    tenantId: string;
    teamId: string;
    typeId: string;
    projectId: string;
    otherProjectId: string;
    cycleId: string;
    milestoneId: string;
    labelId: string;
    fieldId: string;
}

export interface ApiAnswer {
    status: number;
    body: Record<string, unknown>;
    headers: Headers;
    /** The refusal's reason, or its code. */
    why: string | undefined;
}

export interface ApiCall {
    params?: Record<string, string>;
    body?: unknown;
    /** The body as sent, when not `body` as JSON. */
    raw?: string;
    headers?: Record<string, string>;
    query?: string;
}

type Handler = (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;

export function v1Route(operationId: string): V1Route {
    const route = V1_ROUTES.find((r) => r.operationId === operationId);
    if (!route) throw new Error(`no v1 route ${operationId}`);
    return route;
}

export class PmApiWorld {
    a!: ApiSide;
    b!: ApiSide;
    readonly users: Record<string, string> = {};
    private orgId = '';
    private readonly savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;

    constructor(
        readonly prisma: PrismaClient,
        readonly suite: string,
    ) {}

    private get ids(): [string, string] {
        return [`${this.suite}-a`, `${this.suite}-b`];
    }

    as(who: string, tenantId: string, pmRole = 'OWNER', role: Role = 'OWNER'): RequestContext {
        const moduleRoles = { PM: pmRole };
        return makeRequestContext(role, {
            tenantId,
            tenantSlug: tenantId,
            userId: this.users[who],
            heldModules: ['PM'],
            moduleRoles,
            appPermissions: withModuleRoles(getPermissionsForRole(role), moduleRoles as never),
        });
    }

    async person(who: string, tenantId: string, role: Role): Promise<void> {
        const email = `${this.suite}-${who}@example.com`;
        this.users[who] = (await this.prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: who } })).id;
        await this.prisma.tenantMembership.create({ data: { tenantId, userId: this.users[who]!, role } });
    }

    async build(): Promise<void> {
        const [a, b] = this.ids;
        process.env.MODULE_PREVIEW_PM_TENANTS = `${a},${b}`;
        this.orgId = (await this.prisma.organization.create({ data: { name: this.suite, slug: this.suite } })).id;
        await this.prisma.tenant.createMany({ data: [a, b].map((id) => ({ id, name: id, slug: id, organizationId: this.orgId })) });
        await this.prisma.organizationModuleGrant.create({ data: { organizationId: this.orgId, module: 'PM' } });
        await this.person('olive', a, 'OWNER');
        await this.person('bea', b, 'OWNER');
        this.a = await this.side(this.as('olive', a), 'APA');
        this.b = await this.side(this.as('bea', b), 'APB');
    }

    private async side(ctx: RequestContext, prefix: string): Promise<ApiSide> {
        const teamId = (await createTeam(ctx, { name: `Team ${prefix}` })).id;
        const typeId = (await listWorkItemTypes(ctx))[0]!.id;
        const projectId = (await createProject(ctx, { teamId, name: 'Launch plan', keyPrefix: prefix })).id;
        const otherProjectId = (await createProject(ctx, { teamId, name: 'Elsewhere', keyPrefix: `${prefix}X` })).id;
        const cycle = await createCycle(ctx, { teamId, startsOn: '2049-01-04', endsOn: '2049-01-17' });
        const milestone = await createMilestone(ctx, projectId, { name: 'Launch' });
        const label = await createLabel(ctx, { name: `Billing ${prefix}` });
        const field = await createCustomField(ctx, projectId, { name: 'Notes', type: 'TEXT' });
        return { ctx, tenantId: ctx.tenantId, teamId, typeId, projectId, otherProjectId, cycleId: cycle.id, milestoneId: milestone.id, labelId: label.id, fieldId: field.id };
    }

    /** A key's secret, made as its creator makes one. */
    async key(ctx: RequestContext, scopes: readonly string[], projectIds?: string[]): Promise<string> {
        const input = { name: `key ${randomUUID().slice(0, 8)}`, scopes: [...scopes], ...(projectIds ? { moduleLimits: { PM: { projectIds } } } : {}) };
        return (await createApiKey(ctx, input as never)).plaintext;
    }

    /** Call a row's own route file, as the server does, in workspace `tenantId`. */
    async call(operationId: string, secret: string | null, call: ApiCall = {}, tenantId = this.a.tenantId): Promise<ApiAnswer> {
        const route = v1Route(operationId);
        const params = { tenantSlug: tenantId, ...call.params };
        const at = route.path.replace(/\{([^}]+)\}/g, (_m, name: string) => (params as Record<string, string>)[name]!);
        const raw = call.raw ?? (call.body === undefined ? undefined : JSON.stringify(call.body));
        const headers = { ...(secret ? { authorization: `Bearer ${secret}` } : {}), ...(raw === undefined ? {} : { 'content-type': 'application/json' }), ...call.headers };
        const req = new NextRequest(`http://localhost/api/t/${tenantId}/pm/v1${at}${call.query ?? ''}`, { method: route.method, headers, ...(raw === undefined ? {} : { body: raw }) });
        const handler = ((await import(path.join(process.cwd(), routeFileOf(route.path)))) as Record<string, Handler>)[route.method]!;
        const res = await handler(req, { params: Promise.resolve(params) });
        const body = (await res.json()) as Record<string, unknown>;
        const error = body.error as { code?: string; details?: { reason?: string } } | undefined;
        return { status: res.status, body, headers: res.headers, why: error?.details?.reason ?? error?.code };
    }

    async destroy(): Promise<void> {
        if (this.savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
        else process.env.MODULE_PREVIEW_PM_TENANTS = this.savedFlag;
        const tenantId = { in: this.ids };
        const userIds = Object.values(this.users);
        await deleteAuditRowsForTenants(this.prisma, this.ids);
        await this.prisma.tenantApiKey.deleteMany({ where: { tenantId } });
        await this.prisma.tenant.updateMany({ where: { id: tenantId }, data: { deletedAt: new Date() } });
        await this.prisma.notification.deleteMany({ where: { tenantId } });
        await this.prisma.notificationOutbox.deleteMany({ where: { tenantId } });
        await this.prisma.workItem.updateMany({ where: { tenantId }, data: { assigneeId: null, waitingOnUserId: null } });
        await this.prisma.tenantMembership.deleteMany({ where: { tenantId } });
        await this.prisma.tenant.deleteMany({ where: { id: tenantId } });
        await deleteOrgAuditRowsForOrganizations(this.prisma, [this.orgId]);
        await this.prisma.organization.deleteMany({ where: { id: this.orgId } });
        await deleteAuditRowsForUsers(this.prisma, userIds);
        await this.prisma.user.deleteMany({ where: { id: { in: userIds } } });
        await this.prisma.$disconnect();
    }
}
