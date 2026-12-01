/**
 * ONE FILE WRITES AN EVIDENCE REQUEST (#6038).
 *
 * `src/app-layer/usecases/audit-evidence-requests.ts` is the only writer of
 * `AuditEvidenceRequest`, its requester and requestee tables, its evidence
 * links and its per-audit sequence. It asks who is on which side, moves the
 * status by compare-and-set, keeps a completed audit's requests read-only and
 * writes the audit rows without the encrypted text. A second writer could skip
 * any of those, so any other file under `src` that writes one of those tables
 * — through a delegate or raw SQL — fails here.
 */
import { readFileSync } from 'fs';

import { repoFiles, repoRelative } from '../helpers/repo-files';
import { codeOf } from '../helpers/source-blocks';

const WRITES_EVIDENCE_REQUESTS =
    /\.auditEvidenceRequest(?:Requester|Requestee|Evidence|Sequence)?\.(?:create|createMany|createManyAndReturn|update|updateMany|upsert|delete|deleteMany)\(|\b(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+"AuditEvidenceRequest(?:Requester|Requestee|Evidence|Sequence)?"/;

const WRITERS = ['src/app-layer/usecases/audit-evidence-requests.ts'];

describe('who writes an evidence request', () => {
    it('is the evidence-request usecase alone', () => {
        const writers = repoFiles({ under: 'src', extensions: ['.ts', '.tsx'] })
            .filter((abs) => WRITES_EVIDENCE_REQUESTS.test(codeOf(readFileSync(abs, 'utf8'))))
            .map(repoRelative)
            .sort();
        expect(writers).toEqual(WRITERS);
    });

    it('the pattern sees a write to each of the five tables, and not a read', () => {
        expect(WRITES_EVIDENCE_REQUESTS.test('await db.auditEvidenceRequest.updateMany({ where })')).toBe(true);
        expect(WRITES_EVIDENCE_REQUESTS.test('await db.auditEvidenceRequestRequester.createMany({})')).toBe(true);
        expect(WRITES_EVIDENCE_REQUESTS.test('await db.auditEvidenceRequestRequestee.deleteMany({})')).toBe(true);
        expect(WRITES_EVIDENCE_REQUESTS.test('await db.auditEvidenceRequestEvidence.createMany({})')).toBe(true);
        expect(WRITES_EVIDENCE_REQUESTS.test('await db.auditEvidenceRequestSequence.upsert({})')).toBe(true);
        expect(WRITES_EVIDENCE_REQUESTS.test('UPDATE "AuditEvidenceRequest" SET')).toBe(true);
        expect(WRITES_EVIDENCE_REQUESTS.test('await db.auditEvidenceRequest.findMany({})')).toBe(false);
    });
});
