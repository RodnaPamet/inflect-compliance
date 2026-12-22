/**
 * A CONNECTION TEST SENDS A STORED SECRET ONLY WHERE IT WAS SAVED FOR.
 *
 * Testing a saved connection may use the stored secret, because the form never
 * gets it back and cannot resend it. The host it goes to is then the stored
 * one: a test that names another host asks for the secret to be typed again,
 * and is made with what was typed alone.
 */
import { randomUUID } from 'node:crypto';

const safeFetchMock = jest.fn();
jest.mock('@/app-layer/automation/webhook-safety', () => ({
    ...jest.requireActual('@/app-layer/automation/webhook-safety'),
    safeFetch: (...a: unknown[]) => safeFetchMock(...a),
}));

import { prismaTestClient } from '../helpers/db';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { createStubHandler } from '../../packages/sap-mcp-stub/src/handler';
import { createTenantWithDek } from '@/lib/security/tenant-key-manager';
import { testConnectionCredentials, upsertIntegrationConnection } from '@/app-layer/usecases/integrations';
import { ValidationError } from '@/lib/errors/types';
import type { RequestContext } from '@/app-layer/types';

const prisma = prismaTestClient();
const SUITE = `conn-test-dest-${randomUUID().slice(0, 8)}`;
const TENANT = `${SUITE}-tenant`;
const USER = `${SUITE}-user`;
const SAVED_URL = 'https://sap-stub.example.test/mcp';
const OTHER_URL = 'https://elsewhere.example.test/mcp';
const STORED = 'Bearer stored-fixture-value-41c8'; // pragma: allowlist secret — a fixture
const TYPED = 'Bearer typed-fixture-value-77d0'; // pragma: allowlist secret — a fixture

const ctx = (): RequestContext =>
    ({
        requestId: randomUUID(),
        userId: USER,
        tenantId: TENANT,
        role: 'ADMIN',
        permissions: { canRead: true, canWrite: true, canAdmin: true, canAudit: true },
        appPermissions: {},
    }) as unknown as RequestContext;

/** Every request that left: where it went and the credential it carried. */
let sent: Array<{ url: string; authorization: string | undefined }>;

beforeAll(async () => {
    await prisma.user.create({ data: { id: USER, email: `${USER}@example.test`, name: USER } });
    await createTenantWithDek({ id: TENANT, name: TENANT, slug: TENANT });
    await prisma.tenantMembership.create({
        // ADMIN: the last-OWNER trigger would refuse the teardown of an OWNER.
        data: { tenantId: TENANT, userId: USER, role: 'ADMIN', status: 'ACTIVE' },
    });
});

afterAll(async () => {
    await deleteAuditRowsForTenants(prisma, [TENANT]);
    await prisma.integrationConnection.deleteMany({ where: { tenantId: TENANT } });
    await prisma.tenantMembership.deleteMany({ where: { tenantId: TENANT } });
    await prisma.tenant.deleteMany({ where: { id: TENANT } });
    await prisma.user.deleteMany({ where: { id: USER } });
    await prisma.$disconnect();
});

beforeEach(() => {
    jest.clearAllMocks();
    sent = [];
    const handler = createStubHandler();
    safeFetchMock.mockImplementation((url: string, init?: { body?: unknown; headers?: unknown }) => {
        const headers = new Headers((init?.headers ?? {}) as Record<string, string>);
        sent.push({ url: String(url), authorization: headers.get('authorization') ?? undefined });
        return handler(url, init);
    });
});

async function savedConnection(): Promise<string> {
    const row = await upsertIntegrationConnection(ctx(), {
        provider: 'mcp-server',
        name: `stub ${randomUUID().slice(0, 8)}`,
        configJson: { url: SAVED_URL },
        secrets: { authorization: STORED },
    });
    return row.id;
}

describe('testing a saved connection', () => {
    it('uses the stored secret when the address is the saved one', async () => {
        const connectionId = await savedConnection();
        const result = await testConnectionCredentials(ctx(), {
            connectionId,
            provider: 'mcp-server',
            configJson: { url: SAVED_URL },
        });

        expect(result.valid).toBe(true);
        expect(sent.length).toBeGreaterThan(0);
        expect(sent.every((r) => r.url === SAVED_URL && r.authorization === STORED)).toBe(true);
    });

    it.each([
        ['no secret', {}],
        ['a blank secret', { authorization: '   ' }],
        ['only another secret left blank', { refreshToken: '' }],
    ])('refuses another address with %s, and nothing is sent', async (_label, secrets) => {
        const connectionId = await savedConnection();
        const attempt = testConnectionCredentials(ctx(), {
            connectionId,
            provider: 'mcp-server',
            configJson: { url: OTHER_URL },
            secrets,
        });

        await expect(attempt).rejects.toBeInstanceOf(ValidationError);
        await expect(attempt).rejects.toMatchObject({
            details: { reason: 'STORED_CREDENTIAL_HOST_CHANGED', field: 'url' },
        });
        expect(sent).toEqual([]);
    });

    it('tests another address with the typed secret alone, never the stored one', async () => {
        const connectionId = await savedConnection();
        await testConnectionCredentials(ctx(), {
            connectionId,
            provider: 'mcp-server',
            configJson: { url: OTHER_URL },
            secrets: { authorization: TYPED },
        });

        expect(sent.length).toBeGreaterThan(0);
        expect(sent.every((r) => r.url === OTHER_URL && r.authorization === TYPED)).toBe(true);
    });
});

