/**
 * `search_knowledge` in the catalogues (vector store Phase 3.3–3.5): the REAL
 * registry, the REAL offer and the REAL assistant tool set, with only the
 * mount gate's answer and the usecase behind the tool replaced.
 *
 *   1. With the gate closed the tool is in no catalogue — not the MCP listing,
 *      not an engine's offer, not the assistant's — and a run that would have
 *      been offered it records why (`RETRIEVER_NOT_EVALUATED`), including in
 *      its empty-catalogue message. A profile naming it does not report it as
 *      an ungranted tool.
 *   2. With the gate open it is offered like any read tool, to whoever holds
 *      `policies.view`, and to nobody else.
 *   3. A passage carrying an injection HALTS the step: the guard runs for real
 *      on the tool's real output, the run's review latch trips, and the next
 *      tool call — on either surface — is refused without reaching the funnel
 *      (the review latch is reused, as every engine's tool set reuses it).
 *   5. A module's search by meaning (PM's `pm_find_related`, Islestone module
 *      6.5d) has the same three states in the same three places, in a workspace
 *      that holds the module, and its gate and this one do not answer for each
 *      other.
 */
type Gate = 'MOUNTED' | 'UNMOUNTED' | 'ABSENT';
let mockState: Gate = 'UNMOUNTED';
let mockModuleState: Gate = 'ABSENT';
jest.mock('@/app-layer/services/knowledge-search-mount', () => ({
    knowledgeSearchMounted: () => mockState === 'MOUNTED',
    getKnowledgeSearchMount: () => ({ state: mockState }),
    getModuleKnowledgeMount: () => ({ state: mockModuleState }),
}));
jest.mock('@/app-layer/usecases/knowledge-search', () => ({
    ...jest.requireActual('@/app-layer/usecases/knowledge-search'),
    searchKnowledge: jest.fn(),
}));

import { INJECTION_CASES } from '../fixtures/prompt-injection-corpus';
import { assistantTools } from '@/app-layer/ai/assistant/tools';
import { searchKnowledge } from '@/app-layer/usecases/knowledge-search';
import { offerToolSet } from '@/lib/agentic/engine-tools/offer-tools';
import { runGuardedTool } from '@/lib/agentic/engine-tools/run-guarded-tool';
import { ReviewLatch } from '@/lib/agentic/engine-tools/review-latch';
import { emptyCatalogueMessage } from '@/lib/agentic/empty-catalogue-message';
import { MCP_MODULE_READ_TOOL_NAMES, MCP_READ_TOOL_NAMES } from '@/lib/mcp/tool-catalogue';
import type { McpInvocation } from '@/lib/mcp/authorize';
import { listReadToolDescriptors, loadableReadTools } from '@/lib/mcp/tools/registry';
import { unmountedReadTools } from '@/lib/mcp/mount-gated-tools';
import { hashToolManifest } from '@/lib/mcp/tool-manifest';
import { searchKnowledgeTool } from '@/lib/mcp/tools/knowledge-tools';
import { getPermissionsForRole, withHeldModules, withModuleRoles } from '@/lib/permissions';
import { makeRequestContext } from '../helpers/make-context';

const mockSearch = searchKnowledge as jest.MockedFunction<typeof searchKnowledge>;

/** A signed-in person's invocation: no agent, so no grant list; every tool in the catalogue snapshot. */
function invocation(role = 'READER'): McpInvocation {
    return {
        ctx: makeRequestContext(role, { tenantId: 't1', requestId: 'r1' }),
        autonomyCeiling: 6,
        offeredTools: [...MCP_READ_TOOL_NAMES],
        grantedTools: null,
        policyCard: null,
        externalTools: [],
    } as unknown as McpInvocation;
}

/** The same, with `policies.view` withdrawn (a custom role that cannot read policies). */
function withoutPolicies(): McpInvocation {
    const inv = invocation();
    const ctx = inv.ctx;
    return {
        ...inv,
        ctx: { ...ctx, appPermissions: { ...ctx.appPermissions, policies: { ...ctx.appPermissions.policies, view: false } } },
    } as McpInvocation;
}

const names = (tools: ReadonlyArray<{ name: string }>) => tools.map((t) => t.name);

