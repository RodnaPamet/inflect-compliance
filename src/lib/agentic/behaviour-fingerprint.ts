/**
 * The agent BEHAVIOUR FINGERPRINT — a nightly, per-agent, per-day detector
 * (Morpheus roadmap Phase 1, decision D-L1-3: a CPU detector in the worker
 * before Morpheus DFP).
 *
 * The circuit breaker (`circuit-breaker.ts`) judges an agent HOUR BY HOUR on
 * three signals, lazily, on the agent's own next call. This judges it DAY BY
 * DAY on a wider fingerprint, from the worker, after the day has closed. The
 * two answer different questions — "is this agent doing something different
 * right now" and "was yesterday unlike this agent's normal day" — and share
 * one response: a high enough score here latches the SAME breaker, through
 * `latchOnBehaviourAnomaly`, never a second one.
 *
 * ## This file is PURE, and the day is an argument
 *
 * No clock, no I/O, no Prisma. `usecases/agent-behaviour-fingerprint.ts` reads
 * the ledger and hands this file numbers; this file hands back a verdict.
 * The first question asked of any finding it raises is "would yesterday's
 * numbers have raised it", and only a pure function can answer that.
 *
 * ## The features are COUNTS — never content
 *
 * Every feature is a count or a sum of counts over columns named in
 * `FINGERPRINT_SOURCE_COLUMNS`. The guard
 * `tests/guards/agent-behaviour-fingerprint-content-free.test.ts` refuses a
 * column there that could carry content (any String that is not an identifier,
 * any encrypted field), and refuses any other column of those tables in the
 * ledger read. That allowlist is what keeps this a behaviour detector and
 * not a content reader (roadmap hardening G10).
 *
 * ## The statistic: rolling median and MAD, upward only
 *
 * The breaker's own robust pair (`median`, `medianAbsoluteDeviation`), for the
 * breaker's own reason: ONE unusual day among the learning days inflates a mean
 * and a σ enough to hide the next anomaly. Phase 0 measured it
 * (`docs/implementation-notes/2026-12-22-agent-fingerprint-decision.md`): a mean
 * and σ found 97 of 100 tripled days on a steady agent, and 3 of 100 once its
 * baseline held one 8× day. Four conditions keep normal days quiet:
 *
 *   1. NO VERDICT WITHOUT A BASELINE. Fewer than `BASELINE_MIN_DAYS` active
 *      baseline days is `LEARNING` — a recorded verdict, never a finding.
 *   2. A SPREAD FLOOR. A flat history has a MAD of 0, and every deviation from
 *      it is an infinite z. The floor (`max(SPREAD_FLOOR_ABSOLUTE,
 *      SPREAD_FLOOR_RATIO × median)`) turns "an agent that read exactly 10
 *      things every day reads 11" back into the non-event it is.
 *   3. AN ABSOLUTE DELTA PER FEATURE. A z alone fires on every quiet agent
 *      (2 → 6 is a tripling); a feature contributes only when it also moved by
 *      at least its `MIN_ABSOLUTE_DELTA`.
 *   4. A NEW PEAK. A MAD describes the middle of the days and says nothing of
 *      their tail, so on its own it flags an uneven agent's ordinary busy days.
 *      A feature contributes only when the day is also `PEAK_MULTIPLE` times
 *      the SECOND-highest of the last `BASELINE_PEAK_DAYS` baseline days. The
 *      second, not the highest, so that one unusual day cannot hide the next.
 *
 * What it does not see: an agent that is busy one day a week or at month end.
 * Its first busy day is judged anomalous and so never enters the baseline, and
 * every later one is judged against a baseline without it. The note has the
 * figures. A person accepting the behaviour does not cure it.
 *
 * Only UPWARD departures score. An agent that did less than usual is not a
 * threat this control exists for; an agent that went quiet needs no stop.
 *
 * ## A detector must not learn from the anomaly
 *
 * A day judged anomalous is stored with `inBaseline = false` and never enters
 * a later day's baseline — otherwise the first tripled day makes tripling
 * normal and the second one scores nothing. A LEARNING day does enter it: it is
 * the baseline being built.
 *
 * A change a PERSON accepted is the exception, and it is the breaker's own:
 * closing it `ACCEPTED_NEW_BASELINE` advances `baselineEpoch`, and days before
 * that epoch leave the fingerprint's baseline too (`personSetBaselineEpoch`,
 * `baselineDaysSinceEpoch`), so the agent re-learns from LEARNING. An anomaly
 * that did not latch leaves no breaker to close, so the same epoch is also
 * moved by a person's "accept as new normal" on the fingerprint panel
 * (`acceptAgentBehaviourBaseline`) — one decision, one column, both detectors.
 */

