/**
 * The MCP wire protocol's answers to the shapes a client is least likely to
 * send on purpose: a cursor we never issued on every paged list, a long
 * template or prompt catalogue that needs a second page, a prompt request with
 * no params or no arguments, a completion against a prompt, a stateless
 * notification, a stateless answer whose handler returned nothing, and the
 * admission of a stateless body that is not an object, carries no id or no
 * method, or mirrors its version or name in a header that cannot be read.
 *
 * Pure protocol over plain values, like `mcp-protocol-stateless.test.ts`.
 */
import {
    admitMcpPayload,
    dispatchMcp,
    elicitationContextOf,
    MCP_LIST_PAGE_SIZE,
    modernVersionOf,
    RpcErrorCode,
    SERVER_INFO,
    type HeaderReader,
    type JsonRpcRequest,
    type JsonRpcResponse,
    type McpHandlers,
} from '@/lib/mcp/protocol';

const MODERN = '2026-07-28';
const META_VERSION = 'io.modelcontextprotocol/protocolVersion';
const META_SERVER = 'io.modelcontextprotocol/serverInfo';

function headersOf(map: Record<string, string>): HeaderReader {
    const lower = Object.fromEntries(Object.entries(map).map(([k, v]) => [k.toLowerCase(), v]));
    return { get: (name) => lower[name.toLowerCase()] ?? null };
}

function request(method: string, params?: unknown): JsonRpcRequest {
    return { jsonrpc: '2.0', id: 1, method, ...(params !== undefined ? { params } : {}) };
}

function modern(method: string, params: Record<string, unknown> = {}): JsonRpcRequest {
    return request(method, { ...params, _meta: { [META_VERSION]: MODERN } });
}

/** A stateless message sent as a notification: no `id` member at all. */
function modernNotification(method: string, params: Record<string, unknown> = {}): JsonRpcRequest {
    const { id: _id, ...rest } = modern(method, params);
    return rest;
}

/** A cursor this server never issues: it names offset 0, where no next page starts. */
const FOREIGN_CURSOR = Buffer.from('o:0', 'utf8').toString('base64url');

function errorOf(res: JsonRpcResponse | null) {
    expect(res).not.toBeNull();
    if (!res || !('error' in res)) throw new Error(`expected an error, got ${JSON.stringify(res)}`);
    return res.error;
}

function resultOf(res: JsonRpcResponse | null): Record<string, unknown> {
    expect(res).not.toBeNull();
    if (!res || !('result' in res)) throw new Error(`expected a result, got ${JSON.stringify(res)}`);
    return res.result as Record<string, unknown>;
}

const many = <T,>(n: number, make: (i: number) => T): T[] => Array.from({ length: n }, (_, i) => make(i));

function handlers(over: Partial<McpHandlers> = {}): McpHandlers {
    return {
        listTools: () => [],
        callTool: async () => ({ content: [{ type: 'text', text: '{}' }] }),
        listResources: () => [{ uri: 'ic://frameworks', name: 'Frameworks' }],
        readResource: async (uri) => ({ contents: [{ uri, text: '[]' }] }),
        listResourceTemplates: () => [{ uriTemplate: 'ic://risks/{id}', name: 'Risk' }],
        listPrompts: () => [{ name: 'triage' }],
        getPrompt: async (name, args) => ({
            description: `${name}:${JSON.stringify(args)}`,
            messages: [],
        }),
        complete: async (req) => ({
            completion: { values: [`${req.ref.type}:${req.argument.value}`] },
        }),
        ...over,
    };
}

describe('paged lists refuse a cursor this server never issued', () => {
    it.each(['resources/list', 'resources/templates/list', 'prompts/list'])(
        '%s answers -32602 Invalid cursor',
        async (method) => {
            const error = errorOf(await dispatchMcp(request(method, { cursor: FOREIGN_CURSOR }), handlers()));
            expect(error).toEqual({ code: RpcErrorCode.InvalidParams, message: 'Invalid cursor' });
        },
    );
});

