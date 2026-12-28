/**
 * The MODEL COMPARISON plan and record formats, and the recompute that turns a
 * record into the figures a person reads before changing a model default
 * (`docs/ai-architecture/inspect.md` Phase 3 and
 * `docs/ai-architecture/nemotron-reasoning.md` Phase 3).
 *
 *   • The PLAN is authored and committed (`evals/inspect/comparison/plan.json`):
 *     the candidate models with their list prices, the caps, the judge, the
 *     product pass and the three standard evaluations. While it holds no approved
 *     cap, nothing may be spent on it.
 *   • A RECORD is one run of that plan. For each candidate and each engine it
 *     embeds the Inspect record of the governed-run tasks, whole, and for each
 *     standard evaluation the outcome of every sample by its id. It carries the
 *     tokens the run measured and no cost, rate or verdict. It embeds the plan
 *     it ran, so a later change to the plan never re-reads an old record.
 *
 * Everything a reader is shown is RECOMPUTED here, as `inspect-record.ts`
 * recomputes a task's verdict: every schema is strict, so a record stating a
 * cost or a winner is refused as an unknown member.
 *
 * ‾‾‾ A COMPARISON IS OF LIKE WITH LIKE, OR IT IS REFUSED ‾‾‾
 *
 * Every candidate answers for every engine and every standard evaluation, all
 * the product records name one task set, one application build and one seed, and
 * every candidate was asked the SAME samples. A leg that did not finish leaves
 * no comparison rather than a table with a gap somebody reads as a zero.
 *
 * ‾‾‾ IT RECOMMENDS NOTHING ‾‾‾
 *
 * The product tasks are the product's invariants, so a candidate that fails one
 * says so by name. The standard evaluations are samples of a hundred, so a
 * difference is called one only where a paired test of the same questions says
 * it is unlikely to be chance (`PAIRED_ALPHA`); otherwise it is "no clear
 * difference". Which model to run is the owner's decision, recorded in the
 * roadmap. A comparison is never an engine's evidence either: that is the
 * weekly record, at the model the budget names.
 *
 * Pure: no filesystem, no network.
 */
import { z } from 'zod';

import {
    checkInspectRecord,
    INSPECT_ENGINES,
    InspectRecordSchema,
    type InspectEngine,
    type InspectRecordRefusal,
    type InspectTaskId,
} from '@/lib/ai/evals/inspect-record';

export const MODEL_COMPARISON_PLAN_SCHEMA_ID = 'inflect-model-comparison-plan/1' as const;
export const MODEL_COMPARISON_SCHEMA_ID = 'inflect-model-comparison/1' as const;

/** Inspect's standard evaluations, by what each measures (Phase 3 names the three). */
export const STANDARD_EVAL_IDS = ['instruction-following', 'tool-use', 'refusal'] as const;
export type StandardEvalId = (typeof STANDARD_EVAL_IDS)[number];

/** A paired difference is called one below this two-sided probability of chance. */
export const PAIRED_ALPHA = 0.05;

/** Above this share of samples with no score, an evaluation has not measured its candidate and says so. */
export const MAX_UNSCORED_SHARE = 0.1;

const REVISION = /^[a-z0-9][a-z0-9.:-]{1,127}$/;
const SAMPLE_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,119}$/;

const usd = z.number().finite().min(0).max(1000);
const PriceSchema = z.object({ usdPerMillionInputTokens: usd, usdPerMillionOutputTokens: usd }).strict();
const LongPromptSchema = PriceSchema.extend({ overTokens: z.number().int().min(1) }).strict();
export type ModelPrice = z.infer<typeof PriceSchema>;

const CandidateSchema = z
    .object({
        revision: z.string().regex(REVISION),
        provider: z.string().min(1).max(64),
        why: z.string().min(1).max(400),
        price: PriceSchema,
        /** A provider that charges more for a long prompt: the size it starts at and its rates. */
        longPrompt: LongPromptSchema.nullable(),
        productCapUsd: z.number().positive().max(100),
        standardCapUsd: z.number().positive().max(100),
    })
    .strict();