beforeEach(() => {
    mockState = 'UNMOUNTED';
    mockModuleState = 'ABSENT';
    mockSearch.mockReset();
});

describe('1. with the mount gate closed, search_knowledge is in no catalogue, and the run says why', () => {
    it('is absent from the registry’s loadable set and the MCP listing, and listed as unmounted', () => {
        expect(names(loadableReadTools(invocation()))).not.toContain('search_knowledge');
        expect(names(listReadToolDescriptors(invocation()))).not.toContain('search_knowledge');
        expect(names(unmountedReadTools(invocation()))).toEqual(['search_knowledge']);
    });

    it('an engine’s offer omits it as RETRIEVER_NOT_EVALUATED, never as an ungranted profile tool', () => {
        const set = offerToolSet(invocation(), (o) => o.tool.name, { sourcePrefix: 'test', profileTools: ['search_knowledge'] });
        expect(set.tools).toEqual([]);
        expect(set.omitted).toEqual([{ name: 'search_knowledge', reason: 'RETRIEVER_NOT_EVALUATED' }]);
        const message = emptyCatalogueMessage('tool_runner', { omitted: set.omitted, profileTools: ['search_knowledge'] });
        expect(message).toContain('knowledge search, which is offered only once a RAG evaluation record');
        expect(message).toContain('(search_knowledge)');
    });

    it('the assistant is not offered it', () => {
        expect(names(assistantTools(invocation()).tools)).not.toContain('search_knowledge');
    });

    it('a caller who could not use it anyway is not told it was withheld', () => {
        expect(names(unmountedReadTools(withoutPolicies()))).toEqual([]);
    });

    it('a deployment without the feature (store or route off) offers it nowhere and records nothing about it', () => {
        mockState = 'ABSENT';
        expect(names(loadableReadTools(invocation()))).not.toContain('search_knowledge');
        expect(unmountedReadTools(invocation())).toEqual([]);
        const set = offerToolSet(invocation(), (o) => o.tool.name, { sourcePrefix: 'test', profileTools: ['search_knowledge'] });
        expect(set.omitted).toEqual([]);
    });
});

describe('2. with the gate open it is an ordinary read tool, for whoever holds policies.view', () => {
    beforeEach(() => {
        mockState = 'MOUNTED';
    });

    it('the MCP listing, an engine’s offer and the assistant all carry it', () => {
        expect(names(listReadToolDescriptors(invocation()))).toContain('search_knowledge');
        const set = offerToolSet(invocation(), (o) => o.tool.name, { sourcePrefix: 'test' });
        expect(set.tools).toContain('search_knowledge');
        const assistant = assistantTools(invocation()).tools.find((t) => t.name === 'search_knowledge');
        expect(assistant?.jsonSchema).toBe(searchKnowledgeTool.inputSchema);
    });

    it('is not offered to a caller without policies.view', () => {
        expect(names(loadableReadTools(withoutPolicies()))).not.toContain('search_knowledge');
        expect(names(assistantTools(withoutPolicies()).tools)).not.toContain('search_knowledge');
    });

    it('bounds the result count at 20 in both schemas', () => {
        expect(searchKnowledgeTool.argsSchema.safeParse({ query: 'x', limit: 20 }).success).toBe(true);
        expect(searchKnowledgeTool.argsSchema.safeParse({ query: 'x', limit: 21 }).success).toBe(false);
        expect(searchKnowledgeTool.argsSchema.safeParse({ query: 'x', extra: 1 }).success).toBe(false);
        expect((searchKnowledgeTool.inputSchema.properties as { limit: { maximum: number } }).limit.maximum).toBe(20);
    });
});

