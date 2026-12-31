/**
 * Named module seats (Inflect Business P12.1c; owner decision 2026-12-19: "a
 * named seat per person per module") against the real database.
 *
 *   - Where the organization buys a finite number of CRM seats, a member
 *     without one keeps GRC and Audit and not CRM: no CRM key, and every CRM
 *     path refused as a 403 `MODULE_SEAT_REQUIRED`, for their key too.
 *   - An organization admin gives and takes back seats, never past the count,
 *     never to a non-member; a crowd asking for the last seat leaves one. The
 *     people offered a seat (P12.3a2) are exactly those an assignment takes.
 *   - An invitation reserves a seat in its own transaction (as `app_user`),
 *     redemption claims it, revoking or replacing the invitation releases it.
 *   - A seat outlives nothing: a holder who leaves every workspace of the
 *     organization frees it at the next count, while a holder of ANOTHER
 *     workspace of the organization keeps it even when the count runs under
 *     one workspace's row policies.
 *   - A count lowered below the seats in use takes the module from the latest
 *     seats first; raising it gives it back.
 *   - Unlimited seats, a read-only module and a self-hosted deployment with no
 *     subscription need no seat.
 */
import { randomUUID } from 'crypto';
import { NextRequest } from 'next/server';
import { PrismaClient, Role, type OrgRole } from '@prisma/client';

import { prismaTestClient } from '../helpers/db';
import { inviteTokenOf } from '../helpers/invite-link';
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
import { MODULE_SEAT_REQUIRED, readModuleAccess } from '@/lib/server/module-grants.server';
import { runInTenantContext } from '@/lib/db-context';
import type { OrgContext, RequestContext } from '@/app-layer/types';
import { recordModuleBillingEvent, type ModuleBillingEventInput } from '@/app-layer/usecases/module-subscriptions';
import {
    MODULE_SEATS_EXHAUSTED,
    MODULE_SEAT_HOLDER_NOT_MEMBER,
    MODULE_SEAT_NOT_OFFERED,
    assignModuleSeat,
    listModuleSeatCandidates,
    listOrganizationModuleSeats,
    releaseModuleSeat,
} from '@/app-layer/usecases/module-seats';
import { createInviteToken, redeemInvite, revokeInvite } from '@/app-layer/usecases/tenant-invites';
import * as accountsRoute from '@/app/api/t/[tenantSlug]/crm/accounts/route';

let mockBillingMode: 'SAAS' | 'SELFHOSTED' = 'SAAS';
jest.mock('@/lib/billing/billing-mode', () => ({ getBillingMode: () => mockBillingMode }));

/** What the modules are told of a seat, as it is announced: `module workspace person`. A seat's change does not wait for it, so the tests do. */
const mockTelling: Promise<string[]>[] = [];
jest.mock('@/lib/modules/access-changes', () => ({
    ...jest.requireActual('@/lib/modules/access-changes'),
    announceSeatChange: async (moduleId: string, userId: string, workspaces: () => Promise<readonly string[]>) =>
        void mockTelling.push(workspaces().then((ids) => ids.map((tenantId) => `${moduleId} ${tenantId} ${userId}`))),
}));

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);

const SUITE = randomUUID().slice(0, 8);
/** The organization under test: two workspaces. */
const A = `seat-a-${SUITE}`;
const B = `seat-b-${SUITE}`;
/** Another organization's workspace. */
const OTHER = `seat-x-${SUITE}`;
const TENANTS = [A, B, OTHER];
const ORG = `org-seat-${SUITE}`;
const OTHER_ORG = `org-seat-x-${SUITE}`;

const saved = process.env.MODULE_PREVIEW_CRM_TENANTS;
const orgIds: Record<string, string> = {};
const users: Record<string, string> = {};
const userIds: string[] = [];

const T0 = Date.now() - 10 * 86_400_000;
let tick = 0;
/** Each billing event a minute after the last, all in the past. */
const next = () => new Date(T0 + ++tick * 60_000);

