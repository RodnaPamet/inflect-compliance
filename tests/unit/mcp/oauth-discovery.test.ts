/**
 * How a client finds out how to authenticate to /api/mcp (#6120): RFC 9728
 * protected-resource metadata, RFC 8414 authorization-server metadata, and the
 * token endpoint accepting RFC 8693's form encoding.
 */
const mockEnv: Record<string, string | undefined> = { APP_URL: 'https://app.inflect.example' };
jest.mock('@/env', () => ({ env: mockEnv }));
jest.mock('@/lib/observability', () => ({
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
const mockEnforce = jest.fn((_req: unknown, _scope: unknown) => ({ key: 'k', result: { allowed: true } }));
jest.mock('@/lib/security/rate-limit-middleware', () => ({
    enforceRateLimit: (req: unknown, scope: unknown) => mockEnforce(req, scope),
}));

import { NextRequest } from 'next/server';

import * as bareResource from '@/app/.well-known/oauth-protected-resource/route';
import * as mcpResource from '@/app/.well-known/oauth-protected-resource/api/mcp/route';
import * as authServer from '@/app/.well-known/oauth-authorization-server/route';
import { isPublicPath } from '@/lib/auth/guard';
import { TOKEN_EXCHANGE_GRANT_TYPE } from '@/lib/mcp/token-exchange';
import { wwwAuthenticateChallenge } from '@/lib/mcp/oauth-metadata';

const get = (path: string, host = 'attacker.example') => new NextRequest(new URL(path, `https://${host}`));

beforeEach(() => mockEnforce.mockClear());

describe('protected-resource metadata (RFC 9728)', () => {
    it.each([
        ['the path-inserted location', mcpResource, '/.well-known/oauth-protected-resource/api/mcp'],
        ['the bare location', bareResource, '/.well-known/oauth-protected-resource'],
    ])('names /api/mcp and its authorization server, at %s', async (_label, route, path) => {
        const res = route.GET(get(path));
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({
            resource: 'https://app.inflect.example/api/mcp',
            authorization_servers: ['https://app.inflect.example'],
            bearer_methods_supported: ['header'],
            resource_name: 'Inflect Compliance MCP server',
        });
        expect(res.headers.get('access-control-allow-origin')).toBe('*');
        expect(mockEnforce).toHaveBeenCalledTimes(1);
    });

    it('names the configured host, whatever Host the request carried', async () => {
        const body = (await mcpResource.GET(get('/.well-known/oauth-protected-resource/api/mcp', 'evil.example')).json()) as {
            resource: string;
        };
        expect(body.resource.startsWith('https://app.inflect.example/')).toBe(true);
    });
});

describe('authorization-server metadata (RFC 8414)', () => {
    it('advertises token exchange at /api/mcp/token, and nothing it does not do', async () => {
        const res = authServer.GET(get('/.well-known/oauth-authorization-server'));
        expect(await res.json()).toEqual({
            issuer: 'https://app.inflect.example',
            token_endpoint: 'https://app.inflect.example/api/mcp/token',
            grant_types_supported: [TOKEN_EXCHANGE_GRANT_TYPE],
            token_endpoint_auth_methods_supported: ['none'],
            response_types_supported: [],
        });
    });
});

describe('the challenge a 401 carries (RFC 9728 §5.1)', () => {
    it('points at the protected-resource metadata', () => {
        expect(wwwAuthenticateChallenge('https://app.inflect.example')).toBe(
            'Bearer resource_metadata="https://app.inflect.example/.well-known/oauth-protected-resource/api/mcp"',
        );
    });
});

describe('the edge', () => {
    it.each([
        '/.well-known/oauth-protected-resource',
        '/.well-known/oauth-protected-resource/api/mcp',
        '/.well-known/oauth-authorization-server',
    ])('opens %s', (path) => {
        expect(isPublicPath(path)).toBe(true);
    });

    it.each(['/.well-known/oauth-protected-resource/api/other', '/.well-known/oauth-authorization-serverx', '/.well-known/openid-configuration'])(
        'and nothing beside it: %s',
        (path) => {
            expect(isPublicPath(path)).toBe(false);
        },
    );
});
