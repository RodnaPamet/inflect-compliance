/**
 * A module held READ-ONLY (Inflect Business P12.1b) against the real
 * database: the organization's commercial term is the module gate's fourth
 * term, and a lapsed one leaves the module readable and nothing else.
 *
 *   - A lapsed trial keeps CRM's data readable through the real routes, for a
 *     person and a workspace key, and refuses every write as a 403
 *     `MODULE_READ_ONLY`, before any handler, and again by the keys.
 *   - Nothing acts on it: its jobs pause, its outbox events are held back for
 *     good, and its public form takes no enquiry.
 *   - A payment restores it in full at once, and replays nothing held back.
 *   - An ended subscription holds nothing, and neither does a hosted
 *     deployment's organization with no subscription.
 *   - The term only narrows: a suspension never restores a withdrawn grant.
 */
import { randomUUID } from 'crypto';
import { NextRequest } from 'next/server';
import { PrismaClient, Role } from '@prisma/client';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import {
    deleteAuditRowsForTenants,
    deleteAuditRowsForUsers,
    deleteOrgAuditRowsForOrganizations,
} from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { resolveTenantContext } from '@/lib/tenant-context';
import { generateApiKey, verifyApiKey } from '@/lib/auth/api-key-auth';
import { MODULE_READ_ONLY, readModuleAccess, readModuleJobAdmission } from '@/lib/server/module-grants.server';
import { MODULE_POLICY_REVISION } from '@/lib/modules/gate';
import { moduleClosedHome } from '@/lib/modules/closed-home';
import { modulePageRefusalTarget } from '@/lib/modules/module-page';
import { executorRegistry } from '@/app-layer/jobs/executor-registry';
import { dispatchModuleOutbox } from '@/app-layer/jobs/module-outbox-dispatch';
import type { RequestContext } from '@/app-layer/types';
import { recordModuleBillingEvent, type ModuleBillingEventInput } from '@/app-layer/usecases/module-subscriptions';
import { createCrmAccount, listCrmAccounts } from '@/app-layer/usecases/crm/accounts';
import { createCrmIntakeForm, publishCrmIntakeForm } from '@/app-layer/usecases/crm/intake-forms';
import { submitCrmIntake } from '@/app-layer/usecases/crm/intake-public';
import * as accountsRoute from '@/app/api/t/[tenantSlug]/crm/accounts/route';
import * as adminPipelinesRoute from '@/app/api/t/[tenantSlug]/admin/crm/pipelines/route';

let mockBillingMode: 'SAAS' | 'SELFHOSTED' = 'SELFHOSTED';
jest.mock('@/lib/billing/billing-mode', () => ({ getBillingMode: () => mockBillingMode }));

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);

const SUITE = randomUUID().slice(0, 8);
/** A CRM trial that lapsed, then a payment. */
const LAPSED = `ro-lapsed-${SUITE}`;
/** A subscription that ended. */
const ENDED = `ro-ended-${SUITE}`;
/** No subscription, then a suspension, then the grant withdrawn. */
const WITHDRAWN = `ro-withdrawn-${SUITE}`;
const TENANTS = [LAPSED, ENDED, WITHDRAWN];

const saved = process.env.MODULE_PREVIEW_CRM_TENANTS;
const orgId: Record<string, string> = {};
const owner: Record<string, string> = {};
const key: Record<string, string> = {};

const DAY = 86_400_000;
const T0 = Date.now() - 60 * DAY;
const at = (days: number) => new Date(T0 + days * DAY);

const send = (tenant: string, e: Omit<ModuleBillingEventInput, 'organizationSlug' | 'provider' | 'providerEventId'>) =>
    recordModuleBillingEvent({
        organizationSlug: `org-${tenant}`,
        provider: 'SANDBOX',
        providerEventId: `evt-${tenant}-${e.kind}-${randomUUID().slice(0, 6)}`,
        ...e,
    });

async function ctxOf(tenantId: string): Promise<RequestContext> {
    const t = await resolveTenantContext({ tenantId }, owner[tenantId]);
    return makeRequestContext(t.role, {
        requestId: randomUUID(),
        userId: owner[tenantId],
        tenantId: t.tenant.id,
        tenantSlug: t.tenant.slug,
        role: t.role,
        membershipRole: t.membership.role,
        permissions: t.permissions,
        appPermissions: t.appPermissions,
        heldModules: t.heldModules,
        ...(t.readOnlyModules?.length ? { readOnlyModules: t.readOnlyModules } : {}),
    });
}

