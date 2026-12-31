/**
 * A workspace owner's export of a module's records (Inflect Business P12.2a)
 * against the real database: "A permitted owner can recover data without
 * reopening disabled module routes."
 *
 *   - While the organization holds CRM, the owner exports every kind of
 *     record, page by page, as the owner may see them: another seller's
 *     private account and person, and the deals and links at them, stay out.
 *   - After the right ENDS, CRM's own routes refuse the owner, and the export
 *     still answers through the exit window; the owner's context still holds
 *     no CRM afterwards.
 *   - Past the exit window, after a revoked grant, for a module not sold by
 *     the module and for a module with no exporter, it answers why not.
 *   - A seller, an API key and an agent are refused; every page read is
 *     audited by counts, never content.
 *   - Self-hosted with no subscription, the export is open.
 */
import { randomUUID } from 'crypto';
import { NextRequest } from 'next/server';
import { PrismaClient, Role } from '@prisma/client';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { resolveTenantContext } from '@/lib/tenant-context';
import type { RequestContext } from '@/app-layer/types';
import { recordModuleBillingEvent, type ModuleBillingEventInput } from '@/app-layer/usecases/module-subscriptions';
import {
    MODULE_EXPORT_CLOSED,
    MODULE_EXPORT_NEEDS_A_PERSON,
    MODULE_EXPORT_PAGE_SIZE,
    exportModuleRecordsPage,
    readModuleExportStatus,
} from '@/app-layer/usecases/module-owner-export';
import { readCrmExportPage } from '@/app-layer/usecases/crm/owner-export';
import { crmEmailHash } from '@/app-layer/usecases/crm/records';
import * as accountsRoute from '@/app/api/t/[tenantSlug]/crm/accounts/route';
import * as exportRoute from '@/app/api/t/[tenantSlug]/admin/module-exports/[moduleId]/route';

let mockBillingMode: 'SAAS' | 'SELFHOSTED' = 'SAAS';
// Only the session is mocked: each route request is answered with the context
// the real resolver builds for the member, so the module mask applies.
const getTenantCtxMock = jest.fn();
jest.mock('@/app-layer/context', () => ({
    getTenantCtx: (params: unknown, req: unknown) => getTenantCtxMock(params, req),
}));
jest.mock('@/lib/billing/billing-mode', () => ({ getBillingMode: () => mockBillingMode }));

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);

const SUITE = randomUUID().slice(0, 8);
const A = `oexp-a-${SUITE}`;
/** Another organization's workspace, with no subscription. */
const S = `oexp-s-${SUITE}`;
const TENANTS = [A, S];
const ORG = `org-oexp-${SUITE}`;
const SELF_ORG = `org-oexp-s-${SUITE}`;

const saved = process.env.MODULE_PREVIEW_CRM_TENANTS;
const orgIds: Record<string, string> = {};
const users: Record<string, string> = {};
const userIds: string[] = [];
const ids: Record<string, string> = {};

const T0 = Date.now() - 20 * 86_400_000;
let tick = 0;
const next = () => new Date(T0 + ++tick * 60_000);

const send = (e: Omit<ModuleBillingEventInput, 'organizationSlug' | 'provider' | 'providerEventId' | 'occurredAt'>, occurredAt = next()) =>
    recordModuleBillingEvent({
        organizationSlug: ORG,
        provider: 'SANDBOX',
        providerEventId: `evt-${SUITE}-${randomUUID().slice(0, 8)}`,
        occurredAt,
        ...e,
    });

async function member(name: string, tenantId: string, role: Role): Promise<string> {
    if (!users[name]) {
        const email = `${name}-${SUITE}@example.test`;
        users[name] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name } })).id;
        userIds.push(users[name]);
    }
    await prisma.tenantMembership.create({ data: { tenantId, userId: users[name], role } });
    return users[name];
}

