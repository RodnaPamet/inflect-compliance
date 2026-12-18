/**
 * The Inspect citation on an agent's Coverage tab (Inspect Phase 2.1).
 *
 * The usecase names the engine the workspace runs as a run would resolve it,
 * and cites the committed record for that engine, read from this checkout's
 * own `evals/inspect/`. A caller who cannot read the workspace is refused
 * before anything is resolved.
 */
jest.mock('@/lib/agentic/agent-driver-policy', () => ({
    resolveDriverForTenant: jest.fn(),
}));

import { getAgentInspectCitation } from '@/app-layer/usecases/agent-inspect-evidence';
import { resolveDriverForTenant } from '@/lib/agentic/agent-driver-policy';
import { makeRequestContext } from '../helpers/make-context';

const resolve = resolveDriverForTenant as jest.MockedFunction<typeof resolveDriverForTenant>;
const decided = (driver: string) => ({ driver }) as unknown as Awaited<ReturnType<typeof resolveDriverForTenant>>;

describe('getAgentInspectCitation', () => {
    beforeEach(() => resolve.mockReset());

    it.each(['flue', 'tool-runner'] as const)('cites the committed passing record for the workspace engine (%s)', async (engine) => {
        resolve.mockResolvedValue(decided(engine));
        const ctx = makeRequestContext('ADMIN');
        const citation = await getAgentInspectCitation(ctx);
        expect(resolve).toHaveBeenCalledWith(ctx.tenantId);
        expect(citation.engineDriver).toBe(engine);
        expect(citation.state).toBe('CITED');
    });

    it('says an engine with no Inspect arm was not evaluated, never that it passed', async () => {
        resolve.mockResolvedValue(decided('static'));
        const citation = await getAgentInspectCitation(makeRequestContext('ADMIN'));
        expect(citation).toEqual({ state: 'ENGINE_NOT_EVALUATED', engineDriver: 'static' });
    });

    it('refuses a caller who cannot read, before resolving the engine', async () => {
        await expect(getAgentInspectCitation(makeRequestContext('EXTERNAL_AUDITOR'))).rejects.toThrow();
        expect(resolve).not.toHaveBeenCalled();
    });
});
