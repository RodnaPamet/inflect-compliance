/**
 * Who may choose the HR system the identity lifecycle believes.
 *
 * The leaver and joiner passes act on what the HRIS connection reports. While
 * either direction of the identity write policy is above Disabled, an act that
 * changes which HR system that is — switching a connection on, or changing its
 * address, report, identifiers or credential — takes the key that sets the
 * policy (`admin.tenant_lifecycle`). Everything else about the connection, and
 * switching it off, stays with the admins who run it.
 */
import type { PrismaClient } from '@prisma/client';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { openTenantSecret, sealTenantSecret } from '@/lib/security/tenant-sealed';
import type { RequestContext } from '@/app-layer/types';
import '@/app-layer/integrations/bootstrap';

const mockWorkdayExchange = jest.fn();
jest.mock('@/app-layer/integrations/providers/workday/token', () => ({
    ...jest.requireActual('@/app-layer/integrations/providers/workday/token'),
    exchangeCodeForWorkdayToken: (...a: unknown[]) => mockWorkdayExchange(...a),
}));
const mockOrangeExchange = jest.fn();
jest.mock('@/app-layer/integrations/providers/orangehrm/token', () => ({
    ...jest.requireActual('@/app-layer/integrations/providers/orangehrm/token'),
    exchangeCodeForOrangeHrmToken: (...a: unknown[]) => mockOrangeExchange(...a),
}));

import { removeIntegrationConnection, upsertIntegrationConnection } from '@/app-layer/usecases/integrations';
import { listEnabledIdentityConnections, listProvidersHeldFromCaller } from '@/app-layer/usecases/identity-connection-trust';
import { completeWorkdayConsent, workdayConsentTarget } from '@/app-layer/usecases/workday-connection-consent';
import {
    completeOrangeHrmConsent,
    orangeHrmConsentTarget,
} from '@/app-layer/usecases/orangehrm-connection-consent';

const prisma: PrismaClient = prismaTestClient();

const TENANT = 'hris-feed-trust';
const CALLER_EMAIL = 'caller@hris-feed-trust.test';
const REFUSED = { status: 403, details: { reason: 'IDENTITY_CONNECTION_IS_OWNER_TIER' } };

let userId: string;

const as = (role: 'OWNER' | 'ADMIN', over: Partial<RequestContext> = {}): RequestContext =>
    makeRequestContext(role, { tenantId: TENANT, tenantSlug: TENANT, userId, ...over });

type Mode = 'DISABLED' | 'DRY_RUN' | 'PROPOSE' | 'AUTOMATIC';
async function setLadder(modes: { leaver?: Mode; joiner?: Mode }) {
    const data = {
        identityLeaverMode: modes.leaver ?? 'DISABLED',
        identityJoinerMode: modes.joiner ?? 'DISABLED',
    } as const;
    await prisma.tenantSecuritySettings.upsert({
        where: { tenantId: TENANT },
        create: { tenantId: TENANT, ...data },
        update: data,
    });
}

const WORKDAY_CONFIG = {
    host: 'acme.workday.com',
    tenant: 'acme',
    clientId: 'client-1',
    reportPath: '/ccx/service/customreport2/acme/hr/Roster',
};
const ORANGE_CONFIG = { baseUrl: 'https://acme.orangehrm.com', clientId: 'client-1' };

async function seedConnection(over: {
    provider?: string;
    configJson?: Record<string, string | boolean>;
    secrets?: Record<string, string>;
    isEnabled?: boolean;
} = {}): Promise<string> {
    const row = await prisma.integrationConnection.create({
        data: {
            tenantId: TENANT,
            provider: over.provider ?? 'workday',
            name: 'HR feed',
            configJson: over.configJson ?? WORKDAY_CONFIG,
            secretEncrypted: await sealTenantSecret(
                TENANT,
                JSON.stringify(over.secrets ?? { clientSecret: 'stored-secret' }),
            ),
            isEnabled: over.isEnabled ?? true,
        },
        select: { id: true },
    });
    return row.id;
}

