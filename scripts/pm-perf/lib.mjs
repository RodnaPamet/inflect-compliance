/**
 * The PM module's latency harness, its pure half (Islestone module A41b;
 * Islestone's `scripts/perf/lib.mjs`, its Hardening H2b, same licensor, made
 * shorter): percentiles, the budget verdicts, the refusal of a run that
 * measured nothing, and the report. No network, no clock and no file system,
 * so `tests/unit/pm/latency-harness.test.ts` holds every rule; `run.mjs` is the
 * command that drives the server.
 *
 * `refusalsOf` is the lesson of `scripts/k6-summary-gate.mjs` (#4307): a month
 * of green nightly runs in which almost every request was signed out.
 *
 * Left out of the copy: the ratio rules (a nightly run holds one shape), the
 * browser timings, and the scenarios that need the worker or the
 * collaboration server.
 */
import { createHistogram } from 'node:perf_hooks';

/** The shapes a budget names (`scripts/pm-seed-scale/shapes.ts`; `mini` is never measured). */
export const SHAPES = ['10k', '100k'];

const round2 = (n) => Math.round(n * 100) / 100;
const fmt = (n) => (n === null || n === undefined ? '—' : String(n));
const positive = (n) => typeof n === 'number' && Number.isFinite(n) && n > 0;
const positiveInt = (n) => Number.isInteger(n) && n > 0;

/** p50, p95, p99 and max of `samples` in milliseconds, at microsecond resolution. An empty list has none: `count` 0, every figure `null`. */
export function summarise(samples) {
    const finite = samples.filter((s) => Number.isFinite(s) && s >= 0);
    if (finite.length === 0) return { count: 0, p50: null, p95: null, p99: null, max: null };
    const h = createHistogram({ lowest: 1, highest: 3_600_000_000, figures: 3 });
    for (const s of finite) h.record(Math.max(1, Math.round(s * 1000)));
    const ms = (us) => Math.round(us / 10) / 100;
    return { count: finite.length, p50: ms(h.percentile(50)), p95: ms(h.percentile(95)), p99: ms(h.percentile(99)), max: ms(h.max) };
}

/**
 * Warm a scenario, then take its samples one after another. A sample is
 * `{ ok, status, ms, problem }`; a runner that throws is a failed sample with
 * its message. Failed samples give no time: `refusalsOf` refuses the run.
 */
export async function takeSamples(runner, { samples, warmup }) {
    let run = 0;
    const sample = async () => {
        try {
            return await runner(run++);
        } catch (err) {
            return { ok: false, status: 'error', ms: NaN, problem: String(err?.message ?? err).slice(0, 200) };
        }
    };
    for (let i = 0; i < warmup; i++) await sample();
    const times = [];
    const statuses = {};
    const problems = new Set();
    for (let i = 0; i < samples; i++) {
        const s = await sample();
        statuses[s.status] = (statuses[s.status] ?? 0) + 1;
        if (s.problem) problems.add(s.problem);
        if (s.ok) times.push(s.ms);
    }
    return { samples, warmup, ok: times.length, statuses, problems: [...problems], summary: summarise(times) };
}

/** What is wrong with `budgets.json`, checked before anything runs; empty when sound. */
export function budgetProblems(budgets) {
    if (!budgets || typeof budgets !== 'object') return ['budgets.json is not an object'];
    const problems = [];
    if (!(typeof budgets.tolerance === 'number' && budgets.tolerance >= 0 && budgets.tolerance < 1)) problems.push('tolerance must be a fraction in [0, 1)');
    if (!(Number.isInteger(budgets.reruns) && budgets.reruns >= 0 && budgets.reruns <= 3)) problems.push('reruns must be 0 to 3');
    for (const key of ['samples', 'warmup']) if (!positiveInt(budgets[key])) problems.push(`${key} must be a positive integer`);
    const scenarios = Object.entries(budgets.scenarios ?? {});
    if (scenarios.length === 0) problems.push('no scenarios');
    for (const [id, s] of scenarios) {
        if (typeof s.label !== 'string' || s.label.length === 0) problems.push(`${id}: no label`);
        for (const shape of SHAPES) {
            const b = s.budgets?.[shape];
            if (!positive(b?.p95) || !positive(b?.p50) || b.p50 > b.p95) problems.push(`${id} ${shape}: a positive p50, at most a positive p95`);
        }
        for (const key of ['samples', 'warmup']) if (s[key] !== undefined && !positiveInt(s[key])) problems.push(`${id}: ${key} must be a positive integer`);
        if (s.reportedBecause !== undefined && !(typeof s.reportedBecause === 'string' && s.reportedBecause.length >= 20)) problems.push(`${id}: a scenario that is only reported says why`);
        if (s.answerKB !== undefined && !(positive(s.answerKB?.raw) && positive(s.answerKB?.gzip) && s.answerKB.gzip <= s.answerKB.raw)) problems.push(`${id}: an answer's size budget names its raw and gzipped KB`);
    }
    return problems;
}

