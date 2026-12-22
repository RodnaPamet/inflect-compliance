/**
 * What the server hands the navigation follows the workspace's product
 * edition (Infleqt Audit 0c), against the real database: the edition on the
 * server context, search hits and the notification list. A workspace under
 * another organization, holding the same rows, is unchanged.
 */
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import {
    deleteAuditRowsForTenants,
    deleteAuditRowsForUsers,
    deleteOrgAuditRowsForOrganizations,
} from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { setOrganizationEditionAsPlatform } from '@/app-layer/usecases/org-product-edition';
import { getUnifiedSearch } from '@/app-layer/usecases/search';
import { listMyNotifications } from '@/app-layer/usecases/notification';
import { getTenantServerContext } from '@/lib/server/tenant-context.server';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const FIRM = `navedition-firm-${SUITE}`;
const OTHER = `navedition-other-${SUITE}`;
const T = { client: `navedition-client-${SUITE}`, other: `navedition-other-t-${SUITE}` };
const TENANTS = Object.values(T);
const WORD = `zedword${SUITE}`;
const orgIds: Record<string, string> = {};
let userId = '';

const ctxFor = (tenantId: string) => makeRequestContext('OWNER', { tenantId, tenantSlug: tenantId, userId });
const hitTypes = async (tenantId: string) =>
    (await getUnifiedSearch(ctxFor(tenantId), WORD)).hits.map((h) => h.type).sort();
const serverContext = (tenantSlug: string) =>
    getTenantServerContext({
        tenantSlug,
        userId,
        ssoTenantId: null,
        signInMethod: 'credentials',
        entraGateDeniedTenantIds: null,
        mfa: {},
        pathname: null,
    });
const notificationTitles = async (tenantId: string) =>
    (await listMyNotifications(ctxFor(tenantId))).map((n) => n.title).sort();

beforeAll(async () => {
    for (const slug of [FIRM, OTHER]) {
        orgIds[slug] = (await prisma.organization.create({ data: { name: slug, slug } })).id;
    }
    const email = `owner@${FIRM}.test`;
    userId = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email) } })).id;
    for (const [tenantId, org] of [[T.client, FIRM], [T.other, OTHER]] as const) {
        await prisma.tenant.create({ data: { id: tenantId, name: tenantId, slug: tenantId, organizationId: orgIds[org] } });
        await prisma.tenantMembership.create({ data: { tenantId, userId, role: 'OWNER', status: 'ACTIVE' } });
        await prisma.control.create({ data: { tenantId, name: `${WORD} control` } });
        await prisma.asset.create({ data: { tenantId, name: `${WORD} asset`, type: 'SYSTEM' } });
        await prisma.notification.createMany({
            data: [
                { tenantId, userId, title: 'request', message: 'm', linkUrl: `/t/${tenantId}/audits/requests/abc` },
                { tenantId, userId, title: 'vendor', message: 'm', linkUrl: `/t/${tenantId}/vendors/abc?tab=docs` },
                { tenantId, userId, title: 'no link', message: 'm' },
                { tenantId, userId, title: 'elsewhere', message: 'm', linkUrl: '/account/profile' },
            ],
        });
    }
    await setOrganizationEditionAsPlatform({ organizationSlug: FIRM, edition: 'AUDIT' });
});

afterAll(async () => {
    await prisma.notification.deleteMany({ where: { tenantId: { in: TENANTS } } });
    await prisma.asset.deleteMany({ where: { tenantId: { in: TENANTS } } });
    await prisma.control.deleteMany({ where: { tenantId: { in: TENANTS } } });
    await deleteAuditRowsForTenants(prisma, TENANTS);
    await deleteAuditRowsForUsers(prisma, [userId]);
    // The last-OWNER trigger refuses the delete; the suite's own rows go with
    // it suspended.
    await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
        await tx.$executeRawUnsafe(`DELETE FROM "TenantMembership" WHERE "tenantId" = ANY($1::text[])`, TENANTS);
    });
    await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
    await deleteOrgAuditRowsForOrganizations(prisma, Object.values(orgIds));
    await prisma.organization.deleteMany({ where: { id: { in: Object.values(orgIds) } } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
});

describe('the server context', () => {
    it('carries the edition of the workspace\'s organization', async () => {
        expect((await serverContext(T.client)).edition).toBe('AUDIT');
        expect((await serverContext(T.other)).edition).toBe('COMPLIANCE');
    });
});

describe('search', () => {
    it('returns only hits whose page the edition lists in an audit workspace', async () => {
        expect(await hitTypes(T.client)).toEqual(['control']);
    });

    it('returns every hit in another organization\'s workspace', async () => {
        expect(await hitTypes(T.other)).toEqual(['asset', 'control']);
    });
});

describe('the notification list', () => {
    it('leaves out a notification linking to a page outside the edition', async () => {
        expect(await notificationTitles(T.client)).toEqual(['elsewhere', 'no link', 'request']);
    });

    it('is whole in another organization\'s workspace', async () => {
        expect(await notificationTitles(T.other)).toEqual(['elsewhere', 'no link', 'request', 'vendor']);
    });
});
