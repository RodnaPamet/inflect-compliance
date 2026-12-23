/**
 * Integration Connection Management API
 *
 * GET    /api/t/[tenantSlug]/admin/integrations — list connections (secrets masked)
 * POST   /api/t/[tenantSlug]/admin/integrations — create/update connection
 * PUT    /api/t/[tenantSlug]/admin/integrations — validate connection
 * DELETE /api/t/[tenantSlug]/admin/integrations — disable connection
 *
 * Admin-only. Secrets are encrypted at rest (AES-256-GCM).
 * Secrets are NEVER returned after creation — only a masked status.
 */
import { NextRequest } from 'next/server';
import { requirePermission } from '@/lib/security/permission-middleware';
import { withApiErrorHandling } from '@/lib/errors/api';
import {
    listIntegrationConnections,
    upsertIntegrationConnection,
    removeIntegrationConnection,
    listAvailableProvidersFor,
    updateConnectionTestStatus,
    testConnectionCredentials,
} from '@/app-layer/usecases/integrations';
import { listProvidersHeldFromCaller } from '@/app-layer/usecases/identity-connection-trust';
import { registry } from '@/app-layer/integrations/registry';
import { jsonResponse } from '@/lib/api-response';
import { publicBaseUrl } from '@/lib/http/public-base-url';
import { SaveIntegrationConnectionSchema } from '@/app-layer/schemas/integration-connection.schemas';

/**
 * The connection fields this endpoint serves, named here and nowhere else.
 *
 * DELIBERATELY A SECOND LIST. `listIntegrationConnections` already has a
 * Prisma `select`, and deriving this from that select would give exactly zero
 * protection: a column added there would flow straight through. The whole
 * value of a response projection is that it is written independently, so a
 * column added to the query — or to the model, if the query ever grows a
 * relation include or drops back to a default select — cannot reach a client
 * because somebody widened a read.
 *
 * Today the two lists agree, so this changes nothing on the wire. That is the
 * intended state: this is a fence, and a fence that moves nothing on the day
 * it is built is the only kind worth having.
 *
 * `configJson` is on it, and stays on it: the admin form reads
 * `conn.configJson` to populate the edit dialog, so dropping it would silently
 * blank every config field on edit. `authFailedAt` / `authFailureReason` are
 * on it because the usecase selects them for H1-3 and three provider modules
 * name this endpoint as where an operator reads that reason.
 *
 * What is NOT on it, and must never be: `secretEncrypted`, `syncCursor`,
 * `syncLockedAt`, `syncPassStartedAt`, `tenantId`.
 */
const CONNECTION_RESPONSE_FIELDS = [
    'id',
    'provider',
    'name',
    'isEnabled',
    'configJson',
    'lastTestedAt',
    'lastTestStatus',
    'authFailedAt',
    'authFailureReason',
    // #3672 — the accountable owner (integration passport P11), so the page an
    // ADMIN sets it on shows who it is. An id, never a person's details.
    'ownerUserId',
    'createdAt',
    'updatedAt',
    '_count',
    // Whether the connection stores a secret at all, read by the usecase
    // without reading the secret (#4581).
    'hasSecret',
] as const;

/**
 * GET — list all integration connections for this tenant.
 * Secrets are never included. Returns provider metadata too.
 */
