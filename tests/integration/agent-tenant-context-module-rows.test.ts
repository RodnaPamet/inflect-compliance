/**
 * What an agent's grounding tool (`get_tenant_context`) shows of the audit
 * trail in a workspace that holds a module.
 *
 * Driven through the REAL `/api/mcp` route with a key that reads everything a
 * key can read, its creator an Owner, so nothing but the rule under test can
 * leave a row out:
 *
 *   - a row about a module's record is shown to no key, whoever holds it,
 *     because the record can be one person's alone and the row does not say so;
 *   - a row about a task follows the task: a module's task is left out in every
 *     spelling the trail holds, also where the row names no module, and so is a
 *     comment on one; the legacy product's own task keeps its rows;
 *   - the rest of the feed is unchanged.
 *
 * Suite-unique ids keep it parallel-safe.
 */
import { randomUUID } from 'crypto';
import { NextRequest } from 'next/server';
import { PrismaClient, Role } from '@prisma/client';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { generateApiKey } from '@/lib/auth/api-key-auth';
import { resolveTenantContext } from '@/lib/tenant-context';
import { appendAuditEntry } from '@/lib/audit';
import { POST } from '@/app/api/mcp/route';
import type { RequestContext } from '@/app-layer/types';
import { createCrmAccount } from '@/app-layer/usecases/crm/accounts';
import { createCrmTask } from '@/app-layer/usecases/crm/tasks';
import { createTask } from '@/app-layer/usecases/task';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);

const SUITE = randomUUID().slice(0, 8);
const ORG = `atc-o-${SUITE}`;
const TENANT = `atc-t-${SUITE}`;
const PRIVATE_NAME = `Kestrel ${SUITE}`;

const saved = process.env.MODULE_PREVIEW_CRM_TENANTS;
const user = { owner: '', seller: '' };
const record = { privateAccount: '', moduleTask: '', legacyTask: '', moduleComment: '', legacyComment: '' };
let organizationId = '';
let key = '';

async function ctxOf(userId: string): Promise<RequestContext> {
    const t = await resolveTenantContext({ tenantId: TENANT }, userId);
    return makeRequestContext(t.role, {
        requestId: randomUUID(),
        userId,
        tenantId: t.tenant.id,
        tenantSlug: t.tenant.slug,
        role: t.role,
        membershipRole: t.membership.role,
        permissions: t.permissions,
        appPermissions: t.appPermissions,
        heldModules: t.heldModules,
    });
}

type Row = { entity: string; entityId: string };

async function recentActivity(): Promise<{ rows: Row[]; text: string }> {
    const req = new NextRequest('http://localhost/api/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
        body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: { name: 'get_tenant_context', arguments: {} },
        }),
    });
    const res = await POST(req, { params: Promise.resolve({}) } as never);
    const json = (await res.json()) as { result?: { content?: Array<{ text: string }> }; error?: { message: string } };
    expect(json.error).toBeUndefined();
    const text = json.result?.content?.[0]?.text ?? '';
    return { rows: (JSON.parse(text) as { recentActivity: Row[] }).recentActivity, text };
}

/** One row, as an edit writes it: only what changed, and no module named. */
const write = (entity: string, entityId: string, after: Record<string, unknown> = { title: 'Changed' }) =>
    appendAuditEntry({
        tenantId: TENANT,
        userId: user.seller,
        entity,
        entityId,
        action: 'UPDATE',
        detailsJson: { category: 'entity_lifecycle', operation: 'updated', entityName: entity, after },
    });

/** The control: a row every such key reads, so an empty feed cannot pass a case. */
async function withControl(): Promise<string> {
    const id = `control-${randomUUID()}`;
    await write('Risk', id);
    return id;
}

beforeAll(async () => {
    process.env.MODULE_PREVIEW_CRM_TENANTS = TENANT;
    organizationId = (await prisma.organization.create({ data: { name: ORG, slug: ORG } })).id;
    await prisma.organizationModuleGrant.create({ data: { organizationId, module: 'CRM' } });
    await prisma.tenant.create({ data: { id: TENANT, name: TENANT, slug: TENANT, organizationId } });
    await prisma.tenantSecuritySettings.create({ data: { tenantId: TENANT, requireRegisteredAgent: false } });
    for (const [k, role] of [['owner', Role.OWNER], ['seller', Role.EDITOR]] as const) {
        const email = `atc-${k}-${SUITE}@example.test`;
        user[k] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `ATC ${k}` } })).id;
        await prisma.tenantMembership.create({ data: { tenantId: TENANT, userId: user[k], role } });
    }
    const minted = generateApiKey();
    key = minted.plaintext;
    await prisma.tenantApiKey.create({
        data: {
            tenantId: TENANT,
            name: `atc-${SUITE}`,
            keyPrefix: minted.keyPrefix,
            keyHash: minted.keyHash,
            scopes: ['*', 'mcp:read', 'crm:read'],
            createdById: user.owner,
        },
    });

    const seller = await ctxOf(user.seller);
    record.privateAccount = (await createCrmAccount(seller, { name: PRIVATE_NAME, visibility: 'PRIVATE' })).id;
    record.moduleTask = (
        await createCrmTask(seller, {
            accountId: record.privateAccount,
            title: `Call ${PRIVATE_NAME}`,
            deadline: { kind: 'TIME', at: new Date(Date.now() + 86_400_000) },
        })
    ).task.id;
    record.legacyTask = (await createTask(await ctxOf(user.owner), { title: 'Collect the firewall evidence' })).id;
    const comment = async (taskId: string) =>
        (await prisma.taskComment.create({ data: { tenantId: TENANT, taskId, body: 'Noted', createdByUserId: user.seller } })).id;
    record.moduleComment = await comment(record.moduleTask);
    record.legacyComment = await comment(record.legacyTask);
});