const send = (e: Omit<ModuleBillingEventInput, 'organizationSlug' | 'provider' | 'providerEventId' | 'occurredAt'>) =>
    recordModuleBillingEvent({
        organizationSlug: ORG,
        provider: 'SANDBOX',
        providerEventId: `evt-${SUITE}-${randomUUID().slice(0, 8)}`,
        occurredAt: next(),
        ...e,
    });

const addr = (name: string) => `${name}-${SUITE}@example.test`;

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

const workspace = (tenantId: string) =>
    prisma.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { id: true, slug: true, organizationId: true } });

/** What `name` holds of the modules in workspace `tenantId`. */
const accessOf = async (name: string, tenantId = A) => readModuleAccess(await workspace(tenantId), { userId: users[name] });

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

const orgCtx = (orgRole: OrgRole, userId = users.orgAdmin): OrgContext => ({
    requestId: `req-${SUITE}`,
    userId,
    organizationId: orgIds[ORG],
    orgSlug: ORG,
    orgRole,
    permissions: getOrgPermissions(orgRole),
});

const liveSeats = () =>
    prisma.organizationModuleSeat.findMany({
        where: { organizationId: orgIds[ORG], module: 'CRM', state: { in: ['RESERVED', 'CLAIMED'] } },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
const seatOf = (name: string) =>
    prisma.organizationModuleSeat.findFirst({
        where: { organizationId: orgIds[ORG], module: 'CRM', userId: users[name] },
        orderBy: { createdAt: 'desc' },
    });

/** Release every live CRM seat, as the organization's admin. */
async function releaseAll(): Promise<void> {
    for (const s of await liveSeats()) await releaseModuleSeat(orgCtx('ORG_ADMIN'), { seatId: s.id });
}

type Handler = (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;

beforeAll(async () => {
    process.env.MODULE_PREVIEW_CRM_TENANTS = TENANTS.join(',');
    for (const slug of [ORG, OTHER_ORG]) {
        orgIds[slug] = (await prisma.organization.create({ data: { name: slug, slug } })).id;
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgIds[slug], module: 'CRM' } });
    }
    await prisma.tenant.create({ data: { id: A, name: A, slug: A, organizationId: orgIds[ORG] } });
    await prisma.tenant.create({ data: { id: B, name: B, slug: B, organizationId: orgIds[ORG] } });
    await prisma.tenant.create({ data: { id: OTHER, name: OTHER, slug: OTHER, organizationId: orgIds[OTHER_ORG] } });
    await member('owner', A, Role.OWNER);
    await member('owner', B, Role.OWNER);
    await member('xowner', OTHER, Role.OWNER);
    for (const name of ['ann', 'bob', 'cat', 'dan']) await member(name, A);
    await member('eve', B);
    await member('auditor', A, Role.EXTERNAL_AUDITOR);
    await makeUser('orgAdmin');
    await makeUser('stranger');
    // CRM bought with two named seats.
    expect(await send({ offer: 'CRM', kind: 'ACTIVATED', seats: 2 })).toMatchObject({ outcome: 'APPLIED' });
});

