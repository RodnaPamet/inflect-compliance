/**
 * Who may choose the systems the identity lifecycle reads and writes.
 *
 * The leaver pass disables accounts, and the joiner pass creates them, on what
 * the workspace's HRIS connection reports and through its Active Directory or
 * Entra ID connection. So while either direction of the directory write policy
 * is above DISABLED, deciding WHICH systems those are, and whether Inflect may
 * write to one, takes the key that sets the policy, `admin.tenant_lifecycle`.
 * No API-key scope carries it.
 *
 * Only that choice is held. Naming a connection, the settings its own checks
 * use, an HR system's write-back opt-in, preparing one switched off, syncing,
 * testing, taking a write permission away and switching one off stay with
 * `admin.manage`. The last two are the brakes: neither puts anything else in
 * place, because granting and switching on are what is held.
 *
 * @module usecases/identity-connection-trust
 */
import { runInTenantReadContext, type PrismaTx } from '@/lib/db-context';
import { appendAuditEntry } from '@/lib/audit';
import { forbidden } from '@/lib/errors/types';
import { IDENTITY_CONNECTION_IS_OWNER_TIER } from '@/lib/integrations/config-form-values';

import { isWritableIdentityProvider, WRITABLE_IDENTITY_PROVIDERS } from '../integrations/identity-writable-providers';
import {
    AD_WRITE_FLAG_FIELD,
    readAdDirectionWritesEnabled,
} from '../integrations/providers/active-directory/write-direction';
import {
    ENTRA_WRITE_FLAG_FIELD,
    readDirectionWritesEnabled as readEntraDirectionWritesEnabled,
} from '../integrations/providers/entra-id/write-direction';
import { HRIS_PROVIDERS, isHrisProviderId } from '../integrations/providers/hris';
import { WRITE_BACK_ENABLED_FIELD } from '../integrations/providers/hris/write-back';
import type { RequestContext } from '../types';
import { readIdentityWritePolicyIn } from './identity-write-policy';

/**
 * Configuration that decides neither whom the lifecycle believes nor where it
 * writes. Every other key does, so a field a provider gains later is held until
 * it is listed here.
 */
const NOT_A_TRUST_FIELD: ReadonlySet<string> = new Set([
    WRITE_BACK_ENABLED_FIELD,
    // What a directory's own posture checks report. No pass reads them.
    'adminGroups',
    'dormantDays',
    'enrichFederation',
    'enrichMfa',
    'maxAdmins',
]);

/** The permissions to write to a directory: granting one is held, withdrawing one is not. */
const WRITE_GRANT_FIELDS: ReadonlySet<string> = new Set([
    ...Object.values(AD_WRITE_FLAG_FIELD),
    ...Object.values(ENTRA_WRITE_FLAG_FIELD),
]);

/** A healthy workspace has one of each; more than one is shown too. */
const CONNECTIONS_SHOWN = 10;

/** The name a new credential is reported under; the value never leaves the save. */
const CREDENTIAL = 'credential';

function comparable(value: unknown): string {
    if (value !== null && typeof value === 'object') return JSON.stringify(value);
    return String(value ?? '').trim();
}

const asConfig = (value: unknown): Record<string, unknown> =>
    value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

function decidesTrust(key: string, before: unknown, after: unknown): boolean {
    if (NOT_A_TRUST_FIELD.has(key)) return false;
    // Read as the writers read it, `=== true`: a stored "true" grants nothing,
    // so making it `true` is a grant.
    if (WRITE_GRANT_FIELDS.has(key)) return after === true && before !== true;
    return comparable(before) !== comparable(after);
}

/**
 * What a save changes about the systems the lifecycle acts on: `isEnabled` when
 * it switches a connection on, each changed or dropped configuration field,
 * each write permission it grants, and `credential` when one is supplied. Empty
 * for a provider the passes neither read a roster from nor write to.
 *
 * A stored connection is compared whether or not it is switched on, so the one
 * an owner switches back on is the one they knew.
 */
export function identityTrustChanges(input: {
    provider: string;
    stored: { isEnabled: boolean; configJson: unknown } | null;
    willBeEnabled: boolean;
    /** The configuration the row will hold, or `undefined` when the save leaves it alone. */
    nextConfig: unknown;
    suppliesCredential: boolean;
}): string[] {
    if (!isHrisProviderId(input.provider) && !isWritableIdentityProvider(input.provider)) return [];
    const { stored } = input;
    const changed: string[] = [];
    if (input.willBeEnabled && !stored?.isEnabled) changed.push('isEnabled');
    if (!stored) return changed;

    if (input.nextConfig !== undefined) {
        const before = asConfig(stored.configJson);
        const after = asConfig(input.nextConfig);
        for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
            if (decidesTrust(key, before[key], after[key])) changed.push(key);
        }
    }
    if (input.suppliesCredential) changed.push(CREDENTIAL);
    return changed;
}

