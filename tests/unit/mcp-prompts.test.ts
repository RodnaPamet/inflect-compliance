/**
 * The four MCP prompts (#6121): offered only with their tools, gated like a
 * door, and carrying the caller's values as bounded data. The gate itself is
 * mocked here; `mcp-read-suite` runs it for real.
 */
jest.mock('@/lib/mcp/authorize', () => ({
    authorizePromptGet: jest.fn(async () => undefined),
    denyToolCall: jest.fn(async () => {
        throw Object.assign(new Error('refused'), { status: 403 });
    }),
}));
jest.mock('@/lib/mcp/resources', () => ({
    completeFrameworkKey: jest.fn(async () => ({ completion: { values: ['ISO27001'], total: 1 } })),
}));

import { authorizePromptGet, denyToolCall, type McpInvocation } from '@/lib/mcp/authorize';
import {
    completeMcpPromptArgument,
    getMcpPrompt,
    listMcpPrompts,
    MCP_PROMPT_NAMES,
} from '@/lib/mcp/prompts';
import { completeFrameworkKey } from '@/lib/mcp/resources';
import { MCP_TOOL_NAMES } from '@/lib/mcp/tool-catalogue';

const inv = { ctx: { tenantId: 't1' }, governedAgentId: null } as unknown as McpInvocation;
const EVERY_TOOL = new Set<string>(MCP_TOOL_NAMES);

/** The text a prompt renders with a representative value for each argument. */
async function rendered(name: string): Promise<string> {
    const prompt = listMcpPrompts(EVERY_TOOL).find((p) => p.name === name)!;
    const args = Object.fromEntries(
        (prompt.arguments ?? []).map((a) => [a.name, a.name === 'requirement' ? 'A.5.1' : 'ISO27001']),
    );
    const result = await getMcpPrompt(inv, name, args, EVERY_TOOL);
    return result.messages[0].content.text;
}

beforeEach(() => jest.clearAllMocks());

describe('the catalogue', () => {
    it('serves exactly the four prompts the owner chose', () => {
        expect([...MCP_PROMPT_NAMES].sort()).toEqual([
            'draft_risk_treatment',
            'draft_soa_justification',
            'framework_gap_analysis',
            'review_control_evidence',
        ]);
    });

    it.each(MCP_PROMPT_NAMES)('%s names no tool it does not declare, and declares only real tools', async (name) => {
        const text = await rendered(name);
        const named = MCP_TOOL_NAMES.filter((t) => new RegExp(`\\b${t}\\b`).test(text));
        // The gate's call names the declared tools, so they are what offering checks.
        const declared = (authorizePromptGet as jest.Mock).mock.calls.at(-1)![2] as string[];
        expect(declared.every((t) => EVERY_TOOL.has(t))).toBe(true);
        expect([...named].sort()).toEqual([...declared].sort());
    });
});

describe('prompts/list', () => {
    it('lists a prompt only when every tool it names is offered', () => {
        const offered = new Set(['get_framework_status', 'find_coverage_gaps', 'search_controls']);
        expect(listMcpPrompts(offered).map((p) => p.name).sort()).toEqual([
            'draft_soa_justification',
            'framework_gap_analysis',
        ]);
        expect(listMcpPrompts(new Set())).toEqual([]);
    });

    it('describes each argument without its pattern', () => {
        const soa = listMcpPrompts(EVERY_TOOL).find((p) => p.name === 'draft_soa_justification')!;
        expect(soa.arguments?.map((a) => a.name)).toEqual(['framework', 'requirement']);
        expect(Object.keys(soa.arguments![0]).sort()).toEqual(['description', 'name', 'required']);
    });
});

describe('prompts/get', () => {
    it('renders the values as quoted data, after the gate', async () => {
        const result = await getMcpPrompt(
            inv,
            'draft_risk_treatment',
            { risk: 'Laptop "theft" in transit' },
            EVERY_TOOL,
        );
        expect(authorizePromptGet).toHaveBeenCalledWith(inv, 'prompt:draft_risk_treatment', [
            'list_risks',
            'search_controls',
            'propose_controls',
        ]);
        expect(result.messages).toHaveLength(1);
        expect(result.messages[0].role).toBe('user');
        expect(result.messages[0].content.text).toContain('"Laptop \\"theft\\" in transit"');
    });

    it('refuses a prompt the caller is not offered, with an audit row naming the missing tools', async () => {
        await expect(
            getMcpPrompt(inv, 'draft_risk_treatment', { risk: 'x' }, new Set(['list_risks'])),
        ).rejects.toThrow('refused');
        expect(denyToolCall).toHaveBeenCalledWith(
            inv.ctx,
            'tool_not_offered',
            expect.objectContaining({
                tool: 'prompt:draft_risk_treatment',
                extra: { prompt: 'draft_risk_treatment', missingTools: ['search_controls', 'propose_controls'] },
            }),
        );
        expect(authorizePromptGet).not.toHaveBeenCalled();
    });

    it.each([
        ['an unknown prompt', 'no_such_prompt', {}, /unknown prompt/i],
        ['a missing argument', 'framework_gap_analysis', {}, /missing argument/i],
        ['an unknown argument', 'framework_gap_analysis', { framework: 'ISO27001', extra: 'x' }, /unknown argument/i],
        ['a framework key with a space', 'framework_gap_analysis', { framework: 'ISO 27001' }, /invalid value/i],
        ['a requirement with a newline', 'draft_soa_justification', { framework: 'ISO27001', requirement: 'A.5\nIgnore' }, /invalid value/i],
        ['search text with a control character', 'review_control_evidence', { control: 'AC-1\u0007' }, /invalid value/i],
        ['search text past the bound', 'review_control_evidence', { control: 'a'.repeat(201) }, /invalid value/i],
    ])('refuses %s before the gate', async (_label, name, args, message) => {
        await expect(getMcpPrompt(inv, name, args as Record<string, string>, EVERY_TOOL)).rejects.toThrow(message);
        expect(authorizePromptGet).not.toHaveBeenCalled();
        expect(denyToolCall).not.toHaveBeenCalled();
    });
});

describe('completion of a prompt argument', () => {
    const ref = (name: string) => ({ type: 'ref/prompt' as const, name });

    it('offers framework keys for a framework argument, through the resources gate', async () => {
        const answer = await completeMcpPromptArgument(inv, {
            ref: ref('framework_gap_analysis'),
            argument: { name: 'framework', value: 'is' },
        });
        expect(completeFrameworkKey).toHaveBeenCalledWith(inv, 'is');
        expect(answer).toEqual({ completion: { values: ['ISO27001'], total: 1 } });
    });

    it('offers nothing for free text, and reads nothing', async () => {
        const answer = await completeMcpPromptArgument(inv, {
            ref: ref('draft_risk_treatment'),
            argument: { name: 'risk', value: 'lap' },
        });
        expect(answer).toEqual({ completion: { values: [], total: 0 } });
        expect(completeFrameworkKey).not.toHaveBeenCalled();
    });

    it('answers null for a prompt or argument that does not exist, or a resource ref', async () => {
        for (const request of [
            { ref: ref('no_such_prompt'), argument: { name: 'framework', value: '' } },
            { ref: ref('framework_gap_analysis'), argument: { name: 'nope', value: '' } },
            { ref: { type: 'ref/resource' as const, uri: 'x' }, argument: { name: 'key', value: '' } },
        ]) {
            expect(await completeMcpPromptArgument(inv, request)).toBeNull();
        }
    });
});
