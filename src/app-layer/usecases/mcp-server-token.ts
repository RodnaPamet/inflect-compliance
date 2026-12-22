/**
 * MINT THE TOKEN THE GRANT ENDPOINT AUTHENTICATES (#3330).
 *
 * ═══ WHY A MINT ACTION RATHER THAN A TEXT FIELD ═══
 *
 * #3323 made the endpoint authenticate `Bearer <connectionId>.<secret>`. The
 * provider declares `authorization` as free text, so wiring it by hand means:
 * create the connection with the field empty, find its id, invent a random
 * secret with no guidance on length or alphabet, concatenate the two, and edit
 * the connection again. Steps two and four are a chicken-and-egg the token
 * shape creates — the id does not exist until the row does — and the invented
 * secret is where a weak one enters, silently and permanently. **Nothing in
 * this system would notice a four-character secret.**
 *
 * That matters because this is the whole security boundary for a publicly
 * reachable origin. A boundary whose strength depends on an operator inventing
 * a random string by hand has an unmeasured weakest point.
 *
 * ═══ STORED TWICE: SEALED TO SEND, HASHED TO RECOGNISE ═══
 *
 * The dispatch SENDS the value, so it must be recoverable: it is sealed under
 * the tenant DEK in the connection's secrets, and anybody with the database and
 * the KEK can read it back. Showing it once therefore reduces the number of
 * COPIES; it does not make the secret unrecoverable, and claiming otherwise in
 * the UI would be a false assurance.
 *
 * Its DIGEST goes in `outboundTokenHash`, which this function alone writes. The
 * sealed copy shares a field with the connection form, so it cannot say who put
 * it there; the digest can. `authenticateGrantCaller` admits a token only when
 * both agree, so a value typed into the form is never a credential for these
 * endpoints, and typing over an issued one ends it. The endpoint's path is in
 * the digest, so a token issued for one endpoint is not one for the other.
 *
 * ═══ ONLY FOR OUR OWN ENDPOINTS, ON THIS DEPLOYMENT ═══
 *
 * A connection naming any other address is refused: the token would be sent
 * there and mean nothing.
 *
 * ═══ NO PREVIOUS-VALUE WINDOW, AND WHY NONE IS NEEDED ═══
 *
 * `verifyPlatformApiKey` keeps `PLATFORM_ADMIN_API_KEY_PREVIOUS` valid for a
 * window so rotation has no gap, and #3330 asks whether to copy it. It is not
 * needed here, for a structural reason rather than a judgement:
 *
 *   there is only ONE copy of this secret. The dispatch reads
 *   `secrets.authorization` off the connection and sends it; the endpoint reads
 *   the same field off the same row and compares. Rotation is a single row
 *   update that changes both sides at the same instant.
 *
 * A previous-value window exists to cover the interval where one side has been
 * updated and the other has not. There is no such interval here, so the window
 * would add a second acceptable secret to the boundary and buy nothing.
 */
import { randomBytes } from 'node:crypto';

import { runInTenantContext } from '@/lib/db-context';
import { sealTenantSecret, openTenantSecret } from '@/lib/security/tenant-sealed';
import { assertCanAdmin } from '../policies/common';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, conflict } from '@/lib/errors/types';
import { outboundEndpointOf, outboundTokenHash } from '@/lib/integrations/outbound-endpoint';
import { MCP_SERVER_PROVIDER_ID } from '@/app-layer/integrations/providers/mcp-server-provider';
import type { RequestContext } from '../types';

/**
 * 32 bytes, base64url.
 *
 * Declared as a constant and asserted by a test rather than inlined, because
 * "how long is the secret" is the one property of this boundary an operator
 * cannot inspect and a reviewer should not have to count characters for.
 */
export const GRANT_TOKEN_SECRET_BYTES = 32;

/** Why a mint was refused, each fixed by a different action. */
export type MintRefusal =
    | { readonly kind: 'not_found' }
    | { readonly kind: 'wrong_provider'; readonly provider: string }
    | { readonly kind: 'oauth_configured' }
    /** The connection calls something other than one of our own endpoints here. */
    | { readonly kind: 'not_own_endpoint' };

export function describeMintRefusal(r: MintRefusal): string {
    switch (r.kind) {
        case 'not_found':
            return 'That connection does not exist in this workspace.';
        case 'wrong_provider':
            return (
                `That connection is a ${r.provider} connection, not an MCP server one. `
                + 'This token is only read by the MCP server grant endpoint.'
            );
        case 'oauth_configured':
            return (
                'This connection is configured for OAuth (tenantId, clientId, clientSecret and '
                + 'refreshToken), so the dispatch mints an access token and never sends the '
                + 'static Authorization secret. A token minted here would therefore never be '
                + 'presented, and every grant would be refused as a credential mismatch. '
                + 'Clear the OAuth fields to use a static token, or leave this connection on '
                + 'OAuth and do not mint one.'
            );
        case 'not_own_endpoint':
            return (
                'This connection does not call one of Inflect\'s own endpoints on this deployment, '
                + 'so a token issued here would mean nothing to the server it is sent to. Set the '
                + 'connection\'s URL to the endpoint first.'
            );
        default: {
            const unreachable: never = r;
            return unreachable;
        }
    }
}

