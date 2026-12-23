/**
 * What only an OWNER may give a member ends with the membership.
 *
 * Restricted access, a line of defence and a role within a module are each
 * given to a membership by a person allowed to give them. When the membership
 * ends, by whichever writer, all three end with it, in the same transaction,
 * and the audit row says what they were. So when the person comes back, by an
 * invitation or through the directory, they hold what that act says and
 * nothing else, until somebody gives them the rest again.
 *
 * An auditor agent whose owner leaves is not independent any more, and that is
 * a finding whichever writer ended the membership.
 *
 * RUN: npx jest tests/integration/owner-grants-end-with-the-membership.test.ts
 */
import { randomUUID } from 'crypto';
import { readdirSync, readFileSync } from 'fs';
import * as path from 'path';
import type { LineOfDefence, OrgRole, PrismaClient, Role } from '@prisma/client';

import { DB_AVAILABLE } from './db-helper';
import { prismaTestClient } from '../helpers/db';
import { inviteTokenOf } from '../helpers/invite-link';
import { makeRequestContext } from '../helpers/make-context';
import {
    deleteAuditRowsForTenants,
    deleteAuditRowsForUsers,
    deleteOrgAuditRowsForOrganizations,
} from '../helpers/audit-cleanup';
import type { OrgContext, RequestContext } from '@/app-layer/types';
import { closeAccessReview, createAccessReview, submitDecision } from '@/app-layer/usecases/access-review';
import { assignStaffToClient, unassignStaffFromClient } from '@/app-layer/usecases/firm-client-team';
import { changeOrgMemberRole, removeOrgMember } from '@/app-layer/usecases/org-members';
import { deleteTenantUnderOrg } from '@/app-layer/usecases/org-tenants';
import {
    scimCreateUser,
    scimDeleteUser,
    scimPatchUser,
    scimPutUser,
} from '@/app-layer/usecases/scim-users';
import { deactivateTenantMember, removeTenantMember } from '@/app-layer/usecases/tenant-admin';
import { createInviteToken, redeemInvite } from '@/app-layer/usecases/tenant-invites';
import { getOrgPermissions } from '@/lib/permissions';
import type { ScimContext } from '@/lib/scim/auth';
import { hashForLookup } from '@/lib/security/encryption';

const prisma: PrismaClient = prismaTestClient();
const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(120_000);

const BASE = 'https://app.test';
const GIVEN = {
    restrictedAccess: ['erp.payroll_view', 'erp.bank_view'],
    lineOfDefence: 'SECOND' as LineOfDefence,
    moduleRoles: [{ module: 'PM', role: 'OWNER' }],
};
const NOTHING = { restrictedAccess: [], lineOfDefence: null, moduleRoles: [] };