describe('a template or prompt catalogue longer than a page carries a next cursor', () => {
    it('resources/templates/list pages its templates and hands out the cursor of the second page', async () => {
        const h = handlers({
            listResourceTemplates: () =>
                many(MCP_LIST_PAGE_SIZE + 3, (i) => ({ uriTemplate: `ic://t${i}/{id}`, name: `T${i}` })),
        });
        const first = resultOf(await dispatchMcp(request('resources/templates/list'), h));
        expect((first.resourceTemplates as unknown[]).length).toBe(MCP_LIST_PAGE_SIZE);
        expect(typeof first.nextCursor).toBe('string');

        const second = resultOf(
            await dispatchMcp(request('resources/templates/list', { cursor: first.nextCursor }), h),
        );
        expect(second.resourceTemplates).toEqual([
            { uriTemplate: `ic://t${MCP_LIST_PAGE_SIZE}/{id}`, name: `T${MCP_LIST_PAGE_SIZE}` },
            { uriTemplate: `ic://t${MCP_LIST_PAGE_SIZE + 1}/{id}`, name: `T${MCP_LIST_PAGE_SIZE + 1}` },
            { uriTemplate: `ic://t${MCP_LIST_PAGE_SIZE + 2}/{id}`, name: `T${MCP_LIST_PAGE_SIZE + 2}` },
        ]);
        expect(second).not.toHaveProperty('nextCursor');
    });

    it('prompts/list pages its prompts the same way', async () => {
        const h = handlers({ listPrompts: () => many(MCP_LIST_PAGE_SIZE + 1, (i) => ({ name: `p${i}` })) });
        const first = resultOf(await dispatchMcp(request('prompts/list'), h));
        expect((first.prompts as unknown[]).length).toBe(MCP_LIST_PAGE_SIZE);

        const second = resultOf(await dispatchMcp(request('prompts/list', { cursor: first.nextCursor }), h));
        expect(second.prompts).toEqual([{ name: `p${MCP_LIST_PAGE_SIZE}` }]);
        expect(second).not.toHaveProperty('nextCursor');
    });
});

describe('prompts/get', () => {
    it('refuses a request with no params at all as a missing prompt name', async () => {
        const getPrompt = jest.fn();
        const error = errorOf(await dispatchMcp(request('prompts/get'), handlers({ getPrompt })));
        expect(error).toEqual({ code: RpcErrorCode.InvalidParams, message: 'Missing prompt name' });
        expect(getPrompt).not.toHaveBeenCalled();
    });

    it('passes no arguments as an empty object, not as a refusal', async () => {
        const getPrompt = jest.fn(async () => ({ messages: [] }));
        resultOf(await dispatchMcp(request('prompts/get', { name: 'triage' }), handlers({ getPrompt })));
        expect(getPrompt).toHaveBeenCalledWith('triage', {});
    });
});

describe('completion/complete against a prompt argument', () => {
    it('completes a ref/prompt that names its prompt', async () => {
        const complete = jest.fn(async () => ({ completion: { values: ['high', 'low'] } }));
        const result = resultOf(
            await dispatchMcp(
                request('completion/complete', {
                    ref: { type: 'ref/prompt', name: 'triage' },
                    argument: { name: 'severity', value: 'h' },
                }),
                handlers({ complete }),
            ),
        );
        expect(complete).toHaveBeenCalledWith({
            ref: { type: 'ref/prompt', name: 'triage' },
            argument: { name: 'severity', value: 'h' },
        });
        expect(result).toEqual({ completion: { values: ['high', 'low'] } });
    });

    it('refuses a ref/prompt whose name is not a string', async () => {
        const complete = jest.fn();
        const error = errorOf(
            await dispatchMcp(
                request('completion/complete', {
                    ref: { type: 'ref/prompt', name: 7 },
                    argument: { name: 'severity', value: 'h' },
                }),
                handlers({ complete }),
            ),
        );
        expect(error).toEqual({ code: RpcErrorCode.InvalidParams, message: 'Invalid completion request' });
        expect(complete).not.toHaveBeenCalled();
    });
});

describe('elicitationContextOf', () => {
    it.each([undefined, null, 'tools/call'])('reads params %p as declaring nothing and bringing nothing', (params) => {
        expect(elicitationContextOf(params, true)).toEqual({ supported: false, responses: {} });
    });
});

describe('modernVersionOf', () => {
    it.each([null, undefined, 'ping', 42])('names no version for a message %p that is not an object', (msg) => {
        expect(modernVersionOf(msg)).toBeUndefined();
    });
});

