/**
 * Islestone is sold (8.1d), on a real database and a hosted server:
 *
 *   - an organization that held the module by its grant from before keeps it in full, with no
 *     plan and no seat, is shown the plan it could have, and is turned into a trial by nobody
 *     (8.1b);
 *   - the operator gives it a plan by the route a payment would use one day. A plan that counts
 *     no seats changes nothing for anybody; one that counts them closes the module to whoever
 *     has none, until an administrator gives them one;
 *   - from its first plan on, in whatever state, the plan decides: a lapsed one leaves the
 *     module to be read, an ended one closes it, and the daily pass ends what lapsed;
 *   - its plan takes nothing from the organization's other plans, and theirs nothing from it;
 *   - without a grant nobody has it, whatever is sold.
 */
import { randomUUID } from 'crypto';

import { PrismaClient, type ModuleOffer, type Prisma } from '@prisma/client';
import { NextRequest } from 'next/server';

import { runModuleSubscriptionLifecycle } from '@/app-layer/jobs/module-subscription-lifecycle';
import type { OrgContext } from '@/app-layer/types';
import { assignModuleSeat, listModuleSeatCandidates, listOrganizationModuleSeats, releaseModuleSeat } from '@/app-layer/usecases/module-seats';
import { getOrganizationModuleSubscriptionsAsPlatform, readModulePlansForOrganization, startModuleTrialAsOwner } from '@/app-layer/usecases/module-subscriptions';
import { POST } from '@/app/api/admin/organizations/[slug]/module-subscriptions/route';
import type { GrantedModuleId } from '@/lib/modules/gate';
import { getOrgPermissions } from '@/lib/permissions';
import { hashForLookup } from '@/lib/security/encryption';
import { readModuleAccess, readModuleExportStanding, readModuleSeatTerms } from '@/lib/server/module-grants.server';

import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';

jest.mock('@/lib/billing/billing-mode', () => ({ getBillingMode: () => 'SAAS' }));

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);

const SUITE = randomUUID().slice(0, 8);
const DAY = 86_400_000;
const NOW = Date.now();
const ago = (days: number) => new Date(NOW - days * DAY);
const KEY = `platform-key-${SUITE}-0123456789abcdef`;

/** Holds PM by its grant, as every organization that had it before the sale. */
const HOLDS = `po-holds-${SUITE}`;
/** Had CRM and ERP once, and holds PM now. */
const MOVED = `po-moved-${SUITE}`;
/** Holds PM, and is given a plan of it by the operator. */
const GIVEN = `po-given-${SUITE}`;
/** Holds PM, with a plan in one state after another. */
const PLANNED = `po-planned-${SUITE}`;
/** Buys CRM, with a row for every offer there is. */
const SELLS = `po-crm-${SUITE}`;
/** Holds nothing. */
const NOTHING = `po-none-${SUITE}`;
const ORGS = [HOLDS, MOVED, GIVEN, PLANNED, SELLS, NOTHING] as const;

const saved = {
    MODULE_PREVIEW_PM_TENANTS: process.env.MODULE_PREVIEW_PM_TENANTS,
    MODULE_PREVIEW_CRM_TENANTS: process.env.MODULE_PREVIEW_CRM_TENANTS,
    PLATFORM_ADMIN_API_KEY: process.env.PLATFORM_ADMIN_API_KEY,
};
const orgId: Record<string, string> = {};
let ownerId = '';

type StoredDates = Pick<Prisma.OrganizationModuleSubscriptionUncheckedCreateInput, 'trialEndsAt' | 'graceEndsAt' | 'endedAt' | 'exportUntil'>;
/** A PM subscription in every state, its dates long past. */
const STATES: ReadonlyArray<{ status: 'TRIALING' | 'PAST_DUE' | 'SUSPENDED' | 'ENDED' | 'ACTIVE' } & StoredDates> = [
    { status: 'TRIALING', trialEndsAt: ago(90), graceEndsAt: ago(80) },
    { status: 'PAST_DUE', graceEndsAt: ago(80) },
    { status: 'SUSPENDED' },
    { status: 'ENDED', endedAt: ago(90), exportUntil: ago(60) },
    { status: 'ACTIVE' },
];