describe('a test runs the checks a save runs', () => {
    it('refuses a config key the provider does not declare', async () => {
        await expect(
            testConnectionCredentials(ctx(), {
                provider: 'mcp-server',
                configJson: { url: SAVED_URL, notAField: 'x' },
                secrets: { authorization: TYPED },
            }),
        ).rejects.toThrow(/notAField/);
        expect(sent).toEqual([]);
    });

    it('refuses an address the save would refuse', async () => {
        await expect(
            testConnectionCredentials(ctx(), {
                provider: 'mcp-server',
                configJson: { url: 'http://sap-stub.example.test/mcp' },
                secrets: { authorization: TYPED },
            }),
        ).rejects.toBeInstanceOf(ValidationError);
        expect(sent).toEqual([]);
    });

    it('refuses an address sent as a secret', async () => {
        const connectionId = await savedConnection();
        await expect(
            testConnectionCredentials(ctx(), {
                connectionId,
                provider: 'mcp-server',
                configJson: { url: SAVED_URL },
                secrets: { url: OTHER_URL },
            }),
        ).rejects.toBeInstanceOf(ValidationError);
        expect(sent).toEqual([]);
    });
});

describe('a BambooHR company domain is where its key goes', () => {
    it('asks for the key again when the domain changes, on a test and on a save', async () => {
        const row = await upsertIntegrationConnection(ctx(), {
            provider: 'bamboohr',
            name: `hr ${randomUUID().slice(0, 8)}`,
            configJson: { subdomain: 'acme' },
            secrets: { apiKey: 'stored-hr-fixture' }, // pragma: allowlist secret — a fixture
        });
        const changed = { configJson: { subdomain: 'othercompany' } };

        await expect(
            testConnectionCredentials(ctx(), { connectionId: row.id, provider: 'bamboohr', ...changed }),
        ).rejects.toMatchObject({ details: { reason: 'STORED_CREDENTIAL_HOST_CHANGED', field: 'subdomain' } });
        await expect(
            upsertIntegrationConnection(ctx(), { id: row.id, provider: 'bamboohr', ...changed }),
        ).rejects.toMatchObject({ details: { reason: 'STORED_CREDENTIAL_HOST_CHANGED', field: 'subdomain' } });
        expect(sent).toEqual([]);
    });
});

describe('whose account at the vendor a credential is presented to', () => {
    // Nothing leaves the process, whatever the usecase decides.
    const fetchMock = jest.fn(async () => {
        throw new Error('no network in this test');
    });
    let fetchSpy: jest.SpyInstance;
    beforeEach(() => {
        fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(fetchMock);
    });
    afterEach(() => fetchSpy.mockRestore());

    it.each([
        ['workday', { host: 'wd2-impl-services1.workday.com', clientId: 'client-1', reportPath: 'svc/Roster' }, 'tenant'],
        ['entra-id', { clientId: 'client-1' }, 'tenantId'],
    ])('%s asks for the credential again when it changes, on a test and on a save', async (provider, config, field) => {
        const row = await upsertIntegrationConnection(ctx(), {
            provider,
            name: `${provider} ${randomUUID().slice(0, 8)}`,
            configJson: { ...config, [field]: 'acme' },
            secrets: { clientSecret: 'stored-account-fixture' }, // pragma: allowlist secret — a fixture
            isEnabled: false,
        });
        const changed = { configJson: { ...config, [field]: 'othercompany' } };
        const refused = { details: { reason: 'STORED_CREDENTIAL_HOST_CHANGED', field } };

        await expect(
            testConnectionCredentials(ctx(), { connectionId: row.id, provider, ...changed }),
        ).rejects.toMatchObject(refused);
        await expect(
            upsertIntegrationConnection(ctx(), { id: row.id, provider, ...changed, isEnabled: false }),
        ).rejects.toMatchObject(refused);
        expect(fetchMock).not.toHaveBeenCalled();

        const saved = await upsertIntegrationConnection(ctx(), {
            id: row.id,
            provider,
            ...changed,
            secrets: { clientSecret: 'typed-account-fixture' }, // pragma: allowlist secret — a fixture
            isEnabled: false,
        });
        expect(saved.configJson).toMatchObject({ [field]: 'othercompany' });
    });
});
