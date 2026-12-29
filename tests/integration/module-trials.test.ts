/**
 * An organization's module plans and its owner's trial (Inflect Business
 * P12.2d, the sandbox checkout) against the real database.
 *
 *   - The plans read every offer, the organization's subscription to it and
 *     whether a trial would start now; paid checkout is off; only an owner
 *     is offered a trial.
 *   - Only an organization owner starts one: an admin is refused and the
 *     refusal is on the organization's trail.
 *   - A trial is a SANDBOX TRIAL_STARTED event through the one writer: the
 *     module is held in full at once, and the trail names the owner.
 *   - A command sent again, or several times at once, starts one trial; the same
 *     command for another offer is refused.
 *   - A module is tried once: after a CRM trial, CRM and Inflect Business are
 *     refused, and ERP may still be tried; two commands racing for one offer
 *     start one trial.
 *   - An offer not granted, an audit-edition organization, a self-hosted
 *     deployment and the plan-change brake each refuse by name and write
 *     nothing.
 */
import { randomUUID } from 'crypto';
import { PrismaClient, Role, type OrgRole } from '@prisma/client';

import { prismaTestClient } from '../helpers/db';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { getOrgPermissions } from '@/lib/permissions';
import { prisma as appPrisma } from '@/lib/prisma';
import { readHeldModulesById } from '@/lib/server/module-grants.server';
import type { OrgContext } from '@/app-layer/types';
import {
    ownerTrialEventId,
    readModulePlansForOrganization,
    startModuleTrialAsOwner,
} from '@/app-layer/usecases/module-subscriptions';

let mockBillingMode: 'SAAS' | 'SELFHOSTED' = 'SAAS';
jest.mock('@/lib/billing/billing-mode', () => ({ getBillingMode: () => mockBillingMode }));

let mockPlanChanges = true;
jest.mock('@/lib/billing/module-plan-brake', () => {
    const actual = jest.requireActual('@/lib/billing/module-plan-brake');
    return Object.defineProperty({ ...actual }, 'MODULE_PLAN_CHANGES_ACTIVE', {
        enumerable: true,
        get: () => mockPlanChanges,
    });
});

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);

const SUITE = randomUUID().slice(0, 8);
const DAY = 86_400_000;

/** Granted CRM and ERP; the owner tries CRM, then ERP. */
const TRY = `tr-try-${SUITE}`;
/** Two commands race for one offer. */
const RACE = `tr-race-${SUITE}`;
/** Granted CRM only. */
const CRM_ONLY = `tr-crm-${SUITE}`;
/** An audit-edition organization granted both. */
const AUDIT = `tr-audit-${SUITE}`;
const TENANTS = [TRY, RACE];
const ORGS = { TRY: `org-${TRY}`, RACE: `org-${RACE}`, CRM_ONLY: `org-${CRM_ONLY}`, AUDIT: `org-${AUDIT}` } as const;

const saved = { crm: process.env.MODULE_PREVIEW_CRM_TENANTS, erp: process.env.MODULE_PREVIEW_ERP_TENANTS };
const orgId: Record<string, string> = {};
const users: Record<string, string> = {};

function ctxOf(org: string, name: string, role: OrgRole): OrgContext {
    return {
        requestId: `req-${SUITE}-${randomUUID().slice(0, 6)}`,
        userId: users[name],
        organizationId: orgId[org],
        orgSlug: org,
        orgRole: role,
        permissions: getOrgPermissions(role),
    };
}

const owner = (org: string) => ctxOf(org, `owner-${org}`, 'ORG_OWNER');
const command = () => `cmd-${randomUUID()}`;

/** The refusal an awaited command threw, as status and reason. */
async function refusalOf(p: Promise<unknown>): Promise<{ status?: number; reason?: string; code?: string | null }> {
    try {
        await p;
    } catch (err) {
        const e = err as { status?: number; details?: { reason?: string; code?: string | null } };
        return { status: e.status, reason: e.details?.reason, code: e.details?.code };
    }
    throw new Error('expected a refusal');
}

const eventsOf = (org: string) => prisma.moduleBillingEvent.count({ where: { organizationId: orgId[org] } });
const subscriptionsOf = (org: string) => prisma.organizationModuleSubscription.count({ where: { organizationId: orgId[org] } });