afterAll(async () => {
    if (saved === undefined) delete process.env.MODULE_PREVIEW_CRM_TENANTS;
    else process.env.MODULE_PREVIEW_CRM_TENANTS = saved;
    const inTenants = { where: { tenantId: { in: TENANTS } } };
    await deleteAuditRowsForTenants(prisma, TENANTS);
    await prisma.tenantApiKey.deleteMany(inTenants);
    await prisma.tenantInvite.deleteMany(inTenants);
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

describe('a member without a seat', () => {
    it('keeps the workspace and GRC, and holds no CRM key, page or path, for their key too', async () => {
        // The workspace holds CRM in full; the person holds no seat of it.
        expect(await readModuleAccess(await workspace(A))).toEqual({ full: ['CRM'], readOnly: [] });
        expect(await accessOf('ann')).toEqual({ full: [], readOnly: [], unseated: ['CRM'] });

        const ctx = await ctxOf('ann');
        expect(ctx.heldModules ?? []).toEqual([]);
        expect(Object.entries(ctx.appPermissions.crm).filter(([, on]) => on)).toEqual([]);
        expect(ctx.appPermissions.controls.view).toBe(true);

        // Their own key, through a real CRM route: refused before any handler.
        const { plaintext, keyHash, keyPrefix } = generateApiKey();
        await prisma.tenantApiKey.create({
            data: { tenantId: A, name: `seat-${SUITE}`, keyPrefix, keyHash, scopes: ['*'], createdById: users.ann },
        });
        const req = new NextRequest(`http://localhost/api/t/${A}/crm/accounts`, {
            method: 'GET',
            headers: new Headers({ authorization: `Bearer ${plaintext}` }),
        });
        const res = await (accountsRoute.GET as unknown as Handler)(req, { params: Promise.resolve({ tenantSlug: A }) });
        expect(res.status).toBe(403);
        expect(((await res.json()) as { error?: { details?: { reason?: string } } }).error?.details?.reason).toBe(
            MODULE_SEAT_REQUIRED,
        );
    });
});

describe('the people who may be given a seat', () => {
    afterAll(releaseAll);

    it('are the active members of its workspaces in a role that reaches modules, without a seat yet', async () => {
        await assignModuleSeat(orgCtx('ORG_ADMIN'), { module: 'CRM', userId: users.ann });
        const answer = await listModuleSeatCandidates(orgCtx('ORG_ADMIN'), { module: 'CRM' });
        expect(answer).toMatchObject({ module: 'CRM', truncated: false });
        // ann holds a seat; the external auditor is confined; xowner is another
        // organization's; the organization admin and the stranger are members of
        // no workspace. owner, a member of both workspaces, is listed once.
        expect(answer.candidates.map((c) => c.userId).sort()).toEqual(
            [users.owner, users.bob, users.cat, users.dan, users.eve].sort(),
        );
        expect(answer.candidates.find((c) => c.userId === users.bob)).toEqual({
            userId: users.bob,
            name: 'bob',
            email: addr('bob'),
        });
        // Sorted by what the picker shows.
        const shown = answer.candidates.map((c) => c.name ?? c.email ?? c.userId);
        expect(shown).toEqual([...shown].sort((a, b) => a.localeCompare(b)));

        // Each person listed is one an assignment takes.
        await assignModuleSeat(orgCtx('ORG_ADMIN'), { module: 'CRM', userId: answer.candidates[0].userId });
        await releaseAll();

        // A deactivated member is not offered.
        await prisma.tenantMembership.update({
            where: { tenantId_userId: { tenantId: A, userId: users.cat } },
            data: { status: 'DEACTIVATED', deactivatedAt: new Date() },
        });
        try {
            const after = await listModuleSeatCandidates(orgCtx('ORG_OWNER'), { module: 'CRM' });
            expect(after.candidates.map((c) => c.userId)).not.toContain(users.cat);
            expect(after.candidates.map((c) => c.userId)).toContain(users.ann);
        } finally {
            await prisma.tenantMembership.update({
                where: { tenantId_userId: { tenantId: A, userId: users.cat } },
                data: { status: 'ACTIVE', deactivatedAt: null },
            });
        }

        // PM is not sold by the seat, and a reader of the organization lists nobody.
        await expect(listModuleSeatCandidates(orgCtx('ORG_ADMIN'), { module: 'PM' })).rejects.toMatchObject({
            details: { reason: MODULE_SEAT_NOT_OFFERED },
        });
        await expect(listModuleSeatCandidates(orgCtx('ORG_READER'), { module: 'CRM' })).rejects.toMatchObject({
            status: 403,
        });
    });
});

describe('the organization admin gives and takes back seats', () => {
    afterAll(releaseAll);

    it('gives one to a member, once, audited by id; refuses a non-member, a reader and a third seat', async () => {
        const given = await assignModuleSeat(orgCtx('ORG_ADMIN'), { module: 'CRM', userId: users.ann });
        expect(given).toMatchObject({ module: 'CRM', userId: users.ann, state: 'CLAIMED', changed: true });
        expect(await assignModuleSeat(orgCtx('ORG_ADMIN'), { module: 'CRM', userId: users.ann })).toMatchObject({
            seatId: given.seatId,
            changed: false,
        });
        expect(await accessOf('ann')).toEqual({ full: ['CRM'], readOnly: [], unseated: [] });
        expect((await ctxOf('ann')).heldModules).toEqual(['CRM']);

        const rows = await prisma.orgAuditLog.findMany({
            where: {
                organizationId: orgIds[ORG],
                action: 'ORG_MODULE_SEAT_CHANGED',
                detailsJson: { path: ['seatId'], equals: given.seatId },
            },
        });
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ targetUserId: users.ann, actorUserId: users.orgAdmin });
        expect(rows[0].detailsJson).toEqual({ act: 'ASSIGNED', seatId: given.seatId, module: 'CRM' });

        // A person who is no member of the organization, and a confined role, get none.
        for (const who of ['stranger', 'auditor']) {
            await expect(assignModuleSeat(orgCtx('ORG_ADMIN'), { module: 'CRM', userId: users[who] })).rejects.toMatchObject({
                status: 409,
                details: { reason: MODULE_SEAT_HOLDER_NOT_MEMBER },
            });
        }
        // PM is not sold by the seat.
        await expect(assignModuleSeat(orgCtx('ORG_ADMIN'), { module: 'PM', userId: users.bob })).rejects.toMatchObject({
            details: { reason: MODULE_SEAT_NOT_OFFERED },
        });
        // A reader of the organization manages none.
        await expect(assignModuleSeat(orgCtx('ORG_READER'), { module: 'CRM', userId: users.bob })).rejects.toMatchObject({
            status: 403,
        });
        await expect(listOrganizationModuleSeats(orgCtx('ORG_READER'))).rejects.toMatchObject({ status: 403 });

        // A member of the OTHER workspace of the organization takes the second seat.
        await assignModuleSeat(orgCtx('ORG_ADMIN'), { module: 'CRM', userId: users.eve });
        expect(await accessOf('eve', B)).toMatchObject({ full: ['CRM'] });
        await expect(assignModuleSeat(orgCtx('ORG_ADMIN'), { module: 'CRM', userId: users.bob })).rejects.toMatchObject({
            status: 409,
            details: { reason: MODULE_SEATS_EXHAUSTED, module: 'CRM', seats: 2 },
        });

        const list = await listOrganizationModuleSeats(orgCtx('ORG_OWNER'));
        expect(list.modules.find((m) => m.module === 'CRM')).toMatchObject({ seats: 2, claimed: 2, reserved: 0 });
        expect(list.seats.map((s) => s.holder?.userId).sort()).toEqual([users.ann, users.eve].sort());

        // Taking it back takes the module, and only once.
        const released = await releaseModuleSeat(orgCtx('ORG_ADMIN'), { seatId: given.seatId });
        expect(released).toMatchObject({ state: 'RELEASED', changed: true });
        expect(await releaseModuleSeat(orgCtx('ORG_ADMIN'), { seatId: given.seatId })).toMatchObject({ changed: false });
        expect(await accessOf('ann')).toMatchObject({ full: [], unseated: ['CRM'] });
        expect((await prisma.organizationModuleSeat.findUniqueOrThrow({ where: { id: given.seatId } })).releaseCode).toBe(
            'RELEASED_BY_ADMIN',
        );
    });

    it('tells the module whose seat it is of each change, in every workspace that holds it and where the person is in, and nothing else', async () => {
        const zoe = await member('zoe', A);
        await prisma.tenantMembership.create({ data: { tenantId: B, userId: zoe, role: Role.EDITOR } });
        await prisma.tenantMembership.create({ data: { tenantId: OTHER, userId: zoe, role: Role.EDITOR } });
        const both = [`CRM ${A} ${zoe}`, `CRM ${B} ${zoe}`].sort();
        const toldBy = async (act: () => Promise<{ readonly seatId: string }>) => {
            mockTelling.length = 0;
            const { seatId } = await act();
            return { seatId, told: (await Promise.all(mockTelling)).flat().sort() };
        };
        const given = await toldBy(() => assignModuleSeat(orgCtx('ORG_ADMIN'), { module: 'CRM', userId: zoe }));
        expect(given.told).toEqual(both);
        expect((await toldBy(() => assignModuleSeat(orgCtx('ORG_ADMIN'), { module: 'CRM', userId: zoe }))).told).toEqual([]);

        // A workspace that has switched the module off holds nothing of it open.
        await prisma.tenantModuleOptOut.create({ data: { tenantId: B, module: 'CRM' } });
        try {
            expect((await toldBy(() => releaseModuleSeat(orgCtx('ORG_ADMIN'), given))).told).toEqual([`CRM ${A} ${zoe}`]);
        } finally {
            await prisma.tenantModuleOptOut.deleteMany({ where: { tenantId: B, module: 'CRM' } });
        }
        expect((await toldBy(() => releaseModuleSeat(orgCtx('ORG_ADMIN'), given))).told).toEqual([]);
    });

    it('reads nothing for a module that listens to no such change', async () => {
        const { announceSeatChange } = jest.requireActual<typeof import('@/lib/modules/access-changes')>('@/lib/modules/access-changes');
        const workspaces = jest.fn(async () => [A]);
        await announceSeatChange('CRM', users.ann, workspaces);
        expect(workspaces).not.toHaveBeenCalled();
    });

    it('a crowd asking for the last seat leaves exactly one, round after round', async () => {
        // eve holds one of two. Eight members ask for the last at once; the
        // winner gives it back and they ask again, three rounds. Without the
        // seat lock two of them take it in some round.
        const crowd = await Promise.all(Array.from({ length: 8 }, (_, i) => member(`racer${i}`, A)));
        for (let round = 0; round < 3; round += 1) {
            const results = await Promise.allSettled(
                crowd.map((userId) => assignModuleSeat(orgCtx('ORG_ADMIN'), { module: 'CRM', userId })),
            );
            const won = results.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
            expect(won).toHaveLength(1);
            for (const r of results) {
                if (r.status === 'rejected') {
                    expect(r.reason).toMatchObject({ status: 409, details: { reason: MODULE_SEATS_EXHAUSTED } });
                }
            }
            expect(await liveSeats()).toHaveLength(2);
            await releaseModuleSeat(orgCtx('ORG_ADMIN'), { seatId: won[0].seatId });
        }
    });

    it('a released seat never moves again', async () => {
        const seat = await prisma.organizationModuleSeat.findFirstOrThrow({
            where: { organizationId: orgIds[ORG], state: 'RELEASED' },
        });
        await expect(
            prisma.organizationModuleSeat.update({ where: { id: seat.id }, data: { state: 'CLAIMED' } }),
        ).rejects.toThrow();
    });
});

