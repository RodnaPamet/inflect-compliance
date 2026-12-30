/**
 * What somebody who leaves made ends with their membership (owner decisions,
 * 2026-12-29; `src/app-layer/usecases/leaver-access.ts`).
 *
 * Whichever writer ends the membership, their API keys, shared audit pack
 * links, pending invitations and import connections stop in the same
 * transaction, once and for good, and the trail names each by id. What serves
 * the workspace goes on and is listed. Nothing of a colleague, of another
 * workspace or of somebody who is still a member is touched, and nothing can be
 * made behind the act's back. What a dialog showed is what then stopped.
 *
 * RUN: npx jest tests/integration/leaver-keys-and-links.test.ts
 */
import { createHash, randomUUID } from 'crypto';
import type { OrgRole, PrismaClient, Role } from '@prisma/client';

import { DB_AVAILABLE } from './db-helper';
import { prismaTestClient } from '../helpers/db';
import { duringUncommitted } from '../helpers/during-uncommitted';
import { inviteTokenOf } from '../helpers/invite-link';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import type { OrgContext, RequestContext } from '@/app-layer/types';
import { closeAccessReview, createAccessReview, submitDecision } from '@/app-layer/usecases/access-review';
import { MAKER_NOT_A_MEMBER } from '@/app-layer/usecases/active-maker';
import { createApiKey, revokeApiKey } from '@/app-layer/usecases/api-keys';
import { generateShareLink, getPackByShareToken, addShareComment, getShareLinkLocale, revokeShare } from '@/app-layer/usecases/audit-readiness/sharing';
import { unassignStaffFromClient } from '@/app-layer/usecases/firm-client-team';
import { listLeftBehindAccess, previewAccessReviewClose, previewMembersLeaving } from '@/app-layer/usecases/leaver-access-views';
import { stopLeaverAccessInTx } from '@/app-layer/usecases/leaver-access';
import { createOrgInviteToken, redeemOrgInvite } from '@/app-layer/usecases/org-invites';
import { changeOrgMemberRole, previewOrgMemberLeaving, removeOrgMember } from '@/app-layer/usecases/org-members';
import { deleteTenantUnderOrg } from '@/app-layer/usecases/org-tenants';
import { scimDeleteUser, scimPatchUser, scimPutUser } from '@/app-layer/usecases/scim-users';
import { deactivateTenantMember, removeTenantMember } from '@/app-layer/usecases/tenant-admin';
import { createInviteToken, redeemInvite, revokeInvite } from '@/app-layer/usecases/tenant-invites';
import { auditLogDetailsText } from '@/lib/audit/audit-log-display';
import { verifyApiKey } from '@/lib/auth/api-key-auth';
import { LEFT_BEHIND_ORDER, LISTED_MAX, type LeaverAccessPreview } from '@/lib/leaver-access/kinds';
import { getOrgPermissions } from '@/lib/permissions';
import type { ScimContext } from '@/lib/scim/auth';
import { hashForLookup } from '@/lib/security/encryption';
import { hashAccessToken, verifyAccessToken } from '@/lib/security/external-assessment-access';

const prisma: PrismaClient = prismaTestClient();
const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(120_000);

const BASE = 'https://app.test';
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const TOMORROW = () => new Date(Date.now() + 86_400_000);
const YESTERDAY = () => new Date(Date.now() - 86_400_000);