import { median, medianAbsoluteDeviation } from './circuit-breaker';

// ─── Vocabulary ─────────────────────────────────────────────────────

/**
 * The fingerprint, in a stable order. Each is a per-agent, per-UTC-day count.
 *
 *   readCalls         authorized read-class tool calls (AgentBehaviourWindow)
 *   proposeCalls      authorized propose-class tool calls
 *   orchestrateCalls  authorized orchestrate-class tool calls
 *   activeHours       hours in the day with at least one authorized call
 *   proposals         proposals the agent filed (AgentProposal)
 *   guardFlags        of those, the ones the output guard FLAGGED or QUARANTINED
 *   modelCalls        AI decision-log rows attributed to the agent (AiDecisionLog)
 *   tokens            tokensIn + tokensOut over those rows
 *
 * Written into anomaly rows and metric labels, so a member is never renamed.
 */
export const FINGERPRINT_FEATURES = [
    'readCalls',
    'proposeCalls',
    'orchestrateCalls',
    'activeHours',
    'proposals',
    'guardFlags',
    'modelCalls',
    'tokens',
] as const;
export type FingerprintFeature = (typeof FINGERPRINT_FEATURES)[number];
export type FingerprintFeatures = Readonly<Record<FingerprintFeature, number>>;

/**
 * The ONLY columns the fingerprint reads, per model. The ledger read
 * (`usecases/agent-behaviour-fingerprint-ledger.ts`) may name no other column
 * of these tables, and the content-free guard checks both that file against
 * this list and this list against the Prisma datamodel: an identifier or a
 * count, an enum, a timestamp — never a free-text String, never an encrypted
 * field.
 *
 * A model or column added here is a reviewed widening of what the detector may
 * see.
 */
export const FINGERPRINT_SOURCE_COLUMNS = {
    AgentBehaviourWindow: ['tenantId', 'agentId', 'windowStart', 'readCalls', 'proposeCalls', 'orchestrateCalls'],
    AgentProposal: ['tenantId', 'agentId', 'createdAt', 'guardVerdict'],
    AiDecisionLog: ['tenantId', 'agentId', 'createdAt', 'tokensIn', 'tokensOut'],
} as const;
export type FingerprintSourceModel = keyof typeof FINGERPRINT_SOURCE_COLUMNS;

/** The proposal guard verdicts counted as a guard flag. */
export const GUARD_FLAG_VERDICTS = ['FLAGGED', 'QUARANTINED'] as const;

/**
 * The verdict for one agent-day.
 *
 *   LEARNING   — too little baseline to judge. Recorded, never raised.
 *   STEADY     — judged, below threshold A.
 *   ANOMALOUS  — judged, at or above threshold A.
 */
export const FINGERPRINT_VERDICTS = ['LEARNING', 'STEADY', 'ANOMALOUS'] as const;
export type FingerprintVerdict = (typeof FINGERPRINT_VERDICTS)[number];

/**
 * What an ANOMALOUS day does.
 *
 *   FINDING — threshold A: a finding on the agent, for a person to read.
 *   LATCH   — threshold B: the finding, AND the existing circuit breaker
 *             latched OPEN with `BEHAVIOUR_ANOMALY` (when the operator has
 *             turned the latch on). A person closes it, as for every trip.
 */
export const ANOMALY_TIERS = ['FINDING', 'LATCH'] as const;
export type AnomalyTier = (typeof ANOMALY_TIERS)[number];

// ─── Thresholds ─────────────────────────────────────────────────────

/** Active baseline days required before any judgement. Two weeks of a daily agent. */
export const BASELINE_MIN_DAYS = 14;
/** The most recent baseline days the median and the spread are computed over. */
export const BASELINE_MAX_DAYS = 28;
/** The most recent baseline days the new-peak condition looks over: two month ends of a daily agent. */
export const BASELINE_PEAK_DAYS = 62;
/** A driving day is at least this many times the second-highest of those days. */
export const PEAK_MULTIPLE = 1.5;
/**
 * How far back a baseline day may be. An agent active twice a month would
 * otherwise judge today against last year.
 */
export const BASELINE_LOOKBACK_DAYS = 90;

