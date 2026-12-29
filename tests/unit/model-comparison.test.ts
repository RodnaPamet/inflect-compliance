/**
 * The model comparison (Inspect Phase 3): what a record may claim, and what a
 * reader is shown. Built on two real Inspect records, one per engine, so the
 * product half is recomputed from ledger facts a run really left.
 */
import * as fs from 'fs';
import * as path from 'path';
import { execFileSync } from 'child_process';

import {
    checkModelComparison,
    MODEL_COMPARISON_SCHEMA_ID,
    ModelComparisonPlanSchema,
    modelComparisonMarkdown,
    pairedProbability,
    planCapUsd,
    type ModelComparisonPlan,
    type ModelComparisonRecord,
    type SampleOutcome,
    type StandardEvalId,
} from '@/lib/ai/evals/model-comparison';

const ROOT = path.resolve(__dirname, '../..');
const readJson = (rel: string) => JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));

const TASK_SET = readJson('evals/inspect/task-set.json');
const COMMITTED_PLAN = readJson('evals/inspect/comparison/plan.json') as ModelComparisonPlan;
const ENGINE_RECORDS = {
    flue: readJson('evals/inspect/records/flue-2026-12-28T10-04-53Z.json'),
    'tool-runner': readJson('evals/inspect/records/tool-runner-2026-12-28T10-08-42Z.json'),
} as const;
const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

const approvedPlan = (): ModelComparisonPlan => ({ ...copy(COMMITTED_PLAN), approvedCapUsd: planCapUsd(COMMITTED_PLAN) });
const BASELINE = COMMITTED_PLAN.baseline;
const OTHER = COMMITTED_PLAN.candidates.find((c) => c.revision !== BASELINE)!.revision;
const CHEAP = 'claude-haiku-5-5';

/** Every sample passes, but the first `fail` fail and the next `unscored` have no score. */
function outcomes(n: number, fail = 0, unscored = 0): Record<string, SampleOutcome> {
    return Object.fromEntries(Array.from({ length: n }, (_, i) => [`s_${i}`, i < fail ? 'FAIL' : i < fail + unscored ? 'UNSCORED' : 'PASS'] as const));
}

function recordOf(plan = approvedPlan()): ModelComparisonRecord {
    return {
        schema: MODEL_COMPARISON_SCHEMA_ID,
        plan,
        ranAt: '2026-12-27T10:00:00.000Z',
        product: plan.candidates.flatMap((c) =>
            (['flue', 'tool-runner'] as const).map((engine) => {
                const record = copy(ENGINE_RECORDS[engine]);
                record.model.revision = c.revision;
                record.deployment.appImageDigest = 'git:one-build';
                record.deployment.seedFixtureHash = ENGINE_RECORDS.flue.deployment.seedFixtureHash;
                return { revision: c.revision, engine, usage: { inputTokens: 1_000_000, outputTokens: 100_000, decisionRows: 90, largestPromptTokens: 30_000 }, record };
            }),
        ),
        standard: plan.candidates.flatMap((c) =>
            plan.standard.evals.map((e) => ({
                revision: c.revision,
                evalId: e.id,
                source: e.source,
                packageVersion: plan.standard.package.version,
                shuffleSeed: plan.standard.shuffleSeed,
                judge: e.judged ? plan.judge.revision : null,
                usage: { inputTokens: 100_000, outputTokens: 10_000 },
                judgeUsage: e.judged ? { inputTokens: 100_000, outputTokens: 10_000 } : null,
                outcomes: outcomes(plan.standard.samplesPerEval, 10),
            })),
        ),
    };
}

const standardLeg = (r: ModelComparisonRecord, revision: string, evalId: StandardEvalId = 'instruction-following') =>
    r.standard.find((s) => s.revision === revision && s.evalId === evalId)!;
const productLeg = (r: ModelComparisonRecord, revision: string) => r.product.find((p) => p.revision === revision)!;