const at = (org: string) => ({ id: `t-${org}`, slug: `t-${org}`, organizationId: orgId[org] });
const accessOf = (org: string) => readModuleAccess(at(org));
/** What the owner holds there, who has no seat of anything. */
const ownersAccess = (org: string) => readModuleAccess(at(org), { userId: ownerId });
const IN_FULL = { full: ['PM'], readOnly: [] };

function ownerOf(org: string): OrgContext {
    return {
        requestId: `req-${SUITE}`,
        userId: ownerId,
        organizationId: orgId[org],
        orgSlug: org,
        orgRole: 'ORG_OWNER',
        permissions: getOrgPermissions('ORG_OWNER'),
    };
}

/** Write a subscription as the one writer would leave it, and take back what stood there. */
async function store(org: string, offer: ModuleOffer, row: { status: 'TRIALING' | 'PAST_DUE' | 'SUSPENDED' | 'ENDED' | 'ACTIVE'; seats?: number | null } & StoredDates) {
    await prisma.organizationModuleSubscription.deleteMany({ where: { organizationId: orgId[org], offer } });
    return prisma.organizationModuleSubscription.create({
        data: { organizationId: orgId[org], offer, provider: 'OPERATOR', lastEventAt: ago(100), ...row },
    });
}

const stored = async (org: string) => ({
    subscriptions: await prisma.organizationModuleSubscription.count({ where: { organizationId: orgId[org] } }),
    events: await prisma.moduleBillingEvent.count({ where: { organizationId: orgId[org] } }),
    audited: await prisma.orgAuditLog.count({ where: { organizationId: orgId[org], action: 'ORG_MODULE_SUBSCRIPTION_CHANGED' } }),
});
const NOTHING_STORED = { subscriptions: 0, events: 0, audited: 0 };

beforeAll(async () => {
    process.env.PLATFORM_ADMIN_API_KEY = KEY;
    process.env.MODULE_PREVIEW_PM_TENANTS = ORGS.map((o) => at(o).slug).join(',');
    process.env.MODULE_PREVIEW_CRM_TENANTS = at(SELLS).slug;
    const email = `owner-${SUITE}@example.test`;
    ownerId = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: 'Owner' } })).id;
    const grants: Record<(typeof ORGS)[number], GrantedModuleId[]> = { [HOLDS]: ['PM'], [MOVED]: ['PM'], [GIVEN]: ['PM'], [PLANNED]: ['PM'], [SELLS]: ['CRM'], [NOTHING]: [] };
    for (const org of ORGS) {
        orgId[org] = (await prisma.organization.create({ data: { name: org, slug: org } })).id;
        await prisma.organizationModuleGrant.createMany({ data: grants[org].map((module) => ({ organizationId: orgId[org], module })) });
        const { id, slug } = at(org);
        await prisma.tenant.create({ data: { id, slug, name: org, organizationId: orgId[org] } });
        await prisma.tenantMembership.create({ data: { tenantId: id, userId: ownerId, role: 'OWNER' } });
    }
    await store(MOVED, 'CRM', { status: 'ENDED', endedAt: ago(90), exportUntil: ago(60) });
    await store(MOVED, 'ERP', { status: 'SUSPENDED', seats: 1 });
});

