/**
 * THE AUDIT FIELDWORK FLOOR REACHES FIELDWORK AND NOTHING ELSE (#6035).
 *
 * The Auditor role stays on rung 2 and does fieldwork through the
 * `audits.fieldwork` key: the floor `canWrite || (canRead && audits.fieldwork)`
 * (`src/lib/audit-fieldwork.ts`, thrown on by
 * `src/app-layer/policies/audit-fieldwork.policies.ts`). The design's rule:
 * "a reach test fails when a control, evidence or policy write path reads the
 * floor". So:
 *
 *   1. the files whose CODE imports the floor (either module) are exactly
 *      `READERS`, each with the reason it reads it. A new reader fails here
 *      until somebody says why fieldwork reaches it;
 *   2. no file of the control, evidence or policy domains — usecases,
 *      policies, repositories, routes or pages — is among them;
 *   3. `createChecklistFailureTask`, the one task the floor lets the Auditor
 *      open, is called from the checklist's Fail cascade alone.
 */
import { readFileSync } from 'fs';

import { repoFiles, repoRelative } from '../helpers/repo-files';
import { codeOf } from '../helpers/source-blocks';

const FLOOR_IMPORT = /from\s+['"](?:@\/lib\/audit-fieldwork|[./]*policies\/audit-fieldwork\.policies|\.\/audit-fieldwork\.policies)['"]/;

const READERS: Readonly<Record<string, string>> = {
    'src/app-layer/policies/audit-fieldwork.policies.ts': 'the floor itself, which throws on the predicate',
    'src/app-layer/policies/finding.policies.ts': 'raising a finding ORs in the fieldwork key',
    'src/app-layer/usecases/audit.ts': 'recording checklist results and notes takes the floor',
    'src/app-layer/usecases/finding-review.ts': 'preparing and reviewing a finding take the floor; the text edit asks the key (#6036)',
    'src/app-layer/usecases/task.ts': 'the Fail cascade’s remediation task (`createChecklistFailureTask`) takes the floor',
    'src/app/t/[tenantSlug]/(app)/audits/page.tsx': 'offers the result pickers and the Finding button where the floor holds',
    'src/app/t/[tenantSlug]/(app)/findings/page.tsx': 'offers the create button to a holder of the fieldwork key',
    'src/app-layer/policies/audit-evidence-request.policies.ts': 'requesting evidence for an audit takes the floor (#6038)',
    'src/app-layer/policies/audit-dataset.policies.ts': 'importing client data, and removing an attempt at it, is fieldwork (Infleqt Audit 6a, 6b)',
    'src/app-layer/policies/audit-inventory.policies.ts': 'recording the balance in the accounts is fieldwork (Infleqt Audit 7a)',
    'src/app-layer/usecases/audit-evidence-requests.ts': 'a requester must stand on the floor, and only the floor sees drafts (#6038)',
    'src/lib/audit-evidence-requests/rules.ts': 'the evidence-request rules: a requester is on the floor; drafts are for the floor (#6038)',
    'src/app/t/[tenantSlug]/(app)/audits/requests/page.tsx': 'someone off the floor starts on the requests asked of them (#6039)',
    'src/app/t/[tenantSlug]/(app)/audits/requests/import/page.tsx': 'only people doing fieldwork import evidence requests (#6039)',
    'src/app/t/[tenantSlug]/(app)/audits/requests/new/page.tsx': 'only people doing fieldwork create an evidence request, on its page (Infleqt Audit 4Uc)',
    'src/app-layer/usecases/audit-dashboard.ts': 'the audit dashboard counts drafts only for the floor, as the request list shows them (#6242)',
};

function sourceFiles(): string[] {
    return repoFiles({ under: 'src', extensions: ['.ts', '.tsx'] });
}

describe('who reads the audit fieldwork floor', () => {
    const readers = sourceFiles()
        .filter((abs) => FLOOR_IMPORT.test(codeOf(readFileSync(abs, 'utf8'))))
        .map(repoRelative)
        .sort();

    it('is exactly the listed readers', () => {
        expect(readers).toEqual(Object.keys(READERS).sort());
    });

    it('includes no control, evidence or policy write path', () => {
        // A usecase, policy or repository named for the domain, or a route or
        // page under the domain's own directory.
        const DOMAIN_FILE = /\/(?:usecases|policies|repositories)\/(?:controls?|evidence|polic(?:y|ies))[-./]/i;
        const DOMAIN_DIR = /\/(?:controls|evidence|policies)\//i;
        const offenders = readers.filter(
            (rel) => DOMAIN_FILE.test(rel) || DOMAIN_DIR.test(rel.replace(/^src\/app-layer\/policies\//, '')),
        );
        expect(offenders).toEqual([]);
    });
});

describe('the Fail cascade’s remediation task', () => {
    it('is opened from the checklist’s Fail cascade alone', () => {
        const callers = sourceFiles()
            .filter((abs) => /\bcreateChecklistFailureTask\b/.test(codeOf(readFileSync(abs, 'utf8'))))
            .map(repoRelative)
            .sort();
        expect(callers).toEqual(['src/app-layer/usecases/audit.ts', 'src/app-layer/usecases/task.ts']);
    });
});
