/**
 * How a `controlRef` reads the search tool's answer and the user's choice:
 * an answer with no text, or text with no `controls`, matches nothing and is
 * refused; a declined or cancelled form proposes nothing; an accept without a
 * string id, or an answer that is not a form result, is not a choice.
 */
jest.mock('@/lib/mcp/tools/registry', () => ({ runReadTool: jest.fn() }));

import { runReadTool } from '@/lib/mcp/tools/registry';
import { controlRefRequestKey, resolveFindingControlRefs } from '@/lib/mcp/tools/control-ref';
import type { McpInvocation } from '@/lib/mcp/authorize';
import type { McpElicitationContext } from '@/lib/mcp/protocol';

const inv = { ctx: { tenantId: 't1' } } as unknown as McpInvocation;
const mockSearch = runReadTool as jest.Mock;
const item = { severity: 'LOW', type: 'OBSERVATION', title: 'Log review gap', controlRef: 'logging' };

function answeredWith(response: unknown): McpElicitationContext {
    return { supported: true, responses: { [controlRefRequestKey(0)]: response } };
}

beforeEach(() => {
    jest.clearAllMocks();
    mockSearch.mockResolvedValue({
        content: [
            {
                type: 'text',
                text: JSON.stringify({
                    controls: [
                        { id: 'c-log1', title: 'LOG-1 — Logging policy' },
                        { id: 'c-log2', title: 'LOG-2 — Log retention' },
                    ],
                }),
            },
        ],
    });
});

describe('the search answer', () => {
    it('matches nothing when the search returns no content', async () => {
        mockSearch.mockResolvedValue({ content: [] });
        await expect(resolveFindingControlRefs(inv, [item], answeredWith(undefined))).rejects.toThrow(
            'No control matches finding 1',
        );
    });

    it('matches nothing when the text names no controls', async () => {
        mockSearch.mockResolvedValue({ content: [{ type: 'text', text: JSON.stringify({ query: 'logging' }) }] });
        await expect(resolveFindingControlRefs(inv, [item], answeredWith(undefined))).rejects.toThrow(
            'No control matches finding 1',
        );
    });
});

describe("the user's choice", () => {
    it.each([['decline'], ['cancel']])('proposes nothing when the user chose to %s', async (action) => {
        await expect(resolveFindingControlRefs(inv, [item], answeredWith({ action }))).rejects.toThrow(
            'The user did not choose a control for finding 1',
        );
    });

    it.each([
        ['an accept with no id', { action: 'accept', content: {} }],
        ['an accept with a numeric id', { action: 'accept', content: { controlId: 7 } }],
        ['a null answer', null],
        ['an unknown action', { action: 'later' }],
    ])('refuses %s as not a choice', async (_label, response) => {
        await expect(resolveFindingControlRefs(inv, [item], answeredWith(response))).rejects.toThrow(
            "The answer for finding 1's control is not a choice.",
        );
    });

    it('names the chosen control when it is one of those that match', async () => {
        const out = await resolveFindingControlRefs(
            inv,
            [item],
            answeredWith({ action: 'accept', content: { controlId: 'c-log2' } }),
        );
        expect(out).toStrictEqual({
            kind: 'resolved',
            items: [{ severity: 'LOW', type: 'OBSERVATION', title: 'Log review gap', controlId: 'c-log2' }],
        });
    });
});