describe('an invitation reserves, redemption claims, revoking releases', () => {
    afterAll(releaseAll);

    it('counts reservations, refuses past the count, and hands the seat to the person who redeems', async () => {
        const owner = await ctxOf('owner');
        // eve holds one seat (still a member of B): the invitation takes the other.
        await assignModuleSeat(orgCtx('ORG_ADMIN'), { module: 'CRM', userId: users.eve });
        const { invite, url } = await createInviteToken(owner, { email: addr('fay'), role: Role.EDITOR, seatModules: ['CRM'] });
        expect(await liveSeats()).toEqual(
            expect.arrayContaining([
                expect.objectContaining({ state: 'RESERVED', inviteId: invite.id, userId: null, reservedUntil: invite.expiresAt }),
            ]),
        );
        const invited = await prisma.auditLog.findFirstOrThrow({
            where: { tenantId: A, action: 'MEMBER_INVITED', entityId: invite.id },
        });
        expect((invited.detailsJson as { after?: { seatModules?: string[] } }).after?.seatModules).toEqual(['CRM']);

        // The reservation counts: neither a third invitation nor an assignment gets past it.
        await expect(
            createInviteToken(owner, { email: addr('gus'), role: Role.EDITOR, seatModules: ['CRM'] }),
        ).rejects.toMatchObject({ status: 409, details: { reason: MODULE_SEATS_EXHAUSTED } });
        expect(await prisma.tenantInvite.findFirst({ where: { tenantId: A, email: addr('gus') } })).toBeNull();
        await expect(assignModuleSeat(orgCtx('ORG_ADMIN'), { module: 'CRM', userId: users.bob })).rejects.toMatchObject({
            details: { reason: MODULE_SEATS_EXHAUSTED },
        });
        // PM is not sold by the seat: the invitation is refused, not sent without it.
        await expect(
            createInviteToken(owner, { email: addr('hal'), role: Role.EDITOR, seatModules: ['PM'] }),
        ).rejects.toMatchObject({ details: { reason: MODULE_SEAT_NOT_OFFERED } });

        // eve's seat was counted under workspace A's row policies, and stands.
        expect(await seatOf('eve')).toMatchObject({ state: 'CLAIMED' });

        // Redeemed: the seat is fay's, and the acceptance says so.
        const fay = await makeUser('fay');
        await redeemInvite({ token: inviteTokenOf(url), userId: fay, userEmail: addr('fay') });
        expect(await seatOf('fay')).toMatchObject({ state: 'CLAIMED', inviteId: invite.id });
        expect(await accessOf('fay')).toMatchObject({ full: ['CRM'] });
        const accepted = await prisma.auditLog.findFirstOrThrow({
            where: { tenantId: A, action: 'MEMBER_INVITE_ACCEPTED', userId: fay },
        });
        expect((accepted.detailsJson as { after?: { seatsClaimed?: string[] } }).after?.seatsClaimed).toEqual(['CRM']);
    });

    it('revoking an invitation, or inviting the address again, releases its reservation', async () => {
        await releaseAll();
        const owner = await ctxOf('owner');
        const first = await createInviteToken(owner, { email: addr('ivy'), role: Role.EDITOR, seatModules: ['CRM'] });
        // A new invitation to the same address replaces the reservation: still one live seat.
        const second = await createInviteToken(owner, { email: addr('ivy'), role: Role.READER, seatModules: ['CRM'] });
        expect(second.invite.id).toBe(first.invite.id);
        const forIvy = await prisma.organizationModuleSeat.findMany({
            where: { inviteId: first.invite.id },
            orderBy: { createdAt: 'asc' },
        });
        expect(forIvy.map((s) => [s.state, s.releaseCode])).toEqual([
            ['RELEASED', 'INVITE_REPLACED'],
            ['RESERVED', null],
        ]);

        await revokeInvite(owner, { inviteId: second.invite.id });
        expect(await liveSeats()).toEqual([]);
        expect(
            (await prisma.organizationModuleSeat.findMany({ where: { inviteId: first.invite.id }, orderBy: { createdAt: 'asc' } })).map(
                (s) => s.releaseCode,
            ),
        ).toEqual(['INVITE_REPLACED', 'INVITE_REVOKED']);

        // An invitation that asks for no seat reserves none.
        await createInviteToken(owner, { email: addr('jon'), role: Role.EDITOR });
        expect(await liveSeats()).toEqual([]);
    });

    it('a person who already holds a seat keeps it, and the reservation goes back', async () => {
        await assignModuleSeat(orgCtx('ORG_ADMIN'), { module: 'CRM', userId: users.dan });
        // dan, a member of A with a seat, is invited to B with a seat.
        const ownerB = await ctxOf('owner', B);
        const { invite, url } = await createInviteToken(ownerB, { email: addr('dan'), role: Role.EDITOR, seatModules: ['CRM'] });
        await redeemInvite({ token: inviteTokenOf(url), userId: users.dan, userEmail: addr('dan') });
        expect(await prisma.organizationModuleSeat.findMany({ where: { inviteId: invite.id } })).toEqual([
            expect.objectContaining({ state: 'RELEASED', releaseCode: 'ALREADY_SEATED' }),
        ]);
        expect(await liveSeats()).toEqual([expect.objectContaining({ userId: users.dan, state: 'CLAIMED' })]);
    });
});

