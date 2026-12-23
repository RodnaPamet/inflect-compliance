/**
 * Who may choose the directory the identity lifecycle writes to.
 *
 * The leaver pass disables accounts, and the joiner pass creates them, through
 * the workspace's Active Directory or Entra ID connection. While either
 * direction of the identity write policy is above Disabled, an act that changes
 * which directory that is, how it is reached, or whether Inflect may write to it
 * takes the key that sets the policy (`admin.tenant_lifecycle`). Everything else
 * about the connection, taking a write permission away, and switching the
 * connection off stay with the admins who run it.
 */
import type { PrismaClient } from '@prisma/client';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { sealTenantSecret } from '@/lib/security/tenant-sealed';
import type { RequestContext } from '@/app-layer/types';
import '@/app-layer/integrations/bootstrap';

import { listEnabledIdentityConnections, listProvidersHeldFromCaller } from '@/app-layer/usecases/identity-connection-trust';
import { removeIntegrationConnection, upsertIntegrationConnection } from '@/app-layer/usecases/integrations';

const prisma: PrismaClient = prismaTestClient();

const TENANT = 'directory-connection-trust';
const CALLER_EMAIL = 'caller@directory-connection-trust.test';
const REASON = 'IDENTITY_CONNECTION_IS_OWNER_TIER';

let userId: string;

const as = (role: 'OWNER' | 'ADMIN', over: Partial<RequestContext> = {}): RequestContext =>
    makeRequestContext(role, { tenantId: TENANT, tenantSlug: TENANT, userId, ...over });

type Mode = 'DISABLED' | 'DRY_RUN' | 'AUTOMATIC';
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

type Config = Record<string, string | boolean>;
const ENTRA_CONFIG: Config = { tenantId: 'directory-1', clientId: 'client-1' };
const AD_CONFIG: Config = {
    url: 'ldaps://dc1.corp.example.com:636',
    baseDN: 'DC=corp,DC=example,DC=com',
    createOU: 'OU=Starters,DC=corp,DC=example,DC=com',
};
const ENTRA_SECRET = { clientSecret: 'typed-secret' };
const AD_SECRETS = { bindDN: 'CN=svc,DC=corp', bindPassword: 'typed-secret' };