afterAll(async () => {
    if (saved === undefined) delete process.env.MODULE_PREVIEW_CRM_TENANTS;
    else process.env.MODULE_PREVIEW_CRM_TENANTS = saved;
    const inTenant = { where: { tenantId: TENANT } };
    await deleteAuditRowsForTenants(prisma, [TENANT]);
    await prisma.tenantApiKey.deleteMany(inTenant);
    await prisma.moduleOutboxEvent.deleteMany(inTenant);
    await prisma.taskReminder.deleteMany(inTenant);
    await prisma.taskComment.deleteMany(inTenant);
    await prisma.taskLink.deleteMany(inTenant);
    await prisma.taskWatcher.deleteMany(inTenant);
    await prisma.notification.deleteMany(inTenant);
    await prisma.task.deleteMany(inTenant);
    await prisma.taskKeySequence.deleteMany(inTenant);
    await prisma.crmTimelineEvent.deleteMany(inTenant);
    await prisma.crmAccount.deleteMany(inTenant);
    await prisma.tenantSecuritySettings.deleteMany(inTenant);
    await prisma.tenant.updateMany({ where: { id: TENANT }, data: { deletedAt: new Date() } });
    await prisma.tenantMembership.deleteMany(inTenant);
    await prisma.user.deleteMany({ where: { id: `sys_${TENANT}` } });
    await prisma.tenant.deleteMany({ where: { id: TENANT } });
    await prisma.organization.deleteMany({ where: { id: organizationId } });
    await deleteAuditRowsForUsers(prisma, Object.values(user));
    await prisma.user.deleteMany({ where: { id: { in: Object.values(user) } } });
    await prisma.$disconnect();
});

describe('get_tenant_context in a workspace holding a module', () => {
    it('shows no row about a module record, though the key reads the module', async () => {
        await write('CrmAccount', record.privateAccount, { name: PRIVATE_NAME });
        await write('WorkItem', `wi-${SUITE}`, { title: PRIVATE_NAME });
        await write('ModuleOutboxEvent', `ev-${SUITE}`, { payload: { name: PRIVATE_NAME } });
        const control = await withControl();

        const { rows, text } = await recentActivity();
        expect(rows.map((r) => r.entityId)).toContain(control);
        expect(rows.map((r) => r.entity)).not.toEqual(expect.arrayContaining(['CrmAccount']));
        expect(text).not.toContain(PRIVATE_NAME);
    });

    it.each(['Task', 'TASK', 'task'])('leaves out a module task’s row written as %s, and keeps the legacy one', async (entity) => {
        await write(entity, record.moduleTask, { title: PRIVATE_NAME });
        await write(entity, record.legacyTask);
        const control = await withControl();

        const { rows, text } = await recentActivity();
        const ids = rows.map((r) => r.entityId);
        expect(ids).toContain(control);
        expect(ids).toContain(record.legacyTask);
        expect(ids).not.toContain(record.moduleTask);
        expect(text).not.toContain(PRIVATE_NAME);
    });

    it('leaves out a comment on a module’s task, and keeps one on a legacy task', async () => {
        await write('TaskComment', record.moduleComment, { body: PRIVATE_NAME });
        await write('TaskComment', record.legacyComment);

        const { rows, text } = await recentActivity();
        const ids = rows.map((r) => r.entityId);
        expect(ids).toContain(record.legacyComment);
        expect(ids).not.toContain(record.moduleComment);
        expect(text).not.toContain(PRIVATE_NAME);
    });

    it('leaves out a task that is gone, which can no longer say whose it was', async () => {
        await write('Task', `gone-${SUITE}`, { title: PRIVATE_NAME });
        const control = await withControl();

        const { rows, text } = await recentActivity();
        expect(rows.map((r) => r.entityId)).toContain(control);
        expect(text).not.toContain(PRIVATE_NAME);
    });
});
