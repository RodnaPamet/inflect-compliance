/**
 * #3484 — the concurrent-run cap's decision, without a database.
 *
 * Every case here is a way the obvious implementation goes wrong:
 *
 *   - `cap || null` collapses 0 into "nobody set one", turning the one value
 *     that means "stop" into the one that means "the default holds".
 *   - `inFlight <= cap` admits one more run than the cap allows, and passes
 *     every test that only checks a tenant far from its cap.
 *   - A negative stored cap read as "unlimited" turns a typo into a bypass.
 *   - A status list that names a status the enum does not have looks correct
 *     and counts nothing.
 */
import { WorkflowRunStatus } from '@prisma/client';

import {
    CONCURRENCY_CAP_SETTING_MESSAGE,
    concurrencyRefusalReason,
    countedStatuses,
    DEFAULT_CONCURRENT_RUNS,
    evaluateConcurrency,
    isLiveRunStatus,
    isSettableConcurrencyCap,
    limitHolds,
    limitInForce,
    LIVE_RUN_STATUSES,
    MAX_CONCURRENCY_CAP,
    normaliseCap,
} from '@/lib/agentic/run-concurrency';

describe('normaliseCap', () => {
    it('keeps NULL and ZERO apart — they are opposite instructions', () => {
        // `cap ?? null` is right and `cap || null` is the bug: the latter turns
        // "no agentic run may start" into "nobody set a number".
        expect(normaliseCap(null)).toBeNull();
        expect(normaliseCap(undefined)).toBeNull();
        expect(normaliseCap(0)).toBe(0);
    });

    it('floors a negative to ZERO, not to unlimited', () => {
        // A CHECK constraint refuses a negative at the database, so this should
        // never see one. It floors in the SAFE direction anyway: refusing runs
        // loudly beats reading a typo as "no cap".
        expect(normaliseCap(-1)).toBe(0);
        expect(normaliseCap(-9999)).toBe(0);
    });

    it('truncates a fractional cap rather than admitting a part-run', () => {
        expect(normaliseCap(2.9)).toBe(2);
    });

    it('treats a non-finite cap as no cap, and says so by returning null', () => {
        expect(normaliseCap(Number.NaN)).toBeNull();
        expect(normaliseCap(Number.POSITIVE_INFINITY)).toBeNull();
    });
});

describe('limitInForce', () => {
    it("holds a workspace without a number to the deployment's, and says whose it is", () => {
        expect(DEFAULT_CONCURRENT_RUNS).toBe(2);
        for (const unset of [null, undefined]) expect(limitInForce(unset, 2)).toEqual({ cap: 2, setBy: 'DEPLOYMENT' });
    });

    it("lets the workspace's own number win, a higher one and 0 too", () => {
        for (const cap of [0, 1, 50]) expect(limitInForce(cap, 2)).toEqual({ cap, setBy: 'WORKSPACE' });
    });

    it("counts every live run against the workspace's own, and only those at work against the default", () => {
        expect(countedStatuses(limitInForce(3, 2))).toEqual(LIVE_RUN_STATUSES);
        expect(countedStatuses(limitInForce(null, 2))).toEqual(['RUNNING']);
    });

    it("the workspace's own is about every run, and the default about those that ask a model", () => {
        expect([limitInForce(3, 2), limitInForce(null, 2)].map((l) => [limitHolds(l, true), limitHolds(l, false)])).toEqual([[true, true], [true, false]]);
    });
});