/** Threshold A: a z at or above this raises a finding. */
export const Z_FINDING = 4;
/** Threshold B: a z at or above this latches the breaker (when the latch is on). */
export const Z_LATCH = 8;

/** The MAD of normally spread days, times this, is their σ: it puts a z on the usual scale. */
export const MAD_TO_SIGMA = 1.4826;
/** Spread floor: never below this many units… */
export const SPREAD_FLOOR_ABSOLUTE = 1;
/** …nor below this share of the median. */
export const SPREAD_FLOOR_RATIO = 0.1;

/**
 * The smallest upward move each feature must make to contribute, whatever its
 * z. Tokens move in thousands; hours move in ones.
 */
export const MIN_ABSOLUTE_DELTA: FingerprintFeatures = Object.freeze({
    readCalls: 20,
    proposeCalls: 5,
    orchestrateCalls: 5,
    activeHours: 4,
    proposals: 5,
    guardFlags: 3,
    modelCalls: 20,
    tokens: 20_000,
});

/**
 * The first day every engine's decision rows count a whole prompt. Before it,
 * Flue's rows left cached input out (`flue/prompt-tokens.ts`), so an agent's
 * `tokens` on an older day may be a twentieth of the same work today. Judged
 * across that line, every such agent's first corrected day would read as an
 * anomaly, high enough to latch its breaker, for doing what it always did. So
 * `tokens` drives nothing until it has a full baseline of days from here on;
 * the other seven features judge as before.
 */
export const TOKENS_COUNTED_WHOLE_FROM = '2026-12-29';

// ─── Scoring ────────────────────────────────────────────────────────

export interface FeatureReading {
    readonly feature: FingerprintFeature;
    readonly observed: number;
    /** The agent's usual day: the median of its baseline days. */
    readonly median: number;
    /** The floored spread the z divides by. */
    readonly spread: number;
    /** Upward z against the floored spread. Negative departures read as 0. */
    readonly z: number;
    /** Whether this feature cleared its z (threshold A), its absolute delta and its own recent peak, on days it can be compared with. */
    readonly driving: boolean;
}

export interface DayScore {
    readonly verdict: FingerprintVerdict;
    /** `null` unless ANOMALOUS. */
    readonly tier: AnomalyTier | null;
    /** The highest driving z, or 0. `null` while LEARNING: nothing was judged. */
    readonly score: number | null;
    /** Baseline days the judgement used. */
    readonly baselineDays: number;
    /** Every feature's reading, in `FINGERPRINT_FEATURES` order; empty while LEARNING. */
    readonly readings: readonly FeatureReading[];
    /** The features that drove an ANOMALOUS verdict, highest z first. */
    readonly drivers: readonly FeatureReading[];
    /** Whether this day may enter a later day's baseline. */
    readonly inBaseline: boolean;
}

/** Is the day active at all? A day with no activity is not a sample. */
export function isActiveDay(f: FingerprintFeatures): boolean {
    return FINGERPRINT_FEATURES.some((k) => f[k] > 0);
}

/** The floored spread every z divides by. */
export function flooredSpread(mad: number, centre: number): number {
    return Math.max(MAD_TO_SIGMA * mad, SPREAD_FLOOR_ABSOLUTE, SPREAD_FLOOR_RATIO * centre);
}

/** The second-highest value: the agent's own recent peak, less any one exceptional day. */
function secondHighest(values: readonly number[]): number {
    return [...values].sort((a, b) => b - a)[1] ?? 0;
}

/**
 * Score one agent-day against its baseline.
 *
 * `baseline` is the agent's prior IN-BASELINE days, any order; only the most
 * recent `BASELINE_PEAK_DAYS` are used (the median and the spread read the most
 * recent `BASELINE_MAX_DAYS` of those), so the caller may over-read. Each entry
 * carries its `day` (`YYYY-MM-DD`) so "most recent" is decided here, not by
 * whatever order the read returned.
 */