describe('a seat follows its holder', () => {
    afterAll(releaseAll);

    it('a holder who leaves every workspace of the organization frees it at the next count', async () => {
        await assignModuleSeat(orgCtx('ORG_ADMIN'), { module: 'CRM', userId: users.ann });
        await assignModuleSeat(orgCtx('ORG_ADMIN'), { module: 'CRM', userId: users.eve });
        await prisma.tenantMembership.update({
            where: { tenantId_userId: { tenantId: A, userId: users.ann } },
            data: { status: 'DEACTIVATED', deactivatedAt: new Date() },
        });
        // The next count releases ann's seat, so bob gets it.
        await assignModuleSeat(orgCtx('ORG_ADMIN'), { module: 'CRM', userId: users.bob });
        expect(await seatOf('ann')).toMatchObject({ state: 'RELEASED', releaseCode: 'HOLDER_LEFT' });
        expect(await seatOf('eve')).toMatchObject({ state: 'CLAIMED' });
        await prisma.tenantMembership.update({
            where: { tenantId_userId: { tenantId: A, userId: users.ann } },
            data: { status: 'ACTIVE', deactivatedAt: null },
        });
    });

    it('the count, asked under another organization’s workspace, refuses', async () => {
        const stranger = makeRequestContext('OWNER', { tenantId: OTHER, userId: users.xowner });
        await expect(
            runInTenantContext(stranger, (db) =>
                db.$queryRaw`SELECT organization_module_seat_count(${orgIds[ORG]}, ${'CRM'}) AS live`,
            ),
        ).rejects.toThrow(/MODULE_SEAT_NOT_THIS_ORGANIZATION/);
    });
});