afterAll(async () => {
    for (const [name, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
    }
    const tenants = ORGS.map((o) => at(o).id);
    await prisma.tenant.updateMany({ where: { id: { in: tenants } }, data: { deletedAt: new Date() } });
    await prisma.tenantMembership.deleteMany({ where: { tenantId: { in: tenants } } });
    // The daily pass told the owner of the plan that ended.
    await prisma.notification.deleteMany({ where: { tenantId: { in: tenants } } });
    await prisma.notificationOutbox.deleteMany({ where: { tenantId: { in: tenants } } });
    await deleteAuditRowsForTenants(prisma, tenants);
    await prisma.tenant.deleteMany({ where: { id: { in: tenants } } });
    await prisma.organizationModuleSeat.deleteMany({ where: { organizationId: { in: Object.values(orgId) } } });
    await deleteOrgAuditRowsForOrganizations(prisma, Object.values(orgId));
    await prisma.organization.deleteMany({ where: { id: { in: Object.values(orgId) } } });
    await deleteAuditRowsForUsers(prisma, [ownerId]);
    await prisma.user.deleteMany({ where: { id: ownerId } });
    await prisma.$disconnect();
});

describe('an organization that held the module before it was sold', () => {
    it('keeps it in full, with no plan and no seat, and is shown the plan it could have', async () => {
        for (const org of [HOLDS, MOVED]) {
            expect(await accessOf(org)).toEqual(IN_FULL);
            expect(await ownersAccess(org)).toEqual({ ...IN_FULL, unseated: [] });
            expect(await readModuleSeatTerms(orgId[org], 'PM')).toEqual({ granted: true, access: 'FULL', seats: null });
            expect(await readModuleExportStanding(at(org).id, 'PM')).toEqual({ open: true, phase: 'NOT_GOVERNED' });
        }
        const plans = await readModulePlansForOrganization(ownerOf(HOLDS));
        expect(plans).toMatchObject({ billingMode: 'SAAS', paidCheckout: 'OFF', granted: ['PM'] });
        expect(plans.terms).toEqual([expect.objectContaining({ module: 'PM', access: 'FULL', phase: 'NOT_GOVERNED' })]);
        expect(plans.offers.map((o) => [o.offer, o.subscription, o.trialRefusal])).toEqual([
            ['CRM', null, 'NOT_GRANTED'],
            ['ERP', null, 'NOT_GRANTED'],
            ['BUSINESS', null, 'NOT_GRANTED'],
            ['PM', null, 'HELD_WITHOUT_PLAN'],
        ]);
        expect(await stored(HOLDS)).toEqual(NOTHING_STORED);
    });

    it('is made a trial by nobody, and is told why', async () => {
        for (const org of [HOLDS, MOVED]) {
            const before = await stored(org);
            await expect(startModuleTrialAsOwner(ownerOf(org), { offer: 'PM', commandId: `cmd-${SUITE}` })).rejects.toMatchObject({
                status: 409,
                message: 'This organization already has full use of a module of this plan, with no plan and no end date. A trial would end that.',
                details: { reason: 'MODULE_TRIAL_HELD_WITHOUT_PLAN' },
            });
            expect(await stored(org)).toEqual(before);
            expect(await accessOf(org)).toEqual(IN_FULL);
        }
    });

    it('is given a plan by the operator: without a number of seats nobody notices, with one only whoever has a seat goes on', async () => {
        const send = async (eventId: string, body: Record<string, unknown>) => {
            const headers = { 'content-type': 'application/json', 'x-platform-admin-key': KEY };
            const url = `http://localhost/api/admin/organizations/${GIVEN}/module-subscriptions`;
            const request = new NextRequest(url, { method: 'POST', headers, body: JSON.stringify({ provider: 'OPERATOR', eventId: `evt-${SUITE}-${eventId}`, offer: 'PM', ...body }) });
            return (await POST(request, { params: Promise.resolve({ slug: GIVEN }) })).status;
        };
        // As the module map tells the operator to write it.
        expect(await send('given', { kind: 'ACTIVATED', seats: null })).toBe(201);
        expect(await ownersAccess(GIVEN)).toEqual({ ...IN_FULL, unseated: [] });
        const admin = ownerOf(GIVEN);
        const seats = async () => (await listOrganizationModuleSeats(admin)).modules.find((m) => m.module === 'PM');
        expect(await seats()).toEqual({ module: 'PM', granted: true, access: 'FULL', seats: null, claimed: 0, reserved: 0 });

        expect(await send('counted', { kind: 'SEATS_CHANGED', seats: 1 })).toBe(201);
        expect(await accessOf(GIVEN)).toEqual(IN_FULL);
        expect(await ownersAccess(GIVEN)).toEqual({ full: [], readOnly: [], unseated: ['PM'] });
        expect((await listModuleSeatCandidates(admin, { module: 'PM' })).candidates.map((c) => c.userId)).toEqual([ownerId]);
        const { seatId } = await assignModuleSeat(admin, { module: 'PM', userId: ownerId });
        expect(await ownersAccess(GIVEN)).toEqual({ ...IN_FULL, unseated: [] });
        expect(await seats()).toMatchObject({ seats: 1, claimed: 1 });
        await releaseModuleSeat(admin, { seatId });
        expect(await ownersAccess(GIVEN)).toEqual({ full: [], readOnly: [], unseated: ['PM'] });
    });
});

describe('an organization that has a plan of it', () => {
    it('is judged by the plan, in whatever state it is', async () => {
        const seen: unknown[] = [];
        for (const state of STATES) {
            await store(PLANNED, 'PM', state);
            seen.push([state.status, await accessOf(PLANNED), (await readModuleExportStanding(at(PLANNED).id, 'PM')).open]);
            const view = await getOrganizationModuleSubscriptionsAsPlatform({ organizationSlug: PLANNED });
            expect(view.subscriptions).toEqual([expect.objectContaining({ offer: 'PM', status: state.status })]);
        }
        expect(seen).toEqual([
            ['TRIALING', { full: [], readOnly: ['PM'] }, true],
            ['PAST_DUE', { full: [], readOnly: ['PM'] }, true],
            ['SUSPENDED', { full: [], readOnly: ['PM'] }, true],
            ['ENDED', { full: [], readOnly: [] }, false],
            ['ACTIVE', IN_FULL, true],
        ]);
    });

    it('has a lapsed one ended by the daily pass, with time left to take its records away', async () => {
        for (const state of STATES.slice(0, 2)) {
            const { id } = await store(PLANNED, 'PM', state);
            const pass = await runModuleSubscriptionLifecycle({ now: new Date(NOW) });
            expect(pass.offboarding.failed).toBe(0);
            const after = await prisma.organizationModuleSubscription.findUniqueOrThrow({ where: { id } });
            expect({ from: state.status, to: after.status }).toEqual({ from: state.status, to: 'ENDED' });
            expect(after.exportUntil!.getTime()).toBeGreaterThan(NOW);
            expect(await accessOf(PLANNED)).toEqual({ full: [], readOnly: [] });
            expect((await readModuleExportStanding(at(PLANNED).id, 'PM')).open).toBe(true);
        }
    });

    it('takes nothing from its other plans, nor they from it, and all are read', async () => {
        for (const status of ['ACTIVE', 'SUSPENDED'] as const) {
            await store(SELLS, 'PM', { status });
            await store(SELLS, 'BUSINESS', { status: 'SUSPENDED' });
            await store(SELLS, 'ERP', { status: 'SUSPENDED' });
            // Written last, so that a read which stops one row short is likely to miss it.
            await store(SELLS, 'CRM', { status: 'ACTIVE' });
            expect(await accessOf(SELLS)).toEqual({ full: ['CRM'], readOnly: [] });
            const view = await getOrganizationModuleSubscriptionsAsPlatform({ organizationSlug: SELLS });
            expect(view.subscriptions.map((s) => s.offer)).toEqual(['CRM', 'ERP', 'BUSINESS', 'PM']);
            const plans = await readModulePlansForOrganization(ownerOf(SELLS));
            expect(plans.offers.map((o) => [o.offer, o.subscription?.status])).toEqual([
                ['CRM', 'ACTIVE'],
                ['ERP', 'SUSPENDED'],
                ['BUSINESS', 'SUSPENDED'],
                ['PM', status],
            ]);
        }
    });
});

describe('an organization without the module', () => {
    it('is given it by no sale, and can try nothing it was not granted', async () => {
        expect(await accessOf(NOTHING)).toEqual({ full: [], readOnly: [] });
        const plans = await readModulePlansForOrganization(ownerOf(NOTHING));
        expect(plans.offers.find((o) => o.offer === 'PM')?.trialRefusal).toBe('NOT_GRANTED');
    });
});