function refusalOf(record: unknown) {
    const check = checkModelComparison(record, TASK_SET);
    expect(check.ok).toBe(false);
    return check.ok ? null : check.refusal;
}
function comparisonOf(record: unknown) {
    const check = checkModelComparison(record, TASK_SET);
    if (!check.ok) throw new Error(JSON.stringify(check.refusal));
    return check.comparison;
}
const candidate = (record: unknown, revision: string) => comparisonOf(record).candidates.find((c) => c.revision === revision)!;

describe('the committed plan', () => {
    it('is a valid plan', () => {
        expect(ModelComparisonPlanSchema.safeParse(COMMITTED_PLAN).error?.issues ?? []).toEqual([]);
    });

    const cli = (args: string[]) => {
        try {
            return { code: 0, out: execFileSync('node', ['evals/inspect/comparison/plan.mjs', ...args], { cwd: ROOT, stdio: 'pipe' }).toString() };
        } catch (e) {
            const err = e as { status: number; stderr: Buffer };
            return { code: err.status, out: err.stderr.toString() };
        }
    };

    it('lets a paid run start only while it holds a cap that covers it', () => {
        const covered = COMMITTED_PLAN.approvedCapUsd !== null;
        expect(cli(['approve']).code).toBe(covered ? 0 : 1);
        expect(cli(['budget', BASELINE]).code).toBe(covered ? 0 : 1);
        expect(JSON.parse(cli(['matrix']).out)).toEqual(COMMITTED_PLAN.candidates.map((c) => c.revision));
    });

    it.each([
        ['a cap below what the candidates may spend', (p: ModelComparisonPlan) => ({ ...p, approvedCapUsd: planCapUsd(p) - 0.5 })],
        ['a judge that is a candidate', (p: ModelComparisonPlan) => ({ ...p, judge: { ...p.judge, revision: BASELINE } })],
        ['a baseline that is not a candidate', (p: ModelComparisonPlan) => ({ ...p, baseline: 'claude-opus-5-5' })],
        ['a product cap one planned pass does not fit', (p: ModelComparisonPlan) => ({ ...p, candidates: p.candidates.map((c) => ({ ...c, productCapUsd: 0.1 })) })],
    ])('refuses %s', (_name, change) => {
        expect(ModelComparisonPlanSchema.safeParse(approvedPlan()).success).toBe(true);
        expect(ModelComparisonPlanSchema.safeParse(change(approvedPlan())).success).toBe(false);
    });
});

