/**
 * #6044 (auditor step 15) — inviting an External auditor, against a real
 * database:
 *
 *   - the invitation and its grant are written in one transaction;
 *   - redemption makes an EXTERNAL_AUDITOR membership and moves the grant onto
 *     it, which the authority resolver then reads;
 *   - a person who is already an ACTIVE member is refused, at invitation and
 *     at redemption;
 *   - a change replaces the areas, scope and expiry; revoking stamps the grant
 *     and leaves the membership ACTIVE (owner decision 2026-12-03), after
 *     which the grant is final;
 *   - a pending invitation's revocation revokes the invitation too;
 *   - the template is upserted, and every change writes an audit row with no
 *     address in it.
 */
import { MembershipStatus, PrismaClient, Role } from '@prisma/client';
import { randomUUID } from 'crypto';
import { DB_AVAILABLE } from './db-helper';
import { prismaTestClient } from '../helpers/db';
import { inviteTokenOf } from '../helpers/invite-link';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { resolveExternalAuditAuthority } from '@/lib/external-audit/authority';
import { createInviteToken, redeemInvite } from '@/app-layer/usecases/tenant-invites';
import {
    inviteExternalAuditor,
    listExternalAuditors,
    revokeExternalAuditorGrant,
    setExternalAuditorGrantTemplate,
    updateExternalAuditorGrant,
} from '@/app-layer/usecases/external-auditors';
import type { RequestContext } from '@/app-layer/types';
import type { ExternalAuditorGrantInput } from '@/app-layer/schemas/external-auditor.schemas';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();

const TAG = `xai-${randomUUID().slice(0, 8)}`;
const A = `t-${TAG}-a`;
const DAY = 24 * 3600 * 1000;
let admin: RequestContext;
let cycleId: string;

const grant = (over: Partial<ExternalAuditorGrantInput> = {}): ExternalAuditorGrantInput => ({
    areas: [
        { area: 'CONTROLS', canView: true, canDownload: false },
        { area: 'EVIDENCE', canView: true, canDownload: true },
    ],
    scopeMode: 'WORKSPACE',
    cycleIds: [],
    expiresAt: new Date(Date.now() + 30 * DAY),
    ...over,
});

async function userFor(name: string) {
    const email = `${TAG}-${name}@example.test`;
    const u = await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name } });
    return { id: u.id, email };
}

async function auditActions(): Promise<{ action: string; detailsJson: unknown; details: string | null }[]> {
    return prisma.auditLog.findMany({
        where: { tenantId: A },
        select: { action: true, detailsJson: true, details: true },
        orderBy: { createdAt: 'asc' },
    });
}