beforeAll(async () => {
    process.env.MODULE_PREVIEW_CRM_TENANTS = TENANTS.join(',');
    process.env.MODULE_PREVIEW_ERP_TENANTS = TENANTS.join(',');
    for (const [slug, modules] of [
        [ORGS.TRY, ['CRM', 'ERP']],
        [ORGS.RACE, ['CRM', 'ERP']],
        [ORGS.CRM_ONLY, ['CRM']],
        [ORGS.AUDIT, ['CRM', 'ERP']],
    ] as const) {
        orgId[slug] = (
            await prisma.organization.create({
                data: { name: slug, slug, ...(slug === ORGS.AUDIT ? { productEdition: 'AUDIT' as const } : {}) },
            })
        ).id;
        await prisma.organizationModuleGrant.createMany({
            data: modules.map((m) => ({ organizationId: orgId[slug], module: m })),
        });
        for (const [name, role] of [
            [`owner-${slug}`, 'ORG_OWNER'],
            [`admin-${slug}`, 'ORG_ADMIN'],
        ] as const) {
            const email = `${name}@example.test`;
            users[name] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name } })).id;
            await prisma.orgMembership.create({ data: { organizationId: orgId[slug], userId: users[name], role } });
        }
    }
    await prisma.tenant.create({ data: { id: TRY, name: TRY, slug: TRY, organizationId: orgId[ORGS.TRY] } });
    await prisma.tenant.create({ data: { id: RACE, name: RACE, slug: RACE, organizationId: orgId[ORGS.RACE] } });
    await prisma.tenantMembership.create({ data: { tenantId: TRY, userId: users[`owner-${ORGS.TRY}`], role: Role.OWNER } });
});

afterAll(async () => {
    for (const [name, value] of [
        ['MODULE_PREVIEW_CRM_TENANTS', saved.crm],
        ['MODULE_PREVIEW_ERP_TENANTS', saved.erp],
    ] as const) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
    }
    const inTenants = { where: { tenantId: { in: TENANTS } } };
    await deleteAuditRowsForTenants(prisma, TENANTS);
    await prisma.tenant.updateMany({ where: { id: { in: TENANTS } }, data: { deletedAt: new Date() } });
    await prisma.tenantMembership.deleteMany(inTenants);
    await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
    await deleteOrgAuditRowsForOrganizations(prisma, Object.values(orgId));
    await prisma.organization.deleteMany({ where: { id: { in: Object.values(orgId) } } });
    await deleteAuditRowsForUsers(prisma, Object.values(users));
    await prisma.user.deleteMany({ where: { id: { in: Object.values(users) } } });
    await prisma.$disconnect();
});

describe('the organization’s module plans', () => {
    it('reads every offer with its trial, paid checkout off, and offers the trial to an owner only', async () => {
        const plans = await readModulePlansForOrganization(owner(ORGS.TRY));
        expect(plans).toMatchObject({
            organizationSlug: ORGS.TRY,
            billingMode: 'SAAS',
            paidCheckout: 'OFF',
            canStartTrials: true,
            trial: { trialDays: 30, graceDays: 7 },
            granted: ['CRM', 'ERP'],
        });
        expect(plans.offers.map((o) => [o.offer, o.modules, o.subscription, o.trialRefusal])).toEqual([
            ['CRM', ['CRM'], null, null],
            ['ERP', ['ERP'], null, null],
            ['BUSINESS', ['CRM', 'ERP'], null, null],
            ['PM', ['PM'], null, 'NOT_GRANTED'],
        ]);
        expect(plans.terms.map((t) => [t.module, t.access])).toEqual([
            ['CRM', 'NONE'],
            ['ERP', 'NONE'],
        ]);
        expect((await readModulePlansForOrganization(ctxOf(ORGS.TRY, `admin-${ORGS.TRY}`, 'ORG_ADMIN'))).canStartTrials).toBe(false);

        const crmOnly = await readModulePlansForOrganization(owner(ORGS.CRM_ONLY));
        expect(crmOnly.offers.map((o) => o.trialRefusal)).toEqual([null, 'NOT_GRANTED', 'NOT_GRANTED', 'NOT_GRANTED']);
        const audit = await readModulePlansForOrganization(owner(ORGS.AUDIT));
        expect(audit.offers.map((o) => o.trialRefusal)).toEqual(['NOT_OFFERED', 'NOT_OFFERED', 'NOT_OFFERED', 'NOT_OFFERED']);
        mockBillingMode = 'SELFHOSTED';
        try {
            const selfHosted = await readModulePlansForOrganization(owner(ORGS.TRY));
            expect(selfHosted.offers.map((o) => o.trialRefusal)).toEqual(['SELF_HOSTED', 'SELF_HOSTED', 'SELF_HOSTED', 'SELF_HOSTED']);
        } finally {
            mockBillingMode = 'SAAS';
        }
    });
});

