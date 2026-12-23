/**
 * Inflect Business P12.H — the hardening review of P12.1 to P12.3 (module
 * subscriptions, seats, read-only, the payment hold, the lifecycle, trials,
 * onboarding by module and the owner's export), against the real database.
 * It attempts to disprove the phase's release gate:
 *
 *   - Only one invitation claims the last seat, round after round, and an
 *     invitation racing an assignment for it leaves one of them.
 *   - Changing one module never grants another: no billing event, on any
 *     offer, writes a grant or an opt-out, and an offer covering a module the
 *     organization was never granted holds nothing of it.
 *   - A purchased module works at once under the chosen agent engine and
 *     task list: its keys, its agent tools and its tasks, with no setting
 *     touched, and they go and come back with the term.
 *   - Business downgraded to CRM only: ERP's routes, jobs and pages stop,
 *     CRM stays usable (writes, search, tasks), the owner's export follows
 *     the exit window, and no replay reopens ERP. An old upgrade replayed, a
 *     late ERP activation that happened before the downgrade and a second
 *     trial all leave ERP shut (the review's finding: the last two used to
 *     create an ERP subscription and reopen it).
 *   - One ERP payment left in an unknown state after the downgrade: no module
 *     reopens, every raise touching a module it covered waits for the
 *     operator's reconciliation, CRM stays usable, and the first attempt, its
 *     retry and the recovery are compared.
 *   - Suspended writes stop; reads go on.
 *   - A permitted owner recovers the records without any module route
 *     reopening, and the records outlive a closed window.
 *   - A self-hosted default never activates an unselected module: an
 *     explicit organization with no grant, a workspace it creates, an
 *     organization granted CRM alone and a workspace with no organization.
 *   - The workspace's own GRC plan and routes are untouched; an audit firm is
 *     offered no module.
 *   - Recovery: the brake pauses plan changes and records nothing, a
 *     withdrawn grant is honoured at once, and grace (or a payment) never
 *     restores it.
 *
 *   - No second app, no import of ERP, no grant or opt-out written, no call
 *     out and no video in the phase's own files.
 *
 * Throughout, the effective access is compared with the billing event log
 * folded through the planner.
 */
import { randomUUID } from 'crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { NextRequest } from 'next/server';
import { PrismaClient, Role, type OrgRole } from '@prisma/client';

import { prismaTestClient } from '../helpers/db';
import { repoRelativeFiles, REPO_ROOT } from '../helpers/repo-files';
import { makeRequestContext } from '../helpers/make-context';
import {
    deleteAuditRowsForTenants,
    deleteAuditRowsForUsers,
    deleteOrgAuditRowsForOrganizations,
} from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { getOrgPermissions } from '@/lib/permissions';
import { resolveTenantContext } from '@/lib/tenant-context';
import { generateApiKey } from '@/lib/auth/api-key-auth';
import {
    readModuleAccess,
    readModuleExportStanding,
    readModuleJobAdmission,
} from '@/lib/server/module-grants.server';
import { modulePageRefusalTarget } from '@/lib/modules/module-page';
import { moduleReadToolsFor } from '@/lib/mcp/tools/registry';
import { commercialTermsOf, type ModuleOfferId } from '@/lib/billing/module-plans';
import {
    billingContextOf,
    planModuleBillingEvent,
    type CurrentModuleSubscription,
    type ModuleBillingEventKindId,
} from '@/lib/billing/module-subscription-transitions';
import type { OrgContext, RequestContext } from '@/app-layer/types';
import {
    recordModuleBillingEvent,
    startModuleTrialAsOwner,
    type ModuleBillingEventInput,
} from '@/app-layer/usecases/module-subscriptions';
import {
    MODULE_SEATS_EXHAUSTED,
    assignModuleSeat,
    releaseModuleSeat,
} from '@/app-layer/usecases/module-seats';
import { createInviteToken, redeemInvite, revokeInvite } from '@/app-layer/usecases/tenant-invites';
import { setOrganizationModuleGrantAsPlatform, MODULE_NOT_GRANTED_TO_ORGANIZATION } from '@/app-layer/usecases/org-module-grants';
import { createTenantUnderOrg } from '@/app-layer/usecases/org-tenants';
import { readModuleExportStatus } from '@/app-layer/usecases/module-owner-export';
import { createCrmAccount, listCrmAccounts } from '@/app-layer/usecases/crm/accounts';
import { createCrmTask } from '@/app-layer/usecases/crm/tasks';
import { inviteTokenOf } from '../helpers/invite-link';
import { searchCrm } from '@/app-layer/usecases/crm/search';
import { listTasks } from '@/app-layer/usecases/task';
import * as accountsRoute from '@/app/api/t/[tenantSlug]/crm/accounts/route';
import * as erpAccessRoute from '@/app/api/t/[tenantSlug]/erp/access/route';
import * as controlsRoute from '@/app/api/t/[tenantSlug]/controls/route';

let mockBillingMode: 'SAAS' | 'SELFHOSTED' = 'SAAS';
jest.mock('@/lib/billing/billing-mode', () => ({ getBillingMode: () => mockBillingMode }));

let mockPlanChanges = true;
jest.mock('@/lib/billing/module-plan-brake', () =>
    Object.defineProperty({}, 'MODULE_PLAN_CHANGES_ACTIVE', { enumerable: true, get: () => mockPlanChanges }),
);

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);

const SUITE = randomUUID().slice(0, 8);
const ws = (name: string) => `rev-${name}-${SUITE}`;
/** Business bought, then downgraded to CRM only; later an ERP payment nobody can confirm. */
const BIZ = ws('biz');
/** CRM bought by the seat: the invitation races. */
const SEAT = ws('seat');
/** Granted CRM alone: offers covering ERP never give it. */
const CRMONLY = ws('crmonly');
/** Granted CRM, nothing bought yet: a purchase, its loss and its return. */
const BUY = ws('buy');
/** CRM bought, then suspended. */
const SUSP = ws('susp');
/** CRM bought, ended, the exit window long closed. */
const CLOSED = ws('closed');
/** ERP bought, then its grant withdrawn. */
const REVOKE = ws('revoke');
/** Self-hosted: an organization using modules on their own, granted nothing. */
const EMPTY = ws('empty');
/** Self-hosted: an organization granted CRM alone, with no subscription. */
const SELF = ws('self');
/** A workspace with no organization. */
const NOORG = ws('noorg');
/** A workspace the empty organization creates. */
const CREATED = ws('created');
const TENANTS = [BIZ, SEAT, CRMONLY, BUY, SUSP, CLOSED, REVOKE, EMPTY, SELF, NOORG];
const WITH_ORG = TENANTS.filter((t) => t !== NOORG);
/** An audit firm, offered no module. */
const FIRM = `rev-firm-${SUITE}`;