describeFn('External auditor invitations (real DB)', () => {
    beforeAll(async () => {
        await prisma.tenant.create({ data: { id: A, name: A, slug: `${TAG}-a` } });
        const owner = await userFor('owner');
        await prisma.tenantMembership.create({
            data: { tenantId: A, userId: owner.id, role: Role.ADMIN, status: MembershipStatus.ACTIVE },
        });
        const cycle = await prisma.auditCycle.create({
            data: { tenantId: A, frameworkKey: `${TAG}-fw`, frameworkVersion: '1', name: 'FY26', createdByUserId: owner.id },
        });
        cycleId = cycle.id;
        admin = makeRequestContext('ADMIN', { tenantId: A, userId: owner.id, tenantSlug: `${TAG}-a` });
    }, 60_000);

    afterAll(async () => {
        const w = { where: { tenantId: A } };
        await prisma.externalAuditorGrant.deleteMany(w);
        await prisma.externalAuditorGrantTemplate.deleteMany(w);
        await prisma.tenantInvite.deleteMany(w);
        await prisma.auditCycle.deleteMany(w);
        await prisma.tenantMembership.deleteMany(w);
        await deleteAuditRowsForTenants(prisma, [A]);
        await prisma.user.deleteMany({ where: { email: { startsWith: TAG } } });
        await prisma.tenant.deleteMany({ where: { id: A } });
        await prisma.$disconnect();
    }, 60_000);

    it('writes the invitation and its grant together; redemption moves the grant to the membership', async () => {
        const person = await userFor('auditor1');
        const { invite, url, grantId } = await inviteExternalAuditor(admin, {
            email: person.email,
            grant: grant({ scopeMode: 'CYCLES', cycleIds: [cycleId] }),
        });
        expect(invite.role).toBe('EXTERNAL_AUDITOR');
        const onInvite = await prisma.externalAuditorGrant.findUniqueOrThrow({
            where: { id: grantId },
            select: { inviteId: true, membershipId: true, scopeMode: true, areas: true, cycles: true },
        });
        expect(onInvite).toMatchObject({ inviteId: invite.id, membershipId: null, scopeMode: 'CYCLES' });
        expect(onInvite.areas.map((a) => [a.area, a.canDownload]).sort()).toEqual([
            ['CONTROLS', false],
            ['EVIDENCE', true],
        ]);
        expect(onInvite.cycles.map((c) => c.auditCycleId)).toEqual([cycleId]);

        const result = await redeemInvite({ token: inviteTokenOf(url), userId: person.id, userEmail: person.email });
        expect(result.role).toBe('EXTERNAL_AUDITOR');

        const membership = await prisma.tenantMembership.findUniqueOrThrow({
            where: { tenantId_userId: { tenantId: A, userId: person.id } },
            select: { id: true, role: true, status: true },
        });
        expect(membership).toMatchObject({ role: 'EXTERNAL_AUDITOR', status: 'ACTIVE' });
        const moved = await prisma.externalAuditorGrant.findUniqueOrThrow({
            where: { id: grantId },
            select: { inviteId: true, membershipId: true },
        });
        expect(moved).toEqual({ inviteId: null, membershipId: membership.id });

        const authority = await resolveExternalAuditAuthority(prisma, {
            tenantId: A,
            membershipId: membership.id,
            now: new Date(),
        });
        expect(authority.grantId).toBe(grantId);
        const viewable = Object.entries(authority.areas)
            .filter(([, g]) => g.view)
            .map(([area]) => area)
            .sort();
        expect(viewable).toEqual(['CONTROLS', 'EVIDENCE']);
        expect(authority.areas.EVIDENCE.download).toBe(true);

        const view = await listExternalAuditors(admin);
        const row = view.auditors.find((r) => r.grantId === grantId);
        expect(row).toMatchObject({ state: 'ACTIVE', userId: person.id, cycles: [{ id: cycleId, name: 'FY26' }] });
    });

    it('refuses an ACTIVE member, at invitation and at redemption', async () => {
        const member = await userFor('member');
        await prisma.tenantMembership.create({
            data: { tenantId: A, userId: member.id, role: Role.EDITOR, status: MembershipStatus.ACTIVE },
        });
        await expect(inviteExternalAuditor(admin, { email: member.email, grant: grant() })).rejects.toMatchObject({
            status: 400,
        });

        // Invited while not yet a member, then made one by another path.
        const later = await userFor('later');
        const { url, grantId } = await inviteExternalAuditor(admin, { email: later.email, grant: grant() });
        await prisma.tenantMembership.create({
            data: { tenantId: A, userId: later.id, role: Role.READER, status: MembershipStatus.ACTIVE },
        });
        await expect(
            redeemInvite({ token: inviteTokenOf(url), userId: later.id, userEmail: later.email }),
        ).rejects.toMatchObject({ status: 409 });
        const kept = await prisma.tenantMembership.findUniqueOrThrow({
            where: { tenantId_userId: { tenantId: A, userId: later.id } },
            select: { role: true },
        });
        expect(kept.role).toBe('READER');
        const g = await prisma.externalAuditorGrant.findUniqueOrThrow({ where: { id: grantId }, select: { membershipId: true } });
        expect(g.membershipId).toBeNull();
    });

    it('a member invite never replaces a pending External auditor invitation, nor the reverse', async () => {
        const person = await userFor('pending');
        await inviteExternalAuditor(admin, { email: person.email, grant: grant() });
        await expect(createInviteToken(admin, { email: person.email, role: 'READER' })).rejects.toMatchObject({
            status: 409,
        });

        const other = await userFor('member-invite');
        await createInviteToken(admin, { email: other.email, role: 'READER' });
        await expect(inviteExternalAuditor(admin, { email: other.email, grant: grant() })).rejects.toMatchObject({
            status: 409,
        });
    });

    it('a change replaces the grant; revoking stamps it, keeps the membership, and is final', async () => {
        const person = await userFor('auditor2');
        const { url, grantId } = await inviteExternalAuditor(admin, { email: person.email, grant: grant() });
        await redeemInvite({ token: inviteTokenOf(url), userId: person.id, userEmail: person.email });

        const expiresAt = new Date(Date.now() + 60 * DAY);
        await updateExternalAuditorGrant(admin, grantId, {
            areas: [{ area: 'FINDINGS', canView: true, canDownload: false }],
            scopeMode: 'CYCLES',
            cycleIds: [cycleId],
            expiresAt,
        });
        const changed = await prisma.externalAuditorGrant.findUniqueOrThrow({
            where: { id: grantId },
            select: { scopeMode: true, expiresAt: true, areas: true, cycles: true },
        });
        expect(changed.scopeMode).toBe('CYCLES');
        expect(changed.expiresAt.toISOString()).toBe(expiresAt.toISOString());
        expect(changed.areas.map((a) => a.area)).toEqual(['FINDINGS']);
        expect(changed.cycles.map((c) => c.auditCycleId)).toEqual([cycleId]);

        await revokeExternalAuditorGrant(admin, grantId);
        const membership = await prisma.tenantMembership.findUniqueOrThrow({
            where: { tenantId_userId: { tenantId: A, userId: person.id } },
            select: { id: true, status: true, role: true },
        });
        expect(membership).toMatchObject({ status: 'ACTIVE', role: 'EXTERNAL_AUDITOR' });
        const authority = await resolveExternalAuditAuthority(prisma, {
            tenantId: A,
            membershipId: membership.id,
            now: new Date(),
        });
        expect(authority.grantId).toBeNull();

        await expect(revokeExternalAuditorGrant(admin, grantId)).rejects.toMatchObject({ status: 409 });
        await expect(updateExternalAuditorGrant(admin, grantId, grant())).rejects.toMatchObject({ status: 409 });
    });

    it('revoking a pending invitation’s grant revokes the invitation too', async () => {
        const person = await userFor('auditor3');
        const { invite, url, grantId } = await inviteExternalAuditor(admin, { email: person.email, grant: grant() });
        await revokeExternalAuditorGrant(admin, grantId);
        const inv = await prisma.tenantInvite.findUniqueOrThrow({ where: { id: invite.id }, select: { revokedAt: true } });
        expect(inv.revokedAt).not.toBeNull();
        await expect(
            redeemInvite({ token: inviteTokenOf(url), userId: person.id, userEmail: person.email }),
        ).rejects.toMatchObject({ status: 410 });
    });

    it('refuses an expiry in the past or more than a year out, and an unknown cycle', async () => {
        const person = await userFor('bounds');
        await expect(
            inviteExternalAuditor(admin, { email: person.email, grant: grant({ expiresAt: new Date(Date.now() - DAY) }) }),
        ).rejects.toMatchObject({ status: 400 });
        await expect(
            inviteExternalAuditor(admin, { email: person.email, grant: grant({ expiresAt: new Date(Date.now() + 400 * DAY) }) }),
        ).rejects.toMatchObject({ status: 400 });
        await expect(
            inviteExternalAuditor(admin, {
                email: person.email,
                grant: grant({ scopeMode: 'CYCLES', cycleIds: ['no-such-cycle'] }),
            }),
        ).rejects.toMatchObject({ status: 400 });
        expect(await prisma.tenantInvite.count({ where: { tenantId: A, email: person.email } })).toBe(0);
    });

    it('saves the template, and no audit row carries an address', async () => {
        const saved = await setExternalAuditorGrantTemplate(admin, {
            scopeMode: 'CYCLES',
            expiryDays: 45,
            areas: [{ area: 'AUDIT_PACKS', canView: true, canDownload: false }],
        });
        expect(saved).toMatchObject({ scopeMode: 'CYCLES', expiryDays: 45, saved: true });
        const view = await listExternalAuditors(admin);
        expect(view.template).toMatchObject({ scopeMode: 'CYCLES', expiryDays: 45 });

        const rows = await auditActions();
        const actions = new Set(rows.map((r) => r.action));
        for (const a of [
            'EXTERNAL_AUDITOR_GRANT_CREATED',
            'EXTERNAL_AUDITOR_GRANT_UPDATED',
            'EXTERNAL_AUDITOR_GRANT_REVOKED',
            'EXTERNAL_AUDITOR_TEMPLATE_UPDATED',
        ]) {
            expect(actions).toContain(a);
        }
        const updated = rows.find((r) => r.action === 'EXTERNAL_AUDITOR_GRANT_UPDATED');
        expect(updated?.detailsJson).toMatchObject({ before: expect.any(Object), after: expect.any(Object) });
        expect(JSON.stringify(rows)).not.toContain('@example.test');
    });
});
