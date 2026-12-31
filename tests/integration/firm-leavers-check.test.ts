/**
 * The `firm-leavers` VM check (Infleqt Audit 5H, #6249), run on a database.
 *
 * The statement is lifted out of `deploy/vm-check/remote.sh`. The healthy half
 * builds a firm through the product, where leaving takes everything, and must
 * move no count that means a leftover. The other half puts back what the
 * release before #6833 left behind, shows that the workspace really opens for
 * that person, and that the acts the documents name take it away again. The rest
 * is what works without a person: keys and pack links from before leaving
 * stopped them (`leaver-access.ts`), and SCIM tokens.
 */
import { randomUUID } from 'crypto';
import { readFileSync } from 'fs';
import path from 'path';
import type { PrismaClient, Role } from '@prisma/client';
import { NextRequest } from 'next/server';

import { DB_AVAILABLE } from './db-helper';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { REPO_ROOT } from '../helpers/repo-files';
import { createApiKey, revokeApiKey } from '@/app-layer/usecases/api-keys';
import { generateShareLink, getPackByShareToken, revokeShare } from '@/app-layer/usecases/audit-readiness/sharing';
import { assignStaffToClient } from '@/app-layer/usecases/firm-client-team';
import { addOrgMember, removeOrgMember } from '@/app-layer/usecases/org-members';
import { createTenantUnderOrg, deleteTenantUnderOrg } from '@/app-layer/usecases/org-tenants';
import { removeTenantMember, updateTenantMemberRole } from '@/app-layer/usecases/tenant-admin';
import type { OrgContext, RequestContext } from '@/app-layer/types';
import { verifyApiKey } from '@/lib/auth/api-key-auth';
import { CONFINED_ROLES } from '@/lib/roles';
import { hashForLookup } from '@/lib/security/encryption';
import { getOrgServerContext } from '@/lib/server/org-context.server';
import { authenticateScimRequest, hashToken } from '@/lib/scim/auth';
import { getTenantServerContext } from '@/lib/server/tenant-context.server';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(180_000);

const prisma: PrismaClient = prismaTestClient();
const RUN = randomUUID().slice(0, 8);
let seq = 0;
const orgIds: string[] = [];
const tenantIds: string[] = [];
const userIds: string[] = [];

const QUERY = readFileSync(path.join(REPO_ROOT, 'deploy/vm-check/remote.sh'), 'utf8')
    .split("<<'SQL'")
    .map((part) => part.split(/^SQL$/m)[0])
    .find((sql) => sql.includes('still_there_after_leaving'))!;

type Counts = Record<
    | 'audit_firms'
    | 'clients_with_people'
    | 'memberships'
    | 'still_there_after_leaving'
    | 'others_outside_the_firm'
    | 'staff_outside_the_team_panel'
    | 'keys_of_people_who_left'
    | 'pack_links_of_people_who_left'
    | 'scim_tokens',
    number
>;

async function counts(): Promise<Counts> {
    const rows = await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY');
        return tx.$queryRawUnsafe<Array<Record<string, bigint>>>(QUERY);
    });
    expect(rows).toHaveLength(1);
    return Object.fromEntries(Object.entries(rows[0]).map(([k, v]) => [k, Number(v)])) as Counts;
}

/** What one step added to each count, the unmoved ones left out. */
async function moved(step: () => Promise<unknown>): Promise<Partial<Counts>> {
    const before = await counts();
    await step();
    const after = await counts();
    const keys = Object.keys(after) as Array<keyof Counts>;
    return Object.fromEntries(keys.filter((k) => after[k] !== before[k]).map((k) => [k, after[k] - before[k]]));
}

interface Org { id: string; slug: string }
interface Client { id: string; slug: string }

const emailOf = (id: string) => `${id}@example.test`;

async function outsider(): Promise<string> {
    const id = `flc-u-${seq++}-${RUN}`;
    await prisma.user.create({ data: { id, email: emailOf(id), emailHash: hashForLookup(emailOf(id)), name: id } });
    userIds.push(id);
    return id;
}

async function person(org: Org, role: 'ORG_OWNER' | 'ORG_ADMIN' | 'ORG_READER'): Promise<string> {
    const id = await outsider();
    await prisma.orgMembership.create({ data: { organizationId: org.id, userId: id, role } });
    return id;
}

