/**
 * A payment whose result nobody can confirm (Inflect Business P12.2b) against
 * the real database: the regression P12.H names. "Leave one ERP payment in an
 * unknown state": no module reopens, the payment stays held until the
 * operator reconciles it, CRM stays usable, and the effective access agrees
 * with the billing event log.
 *
 *   - An uncertain ERP payment on a suspended ERP subscription holds it. A
 *     provider's later success, the operator's own activation, more seats and
 *     a Business trial (which would reopen ERP through another offer) are all
 *     refused and logged; ERP stays read-only throughout.
 *   - CRM, which shares no module with ERP, keeps working and still changes.
 *   - The operator's payment result ends the hold: a success restores ERP in
 *     full, a failure leaves it as it was and lets the next payment through.
 *   - The trigger holds the same lines for a writer that is not the usecase.
 *   - Folding the event log through the planner gives the stored
 *     subscriptions, and the access read from them, exactly.
 */
import { randomUUID } from 'crypto';
import { NextRequest } from 'next/server';
import { PrismaClient } from '@prisma/client';

import { prismaTestClient } from '../helpers/db';
import { deleteAuditRowsForTenants, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { POST } from '@/app/api/admin/organizations/[slug]/module-subscriptions/route';
import { recordModuleBillingEvent, type ModuleBillingEventInput } from '@/app-layer/usecases/module-subscriptions';
import { readModuleAccess } from '@/lib/server/module-grants.server';
import { OFFER_MODULES, commercialTermsOf, type ModuleOfferId } from '@/lib/billing/module-plans';
import {
    planModuleBillingEvent,
    type CurrentModuleSubscription,
    type ModuleBillingEventKindId,
} from '@/lib/billing/module-subscription-transitions';

let mockBillingMode: 'SAAS' | 'SELFHOSTED' = 'SAAS';
jest.mock('@/lib/billing/billing-mode', () => ({ getBillingMode: () => mockBillingMode }));

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
/** ERP's payment held, then found paid. */
const PAID = `hold-paid-${SUITE}`;
/** ERP's payment held, then found failed. */
const FAILED = `hold-failed-${SUITE}`;
/** The trigger, with no usecase in front of it. */
const RAW = `hold-raw-${SUITE}`;
const TENANTS = [PAID, FAILED, RAW];

const KEY = `platform-key-${SUITE}-0123456789abcdef`;
const saved = {
    key: process.env.PLATFORM_ADMIN_API_KEY,
    crm: process.env.MODULE_PREVIEW_CRM_TENANTS,
    erp: process.env.MODULE_PREVIEW_ERP_TENANTS,
};
const orgId: Record<string, string> = {};

const DAY = 86_400_000;
const T0 = Date.now() - 30 * DAY;
const at = (days: number) => new Date(T0 + days * DAY);
let seq = 0;

type SendInput = Omit<ModuleBillingEventInput, 'organizationSlug' | 'provider' | 'providerEventId'> & {
    provider?: 'SANDBOX' | 'OPERATOR';
    providerEventId?: string;
};
const send = (tenant: string, e: SendInput) =>
    recordModuleBillingEvent({
        organizationSlug: `org-${tenant}`,
        provider: 'SANDBOX',
        providerEventId: `evt-${tenant}-${e.kind}-${seq++}`,
        ...e,
    });
const workspaceOf = (tenant: string) =>
    prisma.tenant.findUniqueOrThrow({ where: { id: tenant }, select: { id: true, slug: true, organizationId: true } });
const subscriptionOf = (tenant: string, offer: ModuleOfferId) =>
    prisma.organizationModuleSubscription.findUnique({
        where: { organizationId_offer: { organizationId: orgId[tenant], offer } },
    });

beforeAll(async () => {
    process.env.PLATFORM_ADMIN_API_KEY = KEY;
    process.env.MODULE_PREVIEW_CRM_TENANTS = TENANTS.join(',');
    process.env.MODULE_PREVIEW_ERP_TENANTS = TENANTS.join(',');
    for (const t of TENANTS) {
        const slug = `org-${t}`;
        orgId[t] = (await prisma.organization.create({ data: { name: slug, slug } })).id;
        await prisma.organizationModuleGrant.createMany({
            data: [
                { organizationId: orgId[t], module: 'CRM' },
                { organizationId: orgId[t], module: 'ERP' },
            ],
        });
        await prisma.tenant.create({ data: { id: t, name: t, slug: t, organizationId: orgId[t] } });
    }
});

afterAll(async () => {
    for (const [name, value] of [
        ['PLATFORM_ADMIN_API_KEY', saved.key],
        ['MODULE_PREVIEW_CRM_TENANTS', saved.crm],
        ['MODULE_PREVIEW_ERP_TENANTS', saved.erp],
    ] as const) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
    }
    await deleteAuditRowsForTenants(prisma, TENANTS);
    await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
    await deleteOrgAuditRowsForOrganizations(prisma, Object.values(orgId));
    await prisma.organization.deleteMany({ where: { id: { in: Object.values(orgId) } } });
    await prisma.$disconnect();
});

