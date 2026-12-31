/**
 * The PM module's latency harness (Islestone module A41b; Islestone's
 * `tests/unit/perf/harness.test.ts`, same licensor): what a run refuses, how a
 * figure is judged, and that the budget file, the runner and the seed agree.
 * No server and no clock.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { PM_PERF_PASSWORD } from '../../../scripts/pm-seed-scale/sign-in';
import { codeOf } from '../../helpers/source-blocks';

const ROOT = path.resolve(__dirname, '../../..');
const DIR = path.join(ROOT, 'scripts/pm-perf');
const budgets = JSON.parse(readFileSync(path.join(DIR, 'budgets.json'), 'utf8')) as { scenarios: Record<string, { budgets: Record<'10k' | '100k', { p50: number; p95: number }>; reportedBecause?: string }> };
const runner = codeOf(readFileSync(path.join(DIR, 'run.mjs'), 'utf8'));

/** Evaluate an expression over the ES module (`lib`), in plain Node, as the command runs it. */
function inLib<T>(expression: string, input: unknown = null): T {
    const script = `import * as lib from ${JSON.stringify(path.join(DIR, 'lib.mjs'))}; const input = ${JSON.stringify(input)}; process.stdout.write(JSON.stringify(await (async () => (${expression}))()));`;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(r.stderr);
    return JSON.parse(r.stdout) as T;
}

const summary = (p50: number | null, p95: number | null, count = 10) => ({ count, p50, p95, p99: p95, max: p95 });
const scenario = { label: 'One', budgets: { '10k': { p50: 100, p95: 200 }, '100k': { p50: 100, p95: 200 } } };
const attempt = (p95: number, over: object = {}) => ({ samples: 10, ok: 10, statuses: { 200: 10 }, problems: [], summary: summary(50, p95), verdict: { missed: p95 > 250, checks: [] }, ...over });

describe('the figures', () => {
    it('reads percentiles in milliseconds, and an empty list has none', () => {
        const [some, none] = inLib<Array<{ count: number; p50: number | null; p95: number | null }>>('[lib.summarise(input), lib.summarise([])]', Array.from({ length: 100 }, (_, i) => i + 1));
        expect(some!.count).toBe(100);
        expect(Math.round(some!.p50!)).toBe(50);
        expect(Math.round(some!.p95!)).toBe(95);
        expect(none).toEqual({ count: 0, p50: null, p95: null, p99: null, max: null });
    });

    it('gives a failed sample no time and keeps why; the warm-up is not counted', () => {
        const taken = inLib<{ ok: number; statuses: object; problems: string[]; summary: { count: number } }>(
            "lib.takeSamples(async (n) => { if (n === 3) throw new Error('refused'); return { ok: n !== 2, status: n === 2 ? 401 : 200, ms: 5 }; }, { samples: 4, warmup: 1 })",
        );
        expect(taken).toMatchObject({ ok: 2, statuses: { 200: 2, 401: 1, error: 1 }, problems: ['refused'], summary: { count: 2 } });
    });
});

describe('the verdict', () => {
    it('allows the tolerance on a time and none on a size, and an unmeasured figure misses', () => {
        const judged = inLib<Array<{ missed: boolean }>>(
            "[lib.judge(input.near, input.scenario, '10k', 0.25), lib.judge(input.over, input.scenario, '10k', 0.25), lib.judge(input.near, input.sized, '10k', 0.25, { bytes: 2048, gzipBytes: 100 }), lib.judge(input.none, input.scenario, '10k', 0.25)]",
            { near: summary(120, 249), over: summary(120, 251), none: summary(null, null, 0), scenario, sized: { ...scenario, answerKB: { raw: 1.9, gzip: 1 } } },
        );
        expect(judged.map((j) => j.missed)).toEqual([false, true, true, true]);
    });

    it('fails a run that measured nothing whether or not budgets are enforced', () => {
        const signedOut = { one: { label: 'One', attempts: [attempt(1, { ok: 0, statuses: { 401: 10 }, summary: summary(null, null, 0) })] } };
        const v = inLib<{ failed: boolean; refused: unknown[] }>('lib.verdictOf({ scenarios: input, enforce: false })', signedOut);
        expect(v.failed).toBe(true);
        expect(v.refused).toHaveLength(1);
        expect(inLib<{ failed: boolean }>('lib.verdictOf({ scenarios: {}, enforce: false })').failed).toBe(true);
    });

    it('fails a budget missed on every attempt, only when enforced and not where the file says why it is reported', () => {
        const twice = { label: 'One', attempts: [attempt(300), attempt(300)] };
        const once = { label: 'One', attempts: [attempt(300), attempt(240)] };
        const failed = inLib<boolean[]>('input.map(({ s, enforce }) => lib.verdictOf({ scenarios: { one: s }, enforce }).failed)', [
            { s: twice, enforce: true },
            { s: twice, enforce: false },
            { s: once, enforce: true },
            { s: { ...twice, reportedBecause: 'a finding not yet fixed' }, enforce: true },
        ]);
        expect(failed).toEqual([true, false, false, false]);
    });
});

describe('the budget file, the runner and the seed', () => {
    it('the budget file is sound, and an unsound one is refused', () => {
        expect(inLib<string[]>('lib.budgetProblems(input)', budgets)).toEqual([]);
        expect(inLib<string[]>('lib.budgetProblems(input)', { tolerance: 2, reruns: 1, samples: 200, warmup: 20, scenarios: { one: { label: '', budgets: { '10k': { p50: 3, p95: 2 } } } } })).toHaveLength(4);
    });

    it('a budget at 100,000 items is never below the one at 10,000', () => {
        const off = Object.entries(budgets.scenarios).filter(([, s]) => s.budgets['100k'].p95 < s.budgets['10k'].p95 || s.budgets['100k'].p50 < s.budgets['10k'].p50);
        expect(off.map(([id]) => id)).toEqual([]);
    });

    it('every scenario has a runner, and every runner a budget', () => {
        const body = runner.slice(runner.indexOf('    let watcher = null;\n    return {'), runner.indexOf('_close:'));
        const ids = [...body.matchAll(/^ {8}'?([a-z][a-z0-9-]*)'?: /gm)].map((m) => m[1]!);
        expect(ids.sort()).toEqual(Object.keys(budgets.scenarios).sort());
    });

    it('the runner signs in with the password the seed sets', () => {
        expect(/ PM_PERF_PASSWORD = '([^']+)'/.exec(runner)?.[1]).toBe(PM_PERF_PASSWORD);
    });
});