describe('a count lowered below the seats in use', () => {
    afterAll(releaseAll);

    it('takes the module from the latest seat first, and gives it back when raised', async () => {
        await releaseAll();
        await assignModuleSeat(orgCtx('ORG_ADMIN'), { module: 'CRM', userId: users.ann });
        await assignModuleSeat(orgCtx('ORG_ADMIN'), { module: 'CRM', userId: users.bob });
        expect(await send({ offer: 'CRM', kind: 'SEATS_CHANGED', seats: 1 })).toMatchObject({ outcome: 'APPLIED' });
        expect(await accessOf('ann')).toMatchObject({ full: ['CRM'] });
        expect(await accessOf('bob')).toMatchObject({ full: [], unseated: ['CRM'] });
        // Nothing was released: the seats stand, the count decides.
        expect(await liveSeats()).toHaveLength(2);
        // ann leaves: bob's seat ranks within the count again.
        await prisma.tenantMembership.update({
            where: { tenantId_userId: { tenantId: A, userId: users.ann } },
            data: { status: 'DEACTIVATED', deactivatedAt: new Date() },
        });
        expect(await accessOf('bob')).toMatchObject({ full: ['CRM'] });
        await prisma.tenantMembership.update({
            where: { tenantId_userId: { tenantId: A, userId: users.ann } },
            data: { status: 'ACTIVE', deactivatedAt: null },
        });
        expect(await send({ offer: 'CRM', kind: 'SEATS_CHANGED', seats: 2 })).toMatchObject({ outcome: 'APPLIED' });
        expect(await accessOf('bob')).toMatchObject({ full: ['CRM'] });
    });
});