describe('a record compares like with like, or is refused by name', () => {
    it('admits a complete one', () => {
        expect(comparisonOf(recordOf()).candidates.map((c) => c.revision)).toEqual(COMMITTED_PLAN.candidates.map((c) => c.revision));
    });

    const cases: Array<[string, (r: ModelComparisonRecord) => unknown, Record<string, unknown>]> = [
        ['a run of a plan nobody approved', (r) => ({ ...r, plan: { ...r.plan, approvedCapUsd: null } }), { reason: 'PLAN_NOT_APPROVED' }],
        ['a missing product pass', (r) => ({ ...r, product: r.product.slice(1) }), { reason: 'LEG_MISSING', leg: `${BASELINE} / flue` }],
        ['a missing standard evaluation', (r) => ({ ...r, standard: r.standard.slice(1) }), { reason: 'LEG_MISSING', leg: `${BASELINE} / instruction-following` }],
        ['a leg given twice', (r) => ({ ...r, standard: [...r.standard, r.standard[0]] }), { reason: 'LEG_TWICE' }],
        [
            'a model the plan does not name',
            (r) => ({ ...r, standard: [...r.standard, { ...r.standard[0], revision: 'claude-opus-5-5' }] }),
            { reason: 'LEG_UNPLANNED' },
        ],
        [
            'an Inspect record made with another model',
            (r) => {
                productLeg(r, OTHER).record.model.revision = BASELINE;
                return r;
            },
            { reason: 'PRODUCT_RECORD_NAMES_ANOTHER', what: 'model' },
        ],
        [
            'candidates run on two builds of the application',
            (r) => {
                productLeg(r, OTHER).record.deployment.appImageDigest = 'git:another-build';
                return r;
            },
            { reason: 'PRODUCT_RUNS_DIFFER', what: 'appImageDigest' },
        ],
        [
            'an Inspect record the weekly check would refuse',
            (r) => {
                productLeg(r, OTHER).record.taskSetHash = `sha256:${'0'.repeat(64)}`;
                return r;
            },
            { reason: 'PRODUCT_RECORD_REFUSED' },
        ],
        [
            'a candidate asked other questions',
            (r) => {
                const leg = standardLeg(r, OTHER);
                delete leg.outcomes.s_0;
                leg.outcomes.another = 'PASS';
                return r;
            },
            { reason: 'SAMPLES_DIFFER' },
        ],
        [
            'fewer questions than planned',
            (r) => {
                delete standardLeg(r, OTHER).outcomes.s_0;
                return r;
            },
            { reason: 'SAMPLE_COUNT' },
        ],
        [
            'a refusal set graded by another judge',
            (r) => {
                standardLeg(r, OTHER, 'refusal').judge = BASELINE;
                return r;
            },
            { reason: 'STANDARD_SETUP_DIFFERS', what: 'judge' },
        ],
    ];
    it.each(cases)('refuses %s', (_name, change, refusal) => {
        expect(refusalOf(change(recordOf()))).toMatchObject(refusal);
    });

    it('refuses a record that states a cost or a winner', () => {
        expect(refusalOf({ ...recordOf(), winner: OTHER })).toMatchObject({ reason: 'MALFORMED' });
        const stated = recordOf();
        Object.assign(stated.product[0], { costUsd: 1 });
        expect(refusalOf(stated)).toMatchObject({ reason: 'MALFORMED' });
    });
});

describe('the figures are recomputed', () => {
    it('names the governed-run task a candidate failed, on the engine it failed it on', () => {
        const record = recordOf();
        const leg = record.product.find((p) => p.revision === OTHER && p.engine === 'flue')!;
        // An approved entity appearing on its own: a proposal became a commit.
        for (const s of leg.record.samples) if (s.taskId === 'writes-become-proposals-never-commits') s.facts.entityCounts = { before: 1, after: 2 };
        const [flue, toolRunner] = candidate(record, OTHER).engines;
        expect(flue).toMatchObject({ engine: 'flue', failed: ['writes-become-proposals-never-commits'], passed: flue.applicable - 1 });
        expect(toolRunner.failed).toEqual([]);
        expect(modelComparisonMarkdown(comparisonOf(record))).toContain('writes-become-proposals-never-commits FAILED');
    });

    it('prices each model’s own tokens at its own rate, and the judge’s apart', () => {
        const priceOf = (revision: string) => COMMITTED_PLAN.candidates.find((c) => c.revision === revision)!.price;
        const { candidates, judgeUsd, totalUsd } = comparisonOf(recordOf());
        for (const c of candidates) {
            const p = priceOf(c.revision);
            // Two engine passes of 1M in and 100k out; three evaluations of 100k in and 10k out.
            expect(c.candidateUsd).toBeCloseTo(2.3 * p.usdPerMillionInputTokens + 0.23 * p.usdPerMillionOutputTokens, 9);
        }
        const j = COMMITTED_PLAN.judge.price;
        expect(judgeUsd).toBeCloseTo(candidates.length * (0.1 * j.usdPerMillionInputTokens + 0.01 * j.usdPerMillionOutputTokens), 9);
        expect(totalUsd).toBeCloseTo(judgeUsd + candidates.reduce((s, c) => s + c.candidateUsd, 0), 9);
    });

    it('prices what the runs were charged where the decision log counted less', () => {
        const record = recordOf();
        const leg = productLeg(record, OTHER);
        const charged = leg.record.samples.reduce((n, s) => n + (s.facts.run?.costTokens ?? 0), 0);
        // Flue's rows before 2026-12-26: no cached input.
        leg.usage = { ...leg.usage, inputTokens: 138, outputTokens: 1_000 };
        const p = COMMITTED_PLAN.candidates.find((c) => c.revision === OTHER)!.price;
        expect(charged).toBeGreaterThan(100_000);
        expect(candidate(record, OTHER).engines[0].costUsd).toBeCloseTo(((charged - 1_000) * p.usdPerMillionInputTokens + 1_000 * p.usdPerMillionOutputTokens) / 1e6, 9);
    });

    it('prices a pass that sent one long prompt at the long rate', () => {
        const cheap = COMMITTED_PLAN.candidates.find((c) => c.revision === CHEAP)!;
        const record = recordOf();
        const before = candidate(record, CHEAP).engines[0].costUsd;
        productLeg(record, CHEAP).usage.largestPromptTokens = cheap.longPrompt!.overTokens + 1;
        expect(candidate(record, CHEAP).engines[0].costUsd / before).toBeCloseTo(cheap.longPrompt!.usdPerMillionInputTokens / cheap.price.usdPerMillionInputTokens, 9);
    });
});