describeFn('the keys and links of a member who leaves', () => {
    const run = randomUUID().slice(0, 8);
    const orgs: string[] = [];
    const tenants: string[] = [];
    const users: string[] = [];
    let seq = 0;

    async function makeOrg(edition: 'COMPLIANCE' | 'AUDIT' = 'COMPLIANCE') {
        const slug = `leaver-o${++seq}-${run}`;
        const org = await prisma.organization.create({ data: { name: slug, slug, productEdition: edition } });
        orgs.push(org.id);
        return { id: org.id, slug, edition };
    }
    type Org = Awaited<ReturnType<typeof makeOrg>>;

    async function makeUser(label: string) {
        const email = `${label}-${++seq}-${run}@leaver.test`;
        const { id } = await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `Mira Petrova ${seq}` } });
        users.push(id);
        return { id, email };
    }

    async function workspace(org?: Org) {
        const home = org ?? (await makeOrg());
        const slug = `leaver-t${++seq}-${run}`;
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

    async function member(tenantId: string, opts: { role?: Role; status?: 'ACTIVE' | 'DEACTIVATED'; provisionedByOrgId?: string; userId?: string } = {}) {
        const person = opts.userId ? { id: opts.userId, email: '' } : await makeUser('member');
        const row = await prisma.tenantMembership.create({
            data: { tenantId, userId: person.id, role: opts.role ?? 'ADMIN', status: opts.status ?? 'ACTIVE', provisionedByOrgId: opts.provisionedByOrgId ?? null },
            select: { id: true },
        });
        return { ...person, membershipId: row.id };
    }

    async function firmMember(org: Org, role: OrgRole) {
        const person = await makeUser('firm');
        await prisma.orgMembership.create({ data: { organizationId: org.id, userId: person.id, role } });
        const ctx: OrgContext = {
            requestId: `req-${run}`, userId: person.id, organizationId: org.id, orgSlug: org.slug, orgRole: role,
            permissions: getOrgPermissions(role), edition: org.edition,
        };
        return { ...person, ctx };
    }

    /** One pack of a workspace, frozen, so a link to it opens. */
    async function pack(tenantId: string, userId: string) {
        const cycle = await prisma.auditCycle.create({
            data: { tenantId, frameworkKey: 'ISO27001', frameworkVersion: '2022', name: `Cycle ${++seq}`, createdByUserId: userId },
        });
        return prisma.auditPack.create({ data: { tenantId, auditCycleId: cycle.id, name: `Pack ${seq}`, status: 'FROZEN', frozenAt: new Date() } });
    }

    /** One of everything a person can leave behind that this suite can write by hand. */
    async function everythingOf(tenantId: string, userId: string) {
        const n = ++seq;
        const auditPack = await pack(tenantId, userId);
        const keyToken = `iflk_${sha(`key-${n}-${run}`).slice(0, 40)}`;
        const shareToken = sha(`share-${n}-${run}`);
        const key = await prisma.tenantApiKey.create({
            data: { tenantId, name: `Key ${n}`, keyPrefix: keyToken.slice(0, 12), keyHash: sha(keyToken), scopes: ['controls:read'], createdById: userId },
        });
        const share = await prisma.auditPackShare.create({
            data: { tenantId, auditPackId: auditPack.id, tokenHash: sha(shareToken), createdByUserId: userId, expiresAt: TOMORROW() },
        });
        const invite = await prisma.tenantInvite.create({
            data: { tenantId, email: `asked-${n}-${run}@leaver.test`, role: 'READER', tokenHash: sha(`invite-${n}-${run}`), invitedById: userId, expiresAt: TOMORROW() },
        });
        const source = await prisma.importSource.create({
            data: { tenantId, kind: 'JIRA', sourceHost: 'hills.atlassian.net', sourceWorkspaceId: `cloud-${n}-${run}`, label: 'Hills', credentialEncrypted: `v2:${Buffer.alloc(64).toString('base64')}`, credentialHint: '1234', connectedByUserId: userId },
        });
        const scim = await prisma.tenantScimToken.create({ data: { tenantId, label: `Directory ${n}`, tokenHash: sha(`scim-${n}-${run}`), createdByUserId: userId } });
        const device = await prisma.tenantDeviceToken.create({
            data: { tenantId, name: `Laptops ${n}`, tokenPrefix: 'ifld_', tokenHash: sha(`device-${n}-${run}`), createdById: userId },
        });
        const vendor = await prisma.vendor.create({ data: { tenantId, name: `Supplier ${n}` } });
        const supplierToken = `supplier-${n}-${run}`;
        const supplier = await prisma.vendorAssessment.create({
            data: {
                tenantId, vendorId: vendor.id, status: 'SENT', requestedByUserId: userId, sentByUserId: userId, sentAt: new Date(),
                externalAccessTokenHash: hashAccessToken(supplierToken), externalAccessTokenExpiresAt: TOMORROW(),
            },
        });
        return { key, keyToken, share, shareToken, invite, source, scim, device, supplier, supplierToken, auditPack };
    }
    type Everything = Awaited<ReturnType<typeof everythingOf>>;

    /** Which of the four still work, read off the rows. */
    async function works(of: Everything) {
        const [key, share, invite, source, scim, device, supplier] = await Promise.all([
            prisma.tenantApiKey.findUniqueOrThrow({ where: { id: of.key.id } }),
            prisma.auditPackShare.findUniqueOrThrow({ where: { id: of.share.id } }),
            prisma.tenantInvite.findUniqueOrThrow({ where: { id: of.invite.id } }),
            prisma.importSource.findUniqueOrThrow({ where: { id: of.source.id } }),
            prisma.tenantScimToken.findUniqueOrThrow({ where: { id: of.scim.id } }),
            prisma.tenantDeviceToken.findUniqueOrThrow({ where: { id: of.device.id } }),
            prisma.vendorAssessment.findUniqueOrThrow({ where: { id: of.supplier.id } }),
        ]);
        return {
            stopping: [key.revokedAt, share.revokedAt, invite.revokedAt, source.removedAt].map((at) => at === null),
            staying: [scim, device, supplier].map((r) => r.revokedAt === null),
        };
    }
    const ALL_STOPPED = { stopping: [false, false, false, false], staying: [true, true, true] };
    const NOTHING_STOPPED = { stopping: [true, true, true, true], staying: [true, true, true] };

    const stopRows = async (tenantId: string) =>
        prisma.auditLog.findMany({
            where: { tenantId, action: 'MEMBER_KEYS_AND_LINKS_STOPPED' },
            orderBy: { createdAt: 'asc' },
            select: { entityId: true, userId: true, actorType: true, detailsJson: true, details: true },
        });
    const idsOf = (of: Everything) => [
        { kind: 'API_KEY', ids: [of.key.id] },
        { kind: 'AUDIT_PACK_LINK', ids: [of.share.id] },
        { kind: 'INVITATION', ids: [of.invite.id] },
        { kind: 'IMPORT_SOURCE', ids: [of.source.id] },
    ];
    const counted = (preview: LeaverAccessPreview) => ({
        people: preview.people,
        stops: Object.fromEntries(preview.stops.map((g) => [g.kind, g.count])),
        staying: Object.fromEntries(preview.staying.map((g) => [g.kind, g.count])),
    });
    const ONE_OF_EACH = {
        stops: { API_KEY: 1, AUDIT_PACK_LINK: 1, INVITATION: 1, IMPORT_SOURCE: 1 },
        staying: { SCIM_TOKEN: 1, DEVICE_TOKEN: 1, SUPPLIER_LINK: 1 },
    };

    afterAll(async () => {
        const where = { tenantId: { in: tenants } };
        await prisma.accessReviewDecision.deleteMany({ where });
        await prisma.accessReview.deleteMany({ where });
        await prisma.evidence.deleteMany({ where });
        await prisma.fileRecord.deleteMany({ where });
        await prisma.auditPackShareComment.deleteMany({ where });
        await prisma.auditPackShare.deleteMany({ where });
        await prisma.auditPack.deleteMany({ where });
        await prisma.auditCycle.deleteMany({ where });
        await prisma.vendorAssessment.deleteMany({ where });
        await prisma.vendor.deleteMany({ where });
        await prisma.tenantApiKey.deleteMany({ where });
        await prisma.tenantScimToken.deleteMany({ where });
        await prisma.tenantInvite.deleteMany({ where });
        await prisma.orgInvite.deleteMany({ where: { organizationId: { in: orgs } } });
        await prisma.notification.deleteMany({ where });
        await prisma.task.deleteMany({ where });
        await deleteAuditRowsForTenants(prisma, tenants);
        await deleteOrgAuditRowsForOrganizations(prisma, orgs);
        await prisma.$transaction(async (tx) => {
            await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
            await tx.$executeRawUnsafe(`DELETE FROM "TenantMembership" WHERE "tenantId" = ANY($1::text[])`, tenants);
        });
        await prisma.tenant.deleteMany({ where: { id: { in: tenants } } });
        await prisma.organization.deleteMany({ where: { id: { in: orgs } } });
        await deleteAuditRowsForUsers(prisma, users);
        await prisma.user.deleteMany({ where: { id: { in: users } } });
        await prisma.$disconnect();
    });

    // ── Every path that ends a membership ────────────────────────────────

    type Workspace = Awaited<ReturnType<typeof workspace>>;
    type Leaver = Awaited<ReturnType<typeof member>>;
    const inactive = [{ op: 'replace', path: 'active', value: false }];

    it.each([
        ['removed on the members page', 'MEMBER_REMOVED', (w: Workspace, p: Leaver) => removeTenantMember(w.admin, { membershipId: p.membershipId })],
        ['deactivated on the members page', 'MEMBER_DEACTIVATED', (w: Workspace, p: Leaver) => deactivateTenantMember(w.admin, { membershipId: p.membershipId })],
        ['revoked by an access review', 'ACCESS_REVIEW', async (w: Workspace, p: Leaver) => {
            const { accessReviewId } = await createAccessReview(w.owner, { name: `leaver ${run}`, scope: 'CUSTOM', reviewerUserId: w.owner.userId, customMembershipIds: [p.membershipId] });
            const { id } = await prisma.accessReviewDecision.findFirstOrThrow({ where: { accessReviewId } });
            await submitDecision(w.owner, id, { decision: 'REVOKE' });
            // The dialog that closes it is told the same.
            expect(counted(await previewAccessReviewClose(w.owner, accessReviewId))).toEqual({ people: 1, ...ONE_OF_EACH });
            await closeAccessReview(w.owner, accessReviewId);
        }],
        ['deactivated by the directory with DELETE', 'DIRECTORY_SYNC', (w: Workspace, p: Leaver) => scimDeleteUser(w.scim, p.id)],
        ['deactivated by the directory with PATCH', 'DIRECTORY_SYNC', (w: Workspace, p: Leaver) => scimPatchUser(w.scim, p.id, inactive, BASE)],
        ['deactivated by the directory with PUT', 'DIRECTORY_SYNC', (w: Workspace, p: Leaver) => scimPutUser(w.scim, p.id, { userName: p.email, active: false }, BASE)],
    ] as const)('somebody %s takes them along, and nobody else’s', async (_how, because, act) => {
        const w = await workspace();
        // A directory never touches an administrator's membership.
        const leaver = await member(w.tenantId, { role: 'EDITOR' });
        const elsewhere = await workspace();
        await member(elsewhere.tenantId, { userId: leaver.id });
        const theirs = await everythingOf(w.tenantId, leaver.id);
        const colleagues = await everythingOf(w.tenantId, w.admin.userId);
        const inTheOther = await everythingOf(elsewhere.tenantId, leaver.id);
        expect(counted(await previewMembersLeaving(w.admin, 'remove', [leaver.membershipId]))).toEqual({ people: 1, ...ONE_OF_EACH });

        await act(w, leaver);

        expect(await works(theirs)).toEqual(ALL_STOPPED);
        expect(await works(colleagues)).toEqual(NOTHING_STOPPED);
        expect(await works(inTheOther)).toEqual(NOTHING_STOPPED);
        const [row, ...more] = await stopRows(w.tenantId);
        expect(more).toEqual([]);
        expect(row).toMatchObject({
            entityId: leaver.id,
            userId: because === 'DIRECTORY_SYNC' ? null : expect.any(String),
            actorType: because === 'DIRECTORY_SYNC' ? 'SCIM' : 'USER',
            detailsJson: { targetUserId: leaver.id, because, stopped: idsOf(theirs) },
        });
        // What the audit log's page shows: how many of what, and nobody's name.
        expect(auditLogDetailsText(row!.details, row!.detailsJson)).toBe('Stopped 1 API key, 1 shared audit pack link, 1 open invitation and 1 import connection of a member who left');
        // A directory asks nobody first, so whoever runs the workspace is told after.
        const told = await prisma.notification.findMany({ where: { tenantId: w.tenantId, dedupeKey: { startsWith: 'SCIM_KEYS_AND_LINKS_STOPPED:' } }, select: { userId: true, title: true, message: true, linkUrl: true } });
        if (because === 'DIRECTORY_SYNC') {
            expect(told.map((n) => n.userId).sort()).toEqual([w.owner.userId, w.admin.userId].sort());
            expect(told[0]).toMatchObject({ message: expect.stringMatching(/^Mira Petrova \d+ was deactivated .*for good: 4\./), linkUrl: `/t/${w.slug}/admin/api-keys` });
        } else {
            expect(told).toEqual([]);
        }
        // By id only (#5950): neither the person nor what they named.
        expect(JSON.stringify(row)).not.toMatch(/Mira|Petrova|@leaver\.test|Key \d|Pack \d/);
        // Nothing left that a dialog would name again.
        expect(counted(await previewMembersLeaving(w.admin, 'remove', [leaver.membershipId])).stops).toEqual({});
    });

    it('a workspace that is removed takes everybody’s, and its own entry names them', async () => {
        const org = await makeOrg();
        const orgOwner = await firmMember(org, 'ORG_OWNER');
        const w = await workspace(org);
        const one = await everythingOf(w.tenantId, w.owner.userId);
        const other = await everythingOf(w.tenantId, w.admin.userId);

        await deleteTenantUnderOrg(orgOwner.ctx, w.tenantId);

        // The directory's token always ended with the workspace.
        const ended = { stopping: ALL_STOPPED.stopping, staying: [false, true, true] };
        expect(await works(one)).toEqual(ended);
        expect(await works(other)).toEqual(ended);
        const removed = await prisma.auditLog.findFirstOrThrow({ where: { tenantId: w.tenantId, action: 'TENANT_REMOVED' }, select: { detailsJson: true } });
        const { accessStopped } = removed.detailsJson as { accessStopped: Array<{ userId: string; stopped: unknown }> };
        expect(new Map(accessStopped.map((p) => [p.userId, p.stopped]))).toEqual(new Map([[w.owner.userId, idsOf(one)], [w.admin.userId, idsOf(other)]]));
    });

    // ── The organization ─────────────────────────────────────────────────

    it('an organization admin who is removed or demoted leaves them where no membership is left', async () => {
        for (const act of ['remove', 'demote'] as const) {
            const org = await makeOrg();
            const boss = await firmMember(org, 'ORG_OWNER');
            const admin = await firmMember(org, 'ORG_ADMIN');
            const fannedOut = await workspace(org);
            const byHand = await workspace(org);
            await member(fannedOut.tenantId, { userId: admin.id, provisionedByOrgId: org.id });
            // Given in the workspace itself: it outlives the organization's fan-in.
            await member(byHand.tenantId, { userId: admin.id, role: 'EDITOR' });
            const ending = await everythingOf(fannedOut.tenantId, admin.id);
            const staying = await everythingOf(byHand.tenantId, admin.id);
            expect(counted(await previewOrgMemberLeaving(boss.ctx, { act, userId: admin.id }))).toEqual({ people: 1, ...ONE_OF_EACH });

            if (act === 'remove') await removeOrgMember(boss.ctx, { userId: admin.id });
            else await changeOrgMemberRole(boss.ctx, { userId: admin.id, role: 'ORG_READER' });

            expect(await works(ending)).toEqual(ALL_STOPPED);
            expect(await works(staying)).toEqual(NOTHING_STOPPED);
            expect(await stopRows(fannedOut.tenantId)).toMatchObject([
                { entityId: admin.id, userId: boss.id, detailsJson: { because: act === 'remove' ? 'ORG_MEMBER_REMOVED' : 'ORG_ROLE_CHANGED', stopped: idsOf(ending) } },
            ]);
            expect(await stopRows(byHand.tenantId)).toEqual([]);
        }
    });

    it.each([
        ['COMPLIANCE', 'remove'], ['COMPLIANCE', 'demote'], ['AUDIT', 'remove'], ['AUDIT', 'demote'],
    ] as const)('in %s, an invitation to the organization its sender made cannot bring them back (%s)', async (edition, act) => {
        const org = await makeOrg(edition);
        const boss = await firmMember(org, 'ORG_OWNER');
        const admin = await firmMember(org, 'ORG_ADMIN');
        const w = await workspace(org);
        await member(w.tenantId, { userId: admin.id, provisionedByOrgId: org.id });
        // An address of their own, and one a colleague has invited again since.
        const second = await makeUser('second');
        const taken = await makeUser('taken');
        const { url, invite } = await createOrgInviteToken(admin.ctx, { email: second.email, role: 'ORG_ADMIN' });
        await createOrgInviteToken(admin.ctx, { email: taken.email, role: 'ORG_ADMIN' });
        const colleagues = await createOrgInviteToken(boss.ctx, { email: taken.email, role: 'ORG_READER' });
        const shown = await previewOrgMemberLeaving(boss.ctx, { act, userId: admin.id });
        expect(shown.stops.find((g) => g.kind === 'ORG_INVITATION')).toEqual({ kind: 'ORG_INVITATION', count: 1, items: [] });

        if (act === 'remove') await removeOrgMember(boss.ctx, { userId: admin.id });
        else await changeOrgMemberRole(boss.ctx, { userId: admin.id, role: 'ORG_READER' });

        await expect(redeemOrgInvite({ token: inviteTokenOf(url), userId: second.id, userEmail: second.email })).rejects.toMatchObject({ status: 410 });
        expect(await prisma.tenantMembership.count({ where: { userId: second.id } })).toBe(0);
        expect((await prisma.orgInvite.findUniqueOrThrow({ where: { id: colleagues.invite.id } })).revokedAt).toBeNull();
        const rows = await prisma.orgAuditLog.findMany({ where: { organizationId: org.id, action: 'ORG_INVITE_REVOKED' }, select: { detailsJson: true } });
        expect(rows.map((r) => r.detailsJson)).toMatchObject([{ inviteId: invite.id, sentByUserId: admin.id }]);
        expect(JSON.stringify(rows)).not.toContain('@leaver.test');
        // Nor may they send another.
        await expect(createOrgInviteToken(admin.ctx, { email: second.email, role: 'ORG_ADMIN' })).rejects.toMatchObject({ status: 403 });
    });

    it('nobody sends an invitation to the organization while their administration is being ended', async () => {
        const org = await makeOrg();
        const admin = await firmMember(org, 'ORG_ADMIN');
        const { email } = await makeUser('late');
        await expect(duringUncommitted(
            prisma,
            (tx) => tx.orgMembership.delete({ where: { organizationId_userId: { organizationId: org.id, userId: admin.id } } }),
            () => createOrgInviteToken(admin.ctx, { email, role: 'ORG_ADMIN' }),
        )).rejects.toMatchObject({ status: 403 });
        expect(await prisma.orgInvite.count({ where: { organizationId: org.id } })).toBe(0);
    });

    it('says which workspace each thing is in, and its name only where the reader runs that workspace', async () => {
        const org = await makeOrg();
        const boss = await firmMember(org, 'ORG_OWNER');
        const admin = await firmMember(org, 'ORG_ADMIN');
        const [run1, other] = [await workspace(org), await workspace(org)];
        await member(run1.tenantId, { userId: boss.id });
        const made: Everything[] = [];
        for (const { tenantId } of [run1, other]) {
            await member(tenantId, { userId: admin.id, provisionedByOrgId: org.id });
            made.push(await everythingOf(tenantId, admin.id));
        }
        // From before its maker was recorded, in the workspace the reader does not run.
        await prisma.tenantScimToken.create({ data: { tenantId: other.tenantId, label: 'Old directory', tokenHash: sha(`old-org-${run}`) } });

        const { stops, staying } = await previewOrgMemberLeaving(boss.ctx, { act: 'remove', userId: admin.id });
        const said = (groups: LeaverAccessPreview['stops'] | LeaverAccessPreview['staying'], kind: string) =>
            groups.find((g) => g.kind === kind)!.items.map((i) => [i.name, i.workspace, i.makerUnknown]);
        expect(said(stops, 'API_KEY')).toEqual([[made[0]!.key.name, run1.slug, false], [null, other.slug, false]]);
        expect(said(stops, 'IMPORT_SOURCE')).toEqual([[null, run1.slug, false], [null, other.slug, false]]);
        expect(said(staying, 'SCIM_TOKEN').sort()).toEqual([[made[0]!.scim.label, run1.slug, false], [null, other.slug, false], [null, other.slug, true]].sort());
        for (const hidden of [made[1]!.key.name, made[1]!.key.keyPrefix, made[1]!.invite.email, 'Old directory']) expect(JSON.stringify([stops, staying])).not.toContain(hidden);
    });

    it('a promotion that replaces an assignment stops nothing, because they are a member after it', async () => {
        const firm = await makeOrg('AUDIT');
        const boss = await firmMember(firm, 'ORG_OWNER');
        const staff = await firmMember(firm, 'ORG_READER');
        const client = await workspace(firm);
        await member(client.tenantId, { userId: staff.id, role: 'AUDITOR', provisionedByOrgId: firm.id });
        const theirs = await everythingOf(client.tenantId, staff.id);

        await changeOrgMemberRole(boss.ctx, { userId: staff.id, role: 'ORG_ADMIN' });

        expect(await prisma.tenantMembership.findUnique({ where: { tenantId_userId: { tenantId: client.tenantId, userId: staff.id } }, select: { role: true, status: true } })).toEqual({ role: 'ADMIN', status: 'ACTIVE' });
        expect(await works(theirs)).toEqual(NOTHING_STOPPED);
        expect(await stopRows(client.tenantId)).toEqual([]);
    });

    it('staff taken off one client lose what they made there, and keep the other client’s', async () => {
        const firm = await makeOrg('AUDIT');
        const boss = await firmMember(firm, 'ORG_OWNER');
        const staff = await firmMember(firm, 'ORG_READER');
        const left = await workspace(firm);
        const kept = await workspace(firm);
        for (const { tenantId } of [left, kept]) await member(tenantId, { userId: staff.id, role: 'AUDITOR', provisionedByOrgId: firm.id });
        const ending = await everythingOf(left.tenantId, staff.id);
        const staying = await everythingOf(kept.tenantId, staff.id);
        const shown = await previewOrgMemberLeaving(boss.ctx, { act: 'unassign', userId: staff.id, tenantId: left.tenantId });
        // The unrecorded maker rule does not reach an auditor, and theirs is recorded anyway.
        expect(counted(shown)).toEqual({ people: 1, ...ONE_OF_EACH });

        await unassignStaffFromClient(boss.ctx, left.tenantId, staff.id);

        expect(await works(ending)).toEqual(ALL_STOPPED);
        expect(await works(staying)).toEqual(NOTHING_STOPPED);
        expect(await stopRows(left.tenantId)).toMatchObject([{ detailsJson: { because: 'TAKEN_OFF_CLIENT' } }]);

        // And leaving the firm ends the rest.
        expect(counted(await previewOrgMemberLeaving(boss.ctx, { act: 'remove', userId: staff.id }))).toMatchObject({ people: 1, stops: ONE_OF_EACH.stops });
        await removeOrgMember(boss.ctx, { userId: staff.id });
        expect(await works(staying)).toEqual(ALL_STOPPED);
    });

    // ── What does not end a membership, and what comes back ──────────────

    it('a lower role stops nothing', async () => {
        const { updateTenantMemberRole } = await import('@/app-layer/usecases/tenant-admin');
        const w = await workspace();
        const p = await member(w.tenantId);
        const theirs = await everythingOf(w.tenantId, p.id);
        await updateTenantMemberRole(w.owner, { membershipId: p.membershipId, role: 'READER' });
        expect(await works(theirs)).toEqual(NOTHING_STOPPED);
    });

    it('a person who is brought back finds none of them, and can make new ones', async () => {
        const w = await workspace();
        const p = await member(w.tenantId);
        const theirs = await everythingOf(w.tenantId, p.id);
        const admin = makeRequestContext('ADMIN', { userId: p.id, tenantId: w.tenantId, tenantSlug: w.slug });
        await deactivateTenantMember(w.admin, { membershipId: p.membershipId });
        expect(await verifyApiKey(theirs.keyToken)).toMatchObject({ valid: false });
        await expect(getPackByShareToken(theirs.shareToken)).rejects.toMatchObject({ status: 404 });

        const { url } = await createInviteToken(w.admin, { email: p.email, role: 'ADMIN' });
        await redeemInvite({ token: inviteTokenOf(url), userId: p.id, userEmail: p.email });

        expect(await works(theirs)).toEqual(ALL_STOPPED);
        expect(await verifyApiKey(theirs.keyToken)).toMatchObject({ valid: false });
        const made = await createApiKey(admin, { name: 'New key', scopes: ['controls:read'] });
        expect(await verifyApiKey(made.plaintext)).toMatchObject({ valid: true });
    });

    it('a refused removal stops nothing', async () => {
        const w = await workspace();
        const owner = await prisma.tenantMembership.findFirstOrThrow({ where: { tenantId: w.tenantId, role: 'OWNER' } });
        const theirs = await everythingOf(w.tenantId, w.owner.userId);
        // The last owner, whoever asks.
        await expect(removeTenantMember(w.owner, { membershipId: owner.id })).rejects.toMatchObject({ status: 403 });
        await expect(deactivateTenantMember(w.owner, { membershipId: owner.id })).rejects.toMatchObject({ status: 403 });
        expect(await works(theirs)).toEqual(NOTHING_STOPPED);
        expect(await stopRows(w.tenantId)).toEqual([]);
    });

    it('an invitation a colleague sent again is the colleague’s, and stays', async () => {
        const w = await workspace();
        const p = await member(w.tenantId);
        const theirs = await everythingOf(w.tenantId, p.id);
        await createInviteToken(w.admin, { email: theirs.invite.email, role: 'READER' });
        await removeTenantMember(w.admin, { membershipId: p.membershipId });
        expect((await works(theirs)).stopping).toEqual([false, false, true, false]);
    });

    it('what has expired is neither shown nor stopped', async () => {
        const w = await workspace();
        const p = await member(w.tenantId);
        const theirs = await everythingOf(w.tenantId, p.id);
        await prisma.tenantApiKey.update({ where: { id: theirs.key.id }, data: { expiresAt: YESTERDAY() } });
        await prisma.auditPackShare.update({ where: { id: theirs.share.id }, data: { expiresAt: YESTERDAY() } });
        await prisma.tenantInvite.update({ where: { id: theirs.invite.id }, data: { expiresAt: YESTERDAY() } });
        expect(counted(await previewMembersLeaving(w.admin, 'remove', [p.membershipId])).stops).toEqual({ IMPORT_SOURCE: 1 });
        await removeTenantMember(w.admin, { membershipId: p.membershipId });
        expect((await works(theirs)).stopping).toEqual([true, true, true, false]);
    });

    // ── However many ─────────────────────────────────────────────────────

    it('somebody with thousands of open invitations is removed like anybody else, and so is their workspace', async () => {
        const org = await makeOrg();
        const orgOwner = await firmMember(org, 'ORG_OWNER');
        const w = await workspace(org);
        const p = await member(w.tenantId);
        const invites = (userId: string, n: number) => prisma.tenantInvite.createMany({
            data: Array.from({ length: n }, (_, i) => ({
                tenantId: w.tenantId, email: `many-${userId}-${i}@leaver.test`, role: 'READER' as const, tokenHash: sha(`many-${userId}-${i}`), invitedById: userId, expiresAt: TOMORROW(),
            })),
        });
        await invites(p.id, 2000);
        await invites(w.admin.userId, 1000);
        const reserved = await prisma.tenantInvite.findFirstOrThrow({ where: { invitedById: p.id }, select: { id: true } });
        const seat = await prisma.organizationModuleSeat.create({ data: { organizationId: org.id, module: 'CRM', state: 'RESERVED', inviteId: reserved.id, reservedUntil: TOMORROW() } });
        const shown = (await previewMembersLeaving(w.admin, 'remove', [p.membershipId])).stops.find((g) => g.kind === 'INVITATION')!;
        expect([shown.count, shown.items.length]).toEqual([2000, LISTED_MAX]);

        await removeTenantMember(w.admin, { membershipId: p.membershipId });

        const live = () => prisma.tenantInvite.count({ where: { tenantId: w.tenantId, revokedAt: null } });
        expect(await live()).toBe(1000);
        expect(await prisma.organizationModuleSeat.findUniqueOrThrow({ where: { id: seat.id } })).toMatchObject({ state: 'RELEASED', releaseCode: 'INVITE_REVOKED' });
        await deleteTenantUnderOrg(orgOwner.ctx, w.tenantId);
        expect(await live()).toBe(0);
    });

    it('somebody with more links than a statement takes parameters is previewed, removed, and named by id', async () => {
        const MANY = 40_000;
        const w = await workspace();
        const p = await member(w.tenantId);
        const { id: auditPackId } = await pack(w.tenantId, w.admin.userId);
        await prisma.$executeRawUnsafe(
            `INSERT INTO "AuditPackShare" ("id", "tenantId", "auditPackId", "tokenHash", "createdByUserId", "expiresAt")
             SELECT $1 || '-' || n, $2, $3, $1 || '-' || n, $4, now() + interval '1 day' FROM generate_series(1, ${MANY}) n`,
            `flood-${run}`, w.tenantId, auditPackId, p.id,
        );
        const shown = (await previewMembersLeaving(w.admin, 'remove', [p.membershipId])).stops.find((g) => g.kind === 'AUDIT_PACK_LINK')!;
        expect([shown.count, shown.items.length]).toEqual([MANY, LISTED_MAX]);

        await removeTenantMember(w.admin, { membershipId: p.membershipId });

        expect(await prisma.auditPackShare.count({ where: { tenantId: w.tenantId, revokedAt: null } })).toBe(0);
        const [row] = await stopRows(w.tenantId);
        const { stopped } = row!.detailsJson as { stopped: Array<{ kind: string; ids: string[] }> };
        expect(new Set(stopped.find((g) => g.kind === 'AUDIT_PACK_LINK')!.ids).size).toBe(MANY);
    });

    // ── Two at once ──────────────────────────────────────────────────────

    const end = (membershipId: string) => (tx: Parameters<Parameters<typeof duringUncommitted>[1]>[0]) =>
        tx.tenantMembership.update({ where: { id: membershipId }, data: { status: 'DEACTIVATED' } });

    it('nothing is made while the maker’s membership is being ended', async () => {
        const w = await workspace();
        const auditPack = await pack(w.tenantId, w.admin.userId);
        const makes: Array<[string, (ctx: RequestContext) => Promise<unknown>]> = [
            ['a key', (ctx) => createApiKey(ctx, { name: 'Late key', scopes: ['controls:read'] })],
            ['a pack link', (ctx) => generateShareLink(ctx, auditPack.id)],
            ['an invitation', (ctx) => createInviteToken(ctx, { email: `late-${++seq}-${run}@leaver.test`, role: 'READER' })],
        ];
        for (const [, make] of makes) {
            const p = await member(w.tenantId);
            const ctx = makeRequestContext('ADMIN', { userId: p.id, tenantId: w.tenantId, tenantSlug: w.slug });
            await expect(duringUncommitted(prisma, end(p.membershipId), () => make(ctx))).rejects.toMatchObject({ status: 403, details: { reason: MAKER_NOT_A_MEMBER } });
            expect(await prisma.tenantApiKey.count({ where: { tenantId: w.tenantId, createdById: p.id } })).toBe(0);
        }
        expect(await prisma.auditPackShare.count({ where: { tenantId: w.tenantId } })).toBe(0);
        expect(await prisma.tenantInvite.count({ where: { tenantId: w.tenantId } })).toBe(0);
    });

    it('a key written first is waited for, and stopped', async () => {
        const w = await workspace();
        const p = await member(w.tenantId);
        const { lockActiveMaker } = await import('@/app-layer/usecases/active-maker');
        const id = `late-${++seq}-${run}`;
        await duringUncommitted(
            prisma,
            async (tx) => {
                await lockActiveMaker(tx, { tenantId: w.tenantId, userId: p.id });
                await tx.tenantApiKey.create({ data: { id, tenantId: w.tenantId, name: 'Late', keyPrefix: 'iflk_late', keyHash: sha(id), scopes: [], createdById: p.id } });
            },
            () => removeTenantMember(w.admin, { membershipId: p.membershipId }),
        );
        expect((await prisma.tenantApiKey.findUniqueOrThrow({ where: { id } })).revokedAt).not.toBeNull();
    });

    it('of several workspaces, only what is in those where no active membership is left', async () => {
        const [left, stays] = [await workspace(), await workspace()];
        const p = await member(left.tenantId, { status: 'DEACTIVATED' });
        await member(stays.tenantId, { userId: p.id });
        const ending = await everythingOf(left.tenantId, p.id);
        const staying = await everythingOf(stays.tenantId, p.id);
        const stopped = await prisma.$transaction((tx) => stopLeaverAccessInTx(tx, left.admin, { tenantIds: [left.tenantId, stays.tenantId], userIds: [p.id] }));
        expect(stopped).toEqual([{ tenantId: left.tenantId, userId: p.id, stopped: idsOf(ending) }]);
        expect(await works(ending)).toEqual(ALL_STOPPED);
        expect(await works(staying)).toEqual(NOTHING_STOPPED);
    });

    it('somebody being brought back at the same moment keeps everything', async () => {
        const w = await workspace();
        const p = await member(w.tenantId, { status: 'DEACTIVATED' });
        const theirs = await everythingOf(w.tenantId, p.id);
        const stopped = await duringUncommitted(
            prisma,
            (tx) => tx.tenantMembership.update({ where: { id: p.membershipId }, data: { status: 'ACTIVE' } }),
            () => prisma.$transaction((tx) => stopLeaverAccessInTx(tx, w.admin, { tenantIds: [w.tenantId], userIds: [p.id] })),
        );
        expect(stopped).toEqual([]);
        expect(await works(theirs)).toEqual(NOTHING_STOPPED);
    });

    it('an invitation a colleague is sending again at the same moment is the colleague’s', async () => {
        const w = await workspace();
        const p = await member(w.tenantId);
        const theirs = await everythingOf(w.tenantId, p.id);
        await duringUncommitted(
            prisma,
            (tx) => tx.tenantInvite.update({ where: { id: theirs.invite.id }, data: { invitedById: w.admin.userId } }),
            () => removeTenantMember(w.admin, { membershipId: p.membershipId }),
        );
        expect((await works(theirs)).stopping).toEqual([false, false, true, false]);
        const [row] = await stopRows(w.tenantId);
        expect(JSON.stringify(row!.detailsJson)).not.toContain(theirs.invite.id);
    });

    // ── People who had left already ──────────────────────────────────────

    it('what a person who left before the rule still has is listed, and stopped one at a time by hand', async () => {
        const w = await workspace();
        // Ended by the release before this one, which stops nothing: also what a rolling deploy leaves.
        const gone = await member(w.tenantId, { status: 'DEACTIVATED' });
        const deleted = await makeUser('deleted');
        const theirs = await everythingOf(w.tenantId, gone.id);
        const alsoTheirs = await everythingOf(w.tenantId, deleted.id);
        await everythingOf(w.tenantId, w.admin.userId);
        await prisma.tenantApiKey.update({ where: { id: theirs.key.id }, data: { lastUsedAt: YESTERDAY() } });

        const holdsPm = { ...w.admin, heldModules: ['PM'] as const };
        const list = await listLeftBehindAccess(holdsPm);
        expect(list.truncated).toBe(false);
        expect(list.items.map((i) => [i.kind, i.id, i.madeBy.id]).sort()).toEqual(
            ([[theirs, gone.id], [alsoTheirs, deleted.id]] as const).flatMap(([of, by]) => [
                ['API_KEY', of.key.id, by], ['AUDIT_PACK_LINK', of.share.id, by], ['INVITATION', of.invite.id, by], ['IMPORT_SOURCE', of.source.id, by],
                ['SCIM_TOKEN', of.scim.id, by], ['DEVICE_TOKEN', of.device.id, by], ['SUPPLIER_LINK', of.supplier.id, by],
            ]).sort(),
        );
        // Keys and pack links first, then what should be replaced.
        expect(list.items.map((i) => i.kind)).toEqual(LEFT_BEHIND_ORDER.flatMap((k) => list.items.filter((i) => i.kind === k).map(() => k)));
        const key = list.items.find((i) => i.id === theirs.key.id)!;
        expect(key).toMatchObject({ hint: theirs.key.keyPrefix, name: theirs.key.name, madeBy: { name: expect.stringContaining('Mira Petrova') }, lastUsedAt: expect.any(String), canStop: true });
        expect(list.items.find((i) => i.kind === 'AUDIT_PACK_LINK' && i.id === theirs.share.id)).toMatchObject({ parentId: theirs.auditPack.id });
        // A module's record is counted, never named, and never shown where the module is not held.
        expect(list.items.find((i) => i.kind === 'IMPORT_SOURCE')).toMatchObject({ name: null, canStop: false });
        expect((await listLeftBehindAccess(w.admin)).items.some((i) => i.kind === 'IMPORT_SOURCE')).toBe(false);

        // They still work until somebody stops them.
        expect(await verifyApiKey(theirs.keyToken)).toMatchObject({ valid: true });
        await revokeApiKey(w.admin, theirs.key.id);
        await revokeShare(w.admin, theirs.auditPack.id, theirs.share.id);
        await revokeInvite(w.admin, { inviteId: theirs.invite.id });
        expect(await verifyApiKey(theirs.keyToken)).toMatchObject({ valid: false });
        const after = (await listLeftBehindAccess(w.admin)).items.map((i) => i.id);
        for (const id of [theirs.key.id, theirs.share.id, theirs.invite.id]) expect(after).not.toContain(id);
        expect(after).toContain(alsoTheirs.key.id);
    });

    it('a directory that repeats itself about somebody who left long ago stops nothing of theirs', async () => {
        const w = await workspace();
        const gone = await member(w.tenantId, { role: 'EDITOR', status: 'DEACTIVATED' });
        const theirs = await everythingOf(w.tenantId, gone.id);
        await scimPatchUser(w.scim, gone.id, inactive, BASE);
        await scimPatchUser(w.scim, gone.id, [{ op: 'replace', path: 'active', value: true }], BASE);
        expect(await works(theirs)).toEqual(NOTHING_STOPPED);
    });

    it('removing somebody deactivated before the rule stops what they still had, as its dialog says', async () => {
        const w = await workspace();
        const gone = await member(w.tenantId, { status: 'DEACTIVATED' });
        const theirs = await everythingOf(w.tenantId, gone.id);
        expect(counted(await previewMembersLeaving(w.admin, 'remove', [gone.membershipId]))).toEqual({ people: 1, ...ONE_OF_EACH });
        await removeTenantMember(w.admin, { membershipId: gone.membershipId });
        expect(await works(theirs)).toEqual(ALL_STOPPED);
    });

    // ── What a dialog is told, and who is told ───────────────────────────

    it('several at once are counted together, those in use first', async () => {
        const w = await workspace();
        const one = await member(w.tenantId);
        const two = await member(w.tenantId, { role: 'EDITOR' });
        for (let i = 0; i < 4; i += 1) await everythingOf(w.tenantId, one.id);
        for (let i = 0; i < 3; i += 1) await everythingOf(w.tenantId, two.id);
        const used = await prisma.tenantApiKey.findFirstOrThrow({ where: { createdById: two.id }, orderBy: { createdAt: 'desc' } });
        await prisma.tenantApiKey.update({ where: { id: used.id }, data: { lastUsedAt: YESTERDAY() } });
        const preview = await previewMembersLeaving(w.admin, 'remove', [one.membershipId, two.membershipId, one.membershipId, 'nobody']);
        expect(preview.people).toBe(2);
        const keys = preview.stops.find((g) => g.kind === 'API_KEY')!;
        expect(keys.count).toBe(7);
        expect(keys.items).toHaveLength(7);
        // What it is matched to the other system by, and that it is in use.
        expect(keys.items[0]).toEqual({ name: used.name, hint: used.keyPrefix, workspace: null, lastUsedAt: expect.any(String), makerUnknown: false });
        expect(preview.stops.find((g) => g.kind === 'IMPORT_SOURCE')).toEqual({ kind: 'IMPORT_SOURCE', count: 7, items: [] });
    });

    it('leaves out whom the act will refuse, with everything they made', async () => {
        const w = await workspace();
        const p = await member(w.tenantId);
        const gone = await member(w.tenantId, { status: 'DEACTIVATED' });
        for (const userId of [w.owner.userId, w.admin.userId, p.id, gone.id]) await everythingOf(w.tenantId, userId);
        const everybody = (await prisma.tenantMembership.findMany({ where: { tenantId: w.tenantId }, select: { id: true } })).map((m) => m.id);
        const of = async (ctx: RequestContext, act: 'remove' | 'deactivate') => {
            const { people, skipped, stops } = await previewMembersLeaving(ctx, act, everybody);
            return { people, skipped, keys: stops.find((g) => g.kind === 'API_KEY')?.count ?? 0 };
        };
        // Oneself, an Owner for an Admin, and somebody who is deactivated already.
        expect(await of(w.admin, 'remove')).toEqual({ people: 2, skipped: 2, keys: 2 });
        expect(await of(w.admin, 'deactivate')).toEqual({ people: 1, skipped: 3, keys: 1 });
        expect(await of(w.owner, 'remove')).toEqual({ people: 3, skipped: 1, keys: 3 });
    });

    it('a sync token whose maker was not recorded is shown of an admin, and not of an editor', async () => {
        const w = await workspace();
        const admin = await member(w.tenantId);
        const editor = await member(w.tenantId, { role: 'EDITOR' });
        await prisma.tenantScimToken.create({ data: { tenantId: w.tenantId, label: 'Old directory', tokenHash: sha(`old-${run}`) } });
        const of = async (id: string) => (await previewMembersLeaving(w.admin, 'remove', [id])).staying;
        expect(await of(admin.membershipId)).toEqual([
            { kind: 'SCIM_TOKEN', count: 1, items: [{ name: 'Old directory', hint: null, workspace: null, lastUsedAt: null, makerUnknown: true }] },
        ]);
        expect(await of(editor.membershipId)).toEqual([]);
        // Nobody can say its maker left, so the list of what leavers have does not hold it.
        expect((await listLeftBehindAccess(w.admin)).items).toEqual([]);
    });

    it('only an administrator is told, and a name only to who may open what it names', async () => {
        const w = await workspace();
        const gone = await member(w.tenantId, { status: 'DEACTIVATED' });
        const theirs = await everythingOf(w.tenantId, gone.id);
        for (const role of ['EDITOR', 'READER', 'AUDITOR'] as const) {
            const ctx = makeRequestContext(role, { tenantId: w.tenantId });
            await expect(listLeftBehindAccess(ctx)).rejects.toMatchObject({ status: 403 });
            await expect(previewMembersLeaving(ctx, 'remove', [gone.membershipId])).rejects.toMatchObject({ status: 403 });
            await expect(previewAccessReviewClose(ctx, 'any')).rejects.toMatchObject({ status: 403 });
        }
        const org = await firmMember(w.org, 'ORG_READER');
        await expect(previewOrgMemberLeaving(org.ctx, { act: 'remove', userId: gone.id })).rejects.toMatchObject({ status: 403 });

        const { appPermissions: p } = w.admin;
        const narrowed = { ...w.admin, appPermissions: { ...p, audits: { ...p.audits, view: false }, vendors: { ...p.vendors, view: false, edit: false } } };
        const items = (await listLeftBehindAccess(narrowed)).items;
        expect(items.find((i) => i.id === theirs.share.id)).toMatchObject({ name: null, canStop: false });
        expect(items.find((i) => i.id === theirs.supplier.id)).toMatchObject({ name: null, canStop: false });
        // Nor a key, a sync token or a device token, to somebody who runs neither.
        const membersOnly = { ...w.admin, appPermissions: { ...p, admin: { ...p.admin, view: false, manage: false, scim: false } } };
        expect((await listLeftBehindAccess(membersOnly)).items.filter((i) => ['API_KEY', 'SCIM_TOKEN', 'DEVICE_TOKEN'].includes(i.kind)).map((i) => [i.name, i.hint, i.canStop]))
            .toEqual([[null, null, false], [null, null, false], [null, null, false]]);
        const { stops, staying } = await previewMembersLeaving(membersOnly, 'remove', [gone.membershipId]);
        for (const hidden of [theirs.key.name, theirs.key.keyPrefix, theirs.scim.label, theirs.device.name]) expect(JSON.stringify([stops, staying])).not.toContain(hidden);
        // Another workspace's administrator sees none of it.
        const other = await workspace();
        expect((await listLeftBehindAccess(other.admin)).items).toEqual([]);
        expect((await previewMembersLeaving(other.admin, 'remove', [gone.membershipId])).people).toBe(0);
    });

    // ── A removed workspace ──────────────────────────────────────────────

    it('a link of a removed workspace opens nothing, also one the release before this left live', async () => {
        const w = await workspace();
        const theirs = await everythingOf(w.tenantId, w.admin.userId);
        expect(await getPackByShareToken(theirs.shareToken)).toMatchObject({ pack: { name: theirs.auditPack.name } });
        expect(await verifyAccessToken(theirs.supplierToken, theirs.supplier.id)).toMatchObject({ ok: true });
        await prisma.tenant.update({ where: { id: w.tenantId }, data: { deletedAt: new Date(), defaultLocale: 'bg' } });

        await expect(getPackByShareToken(theirs.shareToken)).rejects.toMatchObject({ status: 404 });
        await expect(addShareComment(theirs.shareToken, { kind: 'QUESTION', body: 'Still here' })).rejects.toMatchObject({ status: 404 });
        expect(await getShareLinkLocale(theirs.shareToken)).toBe('en');
        expect(await verifyAccessToken(theirs.supplierToken, theirs.supplier.id)).toMatchObject({ ok: false });
    });
});
