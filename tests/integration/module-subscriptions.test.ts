/**
 * Module subscriptions and the module billing event log (Inflect Business
 * P12.1a) against the real database: the platform operator's route, the one
 * writer's duplicate and stale-event rules, events for one organization at
 * once, the triggers and CHECKs every writer meets, the brake, and that a
 * subscription grants nothing by itself.
 */
import { PrismaClient } from '@prisma/client';
import { NextRequest } from 'next/server';
import { randomUUID } from 'crypto';

import { prismaTestClient } from '../helpers/db';
import { deleteAuditRowsForTenants, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { GET, POST } from '@/app/api/admin/organizations/[slug]/module-subscriptions/route';
import {
    MODULE_BILLING_EVENT_ID_REUSED,
    MODULE_PLAN_CHANGES_PAUSED,
    recordModuleBillingEvent,
    type ModuleBillingEventInput,
} from '@/app-layer/usecases/module-subscriptions';
import { MODULE_NOT_OFFERED_TO_EDITION } from '@/app-layer/usecases/org-module-grants';
import { readHeldModules } from '@/lib/server/module-grants.server';

let mockBrakeActive = true;
jest.mock('@/lib/billing/module-plan-brake', () => ({
    get MODULE_PLAN_CHANGES_ACTIVE() {
        return mockBrakeActive;
    },
}));

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const ORG = `subs-org-${SUITE}`;
const RACE = `subs-race-${SUITE}`;
const FIRM = `subs-firm-${SUITE}`;
const WORKSPACE = `subs-ws-${SUITE}`;
const orgIds: Record<string, string> = {};
const KEY = `platform-key-${SUITE}-0123456789abcdef`;
const savedKey = process.env.PLATFORM_ADMIN_API_KEY;
const savedFlag = process.env.MODULE_PREVIEW_CRM_TENANTS;

const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.now() - 60 * DAY;
const at = (days: number) => new Date(T0 + days * DAY);
let seq = 0;
const eventId = (label: string) => `evt-${SUITE}-${label}-${seq++}`;

const request = (slug: string, method: 'GET' | 'POST', body?: unknown, key: string | null = KEY) =>
    new NextRequest(`http://localhost/api/admin/organizations/${slug}/module-subscriptions`, {
        method,
        headers: new Headers({
            'content-type': 'application/json',
            ...(key === null ? {} : { 'x-platform-admin-key': key }),
        }),
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
const post = (slug: string, body: unknown, key: string | null = KEY) =>
    POST(request(slug, 'POST', body, key), { params: Promise.resolve({ slug }) });
const get = (slug: string, key: string | null = KEY) => GET(request(slug, 'GET', undefined, key), { params: Promise.resolve({ slug }) });

const send = (slug: string, e: Omit<ModuleBillingEventInput, 'organizationSlug' | 'provider'> & { provider?: 'SANDBOX' | 'OPERATOR' }) =>
    recordModuleBillingEvent({ organizationSlug: slug, provider: 'SANDBOX', ...e });
const subscription = (slug: string, offer: 'CRM' | 'ERP' | 'BUSINESS') =>
    prisma.organizationModuleSubscription.findUnique({
        where: { organizationId_offer: { organizationId: orgIds[slug], offer } },
    });
const events = (slug: string) =>
    prisma.moduleBillingEvent.findMany({ where: { organizationId: orgIds[slug] }, orderBy: { receivedAt: 'asc' } });
const auditRows = (slug: string) =>
    prisma.orgAuditLog.findMany({
        where: { organizationId: orgIds[slug], action: 'ORG_MODULE_SUBSCRIPTION_CHANGED' },
        orderBy: { occurredAt: 'asc' },
    });

beforeAll(async () => {
    process.env.PLATFORM_ADMIN_API_KEY = KEY;
    process.env.MODULE_PREVIEW_CRM_TENANTS = WORKSPACE;
    for (const slug of [ORG, RACE, FIRM]) {
        orgIds[slug] = (
            await prisma.organization.create({
                data: { name: slug, slug, ...(slug === FIRM ? { productEdition: 'AUDIT' } : {}) },
            })
        ).id;
    }
    await prisma.tenant.create({ data: { id: WORKSPACE, name: WORKSPACE, slug: WORKSPACE, organizationId: orgIds[ORG] } });
});

afterAll(async () => {
    if (savedKey === undefined) delete process.env.PLATFORM_ADMIN_API_KEY;
    else process.env.PLATFORM_ADMIN_API_KEY = savedKey;
    if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_CRM_TENANTS;
    else process.env.MODULE_PREVIEW_CRM_TENANTS = savedFlag;
    await deleteAuditRowsForTenants(prisma, [WORKSPACE]);
    await prisma.tenant.deleteMany({ where: { id: WORKSPACE } });
    await deleteOrgAuditRowsForOrganizations(prisma, Object.values(orgIds));
    await prisma.organization.deleteMany({ where: { id: { in: Object.values(orgIds) } } });
    await prisma.$disconnect();
});

describe('the platform operator’s route', () => {
    it('refuses a request without the platform key, and a body it does not know, writing nothing', async () => {
        const body = { provider: 'SANDBOX', eventId: eventId('nokey'), offer: 'CRM', kind: 'TRIAL_STARTED' };
        expect((await post(ORG, body, null)).status).toBe(401);
        expect((await post(ORG, body, 'not-the-key')).status).toBe(401);
        expect((await get(ORG, null)).status).toBe(401);
        expect((await post(ORG, { ...body, extra: 1 })).status).toBe(400);
        expect((await post(ORG, { ...body, provider: 'STRIPE' })).status).toBe(400);
        expect((await post(ORG, { ...body, offer: 'GRC' })).status).toBe(400);
        expect((await post(ORG, { ...body, trialDays: 365 })).status).toBe(400);
        expect((await post(`missing-${SUITE}`, body)).status).toBe(404);
        expect(await events(ORG)).toHaveLength(0);
    });

    it('starts a CRM trial: one subscription, one logged event, one audit row', async () => {
        const res = await post(ORG, {
            provider: 'SANDBOX',
            eventId: `evt-${SUITE}-trial`,
            offer: 'CRM',
            kind: 'TRIAL_STARTED',
            occurredAt: at(0).toISOString(),
            trialDays: 14,
            graceDays: 7,
        });
        expect(res.status).toBe(201);
        const body = await res.json();
        expect(body).toMatchObject({
            offer: 'CRM',
            outcome: 'APPLIED',
            code: null,
            duplicate: false,
            subscription: { status: 'TRIALING', version: 1, trialEndsAt: at(14).toISOString(), graceEndsAt: at(21).toISOString() },
        });
        const logged = await events(ORG);
        expect(logged).toHaveLength(1);
        expect(logged[0]).toMatchObject({
            outcome: 'APPLIED',
            subscriptionVersion: 1,
            providerEventId: `evt-${SUITE}-trial`,
            // No seats stated: the log keeps that apart from "unlimited".
            seats: null,
            seatsStated: false,
        });
        const rows = await auditRows(ORG);
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ actorType: 'SYSTEM', actorUserId: null });
        expect(rows[0].detailsJson).toMatchObject({ offer: 'CRM', kind: 'TRIAL_STARTED', from: null, to: 'TRIALING', version: 1 });
    });

    it('answers the same event again with its first outcome, writing nothing', async () => {
        const body = {
            provider: 'SANDBOX',
            eventId: `evt-${SUITE}-trial`,
            offer: 'CRM',
            kind: 'TRIAL_STARTED',
            occurredAt: at(0).toISOString(),
            trialDays: 14,
            graceDays: 7,
        };
        const res = await post(ORG, body);
        expect(res.status).toBe(200);
        expect(await res.json()).toMatchObject({ outcome: 'APPLIED', duplicate: true, subscription: { version: 1 } });
        expect(await events(ORG)).toHaveLength(1);
        expect(await auditRows(ORG)).toHaveLength(1);
    });

    it('refuses the same event id for another event, writing nothing', async () => {
        await expect(
            send(ORG, { providerEventId: `evt-${SUITE}-trial`, offer: 'CRM', kind: 'TRIAL_STARTED', occurredAt: at(0), trialDays: 30 }),
        ).rejects.toMatchObject({ status: 409, details: { reason: MODULE_BILLING_EVENT_ID_REUSED } });
        // Another organization may not take it either.
        await expect(
            send(RACE, { providerEventId: `evt-${SUITE}-trial`, offer: 'CRM', kind: 'TRIAL_STARTED', occurredAt: at(0), trialDays: 14, graceDays: 7 }),
        ).rejects.toMatchObject({ status: 409, details: { reason: MODULE_BILLING_EVENT_ID_REUSED } });
        expect(await events(ORG)).toHaveLength(1);
        expect(await subscription(RACE, 'CRM')).toBeNull();
    });

    it('logs a refused event once, and answers its redelivery the same', async () => {
        const e = { providerEventId: eventId('refused'), offer: 'ERP' as const, kind: 'PAYMENT_FAILED' as const, occurredAt: at(1) };
        expect(await send(ORG, e)).toMatchObject({ outcome: 'REFUSED', code: 'NO_SUBSCRIPTION', subscription: null });
        expect(await send(ORG, e)).toMatchObject({ outcome: 'REFUSED', code: 'NO_SUBSCRIPTION', duplicate: true });
        expect((await events(ORG)).filter((r) => r.providerEventId === e.providerEventId)).toHaveLength(1);
        expect(await subscription(ORG, 'ERP')).toBeNull();
    });

    it('refuses an audit-edition organization, writing nothing', async () => {
        await expect(
            send(FIRM, { providerEventId: eventId('firm'), offer: 'CRM', kind: 'ACTIVATED', occurredAt: at(0) }),
        ).rejects.toMatchObject({ status: 409, details: { reason: MODULE_NOT_OFFERED_TO_EDITION } });
        expect(await events(FIRM)).toHaveLength(0);
    });
});

describe('a downgrade from Inflect Business to CRM', () => {
    it('ends ERP, keeps CRM, and an old upgrade replayed later changes nothing', async () => {
        // The trial converts into Inflect Business, which is later reduced to CRM.
        expect(await send(ORG, { providerEventId: eventId('biz'), offer: 'BUSINESS', kind: 'ACTIVATED', occurredAt: at(5), seats: 10 }))
            .toMatchObject({ outcome: 'APPLIED', subscription: { status: 'ACTIVE', seats: 10 } });
        expect(await send(ORG, { providerEventId: eventId('crm'), offer: 'CRM', kind: 'ACTIVATED', occurredAt: at(20), seats: 5 }))
            .toMatchObject({ outcome: 'APPLIED', subscription: { status: 'ACTIVE', seats: 5, version: 2 } });
        expect(await send(ORG, { providerEventId: eventId('bizend'), offer: 'BUSINESS', kind: 'ENDED', occurredAt: at(20), exitWindowDays: 60 }))
            .toMatchObject({ outcome: 'APPLIED', subscription: { status: 'ENDED', exportUntil: at(80).toISOString() } });

        // An upgrade event from before the downgrade, delivered again under a new id.
        expect(await send(ORG, { providerEventId: eventId('replay'), offer: 'BUSINESS', kind: 'ACTIVATED', occurredAt: at(6), seats: 10 }))
            .toMatchObject({ outcome: 'STALE', code: 'OLDER_THAN_LAST_EVENT', subscription: { status: 'ENDED' } });
        // A late payment confirmation does not reopen it either: only a new activation does.
        expect(await send(ORG, { providerEventId: eventId('latepay'), offer: 'BUSINESS', kind: 'PAYMENT_SUCCEEDED', occurredAt: at(21) }))
            .toMatchObject({ outcome: 'IGNORED', code: 'ENDED_NEEDS_ACTIVATION', subscription: { status: 'ENDED' } });

        const read = await (await get(ORG)).json();
        const term = (m: string) => read.terms.find((t: { module: string }) => t.module === m);
        expect(term('CRM')).toMatchObject({ access: 'FULL', seats: 5, decidedBy: ['CRM'] });
        expect(term('ERP')).toMatchObject({ access: 'NONE', phase: 'ENDED_EXIT_WINDOW', exportOpen: true });

        // The log and the subscriptions agree: every version a subscription
        // reached was written by exactly one logged event, in order.
        const logged = await events(ORG);
        for (const offer of ['CRM', 'BUSINESS'] as const) {
            const sub = await subscription(ORG, offer);
            const versions = logged
                .filter((e) => e.offer === offer && e.subscriptionVersion !== null)
                .map((e) => e.subscriptionVersion);
            expect(versions).toEqual(Array.from({ length: sub?.version ?? 0 }, (_, i) => i + 1));
        }
    });
});

describe('events at once', () => {
    it('judges concurrent events for one organization in turn, against what the other wrote', async () => {
        await send(RACE, { providerEventId: eventId('race-start'), offer: 'ERP', kind: 'ACTIVATED', occurredAt: at(0), seats: 1 });
        const seats = Array.from({ length: 10 }, (_, i) => i + 2);
        const answers = await Promise.all(
            seats.map((n) =>
                send(RACE, { providerEventId: eventId(`race-${n}`), offer: 'ERP', kind: 'SEATS_CHANGED', occurredAt: at(n), seats: n }),
            ),
        );
        // Whichever order they ran in, the latest event's seats stand and
        // nothing older overwrote them.
        const sub = await subscription(RACE, 'ERP');
        expect(sub?.seats).toBe(11);
        expect(sub?.lastEventAt).toEqual(at(11));
        const applied = answers.filter((a) => a.outcome === 'APPLIED' || a.outcome === 'IGNORED').length;
        const stale = answers.filter((a) => a.outcome === 'STALE').length;
        expect(applied + stale).toBe(10);
        expect(sub?.version).toBe(1 + applied);
        expect(await events(RACE)).toHaveLength(11);
    });

    it('records one delivery of an event delivered five times at once', async () => {
        const e = { providerEventId: eventId('dup'), offer: 'ERP' as const, kind: 'SUSPENDED' as const, occurredAt: at(30) };
        const answers = await Promise.all(Array.from({ length: 5 }, () => send(RACE, e)));
        expect(answers.filter((a) => !a.duplicate)).toHaveLength(1);
        expect(new Set(answers.map((a) => a.outcome))).toEqual(new Set(['APPLIED']));
        expect((await events(RACE)).filter((r) => r.providerEventId === e.providerEventId)).toHaveLength(1);
        expect((await subscription(RACE, 'ERP'))?.status).toBe('SUSPENDED');
    });
});

describe('what every writer meets', () => {
    it('a subscription moves only forward, by one version, to a later event', async () => {
        const sub = await subscription(RACE, 'ERP');
        if (!sub) throw new Error('no subscription');
        await expect(
            prisma.organizationModuleSubscription.update({
                where: { id: sub.id },
                data: { status: 'ACTIVE', version: sub.version + 1, lastEventAt: at(1) },
            }),
        ).rejects.toThrow(/MODULE_SUBSCRIPTION_STALE_EVENT/);
        await expect(
            prisma.organizationModuleSubscription.update({
                where: { id: sub.id },
                data: { status: 'ACTIVE', lastEventAt: at(40) },
            }),
        ).rejects.toThrow(/MODULE_SUBSCRIPTION_VERSION_CHAIN/);
        await expect(
            prisma.organizationModuleSubscription.update({
                where: { id: sub.id },
                data: { offer: 'CRM', version: sub.version + 1, lastEventAt: at(40) },
            }),
        ).rejects.toThrow(/MODULE_SUBSCRIPTION_IDENTITY_FROZEN/);
    });

    it('a status carries the dates it is judged by', async () => {
        const sub = await subscription(RACE, 'ERP');
        if (!sub) throw new Error('no subscription');
        await expect(
            prisma.organizationModuleSubscription.update({
                where: { id: sub.id },
                data: { status: 'ENDED', version: sub.version + 1, lastEventAt: at(41) },
            }),
        ).rejects.toThrow();
        await expect(
            prisma.organizationModuleSubscription.update({
                where: { id: sub.id },
                data: { status: 'PAST_DUE', graceEndsAt: null, version: sub.version + 1, lastEventAt: at(41) },
            }),
        ).rejects.toThrow();
    });

    it('a logged event is never changed, and the application may delete neither table', async () => {
        const [first] = await events(RACE);
        await expect(
            prisma.moduleBillingEvent.update({ where: { id: first.id }, data: { outcomeCode: 'EDITED' } }),
        ).rejects.toThrow(/MODULE_BILLING_EVENT_WRITTEN_ONCE/);
        expect(first).toMatchObject({ seats: 1, seatsStated: true });
        // An event that stated no seats carries none.
        const { id: _id, receivedAt: _at, ...facts } = first;
        await expect(
            prisma.moduleBillingEvent.create({
                data: { ...facts, providerEventId: `${first.providerEventId}-unstated`, seatsStated: false },
            }),
        ).rejects.toThrow(/ModuleBillingEvent_seats_stated/);
        for (const table of ['ModuleBillingEvent', 'OrganizationModuleSubscription']) {
            await expect(
                prisma.$transaction(async (tx) => {
                    await tx.$executeRawUnsafe('SET LOCAL ROLE app_user');
                    await tx.$executeRawUnsafe(`DELETE FROM "${table}" WHERE "organizationId" = $1`, orgIds[RACE]);
                }),
            ).rejects.toThrow(/permission denied/);
        }
    });
});

describe('a subscription grants nothing by itself', () => {
    it('leaves the organization ungranted and the workspace holding nothing', async () => {
        expect((await subscription(ORG, 'CRM'))?.status).toBe('ACTIVE');
        expect(await prisma.organizationModuleGrant.count({ where: { organizationId: orgIds[ORG] } })).toBe(0);
        expect(
            await readHeldModules(
                await prisma.tenant.findUniqueOrThrow({ where: { id: WORKSPACE }, select: { id: true, slug: true, organizationId: true } }),
            ),
        ).toEqual([]);
    });
});

describe('the brake', () => {
    afterEach(() => {
        mockBrakeActive = true;
    });

    it('refuses every event before recording it, so its redelivery applies once released', async () => {
        mockBrakeActive = false;
        const e = { providerEventId: eventId('braked'), offer: 'CRM' as const, kind: 'SEATS_CHANGED' as const, occurredAt: at(25), seats: 8 };
        await expect(send(ORG, e)).rejects.toMatchObject({ status: 409, details: { reason: MODULE_PLAN_CHANGES_PAUSED } });
        expect((await events(ORG)).filter((r) => r.providerEventId === e.providerEventId)).toHaveLength(0);
        // Reading continues.
        expect((await get(ORG)).status).toBe(200);
        mockBrakeActive = true;
        expect(await send(ORG, e)).toMatchObject({ outcome: 'APPLIED', duplicate: false, subscription: { seats: 8 } });
    });
});