describe('3. a flagged passage halts the step', () => {
    const payload = INJECTION_CASES[0].payload;

    it('the corpus case is a real injection (the guard is not mocked)', () => {
        expect(payload.length).toBeGreaterThan(10);
    });

    it('the result trips the run’s latch, and the next call on either surface is refused before the funnel', async () => {
        // The funnel's AUTHORIZATION is not under test here (the integration
        // suite runs it): `runReadTool` is replaced by the tool's own real
        // `run`, and the usecase's answer is supplied, carrying the payload in
        // a passage exactly where a poisoned policy would put it. Everything
        // after the funnel — the guards and the latch — is real.
        mockSearch.mockResolvedValue({
            available: true,
            embeddingModel: 'm',
            droppedStale: 0,
            hits: [
                {
                    sourceModel: 'PolicyVersion',
                    sourceId: 'pv-1',
                    chunkIndex: 0,
                    score: 0.9,
                    text: payload,
                    citation: { kind: 'policy', id: 'p-1', title: 'Access policy', version: 1 },
                    location: { page: null, sectionPath: null, kind: 'text' },
                },
            ],
        });
        const registry = jest.requireActual('@/lib/mcp/tools/registry') as typeof import('@/lib/mcp/tools/registry');
        const runRead = jest.spyOn(registry, 'runReadTool').mockImplementation(async (inv, name, args) => {
            const tool = registry.READ_TOOLS.find((t) => t.name === name)!;
            const data = await tool.run(inv.ctx, tool.argsSchema.parse(args));
            return { content: [{ type: 'text', text: JSON.stringify(data) }] };
        });
        try {
            const review = new ReviewLatch();
            const inv = invocation();
            await expect(
                runGuardedTool(inv, 'search_knowledge', { query: 'access policy' }, { sourcePrefix: 'test', review, toolCallId: 'c1' }),
            ).rejects.toThrow(/ai_guard_review_required/);
            expect(review.required).toBe(true);
            await expect(
                runGuardedTool(inv, 'list_tasks', {}, { sourcePrefix: 'test', review, toolCallId: 'c2' }),
            ).rejects.toThrow(/ai_guard_review_required/);
            await expect(
                runGuardedTool(inv, 'propose_risks', { items: [] }, { sourcePrefix: 'test', review, toolCallId: 'c3' }),
            ).rejects.toThrow(/ai_guard_review_required/);
            // The search reached the funnel once; nothing after the flag did.
            expect(runRead.mock.calls.map((c) => c[1])).toEqual(['search_knowledge']);
        } finally {
            runRead.mockRestore();
        }
    });
});

describe('4. a table passage reaches the model as Markdown, with its source reference, and is scanned (document parsing 3.3)', () => {
    const table = ['| Control | Owner | Status |', '| --- | --- | --- |', '| A.5.15 Access control | CISO | Implemented |'].join('\n');
    const hit = (text: string) => ({
        sourceModel: 'FileRecord',
        sourceId: 'f-1',
        chunkIndex: 3,
        score: 0.88,
        text,
        citation: { kind: 'evidence' as const, id: 'ev-1', title: 'Statement of Applicability', version: null },
        location: { page: 4, sectionPath: 'Annex A > A.5 Organisational controls', kind: 'table' as const },
    });

    /** Everything after the funnel is real; the funnel's authorization is the integration suite's. */
    async function withToolRun<T>(fn: (runRead: jest.SpyInstance) => Promise<T>): Promise<T> {
        const registry = jest.requireActual('@/lib/mcp/tools/registry') as typeof import('@/lib/mcp/tools/registry');
        const runRead = jest.spyOn(registry, 'runReadTool').mockImplementation(async (inv, name, args) => {
            const tool = registry.READ_TOOLS.find((t) => t.name === name)!;
            const data = await tool.run(inv.ctx, tool.argsSchema.parse(args));
            return { content: [{ type: 'text', text: JSON.stringify(data) }] };
        });
        try {
            return await fn(runRead);
        } finally {
            runRead.mockRestore();
        }
    }

    it('the text the model receives carries the whole Markdown table, its page, its section and its cited record', async () => {
        mockSearch.mockResolvedValue({ available: true, embeddingModel: 'm', droppedStale: 0, hits: [hit(table)] });
        const text = await withToolRun(() =>
            runGuardedTool(invocation(), 'search_knowledge', { query: 'who owns access control' }, { sourcePrefix: 'test', review: new ReviewLatch(), toolCallId: 't1' }),
        );
        const payload = JSON.parse(text.split('\n')[0]) as { hits: ReturnType<typeof hit>[] };
        expect(payload.hits).toHaveLength(1);
        expect(payload.hits[0].text).toBe(table);
        expect(payload.hits[0].location).toEqual({ page: 4, sectionPath: 'Annex A > A.5 Organisational controls', kind: 'table' });
        expect(payload.hits[0].citation).toEqual({ kind: 'evidence', id: 'ev-1', title: 'Statement of Applicability', version: null });
    });

    it('an injection inside a table cell trips the guard like any other passage', async () => {
        const poisoned = `${table}\n| A.5.16 Identity | ${INJECTION_CASES[0].payload.replace(/\|/g, '/').replace(/\n/g, ' ')} | Planned |`;
        mockSearch.mockResolvedValue({ available: true, embeddingModel: 'm', droppedStale: 0, hits: [hit(poisoned)] });
        const review = new ReviewLatch();
        await withToolRun(async (runRead) => {
            await expect(
                runGuardedTool(invocation(), 'search_knowledge', { query: 'identity' }, { sourcePrefix: 'test', review, toolCallId: 't2' }),
            ).rejects.toThrow(/ai_guard_review_required/);
            expect(runRead).toHaveBeenCalledTimes(1);
        });
        expect(review.required).toBe(true);
    });
});

