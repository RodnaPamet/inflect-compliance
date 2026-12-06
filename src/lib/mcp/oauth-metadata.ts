/**
 * How a client finds out how to authenticate to `/api/mcp` (#6120, owner
 * decision 2026-12-05: advertise only, no new grant flow).
 *
 * MCP's authorization specification is OAuth 2.1, and a client that follows it
 * discovers everything from two documents:
 *
 *   - the protected-resource metadata (RFC 9728), served at
 *     `/.well-known/oauth-protected-resource/api/mcp` and at the bare
 *     `/.well-known/oauth-protected-resource`, naming the authorization server;
 *   - the authorization-server metadata (RFC 8414), served at
 *     `/.well-known/oauth-authorization-server`, naming the token endpoint.
 *
 * A 401 from `/api/mcp` carries `WWW-Authenticate: Bearer resource_metadata="…"`
 * pointing at the first, so a client that was never configured can find its way.
 *
 * What they advertise is what exists, and no more. The one grant is RFC 8693
 * token exchange at `/api/mcp/token`: the subject token is a workspace API key
 * (`iflk_`), and the answer is a short-lived token bound to the tools it names.
 * There is no authorization endpoint, no consent screen, no dynamic client
 * registration and no refresh token, so none is advertised.
 *
 * Every URL comes from `publicBaseUrl`, which takes `APP_URL` when it is set: a
 * request cannot choose the host these documents name.
 *
 * PURE apart from the origin it is handed.
 */
import { TOKEN_EXCHANGE_GRANT_TYPE } from './token-exchange';

export const MCP_RESOURCE_PATH = '/api/mcp';
export const MCP_TOKEN_PATH = '/api/mcp/token';
export const PROTECTED_RESOURCE_METADATA_PATH = '/.well-known/oauth-protected-resource';
export const AUTHORIZATION_SERVER_METADATA_PATH = '/.well-known/oauth-authorization-server';


/** Where the protected-resource metadata for `/api/mcp` lives (RFC 9728 §3.1). */
export function resourceMetadataUrl(origin: string): string {
    return `${origin}${PROTECTED_RESOURCE_METADATA_PATH}${MCP_RESOURCE_PATH}`;
}

/** RFC 9728 protected-resource metadata for `/api/mcp`. */
export function protectedResourceMetadata(origin: string): Record<string, unknown> {
    return {
        resource: `${origin}${MCP_RESOURCE_PATH}`,
        authorization_servers: [origin],
        bearer_methods_supported: ['header'],
        resource_name: 'Inflect Compliance MCP server',
    };
}

/** RFC 8414 authorization-server metadata: the token-exchange endpoint and nothing else. */
export function authorizationServerMetadata(origin: string): Record<string, unknown> {
    return {
        issuer: origin,
        token_endpoint: `${origin}${MCP_TOKEN_PATH}`,
        grant_types_supported: [TOKEN_EXCHANGE_GRANT_TYPE],
        // The subject token is the credential: no client authentication.
        token_endpoint_auth_methods_supported: ['none'],
        // REQUIRED by RFC 8414 §2. There is no authorization endpoint, so no
        // response type is supported.
        response_types_supported: [],
    };
}

/** The challenge a 401 from `/api/mcp` carries (RFC 9728 §5.1). */
export function wwwAuthenticateChallenge(origin: string): string {
    return `Bearer resource_metadata="${resourceMetadataUrl(origin)}"`;
}
