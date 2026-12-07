/**
 * ONLY THE AUDIT PILOT MAY ASK FOR A PROCEDURE PLAN'S FIRST SET-UP
 * (owner decision, 2026-12-07; follow-up to #6173).
 *
 * `scheduleTestPlan`'s `firstSetUpByPilot` lets a caller who is not the
 * auditor's owner put a procedure config on a plan the first time, for the
 * owner the pilot named. The decision admitted it for the pilot and nothing
 * else. A route or another usecase passing it would let the audited first
 * line set up the plan that audits it, so this holds the option name to the
 * three files that define, read and pass it.
 */
import * as fs from 'node:fs';

import { repoFiles, repoRelative } from '../helpers/repo-files';

const ALLOWED = [
    // Defines the option and reads it.
    'src/app-layer/usecases/test-scheduling.ts',
    // Holds the conditions; names the option in its docblock.
    'src/app-layer/usecases/audit-procedure-plans.ts',
    // The one caller that passes it.
    'src/app-layer/usecases/audit-pilot-setup.ts',
];

describe('firstSetUpByPilot is the audit pilot’s alone', () => {
    const holders = repoFiles({ under: 'src', extensions: ['.ts', '.tsx'] })
        .filter((file) => fs.readFileSync(file, 'utf-8').includes('firstSetUpByPilot'))
        .map(repoRelative)
        .sort();

    it('appears in no file but the three that define, read and pass it', () => {
        expect(holders).toEqual([...ALLOWED].sort());
    });

    it('is passed by the pilot, and the schedule route passes nothing but the input', () => {
        const route = repoFiles({ under: 'src/app/api' }).filter((f) => f.endsWith('/tests/plans/[planId]/schedule/route.ts'));
        expect(route.map(repoRelative)).toEqual(['src/app/api/t/[tenantSlug]/tests/plans/[planId]/schedule/route.ts']);
        expect(holders).not.toContain(repoRelative(route[0]));
    });
});