describe('an owner’s trial', () => {
    it('refuses an admin, on the organization’s trail, and writes nothing', async () => {
        const admin = ctxOf(ORGS.TRY, `admin-${ORGS.TRY}`, 'ORG_ADMIN');
        expect(await refusalOf(startModuleTrialAsOwner(admin, { offer: 'CRM', commandId: command() }))).toMatchObject({
            status: 403,
            reason: 'MODULE_TRIAL_OWNER_ONLY',
        });
        const denied = await prisma.orgAuditLog.findMany({
            where: { organizationId: orgId[ORGS.TRY], action: 'ORG_AUTHZ_DENIED', actorUserId: users[`admin-${ORGS.TRY}`] },
            select: { actorType: true, detailsJson: true },
        });
        expect(denied).toEqual([{ actorType: 'USER', detailsJson: { reason: 'MODULE_TRIAL_OWNER_ONLY', orgRole: 'ORG_ADMIN', offer: 'CRM' } }]);
        expect(await eventsOf(ORGS.TRY)).toBe(0);
        expect(await subscriptionsOf(ORGS.TRY)).toBe(0);
    });

    it('starts a trial once per command, holds the module in full at once, and names the owner', async () => {
        expect(await readHeldModulesById(TRY)).not.toContain('CRM');
        const cmd = command();
        const before = Date.now();
        // A double click: three sends of one new command at once start one trial.
        const clicks = await Promise.all([1, 2, 3].map(() => startModuleTrialAsOwner(owner(ORGS.TRY), { offer: 'CRM', commandId: cmd })));
        expect(clicks.map((c) => c.duplicate).sort()).toEqual([false, true, true]);
        const first = clicks.find((c) => !c.duplicate)!;
        expect(first).toMatchObject({ offer: 'CRM', subscription: { status: 'TRIALING', provider: 'SANDBOX', seats: null } });
        const trialEnds = new Date(first.subscription!.trialEndsAt!).getTime();
        expect(trialEnds).toBeGreaterThanOrEqual(before + 30 * DAY);
        expect(trialEnds).toBeLessThanOrEqual(Date.now() + 30 * DAY);
        expect(await readHeldModulesById(TRY)).toContain('CRM');
        expect(await readHeldModulesById(TRY)).not.toContain('ERP');

        const event = await prisma.moduleBillingEvent.findUniqueOrThrow({
            where: { provider_providerEventId: { provider: 'SANDBOX', providerEventId: ownerTrialEventId(orgId[ORGS.TRY], cmd) } },
        });
        expect(event).toMatchObject({ offer: 'CRM', kind: 'TRIAL_STARTED', outcome: 'APPLIED', seats: null, seatsStated: false });
        const changed = await prisma.orgAuditLog.findMany({
            where: { organizationId: orgId[ORGS.TRY], action: 'ORG_MODULE_SUBSCRIPTION_CHANGED' },
            select: { actorUserId: true, actorType: true, detailsJson: true },
        });
        expect(changed).toHaveLength(1);
        expect(changed[0]).toMatchObject({
            actorUserId: users[`owner-${ORGS.TRY}`],
            actorType: 'USER',
            detailsJson: { by: 'organization-owner', provider: 'SANDBOX', offer: 'CRM', kind: 'TRIAL_STARTED', from: null, to: 'TRIALING' },
        });

        // Sent again later, four times at once: the same trial, nothing written.
        const again = await Promise.all([1, 2, 3, 4].map(() => startModuleTrialAsOwner(owner(ORGS.TRY), { offer: 'CRM', commandId: cmd })));
        for (const a of again) expect(a).toMatchObject({ offer: 'CRM', duplicate: true, subscription: { status: 'TRIALING' } });
        expect(await eventsOf(ORGS.TRY)).toBe(1);
        expect(await prisma.orgAuditLog.count({ where: { organizationId: orgId[ORGS.TRY], action: 'ORG_MODULE_SUBSCRIPTION_CHANGED' } })).toBe(1);

        // A repeat whose first look missed its own event (it committed a
        // moment later) is still the same trial, never "already used".
        const look = jest.spyOn(appPrisma.moduleBillingEvent, 'findUnique').mockResolvedValueOnce(null as never);
        try {
            expect(await startModuleTrialAsOwner(owner(ORGS.TRY), { offer: 'CRM', commandId: cmd })).toMatchObject({
                duplicate: true,
            });
            expect(look).toHaveBeenCalled();
        } finally {
            look.mockRestore();
        }

        // The same command for another offer.
        expect(await refusalOf(startModuleTrialAsOwner(owner(ORGS.TRY), { offer: 'ERP', commandId: cmd }))).toMatchObject({
            status: 409,
            reason: 'MODULE_TRIAL_COMMAND_REUSED',
        });
    });

    it('tries a module once: CRM and Inflect Business are refused after CRM, and ERP may still be tried', async () => {
        const plans = await readModulePlansForOrganization(owner(ORGS.TRY));
        expect(plans.offers.map((o) => o.trialRefusal)).toEqual(['ALREADY_SUBSCRIBED', null, 'ALREADY_SUBSCRIBED', 'NOT_GRANTED']);
        for (const offer of ['CRM', 'BUSINESS'] as const) {
            expect(await refusalOf(startModuleTrialAsOwner(owner(ORGS.TRY), { offer, commandId: command() }))).toMatchObject({
                status: 409,
                reason: 'MODULE_TRIAL_ALREADY_USED',
            });
        }
        expect(await eventsOf(ORGS.TRY)).toBe(1);
        expect(await startModuleTrialAsOwner(owner(ORGS.TRY), { offer: 'ERP', commandId: command() })).toMatchObject({
            duplicate: false,
            subscription: { status: 'TRIALING' },
        });
        expect(await readHeldModulesById(TRY)).toEqual(expect.arrayContaining(['CRM', 'ERP']));
    });

    it('starts one trial when two commands race for one offer, and says why the other did not', async () => {
        const race = await Promise.allSettled(
            [1, 2, 3].map(() => startModuleTrialAsOwner(owner(ORGS.RACE), { offer: 'BUSINESS', commandId: command() })),
        );
        expect(race.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
        for (const r of race.filter((x): x is PromiseRejectedResult => x.status === 'rejected')) {
            const e = r.reason as { status?: number; details?: { reason?: string; code?: string } };
            // Refused before the writer (it saw the winner's subscription), or
            // by the writer under the lock (a trial already used, or an event
            // older than the winner's): either way the owner is told why.
            expect([e.status, e.details?.reason]).toEqual([409, 'MODULE_TRIAL_ALREADY_USED']);
        }
        expect(await subscriptionsOf(ORGS.RACE)).toBe(1);
        expect(
            await prisma.moduleBillingEvent.count({ where: { organizationId: orgId[ORGS.RACE], outcome: 'APPLIED' } }),
        ).toBe(1);
    });

    it('refuses an offer not granted, an audit-edition organization, a self-hosted deployment and a paused brake, writing nothing', async () => {
        expect(await refusalOf(startModuleTrialAsOwner(owner(ORGS.CRM_ONLY), { offer: 'ERP', commandId: command() }))).toMatchObject({
            status: 409,
            reason: 'MODULE_TRIAL_NOT_GRANTED',
        });
        expect(await refusalOf(startModuleTrialAsOwner(owner(ORGS.AUDIT), { offer: 'CRM', commandId: command() }))).toMatchObject({
            status: 409,
            reason: 'MODULE_NOT_OFFERED_TO_EDITION',
        });
        mockBillingMode = 'SELFHOSTED';
        try {
            expect(await refusalOf(startModuleTrialAsOwner(owner(ORGS.CRM_ONLY), { offer: 'CRM', commandId: command() }))).toMatchObject({
                status: 409,
                reason: 'MODULE_TRIAL_SELF_HOSTED',
            });
        } finally {
            mockBillingMode = 'SAAS';
        }
        mockPlanChanges = false;
        try {
            expect(await refusalOf(startModuleTrialAsOwner(owner(ORGS.CRM_ONLY), { offer: 'CRM', commandId: command() }))).toMatchObject({
                status: 409,
                reason: 'MODULE_PLAN_CHANGES_PAUSED',
            });
        } finally {
            mockPlanChanges = true;
        }
        for (const org of [ORGS.CRM_ONLY, ORGS.AUDIT]) {
            expect(await eventsOf(org)).toBe(0);
            expect(await subscriptionsOf(org)).toBe(0);
        }
        // With the brake released, the CRM trial the organization is granted starts.
        expect(await startModuleTrialAsOwner(owner(ORGS.CRM_ONLY), { offer: 'CRM', commandId: command() })).toMatchObject({
            subscription: { status: 'TRIALING' },
        });
    });
});
