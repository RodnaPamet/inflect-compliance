/**
 * The managed-agents clean-up pass over a scripted client: the crash-window
 * listing pages until the provider says there is no next page and calls itself
 * truncated at the page cap; a session with no metadata is never taken; an
 * archive that fails is left pending; and once one call is refused, the rest
 * of the pass is given that outcome without being sent.
 */
jest.mock('@/env', () => ({ env: { NODE_ENV: 'test' } }));

import { CRASH_WINDOW_MAX_PAGES, listCrashWindow, runCleanupPass } from '@/lib/agentic/managed-agents/cleanup';
import { sessionMetadataFor } from '@/lib/agentic/managed-agents/definition';

type Client = Parameters<typeof runCleanupPass>[0];

interface FakeSession {
    id: string;
    metadata: Record<string, string> | null;
}

/** One page per entry of `pages`; `getNextPage` walks them in order. */
function pageChain(pages: FakeSession[][]) {
    const make = (i: number): {
        data: FakeSession[];
        hasNextPage: () => boolean;
        getNextPage: () => Promise<unknown>;
    } => ({
        data: pages[i] ?? [],
        hasNextPage: () => i < pages.length - 1,
        getNextPage: async () => make(i + 1),
    });
    return make(0);
}

function fakeClient(opts: {
    pages?: FakeSession[][];
    sessionRetrieve?: () => Promise<{ status: string }>;
    sessionDelete?: () => Promise<unknown>;
    agentRetrieve?: () => Promise<{ archived_at: string | null }>;
    agentArchive?: () => Promise<unknown>;
}) {
    const calls = { list: 0, sessionRetrieve: 0, agentRetrieve: 0, agentArchive: 0 };
    const client = {
        beta: {
            sessions: {
                list: async () => {
                    calls.list += 1;
                    return pageChain(opts.pages ?? [[]]);
                },
                retrieve: async () => {
                    calls.sessionRetrieve += 1;
                    return (opts.sessionRetrieve ?? (async () => ({ status: 'idle' })))();
                },
                delete: async () => (opts.sessionDelete ?? (async () => ({})))(),
            },
            agents: {
                retrieve: async () => {
                    calls.agentRetrieve += 1;
                    return (opts.agentRetrieve ?? (async () => ({ archived_at: null })))();
                },
                archive: async () => {
                    calls.agentArchive += 1;
                    return (opts.agentArchive ?? (async () => ({})))();
                },
            },
        },
    };
    return { client: client as unknown as Client, calls };
}

const ours = (id: string, runId: string): FakeSession => ({ id, metadata: sessionMetadataFor('tenant-1', runId) });

describe('listCrashWindow', () => {
    it('reads every page and skips a session that carries no metadata', async () => {
        const { client } = fakeClient({ pages: [[ours('s-1', 'run-1'), { id: 's-2', metadata: null }], [ours('s-3', 'run-3')]] });
        const listing = await listCrashWindow(client, 'agent-1', 'tenant-1', undefined);
        expect(listing).toEqual({
            ok: true,
            candidates: [
                { sessionId: 's-1', runId: 'run-1' },
                { sessionId: 's-3', runId: 'run-3' },
            ],
        });
    });

    it('calls the listing truncated once it has read the page cap and more remain', async () => {
        const pages = Array.from({ length: CRASH_WINDOW_MAX_PAGES + 1 }, (_, i) => [ours(`s-${i}`, `run-${i}`)]);
        const { client } = fakeClient({ pages });
        expect(await listCrashWindow(client, 'agent-1', 'tenant-1', undefined)).toEqual({ ok: false, outcome: 'LIST_TRUNCATED' });
    });

    it('takes exactly the cap when the last page is the cap-th', async () => {
        const pages = Array.from({ length: CRASH_WINDOW_MAX_PAGES }, (_, i) => [ours(`s-${i}`, `run-${i}`)]);
        const { client } = fakeClient({ pages });
        const listing = await listCrashWindow(client, 'agent-1', 'tenant-1', undefined);
        expect(listing.ok && listing.candidates.length).toBe(CRASH_WINDOW_MAX_PAGES);
    });
});

describe('runCleanupPass archiving', () => {
    const plan = { tenantId: 'tenant-1', sessionIds: ['s-1'], agentIds: ['agent-1'], listAgentIds: [] };
    const runsHeld = async () => new Set<string>();

    it('leaves an agent pending with its outcome when the archive is refused', async () => {
        const { client } = fakeClient({ agentArchive: async () => Promise.reject(Object.assign(new Error('rate'), { status: 429 })) });
        const result = await runCleanupPass(client, plan, { runsHeld });
        expect(result).toMatchObject({
            deletedSessionIds: ['s-1'],
            archivedAgentIds: [],
            remainingAgentIds: ['agent-1'],
            remaining: { 'agent-1': 'RATE_LIMITED' },
            reason: 'RATE_LIMITED',
        });
    });

    it('sends no archive once a session delete has had the key refused, giving the agent that outcome', async () => {
        const { client, calls } = fakeClient({
            sessionRetrieve: async () => Promise.reject(Object.assign(new Error('nope'), { status: 401 })),
        });
        const result = await runCleanupPass(client, plan, { runsHeld });
        expect(result.remaining).toEqual({ 's-1': 'AUTH_REFUSED', 'agent-1': 'AUTH_REFUSED' });
        expect(result.reason).toBe('AUTH_REFUSED');
        expect(calls.agentRetrieve).toBe(0);
        expect(calls.agentArchive).toBe(0);
    });
});