type Handler = (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;

/** One request to a real route handler, as an API client sends it. */
async function call(handler: unknown, method: string, path: string, tenant: string, body?: unknown): Promise<Response> {
    const headers = new Headers({ authorization: `Bearer ${key[tenant]}` });
    if (body !== undefined) headers.set('content-type', 'application/json');
    const req = new NextRequest(`http://localhost${path}`, {
        method,
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return (handler as Handler)(req, { params: Promise.resolve({ tenantSlug: tenant }) });
}
const reasonOf = async (res: Response) =>
    ((await res.json()) as { error?: { details?: { reason?: string } } }).error?.details?.reason;
const workspaceOf = (tenant: string) =>
    prisma.tenant.findUniqueOrThrow({ where: { id: tenant }, select: { id: true, slug: true, organizationId: true } });

beforeAll(async () => {
    process.env.MODULE_PREVIEW_CRM_TENANTS = TENANTS.join(',');
    for (const t of TENANTS) {
        const slug = `org-${t}`;
        orgId[t] = (await prisma.organization.create({ data: { name: slug, slug } })).id;
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId[t], module: 'CRM' } });
        await prisma.tenant.create({ data: { id: t, name: t, slug: t, organizationId: orgId[t] } });
        const email = `${t}-owner@example.test`;
        owner[t] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `Owner ${t}` } })).id;
        await prisma.tenantMembership.create({ data: { tenantId: t, userId: owner[t], role: Role.OWNER } });
        const { plaintext, keyHash, keyPrefix } = generateApiKey();
        await prisma.tenantApiKey.create({
            data: { tenantId: t, name: `ro-${SUITE}`, keyPrefix, keyHash, scopes: ['*'], createdById: owner[t] },
        });
        key[t] = plaintext;
    }
});

afterAll(async () => {
    if (saved === undefined) delete process.env.MODULE_PREVIEW_CRM_TENANTS;
    else process.env.MODULE_PREVIEW_CRM_TENANTS = saved;
    const inTenants = { where: { tenantId: { in: TENANTS } } };
    await deleteAuditRowsForTenants(prisma, TENANTS);
    await prisma.moduleOutboxEvent.deleteMany(inTenants);
    await prisma.crmConsentEvent.deleteMany(inTenants);
    await prisma.crmIntakeSubmission.deleteMany(inTenants);
    await prisma.crmIntakeFormVersion.deleteMany(inTenants);
    await prisma.crmIntakeForm.deleteMany(inTenants);
    await prisma.crmTimelineEvent.deleteMany(inTenants);
    await prisma.crmAccountPerson.deleteMany(inTenants);
    await prisma.crmIdentifier.deleteMany(inTenants);
    await prisma.crmLead.deleteMany(inTenants);
    await prisma.crmPerson.deleteMany(inTenants);
    await prisma.crmAccount.deleteMany(inTenants);
    await prisma.tenantApiKey.deleteMany(inTenants);
    await prisma.tenant.updateMany({ where: { id: { in: TENANTS } }, data: { deletedAt: new Date() } });
    await prisma.tenantMembership.deleteMany(inTenants);
    await prisma.user.deleteMany({ where: { id: { in: TENANTS.map((t) => `sys_${t}`) } } });
    await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
    await deleteOrgAuditRowsForOrganizations(prisma, Object.values(orgId));
    await prisma.organization.deleteMany({ where: { id: { in: Object.values(orgId) } } });
    const userIds = Object.values(owner);
    await deleteAuditRowsForUsers(prisma, userIds);
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
});

