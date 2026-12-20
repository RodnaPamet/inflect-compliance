/**
 * The offer and `run_code` (agent code execution, Step 4): a profile that
 * names the tool while the engine withheld it from the manifest, because the
 * code-execution switch is off, records `CODE_EXECUTION_OFF` as the omission,
 * never "the agent is not granted it". Offered, it is a read tool like any
 * other: it passes the scope and autonomy terms at rung 1.
 */
import type { McpInvocation } from '@/lib/mcp/authorize';
import type { McpReadTool } from '@/lib/mcp/tools/types';
import type { CodeExecutionBinding } from '@/lib/agentic/code-execution/binding-types';

jest.mock('@/lib/mcp/tools/registry', () => ({
    loadableReadTools: jest.fn(),
    runReadTool: jest.fn(),
}));
jest.mock('@/lib/mcp/tools/propose-tools', () => ({
    loadableProposeTools: jest.fn(() => []),
    runProposeTool: jest.fn(),
    isProposeTool: () => false,
}));
jest.mock('@/app-layer/ai/guard', () => ({
    guardEgress: jest.fn(),
    guardUntrustedInput: jest.fn(),
    assertGuardAllowed: jest.fn(),
    assertNoReviewRequired: jest.fn(),
}));
jest.mock('@/lib/auth/api-key-auth', () => ({ enforceApiKeyScope: jest.fn() }));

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

const codeBinding = (withheld?: 'CODE_EXECUTION_OFF'): CodeExecutionBinding => ({
    tool: readTool('run_code'),
    aroundCall: async (_scope, call) => call(),
    takeReleasedResult: () => undefined,
    ...(withheld ? { withheld } : {}),
});

function invocation(codeExecution: CodeExecutionBinding, autonomyCeiling = 1): McpInvocation {
    return { ctx: { tenantId: 't1', requestId: 'r1' }, autonomyCeiling, codeExecution } as unknown as McpInvocation;
}

const build = (o: { tool: { name: string } }) => o.tool.name;

beforeEach(() => jest.clearAllMocks());

describe('the offer names a withheld run_code by its reason', () => {
    it('switch off: CODE_EXECUTION_OFF, not PROFILE_TOOL_NOT_GRANTED, and the rest still offered', () => {
        mockLoadable.mockReturnValue([readTool('list_risks')]);
        const offered = offerToolSet(invocation(codeBinding('CODE_EXECUTION_OFF')), build, {
            sourcePrefix: 'tool-runner',
            profileTools: ['list_risks', 'run_code'],
        });
        expect(offered.tools).toEqual(['list_risks']);
        expect(offered.omitted).toEqual([{ name: 'run_code', reason: 'CODE_EXECUTION_OFF' }]);
    });

    it('a tool the engine did not withhold, and the agent no longer reaches, is still "not granted"', () => {
        mockLoadable.mockReturnValue([readTool('list_risks')]);
        const offered = offerToolSet(invocation(codeBinding()), build, {
            sourcePrefix: 'tool-runner',
            profileTools: ['list_risks', 'run_code'],
        });
        expect(offered.omitted).toEqual([{ name: 'run_code', reason: 'PROFILE_TOOL_NOT_GRANTED' }]);
    });

    it('offered: run_code is a read tool, reachable at autonomy 1', () => {
        mockLoadable.mockReturnValue([readTool('list_risks'), readTool('run_code')]);
        const offered = offerToolSet(invocation(codeBinding(), 1), build, {
            sourcePrefix: 'tool-runner',
            profileTools: ['list_risks', 'run_code'],
        });
        expect(offered.tools).toEqual(['list_risks', 'run_code']);
        expect(offered.omitted).toEqual([]);
    });
});