export function scoreDay(input: {
    readonly today: FingerprintFeatures;
    readonly baseline: readonly { readonly day: string; readonly features: FingerprintFeatures }[];
}): DayScore {
    const recent = [...input.baseline]
        .sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : 0))
        .slice(0, BASELINE_PEAK_DAYS);
    const history = recent.slice(0, BASELINE_MAX_DAYS);

    if (history.length < BASELINE_MIN_DAYS) {
        return {
            verdict: 'LEARNING',
            tier: null,
            score: null,
            baselineDays: history.length,
            readings: [],
            drivers: [],
            inBaseline: true,
        };
    }

    const readings: FeatureReading[] = FINGERPRINT_FEATURES.map((feature) => {
        const counted = (days: typeof recent) => (feature === 'tokens' ? days.filter((h) => h.day >= TOKENS_COUNTED_WHOLE_FROM) : days);
        const comparable = counted(history).length >= BASELINE_MIN_DAYS;
        const values = (comparable ? counted(history) : history).map((h) => h.features[feature]);
        const centre = median(values);
        const spread = flooredSpread(medianAbsoluteDeviation(values), centre);
        const observed = input.today[feature];
        const z = Math.max(0, (observed - centre) / spread);
        const driving =
            comparable
            && z >= Z_FINDING
            && observed - centre >= MIN_ABSOLUTE_DELTA[feature]
            && observed >= PEAK_MULTIPLE * secondHighest(counted(recent).map((h) => h.features[feature]));
        return { feature, observed, median: centre, spread, z, driving };
    });

    const drivers = readings.filter((r) => r.driving).sort((a, b) => b.z - a.z);
    if (drivers.length === 0) {
        return { verdict: 'STEADY', tier: null, score: 0, baselineDays: history.length, readings, drivers, inBaseline: true };
    }
    const score = drivers[0].z;
    return {
        verdict: 'ANOMALOUS',
        tier: score >= Z_LATCH ? 'LATCH' : 'FINDING',
        score,
        baselineDays: history.length,
        readings,
        drivers,
        // The detector must not learn from the anomaly (header).
        inBaseline: false,
    };
}

// ─── Feature building ───────────────────────────────────────────────

/** One agent's aggregated counts for one day, as the usecase reads them. */
export interface AgentDayCounts {
    readonly readCalls?: number | null;
    readonly proposeCalls?: number | null;
    readonly orchestrateCalls?: number | null;
    readonly activeHours?: number | null;
    readonly proposals?: number | null;
    readonly guardFlags?: number | null;
    readonly modelCalls?: number | null;
    readonly tokensIn?: number | null;
    readonly tokensOut?: number | null;
}

function n(v: number | null | undefined): number {
    return typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0;
}

/** Normalise one agent's counts into the fingerprint. Nulls are zero; negatives are zero. */
export function buildFeatures(c: AgentDayCounts): FingerprintFeatures {
    return {
        readCalls: n(c.readCalls),
        proposeCalls: n(c.proposeCalls),
        orchestrateCalls: n(c.orchestrateCalls),
        activeHours: Math.min(24, n(c.activeHours)),
        proposals: n(c.proposals),
        guardFlags: n(c.guardFlags),
        modelCalls: n(c.modelCalls),
        tokens: n(c.tokensIn) + n(c.tokensOut),
    };
}

// ─── Days ───────────────────────────────────────────────────────────

const DAY_MS = 86_400_000;

/** `YYYY-MM-DD` in UTC. */
export function dayKeyFor(at: Date): string {
    return at.toISOString().slice(0, 10);
}

/** The UTC day before `now` — the day a nightly run scores. */
export function previousUtcDay(now: Date): { day: string; start: Date; end: Date } {
    const todayStart = Math.floor(now.getTime() / DAY_MS) * DAY_MS;
    const start = new Date(todayStart - DAY_MS);
    return { day: dayKeyFor(start), start, end: new Date(todayStart) };
}

/** The first day a baseline may reach back to, for a scored day starting at `start`. */
export function baselineLookbackStart(start: Date): Date {
    return new Date(start.getTime() - BASELINE_LOOKBACK_DAYS * DAY_MS);
}

// ─── A person's re-baseline ─────────────────────────────────────────
//
// An anomalous day never enters a later baseline (header), so a DELIBERATE,
// lasting change — an owner doubling an agent's workload — would be scored
// against the pre-change days every night until they aged out of the 90-day
// look-back: about 76 nights of re-raised findings and, with the latch key on,
// a breaker re-latched every night a person closed it. The breaker already has
// the answer, `ACCEPTED_NEW_BASELINE`, which advances
// `AgentCircuitBreaker.baselineEpoch`. The fingerprint honours that same epoch,
// so one decision re-baselines both detectors and there is no second control.

