/**
 * A member's Work IQ token has ONE writer (Agent 365 Step 5a).
 *
 * `Agent365WorkIqToken` holds a person's Microsoft access token. Two owner
 * decisions are enforced in one file and must stay there. The token is held
 * for ONE run: staged, claimed once, erased at settle by trigger. And it must
 * be the member's OWN account. A second writer could stage a token for
 * somebody else, re-point a claimed one at another run, or keep it past its
 * run. Raw SQL is a second path, and is checked too; the settle trigger lives
 * in a migration, which this scan does not read.
 *
 * Named for the invariant, not the step.
 */
import { readFileSync } from 'fs';

import { repoFiles, repoRelative } from '../helpers/repo-files';
import { codeOf } from '../helpers/source-blocks';

const SEAMS = ['src/app-layer/usecases/agent-365-work-iq.ts'];

const TOKEN_WRITE =
    /\bagent365WorkIqToken\s*\.\s*(create|createMany|createManyAndReturn|update|updateMany|updateManyAndReturn|upsert|delete|deleteMany)\s*\(/;
const RAW_TOKEN_WRITE = /\b(INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+"?Agent365WorkIqToken"?/i;

function codeOnly(src: string): string {
    return codeOf(src)
        .split('\n')
        .map((l) => codeOf(l))
        .join('\n');
}

describe('the Work IQ token has one write seam', () => {
    const sources = repoFiles({ under: 'src', extensions: ['.ts', '.tsx'] });
    const code = new Map(sources.map((abs) => [repoRelative(abs), codeOnly(readFileSync(abs, 'utf8'))]));

    it('scans a real population', () => {
        expect(sources.length).toBeGreaterThan(500);
        for (const seam of SEAMS) expect([...code.keys()]).toContain(seam);
    });

    it('writes the token in the Work IQ usecase only', () => {
        const writers = [...code.entries()]
            .filter(([, c]) => TOKEN_WRITE.test(c) || RAW_TOKEN_WRITE.test(c))
            .map(([f]) => f);
        expect(writers.sort()).toEqual([...SEAMS].sort());
    });

    it('the detectors fire on a planted writer, and not on a read', () => {
        expect(TOKEN_WRITE.test('await tx . agent365WorkIqToken . updateMany ({ where })')).toBe(true);
        expect(RAW_TOKEN_WRITE.test('DELETE FROM "Agent365WorkIqToken" WHERE 1=1')).toBe(true);
        expect(TOKEN_WRITE.test('await db.agent365WorkIqToken.findFirst({ where })')).toBe(false);
    });
});
