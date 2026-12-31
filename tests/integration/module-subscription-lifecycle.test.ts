/**
 * The daily lifecycle pass over module subscriptions (Inflect Business
 * P12.2c) against the real database: trial expiry, grace, read-only
 * suspension, reactivation and controlled offboarding.
 *
 *   - The plan-change brake pauses offboarding and nothing else: a lapsed
 *     subscription stays as it is while its notice still goes out.
 *   - Each module's notice reaches the owners and admins of the workspaces
 *     the module was given, never a reader; a workspace that switched the
 *     module off is told only about the export; a module whose grant was
 *     revoked is told to nobody.
 *   - A second pass the same day tells nobody again.
 *   - A subscription lapsed read-only for the window, whose payment is not
 *     held, is ended once, through the one writer, as a LIFECYCLE event; a
 *     held one is not; a second pass and a stale row end nothing more.
 *   - An activation after the end restores the module in full.
 */
import { randomUUID } from 'crypto';
import { PrismaClient, Role } from '@prisma/client';

import { prismaTestClient } from '../helpers/db';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { readModuleAccess } from '@/lib/server/module-grants.server';
import { MODULE_LIFECYCLE } from '@/lib/billing/module-lifecycle';
import {
    offboardLapsedModuleSubscription,
    recordModuleBillingEvent,
    type LifecycleSubscriptionRow,
    type ModuleBillingEventInput,
} from '@/app-layer/usecases/module-subscriptions';
import { runModuleSubscriptionLifecycle } from '@/app-layer/jobs/module-subscription-lifecycle';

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

// Every organization with a Stripe customer is read, other suites' too, and there
// is no Stripe here: `tests/unit/billing/module-lifecycle-card-payments.test.ts`.
jest.mock('@/app-layer/usecases/module-card-payments', () => ({ readCardPayingOrganizations: async () => [] }));

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);

const SUITE = randomUUID().slice(0, 8);
const DAY = 86_400_000;
const NOW = Date.now();
const ago = (days: number) => new Date(NOW - days * DAY);
const dayStart = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));

/** A CRM trial lapsed long ago: due to be ended. */
const LAPSE = `lc-lapse-${SUITE}`;
/** ERP past due, its payment held: read-only until the operator settles it. */
const HOLD = `lc-hold-${SUITE}`;
/** CRM ended with its export closing; ERP suspended. Workspace B opted out of both. */
const SPLIT_A = `lc-split-a-${SUITE}`;
const SPLIT_B = `lc-split-b-${SUITE}`;
/** CRM in its trial's grace but no longer granted; ERP's trial ending. */
const REVOKED = `lc-revoked-${SUITE}`;
const TENANTS = [LAPSE, HOLD, SPLIT_A, SPLIT_B, REVOKED];
const ORGS = { LAPSE: `org-${LAPSE}`, HOLD: `org-${HOLD}`, SPLIT: `org-lc-split-${SUITE}`, REVOKED: `org-${REVOKED}` } as const;

const saved = { crm: process.env.MODULE_PREVIEW_CRM_TENANTS, erp: process.env.MODULE_PREVIEW_ERP_TENANTS };
const orgId: Record<string, string> = {};
const users: Record<string, string> = {};
let seq = 0;

const send = (organizationSlug: string, e: Omit<ModuleBillingEventInput, 'organizationSlug' | 'provider' | 'providerEventId'>) =>
    recordModuleBillingEvent({
        organizationSlug,
        provider: 'SANDBOX',
        providerEventId: `evt-${SUITE}-${seq++}`,
        ...e,
    });

async function member(name: string, tenantId: string, role: Role): Promise<void> {
    const email = `${name}-${SUITE}@example.test`;
    users[name] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name } })).id;
    await prisma.tenantMembership.create({ data: { tenantId, userId: users[name], role } });
}

/** The lifecycle notices one person holds in one workspace, as `MODULE:KIND`. */
async function noticesOf(tenantId: string, name: string): Promise<string[]> {
    const rows = await prisma.notification.findMany({
        where: { tenantId, userId: users[name], dedupeKey: { startsWith: 'MODULE_LIFECYCLE:' } },
        select: { dedupeKey: true },
    });
    return rows
        .map((r) => {
            const m = /^MODULE_LIFECYCLE:[^:]+:(CRM|ERP):([A-Z_]+):/.exec(r.dedupeKey ?? '');
            return m ? `${m[1]}:${m[2]}` : `unreadable:${r.dedupeKey}`;
        })
        .sort();
}