/** Why a measurement cannot be believed, whatever its latency: a failed or signed-out request is not a sample. Empty when something was measured. */
export function refusalsOf(result) {
    const reasons = [];
    const statuses = Object.entries(result.statuses ?? {}).map(([status, n]) => `${status}×${n}`);
    if (result.ok < result.samples) reasons.push(`${result.ok} of ${result.samples} samples succeeded (statuses: ${statuses.join(', ') || 'none'})`);
    if (!result.summary || result.summary.count === 0) reasons.push('nothing was measured');
    return [...reasons, ...(result.problems ?? [])];
}

/**
 * A measurement against its budget at `shape`. A time's limit is its budget
 * widened by the tolerance; an answer's size does not vary between samples,
 * so its limit is its budget. An unmeasured figure is a miss.
 */
export function judge(summary, scenario, shape, tolerance, size = null) {
    const checks = ['p50', 'p95'].map((metric) => {
        const budget = scenario.budgets[shape][metric];
        const limit = round2(budget * (1 + tolerance));
        return { metric, measured: summary[metric], budget, limit, within: summary[metric] !== null && summary[metric] <= limit };
    });
    if (scenario.answerKB) {
        for (const [metric, bytes, budget] of [['raw KB', size?.bytes, scenario.answerKB.raw], ['gzip KB', size?.gzipBytes, scenario.answerKB.gzip]]) {
            const measured = typeof bytes === 'number' ? round2(bytes / 1024) : null;
            checks.push({ metric, measured, budget, limit: budget, within: measured !== null && measured <= budget });
        }
    }
    return { checks, missed: checks.some((c) => !c.within) };
}

/**
 * The run's verdict. A scenario that measured nothing fails the run always. A
 * missed budget fails it only with `enforce`, only when every attempt missed
 * (one re-run), and not where the budget file says the scenario is reported.
 */
export function verdictOf({ scenarios, enforce }) {
    const refused = [];
    const missed = [];
    const reported = [];
    for (const [id, s] of Object.entries(scenarios)) {
        const reasons = s.attempts.flatMap(refusalsOf);
        if (s.attempts.length === 0) reasons.push('nothing was measured');
        if (reasons.length > 0) refused.push({ id, reasons });
        else if (s.attempts.every((a) => a.verdict.missed)) (s.reportedBecause ? reported : missed).push(id);
    }
    return { failed: refused.length > 0 || Object.keys(scenarios).length === 0 || (enforce && missed.length > 0), refused, missed, reported };
}

/** The job summary's Markdown: every figure beside its budget. */
export function renderMarkdown(summary) {
    const v = summary.verdict;
    const lines = [
        `### PM latency (${summary.shape}${summary.enforce ? ', budgets enforced' : ', reported'})`,
        '',
        `Tolerance ${Math.round(summary.tolerance * 100)} %, one re-run of a miss. ${summary.startedAt}.`,
        '',
        '| Scenario | n | p50 ms | budget | p95 ms | budget | Verdict |',
        '|---|---:|---:|---:|---:|---:|---|',
    ];
    for (const [id, s] of Object.entries(summary.scenarios)) {
        const a = s.attempts[s.attempts.length - 1];
        const at = (metric) => a?.verdict?.checks.find((c) => c.metric === metric);
        const refusal = v.refused.find((r) => r.id === id);
        const verdict = refusal ? `**refused**: ${refusal.reasons.join('; ')}` : v.missed.includes(id) ? '**missed**' : v.reported.includes(id) ? `missed (reported: ${s.reportedBecause})` : 'within';
        const sizes = (a?.verdict?.checks ?? []).filter((c) => c.metric.endsWith('KB')).map((c) => `${fmt(c.measured)} of ${c.budget} ${c.metric}`);
        lines.push(`| ${s.label}${sizes.length ? ` (${sizes.join(', ')})` : ''} | ${a?.summary?.count ?? 0} | ${fmt(a?.summary?.p50)} | ${fmt(at('p50')?.budget)} | ${fmt(a?.summary?.p95)} | ${fmt(at('p95')?.budget)} | ${verdict}${s.attempts.length > 1 ? ` (attempt ${s.attempts.length})` : ''} |`);
    }
    lines.push('', v.failed ? '**Result: red.**' : 'Result: green.', '');
    return lines.join('\n');
}