async function ctxOf(name: string, tenantId = A): Promise<RequestContext> {
    const t = await resolveTenantContext({ tenantId }, users[name]);
    return makeRequestContext(t.role, {
        requestId: randomUUID(),
        userId: users[name],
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

/** Every page of one kind, as the owner. */
async function exportAll(kind: string): Promise<Array<Record<string, unknown>>> {
    const rows: Array<Record<string, unknown>> = [];
    let cursor: string | null = null;
    for (let i = 0; i < 20; i++) {
        const page = await exportModuleRecordsPage(await ctxOf('owner'), 'crm', kind, cursor);
        rows.push(...page.rows);
        if (!page.nextCursor) return rows;
        cursor = page.nextCursor;
    }
    throw new Error('more pages than expected');
}

const idsOf = (rows: Array<Record<string, unknown>>) => rows.map((r) => r.id as string).sort();

async function reasonOf(p: Promise<unknown>): Promise<string | undefined> {
    try {
        await p;
    } catch (err) {
        return (err as { details?: { reason?: string } }).details?.reason ?? (err as Error).message;
    }
    return 'no refusal';
}

beforeAll(async () => {
    process.env.MODULE_PREVIEW_CRM_TENANTS = TENANTS.join(',');
    for (const slug of [ORG, SELF_ORG]) {
        orgIds[slug] = (await prisma.organization.create({ data: { name: slug, slug } })).id;
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgIds[slug], module: 'CRM' } });
    }
    await prisma.tenant.create({ data: { id: A, name: A, slug: A, organizationId: orgIds[ORG] } });
    await prisma.tenant.create({ data: { id: S, name: S, slug: S, organizationId: orgIds[SELF_ORG] } });
    await member('owner', A, Role.OWNER);
    await member('owner', S, Role.OWNER);
    await member('sam', A, Role.EDITOR);
    await member('pat', A, Role.ADMIN);
    expect(await send({ offer: 'CRM', kind: 'ACTIVATED' })).toMatchObject({ outcome: 'APPLIED' });

    // CRM's records, written directly: a team account, the owner's private
    // account, and a private account of Sam's, with a person, a link and a
    // deal at each where it matters.
    const acc = (name: string, visibility: 'TEAM' | 'PRIVATE', owner?: string) =>
        prisma.crmAccount.create({
            data: { tenantId: A, name, nameKey: name.toLowerCase(), visibility, ownerUserId: owner ? users[owner] : null },
        });
    ids.team = (await acc('Team Co', 'TEAM')).id;
    ids.ownerPrivate = (await acc('Owner Private', 'PRIVATE', 'owner')).id;
    ids.samPrivate = (await acc('Sam Private', 'PRIVATE', 'sam')).id;
    await prisma.crmIdentifier.create({
        data: { tenantId: A, accountId: ids.team, kind: 'COMPANY_NUMBER', jurisdiction: 'BG', value: '123456789', verified: true, verifiedAt: new Date() },
    });
    const person = (fullName: string, visibility: 'TEAM' | 'PRIVATE', owner?: string) => {
        const emailAddress = `${fullName.split(' ')[0].toLowerCase()}-${SUITE}@customer.test`;
        return prisma.crmPerson.create({
            data: {
                tenantId: A,
                fullName,
                nameKey: fullName.toLowerCase(),
                visibility,
                ownerUserId: owner ? users[owner] : null,
                emailAddress,
                emailHash: crmEmailHash(emailAddress),
            },
        });
    };
    ids.teamPerson = (await person('Tina Team', 'TEAM')).id;
    ids.samPerson = (await person('Sara Private', 'PRIVATE', 'sam')).id;
    ids.teamLink = (await prisma.crmAccountPerson.create({ data: { tenantId: A, accountId: ids.team, personId: ids.teamPerson } })).id;
    // A team person at Sam's private account: the link names a record the owner may not see.
    ids.hiddenLink = (await prisma.crmAccountPerson.create({ data: { tenantId: A, accountId: ids.samPrivate, personId: ids.teamPerson } })).id;
    ids.lead = (
        await prisma.crmLead.create({ data: { tenantId: A, companyName: 'Lead Co', personName: 'Lee', ownerUserId: users.sam, assignedAt: new Date() } })
    ).id;
    const pipeline = await prisma.crmPipeline.create({ data: { tenantId: A, name: 'Sales' } });
    const stage = await prisma.crmStage.create({
        data: { tenantId: A, pipelineId: pipeline.id, name: 'New', kind: 'OPEN', position: 1 },
    });
    const deal = (accountId: string, title: string) =>
        prisma.crmDeal.create({
            data: {
                tenantId: A,
                pipelineId: pipeline.id,
                stageId: stage.id,
                accountId,
                title,
                titleKey: title.toLowerCase(),
                amountMinor: 125000,
                currency: 'EUR',
            },
        });
    ids.teamDeal = (await deal(ids.team, 'Team deal')).id;
    ids.samDeal = (await deal(ids.samPrivate, 'Sam deal')).id;
});