const lifecycleBells = (tenantIds: readonly string[]) =>
    prisma.notification.count({ where: { tenantId: { in: [...tenantIds] }, dedupeKey: { startsWith: 'MODULE_LIFECYCLE:' } } });

const subscriptionOf = (org: string, offer: 'CRM' | 'ERP') =>
    prisma.organizationModuleSubscription.findUniqueOrThrow({
        where: { organizationId_offer: { organizationId: orgId[org], offer } },
    });

/** The row the job would read for one subscription. */
async function lifecycleRowOf(org: string, offer: 'CRM' | 'ERP'): Promise<LifecycleSubscriptionRow> {
    const s = await subscriptionOf(org, offer);
    return {
        id: s.id,
        organizationId: s.organizationId,
        organizationSlug: org,
        offer: s.offer,
        status: s.status,
        seats: s.seats,
        trialEndsAt: s.trialEndsAt,
        graceEndsAt: s.graceEndsAt,
        endedAt: s.endedAt,
        exportUntil: s.exportUntil,
        paymentHeldSince: s.paymentHeldSince,
        suspendedAt: null,
        lastEventAt: s.lastEventAt,
        version: s.version,
    };
}

beforeAll(async () => {
    process.env.MODULE_PREVIEW_CRM_TENANTS = TENANTS.join(',');
    process.env.MODULE_PREVIEW_ERP_TENANTS = TENANTS.join(',');
    for (const slug of Object.values(ORGS)) {
        orgId[slug] = (await prisma.organization.create({ data: { name: slug, slug } })).id;
        await prisma.organizationModuleGrant.createMany({
            data: [
                { organizationId: orgId[slug], module: 'CRM' },
                { organizationId: orgId[slug], module: 'ERP' },
            ],
        });
    }
    const workspaces: Array<[string, string]> = [
        [LAPSE, ORGS.LAPSE],
        [HOLD, ORGS.HOLD],
        [SPLIT_A, ORGS.SPLIT],
        [SPLIT_B, ORGS.SPLIT],
        [REVOKED, ORGS.REVOKED],
    ];
    for (const [t, org] of workspaces) {
        await prisma.tenant.create({ data: { id: t, name: t, slug: t, organizationId: orgId[org] } });
    }
    await member('lapseOwner', LAPSE, Role.OWNER);
    await member('lapseAdmin', LAPSE, Role.ADMIN);
    await member('lapseReader', LAPSE, Role.READER);
    await member('holdOwner', HOLD, Role.OWNER);
    await member('splitAOwner', SPLIT_A, Role.OWNER);
    await member('splitBOwner', SPLIT_B, Role.OWNER);
    await member('revokedOwner', REVOKED, Role.OWNER);

    await prisma.tenantModuleOptOut.createMany({
        data: [
            { tenantId: SPLIT_B, module: 'CRM' },
            { tenantId: SPLIT_B, module: 'ERP' },
        ],
    });
    const crmGrant = await prisma.organizationModuleGrant.findFirstOrThrow({
        where: { organizationId: orgId[ORGS.REVOKED], module: 'CRM' },
    });
    await prisma.organizationModuleGrant.update({
        where: { id: crmGrant.id },
        data: { revokedAt: new Date(crmGrant.grantedAt.getTime() + 1) },
    });

    // LAPSE: a CRM trial from 80 days ago, lapsed read-only since its grace
    // ended 59 days ago, due to be ended 29 days ago.
    expect(await send(ORGS.LAPSE, { offer: 'CRM', kind: 'TRIAL_STARTED', occurredAt: ago(80), trialDays: 14, graceDays: 7 })).toMatchObject({
        outcome: 'APPLIED',
    });
    // HOLD: ERP past due 80 days ago, its next payment unknown since.
    expect(await send(ORGS.HOLD, { offer: 'ERP', kind: 'ACTIVATED', occurredAt: ago(90), seats: 5 })).toMatchObject({ outcome: 'APPLIED' });
    expect(await send(ORGS.HOLD, { offer: 'ERP', kind: 'PAYMENT_FAILED', occurredAt: ago(80), graceDays: 7 })).toMatchObject({
        outcome: 'APPLIED',
    });
    expect(await send(ORGS.HOLD, { offer: 'ERP', kind: 'PAYMENT_UNCERTAIN', occurredAt: ago(79) })).toMatchObject({ outcome: 'APPLIED' });
    // SPLIT: CRM ended 25 days ago with a 30-day exit window (closing in 5),
    // ERP suspended 10 days ago.
    expect(await send(ORGS.SPLIT, { offer: 'CRM', kind: 'ACTIVATED', occurredAt: ago(60), seats: null })).toMatchObject({ outcome: 'APPLIED' });
    expect(await send(ORGS.SPLIT, { offer: 'CRM', kind: 'ENDED', occurredAt: ago(25), exitWindowDays: 30 })).toMatchObject({
        outcome: 'APPLIED',
    });
    expect(await send(ORGS.SPLIT, { offer: 'ERP', kind: 'ACTIVATED', occurredAt: ago(60), seats: 3 })).toMatchObject({ outcome: 'APPLIED' });
    expect(await send(ORGS.SPLIT, { offer: 'ERP', kind: 'SUSPENDED', occurredAt: ago(10) })).toMatchObject({ outcome: 'APPLIED' });
    // REVOKED: CRM in its trial's grace (no longer granted); ERP's trial
    // ending in two days.
    expect(await send(ORGS.REVOKED, { offer: 'CRM', kind: 'TRIAL_STARTED', occurredAt: ago(20), trialDays: 14, graceDays: 7 })).toMatchObject({
        outcome: 'APPLIED',
    });
    expect(await send(ORGS.REVOKED, { offer: 'ERP', kind: 'TRIAL_STARTED', occurredAt: ago(12), trialDays: 14 })).toMatchObject({
        outcome: 'APPLIED',
    });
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
    await prisma.notification.deleteMany(inTenants);
    await prisma.tenant.updateMany({ where: { id: { in: TENANTS } }, data: { deletedAt: new Date() } });
    await prisma.tenantMembership.deleteMany(inTenants);
    await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
    await deleteOrgAuditRowsForOrganizations(prisma, Object.values(orgId));
    await prisma.organization.deleteMany({ where: { id: { in: Object.values(orgId) } } });
    await deleteAuditRowsForUsers(prisma, Object.values(users));
    await prisma.user.deleteMany({ where: { id: { in: Object.values(users) } } });
    await prisma.$disconnect();
});

