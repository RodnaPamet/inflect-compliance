/**
 * Who may choose the HR system the identity lifecycle believes.
 *
 * The leaver pass disables accounts, and the joiner pass creates them, on what
 * the workspace's HRIS connection reports. So while either direction of the
 * directory write policy is above DISABLED, deciding WHICH HR system that is
 * takes the key that sets the policy, `admin.tenant_lifecycle`. No API-key
 * scope carries it.
 *
 * Only the choice of feed is held. Naming a connection, its write-back opt-in,
 * preparing one switched off, syncing, testing and switching one off stay with
 * `admin.manage`. Switching off is the brake: it puts no other feed in place,
 * because switching one on is what is held.
 *
 * @module usecases/hris-feed-trust
 */
import { runInTenantReadContext, type PrismaTx } from '@/lib/db-context';
import { appendAuditEntry } from '@/lib/audit';
import { forbidden } from '@/lib/errors/types';
import { HRIS_FEED_IS_OWNER_TIER } from '@/lib/integrations/config-form-values';

import { HRIS_PROVIDERS, isHrisProviderId } from '../integrations/providers/hris';
import { WRITE_BACK_ENABLED_FIELD } from '../integrations/providers/hris/write-back';
import type { RequestContext } from '../types';
import { readIdentityWritePolicyIn } from './identity-write-policy';

/**
 * Configuration that does not decide whom the lifecycle believes. Every other
 * key does, so a field a provider gains later is held until it is listed here.
 */
const NOT_A_TRUST_FIELD: ReadonlySet<string> = new Set([WRITE_BACK_ENABLED_FIELD]);

/** At most one is enabled in a healthy workspace; more than one is shown too. */
const HRIS_FEEDS_SHOWN = 10;

/** The name a new credential is reported under; the value never leaves the save. */
const CREDENTIAL = 'credential';

function comparable(value: unknown): string {
    if (value !== null && typeof value === 'object') return JSON.stringify(value);
    return String(value ?? '').trim();
}

const asConfig = (value: unknown): Record<string, unknown> =>
    value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

/**
 * What a save changes about the feed the lifecycle believes: `isEnabled` when
 * it switches a connection on, each changed or dropped configuration field, and
 * `credential` when one is supplied. Empty for a provider that is not an HRIS.
 *
 * A stored connection is compared whether or not it is switched on, so the one
 * an owner switches back on is the one they knew.
 */
export function hrisFeedTrustChanges(input: {
    provider: string;
    stored: { isEnabled: boolean; configJson: unknown } | null;
    willBeEnabled: boolean;
    /** The configuration the row will hold, or `undefined` when the save leaves it alone. */
    nextConfig: unknown;
    suppliesCredential: boolean;
}): string[] {
    if (!isHrisProviderId(input.provider)) return [];
    const { stored } = input;
    const changed: string[] = [];
    if (input.willBeEnabled && !stored?.isEnabled) changed.push('isEnabled');
    if (!stored) return changed;

    if (input.nextConfig !== undefined) {
        const before = asConfig(stored.configJson);
        const after = asConfig(input.nextConfig);
        for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
            if (NOT_A_TRUST_FIELD.has(key)) continue;
            if (comparable(before[key]) !== comparable(after[key])) changed.push(key);
        }
    }
    if (input.suppliesCredential) changed.push(CREDENTIAL);
    return changed;
}

/** Whether changing the HR feed is held for an owner, and this caller is not one. */
export async function hrisFeedIsHeldFrom(db: PrismaTx, ctx: RequestContext): Promise<boolean> {
    if (ctx.appPermissions?.admin?.tenant_lifecycle) return false;
    const policy = await readIdentityWritePolicyIn(db, ctx.tenantId);
    return policy.leaver.mode !== 'DISABLED' || policy.joiner.mode !== 'DISABLED';
}

/** The same answer for the integrations page, which offers what a save accepts. */
export async function isHrisFeedHeldFromCaller(ctx: RequestContext): Promise<boolean> {
    return runInTenantReadContext(ctx, (db) => hrisFeedIsHeldFrom(db, ctx));
}

/**
 * Refuse a change of feed the caller may not make. `fields` is what
 * `hrisFeedTrustChanges` found, or the credential an authorization replaces.
 */
export async function assertMayChangeHrisFeed(
    db: PrismaTx,
    ctx: RequestContext,
    change: { connectionId: string | null; fields: readonly string[] },
): Promise<void> {
    if (change.fields.length === 0) return;
    if (!(await hrisFeedIsHeldFrom(db, ctx))) return;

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
            reason: HRIS_FEED_IS_OWNER_TIER.toLowerCase(),
            required: 'admin.tenant_lifecycle',
            fields,
        },
    }).catch(() => undefined);
    throw forbidden(
        'Only an owner can change which HR system this workspace believes while its directory write policy is on.',
        { reason: HRIS_FEED_IS_OWNER_TIER, fields },
    );
}

/** An OAuth authorization replaces the credential the feed is read with. */
export async function assertMayAuthorizeHrisFeed(
    db: PrismaTx,
    ctx: RequestContext,
    connectionId: string,
): Promise<void> {
    await assertMayChangeHrisFeed(db, ctx, { connectionId, fields: [CREDENTIAL] });
}

/**
 * The HRIS connections switched on now: whom the lifecycle believes. Shown to
 * the owner who sets the write policy, because raising it is what gives this
 * feed its effect.
 */
export async function listEnabledHrisFeeds(
    ctx: RequestContext,
): Promise<Array<{ name: string; provider: string }>> {
    return runInTenantReadContext(ctx, (db) =>
        db.integrationConnection.findMany({
            where: { tenantId: ctx.tenantId, provider: { in: [...HRIS_PROVIDERS] }, isEnabled: true },
            select: { name: true, provider: true },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            take: HRIS_FEEDS_SHOWN,
        }),
    );
}
