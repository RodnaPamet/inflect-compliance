/**
 * API keys with the PM module's scopes, limited to projects (Islestone module
 * A37a), against a real database:
 *
 *   - what a key holds is the keys its scopes name AND its creator's role in
 *     the module holds now: a narrower role, a creator who left, the module
 *     taken away or a revoked key each narrow it at the next request;
 *   - the projects narrow every read and write that asks for the caller's
 *     visibility; a project that is gone only shrinks what is left, to nothing;
 *   - making one: a person signed in, scopes their role holds, projects they
 *     see, no agent, and the limit in the key's own transaction;
 *   - the door: `pm/v1` only, whatever the scopes;
 *   - the table: another workspace, `app_user`'s rights, the CHECK, the trigger.
 *
 * Islestone's `tests/integration/api-keys.test.ts` (sub-phase 5.2a, its owner
 * decisions 641, 645, 647 and 648), same licensor. The paths themselves:
 * `tests/guards/pm-api-key-reach.test.ts`.
 */
import { PrismaClient, type Role } from '@prisma/client';
import { randomUUID } from 'crypto';
import { NextRequest } from 'next/server';

import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { DB_AVAILABLE } from './db-helper';
import { getTenantCtx } from '@/app-layer/context';
import type { RequestContext } from '@/app-layer/types';
import { createApiKey, listApiKeys, revokeApiKey } from '@/app-layer/usecases/api-keys';
import { pmApiKeyLimitHook } from '@/app-layer/usecases/pm/api-key-limit';
import { createProject, deleteProject, listProjects } from '@/app-layer/usecases/pm/project';
import { searchWorkspace } from '@/app-layer/usecases/pm/search';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { createWorkItem, getWorkItem, listWorkItems, updateWorkItem } from '@/app-layer/usecases/pm/work-item';
import { listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { verifyApiKey } from '@/lib/auth/api-key-auth';
import { runInTenantContext } from '@/lib/db-context';
import type { GrantedModuleId } from '@/lib/modules/gate';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { hashForLookup } from '@/lib/security/encryption';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const A = `pm-key-a-${SUITE}`;
const B = `pm-key-b-${SUITE}`;
const ORG = `pm-key-org-${SUITE}`;
const users: Record<string, string> = {};
let orgId = '';
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;

function as(key: string, pmRole = 'OWNER', inflectRole: Role = 'OWNER', tenantId = A, heldModules: GrantedModuleId[] = ['PM']): RequestContext {
    const moduleRoles = { PM: pmRole };
    return makeRequestContext(inflectRole, {
        tenantId,
        tenantSlug: tenantId,
        userId: users[key],
        heldModules,
        moduleRoles,
        appPermissions: withModuleRoles(getPermissionsForRole(inflectRole), moduleRoles as never),
    });
}
const olive = () => as('olive');
const bea = () => as('bea', 'OWNER', 'OWNER', B);

/** The context a request carrying the key gets, or why it gets none. */
async function verified(plaintext: string): Promise<RequestContext> {
    const result = await verifyApiKey(plaintext, null);
    if (!result.valid) throw new Error(result.reason);
    return result.ctx;
}
const WRITE = ['pm:read', 'pm_work_items:write'];
async function mint(ctx: RequestContext, scopes: string[], projectIds?: string[] | null): Promise<{ id: string; plaintext: string }> {
    const key = await createApiKey(ctx, { name: `key ${randomUUID().slice(0, 6)}`, scopes, ...(projectIds === undefined ? {} : { moduleLimits: { PM: { projectIds } } }) } as never);
    return { id: key.id, plaintext: key.plaintext };
}
const at = (plaintext: string, method: string, path: string) =>
    getTenantCtx({ tenantSlug: A }, new NextRequest(`http://localhost/api/t/${A}/${path}`, { method, headers: { authorization: `Bearer ${plaintext}` } }));

describeFn('API keys with the PM module’s scopes', () => {
    const project: Record<string, string> = {};
    const item: Record<string, string> = {};
    let otherProject = '';

    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = `${A},${B}`;
        orgId = (await prisma.organization.create({ data: { name: ORG, slug: ORG } })).id;
        await prisma.tenant.createMany({ data: [A, B].map((id) => ({ id, name: id, slug: id, organizationId: orgId })) });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        const people: Array<[string, string, Role]> = [['olive', A, 'OWNER'], ['adam', A, 'ADMIN'], ['bea', B, 'OWNER']];
        for (const [key, tenantId, role] of people) {
            const email = `pm-key-${key}-${SUITE}@example.com`;
            users[key] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: key } })).id;
            await prisma.tenantMembership.create({ data: { tenantId, userId: users[key]!, role } });
        }
        const teamId = (await createTeam(olive(), { name: 'Core' })).id;
        const typeId = (await listWorkItemTypes(olive()))[0]!.id;
        for (const [name, keyPrefix] of [['one', 'KEYA'], ['two', 'KEYB'], ['gone', 'KEYC']] as const) {
            project[name] = (await createProject(olive(), { teamId, name: `Project ${name}`, keyPrefix })).id;
            item[name] = (await createWorkItem(olive(), { projectId: project[name]!, typeId, title: `Ledger ${name}` })).id;
        }
        const otherTeam = await createTeam(bea(), { name: 'Other' });
        otherProject = (await createProject(bea(), { teamId: otherTeam.id, name: 'Elsewhere', keyPrefix: 'KEYX' })).id;
    });

    afterAll(async () => {
        if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
        else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
        await deleteAuditRowsForTenants(prisma, [A, B]);
        await prisma.tenantApiKey.deleteMany({ where: { tenantId: { in: [A, B] } } });
        await prisma.tenant.updateMany({ where: { id: { in: [A, B] } }, data: { deletedAt: new Date() } });
        await prisma.notification.deleteMany({ where: { tenantId: { in: [A, B] } } });
        await prisma.notificationOutbox.deleteMany({ where: { tenantId: { in: [A, B] } } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId: { in: [A, B] } } });
        await prisma.tenant.deleteMany({ where: { id: { in: [A, B] } } });
        await deleteOrgAuditRowsForOrganizations(prisma, [orgId]);
        await prisma.organization.deleteMany({ where: { id: orgId } });
        const uids = Object.values(users);
        await deleteAuditRowsForUsers(prisma, uids);
        await prisma.user.deleteMany({ where: { id: { in: uids } } });
        await prisma.$disconnect();
    });

    describe('what a key holds', () => {
        it('is what its scopes name and its creator’s role holds, and nothing of the module without a scope', async () => {
            const ctx = await verified((await mint(olive(), WRITE)).plaintext);
            const keys = ctx.appPermissions as unknown as Record<string, Record<string, boolean>>;
            const held = Object.entries(keys).filter(([d]) => d.startsWith('pm')).flatMap(([d, set]) => Object.entries(set).flatMap(([a, on]) => (on ? [`${d}.${a}`] : [])));
            expect(held.sort()).toEqual(['pm.view', 'pm_cycles.view', 'pm_projects.view', 'pm_work_items.assign', 'pm_work_items.create', 'pm_work_items.edit', 'pm_work_items.view']);
            expect(ctx.apiKeyModuleLimits).toEqual({ PM: { projectIds: null } });
            expect(ctx.permissions).toMatchObject({ canWrite: false, canAdmin: false });

            const star = await verified((await mint(olive(), ['*'])).plaintext);
            expect(star.appPermissions.pm.view).toBe(false);
            await expect(listWorkItems(star, {})).rejects.toMatchObject({ status: 403 });
        });

        it('narrows with its creator’s role, ends with their membership and with the module, and comes back with them', async () => {
            const key = await mint(as('adam', 'ADMIN', 'ADMIN'), ['pm_work_items:write', 'pm_work_items:delete']);
            const work = async () => (await verified(key.plaintext)).appPermissions.pm_work_items;
            expect(await work()).toMatchObject({ view: true, edit: true, delete: true });
            const membership = await prisma.tenantMembership.findFirstOrThrow({ where: { tenantId: A, userId: users.adam } });
            const role = { tenantId: A, userId: users.adam!, module: 'PM' as const };
            await prisma.tenantModuleRole.create({ data: { ...role, role: 'VIEWER' } });
            expect(await work()).toMatchObject({ view: true, edit: false, delete: false });
            await prisma.tenantModuleRole.delete({ where: { tenantId_userId_module: role } });
            await prisma.tenantMembership.update({ where: { id: membership.id }, data: { status: 'DEACTIVATED' } });
            expect(await work()).toMatchObject({ view: false, edit: false });
            await prisma.tenantMembership.update({ where: { id: membership.id }, data: { status: 'ACTIVE' } });
            process.env.MODULE_PREVIEW_PM_TENANTS = B;
            expect(await work()).toMatchObject({ view: false, edit: false });
            process.env.MODULE_PREVIEW_PM_TENANTS = `${A},${B}`;
            expect(await work()).toMatchObject({ view: true, edit: true });
        });

        it('sees and changes only its projects, a project that is gone shrinks it, and gone altogether is none', async () => {
            const limited = await mint(olive(), WRITE, [project.one!, project.gone!]);
            const solo = await mint(olive(), WRITE, [project.gone!]);
            let ctx = await verified(limited.plaintext);
            const items = async () => (await listWorkItems(ctx, {})).items.map((r) => r.id).sort();
            expect(await items()).toEqual([item.one, item.gone].sort());
            expect((await listProjects(ctx)).map((p) => p.id).sort()).toEqual([project.one, project.gone].sort());
            expect((await searchWorkspace(ctx, 'ledger')).hits.filter((h) => h.id === item.two)).toEqual([]);
            await expect(getWorkItem(ctx, item.two!)).rejects.toMatchObject({ status: 404 });
            await expect(updateWorkItem(ctx, item.two!, { priority: 'HIGH' })).rejects.toMatchObject({ status: 404 });
            await expect(updateWorkItem(ctx, item.one!, { priority: 'HIGH' })).resolves.toMatchObject({ priority: 'HIGH' });

            await deleteProject(olive(), project.gone!);
            ctx = await verified(limited.plaintext);
            expect(await items()).toEqual([item.one]);
            ctx = await verified(solo.plaintext);
            expect(await items()).toEqual([]);
            expect(await listProjects(ctx)).toEqual([]);
        });

        it('stops when it is revoked', async () => {
            const key = await mint(olive(), WRITE, [project.one!]);
            await revokeApiKey(olive(), key.id);
            await expect(verified(key.plaintext)).rejects.toThrow('revoked');
        });
    });

    describe('the door', () => {
        it('is the public API alone, for a key of the module as for one with full access, and says so in the audit', async () => {
            const key = await mint(olive(), ['*', ...WRITE], [project.one!]);
            await expect(at(key.plaintext, 'GET', 'pm/work-items')).rejects.toMatchObject({ status: 403 });
            await expect(at(key.plaintext, 'GET', 'pm/time/entries')).rejects.toMatchObject({ status: 403 });
            await expect(at(key.plaintext, 'GET', 'pm/v1/work-items')).resolves.toMatchObject({ apiKeyId: key.id, apiKeyModuleLimits: { PM: { projectIds: [project.one] } } });
            const denials = await prisma.auditLog.count({ where: { tenantId: A, action: 'AUTHZ_DENIED', entityId: key.id } });
            expect(denials).toBe(2);
        });
    });

    describe('making one', () => {
        it('shows its projects to who may see them, by name, and counts the ones that are gone', async () => {
            const key = await mint(olive(), WRITE, [project.one!, project.two!]);
            const open = await mint(olive(), WRITE);
            const rows = await listApiKeys(olive());
            expect(rows.find((r) => r.id === key.id)?.moduleLimits).toEqual({
                PM: { projects: expect.arrayContaining([expect.objectContaining({ id: project.one, name: 'Project one', keyPrefix: 'KEYA' })]), hiddenProjectCount: 0 },
            });
            expect(rows.find((r) => r.id === open.id)?.moduleLimits).toEqual({});
            const audited = await prisma.auditLog.findFirstOrThrow({ where: { tenantId: A, entityId: key.id, action: 'API_KEY_CREATED' } });
            expect(JSON.stringify(audited.detailsJson)).toContain(project.one);
        });

        it.each([
            ['a scope the role lacks', () => as('adam', 'MEMBER', 'ADMIN'), ['pm_work_items:delete'], undefined, { status: 400 }],
            ['a caller without a role in the module', () => as('adam', 'GUEST', 'ADMIN'), ['pm:read'], undefined, { status: 400 }],
            ['a key making a key', () => ({ ...olive(), apiKeyId: 'k' }), ['pm:read'], undefined, { status: 403 }],
            ['a wildcard of the module', olive, ['pm:*'], undefined, { status: 400 }],
            ['no project named', olive, WRITE, () => [], { status: 400 }],
            ['another workspace’s project', olive, WRITE, () => [project.one!, otherProject], { status: 400 }],
            ['a project that is gone', olive, WRITE, () => [project.gone!], { status: 400 }],
            ['projects without a scope of the module', olive, ['tasks:read'], () => [project.one!], { status: 400 }],
        ] as Array<[string, () => RequestContext, string[], (() => string[]) | undefined, object]>)('refuses %s, and leaves no key behind', async (_what, ctx, scopes, projects, refusal) => {
            const before = await prisma.tenantApiKey.count({ where: { tenantId: A } });
            await expect(mint(ctx(), scopes, projects?.())).rejects.toMatchObject(refusal);
            expect(await prisma.tenantApiKey.count({ where: { tenantId: A } })).toBe(before);
        });
    });

    describe('the limit itself', () => {
        it('is nothing without a key to read it for, and 50 projects at most', async () => {
            expect(await pmApiKeyLimitHook.read(olive())).toEqual({ projectIds: [] });
            const many = Array.from({ length: 51 }, (_, i) => `project-${i}`);
            await expect(runInTenantContext(olive(), (db) => pmApiKeyLimitHook.write(db, olive(), 'k', { projectIds: many }))).rejects.toMatchObject({ status: 400, details: { field: 'projectIds' } });
            await expect(runInTenantContext(olive(), (db) => pmApiKeyLimitHook.write(db, olive(), 'k', { projectIds: null }))).resolves.toEqual({ projectIds: null });
        });
    });

    describe('the table', () => {
        it('is its own workspace’s, and app_user only adds and reads', async () => {
            const key = await mint(olive(), WRITE, [project.one!]);
            expect(await runInTenantContext(bea(), (db) => db.apiKeyProjectLimit.count())).toBe(0);
            expect(await runInTenantContext(olive(), (db) => db.apiKeyProjectLimit.count({ where: { apiKeyId: key.id } }))).toBe(1);
            expect(await runInTenantContext(as('olive', 'OWNER', 'OWNER', A, []), (db) => db.apiKeyProjectLimit.count())).toBe(0);
            await expect(runInTenantContext(olive(), (db) => db.apiKeyProjectLimit.update({ where: { apiKeyId: key.id }, data: { projectIds: [project.two!] } }))).rejects.toThrow(/permission denied/);
            await expect(runInTenantContext(olive(), (db) => db.apiKeyProjectLimit.deleteMany())).rejects.toThrow(/permission denied/);
            await prisma.tenantApiKey.delete({ where: { id: key.id } });
            expect(await prisma.apiKeyProjectLimit.count({ where: { apiKeyId: key.id } })).toBe(0);
        });

        it('refuses an empty list, another workspace’s project or key, and one project twice', async () => {
            const key = await mint(olive(), WRITE);
            const add = (tenantId: string, projectIds: string[]) => prisma.apiKeyProjectLimit.create({ data: { apiKeyId: key.id, tenantId, projectIds } });
            await expect(add(A, [])).rejects.toThrow(/ApiKeyProjectLimit_projects_bounded/);
            // The trigger's refusals carry the foreign key's code, so Prisma words them as one. The key and
            // the project exist each time: only the trigger can say no, and the last insert shows it says yes.
            const refused = /Foreign key constraint violated/;
            await expect(add(A, [otherProject])).rejects.toThrow(refused);
            await expect(add(A, [project.one!, project.one!])).rejects.toThrow(refused);
            await expect(add(B, [otherProject])).rejects.toThrow(refused);
            await expect(add(A, [project.one!])).resolves.toMatchObject({ apiKeyId: key.id });
        });
    });
});
