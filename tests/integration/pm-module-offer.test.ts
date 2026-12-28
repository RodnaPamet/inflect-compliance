/**
 * The offer PM can be read and is not sold (Islestone 8.1a), on a real database and a
 * hosted server:
 *
 *   - an organization that holds the module by its grant keeps it in full, is shown no
 *     plan for it and is charged nothing: every way to write a subscription for it is
 *     refused, and nothing is stored;
 *   - a row a later release wrote (this one is what a rollback comes back to) is read by
 *     every reader and moves nobody's access: it is not ended by the calendar, tells
 *     nobody, and takes nothing from the organization's other subscriptions;
 *   - on the day the module is put on the list of sold modules, an organization with no
 *     subscription for it loses nothing, and one that has a subscription is judged by it;
 *   - on that day no owner can turn what the organization holds without an end into a trial
 *     (8.1b).
 */
import { randomUUID } from 'crypto';

import { ModuleBillingProvider, PrismaClient, type ModuleOffer, type Prisma } from '@prisma/client';
import { NextRequest } from 'next/server';

import { runModuleSubscriptionLifecycle } from '@/app-layer/jobs/module-subscription-lifecycle';
import type { OrgContext } from '@/app-layer/types';
import {
    getOrganizationModuleSubscriptionsAsPlatform,
    readModulePlansForOrganization,
    recordModuleBillingEvent,
    startModuleTrialAsOwner,
} from '@/app-layer/usecases/module-subscriptions';
import { POST } from '@/app/api/admin/organizations/[slug]/module-subscriptions/route';
import { MODULE_BILLING_EVENT_KINDS } from '@/lib/billing/module-subscription-transitions';
import type { GrantedModuleId } from '@/lib/modules/gate';
import { getOrgPermissions } from '@/lib/permissions';
import { hashForLookup } from '@/lib/security/encryption';
import { readModuleAccess, readModuleExportStanding, readModuleSeatTerms } from '@/lib/server/module-grants.server';

import { deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { withModuleOnSale } from '../helpers/module-on-sale';

jest.mock('@/lib/billing/billing-mode', () => ({ getBillingMode: () => 'SAAS' }));

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);

const SUITE = randomUUID().slice(0, 8);
const DAY = 86_400_000;
const NOW = Date.now();
const ago = (days: number) => new Date(NOW - days * DAY);
const KEY = `platform-key-${SUITE}-0123456789abcdef`;

/** Holds PM by its grant, as every organization with the module does today. */
const HOLDS = `po-holds-${SUITE}`;
/** Had CRM and ERP once, and holds PM now. */
const MOVED = `po-moved-${SUITE}`;
/** Holds PM, and a later release wrote it a subscription. */
const LATER = `po-later-${SUITE}`;
/** Buys CRM, with a row for every offer there is. */
const SELLS = `po-crm-${SUITE}`;
/** Holds nothing. */
const NOTHING = `po-none-${SUITE}`;
const ORGS = [HOLDS, MOVED, LATER, SELLS, NOTHING] as const;

const saved = {
    MODULE_PREVIEW_PM_TENANTS: process.env.MODULE_PREVIEW_PM_TENANTS,
    MODULE_PREVIEW_CRM_TENANTS: process.env.MODULE_PREVIEW_CRM_TENANTS,
    PLATFORM_ADMIN_API_KEY: process.env.PLATFORM_ADMIN_API_KEY,
};
const orgId: Record<string, string> = {};
let ownerId = '';