/** CRM and ERP bought apart, ERP then suspended: CRM in full, ERP read-only. */
async function crmActiveErpSuspended(tenant: string): Promise<void> {
    expect(await send(tenant, { offer: 'CRM', kind: 'ACTIVATED', occurredAt: at(0), seats: null })).toMatchObject({ outcome: 'APPLIED' });
    expect(await send(tenant, { offer: 'ERP', kind: 'ACTIVATED', occurredAt: at(0), seats: 5 })).toMatchObject({ outcome: 'APPLIED' });
    expect(await send(tenant, { offer: 'ERP', kind: 'SUSPENDED', occurredAt: at(10) })).toMatchObject({
        outcome: 'APPLIED',
        subscription: { status: 'SUSPENDED' },
    });
    expect(await readModuleAccess(await workspaceOf(tenant))).toEqual({ full: ['CRM'], readOnly: ['ERP'] });
}

/**
 * Fold the organization's event log through the planner, in the order the
 * writer applied it, and compare with what is stored: the state of every
 * subscription, the version each event names, and the access the folded
 * state gives against the access the gate reads now.
 */
async function expectLogAgreesWithAccess(tenant: string): Promise<void> {
    const log = await prisma.moduleBillingEvent.findMany({
        where: { organizationId: orgId[tenant] },
        orderBy: [{ receivedAt: 'asc' }, { id: 'asc' }],
    });
    const folded = new Map<string, CurrentModuleSubscription & { version: number }>();
    for (const e of log) {
        const current = folded.get(e.offer) ?? null;
        const others = [...folded.entries()].filter(([offer]) => offer !== e.offer);
        const plan = planModuleBillingEvent(
            current,
            {
                kind: e.kind as ModuleBillingEventKindId,
                provider: e.provider,
                occurredAt: e.occurredAt,
                // An event that named no seats keeps the subscription's.
                ...(e.seatsStated ? { seats: e.seats } : {}),
                trialDays: e.trialDays,
                graceDays: e.graceDays,
                exitWindowDays: e.exitWindowDays,
            },
            e.receivedAt,
            {
                heldOnSharedModule: others.some(
                    ([offer, s]) =>
                        s.paymentHeldSince !== null &&
                        OFFER_MODULES[offer as ModuleOfferId].some((m) => OFFER_MODULES[e.offer as ModuleOfferId].includes(m)),
                ),
            },
        );
        expect({ outcome: plan.outcome, code: plan.outcome === 'APPLIED' ? null : plan.code }).toEqual({
            outcome: e.outcome,
            code: e.outcomeCode,
        });
        if (plan.outcome === 'APPLIED' || plan.outcome === 'IGNORED') {
            const version = current === null ? 1 : current.version + 1;
            expect(e.subscriptionVersion).toBe(version);
            folded.set(e.offer, { ...plan.next, lastEventAt: e.occurredAt, version });
        } else {
            expect(e.subscriptionVersion).toBeNull();
        }
    }
    const stored = await prisma.organizationModuleSubscription.findMany({ where: { organizationId: orgId[tenant] } });
    expect(stored.map((s) => s.offer).sort()).toEqual([...folded.keys()].sort());
    for (const s of stored) {
        const f = folded.get(s.offer)!;
        expect({
            status: s.status,
            seats: s.seats,
            trialEndsAt: s.trialEndsAt,
            graceEndsAt: s.graceEndsAt,
            endedAt: s.endedAt,
            exportUntil: s.exportUntil,
            paymentHeldSince: s.paymentHeldSince,
            lastEventAt: s.lastEventAt,
            version: s.version,
        }).toEqual(f);
    }
    const now = new Date();
    const fromLog = commercialTermsOf(
        [...folded.entries()].map(([offer, s]) => ({ ...s, offer })),
        now,
        mockBillingMode,
        ['CRM', 'ERP'],
    );
    const access = await readModuleAccess(await workspaceOf(tenant));
    expect({
        full: fromLog.filter((t) => t.access === 'FULL').map((t) => t.module),
        readOnly: fromLog.filter((t) => t.access === 'READ_ONLY').map((t) => t.module),
    }).toEqual(access);
}

