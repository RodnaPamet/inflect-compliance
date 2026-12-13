/**
 * A Work IQ tool list has ONE writer (Agent 365 Step 5b2).
 *
 * `Agent365WorkIqToolCatalogue` holds the definitions a reviewer read from a
 * Work IQ server with their own Microsoft sign-in, and pins are taken from it
 * in place of a live read. The owner's rules live in one file and must stay
 * there: it is written only from a read made with the reviewer's OWN account,
 * it keeps no token, and it lasts 15 minutes. A second writer could plant
 * definitions nobody read from Work IQ, which a pin would then attest. Raw SQL
 * is a second path, and is checked too.
 *
 * Named for the invariant, not the step.
 */
import { readFileSync } from 'fs';

import { repoFiles, repoRelative } from '../helpers/repo-files';
import { codeOf } from '../helpers/source-blocks';

const SEAMS = ['src/app-layer/usecases/agent-365-work-iq-tool-review.ts'];

const TOKEN_WRITE =
    /\bagent365WorkIqToolCatalogue\s*\.\s*(create|createMany|createManyAndReturn|update|updateMany|updateManyAndReturn|upsert|delete|deleteMany)\s*\(/;
const RAW_TOKEN_WRITE = /\b(INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+"?Agent365WorkIqToolCatalogue"?/i;

function codeOnly(src: string): string {
    return codeOf(src)
        .split('\n')
        .map((l) => codeOf(l))
        .join('\n');
}

describe('the Work IQ tool list has one write seam', () => {
    const sources = repoFiles({ under: 'src', extensions: ['.ts', '.tsx'] });
    const code = new Map(sources.map((abs) => [repoRelative(abs), codeOnly(readFileSync(abs, 'utf8'))]));

    it('scans a real population', () => {
        expect(sources.length).toBeGreaterThan(500);
        for (const seam of SEAMS) expect([...code.keys()]).toContain(seam);
    });

    it('writes the tool list in the tool review usecase only', () => {
        const writers = [...code.entries()]
            .filter(([, c]) => TOKEN_WRITE.test(c) || RAW_TOKEN_WRITE.test(c))
            .map(([f]) => f);
        expect(writers.sort()).toEqual([...SEAMS].sort());
    });

    it('the detectors fire on a planted writer, and not on a read', () => {
        expect(TOKEN_WRITE.test('await tx . agent365WorkIqToolCatalogue . upsert ({ where })')).toBe(true);
        expect(RAW_TOKEN_WRITE.test('INSERT INTO "Agent365WorkIqToolCatalogue" VALUES (1)')).toBe(true);
        expect(TOKEN_WRITE.test('await db.agent365WorkIqToolCatalogue.findFirst({ where })')).toBe(false);
    });
});
