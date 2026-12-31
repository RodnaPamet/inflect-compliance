/**
 * WHO WRITES AN EVIDENCE REQUEST (#6038; Infleqt Audit 3b, #6237).
 *
 * `src/app-layer/usecases/audit-evidence-requests.ts` writes
 * `AuditEvidenceRequest`, its requester and requestee tables, its evidence
 * links and its per-audit sequence, for the auditor side and the firm's
 * requestees. `src/app-layer/usecases/client-evidence-requests.ts` is the
 * Client's (3b): it submits and recalls a request and adds and removes the
 * company's items (`AuditEvidenceRequestClientItem`), every act behind the
 * Client's scope. Both ask who may act, move the status by compare-and-set,
 * keep a completed audit's requests read-only and write the audit rows without
 * the encrypted text. `src/app-layer/jobs/data-lifecycle.ts` takes the file off an
 * item past the period the firm set (owner decision 24), only on a finished
 * request, with the request locked. Another writer could skip any of those, so any other file
 * under `src` that writes one of those tables — through a delegate or raw SQL —
 * fails here.
 */
import { readFileSync } from 'fs';

import { repoFiles, repoRelative } from '../helpers/repo-files';
import { codeOf } from '../helpers/source-blocks';

const WRITES_EVIDENCE_REQUESTS =
    /\.auditEvidenceRequest(?:Requester|Requestee|Evidence|Sequence|ClientItem)?\.(?:create|createMany|createManyAndReturn|update|updateMany|upsert|delete|deleteMany)\(|\b(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+"AuditEvidenceRequest(?:Requester|Requestee|Evidence|Sequence|ClientItem)?"/;

const WRITERS = [
    // The period an audit firm keeps a client's files for: it takes the file off an item, nothing else.
    'src/app-layer/jobs/data-lifecycle.ts',
    'src/app-layer/usecases/audit-evidence-requests.ts',
    'src/app-layer/usecases/client-evidence-requests.ts',
];

describe('who writes an evidence request', () => {
    it('is the evidence-request usecase, the Client\'s and the retention pass, and nothing else', () => {
        const writers = repoFiles({ under: 'src', extensions: ['.ts', '.tsx'] })
            .filter((abs) => WRITES_EVIDENCE_REQUESTS.test(codeOf(readFileSync(abs, 'utf8'))))
            .map(repoRelative)
            .sort();
        expect(writers).toEqual(WRITERS);
    });

    it('the pattern sees a write to each of the six tables, and not a read', () => {
        expect(WRITES_EVIDENCE_REQUESTS.test('await db.auditEvidenceRequestClientItem.deleteMany({})')).toBe(true);
        expect(WRITES_EVIDENCE_REQUESTS.test('DELETE FROM "AuditEvidenceRequestClientItem"')).toBe(true);
        expect(WRITES_EVIDENCE_REQUESTS.test('await db.auditEvidenceRequest.updateMany({ where })')).toBe(true);
        expect(WRITES_EVIDENCE_REQUESTS.test('await db.auditEvidenceRequestRequester.createMany({})')).toBe(true);
        expect(WRITES_EVIDENCE_REQUESTS.test('await db.auditEvidenceRequestRequestee.deleteMany({})')).toBe(true);
        expect(WRITES_EVIDENCE_REQUESTS.test('await db.auditEvidenceRequestEvidence.createMany({})')).toBe(true);
        expect(WRITES_EVIDENCE_REQUESTS.test('await db.auditEvidenceRequestSequence.upsert({})')).toBe(true);
        expect(WRITES_EVIDENCE_REQUESTS.test('UPDATE "AuditEvidenceRequest" SET')).toBe(true);
        expect(WRITES_EVIDENCE_REQUESTS.test('await db.auditEvidenceRequest.findMany({})')).toBe(false);
    });
});
