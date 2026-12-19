/**
 * P11.H — the idle-deal event names the sweep run that emitted it.
 *
 * A firing, its execution and its audit row reconcile to one
 * `CrmAutomationRun` through the event's `runId`. An event queued by a build
 * that did not name it is read with a null run; a run id that is not a short
 * string makes the whole event unreadable, never a guess.
 */
import { idleDealStableKey, parseCrmDealIdleEventData } from '@/lib/crm/automation-rules';

const IDLE_SINCE = '2026-12-01T08:00:00.000Z';
const BASE = { automationRuleId: 'rule-1', revision: 2, dealId: 'deal-1', idleSince: IDLE_SINCE };

describe('the idle-deal event data', () => {
    it('reads the run that emitted it', () => {
        expect(parseCrmDealIdleEventData({ ...BASE, runId: 'run-1' })).toEqual({
            automationRuleId: 'rule-1',
            revision: 2,
            dealId: 'deal-1',
            idleSince: new Date(IDLE_SINCE),
            runId: 'run-1',
        });
    });

    it('reads an event from an earlier build with no run', () => {
        expect(parseCrmDealIdleEventData(BASE)?.runId).toBeNull();
    });

    it.each([
        ['an empty run id', ''],
        ['a run id that is not a string', 42],
        ['a run id that is null', null],
        ['a run id longer than an id', 'r'.repeat(65)],
    ])('refuses the whole event for %s', (_label, runId) => {
        expect(parseCrmDealIdleEventData({ ...BASE, runId })).toBeNull();
    });

    it('keys each run’s event apart, so two runs each emit', () => {
        const input = { dealId: 'deal-1', idleSince: new Date(IDLE_SINCE), revision: 2 };
        const first = idleDealStableKey({ ...input, runId: 'run-1' });
        const second = idleDealStableKey({ ...input, runId: 'run-2' });
        expect(first).not.toBe(second);
        expect(first).toBe(`deal-1:${new Date(IDLE_SINCE).getTime()}:r2:run-1`);
    });
});
