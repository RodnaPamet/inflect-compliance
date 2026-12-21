/**
 * The offer and `recall_memory` (agent memory, Step 5): a profile that names
 * the tool while the engine withheld it from the manifest, because the
 * workspace's memory switch is off, records `MEMORY_OFF` as the omission,
 * never "the agent is not granted it". Offered, it is a read tool reachable at
 * autonomy 1, and each call runs inside the binding's own scope.
 */
import type { McpInvocation } from '@/lib/mcp/authorize';
import type { McpReadTool } from '@/lib/mcp/tools/types';
import type { MemoryRecallBinding } from '@/lib/agentic/memory/recall-binding-types';

jest.mock('@/lib/mcp/tools/registry', () => ({
    loadableReadTools: jest.fn(),
    runReadTool: jest.fn(async () => ({ content: [{ type: 'text', text: '{"memories":[]}' }] })),
}));
jest.mock('@/lib/mcp/tools/propose-tools', () => ({
    loadableProposeTools: jest.fn(() => []),
    runProposeTool: jest.fn(),
    isProposeTool: () => false,
}));
jest.mock('@/app-layer/ai/guard', () => ({
    guardEgress: jest.fn(),
    guardUntrustedInput: jest.fn(async () => ({ verdict: 'CLEAN' })),
    assertGuardAllowed: jest.fn(),
    assertNoReviewRequired: jest.fn(),
}));
jest.mock('@/lib/auth/api-key-auth', () => ({ enforceApiKeyScope: jest.fn() }));
// The guarded call itself is proved elsewhere; here only what wraps it.
jest.mock('@/lib/agentic/engine-tools/run-guarded-tool', () => ({
    runGuardedTool: jest.fn(async () => '{"memories":[]}'),
}));

import { loadableReadTools } from '@/lib/mcp/tools/registry';
import { offerToolSet } from '@/lib/agentic/engine-tools';

const mockLoadable = loadableReadTools as jest.MockedFunction<typeof loadableReadTools>;

function readTool(name: string): McpReadTool<unknown> {
    return {
        name,
        description: `the ${name} tool`,
        inputSchema: { type: 'object', properties: {} },
        argsSchema: { safeParse: () => ({ success: true, data: {} }) } as never,
        resourceScope: { resource: 'mcp', action: 'read' },
        authorize: { basis: 'effective', mirrors: 'none' },
        run: jest.fn(),
    } as McpReadTool<unknown>;
}

const aroundCall = jest.fn(async (_scope: unknown, call: () => Promise<string>) => call());
const memoryBinding = (withheld?: 'MEMORY_OFF'): MemoryRecallBinding => ({
    tool: readTool('recall_memory'),
    aroundCall,
    takeRecalled: () => undefined,
    ...(withheld ? { withheld } : {}),
});

function invocation(memoryRecall: MemoryRecallBinding, autonomyCeiling = 1): McpInvocation {
    return { ctx: { tenantId: 't1', requestId: 'r1' }, autonomyCeiling, memoryRecall } as unknown as McpInvocation;
}

beforeEach(() => jest.clearAllMocks());

describe('the offer and recall_memory', () => {
    it('switch off: MEMORY_OFF, not PROFILE_TOOL_NOT_GRANTED, and the rest still offered', () => {
        mockLoadable.mockReturnValue([readTool('list_risks')]);
        const offered = offerToolSet(invocation(memoryBinding('MEMORY_OFF')), (o) => o.tool.name, {
            sourcePrefix: 'tool-runner',
            profileTools: ['list_risks', 'recall_memory'],
        });
        expect(offered.tools).toEqual(['list_risks']);
        expect(offered.omitted).toEqual([{ name: 'recall_memory', reason: 'MEMORY_OFF' }]);
    });

    it('offered: a read tool at autonomy 1, whose calls run in the binding’s scope', async () => {
        mockLoadable.mockReturnValue([readTool('list_risks'), readTool('recall_memory')]);
        const offered = offerToolSet(invocation(memoryBinding(), 1), (o) => o, {
            sourcePrefix: 'tool-runner',
            profileTools: ['list_risks', 'recall_memory'],
        });
        expect(offered.tools.map((t) => t.tool.name)).toEqual(['list_risks', 'recall_memory']);
        expect(offered.omitted).toEqual([]);

        await offered.tools[1].run({ query: 'x' }, 'call-1');
        expect(aroundCall).toHaveBeenCalledWith(expect.objectContaining({ toolCallId: 'call-1', toolName: 'recall_memory' }), expect.any(Function));
        // Another tool's call is not wrapped.
        await offered.tools[0].run({}, 'call-2');
        expect(aroundCall).toHaveBeenCalledTimes(1);
    });
});
