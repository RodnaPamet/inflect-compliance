/**
 * The app image stays small enough that its leftover copies do not fill the
 * production VM's disk (#6178).
 *
 * On 2026-12-08 the image was 11.6 GiB unpacked. Two defects made up most of
 * it, both measured out of main's image tarball:
 *   - `.next/cache/webpack`, webpack's build cache (4.1 GiB), which
 *     `next start` never reads;
 *   - a `chown -R nextjs:nodejs /app` in its own layer after the copies,
 *     which stored `.next` and `node_modules` a second time (5.7 GiB).
 * The VM keeps every replaced copy until a prune removes it, and three of them
 * took its disk to 88%.
 *
 * The CI ceiling step is what actually stops a regression: it measures the
 * built image. This file holds that the step exists and fails, by running its
 * script over files of known size, and that the two defects stay out of the
 * Dockerfile.
 */
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import * as yaml from 'js-yaml';

const ROOT = path.resolve(__dirname, '../..');
const CI_YML = path.join(ROOT, '.github/workflows/ci.yml');
const DOCKERFILE = path.join(ROOT, 'Dockerfile');

type Step = { name?: string; run?: string; env?: Record<string, string> };
type Workflow = { jobs: Record<string, { steps: Step[] }> };

const ceilingStep = (): Step => {
    const wf = yaml.load(fs.readFileSync(CI_YML, 'utf8')) as Workflow;
    const steps = wf.jobs.trivy.steps.filter((s) => s.name === 'Image size ceiling (#6178)');
    expect(steps).toHaveLength(1);
    return steps[0];
};

/** The step's script, with the tar path pointed at `tar`, run under bash. */
function runCeiling(step: Step, bytes: number): { code: number; out: string } {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'image-ceiling-'));
    const tar = path.join(dir, 'image.tar');
    fs.writeFileSync(tar, '');
    fs.truncateSync(tar, bytes);
    const script = (step.run ?? '').split('/tmp/image-${{ github.sha }}.tar').join(tar);
    try {
        const out = execFileSync('bash', ['-euo', 'pipefail', '-c', script], {
            env: { ...process.env, ...step.env },
            encoding: 'utf8',
        });
        return { code: 0, out };
    } catch (e) {
        const err = e as { status: number; stdout: string };
        return { code: err.status, out: err.stdout };
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

describe('the CI image size ceiling (#6178)', () => {
    it('sits in the trivy job, after the tar is downloaded', () => {
        const wf = yaml.load(fs.readFileSync(CI_YML, 'utf8')) as Workflow;
        const names = wf.jobs.trivy.steps.map((s) => s.name ?? '');
        const download = names.indexOf('Download image tarball');
        const ceiling = names.indexOf('Image size ceiling (#6178)');
        expect(download).toBeGreaterThan(-1);
        expect(ceiling).toBeGreaterThan(download);
    });

    it('passes a tar at the ceiling and fails one byte over it', () => {
        const step = ceilingStep();
        const ceiling = Number(step.env?.IMAGE_TAR_CEILING_BYTES);
        expect(Number.isInteger(ceiling) && ceiling > 0).toBe(true);

        expect(runCeiling(step, ceiling).code).toBe(0);
        const over = runCeiling(step, ceiling + 1);
        expect(over.code).toBe(1);
        expect(over.out).toContain('over the');
    });

    it('is low enough that either measured defect alone breaks it', () => {
        // The 2026-12-08 tar was 1,848,413,184 bytes with both defects in; the
        // smaller of the two, compressed, was about 0.5 GB. A ceiling above the
        // old size would let the defects back in silently.
        expect(Number(ceilingStep().env?.IMAGE_TAR_CEILING_BYTES)).toBeLessThan(1_848_413_184 - 500_000_000);
    });
});

describe('the Dockerfile keeps the two measured defects out (#6178)', () => {
    const text = fs.readFileSync(DOCKERFILE, 'utf8');
    const code = text
        .split('\n')
        .filter((l) => !l.trim().startsWith('#'))
        .join('\n');
    const lines = code.split('\n');
    const runner = lines.findIndex((l) => /^FROM\s.+\sAS\s+runner\b/.test(l));

    it('reads a runner stage, so the checks below read something', () => {
        expect(runner).toBeGreaterThan(0);
    });

    it('removes the webpack build cache in the builder, on the next build line', () => {
        const build = lines.slice(0, runner).filter((l) => /next build/.test(l));
        expect(build).toHaveLength(1);
        expect(build[0]).toMatch(/rm -rf .*\.next\/cache\/webpack/);
    });

    it('has no recursive chown, and owns the runner copies by flag', () => {
        expect(code).not.toMatch(/chown\s+(-\w*R|--recursive)/);
        const copies = lines.slice(runner).filter((l) => /^COPY\s.*--from=builder/.test(l));
        expect(copies.length).toBeGreaterThan(10);
        expect(copies.filter((l) => !l.includes('--chown=nextjs:nodejs'))).toEqual([]);
    });
});