describeFn('what an owner gave a member ends with the membership', () => {
    const run = randomUUID().slice(0, 8);
    const orgs: string[] = [];
    const tenants: string[] = [];
    const users: string[] = [];
    let seq = 0;

    async function makeOrg(edition: 'COMPLIANCE' | 'AUDIT' = 'COMPLIANCE') {
        const slug = `ends-o${++seq}-${run}`;
        const org = await prisma.organization.create({ data: { name: slug, slug, productEdition: edition } });
        orgs.push(org.id);
        return { id: org.id, slug, edition };
    }
    type Org = Awaited<ReturnType<typeof makeOrg>>;

    async function makeUser(label: string) {
        const email = `${label}-${++seq}-${run}@ends.test`;
        const { id } = await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: 'A Person' } });
        users.push(id);
        return { id, email };
    }

    /** A workspace with its owner and an ordinary admin. */
    async function workspace(org?: Org) {
        const home = org ?? (await makeOrg());
        const slug = `ends-t${++seq}-${run}`;
        const tenant = await prisma.tenant.create({ data: { name: slug, slug, organizationId: home.id } });
        tenants.push(tenant.id);
        const as = async (role: 'OWNER' | 'ADMIN'): Promise<RequestContext> => {
            const person = await makeUser(role.toLowerCase());
            await prisma.tenantMembership.create({ data: { tenantId: tenant.id, userId: person.id, role } });
            return makeRequestContext(role, { userId: person.id, tenantId: tenant.id, tenantSlug: slug });
        };
        const scim: ScimContext = { tenantId: tenant.id, tokenId: 'tok', tokenLabel: 'directory' };
        return { tenantId: tenant.id, slug, org: home, owner: await as('OWNER'), admin: await as('ADMIN'), scim };
    }

    /** Give a member all three. The rows a workspace's owner writes, written directly. */
    async function give(tenantId: string, userId: string) {
        await prisma.tenantMembership.update({
            where: { tenantId_userId: { tenantId, userId } },
            data: { restrictedAccess: GIVEN.restrictedAccess, lineOfDefence: GIVEN.lineOfDefence },
        });
        await prisma.tenantModuleRole.create({ data: { tenantId, userId, module: 'PM', role: 'OWNER' } });
    }

    async function member(
        tenantId: string,
        opts: { role?: Role; given?: boolean; status?: 'ACTIVE' | 'DEACTIVATED'; provisionedByOrgId?: string } = {},
    ) {
        const person = await makeUser('member');
        const row = await prisma.tenantMembership.create({
            data: {
                tenantId,
                userId: person.id,
                role: opts.role ?? 'EDITOR',
                status: opts.status ?? 'ACTIVE',
                provisionedByOrgId: opts.provisionedByOrgId ?? null,
            },
            select: { id: true },
        });
        if (opts.given !== false) await give(tenantId, person.id);
        return { ...person, membershipId: row.id };
    }

    async function standing(tenantId: string, userId: string) {
        const row = await prisma.tenantMembership.findUnique({
            where: { tenantId_userId: { tenantId, userId } },
            select: { restrictedAccess: true, lineOfDefence: true },
        });
        const moduleRoles = await prisma.tenantModuleRole.findMany({
            where: { tenantId, userId },
            select: { module: true, role: true },
        });
        return row && { ...row, moduleRoles };
    }
    const statusOf = async (tenantId: string, userId: string) =>
        prisma.tenantMembership.findUnique({
            where: { tenantId_userId: { tenantId, userId } },
            select: { status: true, role: true },
        });

    /** `detailsJson` of the newest row with this action. */
    async function recorded(tenantId: string, action: string) {
        const row = await prisma.auditLog.findFirstOrThrow({
            where: { tenantId, action },
            orderBy: [{ createdAt: 'desc' }],
            select: { detailsJson: true },
        });
        return row.detailsJson as Record<string, unknown>;
    }

    /** An ACTIVE auditor agent owned by this member, independent until now. */
    async function auditorOwnedBy(tenantId: string, userId: string) {
        const sys = await prisma.aiSystem.create({ data: { tenantId, name: `host ${++seq}`, ownerUserId: userId } });
        const agent = await prisma.registeredAgent.create({
            data: {
                tenantId,
                aiSystemId: sys.id,
                name: `auditor ${seq}`,
                autonomyLevel: 1,
                dataAccessScope: 'READ_TENANT_DATA',
                reversibility: 'REVERSIBLE',
                provenance: 'FIRST_PARTY',
                ownerUserId: userId,
                isAuditor: true,
                status: 'ACTIVE',
                riskTier: 'LOW',
                riskTierScoredAt: new Date(),
            },
            select: { id: true },
        });
        return agent.id;
    }
    const findings = (tenantId: string) =>
        prisma.finding.findMany({
            where: { tenantId, sourceKind: 'AUDITOR_INDEPENDENCE' },
            select: { sourceRef: true, status: true, severity: true },
        });
    const oneFindingFor = (agentId: string) => [{ sourceRef: agentId, status: 'OPEN', severity: 'HIGH' }];

    async function firmMember(org: Org, role: OrgRole) {
        const person = await makeUser('firm');
        await prisma.orgMembership.create({ data: { organizationId: org.id, userId: person.id, role } });
        const ctx: OrgContext = {
            requestId: `req-${run}`,
            userId: person.id,
            organizationId: org.id,
            orgSlug: org.slug,
            orgRole: role,
            permissions: getOrgPermissions(role),
            edition: org.edition,
        };
        return { ...person, ctx };
    }

    afterAll(async () => {
        const where = { tenantId: { in: tenants } };
        await prisma.finding.deleteMany({ where });
        await prisma.registeredAgent.deleteMany({ where });
        await prisma.aiSystem.deleteMany({ where });
        await prisma.accessReviewDecision.deleteMany({ where });
        await prisma.accessReview.deleteMany({ where });
        await prisma.evidence.deleteMany({ where });
        await prisma.fileRecord.deleteMany({ where });
        await prisma.task.deleteMany({ where });
        await prisma.tenantInvite.deleteMany({ where });
        await deleteAuditRowsForTenants(prisma, tenants);
        await deleteOrgAuditRowsForOrganizations(prisma, orgs);
        await prisma.$transaction(async (tx) => {
            await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
            await tx.$executeRawUnsafe(`DELETE FROM "TenantModuleRole" WHERE "tenantId" = ANY($1::text[])`, tenants);
            await tx.$executeRawUnsafe(`DELETE FROM "TenantMembership" WHERE "tenantId" = ANY($1::text[])`, tenants);
        });
        await prisma.tenant.deleteMany({ where: { id: { in: tenants } } });
        await prisma.organization.deleteMany({ where: { id: { in: orgs } } });
        await deleteAuditRowsForUsers(prisma, users);
        await prisma.user.deleteMany({ where: { id: { in: users } } });
        await prisma.$disconnect();
    });

    // ── The members page ─────────────────────────────────────────────────

    it('a member deactivated and invited back as a Reader holds what the invitation says', async () => {
        const w = await workspace();
        const person = await member(w.tenantId);

        await deactivateTenantMember(w.admin, { membershipId: person.membershipId });

        expect(await standing(w.tenantId, person.id)).toEqual(NOTHING);
        expect(await recorded(w.tenantId, 'MEMBER_DEACTIVATED')).toMatchObject({
            targetUserId: person.id,
            standingCleared: GIVEN,
        });

        const { url } = await createInviteToken(w.admin, { email: person.email, role: 'READER' });
        await redeemInvite({ token: inviteTokenOf(url), userId: person.id, userEmail: person.email });

        expect(await statusOf(w.tenantId, person.id)).toEqual({ status: 'ACTIVE', role: 'READER' });
        expect(await standing(w.tenantId, person.id)).toEqual(NOTHING);
        // It was cleared when they left, so the way back has nothing to report.
        expect(await recorded(w.tenantId, 'MEMBER_INVITE_ACCEPTED')).not.toHaveProperty('standingCleared');
    });

    it('a member removed is recorded with what went with the membership', async () => {
        const w = await workspace();
        const person = await member(w.tenantId);

        await removeTenantMember(w.admin, { membershipId: person.membershipId });

        expect(await standing(w.tenantId, person.id)).toBeNull();
        expect(await prisma.tenantModuleRole.count({ where: { tenantId: w.tenantId, userId: person.id } })).toBe(0);
        expect(await recorded(w.tenantId, 'MEMBER_REMOVED')).toMatchObject({
            targetUserId: person.id,
            standingCleared: GIVEN,
        });
    });

    it('a member who was given nothing is recorded as before', async () => {
        const w = await workspace();
        const left = await member(w.tenantId, { given: false });
        const gone = await member(w.tenantId, { given: false });

        await deactivateTenantMember(w.admin, { membershipId: left.membershipId });
        await removeTenantMember(w.admin, { membershipId: gone.membershipId });

        for (const action of ['MEMBER_DEACTIVATED', 'MEMBER_REMOVED']) {
            expect(await recorded(w.tenantId, action)).not.toHaveProperty('standingCleared');
        }
    });

    it('nobody else loses anything', async () => {
        const w = await workspace();
        const leaving = await member(w.tenantId);
        const staying = await member(w.tenantId);
        const other = await workspace();
        await prisma.tenantMembership.create({ data: { tenantId: other.tenantId, userId: leaving.id, role: 'EDITOR' } });
        await give(other.tenantId, leaving.id);

        await deactivateTenantMember(w.admin, { membershipId: leaving.membershipId });

        expect(await standing(w.tenantId, staying.id)).toEqual(GIVEN);
        expect(await standing(other.tenantId, leaving.id)).toEqual(GIVEN);
    });

    // ── The directory ────────────────────────────────────────────────────

    const PATCH_ACTIVE = (value: boolean) => [{ op: 'replace', path: 'active', value }];

    it.each([
        ['DELETE', (scim: ScimContext, p: { id: string }) => scimDeleteUser(scim, p.id)],
        ['PATCH', (scim: ScimContext, p: { id: string }) => scimPatchUser(scim, p.id, PATCH_ACTIVE(false), BASE)],
        [
            'PUT',
            (scim: ScimContext, p: { id: string; email: string }) =>
                scimPutUser(scim, p.id, { userName: p.email, active: false }, BASE),
        ],
    ] as const)('a member the directory deactivates with %s loses all three', async (_verb, deactivate) => {
        const w = await workspace();
        const person = await member(w.tenantId);

        await deactivate(w.scim, person);

        expect(await statusOf(w.tenantId, person.id)).toMatchObject({ status: 'DEACTIVATED' });
        expect(await standing(w.tenantId, person.id)).toEqual(NOTHING);
        expect(await recorded(w.tenantId, 'SCIM_USER_DEACTIVATED')).toMatchObject({
            targetUserId: person.id,
            standingCleared: GIVEN,
        });
    });

    it.each([
        ['POST', (scim: ScimContext, p: { email: string }) => scimCreateUser(scim, { userName: p.email }, BASE)],
        ['PATCH', (scim: ScimContext, p: { id: string }) => scimPatchUser(scim, p.id, PATCH_ACTIVE(true), BASE)],
        [
            'PUT',
            (scim: ScimContext, p: { id: string; email: string }) =>
                scimPutUser(scim, p.id, { userName: p.email, active: true }, BASE),
        ],
    ] as const)('a member the directory brings back with %s holds none of them', async (_verb, reactivate) => {
        const w = await workspace();
        // Still holding them: a membership that ended before the rule, or one
        // given something in the moment it ended.
        const person = await member(w.tenantId, { status: 'DEACTIVATED' });

        await reactivate(w.scim, person);

        expect(await statusOf(w.tenantId, person.id)).toMatchObject({ status: 'ACTIVE' });
        expect(await standing(w.tenantId, person.id)).toEqual(NOTHING);
        const rows = await prisma.auditLog.findMany({
            where: { tenantId: w.tenantId, action: { in: ['SCIM_USER_REACTIVATED', 'SCIM_USER_UPDATED'] } },
            select: { detailsJson: true },
        });
        expect(rows).toHaveLength(1);
        expect(rows[0].detailsJson).toMatchObject({ standingCleared: GIVEN });
    });

    it('a directory update that changes nothing about their membership takes nothing', async () => {
        const w = await workspace();
        const person = await member(w.tenantId);

        await scimPatchUser(w.scim, person.id, PATCH_ACTIVE(true), BASE);
        await scimPutUser(w.scim, person.id, { userName: person.email, active: true }, BASE);
        await scimCreateUser(w.scim, { userName: person.email }, BASE).catch(() => undefined);

        expect(await standing(w.tenantId, person.id)).toEqual(GIVEN);
    });

    it('an invitation back clears what an ended membership still held', async () => {
        const w = await workspace();
        const person = await member(w.tenantId, { status: 'DEACTIVATED' });

        const { url } = await createInviteToken(w.admin, { email: person.email, role: 'READER' });
        await redeemInvite({ token: inviteTokenOf(url), userId: person.id, userEmail: person.email });

        expect(await standing(w.tenantId, person.id)).toEqual(NOTHING);
        expect(await recorded(w.tenantId, 'MEMBER_INVITE_ACCEPTED')).toMatchObject({ standingCleared: GIVEN });
    });

    // ── An access review ─────────────────────────────────────────────────

    it('a member an access review revokes loses all three, one it keeps loses none', async () => {
        const w = await workspace();
        const revoked = await member(w.tenantId);
        const kept = await member(w.tenantId);
        const { accessReviewId } = await createAccessReview(w.owner, {
            name: `ends ${run}`,
            scope: 'CUSTOM',
            reviewerUserId: w.owner.userId,
            customMembershipIds: [revoked.membershipId, kept.membershipId],
        });
        const rows = await prisma.accessReviewDecision.findMany({
            where: { accessReviewId },
            select: { id: true, subjectUserId: true },
        });
        for (const row of rows) {
            await submitDecision(w.owner, row.id, { decision: row.subjectUserId === revoked.id ? 'REVOKE' : 'CONFIRM' });
        }

        await closeAccessReview(w.owner, accessReviewId);

        expect(await standing(w.tenantId, revoked.id)).toEqual(NOTHING);
        expect(await standing(w.tenantId, kept.id)).toEqual(GIVEN);
        const executed = await prisma.auditLog.findMany({
            where: { tenantId: w.tenantId, action: 'ACCESS_REVIEW_DECISION_EXECUTED' },
            select: { detailsJson: true },
        });
        const about = (userId: string) =>
            executed.map((r) => r.detailsJson as Record<string, unknown>).filter((d) => d.targetUserId === userId);
        expect(about(revoked.id)).toEqual([expect.objectContaining({ standingCleared: GIVEN })]);
        for (const row of about(kept.id)) expect(row).not.toHaveProperty('standingCleared');
    });

    // ── The organization ─────────────────────────────────────────────────

    it('a workspace removed from its organization is recorded with whose standing ended', async () => {
        const w = await workspace();
        const person = await member(w.tenantId);
        const boss = await firmMember(w.org, 'ORG_OWNER');

        await deleteTenantUnderOrg(boss.ctx, w.tenantId);

        expect(await standing(w.tenantId, person.id)).toEqual(NOTHING);
        expect(await recorded(w.tenantId, 'TENANT_REMOVED')).toMatchObject({
            standingCleared: [{ userId: person.id, ...GIVEN }],
        });
    });

    it.each([
        ['leaves the organization', (ctx: OrgContext, userId: string) => removeOrgMember(ctx, { userId })],
        [
            'becomes a reader of it',
            (ctx: OrgContext, userId: string) => changeOrgMemberRole(ctx, { userId, role: 'ORG_READER' }),
        ],
    ] as const)('an organization administrator who %s is recorded in each workspace', async (_how, act) => {
        const org = await makeOrg();
        const one = await workspace(org);
        const two = await workspace(org);
        const boss = await firmMember(org, 'ORG_OWNER');
        const leaver = await firmMember(org, 'ORG_ADMIN');
        for (const w of [one, two]) {
            await prisma.tenantMembership.create({
                data: { tenantId: w.tenantId, userId: leaver.id, role: 'ADMIN', provisionedByOrgId: org.id },
            });
        }
        await give(one.tenantId, leaver.id);
        const auditor = await auditorOwnedBy(one.tenantId, leaver.id);

        await act(boss.ctx, leaver.id);

        expect(await standing(one.tenantId, leaver.id)).toBeNull();
        expect(await recorded(one.tenantId, 'ORG_ADMIN_DEPROVISIONED')).toMatchObject({
            targetUserId: leaver.id,
            standingCleared: GIVEN,
        });
        expect(await recorded(two.tenantId, 'ORG_ADMIN_DEPROVISIONED')).not.toHaveProperty('standingCleared');
        expect(await findings(one.tenantId)).toEqual(oneFindingFor(auditor));
        expect(await findings(two.tenantId)).toEqual([]);
    });

    describe('an audit firm', () => {
        async function firm() {
            const org = await makeOrg('AUDIT');
            const partner = await firmMember(org, 'ORG_OWNER');
            const client = await workspace(org);
            await prisma.tenantMembership.create({
                data: { tenantId: client.tenantId, userId: partner.id, role: 'ADMIN', provisionedByOrgId: org.id },
            });
            return { org, partner, client };
        }
        async function staffOn(f: Awaited<ReturnType<typeof firm>>) {
            const staff = await firmMember(f.org, 'ORG_READER');
            await assignStaffToClient(f.partner.ctx, f.client.tenantId, staff.id);
            await give(f.client.tenantId, staff.id);
            const auditor = await auditorOwnedBy(f.client.tenantId, staff.id);
            return { staff, auditor };
        }

        it.each([
            [
                'taken off a client',
                (ctx: OrgContext, tenantId: string, userId: string) => unassignStaffFromClient(ctx, tenantId, userId),
            ],
            ['who leaves the firm', (ctx: OrgContext, _t: string, userId: string) => removeOrgMember(ctx, { userId })],
        ] as const)('a member of staff %s is recorded in the client', async (_how, act) => {
            const f = await firm();
            const { staff, auditor } = await staffOn(f);

            await act(f.partner.ctx, f.client.tenantId, staff.id);

            expect(await standing(f.client.tenantId, staff.id)).toBeNull();
            expect(await recorded(f.client.tenantId, 'FIRM_STAFF_UNASSIGNED')).toMatchObject({
                targetUserId: staff.id,
                standingCleared: GIVEN,
            });
            expect(await findings(f.client.tenantId)).toEqual(oneFindingFor(auditor));
        });

        it('a member of staff promoted to the firm’s Admin starts afresh on the client', async () => {
            const f = await firm();
            const { staff, auditor } = await staffOn(f);

            await changeOrgMemberRole(f.partner.ctx, { userId: staff.id, role: 'ORG_ADMIN' });

            expect(await statusOf(f.client.tenantId, staff.id)).toEqual({ status: 'ACTIVE', role: 'ADMIN' });
            expect(await standing(f.client.tenantId, staff.id)).toEqual(NOTHING);
            expect(await recorded(f.client.tenantId, 'ORG_ADMIN_PROVISIONED')).toMatchObject({
                targetUserId: staff.id,
                standingCleared: GIVEN,
            });
            expect(await findings(f.client.tenantId)).toEqual(oneFindingFor(auditor));
        });

        it('a partner whose client is handed over is recorded in it', async () => {
            const f = await firm();
            const leaver = await firmMember(f.org, 'ORG_ADMIN');
            await prisma.tenantMembership.create({
                data: { tenantId: f.client.tenantId, userId: leaver.id, role: 'OWNER' },
            });
            await give(f.client.tenantId, leaver.id);
            const auditor = await auditorOwnedBy(f.client.tenantId, leaver.id);

            await removeOrgMember(f.partner.ctx, { userId: leaver.id });

            expect(await standing(f.client.tenantId, leaver.id)).toBeNull();
            expect(await recorded(f.client.tenantId, 'FIRM_CLIENT_OWNERSHIP_HANDED_OVER')).toMatchObject({
                targetUserId: leaver.id,
                newOwnerUserId: null,
                standingCleared: GIVEN,
            });
            expect(await findings(f.client.tenantId)).toEqual(oneFindingFor(auditor));
        });
    });

    // ── An auditor agent's owner ─────────────────────────────────────────

    it.each([
        [
            'deactivated',
            (w: Awaited<ReturnType<typeof workspace>>, p: { membershipId: string }) =>
                deactivateTenantMember(w.admin, { membershipId: p.membershipId }),
        ],
        [
            'removed',
            (w: Awaited<ReturnType<typeof workspace>>, p: { membershipId: string }) =>
                removeTenantMember(w.admin, { membershipId: p.membershipId }),
        ],
        [
            'deactivated by the directory',
            (w: Awaited<ReturnType<typeof workspace>>, p: { id: string }) => scimDeleteUser(w.scim, p.id),
        ],
        [
            'revoked by an access review',
            async (w: Awaited<ReturnType<typeof workspace>>, p: { membershipId: string }) => {
                const { accessReviewId } = await createAccessReview(w.owner, {
                    name: `ends auditor ${run}`,
                    scope: 'CUSTOM',
                    reviewerUserId: w.owner.userId,
                    customMembershipIds: [p.membershipId],
                });
                const { id } = await prisma.accessReviewDecision.findFirstOrThrow({ where: { accessReviewId } });
                await submitDecision(w.owner, id, { decision: 'REVOKE' });
                await closeAccessReview(w.owner, accessReviewId);
            },
        ],
    ] as const)('an auditor agent whose owner is %s raises one finding and keeps running', async (_how, act) => {
        const w = await workspace();
        const owner = await member(w.tenantId);
        const auditor = await auditorOwnedBy(w.tenantId, owner.id);

        await act(w, owner);

        expect(await findings(w.tenantId)).toEqual(oneFindingFor(auditor));
        expect(
            await prisma.registeredAgent.findUniqueOrThrow({ where: { id: auditor }, select: { status: true } }),
        ).toEqual({ status: 'ACTIVE' });
    });

    // ── Memberships that had already ended ───────────────────────────────

    it('the memberships that ended before the rule are cleared once, and no other', async () => {
        const w = await workspace();
        const ended = await member(w.tenantId, { status: 'DEACTIVATED' });
        const active = await member(w.tenantId);
        const dir = path.join(process.cwd(), 'prisma/migrations');
        const folder = readdirSync(dir).find((d) => d.endsWith('_ended_memberships_hold_no_standing'));
        const statements = readFileSync(path.join(dir, String(folder), 'migration.sql'), 'utf8')
            .replace(/^\s*--.*$/gm, '')
            .split(';')
            .map((s) => s.trim())
            .filter(Boolean);
        expect(statements.length).toBeGreaterThan(0);

        for (let pass = 0; pass < 2; pass++) {
            for (const statement of statements) await prisma.$executeRawUnsafe(statement);
            expect(await standing(w.tenantId, ended.id)).toEqual(NOTHING);
            expect(await standing(w.tenantId, active.id)).toEqual(GIVEN);
        }
    });
});
