/**
 * `resources/templates/list` and `completion/complete` (#6121) at the protocol
 * layer: what a request must carry, what an answer may hold, and that an
 * endpoint advertises them only when it answers them.
 */
import {
    dispatchMcp,
    MCP_COMPLETION_MAX_VALUES,
    RpcErrorCode,
    serverCapabilitiesFor,
    type JsonRpcRequest,
    type McpHandlers,
} from '@/lib/mcp/protocol';
import { prefixCompletion } from '@/lib/mcp/resources';

const base: McpHandlers = {
    listTools: () => [],
    callTool: async () => ({ content: [] }),
    listResources: () => [],
    readResource: async () => ({ contents: [] }),
};

const template = {
    uriTemplate: 'inflect://frameworks/{key}/requirements',
    name: 'Framework requirements',
};

function withExtras(complete: jest.Mock = jest.fn()): McpHandlers {
    return { ...base, listResourceTemplates: () => [template], complete };
}

function req(method: string, params?: unknown, modern = false): JsonRpcRequest {
    const p = modern
        ? {
              ...(params as object),
              _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' },
          }
        : params;
    return { jsonrpc: '2.0', id: 1, method, ...(p !== undefined ? { params: p } : {}) };
}

const ref = { type: 'ref/resource', uri: template.uriTemplate };

describe('capabilities follow the handlers', () => {
    it('an endpoint without completion does not advertise it, nor answer either method', async () => {
        expect(serverCapabilitiesFor(base)).toStrictEqual({ tools: {}, resources: {} });
        for (const method of ['resources/templates/list', 'completion/complete']) {
            const r = await dispatchMcp(req(method, { ref, argument: { name: 'key', value: '' } }), base);
            expect(r).toMatchObject({ error: { code: RpcErrorCode.MethodNotFound } });
        }
    });

    it('an endpoint with completion advertises it at initialize and discover', async () => {
        const handlers = withExtras();
        expect(serverCapabilitiesFor(handlers)).toStrictEqual({
            tools: {},
            resources: {},
            completions: {},
        });
        const init = await dispatchMcp(req('initialize', { protocolVersion: '2025-06-18' }), handlers);
        expect((init as { result: { capabilities: unknown } }).result.capabilities).toHaveProperty(
            'completions',
        );
        const discover = await dispatchMcp(req('server/discover', {}, true), handlers);
        expect((discover as { result: { capabilities: unknown } }).result.capabilities).toHaveProperty(
            'completions',
        );
    });
});

describe('resources/templates/list', () => {
    it('lists the templates, with the stateless envelope and no shared caching', async () => {
        const r = await dispatchMcp(req('resources/templates/list', {}, true), withExtras());
        expect(r).toMatchObject({
            result: {
                resourceTemplates: [template],
                resultType: 'complete',
                ttlMs: 0,
                cacheScope: 'private',
            },
        });
    });

    it('refuses a cursor it never issued', async () => {
        const r = await dispatchMcp(req('resources/templates/list', { cursor: 'bogus' }), withExtras());
        expect(r).toMatchObject({ error: { code: RpcErrorCode.InvalidParams } });
    });
});

describe('completion/complete', () => {
    it('hands the handler the parsed reference, argument and chosen arguments', async () => {
        const complete = jest.fn(async () => ({ completion: { values: ['iso27001'], total: 1 } }));
        const r = await dispatchMcp(
            req('completion/complete', {
                ref,
                argument: { name: 'key', value: 'iso' },
                context: { arguments: { other: 'x', notAString: 3 } },
            }),
            withExtras(complete),
        );
        expect(complete).toHaveBeenCalledWith({
            ref,
            argument: { name: 'key', value: 'iso' },
            context: { arguments: { other: 'x' } },
        });
        expect(r).toMatchObject({ result: { completion: { values: ['iso27001'], total: 1 } } });
    });

    it.each([
        ['no params', undefined],
        ['no ref', { argument: { name: 'key', value: '' } }],
        ['an unknown ref type', { ref: { type: 'ref/other', uri: 'x' }, argument: { name: 'k', value: '' } }],
        ['a resource ref without a uri', { ref: { type: 'ref/resource' }, argument: { name: 'k', value: '' } }],
        ['an argument without a value', { ref, argument: { name: 'key' } }],
        ['an argument value past the bound', { ref, argument: { name: 'key', value: 'a'.repeat(257) } }],
    ])('refuses %s with -32602 before the handler runs', async (_label, params) => {
        const complete = jest.fn();
        const r = await dispatchMcp(req('completion/complete', params), withExtras(complete));
        expect(r).toMatchObject({ error: { code: RpcErrorCode.InvalidParams } });
        expect(complete).not.toHaveBeenCalled();
    });

    it('never answers more than the cap, and says more exist', async () => {
        const values = Array.from({ length: MCP_COMPLETION_MAX_VALUES + 5 }, (_, i) => `k${i}`);
        const r = await dispatchMcp(
            req('completion/complete', { ref, argument: { name: 'key', value: '' } }),
            withExtras(jest.fn(async () => ({ completion: { values } }))),
        );
        const completion = (r as { result: { completion: { values: string[]; hasMore?: boolean } } })
            .result.completion;
        expect(completion.values).toHaveLength(MCP_COMPLETION_MAX_VALUES);
        expect(completion.hasMore).toBe(true);
    });
});