const GRANTS: Record<string, readonly ('CRM' | 'ERP')[]> = {
    [BIZ]: ['CRM', 'ERP'],
    [SEAT]: ['CRM'],
    [CRMONLY]: ['CRM'],
    [BUY]: ['CRM'],
    [SUSP]: ['CRM'],
    [CLOSED]: ['CRM'],
    [REVOKE]: ['CRM', 'ERP'],
    [EMPTY]: [],
    [SELF]: ['CRM'],
};

const saved = {
    crm: process.env.MODULE_PREVIEW_CRM_TENANTS,
    erp: process.env.MODULE_PREVIEW_ERP_TENANTS,
};
const orgIds: Record<string, string> = {};
const users: Record<string, string> = {};
const userIds: string[] = [];
const keys: Record<string, string> = {};

const DAY = 86_400_000;
const T0 = Date.now() - 60 * DAY;
const at = (days: number) => new Date(T0 + days * DAY);
const orgSlug = (tenant: string) => `org-${tenant}`;

type SendInput = Omit<ModuleBillingEventInput, 'organizationSlug' | 'provider' | 'providerEventId'> & {
    provider?: 'SANDBOX' | 'OPERATOR';
    providerEventId?: string;
};
const send = (tenant: string, e: SendInput) =>
    recordModuleBillingEvent({
        organizationSlug: orgSlug(tenant),
        provider: 'SANDBOX',
        providerEventId: `evt-${tenant}-${e.kind}-${randomUUID().slice(0, 8)}`,
        ...e,
    });

const addr = (name: string) => `rev-${name}-${SUITE}@example.test`;
async function makeUser(name: string): Promise<string> {
    const email = addr(name);
    const id = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name } })).id;
    users[name] = id;
    userIds.push(id);
    return id;
}
async function member(name: string, tenantId: string, role: Role = Role.EDITOR): Promise<string> {
    const id = users[name] ?? (await makeUser(name));
    await prisma.tenantMembership.create({ data: { tenantId, userId: id, role } });
    return id;
}

const workspaceOf = (tenantId: string) =>
    prisma.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { id: true, slug: true, organizationId: true } });
const accessOf = async (tenantId: string) => readModuleAccess(await workspaceOf(tenantId));

