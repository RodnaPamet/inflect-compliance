/**
 * The agent's and the group's monthly budgets, the pure half (Islestone module
 * 6.3f): what fits, and the cap a run is counted at. On real rows, with the
 * locks: `tests/integration/agent-run-budgets.test.ts`.
 */
import { fitsMonthlyBudget, UNRECORDED_RUN_TOKEN_CAP } from '@/lib/agentic/run-budgets';
import { createRunBudget, ENGINE_RUN_CAPS, resolveRunCaps } from '@/lib/agentic/run-caps';

const cardOf = (maxTokensPerRun: number) => ({ maxActionsPerRun: 1000, maxTokensPerRun });

describe('what fits a budget', () => {
    it('is what was used and what the live runs may still use, exactly up to it', () => {
        expect(fitsMonthlyBudget(300_000, { used: 100_000, held: 200_000 })).toBe(true);
        expect(fitsMonthlyBudget(299_999, { used: 100_000, held: 200_000 })).toBe(false);
        expect(fitsMonthlyBudget(300_000, { used: 300_001, held: 0 })).toBe(false);
    });

    it('is no run at all under a budget of 0, since the run asked about is among those counted', () => {
        expect(fitsMonthlyBudget(0, { used: 0, held: 10_000 })).toBe(false);
    });

    it("counts a run without a recorded cap at the engine's ceiling, which no card passes", () => {
        expect(UNRECORDED_RUN_TOKEN_CAP).toBe(ENGINE_RUN_CAPS.TOKENS);
        expect(resolveRunCaps(cardOf(10_000_000)).TOKENS.limit).toBe(UNRECORDED_RUN_TOKEN_CAP);
    });
});

describe('a run never uses more than it is counted at', () => {
    it('stays at what it started with when the card is widened while it waits', () => {
        expect(resolveRunCaps(cardOf(100_000), 20_000).TOKENS).toEqual({ limit: 20_000, source: 'POLICY_CARD' });
        expect(resolveRunCaps(null, 20_000).TOKENS).toEqual({ limit: 20_000, source: 'POLICY_CARD' });
        // What the ledger refuses, not only what it is told.
        const budget = createRunBudget({ caps: resolveRunCaps(cardOf(100_000), 20_000), now: () => 0, startedAtMs: 0, spent: { TOKENS: 19_000 } });
        expect(budget.charge('TOKENS', 1_001)).toMatchObject({ kind: 'TOKENS', limit: 20_000, used: 19_000 });
        expect(budget.charge('TOKENS', 1_000)).toBeNull();
    });

    it('is still held by a card narrowed meanwhile, at once', () => {
        expect(resolveRunCaps(cardOf(10_000), 50_000).TOKENS).toEqual({ limit: 10_000, source: 'POLICY_CARD' });
    });

    it("answers as before for a run at the engine's ceiling and for one older than the column", () => {
        expect(resolveRunCaps(null, ENGINE_RUN_CAPS.TOKENS).TOKENS).toEqual({ limit: ENGINE_RUN_CAPS.TOKENS, source: 'ENGINE' });
        expect(resolveRunCaps(cardOf(50_000), null)).toEqual(resolveRunCaps(cardOf(50_000)));
        expect(resolveRunCaps(null, null)).toEqual(resolveRunCaps(null));
    });
});