afterAll(async () => {
    if (saved === undefined) delete process.env.MODULE_PREVIEW_CRM_TENANTS;
    else process.env.MODULE_PREVIEW_CRM_TENANTS = saved;
    const inTenants = { where: { tenantId: { in: TENANTS } } };
    await deleteAuditRowsForTenants(prisma, TENANTS);
    await prisma.crmDeal.deleteMany(inTenants);
    await prisma.crmStage.deleteMany(inTenants);
    await prisma.crmPipeline.deleteMany(inTenants);
    await prisma.crmLead.deleteMany(inTenants);
    await prisma.crmAccountPerson.deleteMany(inTenants);
    await prisma.crmIdentifier.deleteMany(inTenants);
    await prisma.crmPerson.deleteMany(inTenants);
    await prisma.crmAccount.deleteMany(inTenants);
    await prisma.tenantApiKey.deleteMany(inTenants);
    await prisma.tenant.updateMany({ where: { id: { in: TENANTS } }, data: { deletedAt: new Date() } });
    await prisma.tenantMembership.deleteMany(inTenants);
    await prisma.user.deleteMany({ where: { id: { in: TENANTS.map((t) => `sys_${t}`) } } });
    await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
    await deleteOrgAuditRowsForOrganizations(prisma, Object.values(orgIds));
    await prisma.organization.deleteMany({ where: { id: { in: Object.values(orgIds) } } });
    await deleteAuditRowsForUsers(prisma, userIds);
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
});

describe('while the organization holds CRM', () => {
    it('is open, names its contract and kinds, and exports what the owner may see', async () => {
        expect(await readModuleExportStatus(await ctxOf('owner'), 'crm')).toEqual({
            module: 'CRM',
            open: true,
            phase: 'ACTIVE',
            contract: 'inflect-crm-export/1',
            kinds: ['accounts', 'people', 'account-people', 'leads', 'deals', 'quote-revisions'],
            // CRM keeps no files.
            filesKind: null,
            // Nor anything that asks for more than the owner's role.
            withheld: [],
            ownAccess: null,
        });

        const accounts = await exportAll('accounts');
        expect(idsOf(accounts)).toEqual([ids.team, ids.ownerPrivate].sort());
        expect(accounts.find((a) => a.id === ids.team)).toMatchObject({
            name: 'Team Co',
            visibility: 'TEAM',
            identifiers: [{ kind: 'COMPANY_NUMBER', jurisdiction: 'BG', value: '123456789', verified: true, verifiedAt: expect.any(String) }],
        });
        expect(idsOf(await exportAll('people'))).toEqual([ids.teamPerson]);
        // The encrypted address comes back as written.
        expect((await exportAll('people'))[0].emailAddress).toBe(`tina-${SUITE}@customer.test`);
        expect(idsOf(await exportAll('account-people'))).toEqual([ids.teamLink]);
        expect(idsOf(await exportAll('leads'))).toEqual([ids.lead]);
        const deals = await exportAll('deals');
        expect(idsOf(deals)).toEqual([ids.teamDeal]);
        expect(deals[0]).toMatchObject({ amount: '1250.00', currency: 'EUR', pipelineName: 'Sales', stageName: 'New', stageKind: 'OPEN' });
        expect(await exportAll('quote-revisions')).toEqual([]);
    });

    it('reads a kind page by page, each page bounded, the last with no cursor', async () => {
        const extra = MODULE_EXPORT_PAGE_SIZE + 5;
        await prisma.crmAccount.createMany({
            data: Array.from({ length: extra }, (_, i) => ({ tenantId: A, name: `Bulk ${i}`, nameKey: `bulk ${i}` })),
        });
        const first = await exportModuleRecordsPage(await ctxOf('owner'), 'crm', 'accounts', null);
        expect(first.rows).toHaveLength(MODULE_EXPORT_PAGE_SIZE);
        expect(first.nextCursor).toBe(first.rows[first.rows.length - 1].id);
        const second = await exportModuleRecordsPage(await ctxOf('owner'), 'crm', 'accounts', first.nextCursor);
        expect(second.rows).toHaveLength(extra + 2 - MODULE_EXPORT_PAGE_SIZE);
        expect(second.nextCursor).toBeNull();
        const all = [...first.rows, ...second.rows].map((r) => r.id as string);
        expect(new Set(all).size).toBe(all.length);
        await prisma.crmAccount.deleteMany({ where: { tenantId: A, name: { startsWith: 'Bulk ' } } });
    });

    it('refuses a seller, an API key, an agent, an unknown kind and a bad cursor; audits each page by counts', async () => {
        expect(await reasonOf(readModuleExportStatus(await ctxOf('sam'), 'crm'))).toBe('MODULE_EXPORT_NEEDS_OWNER');
        // An ADMIN does not hold the owner's key either.
        expect(await reasonOf(readModuleExportStatus(await ctxOf('pat'), 'crm'))).toBe('MODULE_EXPORT_NEEDS_OWNER');
        const owner = await ctxOf('owner');
        expect(await reasonOf(exportModuleRecordsPage({ ...owner, apiKeyId: 'key-1' }, 'crm', 'accounts', null))).toBe(
            MODULE_EXPORT_NEEDS_A_PERSON,
        );
        expect(await reasonOf(exportModuleRecordsPage({ ...owner, agentId: 'agent-1' }, 'crm', 'accounts', null))).toBe(
            MODULE_EXPORT_NEEDS_A_PERSON,
        );
        expect(
            await prisma.auditLog.count({
                where: { tenantId: A, action: 'AUTHZ_DENIED', detailsJson: { path: ['reason'], equals: MODULE_EXPORT_NEEDS_A_PERSON } },
            }),
        ).toBe(2);
        expect(await reasonOf(exportModuleRecordsPage(owner, 'crm', 'timeline', null))).toBe('MODULE_EXPORT_UNKNOWN_KIND');
        expect(await reasonOf(exportModuleRecordsPage(owner, 'crm', 'accounts', 'x'.repeat(65)))).toBe('MODULE_EXPORT_BAD_CURSOR');
        expect(await reasonOf(readModuleExportStatus(owner, 'nope'))).toBe('Not Found');

        const rows = await prisma.auditLog.findMany({
            where: { tenantId: A, action: 'MODULE_RECORDS_EXPORTED' },
            select: { userId: true, detailsJson: true },
        });
        expect(rows.length).toBeGreaterThan(0);
        for (const r of rows) {
            expect(r.userId).toBe(users.owner);
            expect(Object.keys(r.detailsJson as object).sort()).toEqual(
                ['category', 'contract', 'event', 'kind', 'module', 'more', 'phase', 'rows'].sort(),
            );
        }
    });

    it('answers why not for a module whose exports wait for a switch, was not granted, or is not released here', async () => {
        const owner = await ctxOf('owner');
        const saved = process.env.PM_WORKSPACE_EXPORT;
        delete process.env.PM_WORKSPACE_EXPORT;
        try {
            expect(await readModuleExportStatus(owner, 'pm')).toEqual({ module: 'PM', open: false, reason: 'MODULE_EXPORT_NOT_RELEASED' });
            // The switch opens nothing by itself: the module's own release and grant are asked too.
            process.env.PM_WORKSPACE_EXPORT = '1';
            expect(await readModuleExportStatus(owner, 'pm')).toMatchObject({ module: 'PM', open: false });
        } finally {
            if (saved === undefined) delete process.env.PM_WORKSPACE_EXPORT;
            else process.env.PM_WORKSPACE_EXPORT = saved;
        }
        expect(await readModuleExportStatus(owner, 'erp')).toEqual({ module: 'ERP', open: false, reason: 'MODULE_EXPORT_NOT_RELEASED' });
    });
});

