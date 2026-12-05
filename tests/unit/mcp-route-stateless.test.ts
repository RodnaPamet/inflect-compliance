/**
 * `/api/mcp` speaks the stateless revision, 2026-07-28, beside the handshake
 * ones (#6119), through the REAL route and the REAL `withApiErrorHandling`
 * wrapper. Mocked: authentication, the tool funnel and the catalogue, so a
 * refusal is visible as "nothing was built and nothing ran".
 */
jest.mock('@/lib/mcp/auth', () => ({ verifyMcpCredential: jest.fn(), completeMcpAuthentication: jest.fn() }));
jest.mock('@/lib/mcp/argument-guard', () => ({ assertMcpArgumentsAllowed: jest.fn(async () => undefined) }));
jest.mock('@/lib/mcp/tools/registry', () => ({
    listReadToolDescriptors: jest.fn(() => [
        { name: 'list_risks', description: 'Risks', inputSchema: { type: 'object' } },
    ]),
    runReadTool: jest.fn(async () => ({ content: [{ type: 'text', text: '{"items":[]}' }] })),
    McpToolNotFoundError: class McpToolNotFoundError extends Error {},
}));
jest.mock('@/lib/mcp/tools/propose-tools', () => ({
    listProposeToolDescriptors: jest.fn(() => []),
    runProposeTool: jest.fn(),
    isProposeTool: jest.fn(() => false),
    McpProposeToolNotFoundError: class McpProposeToolNotFoundError extends Error {},
}));
jest.mock('@/lib/agentic/tool-manifest-store', () => ({
    approvedToolDescriptors: jest.fn(async (_tenantId: string, descriptors: unknown) => descriptors),
}));
jest.mock('@/lib/mcp/resources', () => ({
    listMcpResources: jest.fn(async () => []),
    readMcpResource: jest.fn(),
}));

import { NextRequest } from 'next/server';

import { POST } from '@/app/api/mcp/route';
import { completeMcpAuthentication, verifyMcpCredential } from '@/lib/mcp/auth';
import { runReadTool } from '@/lib/mcp/tools/registry';
import { ALL_PROTOCOL_VERSIONS, RpcErrorCode, SERVER_INFO } from '@/lib/mcp/protocol';

const mockComplete = completeMcpAuthentication as jest.Mock;
const mockRead = runReadTool as jest.Mock;

const MODERN = '2026-07-28';

beforeEach(() => {
    jest.clearAllMocks();
    const ctx = { requestId: 'req', tenantId: 'tenant-1', userId: 'user-1', role: 'EDITOR', apiKeyId: 'key-1' };
    (verifyMcpCredential as jest.Mock).mockResolvedValue({ keyCtx: ctx });
    mockComplete.mockResolvedValue({ ctx, invocation: { ctx } });
});

function post(body: unknown, headers: Record<string, string> = {}): NextRequest {
    return new NextRequest('http://localhost/api/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer iflk_test', ...headers },
        body: JSON.stringify(body),
    });
}

function stateless(method: string, params: Record<string, unknown> = {}, version = MODERN) {
    return {
        jsonrpc: '2.0',
        id: 7,
        method,
        params: {
            ...params,
            _meta: {
                'io.modelcontextprotocol/protocolVersion': version,
                'io.modelcontextprotocol/clientCapabilities': {},
            },
        },
    };
}

describe('/api/mcp — 2026-07-28', () => {
    it('answers a conforming tool call, with the stateless envelope', async () => {
        const res = await POST(
            post(stateless('tools/call', { name: 'list_risks', arguments: {} }), {
                'MCP-Protocol-Version': MODERN,
                'Mcp-Method': 'tools/call',
                'Mcp-Name': 'list_risks',
            }),
            {},
        );
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({
            jsonrpc: '2.0',
            id: 7,
            result: {
                content: [{ type: 'text', text: '{"items":[]}' }],
                resultType: 'complete',
                _meta: { 'io.modelcontextprotocol/serverInfo': SERVER_INFO },
            },
        });
        expect(mockRead).toHaveBeenCalledTimes(1);
    });

    it('answers server/discover with every version it serves', async () => {
        const res = await POST(
            post(stateless('server/discover'), { 'MCP-Protocol-Version': MODERN, 'Mcp-Method': 'server/discover' }),
            {},
        );
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.result.supportedVersions).toEqual([...ALL_PROTOCOL_VERSIONS]);
    });

    it('refuses a header that disagrees with the body with 400 and -32020, before building the invocation', async () => {
        const res = await POST(
            post(stateless('tools/call', { name: 'list_risks', arguments: {} }), {
                'MCP-Protocol-Version': MODERN,
                'Mcp-Method': 'tools/call',
                'Mcp-Name': 'list_controls',
            }),
            {},
        );
        expect(res.status).toBe(400);
        expect((await res.json()).error.code).toBe(RpcErrorCode.HeaderMismatch);
        expect(mockComplete).not.toHaveBeenCalled();
        expect(mockRead).not.toHaveBeenCalled();
    });

    it('refuses a version it does not serve with 400 and -32022, listing the ones it does', async () => {
        const res = await POST(
            post(stateless('tools/list', {}, '2027-01-01'), {
                'MCP-Protocol-Version': '2027-01-01',
                'Mcp-Method': 'tools/list',
            }),
            {},
        );
        expect(res.status).toBe(400);
        expect((await res.json()).error).toEqual({
            code: RpcErrorCode.UnsupportedProtocolVersion,
            message: 'Unsupported protocol version',
            data: { supported: [...ALL_PROTOCOL_VERSIONS], requested: '2027-01-01' },
        });
        expect(mockComplete).not.toHaveBeenCalled();
    });

    it('answers initialize in the stateless shape with 404, method not found', async () => {
        const res = await POST(
            post(stateless('initialize'), { 'MCP-Protocol-Version': MODERN, 'Mcp-Method': 'initialize' }),
            {},
        );
        expect(res.status).toBe(404);
        expect((await res.json()).error.code).toBe(RpcErrorCode.MethodNotFound);
    });

    it('leaves a 2025-06-18 client exactly as it was: 200, no envelope, batches allowed', async () => {
        const res = await POST(
            post(
                [
                    { jsonrpc: '2.0', id: 1, method: 'tools/list' },
                    { jsonrpc: '2.0', id: 2, method: 'ping' },
                ],
                { 'MCP-Protocol-Version': '2025-06-18' },
            ),
            {},
        );
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual([
            {
                jsonrpc: '2.0',
                id: 1,
                result: { tools: [{ name: 'list_risks', description: 'Risks', inputSchema: { type: 'object' } }] },
            },
            { jsonrpc: '2.0', id: 2, result: {} },
        ]);
    });
});