/** Whether that choice is held for an owner now, and this caller is not one. */
export async function identityConnectionsAreHeldFrom(db: PrismaTx, ctx: RequestContext): Promise<boolean> {
    if (ctx.appPermissions?.admin?.tenant_lifecycle) return false;
    const policy = await readIdentityWritePolicyIn(db, ctx.tenantId);
    return policy.leaver.mode !== 'DISABLED' || policy.joiner.mode !== 'DISABLED';
}

/**
 * The providers this caller may not connect or switch on now, for the
 * integrations page, which offers what a save accepts.
 */
export async function listProvidersHeldFromCaller(ctx: RequestContext): Promise<string[]> {
    const held = await runInTenantReadContext(ctx, (db) => identityConnectionsAreHeldFrom(db, ctx));
    return held ? [...HRIS_PROVIDERS, ...WRITABLE_IDENTITY_PROVIDERS] : [];
}

/**
 * Refuse a change the caller may not make. `fields` is what
 * `identityTrustChanges` found, or the credential an authorization replaces.
 */
export async function assertMayChangeIdentityConnection(
    db: PrismaTx,
    ctx: RequestContext,
    change: { connectionId: string | null; fields: readonly string[] },
): Promise<void> {
    if (change.fields.length === 0) return;
    if (!(await identityConnectionsAreHeldFrom(db, ctx))) return;

    const fields = [...change.fields];
    await appendAuditEntry({
        tenantId: ctx.tenantId,
        userId: ctx.userId,
        actorType: ctx.apiKeyId ? 'API_KEY' : 'USER',
        entity: change.connectionId ? 'IntegrationConnection' : 'Tenant',
        entityId: change.connectionId ?? ctx.tenantId,
        action: 'AUTHZ_DENIED',
        requestId: ctx.requestId,
        detailsJson: {
            category: 'access',
            event: 'authz_denied',
            reason: IDENTITY_CONNECTION_IS_OWNER_TIER.toLowerCase(),
            required: 'admin.tenant_lifecycle',
            fields,
        },
    }).catch(() => undefined);
    throw forbidden(
        'Only an owner can change which HR system or directory this workspace acts on while its directory write policy is on.',
        { reason: IDENTITY_CONNECTION_IS_OWNER_TIER, fields },
    );
}

/** An OAuth authorization replaces the credential the HR feed is read with. */
export async function assertMayAuthorizeHrisFeed(
    db: PrismaTx,
    ctx: RequestContext,
    connectionId: string,
): Promise<void> {
    await assertMayChangeIdentityConnection(db, ctx, { connectionId, fields: [CREDENTIAL] });
}

/**
 * What the lifecycle acts on now: the HRIS connections switched on, and the
 * directories switched on with the writes each one permits. Shown to the owner
 * who sets the write policy, because raising it is what gives them their effect
 * and an admin may have set them up while it was off.
 */
export async function listEnabledIdentityConnections(ctx: RequestContext): Promise<{
    hrisFeeds: Array<{ name: string; provider: string }>;
    directories: Array<{ name: string; provider: string; leaverWrites: boolean; joinerWrites: boolean }>;
}> {
    return runInTenantReadContext(ctx, async (db) => {
        const oldestFirst = [{ createdAt: 'asc' as const }, { id: 'asc' as const }];
        const hrisFeeds = await db.integrationConnection.findMany({
            where: { tenantId: ctx.tenantId, provider: { in: [...HRIS_PROVIDERS] }, isEnabled: true },
            orderBy: oldestFirst,
            take: CONNECTIONS_SHOWN,
            select: { name: true, provider: true },
        });
        const directories = await db.integrationConnection.findMany({
            where: { tenantId: ctx.tenantId, provider: { in: [...WRITABLE_IDENTITY_PROVIDERS] }, isEnabled: true },
            orderBy: oldestFirst,
            take: CONNECTIONS_SHOWN,
            select: { name: true, provider: true, configJson: true },
        });
        return {
            hrisFeeds,
            directories: directories.map(({ name, provider, configJson }) => {
                const config = asConfig(configJson);
                const permits = provider === 'entra-id' ? readEntraDirectionWritesEnabled : readAdDirectionWritesEnabled;
                return {
                    name,
                    provider,
                    leaverWrites: permits(config, 'leaver'),
                    joinerWrites: permits(config, 'joiner'),
                };
            }),
        };
    });
}