type StoredDates = Pick<Prisma.OrganizationModuleSubscriptionUncheckedCreateInput, 'trialEndsAt' | 'graceEndsAt' | 'endedAt' | 'exportUntil'>;
/** A PM subscription in every state a later release can leave behind, each one that gives less than full use. */
const LATER_STATES: ReadonlyArray<{ status: 'TRIALING' | 'PAST_DUE' | 'SUSPENDED' | 'ENDED' | 'ACTIVE' } & StoredDates> = [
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

/** Write a subscription as a later release's writer would leave it, and take back what stood there. */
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
const NOT_SOLD = { status: 409, details: { reason: 'MODULE_OFFER_NOT_SOLD_YET' } };

beforeAll(async () => {
    process.env.PLATFORM_ADMIN_API_KEY = KEY;
    process.env.MODULE_PREVIEW_PM_TENANTS = ORGS.map((o) => at(o).slug).join(',');
    process.env.MODULE_PREVIEW_CRM_TENANTS = at(SELLS).slug;
    const email = `owner-${SUITE}@example.test`;
    ownerId = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: 'Owner' } })).id;
    const grants: Record<(typeof ORGS)[number], GrantedModuleId[]> = { [HOLDS]: ['PM'], [MOVED]: ['PM'], [LATER]: ['PM'], [SELLS]: ['CRM'], [NOTHING]: [] };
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
    await prisma.tenant.deleteMany({ where: { id: { in: tenants } } });
    await deleteOrgAuditRowsForOrganizations(prisma, Object.values(orgId));
    await prisma.organization.deleteMany({ where: { id: { in: Object.values(orgId) } } });
    await deleteAuditRowsForUsers(prisma, [ownerId]);
    await prisma.user.deleteMany({ where: { id: ownerId } });
    await prisma.$disconnect();
});

describe('an organization that holds the module today', () => {
    it('holds it in full, with no subscription, no seat and no plan to buy', async () => {
        for (const org of [HOLDS, MOVED]) {
            expect(await accessOf(org)).toEqual(IN_FULL);
            expect(await ownersAccess(org)).toEqual({ ...IN_FULL, unseated: [] });
            expect(await readModuleExportStanding(at(org).id, 'PM')).toEqual({ open: true, phase: 'NOT_GOVERNED' });
        }
        const plans = await readModulePlansForOrganization(ownerOf(HOLDS));
        expect(plans).toMatchObject({ billingMode: 'SAAS', paidCheckout: 'OFF', granted: [], terms: [] });
        expect(plans.offers.map((o) => [o.offer, o.subscription, o.trialRefusal])).toEqual([
            ['CRM', null, 'NOT_GRANTED'],
            ['ERP', null, 'NOT_GRANTED'],
            ['BUSINESS', null, 'NOT_GRANTED'],
        ]);
    });

    it('cannot be given, try or be charged for a plan of it, whoever sends the event', async () => {
        for (const provider of Object.values(ModuleBillingProvider)) {
            for (const kind of MODULE_BILLING_EVENT_KINDS) {
                const event = { organizationSlug: HOLDS, provider, providerEventId: `evt-${SUITE}-${provider}-${kind}`, offer: 'PM' as const, kind, occurredAt: ago(1) };
                await expect(recordModuleBillingEvent(event)).rejects.toMatchObject(NOT_SOLD);
            }
        }
        await expect(startModuleTrialAsOwner(ownerOf(HOLDS), { offer: 'PM', commandId: `cmd-${SUITE}` })).rejects.toMatchObject(NOT_SOLD);
        // The platform operator's route does not know the word.
        const answer = (slug: string, offer: string) => {
            const body = JSON.stringify({ provider: 'OPERATOR', eventId: `evt-${SUITE}-${offer}`, offer, kind: 'ACTIVATED' });
            const headers = { 'content-type': 'application/json', 'x-platform-admin-key': KEY };
            const url = `http://localhost/api/admin/organizations/${slug}/module-subscriptions`;
            return POST(new NextRequest(url, { method: 'POST', headers, body }), { params: Promise.resolve({ slug }) });
        };
        expect((await answer(HOLDS, 'PM')).status).toBe(400);
        // The same request for an offer that is sold is taken, so it was the offer that was refused.
        expect((await answer(NOTHING, 'CRM')).status).toBe(201);

        expect(await stored(HOLDS)).toEqual(NOTHING_STORED);
        expect(await accessOf(HOLDS)).toEqual(IN_FULL);
    });
});