describe('no seat is needed', () => {
    it('with unlimited seats, read-only, or self-hosted with no subscription', async () => {
        await releaseAll();
        // Unlimited: a seatless member holds CRM in full.
        expect(await send({ offer: 'CRM', kind: 'SEATS_CHANGED', seats: null })).toMatchObject({ outcome: 'APPLIED' });
        expect(await accessOf('cat')).toEqual({ full: ['CRM'], readOnly: [], unseated: [] });
        // Seats may still be given, and count when seats are counted again.
        await assignModuleSeat(orgCtx('ORG_ADMIN'), { module: 'CRM', userId: users.cat });

        // Suspended: read-only, and nobody needs a seat to read.
        expect(await send({ offer: 'CRM', kind: 'SUSPENDED' })).toMatchObject({ outcome: 'APPLIED' });
        expect(await accessOf('dan')).toEqual({ full: [], readOnly: ['CRM'], unseated: [] });

        // Self-hosted with no subscription row (the other organization): full, no seat.
        mockBillingMode = 'SELFHOSTED';
        try {
            const x = await readModuleAccess(await workspace(OTHER), { userId: users.xowner });
            expect(x).toEqual({ full: ['CRM'], readOnly: [], unseated: [] });
        } finally {
            mockBillingMode = 'SAAS';
        }
    });
});
