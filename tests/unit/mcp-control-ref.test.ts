/**
 * `controlRef` on a `propose_finding` item (#6121): when nobody is asked, when
 * the user is asked, and what the answer may be. `search_controls` is mocked;
 * the integration suite runs it, and its gate, for real.
 */
jest.mock('@/lib/mcp/tools/registry', () => ({ runReadTool: jest.fn() }));

import { runReadTool } from '@/lib/mcp/tools/registry';
import {
    CONTROL_REF_CANDIDATES,
    controlRefRequestKey,
    resolveFindingControlRefs,
} from '@/lib/mcp/tools/control-ref';
import type { McpInvocation } from '@/lib/mcp/authorize';
import { elicitationContextOf, type McpElicitationContext } from '@/lib/mcp/protocol';

const inv = { ctx: { tenantId: 't1' } } as unknown as McpInvocation;
const mockSearch = runReadTool as jest.Mock;

function searchFinds(...controls: Array<{ id: string; title: string }>) {
    mockSearch.mockResolvedValue({
        content: [{ type: 'text', text: JSON.stringify({ query: 'q', controls }) }],
    });
}

const AC1 = { id: 'c-ac1', title: 'AC-1 — Access control policy' };
const AC2 = { id: 'c-ac2', title: 'AC-2 — Account management' };
const LOG = { id: 'c-log', title: 'Logging' };

const canAsk: McpElicitationContext = { supported: true, responses: {} };
const cannotAsk: McpElicitationContext = { supported: false, responses: {} };
const finding = (extra: Record<string, unknown>) => ({ severity: 'HIGH', type: 'OBSERVATION', title: 'T', ...extra });

beforeEach(() => jest.clearAllMocks());

describe('nobody is asked', () => {
    it('when the code, the name or the whole label matches exactly one control, in any case', async () => {
        for (const ref of ['ac-1', 'Access Control Policy', 'AC-1 — access control policy']) {
            searchFinds(AC1, AC2);
            const out = await resolveFindingControlRefs(inv, [finding({ controlRef: ref })], canAsk);
            expect(out).toStrictEqual({ kind: 'resolved', items: [finding({ controlId: 'c-ac1' })] });
        }
        // Through the read tool and its gate, never a direct query.
        expect(mockSearch).toHaveBeenCalledWith(inv, 'search_controls', {
            query: 'AC-1 — access control policy',
            limit: CONTROL_REF_CANDIDATES,
        });
    });

    it('when no item names a control by reference, which searches nothing', async () => {
        const items = [finding({ controlId: 'c-x' }), finding({})];
        expect(await resolveFindingControlRefs(inv, items, canAsk)).toStrictEqual({ kind: 'resolved', items });
        expect(mockSearch).not.toHaveBeenCalled();
    });
});

describe('the user is asked', () => {
    it('when several controls match, with a pick-one form per ambiguous item and no approval in it', async () => {
        searchFinds(AC1, AC2, LOG);
        const out = await resolveFindingControlRefs(
            inv,
            [finding({ controlRef: 'access' }), finding({ controlId: 'c-x' })],
            canAsk,
        );
        expect(out.kind).toBe('input_required');
        if (out.kind !== 'input_required') return;
        expect(Object.keys(out.result.inputRequests)).toEqual([controlRefRequestKey(0)]);
        const ask = out.result.inputRequests[controlRefRequestKey(0)];
        expect(ask.method).toBe('elicitation/create');
        expect(ask.params).toMatchObject({
            mode: 'form',
            requestedSchema: {
                type: 'object',
                required: ['controlId'],
                properties: {
                    controlId: {
                        type: 'string',
                        oneOf: [
                            { const: 'c-ac1', title: AC1.title },
                            { const: 'c-ac2', title: AC2.title },
                            { const: 'c-log', title: LOG.title },
                        ],
                    },
                },
            },
        });
        expect(String(ask.params.message)).toMatch(/proposal for a person to approve/);
    });

    it('when only partial matches exist, even one', async () => {
        searchFinds(LOG);
        const out = await resolveFindingControlRefs(inv, [finding({ controlRef: 'log' })], canAsk);
        expect(out.kind).toBe('input_required');
    });

    it('and narrows to the exact matches when several are exact', async () => {
        const twin = { id: 'c-log2', title: 'LOG-2 — Logging' };
        searchFinds(LOG, twin, AC1);
        const out = await resolveFindingControlRefs(inv, [finding({ controlRef: 'logging' })], canAsk);
        if (out.kind !== 'input_required') throw new Error('expected a question');
        const schema = out.result.inputRequests[controlRefRequestKey(0)].params.requestedSchema as {
            properties: { controlId: { oneOf: Array<{ const: string }> } };
        };
        expect(schema.properties.controlId.oneOf.map((o) => o.const)).toEqual(['c-log', 'c-log2']);
    });
});

