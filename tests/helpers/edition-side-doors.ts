/**
 * Every side-door route and page, the door it is, and the file that refuses
 * it in the audit edition. Shared by `tests/unit/edition-route-walk.test.ts`,
 * which proves each entry's refusal is real and that every route of a
 * side-door directory is classified here, and by
 * `tests/helpers/module-ownership.ts`, which reads each route's door for the
 * legacy access baseline.
 */
import type { EditionSideDoor } from '@/lib/edition/edition';

/**
 * Each side-door route or page, the door it is, and the file that refuses it.
 * The refusal is a call naming the door: `sideDoorTenantWhere('door')`,
 * `tenantRefusesSideDoor(…, 'door')` or `editionAdmitsSideDoor(…, 'door')`.
 */
export const SIDE_DOORS: ReadonlyArray<{ readonly route: RegExp; readonly door: EditionSideDoor; readonly refusedIn: string }> = [
    { route: /^src\/app\/api\/mcp\/(route|token\/route)\.ts$/, door: 'mcp', refusedIn: 'src/lib/mcp/auth.ts' },
    {
        route: /^src\/app\/api\/mcp\/(entra-grant|entra-service-principal)\/route\.ts$/,
        door: 'integration-inbound',
        refusedIn: 'src/app-layer/usecases/entra-grant-auth.ts',
    },
    {
        route: /^src\/app\/api\/a2a\/\[tenantSlug\]\/(\.well-known\/.*|agent-card\.json)\/route\.ts$/,
        door: 'a2a',
        refusedIn: 'src/app-layer/usecases/a2a-agent-card.ts',
    },
    {
        route: /^src\/app\/api\/a2a\/\[tenantSlug\]\/(route|rest\/.*\/route|peers\/.*\/route)\.ts$/,
        door: 'a2a',
        refusedIn: 'src/app-layer/usecases/a2a-inbound.ts',
    },
    { route: /^src\/app\/api\/a2a\/\[tenantSlug\]\/token\/route\.ts$/, door: 'a2a', refusedIn: 'src/app-layer/usecases/a2a-host-consumer-token.ts' },
    {
        route: /^src\/app\/api\/agent365\/\[tenantSlug\]\/messages\/route\.ts$/,
        door: 'agent365-message',
        refusedIn: 'src/app-layer/usecases/agent-365-messages.ts',
    },
    {
        route: /^src\/app\/api\/a2a\/\[tenantSlug\]\/invitations\/route\.ts$/,
        door: 'a2a',
        refusedIn: 'src/app-layer/usecases/peer-invitations.ts',
    },
    { route: /^src\/app\/(api\/)?trust\/.*\.tsx?$/, door: 'trust-center', refusedIn: 'src/lib/trust-center/gated.ts' },
    { route: /^src\/app\/trust\/.*\.tsx?$/, door: 'trust-center', refusedIn: 'src/lib/trust-center/public.ts' },
    {
        route: /^src\/app\/(api\/)?vendor-assessment\/.*\.tsx?$/,
        door: 'vendor-assessment',
        refusedIn: 'src/lib/security/external-assessment-access.ts',
    },
    { route: /^src\/app\/api\/webhooks\/sharepoint\/route\.ts$/, door: 'integration-inbound', refusedIn: 'src/app/api/webhooks/sharepoint/route.ts' },
    {
        route: /^src\/app\/api\/integrations\/webhooks\/\[provider\]\/route\.ts$/,
        door: 'integration-inbound',
        refusedIn: 'src/app-layer/usecases/webhook-processor.ts',
    },
    ...(['workday', 'orangehrm', 'sharepoint', 'mcp-server'] as const).map((p) => ({
        route: new RegExp(`^src/app/api/integrations/${p}/callback/route\\.ts$`),
        door: 'integration-inbound' as const,
        refusedIn: `src/app/api/integrations/${p}/callback/route.ts`,
    })),
    {
        route: /^src\/app\/api\/integrations\/agent-365\/work-iq\/callback\/route\.ts$/,
        door: 'integration-inbound',
        refusedIn: 'src/app/api/integrations/agent-365/work-iq/callback/route.ts',
    },
    { route: /^src\/app\/api\/t\/\[tenantSlug\]\/devices\/report\/route\.ts$/, door: 'device-report', refusedIn: 'src/lib/auth/device-token-auth.ts' },
];

/** The door a route or page file is, or undefined for none. Two doors on one file throw. */
export function sideDoorOf(rel: string): EditionSideDoor | undefined {
    const doors = new Set(SIDE_DOORS.filter((d) => d.route.test(rel)).map((d) => d.door));
    if (doors.size > 1) throw new Error(`${rel} matches two side doors: ${[...doors].join(', ')}`);
    return [...doors][0];
}
