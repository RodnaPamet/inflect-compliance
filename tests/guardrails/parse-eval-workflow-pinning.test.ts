/**
 * The parse-fidelity nightly's dated deferral (document parsing Phase 3.1 and
 * 3.4, `docs/ai-architecture/ragflow.md`).
 *
 *   1. The workflow carries at most one `PARSE-EVAL-NON-BLOCKING-UNTIL:` marker
 *      with a real date, and THIS GUARD COMPARES IT WITH THE CLOCK: it fails
 *      the day after the date, so the marker is removed (and the floors block)
 *      rather than outliving its deadline. The DAST lesson: a marker nobody
 *      parses never turns red (`dast-workflow-pinning.test.ts`).
 *   2. A deferral is short: at most 90 days ahead of today.
 *   3. The floors step reads THIS file's marker, so the date the guard holds
 *      is the date the job obeys, and no step softens the floors with
 *      `continue-on-error` — the deferral lives in the date, nowhere else.
 *   4. The job runs on a schedule, runs no Jest and uploads no coverage
 *      artifact (it sits outside the coverage partition), and is not on the
 *      product's evaluations switch, which it says in its header.
 *
 * The comparison itself is pinned against fixed clocks in
 * `tests/unit/parse-fidelity.test.ts` (`deferralLapsed`, `floorGate`).
 */
import * as fs from 'fs';
import * as path from 'path';
import * as yaml from 'js-yaml';

import { deferralLapsed, parseEvalDeferral } from '../../scripts/parse-fidelity/score';

const ROOT = path.resolve(__dirname, '../..');
const WORKFLOW = '.github/workflows/parse-fidelity.yml';
const MAX_DEFERRAL_DAYS = 90;

interface Step {
    name?: string;
    id?: string;
    run?: string;
    uses?: string;
    with?: Record<string, unknown>;
    'continue-on-error'?: unknown;
}

const text = fs.readFileSync(path.join(ROOT, WORKFLOW), 'utf8');
const wf = yaml.load(text) as {
    on: { schedule?: { cron: string }[] };
    jobs: Record<string, { steps: Step[] }>;
};
const steps = Object.values(wf.jobs).flatMap((j) => j.steps);

describe('the dated deferral', () => {
    const until = parseEvalDeferral(text);

    it('is a real date that has not lapsed', () => {
        // Once the date passes this fails: remove the marker in the same
        // diff, and the floors fail the nightly from then on.
        if (until === null) return; // no marker: the floors already block
        expect(deferralLapsed(until, new Date())).toBe(false);
    });

    it('is short: at most 90 days ahead', () => {
        if (until === null) return;
        const ahead = (Date.parse(`${until}T23:59:59Z`) - Date.now()) / 86_400_000;
        expect(ahead).toBeLessThanOrEqual(MAX_DEFERRAL_DAYS);
    });

    it('is read by the floors step from this very file, and nothing softens a failure', () => {
        const floors = steps.filter((s) => (s.run ?? '').includes('scripts/parse-fidelity/run.ts floors'));
        expect(floors).toHaveLength(1);
        expect(floors[0].id).toBe('floors');
        expect(floors[0].run).toContain(`--workflow ${WORKFLOW}`);
        expect(steps.filter((s) => s['continue-on-error'] !== undefined).map((s) => s.name)).toEqual([]);
    });
});

describe('the nightly', () => {
    it('runs on a schedule', () => {
        expect(wf.on.schedule?.map((s) => s.cron)).toEqual(['10 3 * * *']);
    });

    it('runs no Jest and uploads no coverage artifact, so it stays out of the coverage partition', () => {
        expect(steps.filter((s) => /\bjest\b/.test(s.run ?? ''))).toEqual([]);
        const uploads = steps.filter((s) => (s.uses ?? '').startsWith('actions/upload-artifact'));
        expect(uploads.map((s) => String(s.with?.name))).toEqual(['parse-fidelity-docling']);
    });

    it('says why it is not on the product’s evaluations switch', () => {
        expect(text).toMatch(/^#\s+NOT ON THE PRODUCT'S EVALUATIONS SWITCH, on purpose\./m);
        expect(text).not.toContain('EVALS_SWITCH_URL');
    });
});