const readRow = (id: string) => prisma.integrationConnection.findUniqueOrThrow({ where: { id } });
const denials = () =>
    prisma.auditLog.findMany({ where: { tenantId: TENANT, action: 'AUTHZ_DENIED' }, orderBy: { createdAt: 'asc' } });

/** The act is refused, changes nothing on the connection, and leaves one audit row. */
async function expectRefused(act: () => Promise<unknown>, fields: string[], id?: string) {
    const before = id ? await readRow(id) : null;
    await expect(act()).rejects.toMatchObject({ ...REFUSED, details: { ...REFUSED.details, fields } });
    if (id) expect(await readRow(id)).toEqual(before);
    else expect(await prisma.integrationConnection.count({ where: { tenantId: TENANT } })).toBe(0);
    const rows = await denials();
    expect(rows).toHaveLength(1);
    expect(rows[0].detailsJson).toMatchObject({
        category: 'access',
        event: 'authz_denied',
        reason: 'identity_connection_is_owner_tier',
        required: 'admin.tenant_lifecycle',
        fields,
    });
    expect(JSON.stringify(rows[0])).not.toMatch(/typed-secret|stored-secret/);
}

async function clearRows() {
    await prisma.integrationConnection.deleteMany({ where: { tenantId: TENANT } });
    await prisma.tenantSecuritySettings.deleteMany({ where: { tenantId: TENANT } });
    await deleteAuditRowsForTenants(prisma, [TENANT]);
}

beforeAll(async () => {
    await clearRows();
    await prisma.tenant.deleteMany({ where: { id: TENANT } });
    await prisma.tenant.create({ data: { id: TENANT, name: TENANT, slug: TENANT } });
    const emailHash = hashForLookup(CALLER_EMAIL);
    await prisma.user.deleteMany({ where: { emailHash } });
    userId = (await prisma.user.create({ data: { email: CALLER_EMAIL, emailHash } })).id;
});

beforeEach(async () => {
    await clearRows();
    mockWorkdayExchange.mockReset().mockResolvedValue({ accessToken: 'a', refreshToken: 'r', expiresAt: 1 });
    mockOrangeExchange.mockReset().mockResolvedValue({ accessToken: 'a', refreshToken: 'r', expiresAt: 1 });
});

afterAll(async () => {
    await clearRows();
    await prisma.tenant.deleteMany({ where: { id: TENANT } });
    await prisma.user.deleteMany({ where: { emailHash: hashForLookup(CALLER_EMAIL) } });
    await prisma.$disconnect();
});

const createEnabled = (ctx: RequestContext) =>
    upsertIntegrationConnection(ctx, {
        provider: 'bamboohr',
        name: 'HR feed',
        configJson: { subdomain: 'acme' },
        secrets: { apiKey: 'typed-secret' },
    });