describe('one ERP payment left in an unknown state', () => {
    it('reopens no module, keeps CRM usable, and holds the payment until the operator finds it paid', async () => {
        await crmActiveErpSuspended(PAID);

        // The operator's route takes the new kind.
        const uncertain = await POST(
            new NextRequest(`http://localhost/api/admin/organizations/org-${PAID}/module-subscriptions`, {
                method: 'POST',
                headers: new Headers({ 'content-type': 'application/json', 'x-platform-admin-key': KEY }),
                body: JSON.stringify({
                    provider: 'SANDBOX',
                    eventId: `evt-${PAID}-uncertain`,
                    offer: 'ERP',
                    kind: 'PAYMENT_UNCERTAIN',
                    occurredAt: at(11).toISOString(),
                }),
            }),
            { params: Promise.resolve({ slug: `org-${PAID}` }) },
        );
        expect(uncertain.status).toBe(201);
        expect(await uncertain.json()).toMatchObject({
            outcome: 'APPLIED',
            subscription: { status: 'SUSPENDED', paymentHeldSince: at(11).toISOString() },
        });
        expect(await readModuleAccess(await workspaceOf(PAID))).toEqual({ full: ['CRM'], readOnly: ['ERP'] });
        const audit = await prisma.orgAuditLog.findFirst({
            where: { organizationId: orgId[PAID], action: 'ORG_MODULE_SUBSCRIPTION_CHANGED' },
            orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
        });
        expect(audit?.detailsJson).toMatchObject({ kind: 'PAYMENT_UNCERTAIN', paymentHeld: true, paymentHeldBefore: false });

        // Nothing gives ERP more while it is held, whoever sends it.
        const held = await subscriptionOf(PAID, 'ERP');
        const refusedSuccess = { offer: 'ERP' as const, kind: 'PAYMENT_SUCCEEDED' as const, occurredAt: at(12), providerEventId: `evt-${PAID}-late-success` };
        for (const e of [
            refusedSuccess,
            { offer: 'ERP' as const, kind: 'ACTIVATED' as const, occurredAt: at(12), provider: 'OPERATOR' as const },
            { offer: 'ERP' as const, kind: 'SEATS_CHANGED' as const, occurredAt: at(12), seats: 9 },
        ]) {
            expect(await send(PAID, e)).toMatchObject({ outcome: 'REFUSED', code: 'PAYMENT_HELD', duplicate: false });
        }
        // Not through another offer either: a Business trial would reopen ERP.
        expect(await send(PAID, { offer: 'BUSINESS', kind: 'TRIAL_STARTED', occurredAt: at(12) })).toMatchObject({
            outcome: 'REFUSED',
            code: 'PAYMENT_HELD_FOR_MODULE',
            subscription: null,
        });
        expect(await subscriptionOf(PAID, 'ERP')).toEqual(held);
        expect(await readModuleAccess(await workspaceOf(PAID))).toEqual({ full: ['CRM'], readOnly: ['ERP'] });
        // A redelivery of the refused success answers what it answered first.
        expect(await send(PAID, refusedSuccess)).toMatchObject({ outcome: 'REFUSED', code: 'PAYMENT_HELD', duplicate: true });

        // CRM shares no module with ERP: it stays usable and still changes.
        expect(await send(PAID, { offer: 'CRM', kind: 'SEATS_CHANGED', occurredAt: at(13), seats: 20 })).toMatchObject({
            outcome: 'APPLIED',
            subscription: { seats: 20, paymentHeldSince: null },
        });
        expect(await send(PAID, { offer: 'CRM', kind: 'SEATS_CHANGED', occurredAt: at(14), seats: null })).toMatchObject({
            outcome: 'APPLIED',
        });
        expect(await readModuleAccess(await workspaceOf(PAID))).toEqual({ full: ['CRM'], readOnly: ['ERP'] });
        await expectLogAgreesWithAccess(PAID);

        // The operator finds the payment taken: ERP in full, the hold gone.
        expect(
            await send(PAID, { offer: 'ERP', kind: 'PAYMENT_SUCCEEDED', occurredAt: at(15), provider: 'OPERATOR' }),
        ).toMatchObject({ outcome: 'APPLIED', subscription: { status: 'ACTIVE', provider: 'OPERATOR', paymentHeldSince: null } });
        expect(await readModuleAccess(await workspaceOf(PAID))).toEqual({ full: ['CRM', 'ERP'], readOnly: [] });
        // Nothing holds now: the next raise applies.
        expect(await send(PAID, { offer: 'ERP', kind: 'SEATS_CHANGED', occurredAt: at(16), seats: 9 })).toMatchObject({
            outcome: 'APPLIED',
            subscription: { seats: 9 },
        });
        await expectLogAgreesWithAccess(PAID);
    });
});