describe('the stateless envelope', () => {
    it('answers a stateless notification with nothing, and does not call the handler', async () => {
        const callTool = jest.fn();
        const res = await dispatchMcp(modernNotification('tools/call', { name: 'list_risks' }), handlers({ callTool }));
        expect(res).toBeNull();
        expect(callTool).not.toHaveBeenCalled();
    });

    it('passes a refusal through without the result envelope', async () => {
        const res = await dispatchMcp(modern('resources/list', { cursor: FOREIGN_CURSOR }), handlers());
        expect(res).toEqual({
            jsonrpc: '2.0',
            id: 1,
            error: { code: RpcErrorCode.InvalidParams, message: 'Invalid cursor' },
        });
    });

    it('still wraps a handler that answered nothing, as an empty complete result', async () => {
        const readResource = jest.fn(async () => undefined as never);
        const result = resultOf(
            await dispatchMcp(modern('resources/read', { uri: 'ic://frameworks' }), handlers({ readResource })),
        );
        expect(result).toEqual({
            ttlMs: 0,
            cacheScope: 'private',
            resultType: 'complete',
            _meta: { [META_SERVER]: SERVER_INFO },
        });
    });

    it("keeps the handler's own _meta beside the server's identity", async () => {
        const callTool = jest.fn(async () => ({
            content: [{ type: 'text' as const, text: '{}' }],
            _meta: { 'example.com/trace': 'abc' },
        }));
        const result = resultOf(
            await dispatchMcp(modern('tools/call', { name: 'list_risks' }), handlers({ callTool })),
        );
        expect(result._meta).toEqual({ 'example.com/trace': 'abc', [META_SERVER]: SERVER_INFO });
        expect(result.resultType).toBe('complete');
        // A tool call is not a cacheable method, so it carries no cache hints.
        expect(result).not.toHaveProperty('ttlMs');
    });
});

describe('admitting a stateless body', () => {
    const modernHeaders = (over: Record<string, string> = {}) =>
        headersOf({ 'MCP-Protocol-Version': MODERN, ...over });

    function refusal(admission: ReturnType<typeof admitMcpPayload>) {
        if (admission.ok) throw new Error('expected a refusal, got admission');
        return { status: admission.status, id: admission.body.id, error: admission.body.error };
    }

    it('refuses a body that is not an object, answering with no id', () => {
        expect(refusal(admitMcpPayload(null, modernHeaders()))).toEqual({
            status: 400,
            id: null,
            error: {
                code: RpcErrorCode.HeaderMismatch,
                message: "Header mismatch: MCP-Protocol-Version names a version the request's _meta does not",
            },
        });
    });

    it('answers a message that sent no id with a null id', () => {
        const body = { jsonrpc: '2.0', method: 'tools/list', params: { _meta: { [META_VERSION]: MODERN } } };
        const r = refusal(admitMcpPayload(body, modernHeaders()));
        expect(r.id).toBeNull();
        expect(r.error.message).toBe('Header mismatch: Mcp-Method header is missing');
    });

    it('refuses a message with no method even when the method header is sent', () => {
        const body = { jsonrpc: '2.0', id: 4, params: { _meta: { [META_VERSION]: MODERN } } };
        expect(refusal(admitMcpPayload(body, modernHeaders({ 'Mcp-Method': 'tools/list' })))).toEqual({
            status: 400,
            id: 4,
            error: {
                code: RpcErrorCode.HeaderMismatch,
                message: 'Header mismatch: Mcp-Method header does not match the request method',
            },
        });
    });

    it('refuses a version header holding a character no header may carry', () => {
        const body = modern('tools/list');
        const r = refusal(admitMcpPayload(body, headersOf({ 'MCP-Protocol-Version': '2026-07-28\u0001' })));
        expect(r.error).toEqual({
            code: RpcErrorCode.HeaderMismatch,
            message: 'Header mismatch: MCP-Protocol-Version header is malformed',
        });
    });

    it('refuses a version header whose base64 sentinel does not hold UTF-8', () => {
        const sentinel = `=?base64?${Buffer.from([0xff, 0xfe]).toString('base64')}?=`;
        const r = refusal(admitMcpPayload(modern('tools/list'), headersOf({ 'MCP-Protocol-Version': sentinel })));
        expect(r.error.message).toBe('Header mismatch: MCP-Protocol-Version header is malformed');
    });

    it('refuses a tools/call whose params carry the version but no name', () => {
        const body = modern('tools/call');
        expect(
            refusal(admitMcpPayload(body, modernHeaders({ 'Mcp-Method': 'tools/call', 'Mcp-Name': 'list_risks' }))),
        ).toEqual({
            status: 400,
            id: 1,
            error: {
                code: RpcErrorCode.HeaderMismatch,
                message: 'Header mismatch: Mcp-Name header does not match params.name',
            },
        });
    });

    it('admits a conforming stateless body', () => {
        const body = modern('tools/call', { name: 'list_risks' });
        expect(
            admitMcpPayload(body, modernHeaders({ 'Mcp-Method': 'tools/call', 'Mcp-Name': 'list_risks' })),
        ).toEqual({ ok: true, requests: [body], batch: false, modern: true });
    });
});