async function seedConnection(
    provider: string,
    configJson: Config,
    isEnabled = true,
    name = 'Directory',
): Promise<string> {
    const row = await prisma.integrationConnection.create({
        data: {
            tenantId: TENANT,
            provider,
            name,
            configJson,
            secretEncrypted: await sealTenantSecret(TENANT, JSON.stringify({ clientSecret: 'stored-secret' })),
            isEnabled,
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
    await expect(act()).rejects.toMatchObject({ status: 403, details: { reason: REASON, fields } });
    if (id) expect(await readRow(id)).toEqual(before);
    else expect(await prisma.integrationConnection.count({ where: { tenantId: TENANT } })).toBe(0);
    const rows = await denials();
    expect(rows).toHaveLength(1);
    expect(rows[0].detailsJson).toMatchObject({
        category: 'access',
        event: 'authz_denied',
        reason: REASON.toLowerCase(),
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

beforeEach(clearRows);

afterAll(async () => {
    await clearRows();
    await prisma.tenant.deleteMany({ where: { id: TENANT } });
    await prisma.user.deleteMany({ where: { emailHash: hashForLookup(CALLER_EMAIL) } });
    await prisma.$disconnect();
});

const createEnabled = (ctx: RequestContext, provider: 'entra-id' | 'active-directory' = 'entra-id') =>
    upsertIntegrationConnection(ctx, {
        provider,
        name: 'Directory',
        configJson: provider === 'entra-id' ? ENTRA_CONFIG : AD_CONFIG,
        secrets: provider === 'entra-id' ? ENTRA_SECRET : AD_SECRETS,
    });

describe('while the identity write policy is above Disabled', () => {
    it.each<[string, 'entra-id' | 'active-directory', { leaver?: Mode; joiner?: Mode }]>([
        ['Entra ID, the leaver direction at Dry run', 'entra-id', { leaver: 'DRY_RUN' }],
        ['Entra ID, the joiner direction alone', 'entra-id', { joiner: 'AUTOMATIC' }],
        ['Active Directory, the leaver direction at Automatic', 'active-directory', { leaver: 'AUTOMATIC' }],
    ])('an ADMIN may not connect %s', async (_what, provider, modes) => {
        await setLadder(modes);
        await expectRefused(() => createEnabled(as('ADMIN'), provider), ['isEnabled']);
    });

    it('an API key may not either, whatever its scopes', async () => {
        await setLadder({ leaver: 'DRY_RUN' });
        await expectRefused(() => createEnabled(as('ADMIN', { apiKeyId: 'key-1' })), ['isEnabled']);
        expect((await denials())[0].actorType).toBe('API_KEY');
    });

    it('an ADMIN may not switch a connection back on, said or implied', async () => {
        await setLadder({ leaver: 'DRY_RUN' });
        const id = await seedConnection('entra-id', ENTRA_CONFIG, false);
        await expectRefused(
            () => upsertIntegrationConnection(as('ADMIN'), { id, provider: 'entra-id', isEnabled: true }),
            ['isEnabled'],
            id,
        );
        await deleteAuditRowsForTenants(prisma, [TENANT]);
        await expectRefused(
            () => upsertIntegrationConnection(as('ADMIN'), { id, provider: 'entra-id', name: 'Renamed' }),
            ['isEnabled'],
            id,
        );
    });

    it.each<[string, string, Config, Config]>([
        ['entra-id', 'tenantId', ENTRA_CONFIG, { tenantId: 'directory-2' }],
        ['entra-id', 'clientId', ENTRA_CONFIG, { clientId: 'client-2' }],
        ['active-directory', 'url', AD_CONFIG, { url: 'ldaps://dc9.corp.example.com:636' }],
        ['active-directory', 'baseDN', AD_CONFIG, { baseDN: 'OU=Lab,DC=corp,DC=example,DC=com' }],
        ['active-directory', 'createOU', AD_CONFIG, { createOU: 'OU=Other,DC=corp,DC=example,DC=com' }],
        ['active-directory', 'allowSelfSignedTls', AD_CONFIG, { allowSelfSignedTls: true }],
    ])('an ADMIN may not change the %s %s', async (provider, field, stored, change) => {
        await setLadder({ joiner: 'AUTOMATIC' });
        const id = await seedConnection(provider, stored);
        await expectRefused(
            () =>
                upsertIntegrationConnection(as('ADMIN'), {
                    id,
                    provider,
                    configJson: { ...stored, ...change },
                    secrets: provider === 'entra-id' ? ENTRA_SECRET : AD_SECRETS,
                }),
            [field, 'credential'],
            id,
        );
    });

    it('an ADMIN may not replace the credential alone', async () => {
        await setLadder({ leaver: 'DRY_RUN' });
        const id = await seedConnection('entra-id', ENTRA_CONFIG);
        await expectRefused(
            () => upsertIntegrationConnection(as('ADMIN'), { id, provider: 'entra-id', secrets: ENTRA_SECRET }),
            ['credential'],
            id,
        );
    });

    it.each(['writesEnabled', 'joinerWritesEnabled'])('an ADMIN may not grant %s', async (flag) => {
        await setLadder({ leaver: 'DRY_RUN' });
        const grant = (id: string) => () =>
            upsertIntegrationConnection(as('ADMIN'), {
                id,
                provider: 'entra-id',
                configJson: { ...ENTRA_CONFIG, [flag]: true },
            });
        const off = await seedConnection('entra-id', { ...ENTRA_CONFIG, [flag]: false });
        await expectRefused(grant(off), [flag], off);
        await deleteAuditRowsForTenants(prisma, [TENANT]);
        // The writers read the flag strictly, so the stored text "true" was no grant.
        const text = await seedConnection('entra-id', { ...ENTRA_CONFIG, [flag]: 'true' }, true, 'Directory 2');
        await expectRefused(grant(text), [flag], text);
    });

    it('an ADMIN still names it, tunes its checks, takes write permission away and switches it off', async () => {
        await setLadder({ leaver: 'AUTOMATIC', joiner: 'AUTOMATIC' });
        const granted = { ...ENTRA_CONFIG, writesEnabled: true, joinerWritesEnabled: true };
        const id = await seedConnection('entra-id', granted);
        const tuned = await upsertIntegrationConnection(as('ADMIN'), {
            id,
            provider: 'entra-id',
            name: 'Directory, Sofia',
            // As the form sends it: every field, unchanged ones included.
            configJson: { ...granted, dormantDays: '60', maxAdmins: '4', enrichMfa: false, enrichFederation: false },
            isEnabled: true,
        });
        expect(tuned).toMatchObject({ name: 'Directory, Sofia', configJson: { writesEnabled: true, maxAdmins: '4' } });

        const narrowed = await upsertIntegrationConnection(as('ADMIN'), {
            id,
            provider: 'entra-id',
            configJson: { ...ENTRA_CONFIG, writesEnabled: false },
        });
        expect(narrowed.configJson).toEqual({ ...ENTRA_CONFIG, writesEnabled: false });

        const ad = await seedConnection('active-directory', AD_CONFIG);
        await upsertIntegrationConnection(as('ADMIN'), {
            id: ad,
            provider: 'active-directory',
            configJson: { ...AD_CONFIG, adminGroups: 'Domain Admins' },
        });
        await removeIntegrationConnection(as('ADMIN'), id);
        expect((await readRow(id)).isEnabled).toBe(false);

        const draft = await upsertIntegrationConnection(as('ADMIN'), {
            provider: 'active-directory',
            name: 'Next directory',
            configJson: AD_CONFIG,
            secrets: AD_SECRETS,
            isEnabled: false,
        });
        expect(draft.isEnabled).toBe(false);
        expect(await denials()).toHaveLength(0);
    });

    it('an OWNER may do all of it', async () => {
        await setLadder({ leaver: 'AUTOMATIC', joiner: 'AUTOMATIC' });
        const created = await createEnabled(as('OWNER'));
        const saved = await upsertIntegrationConnection(as('OWNER'), {
            id: created.id,
            provider: 'entra-id',
            configJson: { tenantId: 'directory-2', clientId: 'client-2', writesEnabled: true, joinerWritesEnabled: true },
            secrets: ENTRA_SECRET,
        });
        expect(saved).toMatchObject({ isEnabled: true, configJson: { tenantId: 'directory-2', writesEnabled: true } });
        expect(await denials()).toHaveLength(0);
    });

    it('leaves a directory no pass writes to with the ADMIN', async () => {
        await setLadder({ leaver: 'AUTOMATIC', joiner: 'AUTOMATIC' });
        const row = await upsertIntegrationConnection(as('ADMIN'), {
            provider: 'okta',
            name: 'Okta',
            configJson: { orgUrl: 'https://acme.okta.com' },
            secrets: { apiToken: 'typed-secret' },
        });
        expect(row.isEnabled).toBe(true);
    });
});

describe('while both directions are Disabled', () => {
    it('an ADMIN runs the directory connection, write permissions included', async () => {
        const created = await createEnabled(as('ADMIN'));
        const saved = await upsertIntegrationConnection(as('ADMIN'), {
            id: created.id,
            provider: 'entra-id',
            configJson: { tenantId: 'directory-2', clientId: 'client-2', writesEnabled: true },
            secrets: ENTRA_SECRET,
        });
        expect(saved.configJson).toMatchObject({ tenantId: 'directory-2', writesEnabled: true });
        await removeIntegrationConnection(as('ADMIN'), created.id);
        expect(await denials()).toHaveLength(0);
    });
});

describe('what the pages are told', () => {
    it('the integrations page: the directories a save would be held for, and no other', async () => {
        expect(await listProvidersHeldFromCaller(as('ADMIN'))).toEqual([]);
        await setLadder({ leaver: 'DRY_RUN' });
        const held = await listProvidersHeldFromCaller(as('ADMIN'));
        expect(held).toEqual(expect.arrayContaining(['active-directory', 'entra-id']));
        expect(held).not.toEqual(expect.arrayContaining(['okta']));
        expect(held).not.toEqual(expect.arrayContaining(['google-workspace']));
        expect(await listProvidersHeldFromCaller(as('OWNER'))).toEqual([]);
    });

    it('the write policy page: each directory switched on, and what it permits', async () => {
        await seedConnection('active-directory', { ...AD_CONFIG, writesEnabled: true }, false);
        expect((await listEnabledIdentityConnections(as('OWNER'))).directories).toEqual([]);
        await prisma.integrationConnection.deleteMany({ where: { tenantId: TENANT } });

        await seedConnection('active-directory', { ...AD_CONFIG, writesEnabled: true });
        await seedConnection('entra-id', { ...ENTRA_CONFIG, writesEnabled: true, joinerWritesEnabled: true });
        await seedConnection('okta', { orgUrl: 'https://acme.okta.com' });
        const { directories } = await listEnabledIdentityConnections(as('OWNER'));
        expect(directories).toHaveLength(2);
        expect(directories).toEqual(
            expect.arrayContaining([
                { name: 'Directory', provider: 'active-directory', leaverWrites: true, joinerWrites: false },
                { name: 'Directory', provider: 'entra-id', leaverWrites: true, joinerWrites: true },
            ]),
        );
    });
});