describe('while the identity write policy is above Disabled', () => {
    it.each<[string, { leaver?: Mode; joiner?: Mode }]>([
        ['the leaver direction at Dry run', { leaver: 'DRY_RUN' }],
        ['the leaver direction at Automatic', { leaver: 'AUTOMATIC' }],
        ['the joiner direction alone', { joiner: 'DRY_RUN' }],
        // A retired stored rung reads as Dry run through the policy reader.
        ['a stored rung the ladder has retired', { leaver: 'PROPOSE' }],
    ])('an ADMIN may not connect an HR system with %s', async (_what, modes) => {
        await setLadder(modes);
        await expectRefused(() => createEnabled(as('ADMIN')), ['isEnabled']);
    });

    it('an API key may not either, whatever its scopes', async () => {
        await setLadder({ leaver: 'DRY_RUN' });
        await expectRefused(() => createEnabled(as('ADMIN', { apiKeyId: 'key-1' })), ['isEnabled']);
        expect((await denials())[0].actorType).toBe('API_KEY');
    });

    it('an ADMIN may not switch a connection back on, said or implied', async () => {
        await setLadder({ leaver: 'DRY_RUN' });
        const id = await seedConnection({ isEnabled: false });
        await expectRefused(
            () => upsertIntegrationConnection(as('ADMIN'), { id, provider: 'workday', isEnabled: true }),
            ['isEnabled'],
            id,
        );
        await deleteAuditRowsForTenants(prisma, [TENANT]);
        // An update that leaves `isEnabled` out switches the connection on.
        await expectRefused(
            () => upsertIntegrationConnection(as('ADMIN'), { id, provider: 'workday', name: 'Renamed' }),
            ['isEnabled'],
            id,
        );
    });

    it.each<[string, Record<string, string>]>([
        ['host', { host: 'other.workday.com' }],
        ['tenant', { tenant: 'other' }],
        ['clientId', { clientId: 'client-2' }],
        ['reportPath', { reportPath: '/ccx/service/customreport2/acme/hr/Other' }],
    ])('an ADMIN may not change %s', async (field, change) => {
        await setLadder({ joiner: 'AUTOMATIC' });
        const id = await seedConnection();
        await expectRefused(
            () =>
                upsertIntegrationConnection(as('ADMIN'), {
                    id,
                    provider: 'workday',
                    configJson: { ...WORKDAY_CONFIG, ...change },
                    secrets: { clientSecret: 'typed-secret' },
                }),
            [field, 'credential'],
            id,
        );
    });

    it('an ADMIN may not drop a field, or change the feed while it is switched off', async () => {
        await setLadder({ leaver: 'DRY_RUN' });
        const id = await seedConnection({ provider: 'bamboohr', configJson: { subdomain: 'acme' }, isEnabled: false });
        await expectRefused(
            () =>
                upsertIntegrationConnection(as('ADMIN'), {
                    id,
                    provider: 'bamboohr',
                    configJson: { subdomain: 'other' },
                    secrets: { apiKey: 'typed-secret' },
                    isEnabled: false,
                }),
            ['subdomain', 'credential'],
            id,
        );
        await deleteAuditRowsForTenants(prisma, [TENANT]);
        const { reportPath: _dropped, ...rest } = WORKDAY_CONFIG;
        const wd = await seedConnection({ isEnabled: false });
        await expectRefused(
            () => upsertIntegrationConnection(as('ADMIN'), { id: wd, provider: 'workday', configJson: rest, isEnabled: false }),
            ['reportPath'],
            wd,
        );
    });

    it('an ADMIN may not authorize the connection as another HR account', async () => {
        await setLadder({ leaver: 'DRY_RUN' });
        const wd = await seedConnection();
        await expectRefused(() => workdayConsentTarget(as('ADMIN'), wd), ['credential'], wd);
        await deleteAuditRowsForTenants(prisma, [TENANT]);
        await expectRefused(
            () => completeWorkdayConsent(as('ADMIN'), { connectionId: wd, code: 'c', redirectUri: 'https://x.test/cb' }),
            ['credential'],
            wd,
        );
        await deleteAuditRowsForTenants(prisma, [TENANT]);
        const ohrm = await seedConnection({ provider: 'orangehrm', configJson: ORANGE_CONFIG, isEnabled: false });
        await expectRefused(() => orangeHrmConsentTarget(as('ADMIN'), ohrm), ['credential'], ohrm);
        await deleteAuditRowsForTenants(prisma, [TENANT]);
        await expectRefused(
            () => completeOrangeHrmConsent(as('ADMIN'), { connectionId: ohrm, code: 'c', redirectUri: 'https://x.test/cb' }),
            ['credential'],
            ohrm,
        );
        // The code is not spent on a refused authorization.
        expect(mockWorkdayExchange).not.toHaveBeenCalled();
        expect(mockOrangeExchange).not.toHaveBeenCalled();
    });

    it('an OWNER may do all of it', async () => {
        await setLadder({ leaver: 'AUTOMATIC', joiner: 'AUTOMATIC' });
        const created = await createEnabled(as('OWNER'));
        expect(created.isEnabled).toBe(true);
        await removeIntegrationConnection(as('OWNER'), created.id);

        const id = await seedConnection({ isEnabled: false });
        const saved = await upsertIntegrationConnection(as('OWNER'), {
            id,
            provider: 'workday',
            configJson: { ...WORKDAY_CONFIG, host: 'other.workday.com' },
            secrets: { clientSecret: 'typed-secret' },
        });
        expect(saved).toMatchObject({ isEnabled: true, configJson: { host: 'other.workday.com' } });
        await completeWorkdayConsent(as('OWNER'), { connectionId: id, code: 'c', redirectUri: 'https://x.test/cb' });
        expect(JSON.parse(await openTenantSecret(TENANT, (await readRow(id)).secretEncrypted!))).toMatchObject({
            refreshToken: 'r',
        });
        expect(await denials()).toHaveLength(0);
    });

    it('an ADMIN still names it, saves it unchanged, sets write-back, prepares another and switches it off', async () => {
        await setLadder({ leaver: 'AUTOMATIC', joiner: 'AUTOMATIC' });
        const id = await seedConnection({ provider: 'orangehrm', configJson: ORANGE_CONFIG });
        const renamed = await upsertIntegrationConnection(as('ADMIN'), {
            id,
            provider: 'orangehrm',
            name: 'HR feed, Sofia',
            // As the form sends it: every field, unchanged ones included.
            configJson: { ...ORANGE_CONFIG, writeBackEnabled: true },
            isEnabled: true,
        });
        expect(renamed).toMatchObject({ name: 'HR feed, Sofia', configJson: { writeBackEnabled: true } });

        const draft = await upsertIntegrationConnection(as('ADMIN'), {
            provider: 'bamboohr',
            name: 'Next HR feed',
            configJson: { subdomain: 'acme' },
            isEnabled: false,
        });
        expect(draft.isEnabled).toBe(false);

        await removeIntegrationConnection(as('ADMIN'), id);
        expect((await readRow(id)).isEnabled).toBe(false);
        expect(await denials()).toHaveLength(0);
    });

    it('leaves a connection that is not an HR system to the ADMIN', async () => {
        await setLadder({ leaver: 'AUTOMATIC', joiner: 'AUTOMATIC' });
        const row = await upsertIntegrationConnection(as('ADMIN'), {
            provider: 'github',
            name: 'Code host',
            configJson: { owner: 'acme', repo: 'app' },
            secrets: { token: 'typed-secret' },
        });
        expect(row.isEnabled).toBe(true);
    });
});