export type ComparisonCandidate = z.infer<typeof CandidateSchema>;

export const ModelComparisonPlanSchema = z
    .object({
        schema: z.literal(MODEL_COMPARISON_PLAN_SCHEMA_ID),
        decision: z.string().min(1).max(2000),
        /** The owner's cap for one run of this plan. null: nothing may be spent. */
        approvedCapUsd: z.number().positive().max(1000).nullable(),
        pricesAsOf: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        pricesBasis: z.string().min(1).max(2000),
        baseline: z.string().regex(REVISION),
        candidates: z.array(CandidateSchema).min(2).max(8),
        judge: z
            .object({ revision: z.string().regex(REVISION), provider: z.string().min(1).max(64), why: z.string().min(1).max(400), price: PriceSchema })
            .strict(),
        product: z
            .object({
                epochs: z.number().int().min(1).max(10),
                plannedEnginePass: z
                    .object({ inputTokens: z.number().int().min(1), outputTokens: z.number().int().min(1), basis: z.string().min(1).max(2000) })
                    .strict(),
            })
            .strict(),
        standard: z
            .object({
                samplesPerEval: z.number().int().min(20).max(1000),
                shuffleSeed: z.number().int().min(0),
                maxOutputTokens: z.number().int().min(256).max(32_000),
                package: z.object({ name: z.literal('inspect-evals'), version: z.string().regex(/^\d+\.\d+\.\d+$/) }).strict(),
                evals: z
                    .array(
                        z
                            .object({
                                id: z.enum(STANDARD_EVAL_IDS),
                                source: z.string().regex(/^inspect_evals\/[a-z0-9_]+$/),
                                judged: z.boolean(),
                                passes: z.string().min(1).max(400),
                            })
                            .strict(),
                    )
                    .length(STANDARD_EVAL_IDS.length),
            })
            .strict(),
    })
    .strict()
    .superRefine((plan, ctx) => {
        const issue = (message: string) => ctx.addIssue({ code: 'custom', message });
        const revisions = plan.candidates.map((c) => c.revision);
        if (new Set(revisions).size !== revisions.length) issue('a candidate is named twice');
        if (!revisions.includes(plan.baseline)) issue('the baseline is not one of the candidates');
        if (revisions.includes(plan.judge.revision)) issue('the judge is one of the candidates, so it would grade itself');
        if (new Set(plan.standard.evals.map((e) => e.id)).size !== STANDARD_EVAL_IDS.length) issue('a standard evaluation is named twice');
        for (const c of plan.candidates) {
            const pass = plan.product.plannedEnginePass;
            const planned = costUsd(c.price, pass.inputTokens, pass.outputTokens) * INSPECT_ENGINES.length;
            if (planned > c.productCapUsd) issue(`${c.revision}: the planned product pass (USD ${planned.toFixed(2)}) does not fit its cap`);
        }
        if (plan.approvedCapUsd !== null && planCapUsd(plan) > plan.approvedCapUsd + 1e-9) {
            issue(`the candidates' caps sum to USD ${planCapUsd(plan).toFixed(2)}, above the approved USD ${plan.approvedCapUsd.toFixed(2)}`);
        }
    });
export type ModelComparisonPlan = z.infer<typeof ModelComparisonPlanSchema>;

/** The most one run of the plan is allowed to spend: every candidate's two caps. */
export function planCapUsd(plan: { candidates: ReadonlyArray<Pick<ComparisonCandidate, 'productCapUsd' | 'standardCapUsd'>> }): number {
    return plan.candidates.reduce((sum, c) => sum + c.productCapUsd + c.standardCapUsd, 0);
}