async function orgCtx(org: Org, userId: string): Promise<OrgContext> {
    const s = await getOrgServerContext({ orgSlug: org.slug, userId, ssoTenantId: null, mfa: {} });
    return {
        requestId: `req-${RUN}`, userId, organizationId: s.organization.id, orgSlug: s.organization.slug,
        orgRole: s.role, permissions: s.permissions, edition: s.edition,
    };
}

/** The gate every page and API request of the workspace passes. */
const opens = (client: Client, userId: string) =>
    getTenantServerContext({
        tenantSlug: client.slug, userId, ssoTenantId: null, signInMethod: null, entraGateDeniedTenantIds: null, mfa: {}, pathname: null,
    });

async function tenantCtx(client: Client, userId: string): Promise<RequestContext> {
    const s = await opens(client, userId);
    return makeRequestContext(s.role, { tenantId: s.tenant.id, tenantSlug: s.tenant.slug, userId, appPermissions: s.appPermissions });
}

async function firm(productEdition: 'AUDIT' | 'COMPLIANCE' = 'AUDIT') {
    const slug = `flc-org-${seq++}-${RUN}`;
    const org = await prisma.organization.create({ data: { name: slug, slug, productEdition }, select: { id: true, slug: true } });
    orgIds.push(org.id);
    const partner = await person(org, 'ORG_OWNER');
    return { org, partner, client: await open(org, partner) };
}

async function open(org: Org, creator: string): Promise<Client> {
    const slug = `flc-c-${seq++}-${RUN}`;
    const { tenant } = await createTenantUnderOrg(await orgCtx(org, creator), { name: slug, slug });
    tenantIds.push(tenant.id);
    return { id: tenant.id, slug };
}

/** A membership as it stands in the table, whatever the product would write today. */
const stored = (client: Client, userId: string, role: Role, provisionedByOrgId: string | null = null, createdAt = new Date()) =>
    prisma.tenantMembership.create({
        data: { tenantId: client.id, userId, role, status: 'ACTIVE', createdAt, provisionedByOrgId, ...(role === 'CLIENT' ? { clientLevel: 'MANAGER' as const } : {}) },
        select: { id: true },
    });

const leaves = async (org: Org, by: string, userId: string) => removeOrgMember(await orgCtx(org, by), { userId });

/** The firm's Members page, by a Partner: "Add member" as an Auditor, then "Remove". */
async function joinsAndLeavesAgain(org: Org, by: string, userId: string) {
    await addOrgMember(await orgCtx(org, by), { userEmail: emailOf(userId), role: 'ORG_READER' });
    await leaves(org, by, userId);
}

afterAll(async () => {
    await prisma.tenantApiKey.deleteMany({ where: { tenantId: { in: tenantIds } } });
    await prisma.tenantScimToken.deleteMany({ where: { tenantId: { in: tenantIds } } });
    await prisma.auditPackShare.deleteMany({ where: { tenantId: { in: tenantIds } } });
    await prisma.auditPack.deleteMany({ where: { tenantId: { in: tenantIds } } });
    await prisma.auditCycle.deleteMany({ where: { tenantId: { in: tenantIds } } });
    await deleteAuditRowsForTenants(prisma, tenantIds);
    await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
        await tx.$executeRawUnsafe(`DELETE FROM "TenantMembership" WHERE "tenantId" = ANY($1::text[])`, tenantIds);
    });
    await prisma.tenantOnboarding.deleteMany({ where: { tenantId: { in: tenantIds } } });
    await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } });
    await prisma.orgDashboardWidget.deleteMany({ where: { organizationId: { in: orgIds } } });
    await deleteOrgAuditRowsForOrganizations(prisma, orgIds);
    await prisma.organization.deleteMany({ where: { id: { in: orgIds } } });
    await deleteAuditRowsForUsers(prisma, userIds);
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
});