describe('the daily lifecycle pass', () => {
    it('pauses offboarding while the brake is on, and still tells people', async () => {
        mockPlanChanges = false;
        try {
            const result = await runModuleSubscriptionLifecycle();
            expect(result.offboarding).toEqual({ paused: true, ended: 0, notEnded: 0, failed: 0 });
            expect(result.failedOrganizations).toBe(0);
        } finally {
            mockPlanChanges = true;
        }
        expect(await subscriptionOf(ORGS.LAPSE, 'CRM')).toMatchObject({ status: 'TRIALING', endedAt: null });
        expect(await readModuleAccess({ id: LAPSE, slug: LAPSE, organizationId: orgId[ORGS.LAPSE] })).toMatchObject({
            readOnly: ['CRM'],
        });

        // Read-only, with the day it was due to end.
        expect(await noticesOf(LAPSE, 'lapseOwner')).toEqual(['CRM:READ_ONLY']);
        const due = new Date(ago(80).getTime() + (14 + 7 + MODULE_LIFECYCLE.readOnlyDaysBeforeEnd) * DAY);
        const row = await prisma.notification.findFirstOrThrow({
            where: { tenantId: LAPSE, userId: users.lapseOwner, dedupeKey: { startsWith: 'MODULE_LIFECYCLE:' } },
            select: { type: true, title: true, message: true, linkUrl: true },
        });
        expect(row).toMatchObject({ type: 'GENERAL', linkUrl: null });
        expect(row.title).toContain('CRM');
        expect(row.message).toContain(due.toISOString().slice(0, 10));
    });

    it('tells owners and admins of the workspaces given the module, and nobody else', async () => {
        expect(await noticesOf(LAPSE, 'lapseAdmin')).toEqual(['CRM:READ_ONLY']);
        expect(await noticesOf(LAPSE, 'lapseReader')).toEqual([]);

        // A held payment has no day to end on.
        expect(await noticesOf(HOLD, 'holdOwner')).toEqual(['ERP:READ_ONLY_UNTIL_PAID']);

        // The workspace that switched both modules off is still told its
        // CRM export is closing, and nothing about ERP.
        expect(await noticesOf(SPLIT_A, 'splitAOwner')).toEqual(['CRM:EXPORT_CLOSING', 'ERP:SUSPENDED']);
        expect(await noticesOf(SPLIT_B, 'splitBOwner')).toEqual(['CRM:EXPORT_CLOSING']);

        // CRM's grant was revoked: its grace is told to nobody.
        expect(await noticesOf(REVOKED, 'revokedOwner')).toEqual(['ERP:TRIAL_ENDING']);
    });

    it('tells nobody again on a second pass', async () => {
        const before = await lifecycleBells(TENANTS);
        mockPlanChanges = false;
        try {
            await runModuleSubscriptionLifecycle();
        } finally {
            mockPlanChanges = true;
        }
        expect(await lifecycleBells(TENANTS)).toBe(before);
    });

    it('ends a lapsed, unheld subscription once, through the writer, and leaves a held one', async () => {
        const stale = await lifecycleRowOf(ORGS.LAPSE, 'CRM');
        const holdBefore = await subscriptionOf(ORGS.HOLD, 'ERP');

        const result = await runModuleSubscriptionLifecycle();
        expect(result.offboarding.paused).toBe(false);
        expect(result.offboarding.ended).toBeGreaterThanOrEqual(1);
        expect(result.offboarding.failed).toBe(0);

        const ended = await subscriptionOf(ORGS.LAPSE, 'CRM');
        const endedAt = dayStart(new Date());
        expect(ended).toMatchObject({ status: 'ENDED', provider: 'LIFECYCLE', endedAt, version: stale.version + 1 });
        expect(ended.exportUntil?.getTime()).toBe(endedAt.getTime() + 30 * DAY);

        const events = await prisma.moduleBillingEvent.findMany({
            where: { organizationId: orgId[ORGS.LAPSE], provider: 'LIFECYCLE' },
            select: { providerEventId: true, kind: true, outcome: true, occurredAt: true },
        });
        expect(events).toEqual([
            { providerEventId: `lifecycle:ended:${stale.id}:v${stale.version}`, kind: 'ENDED', outcome: 'APPLIED', occurredAt: endedAt },
        ]);
        const audit = await prisma.orgAuditLog.findMany({
            where: { organizationId: orgId[ORGS.LAPSE], action: 'ORG_MODULE_SUBSCRIPTION_CHANGED' },
            select: { detailsJson: true },
        });
        expect(audit.map((a) => a.detailsJson)).toContainEqual(
            expect.objectContaining({ by: 'lifecycle', provider: 'LIFECYCLE', kind: 'ENDED', from: 'TRIALING', to: 'ENDED' }),
        );

        // The held payment keeps ERP read-only, untouched.
        expect(await subscriptionOf(ORGS.HOLD, 'ERP')).toMatchObject({
            status: 'PAST_DUE',
            version: holdBefore.version,
            paymentHeldSince: holdBefore.paymentHeldSince,
        });

        // The owner is told it ended, and may export.
        expect(await noticesOf(LAPSE, 'lapseOwner')).toEqual(['CRM:ENDED', 'CRM:READ_ONLY']);
        expect(await readModuleAccess({ id: LAPSE, slug: LAPSE, organizationId: orgId[ORGS.LAPSE] })).toEqual({ full: [], readOnly: [] });

        // A second pass ends nothing and tells nobody; the row as it was
        // read before the end ends nothing either.
        const bells = await lifecycleBells(TENANTS);
        await runModuleSubscriptionLifecycle();
        expect(await lifecycleBells(TENANTS)).toBe(bells);
        expect(await offboardLapsedModuleSubscription(stale, new Date())).toMatchObject({ outcome: 'NOT_ENDED' });
        expect(await prisma.moduleBillingEvent.count({ where: { organizationId: orgId[ORGS.LAPSE], provider: 'LIFECYCLE' } })).toBe(1);
        expect(await subscriptionOf(ORGS.LAPSE, 'CRM')).toMatchObject({ status: 'ENDED', version: ended.version });
    });

    it('reactivates an ended subscription in full', async () => {
        expect(await send(ORGS.LAPSE, { offer: 'CRM', kind: 'ACTIVATED', occurredAt: new Date(), seats: null })).toMatchObject({
            outcome: 'APPLIED',
            subscription: { status: 'ACTIVE' },
        });
        expect(await readModuleAccess({ id: LAPSE, slug: LAPSE, organizationId: orgId[ORGS.LAPSE] })).toEqual({
            full: ['CRM'],
            readOnly: [],
        });
        const bells = await lifecycleBells(TENANTS);
        await runModuleSubscriptionLifecycle();
        // An active subscription owes nobody a notice.
        expect(await lifecycleBells(TENANTS)).toBe(bells);
    });
});