describe('a subscription for PM that a later release wrote', () => {
    it('is read, and in any state takes the module from nobody', async () => {
        for (const state of LATER_STATES) {
            await store(LATER, 'PM', { seats: 1, ...state });
            expect({ status: state.status, access: await accessOf(LATER) }).toEqual({ status: state.status, access: IN_FULL });
            expect(await ownersAccess(LATER)).toEqual({ ...IN_FULL, unseated: [] });
            expect(await readModuleExportStanding(at(LATER).id, 'PM')).toEqual({ open: true, phase: 'NOT_GOVERNED' });
            const view = await getOrganizationModuleSubscriptionsAsPlatform({ organizationSlug: LATER });
            expect(view.subscriptions).toEqual([expect.objectContaining({ offer: 'PM', status: state.status, seats: 1 })]);
        }
    });

    it('is not ended by the daily pass, which tells nobody of it and fails on nothing', async () => {
        for (const state of LATER_STATES.slice(0, 2)) {
            const before = await store(LATER, 'PM', state);
            const pass = await runModuleSubscriptionLifecycle({ now: new Date(NOW) });
            expect(pass.offboarding.failed).toBe(0);
            expect(pass.subscriptions).toBeGreaterThan(0);
            const after = await prisma.organizationModuleSubscription.findUniqueOrThrow({ where: { id: before.id } });
            expect(after).toEqual(before);
        }
        expect(await prisma.moduleBillingEvent.count({ where: { organizationId: orgId[LATER] } })).toBe(0);
        expect(await prisma.notification.count({ where: { tenantId: at(LATER).id } })).toBe(0);
    });

    it('takes nothing from the organization’s other subscriptions, which are all read beside it', async () => {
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
            ]);
        }
    });
});

describe('the day the module is put on the list of sold modules', () => {
    it('takes it from no organization that holds it without a subscription, nor from a person with no seat', async () => {
        await withModuleOnSale('PM', async () => {
            for (const org of [HOLDS, MOVED]) {
                expect(await accessOf(org)).toEqual(IN_FULL);
                expect(await ownersAccess(org)).toEqual({ ...IN_FULL, unseated: [] });
                expect(await readModuleSeatTerms(orgId[org], 'PM')).toEqual({ granted: true, access: 'FULL', seats: null });
                expect(await readModuleExportStanding(at(org).id, 'PM')).toEqual({ open: true, phase: 'NOT_GOVERNED' });
            }
            const plans = await readModulePlansForOrganization(ownerOf(HOLDS));
            expect(plans.terms).toEqual([expect.objectContaining({ module: 'PM', access: 'FULL', phase: 'NOT_GOVERNED' })]);
        });
        expect(await stored(HOLDS)).toEqual(NOTHING_STORED);
    });

    it('lets no owner start a trial of it where it is held without a plan, and says so on the page', async () => {
        await withModuleOnSale('PM', async () => {
            for (const org of [HOLDS, MOVED]) {
                const before = await stored(org);
                await expect(startModuleTrialAsOwner(ownerOf(org), { offer: 'PM', commandId: `cmd-sale-${SUITE}` })).rejects.toMatchObject({
                    status: 409,
                    message: 'This organization already has full use of a module of this plan, with no plan and no end date. A trial would end that.',
                    details: { reason: 'MODULE_TRIAL_HELD_WITHOUT_PLAN' },
                });
                const plans = await readModulePlansForOrganization(ownerOf(org));
                expect(plans.offers.find((o) => o.offer === 'PM')).toMatchObject({ subscription: null, trialRefusal: 'HELD_WITHOUT_PLAN' });
                expect(await stored(org)).toEqual(before);
                expect(await accessOf(org)).toEqual(IN_FULL);
            }
            const none = await readModulePlansForOrganization(ownerOf(NOTHING));
            expect(none.offers.find((o) => o.offer === 'PM')?.trialRefusal).toBe('NOT_GRANTED');
        });
    });

    it('gives it to nobody without a grant', async () => {
        expect(await withModuleOnSale('PM', () => accessOf(NOTHING))).toEqual({ full: [], readOnly: [] });
    });

    it('judges an organization that has a subscription by it', async () => {
        const seen: unknown[] = [];
        for (const state of LATER_STATES) {
            await store(LATER, 'PM', state);
            seen.push([state.status, await withModuleOnSale('PM', () => accessOf(LATER))]);
        }
        expect(seen).toEqual([
            ['TRIALING', { full: [], readOnly: ['PM'] }],
            ['PAST_DUE', { full: [], readOnly: ['PM'] }],
            ['SUSPENDED', { full: [], readOnly: ['PM'] }],
            ['ENDED', { full: [], readOnly: [] }],
            ['ACTIVE', IN_FULL],
        ]);
    });
});
