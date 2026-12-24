/**
 * Who may point a task at a record without holding that record's permission.
 *
 * `createTask` asks for the finding or control permission when completing the
 * task would change one. `createSourceRemediationTask` does not: its callers
 * raise the task FROM the record, so the pointer is the product's and never a
 * field of the request. A new caller fails here until somebody says where its
 * pointer comes from.
 */
import { readFileSync } from 'fs';

import { repoFiles, repoRelative } from '../helpers/repo-files';
import { codeOf } from '../helpers/source-blocks';

const PRODUCERS: Readonly<Record<string, string>> = {
    'src/app-layer/usecases/audit-readiness/sharing.ts': 'the finding it has just created from an auditor’s message on a shared pack',
    'src/app-layer/usecases/control/test-plans.ts': 'the control and plan of the test run that has just failed',
    'src/app-layer/usecases/nis2-readiness.ts': 'the finding it has just created from a self-assessment gap',
    'src/app-layer/usecases/task.ts': 'the function itself',
};

it('is called by the listed producers alone', () => {
    const callers = repoFiles({ under: 'src', extensions: ['.ts', '.tsx'] })
        .filter((abs) => /\bcreateSourceRemediationTask\b/.test(codeOf(readFileSync(abs, 'utf8'))))
        .map(repoRelative)
        .sort();
    expect(callers).toEqual(Object.keys(PRODUCERS).sort());
});