export type MintOutcome =
    /** The plaintext, for a caller inside the server. The route does not send it on. */
    | { readonly ok: true; readonly token: string; readonly rotated: boolean }
    | { readonly ok: false; readonly refusal: MintRefusal };

/**
 * Generate, store and return the connection's grant token.
 *
 * Running it twice is the rotation path: the second call overwrites the first
 * and the old value stops working the moment the row is written — see the
 * header for why that needs no overlap window.
 */
export async function mintMcpServerToken(
    ctx: RequestContext,
    connectionId: string,
    /** Where this deployment is reached from outside (`publicBaseUrl`). */
    deploymentUrl: string,
): Promise<MintOutcome> {
    assertCanAdmin(ctx);

    const row = await runInTenantContext(ctx, (db) =>
        db.integrationConnection.findFirst({
            where: { id: connectionId, tenantId: ctx.tenantId },
            select: {
                id: true,
                provider: true,
                secretEncrypted: true,
                configJson: true,
                updatedAt: true,
            },
        }),
    );
    if (!row) return { ok: false, refusal: { kind: 'not_found' } };
    if (row.provider !== MCP_SERVER_PROVIDER_ID) {
        return { ok: false, refusal: { kind: 'wrong_provider', provider: row.provider } };
    }
    const endpoint = outboundEndpointOf(row.configJson);
    if (!endpoint || endpoint.origin !== new URL(deploymentUrl).origin) {
        return { ok: false, refusal: { kind: 'not_own_endpoint' } };
    }

    // MERGE, never replace. A connection's secrets are one JSON blob and this
    // field is one key in it; writing a fresh object would silently drop
    // whatever else is stored there.
    let secrets: Record<string, unknown> = {};
    if (row.secretEncrypted) {
        try {
            secrets = JSON.parse(await openTenantSecret(ctx.tenantId, row.secretEncrypted)) as Record<string, unknown>;
        } catch {
            // A secret blob that will not decrypt must NOT be overwritten with a
            // fresh one: that would destroy whatever it holds in order to add a
            // field. The operator needs to fix the key, not lose the row.
            throw badRequest(
                'This connection\'s stored secrets could not be decrypted, so a token cannot be '
                    + 'added without discarding them. Check DATA_ENCRYPTION_KEY before retrying.',
            );
        }
    }

    // REFUSED, not warned. `authorizationFor` returns the static header ONLY
    // when no OAuth field is present — if any of the four is set it mints an
    // access token instead and `secrets.authorization` is never read. So a
    // token minted onto an OAuth connection is a credential that is stored,
    // compared against, and never sent: every grant would fail as a mismatch,
    // and the cause would be invisible from either side.
    //
    // ALL FOUR, ACROSS BOTH PLACES, and this is the half I got wrong first.
    // `authorizationFor`'s trigger is
    //
    //     const tenantId     = str(config.tenantId);       // configJson
    //     const clientId     = str(config.clientId);       // configJson
    //     const clientSecret = str(secrets.clientSecret);
    //     const refreshToken = str(secrets.refreshToken);
    //     if (tenantId || clientId || clientSecret || refreshToken) { …OAuth… }
    //
    // so TWO of the four live on `configJson`, not in the secret blob. Checking
    // only the secrets passes a connection whose config names a tenant and a
    // client — which is the shape the one real `mcp-server` connection in
    // production actually has — and that connection would then be minted a
    // token it can never present. Worse, with the OAuth branch triggered and
    // its secrets absent, `authorizationFor` throws
    // "partly configured for OAuth" and never reaches the static header at all.
    const cfg = (row.configJson ?? {}) as Record<string, unknown>;
    const set = (v: unknown) => typeof v === 'string' && v.trim() !== '';
    const oauthField =
        set(cfg.tenantId) || set(cfg.clientId) || set(secrets.clientSecret) || set(secrets.refreshToken);
    if (oauthField) return { ok: false, refusal: { kind: 'oauth_configured' } };

    const rotated = typeof secrets.authorization === 'string' && secrets.authorization !== '';
    // The CONNECTION ID is part of the token because it is what the endpoint
    // looks the row up by; the secret half is what it compares. Composed here
    // so the operator never has to concatenate anything.
    //
    // ═══ THE `Bearer ` PREFIX IS PART OF THE STORED VALUE ═══
    //
    // `secrets.authorization` is the COMPLETE header value, not the credential
    // inside it. Both halves of the dispatch say so:
    //
    //     // mcp/client.ts
    //     ...(opts.authorization ? { Authorization: opts.authorization } : {}),
    //     // mcp/token.ts — the static path returns it VERBATIM
    //     const staticHeader = str(secrets.authorization);
    //     return staticHeader || undefined;
    //     // mcp/token.ts — and the OAuth path adds the scheme itself
    //     return `Bearer ${minted.accessToken}`;
    //
    // So a value stored without the scheme is sent as `Authorization: cm1a2b…`,
    // and `parseToken` at the endpoint requires `^Bearer\s+` and refuses it as
    // malformed. MEASURED end to end: the dispatch settled FAILED with "The
    // prior-state read could not be run" and the 401 was invisible from the
    // journal — the two halves had been tested only in isolation, and
    // `authenticateGrantCaller` STRIPS a leading `Bearer ` from the stored
    // value, so the reading side tolerates both forms and hid the asymmetry.
    const secret = randomBytes(GRANT_TOKEN_SECRET_BYTES).toString('base64url');
    const token = `Bearer ${row.id}.${secret}`;
    const secretEncrypted = await sealTenantSecret(
        ctx.tenantId,
        JSON.stringify({ ...secrets, authorization: token }),
    );

    await runInTenantContext(ctx, async (db) => {
        // CONDITIONAL on the row that was read. The address the token is issued
        // for and the secrets it is merged into were decided from it, so a save
        // that landed in between must not receive a token for its old address.
        const written = await db.integrationConnection.updateMany({
            where: { id: row.id, tenantId: ctx.tenantId, updatedAt: row.updatedAt },
            data: { secretEncrypted, outboundTokenHash: outboundTokenHash(endpoint.path, secret) },
        });
        if (written.count !== 1) {
            throw conflict('The connection changed while the token was being issued. Try again.');
        }
        // The EVENT, never the value. An audit row quoting the token would put a
        // second permanent copy of it in a table built never to be deleted —
        // and `AuditLog` outlives the connection, so rotating would not remove
        // it.
        await logEvent(db, ctx, {
            action: rotated ? 'MCP_GRANT_TOKEN_ROTATED' : 'MCP_GRANT_TOKEN_MINTED',
            entityType: 'IntegrationConnection',
            entityId: row.id,
            detailsJson: {
                category: 'access',
                operation: 'grant',
                summary: rotated
                    ? 'Outbound endpoint token issued, replacing the stored credential'
                    : 'Outbound endpoint token issued',
                provider: row.provider,
                endpoint: endpoint.path,
                // The LENGTH, which is a property of the policy rather than of
                // the secret, so an auditor can see a weak one was not accepted.
                secretBytes: GRANT_TOKEN_SECRET_BYTES,
                rotated,
            },
        });
    });

    return { ok: true, token, rotated };
}