describe('a CRM trial that lapsed, then a payment', () => {
    it('reads, refuses every write, acts on nothing, and is restored in full by the payment with nothing replayed', async () => {
        const base = `/api/t/${LAPSED}/crm`;

        // ── Self-hosted, no subscription: CRM in full. Make what the lapse will find.
        const full = await ctxOf(LAPSED);
        expect(full).toMatchObject({ heldModules: ['CRM'] });
        expect(full.readOnlyModules).toBeUndefined();
        const account = await createCrmAccount(full, { name: 'Lapsed Trading Ltd' });
        const form = await createCrmIntakeForm(full, { title: `Contact ${SUITE}` });
        const published = await publishCrmIntakeForm(full, form.id, {
            expectedVersion: form.version,
            definition: {
                fields: [
                    { field: 'personName', required: true },
                    { field: 'email', required: true },
                ],
                consents: [],
                sourceCode: 'website-contact',
                assigneeUserIds: [owner[LAPSED]],
            } as never,
        });

        // ── A 14-day trial that started sixty days ago, with a week's grace: read-only.
        expect(await send(LAPSED, { offer: 'CRM', kind: 'TRIAL_STARTED', occurredAt: at(0), trialDays: 14, graceDays: 7 })).toMatchObject({
            outcome: 'APPLIED',
        });
        expect(await readModuleAccess(await workspaceOf(LAPSED))).toEqual({ full: [], readOnly: ['CRM'] });

        // A person's context reads CRM and holds only its reading key.
        const lapsed = await ctxOf(LAPSED);
        expect(lapsed).toMatchObject({ heldModules: ['CRM'], readOnlyModules: ['CRM'] });
        expect(lapsed.appPermissions.crm.view).toBe(true);
        expect(Object.entries(lapsed.appPermissions.crm).filter(([action, on]) => on && action !== 'view')).toEqual([]);
        expect((await listCrmAccounts(lapsed, {})).items.map((a) => a.id)).toContain(account.id);
        await expect(createCrmAccount(lapsed, { name: 'Refused Ltd' })).rejects.toMatchObject({ status: 403 });

        // A workspace key, through the real routes: GET reads, every write is a 403 MODULE_READ_ONLY.
        const verified = await verifyApiKey(key[LAPSED], null);
        if (!verified.valid) throw new Error(verified.reason);
        expect(verified.ctx).toMatchObject({ heldModules: ['CRM'], readOnlyModules: ['CRM'] });
        const listed = await call(accountsRoute.GET, 'GET', `${base}/accounts`, LAPSED);
        expect(listed.status).toBe(200);
        expect(((await listed.json()) as { items: { id: string }[] }).items.map((a) => a.id)).toContain(account.id);
        const write = await call(accountsRoute.POST, 'POST', `${base}/accounts`, LAPSED, { name: 'Refused Ltd' });
        expect([write.status, await reasonOf(write)]).toEqual([403, MODULE_READ_ONLY]);
        const admin = await call(adminPipelinesRoute.POST, 'POST', `/api/t/${LAPSED}/admin/crm/pipelines`, LAPSED, {
            name: 'Refused pipeline',
        });
        expect([admin.status, await reasonOf(admin)]).toEqual([403, MODULE_READ_ONLY]);
        expect(await prisma.crmAccount.count({ where: { tenantId: LAPSED } })).toBe(1);

        // Its pages open to read.
        expect(await modulePageRefusalTarget('CRM', LAPSED)).toBeNull();

        // Nothing acts on it: its public form takes no enquiry, its job pauses, its event is held back.
        const enquiry = {
            submissionKey: `lapsed-${SUITE}`,
            formVersion: 1,
            fields: { personName: 'Lapsed Visitor', email: `lapsed-${SUITE}@example.test` },
            consents: {},
        };
        await expect(submitCrmIntake(published.form.publicId, enquiry)).rejects.toMatchObject({ status: 404 });
        expect(await prisma.crmLead.count({ where: { tenantId: LAPSED } })).toBe(0);

        expect(await readModuleJobAdmission('CRM', { tenantId: LAPSED })).toEqual({ admitted: false, reason: MODULE_READ_ONLY });
        const event = await prisma.moduleOutboxEvent.create({
            data: {
                tenantId: LAPSED,
                module: 'CRM',
                jobName: 'crm-deal-stage-changed',
                entityType: 'CrmStageChange',
                entityId: `change-${SUITE}`,
                policyRevision: MODULE_POLICY_REVISION,
            },
        });
        const ran = await executorRegistry.execute('crm-deal-stage-changed', {
            tenantId: LAPSED,
            outboxEventId: event.id,
            entityType: event.entityType,
            entityId: event.entityId,
            policyRevision: event.policyRevision,
        });
        expect(ran).toMatchObject({ success: true, pausedFor: { module: 'CRM', reason: MODULE_READ_ONLY } });
        const published1: string[] = [];
        const deps = {
            isConsumer: async (name: string) => executorRegistry.has(name),
            publish: async (name: string) => void published1.push(name),
        };
        const pass = await dispatchModuleOutbox({ tenantId: LAPSED }, deps);
        expect({ published: published1, heldBack: pass.heldBack }).toEqual({ published: [], heldBack: 1 });
        const heldBack = { heldBackCode: true, publishedAt: true, consumedAt: true } as const;
        expect(await prisma.moduleOutboxEvent.findUniqueOrThrow({ where: { id: event.id }, select: heldBack })).toEqual({
            heldBackCode: MODULE_READ_ONLY,
            publishedAt: null,
            consumedAt: null,
        });

        // ── The payment: CRM in full at once, and the held-back event is never published.
        expect(await send(LAPSED, { offer: 'CRM', kind: 'PAYMENT_SUCCEEDED', occurredAt: at(59) })).toMatchObject({
            outcome: 'APPLIED',
            subscription: { status: 'ACTIVE' },
        });
        const restored = await ctxOf(LAPSED);
        expect(restored.readOnlyModules).toBeUndefined();
        expect(Object.values(restored.appPermissions.crm).every(Boolean)).toBe(true);
        const again = await call(accountsRoute.POST, 'POST', `${base}/accounts`, LAPSED, { name: 'Paid Again Ltd' });
        expect(again.status).toBe(201);
        expect(await submitCrmIntake(published.form.publicId, enquiry)).toEqual({ status: 'RECEIVED' });
        expect(await readModuleJobAdmission('CRM', { tenantId: LAPSED })).toMatchObject({ admitted: true });
        const published2: string[] = [];
        await dispatchModuleOutbox({ tenantId: LAPSED }, { ...deps, publish: async (name: string) => void published2.push(name) });
        expect(published2).toEqual([]);
        expect(await prisma.moduleOutboxEvent.findUniqueOrThrow({ where: { id: event.id }, select: heldBack })).toMatchObject({
            heldBackCode: MODULE_READ_ONLY,
            publishedAt: null,
        });
    });
});