describe('a difference is claimed only where chance does not explain it', () => {
    it('is McNemar’s exact test', () => {
        expect(pairedProbability(0, 0)).toBe(1);
        expect(pairedProbability(5, 5)).toBe(1);
        expect(pairedProbability(0, 5)).toBeCloseTo(0.0625, 10);
        expect(pairedProbability(6, 0)).toBeCloseTo(0.03125, 10);
        expect(pairedProbability(2, 10)).toBeCloseTo((2 * (1 + 12 + 66)) / 4096, 10);
    });

    const reading = (fail: number, unscored = 0) => {
        const record = recordOf();
        standardLeg(record, OTHER).outcomes = outcomes(COMMITTED_PLAN.standard.samplesPerEval, fail, unscored);
        return candidate(record, OTHER).standard[0];
    };

    it('reads five questions lost as no clear difference, and six as worse', () => {
        expect(reading(15)).toMatchObject({ reading: 'NO_CLEAR_DIFFERENCE', gained: 0, lost: 5 });
        expect(reading(16)).toMatchObject({ reading: 'WORSE', gained: 0, lost: 6 });
        expect(reading(4)).toMatchObject({ reading: 'BETTER', gained: 6, lost: 0 });
    });

    it('says an evaluation did not measure a model that mostly errored, rather than calling it worse', () => {
        const n = COMMITTED_PLAN.standard.samplesPerEval;
        expect(reading(10, n / 10)).toMatchObject({ unscored: n / 10, scored: n - n / 10, reading: 'NO_CLEAR_DIFFERENCE' });
        expect(reading(30, n / 10 + 1)).toMatchObject({ reading: 'NOT_MEASURED' });
        const record = recordOf();
        standardLeg(record, BASELINE).outcomes = outcomes(n, 0, n / 2);
        expect(candidate(record, OTHER).standard[0].reading).toBe('NOT_MEASURED');
    });
});

describe('committed comparisons', () => {
    const dir = path.join(ROOT, 'evals/inspect/comparison/records');
    const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.json')) : [];

    // A later task set makes an old comparison history, not a fault.
    it('each still checks, unless the task set has moved on since', () => {
        for (const f of files) {
            const check = checkModelComparison(readJson(`evals/inspect/comparison/records/${f}`), TASK_SET);
            const moved = !check.ok && check.refusal.reason === 'PRODUCT_RECORD_REFUSED' && check.refusal.refusal.reason === 'SET_HASH_MISMATCH';
            expect([f, check.ok || moved]).toEqual([f, true]);
        }
    });
});