async function ctxOf(tenantId: string, name = 'owner'): Promise<RequestContext> {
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

const orgCtx = (tenant: string, orgRole: OrgRole = 'ORG_OWNER'): OrgContext => ({
    requestId: `req-${SUITE}`,
    userId: users.orgOwner,
    organizationId: orgIds[tenant],
    orgSlug: orgSlug(tenant),
    orgRole,
    permissions: getOrgPermissions(orgRole),
});

type Handler = (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;
/** One request to a real route handler, as an API client with the owner's key sends it. */
async function call(handler: unknown, method: string, path: string, tenant: string, body?: unknown): Promise<Response> {
    const headers = new Headers({ authorization: `Bearer ${keys[tenant]}` });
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

/** The CRM and ERP doors as an API client meets them: [status, reason] each. */
async function doors(tenant: string) {
    const erp = await call(erpAccessRoute.GET, 'GET', `/api/t/${tenant}/erp/access`, tenant);
    const crm = await call(accountsRoute.GET, 'GET', `/api/t/${tenant}/crm/accounts`, tenant);
    return {
        erp: [erp.status, erp.status === 200 ? null : await reasonOf(erp)],
        crm: [crm.status, crm.status === 200 ? null : await reasonOf(crm)],
    };
}

const grantRows = (tenant: string) =>
    prisma.organizationModuleGrant.findMany({
        where: { organizationId: orgIds[tenant] },
        select: { module: true, revokedAt: true, grantedAt: true },
        orderBy: { module: 'asc' },
    });
const optOutRows = (tenant: string) =>
    prisma.tenantModuleOptOut.findMany({ where: { tenantId: tenant }, select: { module: true }, orderBy: { module: 'asc' } });

/**
 * Fold the organization's event log through the planner, in the order the
 * writer applied it, and compare with what is stored and with the access the
 * gate reads now.
 */
async function expectLogAgreesWithAccess(tenant: string): Promise<void> {
    const log = await prisma.moduleBillingEvent.findMany({
        where: { organizationId: orgIds[tenant] },
        orderBy: [{ receivedAt: 'asc' }, { id: 'asc' }],
    });
    const folded = new Map<string, CurrentModuleSubscription & { version: number }>();
    for (const e of log) {
        const current = folded.get(e.offer) ?? null;
        const others = [...folded.entries()]
            .filter(([offer]) => offer !== e.offer)
            .map(([offer, s]) => ({ offer, paymentHeldSince: s.paymentHeldSince, lastEventAt: s.lastEventAt }));
        const plan = planModuleBillingEvent(
            current,
            {
                kind: e.kind as ModuleBillingEventKindId,
                provider: e.provider,
                occurredAt: e.occurredAt,
                ...(e.seatsStated ? { seats: e.seats } : {}),
                trialDays: e.trialDays,
                graceDays: e.graceDays,
                exitWindowDays: e.exitWindowDays,
            },
            e.receivedAt,
            billingContextOf(e.offer as ModuleOfferId, others),
        );
        expect({ offer: e.offer, kind: e.kind, outcome: plan.outcome, code: plan.outcome === 'APPLIED' ? null : plan.code }).toEqual({
            offer: e.offer,
            kind: e.kind,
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
    const stored = await prisma.organizationModuleSubscription.findMany({ where: { organizationId: orgIds[tenant] } });
    expect(stored.map((s) => s.offer).sort()).toEqual([...folded.keys()].sort());
    for (const s of stored) {
        const { version, ...state } = folded.get(s.offer)!;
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
        }).toEqual({ ...state, version });
    }
    // Terms are eligibility only: a module the organization holds no grant for holds nothing.
    const granted = (await grantRows(tenant)).filter((g) => g.revokedAt === null).map((g) => g.module);
    const terms = commercialTermsOf(
        [...folded.entries()].map(([offer, s]) => ({ ...s, offer })),
        new Date(),
        mockBillingMode,
        ['CRM', 'ERP'],
    ).filter((t) => granted.includes(t.module));
    expect({
        full: terms.filter((t) => t.access === 'FULL').map((t) => t.module),
        readOnly: terms.filter((t) => t.access === 'READ_ONLY').map((t) => t.module),
    }).toEqual(await accessOf(tenant));
}

beforeAll(async () => {
    const flagged = [...TENANTS, CREATED].join(',');
    process.env.MODULE_PREVIEW_CRM_TENANTS = flagged;
    process.env.MODULE_PREVIEW_ERP_TENANTS = flagged;
    await makeUser('orgOwner');
    for (const t of WITH_ORG) {
        const slug = orgSlug(t);
        orgIds[t] = (
            await prisma.organization.create({
                data: { name: slug, slug, ...(t === EMPTY ? { modulePolicy: 'EXPLICIT' as const } : {}) },
            })
        ).id;
        await prisma.orgMembership.create({ data: { organizationId: orgIds[t], userId: users.orgOwner, role: 'ORG_OWNER' } });
        for (const m of GRANTS[t]) await prisma.organizationModuleGrant.create({ data: { organizationId: orgIds[t], module: m } });
    }
    for (const t of TENANTS) {
        await prisma.tenant.create({ data: { id: t, name: t, slug: t, ...(orgIds[t] ? { organizationId: orgIds[t] } : {}) } });
        await member('owner', t, Role.OWNER);
        const { plaintext, keyHash, keyPrefix } = generateApiKey();
        await prisma.tenantApiKey.create({
            data: { tenantId: t, name: `rev-${SUITE}`, keyPrefix, keyHash, scopes: ['*'], createdById: users.owner },
        });
        keys[t] = plaintext;
    }
    await member('admin', BIZ, Role.ADMIN);
    for (const name of ['ann', 'bob', 'cat']) await member(name, SEAT);
    orgIds[FIRM] = (await prisma.organization.create({ data: { name: FIRM, slug: FIRM, productEdition: 'AUDIT' } })).id;
    // The workspace's own GRC plan, which no module event may touch.
    await prisma.billingAccount.create({
        data: { tenantId: BIZ, stripeCustomerId: `cus_rev_${SUITE}`, plan: 'PRO', status: 'ACTIVE' },
    });
    // The agent engine the workspace chose, which no purchase may touch.
    await prisma.tenantSecuritySettings.create({ data: { tenantId: BUY, agentDriver: 'TOOL_RUNNER' } });
});

afterAll(async () => {
    for (const [name, value] of [
        ['MODULE_PREVIEW_CRM_TENANTS', saved.crm],
        ['MODULE_PREVIEW_ERP_TENANTS', saved.erp],
    ] as const) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
    }
    const created = (await prisma.tenant.findMany({ where: { slug: CREATED }, select: { id: true } })).map((t) => t.id);
    const all = [...TENANTS, ...created];
    const inTenants = { where: { tenantId: { in: all } } };
    await deleteAuditRowsForTenants(prisma, all);
    await prisma.notification.deleteMany(inTenants);
    await prisma.notificationOutbox.deleteMany(inTenants);
    await prisma.taskReminder.deleteMany(inTenants);
    await prisma.taskComment.deleteMany(inTenants);
    await prisma.taskWatcher.deleteMany(inTenants);
    await prisma.taskLink.deleteMany(inTenants);
    await prisma.task.deleteMany(inTenants);
    await prisma.taskKeySequence.deleteMany(inTenants);
    await prisma.moduleOutboxEvent.deleteMany(inTenants);
    await prisma.crmTimelineEvent.deleteMany(inTenants);
    await prisma.crmAccount.deleteMany(inTenants);
    await prisma.billingAccount.deleteMany(inTenants);
    await prisma.tenantSecuritySettings.deleteMany(inTenants);
    await prisma.tenantApiKey.deleteMany(inTenants);
    await prisma.tenantInvite.deleteMany(inTenants);
    await prisma.tenantModuleOptOut.deleteMany(inTenants);
    await prisma.tenantOnboarding.deleteMany(inTenants);
    await prisma.tenant.updateMany({ where: { id: { in: all } }, data: { deletedAt: new Date() } });
    await prisma.tenantMembership.deleteMany(inTenants);
    await prisma.user.deleteMany({ where: { id: { in: all.map((t) => `sys_${t}`) } } });
    await prisma.tenant.deleteMany({ where: { id: { in: all } } });
    await deleteOrgAuditRowsForOrganizations(prisma, Object.values(orgIds));
    // The organizations, not their memberships: the last-owner guard refuses those.
    await prisma.organization.deleteMany({ where: { id: { in: Object.values(orgIds) } } });
    await deleteAuditRowsForUsers(prisma, userIds);
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
});

beforeEach(() => {
    mockBillingMode = 'SAAS';
    mockPlanChanges = true;
});

// ─── Release gate 1: one invitation claims the last seat ───

describe('the last seat', () => {
    const live = () =>
        prisma.organizationModuleSeat.findMany({
            where: { organizationId: orgIds[SEAT], module: 'CRM', state: { in: ['RESERVED', 'CLAIMED'] } },
        });

    beforeAll(async () => {
        expect(await send(SEAT, { offer: 'CRM', kind: 'ACTIVATED', occurredAt: at(0), seats: 3 })).toMatchObject({ outcome: 'APPLIED' });
        await assignModuleSeat(orgCtx(SEAT), { module: 'CRM', userId: users.ann });
        await assignModuleSeat(orgCtx(SEAT), { module: 'CRM', userId: users.bob });
    });

    it('goes to exactly one of a crowd of invitations, round after round', async () => {
        const owner = await ctxOf(SEAT);
        let winner: { id: string; url: string } | null = null;
        for (const round of [1, 2, 3]) {
            const emails = Array.from({ length: 8 }, (_, n) => addr(`r${round}-${n}`));
            const results = await Promise.allSettled(
                emails.map((email) => createInviteToken(owner, { email, role: Role.EDITOR, seatModules: ['CRM'] })),
            );
            const won = results.filter((r): r is PromiseFulfilledResult<Awaited<ReturnType<typeof createInviteToken>>> => r.status === 'fulfilled');
            const lost = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
            expect(won).toHaveLength(1);
            for (const r of lost) expect(r.reason).toMatchObject({ status: 409, details: { reason: MODULE_SEATS_EXHAUSTED } });
            // A refused invitation leaves no row behind, and the count holds.
            expect(await prisma.tenantInvite.count({ where: { tenantId: SEAT, email: { in: emails } } })).toBe(1);
            expect(await live()).toHaveLength(3);
            winner = { id: won[0].value.invite.id, url: won[0].value.url };
            // Every round but the last gives the seat back by revoking the winner.
            if (round < 3) await revokeInvite(owner, { inviteId: winner.id });
        }

        // The last winner redeems: the seat is theirs, and the person's access says so.
        const fay = await makeUser('fay');
        const lastEmail = (await prisma.tenantInvite.findUniqueOrThrow({ where: { id: winner!.id } })).email;
        await redeemInvite({ token: inviteTokenOf(winner!.url), userId: fay, userEmail: lastEmail });
        const seats = await live();
        expect(seats.map((s) => s.state).sort()).toEqual(['CLAIMED', 'CLAIMED', 'CLAIMED']);
        expect(await readModuleAccess(await workspaceOf(SEAT), { userId: fay })).toMatchObject({ full: ['CRM'] });
        // cat, a member with no seat, is unseated: no CRM for them.
        expect(await readModuleAccess(await workspaceOf(SEAT), { userId: users.cat })).toMatchObject({ full: [], unseated: ['CRM'] });
    });

    it('goes to one of an invitation and an assignment racing for it', async () => {
        await releaseModuleSeat(orgCtx(SEAT), { seatId: (await live()).find((s) => s.userId === users.bob)!.id });
        for (const round of [1, 2, 3]) {
            const owner = await ctxOf(SEAT);
            const [invited, assigned] = await Promise.allSettled([
                createInviteToken(owner, { email: addr(`mix-${round}`), role: Role.EDITOR, seatModules: ['CRM'] }),
                assignModuleSeat(orgCtx(SEAT), { module: 'CRM', userId: users.cat }),
            ]);
            expect([invited.status, assigned.status].filter((s) => s === 'fulfilled')).toHaveLength(1);
            for (const r of [invited, assigned]) {
                if (r.status === 'rejected') expect(r.reason).toMatchObject({ details: { reason: MODULE_SEATS_EXHAUSTED } });
            }
            expect(await live()).toHaveLength(3);
            // Give the contested seat back for the next round.
            if (invited.status === 'fulfilled') await revokeInvite(owner, { inviteId: invited.value.invite.id });
            else {
                const cats = (await live()).find((s) => s.userId === users.cat)!;
                await releaseModuleSeat(orgCtx(SEAT), { seatId: cats.id });
            }
        }
    });
});

// ─── Release gate 2: changing one module never grants another ───

describe('a module the organization was never granted', () => {
    it('is given by no event on any offer, and no event writes a grant or an opt-out', async () => {
        const grants = await grantRows(CRMONLY);
        const optOuts = await optOutRows(CRMONLY);
        const steps: Array<[SendInput, { full: string[]; readOnly: string[] }]> = [
            [{ offer: 'BUSINESS', kind: 'TRIAL_STARTED', occurredAt: at(1), trialDays: 90 }, { full: ['CRM'], readOnly: [] }],
            [{ offer: 'ERP', kind: 'ACTIVATED', occurredAt: at(2), seats: 4 }, { full: ['CRM'], readOnly: [] }],
            [{ offer: 'BUSINESS', kind: 'SUSPENDED', occurredAt: at(3) }, { full: [], readOnly: ['CRM'] }],
            [{ offer: 'ERP', kind: 'SEATS_CHANGED', occurredAt: at(4), seats: 9 }, { full: [], readOnly: ['CRM'] }],
            [{ offer: 'CRM', kind: 'ACTIVATED', occurredAt: at(5), seats: null }, { full: ['CRM'], readOnly: [] }],
            [{ offer: 'BUSINESS', kind: 'ENDED', occurredAt: at(6), exitWindowDays: 30 }, { full: ['CRM'], readOnly: [] }],
        ];
        for (const [event, access] of steps) {
            expect(await send(CRMONLY, event)).toMatchObject({ outcome: 'APPLIED' });
            expect(await accessOf(CRMONLY)).toEqual(access);
            expect(await grantRows(CRMONLY)).toEqual(grants);
            expect(await optOutRows(CRMONLY)).toEqual(optOuts);
        }
        // ERP is bought and active, and still not held: the term is eligibility only.
        expect(await prisma.organizationModuleSubscription.findUnique({
            where: { organizationId_offer: { organizationId: orgIds[CRMONLY], offer: 'ERP' } },
        })).toMatchObject({ status: 'ACTIVE', seats: 9 });
        expect((await doors(CRMONLY)).erp).toEqual([404, 'MODULE_NOT_GRANTED']);
        expect(await readModuleJobAdmission('ERP', { tenantId: CRMONLY })).toEqual({ admitted: false, reason: 'MODULE_NOT_HELD' });
        // The owner's own trial of an offer covering it is refused before anything is written.
        await expect(startModuleTrialAsOwner(orgCtx(CRMONLY), { offer: 'ERP', commandId: randomUUID() })).rejects.toMatchObject({
            details: { reason: 'MODULE_TRIAL_NOT_GRANTED' },
        });
        await expectLogAgreesWithAccess(CRMONLY);
    });
});

// ─── Release gate 3: a purchased module works at once ───

describe('a purchased module', () => {
    it('works at once under the chosen engine and task list, goes with the term and comes back with it', async () => {
        const engine = await prisma.tenantSecuritySettings.findUniqueOrThrow({ where: { tenantId: BUY } });

        // Granted, nothing bought (SaaS): CRM is not held.
        const before = await ctxOf(BUY);
        expect(before.heldModules ?? []).toEqual([]);
        expect(moduleReadToolsFor(before.heldModules).map((t) => t.name)).toEqual([]);
        expect((await doors(BUY)).crm).toEqual([404, 'MODULE_NOT_GRANTED']);

        // Bought: the very next context holds it, with its keys, its tools and its tasks.
        expect(await send(BUY, { offer: 'CRM', kind: 'ACTIVATED', occurredAt: at(1), seats: null })).toMatchObject({ outcome: 'APPLIED' });
        const bought = await ctxOf(BUY);
        expect(bought.heldModules).toEqual(['CRM']);
        expect(bought.appPermissions.crm.accounts_manage).toBe(true);
        const tools = moduleReadToolsFor(bought.heldModules).map((t) => t.name);
        expect(tools).toEqual(expect.arrayContaining(['crm_list_deals', 'crm_get_sales_metrics']));
        const account = await createCrmAccount(bought, { name: `Bought Trading ${SUITE}` });
        const { task } = await createCrmTask(bought, { accountId: account.id, title: 'Call the buyer' });
        const listed = async () => (await listTasks(await ctxOf(BUY))).map((t) => t.id);
        expect(await listed()).toContain(task.id);
        // Nothing about the engine was reconfigured.
        expect(await prisma.tenantSecuritySettings.findUniqueOrThrow({ where: { tenantId: BUY } })).toEqual(engine);

        // Ended: the module's tools, keys and tasks go, though the records stay.
        expect(await send(BUY, { offer: 'CRM', kind: 'ENDED', occurredAt: at(2), exitWindowDays: 90 })).toMatchObject({ outcome: 'APPLIED' });
        const ended = await ctxOf(BUY);
        expect(ended.heldModules ?? []).toEqual([]);
        expect(moduleReadToolsFor(ended.heldModules)).toEqual([]);
        expect(await listed()).not.toContain(task.id);
        expect(await prisma.task.count({ where: { id: task.id } })).toBe(1);

        // Bought again: back at once, the same task in the same list.
        expect(await send(BUY, { offer: 'CRM', kind: 'ACTIVATED', occurredAt: at(3), seats: null })).toMatchObject({ outcome: 'APPLIED' });
        expect((await ctxOf(BUY)).heldModules).toEqual(['CRM']);
        expect(await listed()).toContain(task.id);
        expect(await prisma.tenantSecuritySettings.findUniqueOrThrow({ where: { tenantId: BUY } })).toEqual(engine);
        await expectLogAgreesWithAccess(BUY);
    });
});

// ─── Business downgraded to CRM only, and replays after it ───

describe('Business downgraded to CRM only', () => {
    let grcPlan: unknown;
    let accountId = '';

    beforeAll(async () => {
        grcPlan = await prisma.billingAccount.findUniqueOrThrow({ where: { tenantId: BIZ } });
        expect(await send(BIZ, { offer: 'BUSINESS', kind: 'ACTIVATED', occurredAt: at(0), seats: null, providerEventId: `evt-biz-upgrade-${SUITE}` }))
            .toMatchObject({ outcome: 'APPLIED' });
        expect(await accessOf(BIZ)).toEqual({ full: ['CRM', 'ERP'], readOnly: [] });
        accountId = (await createCrmAccount(await ctxOf(BIZ), { name: `Downgrade Trading ${SUITE}` })).id;
        // The downgrade: CRM bought on its own, then Business ended.
        expect(await send(BIZ, { offer: 'CRM', kind: 'ACTIVATED', occurredAt: at(20), seats: null })).toMatchObject({ outcome: 'APPLIED' });
        expect(await send(BIZ, { offer: 'BUSINESS', kind: 'ENDED', occurredAt: at(21), exitWindowDays: 60 })).toMatchObject({
            outcome: 'APPLIED',
            subscription: { status: 'ENDED' },
        });
    });

    it('stops ERP everywhere and leaves CRM usable', async () => {
        expect(await accessOf(BIZ)).toEqual({ full: ['CRM'], readOnly: [] });
        const ctx = await ctxOf(BIZ);
        expect(ctx.heldModules).toEqual(['CRM']);
        expect(Object.values(ctx.appPermissions.erp ?? {}).some(Boolean)).toBe(false);

        // Direct URLs and API clients: ERP refused before any handler, CRM answering.
        expect(await doors(BIZ)).toEqual({ erp: [404, 'MODULE_NOT_GRANTED'], crm: [200, null] });
        expect(await modulePageRefusalTarget('ERP', BIZ, users.owner)).not.toBeNull();
        expect(await modulePageRefusalTarget('CRM', BIZ, users.owner)).toBeNull();
        const posted = await call(accountsRoute.POST, 'POST', `/api/t/${BIZ}/crm/accounts`, BIZ, { name: `After ${SUITE}` });
        expect(posted.status).toBe(201);

        // Jobs: ERP's pause when they run, CRM's run.
        expect(await readModuleJobAdmission('ERP', { tenantId: BIZ })).toEqual({ admitted: false, reason: 'MODULE_NOT_HELD' });
        expect(await readModuleJobAdmission('CRM', { tenantId: BIZ })).toMatchObject({ admitted: true });

        // Search: CRM's own search still finds what Business-era CRM wrote.
        const found = await searchCrm(ctx, 'Downgrade Trading');
        expect(found.accounts.map((a) => a.id)).toContain(accountId);

        // Exports: ERP's window is open to the owner alone, and opens no ERP route.
        expect(await readModuleExportStanding(BIZ, 'ERP')).toMatchObject({ open: true });
        expect(await readModuleExportStatus(ctx, 'ERP')).toMatchObject({ module: 'ERP', open: true });
        await expect(readModuleExportStatus(await ctxOf(BIZ, 'admin'), 'ERP')).rejects.toMatchObject({ status: 403 });
        expect((await doors(BIZ)).erp).toEqual([404, 'MODULE_NOT_GRANTED']);
    });

    it('lets no replay reopen ERP: an old upgrade, a late activation, a second trial', async () => {
        // The old upgrade, delivered again: a duplicate, then under a new id, stale.
        expect(await send(BIZ, { offer: 'BUSINESS', kind: 'ACTIVATED', occurredAt: at(0), seats: null, providerEventId: `evt-biz-upgrade-${SUITE}` }))
            .toMatchObject({ outcome: 'APPLIED', duplicate: true, subscription: { status: 'ENDED' } });
        expect(await send(BIZ, { offer: 'BUSINESS', kind: 'ACTIVATED', occurredAt: at(0), seats: null })).toMatchObject({
            outcome: 'STALE',
            code: 'OLDER_THAN_LAST_EVENT',
        });
        // A late ERP activation that happened before the downgrade (finding: it created ERP and reopened it).
        expect(await send(BIZ, { offer: 'ERP', kind: 'ACTIVATED', occurredAt: at(10), seats: null })).toMatchObject({
            outcome: 'STALE',
            code: 'OLDER_THAN_SHARED_OFFER_EVENT',
            subscription: null,
        });
        // A provider's ERP trial, now (finding: a second trial of ERP opened it again).
        expect(await send(BIZ, { offer: 'ERP', kind: 'TRIAL_STARTED', occurredAt: at(40) })).toMatchObject({
            outcome: 'REFUSED',
            code: 'TRIAL_ALREADY_USED',
        });
        // The owner's own trial is refused by the rule it always asked.
        await expect(startModuleTrialAsOwner(orgCtx(BIZ), { offer: 'ERP', commandId: randomUUID() })).rejects.toMatchObject({
            details: { reason: 'MODULE_TRIAL_ALREADY_USED' },
        });
        expect(await prisma.organizationModuleSubscription.count({ where: { organizationId: orgIds[BIZ], offer: 'ERP' } })).toBe(0);
        expect(await accessOf(BIZ)).toEqual({ full: ['CRM'], readOnly: [] });
        expect(await readModuleJobAdmission('ERP', { tenantId: BIZ })).toEqual({ admitted: false, reason: 'MODULE_NOT_HELD' });
        await expectLogAgreesWithAccess(BIZ);
    });

    it('leaves one ERP payment unknown: nothing reopens, raises wait for the operator, CRM stays usable', async () => {
        // First attempt and its retry: the same answer, one row.
        const uncertain: SendInput = { offer: 'BUSINESS', kind: 'PAYMENT_UNCERTAIN', occurredAt: at(22), providerEventId: `evt-biz-unknown-${SUITE}` };
        const first = await send(BIZ, uncertain);
        expect(first).toMatchObject({ outcome: 'APPLIED', duplicate: false, subscription: { status: 'ENDED' } });
        const retry = await send(BIZ, uncertain);
        expect({ ...retry, duplicate: false }).toEqual(first);
        expect(retry.duplicate).toBe(true);
        const held = await prisma.organizationModuleSubscription.findUniqueOrThrow({
            where: { organizationId_offer: { organizationId: orgIds[BIZ], offer: 'BUSINESS' } },
        });
        expect(held.paymentHeldSince).toEqual(at(22));

        // Anything that would give more of a module the payment covered waits.
        expect(await send(BIZ, { offer: 'BUSINESS', kind: 'ACTIVATED', occurredAt: at(23) })).toMatchObject({ outcome: 'REFUSED', code: 'PAYMENT_HELD' });
        expect(await send(BIZ, { offer: 'ERP', kind: 'ACTIVATED', occurredAt: at(24), seats: 2 })).toMatchObject({
            outcome: 'REFUSED',
            code: 'PAYMENT_HELD_FOR_MODULE',
        });
        expect(await send(BIZ, { offer: 'BUSINESS', kind: 'PAYMENT_SUCCEEDED', occurredAt: at(24) })).toMatchObject({
            outcome: 'IGNORED',
            code: 'ENDED_NEEDS_ACTIVATION',
            subscription: { paymentHeldSince: expect.anything() },
        });
        // CRM is untouched and usable throughout.
        expect(await accessOf(BIZ)).toEqual({ full: ['CRM'], readOnly: [] });
        const posted = await call(accountsRoute.POST, 'POST', `/api/t/${BIZ}/crm/accounts`, BIZ, { name: `Held ${SUITE}` });
        expect(posted.status).toBe(201);

        // Recovery: the operator's reconciliation ends the hold and reopens nothing.
        const recovery = await send(BIZ, { offer: 'BUSINESS', kind: 'PAYMENT_SUCCEEDED', occurredAt: at(25), provider: 'OPERATOR' });
        expect(recovery).toMatchObject({ outcome: 'APPLIED', subscription: { status: 'ENDED', paymentHeldSince: null } });
        expect(await accessOf(BIZ)).toEqual({ full: ['CRM'], readOnly: [] });
        expect((await doors(BIZ)).erp).toEqual([404, 'MODULE_NOT_GRANTED']);

        // The comparison the review asks for, recorded as it happened.
        const trail = await prisma.moduleBillingEvent.findMany({
            where: { organizationId: orgIds[BIZ], offer: 'BUSINESS', occurredAt: { gte: at(22) } },
            orderBy: [{ receivedAt: 'asc' }, { id: 'asc' }],
            select: { kind: true, provider: true, outcome: true, outcomeCode: true },
        });
        expect(trail).toEqual([
            { kind: 'PAYMENT_UNCERTAIN', provider: 'SANDBOX', outcome: 'APPLIED', outcomeCode: null },
            { kind: 'ACTIVATED', provider: 'SANDBOX', outcome: 'REFUSED', outcomeCode: 'PAYMENT_HELD' },
            { kind: 'PAYMENT_SUCCEEDED', provider: 'SANDBOX', outcome: 'IGNORED', outcomeCode: 'ENDED_NEEDS_ACTIVATION' },
            { kind: 'PAYMENT_SUCCEEDED', provider: 'OPERATOR', outcome: 'APPLIED', outcomeCode: null },
        ]);
        await expectLogAgreesWithAccess(BIZ);
    });

    it('never touched the workspace’s own GRC plan or routes', async () => {
        expect(await prisma.billingAccount.findUniqueOrThrow({ where: { tenantId: BIZ } })).toEqual(grcPlan);
        const controls = await call(controlsRoute.GET, 'GET', `/api/t/${BIZ}/controls`, BIZ);
        expect(controls.status).toBe(200);
        // An audit firm is offered no module, and nothing is recorded for it.
        await expect(
            recordModuleBillingEvent({
                organizationSlug: FIRM,
                provider: 'SANDBOX',
                providerEventId: `evt-firm-${SUITE}`,
                offer: 'BUSINESS',
                kind: 'ACTIVATED',
                occurredAt: at(1),
            }),
        ).rejects.toMatchObject({ details: { reason: 'MODULE_NOT_OFFERED_TO_EDITION' } });
        expect(await prisma.moduleBillingEvent.count({ where: { organizationId: orgIds[FIRM] } })).toBe(0);
    });
});

// ─── Release gate 4: suspended writes stop ───

describe('a suspended module', () => {
    it('refuses every write, keeps reads, pauses its work, and is restored by a payment', async () => {
        expect(await send(SUSP, { offer: 'CRM', kind: 'ACTIVATED', occurredAt: at(0), seats: null })).toMatchObject({ outcome: 'APPLIED' });
        await createCrmAccount(await ctxOf(SUSP), { name: `Suspended Ltd ${SUITE}` });
        expect(await send(SUSP, { offer: 'CRM', kind: 'SUSPENDED', occurredAt: at(5) })).toMatchObject({ outcome: 'APPLIED' });

        expect(await accessOf(SUSP)).toEqual({ full: [], readOnly: ['CRM'] });
        const write = await call(accountsRoute.POST, 'POST', `/api/t/${SUSP}/crm/accounts`, SUSP, { name: 'Refused' });
        expect([write.status, await reasonOf(write)]).toEqual([403, 'MODULE_READ_ONLY']);
        await expect(createCrmAccount(await ctxOf(SUSP), { name: 'Refused' })).rejects.toMatchObject({ status: 403 });
        expect((await doors(SUSP)).crm).toEqual([200, null]);
        expect((await listCrmAccounts(await ctxOf(SUSP), {})).items).toHaveLength(1);
        expect(await readModuleJobAdmission('CRM', { tenantId: SUSP })).toEqual({ admitted: false, reason: 'MODULE_READ_ONLY' });

        expect(await send(SUSP, { offer: 'CRM', kind: 'PAYMENT_SUCCEEDED', occurredAt: at(6) })).toMatchObject({ outcome: 'APPLIED' });
        const again = await call(accountsRoute.POST, 'POST', `/api/t/${SUSP}/crm/accounts`, SUSP, { name: `Restored ${SUITE}` });
        expect(again.status).toBe(201);
        await expectLogAgreesWithAccess(SUSP);
    });
});

// ─── Release gate 5: the owner recovers data without reopening the module ───

describe('an ended module whose window closed', () => {
    it('keeps its records, opens no route and no export', async () => {
        expect(await send(CLOSED, { offer: 'CRM', kind: 'ACTIVATED', occurredAt: at(0), seats: null })).toMatchObject({ outcome: 'APPLIED' });
        const account = await createCrmAccount(await ctxOf(CLOSED), { name: `Closed Ltd ${SUITE}` });
        // While the window is open, the owner reads the records and the module stays shut.
        expect(await send(CLOSED, { offer: 'CRM', kind: 'ENDED', occurredAt: at(5), exitWindowDays: 90 })).toMatchObject({ outcome: 'APPLIED' });
        expect(await readModuleExportStatus(await ctxOf(CLOSED), 'CRM')).toMatchObject({ open: true });
        expect((await doors(CLOSED)).crm).toEqual([404, 'MODULE_NOT_GRANTED']);

        // Bought again and ended with a window that closed long ago (the latest end decides).
        expect(await send(CLOSED, { offer: 'CRM', kind: 'ACTIVATED', occurredAt: at(6), seats: null })).toMatchObject({ outcome: 'APPLIED' });
        expect(await send(CLOSED, { offer: 'CRM', kind: 'ENDED', occurredAt: at(7), exitWindowDays: 30 })).toMatchObject({ outcome: 'APPLIED' });
        expect(await readModuleExportStanding(CLOSED, 'CRM')).toEqual({ open: false, reason: 'MODULE_EXPORT_WINDOW_CLOSED' });
        expect(await readModuleExportStatus(await ctxOf(CLOSED), 'CRM')).toEqual({
            module: 'CRM',
            open: false,
            reason: 'MODULE_EXPORT_WINDOW_CLOSED',
        });
        expect((await doors(CLOSED)).crm).toEqual([404, 'MODULE_NOT_GRANTED']);
        // Nothing is purged: offboarding ends the right, never the records.
        expect(await prisma.crmAccount.count({ where: { id: account.id } })).toBe(1);
        await expectLogAgreesWithAccess(CLOSED);
    });
});

// ─── A self-hosted default never activates an unselected module ───

describe('self-hosted defaults', () => {
    beforeEach(() => {
        mockBillingMode = 'SELFHOSTED';
    });

    it('give an explicit organization with no grant nothing, whatever it is sold, and a workspace it creates nothing', async () => {
        expect(await accessOf(EMPTY)).toEqual({ full: [], readOnly: [] });
        expect(await doors(EMPTY)).toEqual({ erp: [404, 'MODULE_NOT_GRANTED'], crm: [404, 'MODULE_NOT_GRANTED'] });
        // Even a Business subscription gives nothing without a grant.
        expect(await send(EMPTY, { offer: 'BUSINESS', kind: 'ACTIVATED', occurredAt: at(1), seats: null })).toMatchObject({ outcome: 'APPLIED' });
        expect(await accessOf(EMPTY)).toEqual({ full: [], readOnly: [] });
        await expect(startModuleTrialAsOwner(orgCtx(EMPTY), { offer: 'CRM', commandId: randomUUID() })).rejects.toMatchObject({
            details: { reason: 'MODULE_TRIAL_SELF_HOSTED' },
        });
        // A new workspace: with no choice it holds nothing; choosing a module it was not granted refuses.
        await expect(
            createTenantUnderOrg(orgCtx(EMPTY), { name: 'Refused', slug: `${CREATED}-x`, modules: ['CRM'] }),
        ).rejects.toMatchObject({ details: { reason: MODULE_NOT_GRANTED_TO_ORGANIZATION } });
        expect(await prisma.tenant.count({ where: { slug: `${CREATED}-x` } })).toBe(0);
        await createTenantUnderOrg(orgCtx(EMPTY), { name: 'Created', slug: CREATED });
        const created = await prisma.tenant.findUniqueOrThrow({ where: { slug: CREATED }, select: { id: true, slug: true, organizationId: true } });
        expect(await readModuleAccess(created, { userId: users.orgOwner })).toMatchObject({ full: [], readOnly: [] });
        expect(await grantRows(EMPTY)).toEqual([]);
        await expectLogAgreesWithAccess(EMPTY);
    });

    it('give an organization granted CRM alone CRM in full and never ERP, and a workspace with no organization nothing', async () => {
        expect(await accessOf(SELF)).toEqual({ full: ['CRM'], readOnly: [] });
        expect(await doors(SELF)).toEqual({ erp: [404, 'MODULE_NOT_GRANTED'], crm: [200, null] });
        expect(await readModuleJobAdmission('ERP', { tenantId: SELF })).toEqual({ admitted: false, reason: 'MODULE_NOT_HELD' });
        expect(await accessOf(NOORG)).toEqual({ full: [], readOnly: [] });
        expect(await doors(NOORG)).toEqual({ erp: [404, 'MODULE_NOT_GRANTED'], crm: [404, 'MODULE_NOT_GRANTED'] });
    });
});

// ─── Recovery, rehearsed in isolation ───

describe('recovery', () => {
    it('pauses plan changes with the brake and records nothing, then takes the same event', async () => {
        mockPlanChanges = false;
        const e: SendInput = { offer: 'CRM', kind: 'SEATS_CHANGED', occurredAt: at(30), seats: 4, providerEventId: `evt-braked-${SUITE}` };
        const before = await prisma.moduleBillingEvent.count({ where: { organizationId: orgIds[SEAT] } });
        await expect(send(SEAT, e)).rejects.toMatchObject({ status: 409, details: { reason: 'MODULE_PLAN_CHANGES_PAUSED' } });
        await expect(startModuleTrialAsOwner(orgCtx(CRMONLY), { offer: 'CRM', commandId: randomUUID() })).rejects.toMatchObject({
            status: 409,
        });
        expect(await prisma.moduleBillingEvent.count({ where: { organizationId: orgIds[SEAT] } })).toBe(before);
        // Reads, and the access they give, go on while paused.
        expect(await accessOf(SEAT)).toEqual({ full: ['CRM'], readOnly: [] });
        mockPlanChanges = true;
        expect(await send(SEAT, e)).toMatchObject({ outcome: 'APPLIED', duplicate: false, subscription: { seats: 4 } });
    });

    it('honours a withdrawn grant at once, and neither grace nor a payment restores it', async () => {
        expect(await send(REVOKE, { offer: 'ERP', kind: 'ACTIVATED', occurredAt: at(0), seats: null })).toMatchObject({ outcome: 'APPLIED' });
        expect(await accessOf(REVOKE)).toEqual({ full: ['ERP'], readOnly: [] });
        expect(await readModuleJobAdmission('ERP', { tenantId: REVOKE })).toMatchObject({ admitted: true });

        await setOrganizationModuleGrantAsPlatform({ organizationSlug: orgSlug(REVOKE), module: 'ERP', granted: false });
        expect(await accessOf(REVOKE)).toEqual({ full: [], readOnly: [] });
        expect(await readModuleJobAdmission('ERP', { tenantId: REVOKE })).toEqual({ admitted: false, reason: 'MODULE_NOT_HELD' });
        expect((await doors(REVOKE)).erp).toEqual([404, 'MODULE_NOT_GRANTED']);

        // A failed payment in its grace, then a payment: the term is FULL, the grant is not there.
        expect(await send(REVOKE, { offer: 'ERP', kind: 'PAYMENT_FAILED', occurredAt: new Date(Date.now() - DAY), graceDays: 14 })).toMatchObject({
            outcome: 'APPLIED',
            subscription: { status: 'PAST_DUE' },
        });
        expect(await accessOf(REVOKE)).toEqual({ full: [], readOnly: [] });
        expect(await send(REVOKE, { offer: 'ERP', kind: 'PAYMENT_SUCCEEDED', occurredAt: new Date(Date.now() - 60_000) })).toMatchObject({
            outcome: 'APPLIED',
            subscription: { status: 'ACTIVE' },
        });
        expect(await accessOf(REVOKE)).toEqual({ full: [], readOnly: [] });
        expect((await doors(REVOKE)).erp).toEqual([404, 'MODULE_NOT_GRANTED']);

        // Only granting it again restores it.
        await setOrganizationModuleGrantAsPlatform({ organizationSlug: orgSlug(REVOKE), module: 'ERP', granted: true });
        expect(await accessOf(REVOKE)).toEqual({ full: ['ERP'], readOnly: [] });
        await expectLogAgreesWithAccess(REVOKE);
    });
});

// ─── The boundaries ───

describe('the boundaries', () => {
    it('adds no second app, imports no ERP, grants nothing, calls out nowhere and makes no video', () => {
        const files = repoRelativeFiles();
        expect(files.filter((f) => /(^|\/)next\.config\.(js|mjs|ts|cjs)$/.test(f))).toEqual(['next.config.js']);
        const P12 = new RegExp(
            [
                '^src/lib/billing/module-',
                '^src/app-layer/(usecases|jobs|notifications)/module-(subscription|seat|lifecycle|owner-export|agent-usage)',
                '^src/app-layer/usecases/crm/owner-export\\.ts$',
                '^src/lib/modules/(crm/)?exports\\.ts$',
                '^src/lib/modules/export-types\\.ts$',
                '^src/app/api/.*module-(subscriptions|plans|seats|exports|agent-usage)/',
                '^src/app/org/\\[orgSlug\\]/\\(app\\)/modules/',
                '^src/app/org/\\[orgSlug\\]/\\(app\\)/tenants/new/(NewWorkspaceReview|new-workspace-ui)',
                '^src/app/t/\\[tenantSlug\\]/\\(app\\)/admin/modules/(ModuleExportRow|ModuleRecordsSection|module-export-file)',
                '^src/app/t/\\[tenantSlug\\]/\\(app\\)/admin/ai-features/ModuleAgentUsageSection',
            ].join('|'),
        );
        const scanned = files.filter((f) => P12.test(f) && /\.(ts|tsx)$/.test(f));
        expect(scanned.length).toBeGreaterThan(30);
        const findings: string[] = [];
        for (const f of scanned) {
            const src = fs.readFileSync(path.join(REPO_ROOT, f), 'utf8');
            const browserSide = src.includes("'use client'") || (/^src\/app\//.test(f) && !/^src\/app\/api\//.test(f)) || /-ui\.ts$/.test(f);
            if (/from '@\/[^']*\berp\b/i.test(src)) findings.push(`erp ${f}`);
            if (/(organizationModuleGrant|tenantModuleOptOut)\.(create|createMany|update|updateMany|upsert|delete|deleteMany)\b/.test(src)) findings.push(`grant ${f}`);
            if (!browserSide && /\bfetch\(/.test(src)) findings.push(`fetch ${f}`);
            if (/https?:\/\/[a-z0-9.-]+/i.test(src)) findings.push(`url ${f}`);
            if (/\b(video|youtube|vimeo|ffmpeg|webrtc)\b/i.test(src)) findings.push(`video ${f}`);
        }
        expect(findings).toEqual([]);
    });
});