/**
 * The re-baseline instant a PERSON set on this agent's breaker, or `null`.
 *
 * `baselineEpoch` defaults to the row's creation time, and the row is created by
 * whatever touches the breaker first — including a latch (`ensureBreakerRow`), the
 * fingerprint's own among them. An epoch at the creation instant is that
 * default, not a decision, and honouring it would let the act of latching wipe
 * the baseline the latch was judged against: a later `RESOLVED` close would
 * then re-learn from the anomaly. Only an epoch AFTER creation was moved, and
 * exactly two writers move it, both a person's "this change was intended":
 * `closeAgentCircuitBreaker` on `ACCEPTED_NEW_BASELINE` (an OPEN breaker), and
 * `acceptAgentBehaviourBaseline` (a CLOSED one, after an anomaly that did not
 * latch — Morpheus 1.3; it creates the row first when the agent has none, and
 * always writes an epoch strictly after `createdAt`). (The row has a single
 * insert site, `ensureBreakerRow`, raw SQL, where both columns take
 * `CURRENT_TIMESTAMP` from one statement, so a defaulted epoch equals
 * `createdAt` exactly.)
 *
 * `RESOLVED` leaves the epoch where it was, so the old baseline keeps judging:
 * "I fixed the agent" means the agent should look like it did before.
 */
export function personSetBaselineEpoch(
    breaker: { readonly baselineEpoch: Date; readonly createdAt: Date } | null | undefined,
): Date | null {
    if (!breaker) return null;
    return breaker.baselineEpoch.getTime() > breaker.createdAt.getTime() ? breaker.baselineEpoch : null;
}

/**
 * Keep only the baseline days that began at or after `epoch`. A day that began
 * before it holds behaviour from before the change a person accepted, even if
 * the change came at 10:00 that day, so it is discarded whole. `null` keeps
 * everything.
 */
export function baselineDaysSinceEpoch<T extends { readonly day: string }>(
    baseline: readonly T[],
    epoch: Date | null,
): T[] {
    if (epoch === null) return [...baseline];
    const from = epoch.getTime();
    return baseline.filter((b) => Date.parse(`${b.day}T00:00:00.000Z`) >= from);
}

// ─── Findings ───────────────────────────────────────────────────────

/** `Finding.sourceKind` for a behaviour anomaly. */
export const BEHAVIOUR_ANOMALY_FINDING_SOURCE_KIND = 'AGENT_BEHAVIOUR_ANOMALY';
/** `Finding.sourceRef` prefix: one finding per agent, reopened rather than duplicated. */
export const BEHAVIOUR_ANOMALY_REF_PREFIX = 'BEHAVIOUR_ANOMALY:';

export function behaviourAnomalySourceRef(agentId: string): string {
    return `${BEHAVIOUR_ANOMALY_REF_PREFIX}${agentId}`;
}

/** `IntegrationExecution.automationKey` for a fingerprint pass row. */
export const FINGERPRINT_AUTOMATION_KEY = 'agentic.agent_fingerprint';

/** Two decimals: what a reader of the "why" needs, and stable in JSON. */
export function round2(v: number): number {
    return Math.round(v * 100) / 100;
}

/** The "why", as stored on the anomaly row and quoted in the finding. Numbers and feature names only. */
export function driversForStorage(drivers: readonly FeatureReading[]): {
    feature: FingerprintFeature;
    observed: number;
    median: number;
    spread: number;
    z: number;
}[] {
    return drivers.map((d) => ({
        feature: d.feature,
        observed: d.observed,
        median: round2(d.median),
        spread: round2(d.spread),
        z: round2(d.z),
    }));
}

/** The finding's description: identifiers and numbers only, ending in the ownership sentence. */
export function anomalyFindingText(input: {
    agentId: string;
    agentName: string;
    day: string;
    tier: AnomalyTier;
    score: number;
    drivers: readonly FeatureReading[];
    baselineDays: number;
}): { title: string; description: string } {
    const why = input.drivers
        .map((d) => `${d.feature} ${d.observed} against a usual ${round2(d.median)} (z ${round2(d.z)})`)
        .join('; ');
    return {
        title: `Agent behaviour anomaly: ${input.agentName}`,
        description:
            `On ${input.day} (UTC) agent ${input.agentId} behaved unlike its own baseline of `
            + `${input.baselineDays} active days. Score ${round2(input.score)}, tier ${input.tier}. `
            + `Driving features: ${why}. The fingerprint reads counts only, never content. `
            + `The agent's accountable owner should confirm whether the change was intended.`,
    };
}