describe('prefixCompletion', () => {
    it('matches a case-insensitive prefix, sorted, deduplicated and counted', () => {
        expect(prefixCompletion(['soc2', 'ISO27001', 'iso42001', 'iso42001', 'nis2'], 'Iso')).toStrictEqual({
            values: ['ISO27001', 'iso42001'],
            total: 2,
        });
    });

    it('caps the values and keeps the full count', () => {
        const keys = Array.from({ length: MCP_COMPLETION_MAX_VALUES + 1 }, (_, i) => `fw-${String(i).padStart(3, '0')}`);
        const answer = prefixCompletion(keys, 'fw-');
        expect(answer.values).toHaveLength(MCP_COMPLETION_MAX_VALUES);
        expect(answer.total).toBe(MCP_COMPLETION_MAX_VALUES + 1);
        expect(answer.hasMore).toBe(true);
    });
});

describe('prompts/list and prompts/get', () => {
    const prompt = { name: 'p', description: 'd', arguments: [{ name: 'a', required: true }] };
    function withPrompts(getPrompt: jest.Mock = jest.fn()): McpHandlers {
        return { ...base, listPrompts: () => [prompt], getPrompt };
    }

    it('are advertised and answered only where the route supplies them', async () => {
        expect(serverCapabilitiesFor(withPrompts())).toHaveProperty('prompts');
        expect(serverCapabilitiesFor(base)).not.toHaveProperty('prompts');
        for (const method of ['prompts/list', 'prompts/get']) {
            const r = await dispatchMcp(req(method, { name: 'p' }), base);
            expect(r).toMatchObject({ error: { code: RpcErrorCode.MethodNotFound } });
        }
    });

    it('lists the prompts, with the stateless envelope', async () => {
        const r = await dispatchMcp(req('prompts/list', {}, true), withPrompts());
        expect(r).toMatchObject({
            result: { prompts: [prompt], resultType: 'complete', ttlMs: 0, cacheScope: 'private' },
        });
    });

    it('hands prompts/get the name and the string arguments', async () => {
        const getPrompt = jest.fn(async () => ({
            messages: [{ role: 'user' as const, content: { type: 'text' as const, text: 'hi' } }],
        }));
        const r = await dispatchMcp(req('prompts/get', { name: 'p', arguments: { a: 'x' } }), withPrompts(getPrompt));
        expect(getPrompt).toHaveBeenCalledWith('p', { a: 'x' });
        expect(r).toMatchObject({ result: { messages: [{ content: { text: 'hi' } }] } });
    });

    it.each([
        ['no name', {}],
        ['a non-string name', { name: 3 }],
        ['arguments that are not an object', { name: 'p', arguments: ['x'] }],
        ['an argument that is not a string', { name: 'p', arguments: { a: 1 } }],
    ])('refuses %s with -32602 before the handler runs', async (_label, params) => {
        const getPrompt = jest.fn();
        const r = await dispatchMcp(req('prompts/get', params), withPrompts(getPrompt));
        expect(r).toMatchObject({ error: { code: RpcErrorCode.InvalidParams } });
        expect(getPrompt).not.toHaveBeenCalled();
    });
});

describe('tools/call answered input_required (#6121)', () => {
    const inputRequired = {
        resultType: 'input_required' as const,
        inputRequests: { k: { method: 'elicitation/create' as const, params: { mode: 'form' } } },
    };

    it('keeps its type in the stateless envelope, uncached, and hands the handler the context', async () => {
        const callTool = jest.fn(async () => inputRequired);
        const request = {
            jsonrpc: '2.0' as const,
            id: 3,
            method: 'tools/call',
            params: {
                name: 'propose_finding',
                arguments: { items: [] },
                inputResponses: { k: { action: 'accept', content: { controlId: 'c1' } } },
                _meta: {
                    'io.modelcontextprotocol/protocolVersion': '2026-07-28',
                    'io.modelcontextprotocol/clientCapabilities': { elicitation: {} },
                },
            },
        };
        const r = (await dispatchMcp(request, { ...base, callTool })) as { result: Record<string, unknown> };
        expect(callTool).toHaveBeenCalledWith('propose_finding', { items: [] }, {
            supported: true,
            responses: { k: { action: 'accept', content: { controlId: 'c1' } } },
        });
        expect(r.result.resultType).toBe('input_required');
        expect(r.result.inputRequests).toStrictEqual(inputRequired.inputRequests);
        expect(r.result).not.toHaveProperty('ttlMs');
    });
});