describe('a subscription that ended', () => {
    it('holds nothing: every route is a 404 and the pages refuse', async () => {
        expect(await send(ENDED, { offer: 'CRM', kind: 'ACTIVATED', occurredAt: at(0) })).toMatchObject({ outcome: 'APPLIED' });
        expect(await send(ENDED, { offer: 'CRM', kind: 'ENDED', occurredAt: at(10), exitWindowDays: 30 })).toMatchObject({
            outcome: 'APPLIED',
            subscription: { status: 'ENDED' },
        });
        expect(await readModuleAccess(await workspaceOf(ENDED))).toEqual({ full: [], readOnly: [] });
        const ctx = await ctxOf(ENDED);
        expect(ctx.heldModules).toEqual([]);
        expect(Object.values(ctx.appPermissions.crm).some(Boolean)).toBe(false);
        const read = await call(accountsRoute.GET, 'GET', `/api/t/${ENDED}/crm/accounts`, ENDED);
        expect(read.status).toBe(404);
        expect(await modulePageRefusalTarget('CRM', ENDED)).toBe(moduleClosedHome(ENDED));
        expect(await readModuleJobAdmission('CRM', { tenantId: ENDED })).toEqual({ admitted: false, reason: 'MODULE_NOT_HELD' });
    });
});

describe('the term only narrows', () => {
    it('a hosted deployment holds nothing without a subscription; a suspension never restores a withdrawn grant', async () => {
        const workspace = await workspaceOf(WITHDRAWN);
        expect(await readModuleAccess(workspace)).toEqual({ full: ['CRM'], readOnly: [] });
        mockBillingMode = 'SAAS';
        try {
            expect(await readModuleAccess(workspace)).toEqual({ full: [], readOnly: [] });
            expect((await call(accountsRoute.GET, 'GET', `/api/t/${WITHDRAWN}/crm/accounts`, WITHDRAWN)).status).toBe(404);
        } finally {
            mockBillingMode = 'SELFHOSTED';
        }

        expect(await send(WITHDRAWN, { offer: 'BUSINESS', kind: 'ACTIVATED', occurredAt: at(0) })).toMatchObject({ outcome: 'APPLIED' });
        expect(await send(WITHDRAWN, { offer: 'BUSINESS', kind: 'SUSPENDED', occurredAt: at(5) })).toMatchObject({
            subscription: { status: 'SUSPENDED' },
        });
        expect(await readModuleAccess(workspace)).toEqual({ full: [], readOnly: ['CRM'] });

        await prisma.organizationModuleGrant.updateMany({
            where: { organizationId: orgId[WITHDRAWN], module: 'CRM', revokedAt: null },
            data: { revokedAt: new Date() },
        });
        expect(await readModuleAccess(workspace)).toEqual({ full: [], readOnly: [] });
        expect((await call(accountsRoute.GET, 'GET', `/api/t/${WITHDRAWN}/crm/accounts`, WITHDRAWN)).status).toBe(404);
        // A payment on the suspended subscription gives the module back to nobody.
        expect(await send(WITHDRAWN, { offer: 'BUSINESS', kind: 'PAYMENT_SUCCEEDED', occurredAt: at(6) })).toMatchObject({
            subscription: { status: 'ACTIVE' },
        });
        expect(await readModuleAccess(workspace)).toEqual({ full: [], readOnly: [] });
    });
});