describe('while both directions are Disabled', () => {
    it.each<[string, () => Promise<void>]>([
        ['with no settings row', async () => undefined],
        ['with both stored as Disabled', () => setLadder({})],
    ])('an ADMIN runs the HR connection %s', async (_what, arrange) => {
        await arrange();
        const created = await createEnabled(as('ADMIN'));
        await upsertIntegrationConnection(as('ADMIN'), {
            id: created.id,
            provider: 'bamboohr',
            configJson: { subdomain: 'other' },
            secrets: { apiKey: 'typed-secret-2' },
        });
        await removeIntegrationConnection(as('ADMIN'), created.id);
        const wd = await seedConnection();
        await completeWorkdayConsent(as('ADMIN'), { connectionId: wd, code: 'c', redirectUri: 'https://x.test/cb' });
        expect(await denials()).toHaveLength(0);
    });
});

describe('what the pages are told', () => {
    it('the integrations page: the HR systems a save would be held for, from this caller', async () => {
        expect(await listProvidersHeldFromCaller(as('ADMIN'))).toEqual([]);
        await setLadder({ joiner: 'DRY_RUN' });
        expect(await listProvidersHeldFromCaller(as('ADMIN'))).toEqual(
            expect.arrayContaining(['bamboohr', 'workday', 'orangehrm']),
        );
        expect(await listProvidersHeldFromCaller(as('OWNER'))).toEqual([]);
    });

    it('the write policy page: the HR system switched on, and no other connection', async () => {
        expect((await listEnabledIdentityConnections(as('OWNER'))).hrisFeeds).toEqual([]);
        await seedConnection();
        await seedConnection({ provider: 'orangehrm', configJson: ORANGE_CONFIG, isEnabled: false });
        await upsertIntegrationConnection(as('OWNER'), {
            provider: 'github',
            name: 'Code host',
            configJson: { owner: 'acme', repo: 'app' },
            secrets: { token: 'typed-secret' },
        });
        expect((await listEnabledIdentityConnections(as('OWNER'))).hrisFeeds).toEqual([
            { name: 'HR feed', provider: 'workday' },
        ]);
    });
});