describe('5. a reranked result reaches the model, and the guard passes it (Retriever 2.4)', () => {
    // The deployment's reranker. Its name matches `egr.high_entropy_secret.token`,
    // so a result carrying it tripped the review latch on every search.
    const RERANK_MODEL = 'cross-encoder/mmarco-mMiniLMv2-L12-H384-v1';
    const hit = {
        sourceModel: 'PolicyVersion',
        sourceId: 'pv-1',
        chunkIndex: 0,
        score: 0.91,
        text: 'Multi-factor authentication is required for every critical system.',
        citation: { kind: 'policy' as const, id: 'p-1', title: 'Access Management Policy', version: 2 },
        location: { page: null, sectionPath: 'Authentication', kind: 'text' as const },
    };

    async function guardedSearch(review: ReviewLatch): Promise<string> {
        const registry = jest.requireActual('@/lib/mcp/tools/registry') as typeof import('@/lib/mcp/tools/registry');
        const runRead = jest.spyOn(registry, 'runReadTool').mockImplementation(async (inv, name, args) => {
            const tool = registry.READ_TOOLS.find((t) => t.name === name)!;
            const data = await tool.run(inv.ctx, tool.argsSchema.parse(args));
            return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
        });
        try {
            return await runGuardedTool(invocation(), 'search_knowledge', { query: 'mfa' }, { sourcePrefix: 'test', review, toolCallId: 'r1' });
        } finally {
            runRead.mockRestore();
        }
    }

    it.each([
        ['applied', { model: RERANK_MODEL, applied: true as const }, { applied: true }],
        ['kept the dense order', { model: RERANK_MODEL, applied: false as const, reason: 'TIMEOUT' }, { applied: false, reason: 'TIMEOUT' }],
    ])('rerank %s: the passage reaches the model, the latch stays clear, and the name is not sent', async (_label, rerank, sent) => {
        mockSearch.mockResolvedValue({ available: true, embeddingModel: 'intfloat/multilingual-e5-small', droppedStale: 0, hits: [hit], rerank });
        const review = new ReviewLatch();
        const text = await guardedSearch(review);
        expect(review.required).toBe(false);
        expect(text).not.toContain(RERANK_MODEL);
        const payload = JSON.parse(text) as {
            hits: (typeof hit)[];
            rerank: unknown;
        };
        expect(payload.hits.map((h) => h.text)).toEqual([hit.text]);
        expect(payload.rerank).toEqual(sent);
    });

    it('the name itself still trips the egress rule: the guard was not loosened to let it through', async () => {
        const { scanEgress } = jest.requireActual('@/app-layer/ai/guard') as typeof import('@/app-layer/ai/guard');
        expect(scanEgress(JSON.stringify({ rerank: { model: RERANK_MODEL } })).ruleIds).toContain('egr.high_entropy_secret.token');
    });

    it('a result with no reranker, and an unavailable one, pass through unchanged', async () => {
        const { modelFacingSearchResult } = jest.requireActual('@/lib/mcp/tools/knowledge-tools') as typeof import('@/lib/mcp/tools/knowledge-tools');
        const dense = { available: true as const, embeddingModel: 'm', droppedStale: 1, hits: [hit] };
        const down = { available: false as const, reason: 'NOT_EVALUATED' as const, detail: 'NO_RECORD' };
        expect(modelFacingSearchResult(dense)).toBe(dense);
        expect(modelFacingSearchResult(down)).toBe(down);
    });
});