describeFn('the firm-leavers VM check', () => {
    it('leaves out exactly the roles that are not the firm’s', () => {
        const listed = /tm\.role NOT IN \(([^)]*)\)/.exec(QUERY)![1].match(/[A-Z_]+/g);
        expect(listed?.sort()).toEqual([...CONFINED_ROLES].sort());
    });

    it('a healthy firm, and one whose people left it today, hold no leftover', async () => {
        const delta = await moved(async () => {
            const f = await firm();
            const staff = await person(f.org, 'ORG_READER');
            const gone = await person(f.org, 'ORG_READER');
            for (const userId of [staff, gone]) await assignStaffToClient(await orgCtx(f.org, f.partner), f.client.id, userId);
            // The case #6833 fixed: the client's own page changed the role first.
            const row = await prisma.tenantMembership.findFirstOrThrow({ where: { tenantId: f.client.id, userId: gone } });
            await updateTenantMemberRole(await tenantCtx(f.client, f.partner), { membershipId: row.id, role: 'ADMIN' });
            await leaves(f.org, f.partner, gone);
            // The client's own people are not the firm's, and never leave it.
            await stored(f.client, await outsider(), 'CLIENT');
        });
        // The partner and the one member of staff still there, on one client.
        expect(delta).toEqual({ audit_firms: 1, clients_with_people: 1, memberships: 2 });
    });

    it('counts a leftover of the release before, whose client really opens, until it is removed', async () => {
        const f = await firm();
        const tagged = await person(f.org, 'ORG_READER');
        const invited = await person(f.org, 'ORG_READER');
        const back = await person(f.org, 'ORG_READER');
        for (const userId of [tagged, invited, back]) await leaves(f.org, f.partner, userId);
        // Asked back by the client afterwards, for this client only: on purpose, not left over.
        expect(await moved(() => stored(f.client, back, 'AUDITOR'))).toEqual({ memberships: 1, others_outside_the_firm: 1 });
        const row = { id: '' };
        expect(
            await moved(async () => {
                // Assigned by the firm, made Manager by the client: the tag stayed.
                await stored(f.client, tagged, 'ADMIN', f.org.id);
                // Invited on the client's own page while in the firm: no tag, and older than their removal.
                row.id = (await stored(f.client, invited, 'AUDITOR', null, new Date('2026-12-01T00:00:00Z'))).id;
            }),
        ).toEqual({ memberships: 2, still_there_after_leaving: 2 });
        expect((await opens(f.client, tagged)).role).toBe('ADMIN');
        expect((await opens(f.client, invited)).role).toBe('AUDITOR');

        // On the client's Members page, one client at a time.
        const remove = async () => removeTenantMember(await tenantCtx(f.client, f.partner), { membershipId: row.id });
        expect(await moved(remove)).toEqual({ memberships: -1, still_there_after_leaving: -1 });
        // On the firm's Members page, every client at once, also where the client's own page refuses.
        expect(await moved(() => joinsAndLeavesAgain(f.org, f.partner, tagged))).toEqual({ memberships: -1, still_there_after_leaving: -1 });
        for (const userId of [tagged, invited]) await expect(opens(f.client, userId)).rejects.toThrow('Not a member');
    });

    it('a leftover who is the client’s only Partner goes by joining the firm again and leaving it', async () => {
        const f = await firm();
        const manager = await person(f.org, 'ORG_ADMIN');
        const second = await open(f.org, manager);
        // As the release before left it: out of the firm, still the client's Partner.
        await prisma.orgMembership.delete({ where: { organizationId_userId: { organizationId: f.org.id, userId: manager } } });
        await prisma.tenantMembership.update({
            where: { tenantId_userId: { tenantId: second.id, userId: manager } },
            data: { provisionedByOrgId: f.org.id },
        });
        const { id } = await prisma.tenantMembership.findFirstOrThrow({ where: { tenantId: second.id, userId: manager }, select: { id: true } });
        // The client's page refuses: the firm's partner is only its Manager there.
        await expect(removeTenantMember(await tenantCtx(second, f.partner), { membershipId: id })).rejects.toThrow();

        expect(await moved(() => joinsAndLeavesAgain(f.org, f.partner, manager))).toEqual({ memberships: -1, still_there_after_leaving: -1 });
        expect((await opens(second, f.partner)).role).toBe('OWNER');
    });

    it('counts apart whoever may be right: never in the firm, and staff the Team panel does not list', async () => {
        const f = await firm();
        const staff = await person(f.org, 'ORG_READER');
        const stranger = await outsider();
        expect(await moved(() => stored(f.client, stranger, 'AUDITOR'))).toEqual({ memberships: 1, others_outside_the_firm: 1 });
        // A partner moved down to staff before #6833 stayed the client's Partner.
        expect(await moved(() => stored(f.client, staff, 'OWNER'))).toEqual({ memberships: 1, staff_outside_the_team_panel: 1 });
    });

    /** The membership ends and nothing else does, as until 29 December 2026. */
    const endedByTheReleaseBefore = (tenantId: string, userId: string) => prisma.tenantMembership.deleteMany({ where: { tenantId, userId } });

    it('counts an API key whose maker left before leaving stopped it, which goes on working until it is revoked', async () => {
        const f = await firm();
        const manager = await person(f.org, 'ORG_ADMIN');
        await prisma.tenantMembership.create({
            data: { tenantId: f.client.id, userId: manager, role: 'ADMIN', status: 'ACTIVE', provisionedByOrgId: f.org.id },
        });
        const key = await createApiKey(await tenantCtx(f.client, manager), { name: 'k', scopes: ['controls:read'] });
        expect(await moved(() => endedByTheReleaseBefore(f.client.id, manager))).toEqual({ memberships: -1, keys_of_people_who_left: 1 });
        expect((await verifyApiKey(key.plaintext)).valid).toBe(true);

        const revoke = async () => revokeApiKey(await tenantCtx(f.client, f.partner), key.id);
        expect(await moved(revoke)).toEqual({ keys_of_people_who_left: -1 });
        expect((await verifyApiKey(key.plaintext)).valid).toBe(false);
    });

    it('counts neither a key nor a link of somebody who leaves now: they stop with the membership', async () => {
        const f = await firm();
        const manager = await person(f.org, 'ORG_ADMIN');
        await stored(f.client, manager, 'ADMIN', f.org.id);
        const key = await createApiKey(await tenantCtx(f.client, manager), { name: 'k', scopes: ['controls:read'] });
        expect(await moved(() => leaves(f.org, f.partner, manager))).toEqual({ memberships: -1 });
        expect((await verifyApiKey(key.plaintext)).valid).toBe(false);
    });

    it('counts what else outlived its maker: a pack link they made, and every SCIM token, which names no maker', async () => {
        const f = await firm();
        const manager = await person(f.org, 'ORG_ADMIN');
        await stored(f.client, manager, 'ADMIN', f.org.id);
        const cycle = await prisma.auditCycle.create({
            data: { tenantId: f.client.id, frameworkKey: 'ISO27001', frameworkVersion: '2022', name: 'Year end', createdByUserId: f.partner },
        });
        const pack = await prisma.auditPack.create({ data: { tenantId: f.client.id, auditCycleId: cycle.id, name: 'Pack', status: 'FROZEN' } });
        const { token } = await generateShareLink(await tenantCtx(f.client, manager), pack.id);
        const scim = `scim_${randomUUID()}`;
        expect(
            await moved(() => prisma.tenantScimToken.create({ data: { tenantId: f.client.id, label: 'Directory', tokenHash: hashToken(scim) } })),
        ).toEqual({ scim_tokens: 1 });

        expect(await moved(() => endedByTheReleaseBefore(f.client.id, manager))).toEqual({ memberships: -1, pack_links_of_people_who_left: 1 });
        // Both still answer after the person is gone: that is why they are counted.
        expect((await getPackByShareToken(token)).pack.id).toBe(pack.id);
        const asked = () => authenticateScimRequest(new NextRequest('http://localhost/api/scim/v2/Users', { headers: { authorization: `Bearer ${scim}` } }));
        expect((await asked()).tenantId).toBe(f.client.id);

        const link = await prisma.auditPackShare.findFirstOrThrow({ where: { auditPackId: pack.id }, select: { id: true } });
        const revoke = async () => revokeShare(await tenantCtx(f.client, f.partner), pack.id, link.id);
        expect(await moved(revoke)).toEqual({ pack_links_of_people_who_left: -1 });
        await expect(getPackByShareToken(token)).rejects.toThrow('Invalid or expired share link');
        const drop = () => prisma.tenantScimToken.updateMany({ where: { tenantId: f.client.id }, data: { revokedAt: new Date() } });
        expect(await moved(drop)).toEqual({ scim_tokens: -1 });
        await expect(asked()).rejects.toThrow('SCIM token has been revoked');
    });

    it('counts nothing in Inflect Compliance, nor in a client the firm deleted', async () => {
        const other = await firm('COMPLIANCE');
        const f = await firm();
        const gone = await outsider();
        expect(await moved(() => stored(other.client, gone, 'ADMIN', other.org.id))).toEqual({});
        await stored(f.client, gone, 'ADMIN', f.org.id);
        const drop = async () => deleteTenantUnderOrg(await orgCtx(f.org, f.partner), f.client.id);
        expect(await moved(drop)).toEqual({ clients_with_people: -1, memberships: -2, still_there_after_leaving: -1 });
    });
});
