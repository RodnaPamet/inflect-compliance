/**
 * ONE FILE WRITES A FINDING'S REVIEW (#6036).
 *
 * The audit team's review track — `reviewState` after creation, the prepare
 * and review stamps, the reviewer's notes — is written by
 * `src/app-layer/usecases/finding-review.ts`, whose compare-and-set and
 * segregation rules are what make a review mean anything. Two other writers
 * are named, each for one column it sets at creation:
 *
 *   • `usecases/finding.ts` — `createFinding` puts a finding raised in an
 *     audit on the track at DRAFT, and records who raised it;
 *   • `usecases/audit-readiness/carry-forward.ts` — a Reviewed finding copied
 *     into the next cycle starts its own review at DRAFT.
 *
 * Any other file under `src/app-layer` or `src/app/api` that writes the
 * `Finding` table (a `finding` delegate's create / update / upsert) and whose
 * CODE assigns one of these columns (a property set to anything but `true`, so
 * a Prisma `select` does not count) fails here until somebody decides it may.
 * Other models carry columns of the same names; only a file that writes
 * findings is asked.
 */
import { readFileSync } from 'fs';

import { repoFiles, repoRelative } from '../helpers/repo-files';
import { codeOf } from '../helpers/source-blocks';

// `reviewedAt` / `reviewedByUserId` / `preparedAt` are also columns of other
// models, so the seam is keyed on the four names only a finding carries; the
// stamps travel with them in every write the usecase makes.
const REVIEW_COLUMN_WRITE =
    /\b(?:reviewState|preparedByUserId|reviewNotes|raisedByUserId)\s*:\s*(?=\S)(?!true\b)(?!string\b|null\s*\||FindingReviewStateValue\b)/;

const WRITES_FINDINGS = /\.finding\.(?:create|createMany|update|updateMany|upsert)\(|\bFindingRepository\.(?:create|update)\(/;

const WRITERS: Readonly<Record<string, string>> = {
    'src/app-layer/usecases/finding-review.ts': 'the review track itself',
    'src/app-layer/usecases/finding.ts': 'createFinding: DRAFT for a finding raised in an audit, and who raised it',
    'src/app-layer/usecases/audit-readiness/carry-forward.ts':
        'a Reviewed finding copied into the next cycle starts its own review at DRAFT (#6036, Step 7b)',
};

describe('who writes a finding’s review', () => {
    it('is exactly the listed writers', () => {
        const writers = repoFiles({ under: 'src/app-layer', extensions: ['.ts'] })
            .concat(repoFiles({ under: 'src/app/api', extensions: ['.ts'] }))
            .filter((abs) => {
                const code = codeOf(readFileSync(abs, 'utf8'));
                return WRITES_FINDINGS.test(code) && REVIEW_COLUMN_WRITE.test(code);
            })
            .map(repoRelative)
            .sort();
        expect(writers).toEqual(Object.keys(WRITERS).sort());
    });
});