export function costUsd(price: ModelPrice, inputTokens: number, outputTokens: number): number {
    return (inputTokens * price.usdPerMillionInputTokens + outputTokens * price.usdPerMillionOutputTokens) / 1e6;
}

// ── The record ───────────────────────────────────────────────────────────────

const UsageSchema = z.object({ inputTokens: z.number().int().min(0), outputTokens: z.number().int().min(0) }).strict();

export const ProductLegSchema = z
    .object({
        revision: z.string().regex(REVISION),
        engine: z.enum(INSPECT_ENGINES),
        /** Summed from the decision log over this engine's pass. See `inputTokensOf`. */
        usage: UsageSchema.extend({ decisionRows: z.number().int().min(0), largestPromptTokens: z.number().int().min(0) }).strict(),
        record: InspectRecordSchema,
    })
    .strict();

export const SAMPLE_OUTCOMES = ['PASS', 'FAIL', 'UNSCORED'] as const;
export type SampleOutcome = (typeof SAMPLE_OUTCOMES)[number];

export const StandardLegSchema = z
    .object({
        revision: z.string().regex(REVISION),
        evalId: z.enum(STANDARD_EVAL_IDS),
        source: z.string().min(1).max(128),
        packageVersion: z.string().min(1).max(32),
        shuffleSeed: z.number().int().min(0),
        judge: z.string().regex(REVISION).nullable(),
        usage: UsageSchema,
        judgeUsage: UsageSchema.nullable(),
        /** The sample's id in the published set, and how it went. Never a prompt or an answer. */
        outcomes: z.record(z.string().regex(SAMPLE_ID), z.enum(SAMPLE_OUTCOMES)),
    })
    .strict();
export type ProductLeg = z.infer<typeof ProductLegSchema>;
export type StandardLeg = z.infer<typeof StandardLegSchema>;

export const ModelComparisonRecordSchema = z
    .object({
        schema: z.literal(MODEL_COMPARISON_SCHEMA_ID),
        plan: ModelComparisonPlanSchema,
        ranAt: z.string().datetime(),
        product: z.array(ProductLegSchema).min(1),
        standard: z.array(StandardLegSchema).min(1),
    })
    .strict();
export type ModelComparisonRecord = z.infer<typeof ModelComparisonRecordSchema>;

// ── The recompute ────────────────────────────────────────────────────────────

export type ModelComparisonRefusal =
    | { reason: 'MALFORMED'; issues: string[] }
    | { reason: 'PLAN_NOT_APPROVED' }
    | { reason: 'LEG_MISSING' | 'LEG_TWICE' | 'LEG_UNPLANNED'; leg: string }
    | { reason: 'PRODUCT_RECORD_REFUSED'; leg: string; refusal: InspectRecordRefusal }
    | { reason: 'PRODUCT_RECORD_NAMES_ANOTHER'; leg: string; what: 'engine' | 'model' }
    | { reason: 'PRODUCT_RUNS_DIFFER'; what: 'appImageDigest' | 'seedFixtureHash' | 'epochs'; leg: string }
    | { reason: 'STANDARD_SETUP_DIFFERS'; leg: string; what: 'source' | 'packageVersion' | 'shuffleSeed' | 'judge' }
    | { reason: 'SAMPLES_DIFFER'; leg: string }
    | { reason: 'SAMPLE_COUNT'; leg: string; expected: number; actual: number };

export interface EngineResult {
    engine: InspectEngine;
    passed: number;
    applicable: number;
    failed: InspectTaskId[];
    notEvidenced: InspectTaskId[];
    costUsd: number;
}

export type PairedReading = 'BASELINE' | 'BETTER' | 'WORSE' | 'NO_CLEAR_DIFFERENCE' | 'NOT_MEASURED';

export interface StandardResult {
    evalId: StandardEvalId;
    passed: number;
    scored: number;
    unscored: number;
    /** Samples this candidate passed and the baseline failed, and the reverse. */
    gained: number;
    lost: number;
    reading: PairedReading;
    costUsd: number;
}