export const GET = withApiErrorHandling(
    requirePermission('admin.manage', async (req: NextRequest, _routeArgs, ctx) => {

    const connections = await listIntegrationConnections(ctx) as Array<Record<string, unknown>>;

    // Build webhook endpoint URL for display
    const baseUrl = publicBaseUrl(req);

    return jsonResponse({
        connections: connections.map((c: Record<string, unknown>) => {
            const projected: Record<string, unknown> = {};
            for (const field of CONNECTION_RESPONSE_FIELDS) {
                // Copied only when PRESENT, so the payload keeps the shape it
                // had rather than gaining `undefined` keys for anything a
                // future narrower select stops returning.
                if (field in c) projected[field] = c[field];
            }
            return {
                ...projected,
                // A mask when a secret is stored, `none` when there is none
                // (an internal check). Never the secret.
                secretStatus: c.hasSecret === true ? '••••••••' : 'none',
                webhookUrl: `${baseUrl}/api/integrations/webhooks/${c.provider}`,
            };
        }),
        // Per workspace (#5964): the Anthropic workspace only while the
        // Managed Agents switch is on for it.
        availableProviders: await listAvailableProvidersFor(ctx),
        webhookBaseUrl: `${baseUrl}/api/integrations/webhooks`,
        // The providers this caller is refused connecting or switching on now,
        // so the page does not offer it.
        heldProviders: await listProvidersHeldFromCaller(ctx),
    });
    }),
);

/**
 * POST — create or update an integration connection.
 * Secrets are encrypted before storage. Plaintext is never persisted.
 */
export const POST = withApiErrorHandling(
    requirePermission('admin.manage', async (req: NextRequest, _routeArgs, ctx) => {

    // Zod, so a name carrying a control character or a lone surrogate is a 400
    // before anything is written (#5317). `name` may be left out of an UPDATE:
    // a stored label is left alone, and the enable action and an unchanged
    // edit do not resend it. See SaveIntegrationConnectionSchema.
    const body = SaveIntegrationConnectionSchema.parse(await req.json());

    // Validate provider exists in registry
    if (!registry.getProvider(body.provider)) {
        return jsonResponse({
            error: `Unknown provider: ${body.provider}`,
            availableProviders: registry.listProviderIds(),
        }, { status: 400 });
    }

    const connection = await upsertIntegrationConnection(ctx, {
        id: body.id,
        provider: body.provider,
        name: body.name,
        configJson: body.configJson ?? undefined,
        secrets: body.secrets ?? undefined,
        isEnabled: body.isEnabled,
    });

    // Return connection WITHOUT secrets
    return jsonResponse({
        id: connection.id,
        provider: connection.provider,
        name: connection.name,
        isEnabled: connection.isEnabled,
        createdAt: connection.createdAt,
        updatedAt: connection.updatedAt,
        secretStatus: body.secrets ? 'configured' : 'unchanged',
        warning: body.secrets ? 'Secrets have been encrypted and stored. They cannot be retrieved.' : undefined,
    }, { status: body.id ? 200 : 201 });
    }),
);

/**
 * PUT — validate/test an integration connection.
 * Tests connectivity without saving changes.
 */
export const PUT = withApiErrorHandling(
    requirePermission('admin.manage', async (req: NextRequest, _routeArgs, ctx) => {

    const body = await req.json() as {
        connectionId?: string;
        provider: string;
        configJson?: Record<string, unknown>;
        secrets?: Record<string, unknown>;
    };

    if (!body.provider) {
        return jsonResponse({ error: 'provider is required' }, { status: 400 });
    }

    // Delegates rather than validating inline, because testing a SAVED
    // connection needs the stored secrets — which live encrypted on the row and
    // are never sent back to this client. Reading them is usecase work.
    const result = await testConnectionCredentials(ctx, {
        connectionId: body.connectionId,
        provider: body.provider,
        configJson: body.configJson,
        secrets: body.secrets,
    });

    return jsonResponse({
        valid: result.valid,
        error: result.error,
        testedAt: new Date().toISOString(),
    });
    }),
);

/**
 * DELETE — disable an integration connection.
 */
export const DELETE = withApiErrorHandling(
    requirePermission('admin.manage', async (req: NextRequest, _routeArgs, ctx) => {

    const { connectionId } = await req.json() as { connectionId: string };
    if (!connectionId) {
        return jsonResponse({ error: 'connectionId required' }, { status: 400 });
    }

    await removeIntegrationConnection(ctx, connectionId);

    return jsonResponse({ ok: true });
    }),
);