/** What a connection holds for the Inflect endpoint it calls. */
export type OutboundTokenState = 'ISSUED' | 'NOT_ISSUED';

/**
 * Whether the credential a connection would SEND is one Inflect issued for the
 * endpoint it calls, by the endpoint's own rule. Null for a connection that
 * calls anything else, where there is nothing to issue.
 *
 * Decided from the stored secret and not from the digest alone: typing over an
 * issued token, or pointing the connection at the other endpoint, ends it and
 * leaves the digest behind. The secret never leaves this function.
 */
export async function readOutboundTokenState(
    ctx: RequestContext,
    connectionId: string,
): Promise<OutboundTokenState | null> {
    assertCanAdmin(ctx);
    const row = await runInTenantContext(ctx, (db) =>
        db.integrationConnection.findFirst({
            where: { id: connectionId, tenantId: ctx.tenantId, provider: MCP_SERVER_PROVIDER_ID },
            select: { configJson: true, secretEncrypted: true, outboundTokenHash: true },
        }),
    );
    const endpoint = row ? outboundEndpointOf(row.configJson) : null;
    if (!row || !endpoint) return null;
    if (!row.secretEncrypted || !row.outboundTokenHash) return 'NOT_ISSUED';

    let authorization: unknown;
    try {
        authorization = (
            JSON.parse(await openTenantSecret(ctx.tenantId, row.secretEncrypted)) as Record<string, unknown>
        ).authorization;
    } catch {
        // Unreadable here is unreadable at the endpoint, which refuses it.
        return 'NOT_ISSUED';
    }
    const prefix = `Bearer ${connectionId}.`;
    if (typeof authorization !== 'string' || !authorization.startsWith(prefix)) return 'NOT_ISSUED';
    const secret = authorization.slice(prefix.length);
    return outboundTokenHash(endpoint.path, secret) === row.outboundTokenHash ? 'ISSUED' : 'NOT_ISSUED';
}