describe('evaluateConcurrency', () => {
    const cap = (n: number) => limitInForce(n, DEFAULT_CONCURRENT_RUNS);

    it('refuses AT the cap, not one past it', () => {
        // The off-by-one that `<=` produces. A tenant with 3 in flight and a
        // cap of 3 is AT the cap; a fourth is what the cap exists to prevent.
        expect(evaluateConcurrency(cap(3), 2).allowed).toBe(true);
        expect(evaluateConcurrency(cap(3), 3).allowed).toBe(false);
        expect(evaluateConcurrency(cap(3), 4).allowed).toBe(false);
    });

    it('a cap of ZERO refuses the first run', () => {
        const v = evaluateConcurrency(cap(0), 0);
        expect(v.allowed).toBe(false);
        expect(v.headroom).toBe(0);
    });

    it('reports headroom, floored at zero when a tenant is over its cap', () => {
        // Over-cap is reachable: the cap can be LOWERED while runs are in
        // flight. A negative headroom would render as "-2 remaining".
        expect(evaluateConcurrency(cap(5), 2).headroom).toBe(3);
        expect(evaluateConcurrency(cap(2), 5).headroom).toBe(0);
    });

    it('floors a nonsense count rather than trusting it', () => {
        expect(evaluateConcurrency(cap(1), -3).inFlight).toBe(0);
    });

    it('gives a cap of 0 a reason of its own: waiting never ends it', () => {
        // What a run of a module's own does with each is in tests/unit/agentic/ad-hoc-question-ask.test.ts;
        // the sentences are asserted where they are thrown, in the integration suite.
        expect(concurrencyRefusalReason(evaluateConcurrency(cap(0), 0))).toBe('AGENT_RUNS_CAPPED_AT_ZERO');
        expect(concurrencyRefusalReason(evaluateConcurrency(cap(1), 1))).toBe('AGENT_RUN_CAP_REACHED');
    });
});

describe('LIVE_RUN_STATUSES', () => {
    it('is a SUBSET of the generated WorkflowRunStatus enum', () => {
        // The control that catches a status that does not exist. The first
        // draft of this list carried `PENDING`, which sounds like a run status
        // and is not one — `WorkflowRunStatus` has no such member, so the cap
        // would have counted it and matched nothing while the list claimed
        // otherwise. Read off the GENERATED CLIENT, so the schema is the
        // authority rather than this file.
        const real = Object.keys(WorkflowRunStatus);
        for (const s of LIVE_RUN_STATUSES) expect(real).toContain(s);
    });

    it('and names every non-terminal one — the complement is exactly the terminal set', () => {
        // The other direction. A subset assertion alone passes for an EMPTY
        // list, which would make every cap unlimited.
        const real = Object.keys(WorkflowRunStatus);
        const notLive = real.filter((s) => !isLiveRunStatus(s));
        // EMPTY_CATALOGUE joined the terminal side in #3869 — a run that
        // resolved no tools is over. It reached this assertion rather than
        // slipping into the live set, which is this test doing its job: the
        // classification is deliberate, not inherited from where the value was
        // declared in the enum.
        expect(notLive.sort()).toEqual(['ABORTED', 'COMPLETED', 'EMPTY_CATALOGUE', 'FAILED']);
        expect(LIVE_RUN_STATUSES.length).toBe(real.length - notLive.length);
    });

    it('fails CLOSED on a status nobody taught it', () => {
        // A status added to the enum without being classified here must not
        // count as live: a cap that counted it would refuse tenants for a
        // state this module cannot reason about.
        expect(isLiveRunStatus('SOMETHING_NEW')).toBe(false);
    });
});

describe('isSettableConcurrencyCap (#4471)', () => {
    it('admits none, zero, and every whole number up to the limit', () => {
        expect(isSettableConcurrencyCap(null)).toBe(true);
        expect(isSettableConcurrencyCap(0)).toBe(true);
        expect(isSettableConcurrencyCap(7)).toBe(true);
        expect(isSettableConcurrencyCap(MAX_CONCURRENCY_CAP)).toBe(true);
    });

    it('refuses past the limit, below zero, and a fraction rather than flooring it', () => {
        expect(isSettableConcurrencyCap(MAX_CONCURRENCY_CAP + 1)).toBe(false);
        expect(isSettableConcurrencyCap(-1)).toBe(false);
        expect(isSettableConcurrencyCap(2.5)).toBe(false);
        expect(isSettableConcurrencyCap(Number.NaN)).toBe(false);
    });

    it('the refusal states the limit', () => {
        expect(MAX_CONCURRENCY_CAP).toBe(1000);
        expect(CONCURRENCY_CAP_SETTING_MESSAGE).toContain(String(MAX_CONCURRENCY_CAP));
    });
});