describe('after the organization’s right to CRM ends', () => {
    it('CRM’s routes refuse the owner, and the export still answers through the exit window', async () => {
        expect(await send({ offer: 'CRM', kind: 'ENDED', exitWindowDays: 30 })).toMatchObject({ outcome: 'APPLIED' });
        const owner = await ctxOf('owner');
        expect(owner.heldModules ?? []).toEqual([]);

        getTenantCtxMock.mockResolvedValue(owner);
        const req = new NextRequest(`http://localhost/api/t/${A}/crm/accounts`, { method: 'GET' });
        const crmRes = await (accountsRoute.GET as unknown as Handler)(req, { params: Promise.resolve({ tenantSlug: A }) });
        expect(crmRes.status).toBe(403);

        const { exportUntil } = await prisma.organizationModuleSubscription.findFirstOrThrow({ where: { offer: 'CRM', organizationId: orgIds[ORG] } });
        // With the day it closes, where the owner has to act on it.
        expect(await readModuleExportStatus(owner, 'crm')).toMatchObject({ open: true, phase: 'ENDED_EXIT_WINDOW', until: exportUntil!.toISOString() });
        expect(idsOf(await exportAll('accounts'))).toEqual([ids.team, ids.ownerPrivate].sort());
        expect(idsOf(await exportAll('deals'))).toEqual([ids.teamDeal]);
        // The export held CRM for its own read transaction only.
        expect((await ctxOf('owner')).heldModules ?? []).toEqual([]);
    });

    it('reads nothing through the CRM exporter outside a context that holds CRM', async () => {
        // The module's own row policy still stands: the same read, in a
        // transaction whose context does not hold CRM, sees no row.
        const { runInTenantReadContext } = await import('@/lib/db-context');
        const page = await runInTenantReadContext(await ctxOf('owner'), (db) =>
            readCrmExportPage(db, { tenantId: A, userId: users.owner }, 'accounts', null, 10),
        );
        expect(page.rows).toEqual([]);
    });

    it('closes at once when the grant is revoked, and opens again when it is restored', async () => {
        await prisma.organizationModuleGrant.updateMany({ where: { organizationId: orgIds[ORG], module: 'CRM' }, data: { revokedAt: new Date() } });
        try {
            expect(await readModuleExportStatus(await ctxOf('owner'), 'crm')).toEqual({
                module: 'CRM',
                open: false,
                reason: 'MODULE_EXPORT_NOT_GRANTED',
            });
            const err = await exportModuleRecordsPage(await ctxOf('owner'), 'crm', 'accounts', null).catch((e) => e);
            expect(err.details).toEqual({ reason: MODULE_EXPORT_CLOSED, standing: 'MODULE_EXPORT_NOT_GRANTED' });
        } finally {
            await prisma.organizationModuleGrant.updateMany({ where: { organizationId: orgIds[ORG], module: 'CRM' }, data: { revokedAt: null } });
        }
        expect(await readModuleExportStatus(await ctxOf('owner'), 'crm')).toMatchObject({ open: true });
    });

    it('answers through the route for the owner, and refuses an admin', async () => {
        const get = async (who: string, query: string) => {
            getTenantCtxMock.mockResolvedValue(await ctxOf(who));
            const req = new NextRequest(`http://localhost/api/t/${A}/admin/module-exports/crm${query}`, { method: 'GET' });
            return (exportRoute.GET as unknown as Handler)(req, { params: Promise.resolve({ tenantSlug: A, moduleId: 'crm' }) });
        };
        const status = await get('owner', '');
        expect(status.status).toBe(200);
        expect(await status.json()).toMatchObject({ module: 'CRM', open: true, phase: 'ENDED_EXIT_WINDOW', contract: 'inflect-crm-export/1' });
        const page = await get('owner', '?kind=deals');
        expect(page.status).toBe(200);
        expect(await page.json()).toMatchObject({ kind: 'deals', rows: [{ id: ids.teamDeal }], nextCursor: null });
        // An ADMIN does not hold `admin.tenant_lifecycle`: refused before the usecase.
        expect((await get('pat', '')).status).toBe(403);
        expect((await get('owner', '?kind=nope')).status).toBe(400);
    });

    it('closes when the exit window ends', async () => {
        // Reactivated, then ended again with a one-day window that ended long ago.
        const reactivatedAt = new Date(Date.now() - 5 * 86_400_000);
        expect(await send({ offer: 'CRM', kind: 'ACTIVATED' }, reactivatedAt)).toMatchObject({ outcome: 'APPLIED' });
        expect(
            await send({ offer: 'CRM', kind: 'ENDED', exitWindowDays: 1 }, new Date(reactivatedAt.getTime() + 60_000)),
        ).toMatchObject({ outcome: 'APPLIED' });
        const owner = await ctxOf('owner');
        expect(await readModuleExportStatus(owner, 'crm')).toEqual({ module: 'CRM', open: false, reason: 'MODULE_EXPORT_WINDOW_CLOSED' });
        const err = await exportModuleRecordsPage(owner, 'crm', 'accounts', null).catch((e) => e);
        expect(err.details).toEqual({ reason: MODULE_EXPORT_CLOSED, standing: 'MODULE_EXPORT_WINDOW_CLOSED' });
    });
});

describe('with no subscription', () => {
    afterEach(() => {
        mockBillingMode = 'SAAS';
    });

    it('is closed on a hosted deployment, and open on a self-hosted one', async () => {
        const owner = await ctxOf('owner', S);
        expect(await readModuleExportStatus(owner, 'crm')).toEqual({ module: 'CRM', open: false, reason: 'MODULE_EXPORT_WINDOW_CLOSED' });
        mockBillingMode = 'SELFHOSTED';
        expect(await readModuleExportStatus(await ctxOf('owner', S), 'crm')).toMatchObject({ open: true, phase: 'SELF_HOSTED_DEFAULT' });
        const page = await exportModuleRecordsPage(await ctxOf('owner', S), 'crm', 'accounts', null);
        expect(page.rows).toEqual([]);
    });
});