describe('the operator finds the payment failed', () => {
    it('ends the hold and leaves ERP as it was; the next payment then applies as usual', async () => {
        await crmActiveErpSuspended(FAILED);
        expect(await send(FAILED, { offer: 'ERP', kind: 'PAYMENT_UNCERTAIN', occurredAt: at(11) })).toMatchObject({ outcome: 'APPLIED' });
        expect(await send(FAILED, { offer: 'ERP', kind: 'PAYMENT_UNCERTAIN', occurredAt: at(12) })).toMatchObject({
            outcome: 'IGNORED',
            code: 'ALREADY_HELD',
            subscription: { paymentHeldSince: at(11).toISOString() },
        });
        // A provider's failure gives less: it applies and the hold stays.
        expect(await send(FAILED, { offer: 'ERP', kind: 'ENDED', occurredAt: at(13), exitWindowDays: 30 })).toMatchObject({
            outcome: 'APPLIED',
            subscription: { status: 'ENDED', paymentHeldSince: at(11).toISOString() },
        });
        expect(await readModuleAccess(await workspaceOf(FAILED))).toEqual({ full: ['CRM'], readOnly: [] });
        expect(await send(FAILED, { offer: 'ERP', kind: 'ACTIVATED', occurredAt: at(14) })).toMatchObject({
            outcome: 'REFUSED',
            code: 'PAYMENT_HELD',
        });

        expect(await send(FAILED, { offer: 'ERP', kind: 'PAYMENT_FAILED', occurredAt: at(15), provider: 'OPERATOR' })).toMatchObject({
            outcome: 'APPLIED',
            subscription: { status: 'ENDED', paymentHeldSince: null },
        });
        expect(await readModuleAccess(await workspaceOf(FAILED))).toEqual({ full: ['CRM'], readOnly: [] });
        // Reconciled: buying ERP again is an ordinary activation.
        expect(await send(FAILED, { offer: 'ERP', kind: 'ACTIVATED', occurredAt: at(16) })).toMatchObject({
            outcome: 'APPLIED',
            subscription: { status: 'ACTIVE' },
        });
        expect(await readModuleAccess(await workspaceOf(FAILED))).toEqual({ full: ['CRM', 'ERP'], readOnly: [] });
        await expectLogAgreesWithAccess(FAILED);
    });
});

describe('the trigger, for any writer', () => {
    it('refuses a raise while held, a moved hold, a hold after the last event, and a hold cleared by anybody but the operator', async () => {
        await crmActiveErpSuspended(RAW);
        expect(await send(RAW, { offer: 'ERP', kind: 'PAYMENT_UNCERTAIN', occurredAt: at(11) })).toMatchObject({ outcome: 'APPLIED' });
        const row = (await subscriptionOf(RAW, 'ERP'))!;
        const update = (data: Record<string, unknown>) =>
            prisma.organizationModuleSubscription.update({
                where: { id: row.id },
                data: { version: row.version + 1, lastEventAt: at(12), ...data },
            });
        await expect(update({ status: 'ACTIVE' })).rejects.toThrow(/MODULE_SUBSCRIPTION_HOLD_NO_RAISE/);
        await expect(update({ seats: 6 })).rejects.toThrow(/MODULE_SUBSCRIPTION_HOLD_NO_RAISE/);
        await expect(update({ seats: null })).rejects.toThrow(/MODULE_SUBSCRIPTION_HOLD_NO_RAISE/);
        await expect(update({ paymentHeldSince: at(12) })).rejects.toThrow(/MODULE_SUBSCRIPTION_HOLD_FROZEN/);
        await expect(update({ paymentHeldSince: null, provider: 'SANDBOX' })).rejects.toThrow(/MODULE_SUBSCRIPTION_HOLD_OPERATOR_ONLY/);
        await expect(
            prisma.organizationModuleSubscription.update({
                where: { id: (await subscriptionOf(RAW, 'CRM'))!.id },
                data: { version: { increment: 1 }, lastEventAt: at(12), paymentHeldSince: at(13) },
            }),
        ).rejects.toThrow(/OrganizationModuleSubscription_hold_not_after_last_event/);
        // Lowering is admitted, and so is the operator's clearing.
        await update({ seats: 2 });
        await prisma.organizationModuleSubscription.update({
            where: { id: row.id },
            data: { version: row.version + 2, lastEventAt: at(13), paymentHeldSince: null, provider: 'OPERATOR' },
        });
        expect(await subscriptionOf(RAW, 'ERP')).toMatchObject({ paymentHeldSince: null, seats: 2, status: 'SUSPENDED' });
    });
});