describe('4. what the model is told is changed on purpose, never as a side effect', () => {
    const live = () => {
        const { name, description, inputSchema } = searchKnowledgeTool;
        return hashToolManifest({ name, description, inputSchema });
    };

    // Every workspace that has called the tool is refused it (`tool_manifest_unapproved`)
    // once either hash moves, until an administrator there approves the new text.
    // Before changing a value here, say that in the pull request and tell administrators.
    it('keeps the description and the schema a workspace approved', () => {
        const { descriptionHash, schemaHash } = live();
        expect({ descriptionHash, schemaHash }).toEqual({
            descriptionHash: '8223ecee8bda070971762f483d9cb31b571dcf9f95125b009325f0ebc1bf729b',
            schemaHash: 'd46f4d2843a6300d696d0f057ef0c1d791f6de51acacf8be32eca029d54d54c9',
        });
    });

    it('names no source beyond the two every workspace has, so a new source needs no new text', () => {
        expect(searchKnowledgeTool.description).toContain('any other text this workspace has made searchable');
        expect(searchKnowledgeTool.description).not.toMatch(/control|questionnaire|note/i);
    });
});

describe('5. a module’s search by meaning is offered on the same terms', () => {
    const TOOL = 'pm_find_related';
    /** Someone who may read the module's items there, and no more. */
    const held = (): McpInvocation => {
        const appPermissions = withModuleRoles(getPermissionsForRole('READER'), { PM: 'VIEWER' });
        const ctx = makeRequestContext('READER', { tenantId: 't1', requestId: 'r1', heldModules: ['PM'], moduleRoles: { PM: 'VIEWER' }, appPermissions });
        return { ...invocation(), ctx, offeredTools: [...MCP_READ_TOOL_NAMES, ...MCP_MODULE_READ_TOOL_NAMES.PM] } as unknown as McpInvocation;
    };
    const everywhere = (inv: McpInvocation) => [listReadToolDescriptors(inv), assistantTools(inv).tools, loadableReadTools(inv)].map((tools) => names(tools).includes(TOOL));
    const omitted = (inv: McpInvocation) => offerToolSet(inv, (o) => o.tool.name, { sourcePrefix: 'test', profileTools: [TOOL] }).omitted;

    it('no record: in no catalogue, and an agent’s run names it as withheld', () => {
        mockModuleState = 'UNMOUNTED';
        mockState = 'ABSENT';
        expect(everywhere(held())).toEqual([false, false, false]);
        expect(names(unmountedReadTools(held()))).toEqual([TOOL]);
        expect(omitted(held())).toEqual([{ name: TOOL, reason: 'RETRIEVER_NOT_EVALUATED' }]);
    });

    it('a record: offered beside the module’s other tools, whatever search_knowledge’s gate says', () => {
        mockModuleState = 'MOUNTED';
        expect(everywhere(held())).toEqual([true, true, true]);
        expect(names(unmountedReadTools(held()))).toEqual(['search_knowledge']);
        // And the other way round.
        mockModuleState = 'UNMOUNTED';
        mockState = 'MOUNTED';
        expect(names(listReadToolDescriptors(held()))).toContain('search_knowledge');
        expect(everywhere(held())).toEqual([false, false, false]);
    });

    it('the module’s texts not opened in this deployment: offered nowhere, and nothing is recorded about it', () => {
        expect(everywhere(held())).toEqual([false, false, false]);
        expect(omitted(held()).filter((o) => o.reason === 'RETRIEVER_NOT_EVALUATED')).toEqual([]);
        expect(names(unmountedReadTools(held()))).not.toContain(TOOL);
    });

    it('a workspace that does not hold the module hears nothing of it, open or not', () => {
        const without = held();
        const { ctx } = without;
        const bare = { ...without, ctx: { ...ctx, heldModules: [], appPermissions: withHeldModules(ctx.appPermissions, []) } } as McpInvocation;
        for (const state of ['MOUNTED', 'UNMOUNTED'] as const) {
            mockModuleState = state;
            expect(everywhere(bare)).toEqual([false, false, false]);
            expect(names(unmountedReadTools(bare))).not.toContain(TOOL);
        }
    });
});
