/**
 * An organization's product edition (Infleqt Audit 0b), against the real
 * database: the platform operator's writer and its audit row, the server's
 * reader, and the API gate that refuses a request outside the edition for a
 * workspace under an audit-edition organization and for no other workspace.
 */
import { PrismaClient } from '@prisma/client';
import { NextRequest } from 'next/server';
import { randomUUID } from 'crypto';

import { prismaTestClient } from '../helpers/db';
import { deleteAuditRowsForTenants, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { POST } from '@/app/api/admin/organizations/[slug]/edition/route';
import { setOrganizationEditionAsPlatform } from '@/app-layer/usecases/org-product-edition';
import { setOrganizationModuleGrantAsPlatform } from '@/app-layer/usecases/org-module-grants';
import { assertEditionAdmitsRequest, readTenantEdition, tenantEditionAdmitsPage } from '@/lib/edition/tenant-edition';

const mockCardSubscriptions = jest.fn();
jest.mock('@/lib/stripe-modules', () => ({
    ...jest.requireActual<typeof import('@/lib/stripe-modules')>('@/lib/stripe-modules'),
    cardSubscriptionsOf: (customer: string) => mockCardSubscriptions(customer),
}));

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const FIRM = `edition-firm-${SUITE}`;
const OTHER = `edition-other-${SUITE}`;
const T = {
    client: `edition-client-${SUITE}`, // under FIRM
    other: `edition-other-t-${SUITE}`, // under OTHER
    alone: `edition-alone-${SUITE}`, // no organization
};
const orgIds: Record<string, string> = {};
const KEY = `platform-key-${SUITE}-0123456789abcdef`;
const savedKey = process.env.PLATFORM_ADMIN_API_KEY;

const apiReq = (pathname: string, method = 'GET') => new NextRequest(`http://localhost${pathname}`, { method });
const post = (slug: string, body: unknown, key: string | null = KEY) =>
    POST(
        new NextRequest(`http://localhost/api/admin/organizations/${slug}/edition`, {
            method: 'POST',
            headers: new Headers({
                'content-type': 'application/json',
                ...(key === null ? {} : { 'x-platform-admin-key': key }),
            }),
            body: JSON.stringify(body),
        }),
        { params: Promise.resolve({ slug }) },
    );
const auditRows = (slug: string) =>
    prisma.orgAuditLog.findMany({
        where: { organizationId: orgIds[slug], action: 'ORG_PRODUCT_EDITION_CHANGED' },
        orderBy: { occurredAt: 'asc' },
    });
const refusal = (tenantId: string, pathname: string, method = 'GET') =>
    assertEditionAdmitsRequest({ tenantId }, apiReq(pathname, method)).then(
        () => null,
        (err: { message?: string }) => err.message ?? 'refused',
    );

beforeAll(async () => {
    process.env.PLATFORM_ADMIN_API_KEY = KEY;
    for (const slug of [FIRM, OTHER]) {
        orgIds[slug] = (await prisma.organization.create({ data: { name: slug, slug } })).id;
    }
    const parent: Record<string, string | null> = {
        [T.client]: orgIds[FIRM],
        [T.other]: orgIds[OTHER],
        [T.alone]: null,
    };
    for (const t of Object.values(T)) {
        await prisma.tenant.create({ data: { id: t, name: t, slug: t, organizationId: parent[t] } });
    }
});

afterAll(async () => {
    if (savedKey === undefined) delete process.env.PLATFORM_ADMIN_API_KEY;
    else process.env.PLATFORM_ADMIN_API_KEY = savedKey;
    await deleteAuditRowsForTenants(prisma, Object.values(T));
    await prisma.tenant.deleteMany({ where: { id: { in: Object.values(T) } } });
    await deleteOrgAuditRowsForOrganizations(prisma, Object.values(orgIds));
    await prisma.organization.deleteMany({ where: { id: { in: Object.values(orgIds) } } });
    await prisma.$disconnect();
});

describe('before any change, nothing moved', () => {
    it('every workspace reads the whole product', async () => {
        expect(await readTenantEdition({ tenantId: T.client })).toBe('COMPLIANCE');
        expect(await readTenantEdition({ tenantSlug: T.other })).toBe('COMPLIANCE');
        expect(await readTenantEdition({ tenantId: T.alone })).toBe('COMPLIANCE');
        expect(await refusal(T.client, `/api/t/${T.client}/vendors`)).toBeNull();
    });
});

describe('the platform operator sets the edition', () => {
    it('refuses a request without the platform key, and one with a wrong key', async () => {
        expect((await post(FIRM, { edition: 'AUDIT' }, null)).status).toBe(401);
        expect((await post(FIRM, { edition: 'AUDIT' }, 'not-the-key')).status).toBe(401);
        expect(await readTenantEdition({ tenantId: T.client })).toBe('COMPLIANCE');
        expect(await auditRows(FIRM)).toHaveLength(0);
    });

    it("refuses whatever a firm's own people hold: a session cookie, a workspace API key, a platform key in the wrong place (0H)", async () => {
        const asFirm = (headers: Record<string, string>) =>
            POST(
                new NextRequest(`http://localhost/api/admin/organizations/${FIRM}/edition`, {
                    method: 'POST',
                    headers: new Headers({ 'content-type': 'application/json', ...headers }),
                    body: JSON.stringify({ edition: 'AUDIT' }),
                }),
                { params: Promise.resolve({ slug: FIRM }) },
            );
        expect((await asFirm({ cookie: 'next-auth.session-token=a-firm-owners-session' })).status).toBe(401);
        expect((await asFirm({ authorization: 'Bearer iflk_a-workspace-api-key' })).status).toBe(401);
        expect((await asFirm({ authorization: `Bearer ${KEY}` })).status).toBe(401);
        expect(await readTenantEdition({ tenantId: T.client })).toBe('COMPLIANCE');
        expect(await auditRows(FIRM)).toHaveLength(0);
    });

    it('refuses an edition it does not know, and an unknown organization', async () => {
        expect((await post(FIRM, { edition: 'EVERYTHING' })).status).toBe(400);
        expect((await post(`missing-${SUITE}`, { edition: 'AUDIT' })).status).toBe(404);
    });

    it('sets the edition and records one audit row with before and after', async () => {
        const res = await post(FIRM, { edition: 'AUDIT' });
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({
            organizationSlug: FIRM,
            edition: 'AUDIT',
            changed: true,
            workspaceCount: 1,
        });
        const rows = await auditRows(FIRM);
        expect(rows).toHaveLength(1);
        expect(rows[0].actorUserId).toBeNull();
        expect(rows[0].detailsJson).toMatchObject({ before: 'COMPLIANCE', after: 'AUDIT' });
    });

    it('writes nothing when the edition is already the one asked for', async () => {
        const again = await setOrganizationEditionAsPlatform({ organizationSlug: FIRM, edition: 'AUDIT' });
        expect(again.changed).toBe(false);
        expect(await auditRows(FIRM)).toHaveLength(1);
    });
});

describe('a workspace under an audit-edition organization', () => {
    it('reads the audit edition, and no other workspace does', async () => {
        expect(await readTenantEdition({ tenantId: T.client })).toBe('AUDIT');
        expect(await readTenantEdition({ tenantId: T.other })).toBe('COMPLIANCE');
        expect(await readTenantEdition({ tenantId: T.alone })).toBe('COMPLIANCE');
    });

    it('is refused an API route outside the edition, read or write', async () => {
        expect(await refusal(T.client, `/api/t/${T.client}/vendors`)).toBe('NOT_IN_EDITION');
        expect(await refusal(T.client, `/api/t/${T.client}/agents`, 'POST')).toBe('NOT_IN_EDITION');
        expect(await refusal(T.client, `/api/t/${T.client}/assistant/stream`, 'POST')).toBe('NOT_IN_EDITION');
        expect(await refusal(T.client, '/api/trust/download/token')).toBe('NOT_IN_EDITION');
    });

    it('reaches the edition\'s own API routes', async () => {
        expect(await refusal(T.client, `/api/t/${T.client}/audits/evidence-requests`)).toBeNull();
        expect(await refusal(T.client, `/api/t/${T.client}/admin/members`, 'POST')).toBeNull();
        expect(await refusal(T.client, '/api/evidence/abc')).toBeNull();
    });

    it('is refused a page outside the edition, and a page whose path is unknown', async () => {
        expect(await tenantEditionAdmitsPage(T.client, `/t/${T.client}/vendors`)).toBe(false);
        expect(await tenantEditionAdmitsPage(T.client, null)).toBe(false);
        expect(await tenantEditionAdmitsPage(T.client, `/t/${T.client}/audits/requests`)).toBe(true);
    });

    it('leaves the other organization and the workspace with none untouched', async () => {
        for (const t of [T.other, T.alone]) {
            expect(await refusal(t, `/api/t/${t}/vendors`)).toBeNull();
            expect(await refusal(t, `/api/t/${t}/agents`, 'POST')).toBeNull();
            expect(await tenantEditionAdmitsPage(t, `/t/${t}/vendors`)).toBe(true);
            expect(await tenantEditionAdmitsPage(t, null)).toBe(true);
        }
    });
});

describe('moving back', () => {
    it('restores the whole product and records the change', async () => {
        const back = await setOrganizationEditionAsPlatform({ organizationSlug: FIRM, edition: 'COMPLIANCE' });
        expect(back.changed).toBe(true);
        expect(await readTenantEdition({ tenantId: T.client })).toBe('COMPLIANCE');
        expect(await refusal(T.client, `/api/t/${T.client}/vendors`)).toBeNull();
        const rows = await auditRows(FIRM);
        expect(rows).toHaveLength(2);
        expect(rows[1].detailsJson).toMatchObject({ before: 'AUDIT', after: 'COMPLIANCE' });
    });
});

describe('the switch to the audit edition waits for what it would leave running', () => {
    const SETUP = `edition-setup-${SUITE}`;
    const LIVE = `edition-setup-live-${SUITE}`;
    const GONE = `edition-setup-gone-${SUITE}`;

    beforeAll(async () => {
        orgIds[SETUP] = (await prisma.organization.create({ data: { name: SETUP, slug: SETUP } })).id;
        await prisma.tenant.create({ data: { id: LIVE, name: LIVE, slug: LIVE, organizationId: orgIds[SETUP] } });
        // A deleted workspace runs nothing, so what it holds stops nothing.
        await prisma.tenant.create({
            data: { id: GONE, name: GONE, slug: GONE, organizationId: orgIds[SETUP], deletedAt: new Date() },
        });
        await prisma.integrationConnection.create({ data: { tenantId: GONE, provider: 'bamboohr', name: 'Old HR' } });
        await prisma.tenantSecuritySettings.create({ data: { tenantId: GONE, identityLeaverMode: 'AUTOMATIC' } });
    });
    afterAll(async () => {
        await prisma.integrationConnection.deleteMany({ where: { tenantId: { in: [LIVE, GONE] } } });
        await prisma.tenantSecuritySettings.deleteMany({ where: { tenantId: { in: [LIVE, GONE] } } });
        await prisma.organizationModuleGrant.deleteMany({ where: { organizationId: orgIds[SETUP] } });
        await deleteAuditRowsForTenants(prisma, [LIVE, GONE]);
        await prisma.tenant.deleteMany({ where: { id: { in: [LIVE, GONE] } } });
    });

    /** The switch is refused, nothing moved, and the refusal is handed back. */
    async function refusedSwitch() {
        const res = await post(SETUP, { edition: 'AUDIT' });
        expect(res.status).toBe(409);
        expect(await readTenantEdition({ tenantId: LIVE })).toBe('COMPLIANCE');
        expect(await auditRows(SETUP)).toHaveLength(0);
        return ((await res.json()) as { error: { message: string; details: Record<string, unknown> } }).error;
    }

    it.each(['CRM', 'PM'] as const)('a live %s grant refuses it, by name', async (granted) => {
        await setOrganizationModuleGrantAsPlatform({ organizationSlug: SETUP, module: granted, granted: true });
        const error = await refusedSwitch();
        expect(error.message).toContain(`Withdraw these modules`);
        expect(error.message).toContain(granted);
        expect(error.details).toMatchObject({ reason: 'EDITION_SWITCH_NOT_CLEAR', modules: [granted] });
        await setOrganizationModuleGrantAsPlatform({ organizationSlug: SETUP, module: granted, granted: false });
    });

    it('a card that still pays for a module refuses it, also once its grant is withdrawn', async () => {
        const account = await prisma.organizationBillingAccount.create({ data: { organizationId: orgIds[SETUP]!, stripeCustomerId: `cus_${SUITE}` } });
        // Stripe is asked, not our rows: a card that pays for a plan the operator gave stands in none.
        const subscription = { id: `sub_${SUITE}`, status: 'active', namedOffer: 'CRM', items: [{ priceId: 'price_of_before', quantity: 2 }] };
        mockCardSubscriptions.mockResolvedValue([subscription, { ...subscription, id: `sub_${SUITE}_2`, status: 'past_due', namedOffer: null }]);
        const error = await refusedSwitch();
        expect(mockCardSubscriptions).toHaveBeenCalledWith(`cus_${SUITE}`);
        expect(error.message).toContain(`A card still pays for these module plans: CRM, sub_${SUITE}_2.`);
        expect(error.details).toMatchObject({ reason: 'EDITION_SWITCH_NOT_CLEAR', modules: [], paidByCard: ['CRM', `sub_${SUITE}_2`] });
        await prisma.organizationBillingAccount.delete({ where: { id: account.id } });
    });

    it('an enabled integration connection in a live workspace refuses it, naming the workspace', async () => {
        const row = await prisma.integrationConnection.create({ data: { tenantId: LIVE, provider: 'entra-id', name: 'Directory' } });
        const error = await refusedSwitch();
        expect(error.message).toContain(`${LIVE} (entra-id)`);
        expect(error.message).not.toContain(GONE);
        expect(error.details).toMatchObject({
            reason: 'EDITION_SWITCH_NOT_CLEAR',
            connections: [{ workspace: LIVE, providers: ['entra-id'] }],
        });
        // Switched off, it no longer stands in the way (the next case refuses for another reason).
        await prisma.integrationConnection.update({ where: { id: row.id }, data: { isEnabled: false } });
    });

    it.each([
        ['leaver', { identityLeaverMode: 'AUTOMATIC' }],
        ['joiner', { identityJoinerMode: 'DRY_RUN' }],
    ] as const)('a %s direction above Disabled in a live workspace refuses it', async (direction, modes) => {
        const off = { identityLeaverMode: 'DISABLED', identityJoinerMode: 'DISABLED' } as const;
        await prisma.tenantSecuritySettings.upsert({
            where: { tenantId: LIVE },
            create: { tenantId: LIVE, ...off, ...modes },
            update: { ...off, ...modes },
        });
        const error = await refusedSwitch();
        expect(error.message).toContain('Directory write policy');
        expect(error.message).toContain(`${LIVE} (${direction})`);
        expect(error.details).toMatchObject({
            reason: 'EDITION_SWITCH_NOT_CLEAR',
            connections: [],
            identityAutomation: [{ workspace: LIVE, directions: [direction] }],
        });
        await prisma.tenantSecuritySettings.update({ where: { tenantId: LIVE }, data: off });
    });

    it('explicit module mode refuses it for good, and says so', async () => {
        const slug = `edition-explicit-${SUITE}`;
        orgIds[slug] = (await prisma.organization.create({ data: { name: slug, slug, modulePolicy: 'EXPLICIT' } })).id;
        const res = await post(slug, { edition: 'AUDIT' });
        expect(res.status).toBe(409);
        const { error } = (await res.json()) as { error: { message: string; details: Record<string, unknown> } };
        expect(error.message).toContain('explicit module mode, which cannot be undone');
        expect(error.details).toMatchObject({ reason: 'EDITION_SWITCH_NOT_CLEAR', explicitModuleMode: true });
    });

    it('goes through once everything is cleared, and stating AUDIT again stays allowed whatever was set up since', async () => {
        expect((await post(SETUP, { edition: 'AUDIT' })).status).toBe(200);
        expect(await readTenantEdition({ tenantId: LIVE })).toBe('AUDIT');

        await prisma.integrationConnection.updateMany({ where: { tenantId: LIVE }, data: { isEnabled: true } });
        const again = await post(SETUP, { edition: 'AUDIT' });
        expect(again.status).toBe(200);
        expect(await again.json()).toMatchObject({ edition: 'AUDIT', changed: false });

        // Moving back is never held up.
        expect((await post(SETUP, { edition: 'COMPLIANCE' })).status).toBe(200);
    });
});

describe('reading by the organization a workspace row names', () => {
    it('reads the whole product with no organization, at no cost', async () => {
        expect(await readTenantEdition({ organizationId: null })).toBe('COMPLIANCE');
        expect(await readTenantEdition({ organizationId: undefined })).toBe('COMPLIANCE');
    });

    it('reads the organization\'s edition, and the narrower one for an organization that cannot be read', async () => {
        expect(await readTenantEdition({ organizationId: orgIds[OTHER] })).toBe('COMPLIANCE');
        expect(await readTenantEdition({ organizationId: `missing-${SUITE}` })).toBe('AUDIT');
    });
});