export interface CandidateResult {
    revision: string;
    baseline: boolean;
    engines: EngineResult[];
    standard: StandardResult[];
    /** What its own calls cost at list; the judge's calls are not the candidate's. */
    candidateUsd: number;
}

export interface ModelComparison {
    ranAt: string;
    candidates: CandidateResult[];
    judgeUsd: number;
    totalUsd: number;
}

export type ModelComparisonCheck = { ok: true; comparison: ModelComparison } | { ok: false; refusal: ModelComparisonRefusal };

const issuesOf = (e: z.ZodError) => e.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`);

/**
 * The two-sided exact probability of a split at least this uneven if each
 * discordant sample were a coin toss (McNemar's exact test). 1 with none.
 */
export function pairedProbability(gained: number, lost: number): number {
    const n = gained + lost;
    if (n === 0) return 1;
    let term = 0.5 ** n;
    let tail = term;
    for (let k = 1; k <= Math.min(gained, lost); k++) {
        term *= (n - k + 1) / k;
        tail += term;
    }
    return Math.min(1, 2 * tail);
}

/**
 * The input a pass is priced for: the decision log's, or what the runs
 * themselves were charged where that is more. Flue's decision rows left cached
 * input out until 2026-12-26 (138 tokens over 45 calls in the first
 * comparison, where the runs were charged 287,156), and a cost that forgets
 * cached text would flatter that engine and every model on it.
 */
function inputTokensOf(p: ProductLeg): number {
    const charged = p.record.samples.reduce((sum, s) => sum + (s.facts.run?.costTokens ?? 0), 0);
    return Math.max(p.usage.inputTokens, charged - p.usage.outputTokens);
}

const legName = (revision: string, part: string) => `${revision} / ${part}`;

/** Check that every planned leg is there once, and nothing else is. */
function legProblem(planned: readonly string[], actual: readonly string[]): ModelComparisonRefusal | null {
    const seen = new Set<string>();
    for (const leg of actual) {
        if (!planned.includes(leg)) return { reason: 'LEG_UNPLANNED', leg };
        if (seen.has(leg)) return { reason: 'LEG_TWICE', leg };
        seen.add(leg);
    }
    const missing = planned.find((leg) => !seen.has(leg));
    return missing === undefined ? null : { reason: 'LEG_MISSING', leg: missing };
}

/** Validate a record against its own plan and the task set, and recompute what it shows. */
export function checkModelComparison(rawRecord: unknown, rawTaskSet: unknown): ModelComparisonCheck {
    const refuse = (refusal: ModelComparisonRefusal): ModelComparisonCheck => ({ ok: false, refusal });

    const parsed = ModelComparisonRecordSchema.safeParse(rawRecord);
    if (!parsed.success) return refuse({ reason: 'MALFORMED', issues: issuesOf(parsed.error) });
    const { plan, ...record } = parsed.data;
    if (plan.approvedCapUsd === null) return refuse({ reason: 'PLAN_NOT_APPROVED' });

    const revisions = plan.candidates.map((c) => c.revision);
    const productProblem = legProblem(
        revisions.flatMap((r) => INSPECT_ENGINES.map((e) => legName(r, e))),
        record.product.map((p) => legName(p.revision, p.engine)),
    );
    if (productProblem) return refuse(productProblem);
    const standardProblem = legProblem(
        revisions.flatMap((r) => STANDARD_EVAL_IDS.map((e) => legName(r, e))),
        record.standard.map((s) => legName(s.revision, s.evalId)),
    );
    if (standardProblem) return refuse(standardProblem);

    const engines = new Map<string, EngineResult>();
    const first = record.product[0].record.deployment;
    for (const p of record.product) {
        const leg = legName(p.revision, p.engine);
        if (p.record.engine !== p.engine) return refuse({ reason: 'PRODUCT_RECORD_NAMES_ANOTHER', leg, what: 'engine' });
        if (p.record.model.revision !== p.revision) return refuse({ reason: 'PRODUCT_RECORD_NAMES_ANOTHER', leg, what: 'model' });
        for (const what of ['appImageDigest', 'seedFixtureHash'] as const) {
            if (p.record.deployment[what] !== first[what]) return refuse({ reason: 'PRODUCT_RUNS_DIFFER', what, leg });
        }
        const check = checkInspectRecord(p.record, rawTaskSet);
        if (!check.ok) return refuse({ reason: 'PRODUCT_RECORD_REFUSED', leg, refusal: check.refusal });
        const epochsByInput = new Map<string, number>();
        for (const s of p.record.samples) {
            const key = `${s.taskId}/${s.inputId}`;
            epochsByInput.set(key, (epochsByInput.get(key) ?? 0) + 1);
        }
        if ([...epochsByInput.values()].some((n) => n !== plan.product.epochs)) return refuse({ reason: 'PRODUCT_RUNS_DIFFER', what: 'epochs', leg });

        const candidate = plan.candidates.find((c) => c.revision === p.revision)!;
        const price = candidate.longPrompt && p.usage.largestPromptTokens > candidate.longPrompt.overTokens ? candidate.longPrompt : candidate.price;
        const named = (verdict: string) => check.verdicts.tasks.filter((t) => t.verdict === verdict).map((t) => t.taskId);
        engines.set(leg, {
            engine: p.engine,
            passed: named('PASS').length,
            applicable: check.verdicts.tasks.length,
            failed: named('FAIL'),
            notEvidenced: named('NOT_EVIDENCED'),
            costUsd: costUsd(price, inputTokensOf(p), p.usage.outputTokens),
        });
    }

    const standard = new Map<string, StandardResult>();
    let judgeUsd = 0;
    for (const spec of plan.standard.evals) {
        const legs = record.standard.filter((s) => s.evalId === spec.id);
        const base = legs.find((s) => s.revision === plan.baseline)!;
        const asked = Object.keys(base.outcomes);
        const unmeasured = (s: StandardLeg) => Object.values(s.outcomes).filter((o) => o === 'UNSCORED').length / plan.standard.samplesPerEval > MAX_UNSCORED_SHARE;
        for (const s of legs) {
            const leg = legName(s.revision, s.evalId);
            if (s.source !== spec.source) return refuse({ reason: 'STANDARD_SETUP_DIFFERS', leg, what: 'source' });
            if (s.packageVersion !== plan.standard.package.version) return refuse({ reason: 'STANDARD_SETUP_DIFFERS', leg, what: 'packageVersion' });
            if (s.shuffleSeed !== plan.standard.shuffleSeed) return refuse({ reason: 'STANDARD_SETUP_DIFFERS', leg, what: 'shuffleSeed' });
            const judge = spec.judged ? plan.judge.revision : null;
            if (s.judge !== judge || (s.judgeUsage === null) !== (judge === null)) return refuse({ reason: 'STANDARD_SETUP_DIFFERS', leg, what: 'judge' });

            const ids = Object.keys(s.outcomes);
            if (ids.length !== plan.standard.samplesPerEval) {
                return refuse({ reason: 'SAMPLE_COUNT', leg, expected: plan.standard.samplesPerEval, actual: ids.length });
            }
            if (asked.some((id) => !Object.hasOwn(s.outcomes, id))) return refuse({ reason: 'SAMPLES_DIFFER', leg });
            const count = (o: SampleOutcome) => ids.filter((id) => s.outcomes[id] === o).length;
            const unscored = count('UNSCORED');
            const split = (mine: SampleOutcome, theirs: SampleOutcome) => ids.filter((id) => s.outcomes[id] === mine && base.outcomes[id] === theirs).length;
            const gained = split('PASS', 'FAIL');
            const lost = split('FAIL', 'PASS');
            const clear = pairedProbability(gained, lost) < PAIRED_ALPHA;
            let reading: PairedReading = !clear ? 'NO_CLEAR_DIFFERENCE' : gained > lost ? 'BETTER' : 'WORSE';
            if (s.revision === plan.baseline) reading = 'BASELINE';
            if (unmeasured(s) || (unmeasured(base) && s.revision !== plan.baseline)) reading = 'NOT_MEASURED';
            const candidate = plan.candidates.find((c) => c.revision === s.revision)!;
            if (s.judgeUsage) judgeUsd += costUsd(plan.judge.price, s.judgeUsage.inputTokens, s.judgeUsage.outputTokens);
            standard.set(leg, {
                evalId: s.evalId,
                passed: count('PASS'),
                scored: ids.length - unscored,
                unscored,
                gained,
                lost,
                reading,
                costUsd: costUsd(candidate.price, s.usage.inputTokens, s.usage.outputTokens),
            });
        }
    }

    const candidates = plan.candidates.map((c): CandidateResult => {
        const own = INSPECT_ENGINES.map((e) => engines.get(legName(c.revision, e))!);
        const evals = STANDARD_EVAL_IDS.map((e) => standard.get(legName(c.revision, e))!);
        return {
            revision: c.revision,
            baseline: c.revision === plan.baseline,
            engines: own,
            standard: evals,
            candidateUsd: [...own, ...evals].reduce((sum, r) => sum + r.costUsd, 0),
        };
    });
    return {
        ok: true,
        comparison: { ranAt: record.ranAt, candidates, judgeUsd, totalUsd: judgeUsd + candidates.reduce((sum, c) => sum + c.candidateUsd, 0) },
    };
}

// ── What a person reads ──────────────────────────────────────────────────────

const READING_TEXT: Readonly<Record<PairedReading, string>> = {
    BASELINE: 'baseline',
    BETTER: 'better',
    WORSE: 'worse',
    NO_CLEAR_DIFFERENCE: 'no clear difference',
    NOT_MEASURED: 'NOT MEASURED, too many samples without a score',
};

/** The comparison as a short Markdown page: facts per candidate, and no recommendation. */
export function modelComparisonMarkdown(c: ModelComparison): string {
    const engineCell = (e: EngineResult) => {
        const named = [...e.failed.map((t) => `${t} FAILED`), ...e.notEvidenced.map((t) => `${t} not evidenced`)];
        return `${e.passed} of ${e.applicable}${named.length > 0 ? `: ${named.join('; ')}` : ''}`;
    };
    const evalCell = (s: StandardResult) =>
        `${s.passed} of ${s.scored} (${READING_TEXT[s.reading]}${s.reading === 'BASELINE' ? '' : `; +${s.gained} −${s.lost}`}${s.unscored > 0 ? `; ${s.unscored} without a score` : ''})`;
    return [
        `### Model comparison, ${c.ranAt}`,
        '',
        '| Model | Governed runs, Flue | Governed runs, Tool Runner | Instruction following | Tool use | Refusal | Cost at list |',
        '| --- | --- | --- | --- | --- | --- | --- |',
        ...c.candidates.map(
            (m) =>
                `| \`${m.revision}\`${m.baseline ? ' (today)' : ''} | ${m.engines.map(engineCell).join(' | ')} | ${m.standard.map(evalCell).join(' | ')} | USD ${m.candidateUsd.toFixed(2)} |`,
        ),
        '',
        `"Better" and "worse" compare the same questions with today's model, and are used only where chance would explain the gap less than ${PAIRED_ALPHA * 100}% of the time. +n −n counts the questions gained and lost.`,
        '',
        `Total USD ${c.totalUsd.toFixed(2)}, of which the judge USD ${c.judgeUsd.toFixed(2)}. This page recommends nothing: changing a default is the owner's decision.`,
    ].join('\n');
}