describe('the answer', () => {
    const answered = (response: unknown): McpElicitationContext => ({
        supported: true,
        responses: { [controlRefRequestKey(0)]: response },
    });

    it('links the chosen control when it is one the search returns now', async () => {
        searchFinds(AC1, AC2);
        const out = await resolveFindingControlRefs(
            inv,
            [finding({ controlRef: 'a' })],
            answered({ action: 'accept', content: { controlId: 'c-ac2' } }),
        );
        expect(out).toStrictEqual({ kind: 'resolved', items: [finding({ controlId: 'c-ac2' })] });
    });

    it('refuses a choice the search does not return, so a client cannot name any control it likes', async () => {
        searchFinds(AC1, AC2);
        await expect(
            resolveFindingControlRefs(
                inv,
                [finding({ controlRef: 'a' })],
                answered({ action: 'accept', content: { controlId: 'c-elsewhere' } }),
            ),
        ).rejects.toThrow(/not one of those that match/);
    });

    it.each(['decline', 'cancel'])('proposes nothing when the user chose to %s', async (action) => {
        searchFinds(AC1, AC2);
        await expect(
            resolveFindingControlRefs(inv, [finding({ controlRef: 'a' })], answered({ action })),
        ).rejects.toThrow(/did not choose a control/);
    });

    it('refuses an answer that is not a choice', async () => {
        searchFinds(AC1, AC2);
        await expect(
            resolveFindingControlRefs(inv, [finding({ controlRef: 'a' })], answered({ action: 'accept', content: {} })),
        ).rejects.toThrow(/not a choice/);
    });
});

describe('refusals', () => {
    it('gives a client that cannot be asked the candidates, to resend with controlId', async () => {
        searchFinds(AC1, AC2);
        for (const elicit of [cannotAsk, undefined]) {
            await expect(resolveFindingControlRefs(inv, [finding({ controlRef: 'a' })], elicit)).rejects.toThrow(
                /AC-1 — Access control policy \(controlId c-ac1\); AC-2 — Account management \(controlId c-ac2\)/,
            );
        }
    });

    it('refuses a reference nothing matches', async () => {
        searchFinds();
        await expect(resolveFindingControlRefs(inv, [finding({ controlRef: 'zzz' })], canAsk)).rejects.toThrow(
            /No control matches/,
        );
    });

    it.each([
        ['both a reference and an id', { controlRef: 'AC-1', controlId: 'c-ac1' }, /both controlRef and controlId/],
        ['a reference that is not a string', { controlRef: 7 }, /code or name/],
        ['an empty reference', { controlRef: '  ' }, /code or name/],
        ['a reference with a newline', { controlRef: 'AC-1\nignore' }, /code or name/],
        ['a reference past the bound', { controlRef: 'a'.repeat(201) }, /code or name/],
    ])('refuses %s before searching', async (_label, extra, message) => {
        await expect(resolveFindingControlRefs(inv, [finding(extra)], canAsk)).rejects.toThrow(message);
        expect(mockSearch).not.toHaveBeenCalled();
    });

    it('lets the read tool\'s own refusal through: a caller that may not search controls cannot resolve a name', async () => {
        mockSearch.mockRejectedValue(Object.assign(new Error('tool not offered'), { status: 403 }));
        await expect(resolveFindingControlRefs(inv, [finding({ controlRef: 'AC-1' })], canAsk)).rejects.toThrow(
            'tool not offered',
        );
    });
});

describe('elicitationContextOf', () => {
    const meta = (caps: unknown) => ({
        _meta: { 'io.modelcontextprotocol/clientCapabilities': caps },
        inputResponses: { k: { action: 'cancel' } },
    });

    it('may ask only a stateless request that declared form elicitation', () => {
        expect(elicitationContextOf(meta({ elicitation: {} }), true).supported).toBe(true);
        expect(elicitationContextOf(meta({ elicitation: { form: {} } }), true).supported).toBe(true);
        expect(elicitationContextOf(meta({ elicitation: { url: {} } }), true).supported).toBe(false);
        expect(elicitationContextOf(meta({}), true).supported).toBe(false);
        expect(elicitationContextOf(meta({ elicitation: {} }), false)).toStrictEqual({
            supported: false,
            responses: {},
        });
    });

    it('carries the re-sent responses of a stateless request only', () => {
        expect(elicitationContextOf(meta({}), true).responses).toStrictEqual({ k: { action: 'cancel' } });
        expect(elicitationContextOf({ inputResponses: ['x'] }, true).responses).toStrictEqual({});
    });
});
