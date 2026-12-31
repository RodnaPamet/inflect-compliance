/**
 * R5-P2 — evidence review-flow + authz consistency (structural ratchet).
 *
 * Locks the load-bearing guarantees:
 *   1. The UI can see an infected verdict (repo selects scanStatus) and refuses
 *      download/preview/thumbnail through the shared client predicate.
 *   2. Approve/Reject is offered only to ADMIN (matching the server), and a
 *      failed review is surfaced, not swallowed.
 *   3. Read-only roles get no selection/bulk bar.
 *   4. Replacing/editing reviewed content returns it to SUBMITTED and records
 *      whoever changed it as a submitter, so somebody else approves it.
 *   5. A rejection must carry a reason (server-side).
 *   6. Evidence write gates consult appPermissions (custom-role aware).
 *   7. A body-supplied ownerUserId is validated as an ACTIVE member.
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { functionBodyOf } from '../helpers/source-blocks';

const ROOT = join(__dirname, '..', '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

const EVIDENCE = 'src/app-layer/usecases/evidence.ts';
const REPO = 'src/app-layer/repositories/EvidenceRepository.ts';
const POLICIES = 'src/app-layer/policies/evidence.policies.ts';
const CLIENT = 'src/app/t/[tenantSlug]/(app)/evidence/EvidenceClient.tsx';
const SHEET = 'src/app/t/[tenantSlug]/(app)/evidence/EvidenceDetailSheet.tsx';
const GALLERY = 'src/components/ui/EvidenceGallery.tsx';
const SCAN = 'src/lib/evidence-scan.ts';

describe('R5-P2 (1) scan status is visible + gated', () => {
    it('the repository selects scanStatus for list + detail', () => {
        const src = read(REPO);
        expect(src).toMatch(/mimeType: true, scanStatus: true/);
        expect(src).toMatch(/scanStatus: true,\s*\n\s*scannedAt: true/);
    });
    it('a client-safe scan predicate exists and gates all three surfaces', () => {
        expect(read(SCAN)).toMatch(/export function isScanInfected/);
        expect(read(CLIENT)).toMatch(/isScanInfected\(/);
        expect(read(SHEET)).toMatch(/isScanInfected\(/);
        expect(read(GALLERY)).toMatch(/isScanInfected\(/);
    });
});

describe('R5-P2 (2) reviewer gate matches the server', () => {
    const src = read(CLIENT);
    it('Approve/Reject row buttons require canAdmin', () => {
        expect(src).toMatch(/status === 'SUBMITTED' && permissions\.canAdmin/);
    });
    it('a failed review is surfaced, not swallowed', () => {
        // #4326 — with the server's reason when it gave one; the rendered
        // proof is tests/rendered/evidence-refusal-reasons.test.tsx.
        expect(src).toMatch(
            /toast\.error\(err instanceof Error && err\.message \? err\.message : tx\('list\.reviewFailed'\)\)/,
        );
    });
});

describe('R5-P2 (3) read-only roles get no bulk bar', () => {
    const src = read(CLIENT);
    it('selection is gated on the bulk actions offered, and each action on its tier', () => {
        // #4277 — selection follows the action list (shared by the table and
        // the gallery), so a role offered no action cannot select. Which role
        // gets which action is asserted by rendering the client:
        // tests/rendered/evidence-list-role-surface.test.tsx.
        expect(src).toMatch(/const selectionEnabled = evidenceBulkActions\.length > 0;/);
        expect(src).toMatch(/permissions\.canAdmin \? \[\{[\s\S]{0,120}value: 'approve'/);
        // handleBulkApply gained a catch that toasts the failure — the
        // server's reason when there is one, `list.bulkFailed` otherwise.
        expect(src).toMatch(/\} catch \{[\s\S]{0,300}toast\.error\(failure\)/);
    });
});

describe('R5-P2 (4) a content change is a submission by whoever made it', () => {
    // The behaviour is proved against the database in
    // tests/integration/evidence-review-gate.test.ts.
    it('updateEvidence returns reviewed content to SUBMITTED and records the submitter', () => {
        const body = functionBodyOf(read(EVIDENCE), 'updateEvidence');
        expect(body).toMatch(/CHANGED_CONTENT_AWAITS_REVIEW\.has\(/);
        expect(body).toMatch(/contentSubmitted \? \{ status: 'SUBMITTED' \}/);
        expect(body).toMatch(/if \(contentSubmitted\) await EvidenceRepository\.addReview\(db, ctx, id, 'SUBMITTED'\)/);
    });
    it('a file replacement returns a reviewed file to SUBMITTED and records the submitter', () => {
        expect(functionBodyOf(read(EVIDENCE), 'replaceEvidenceFile')).toMatch(/\brecordEvidenceReplacementInTx\(/);
        const body = functionBodyOf(read(EVIDENCE), 'recordEvidenceReplacementInTx');
        expect(body).toMatch(/CHANGED_CONTENT_AWAITS_REVIEW\.has\(/);
        expect(body).toMatch(/fileSubmitted \? \{ status: 'SUBMITTED' \}/);
        expect(body).toMatch(/if \(fileSubmitted\) await EvidenceRepository\.addReview\(db, ctx, evidenceId, 'SUBMITTED'\)/);
    });
});

describe('R5-P2 (5) rejection requires a reason', () => {
    it('reviewEvidence rejects a blank REJECTED comment', () => {
        expect(read(EVIDENCE)).toMatch(/newStatus === 'REJECTED' && !comment\?\.trim\(\)/);
    });
});

describe('R5-P2 (6) evidence gates are custom-role aware', () => {
    it('evidence.policies consults appPermissions.evidence and usecases use it', () => {
        expect(read(POLICIES)).toMatch(/ctx\.appPermissions\.evidence\.(view|edit|upload)/);
        const ev = read(EVIDENCE);
        expect(ev).toMatch(/assertCanEditEvidence\(ctx\)/);
        expect(ev).toMatch(/assertCanUploadEvidence\(ctx\)/);
    });
});

describe('R5-P2 (7) ownerUserId is validated as an active member', () => {
    const src = read(EVIDENCE);
    it('a shared helper checks ACTIVE membership and is applied at every write', () => {
        expect(src).toMatch(/async function assertOwnerIsActiveMember/);
        expect((src.match(/assertOwnerIsActiveMember\(db, ctx,/g) ?? []).length).toBeGreaterThanOrEqual(4);
        // notifyEvidenceOwner resolves via membership, not an unscoped user lookup
        expect(src).not.toMatch(/db\.user\.findUnique\(\{ where: \{ id: evidence\.ownerUserId \} \}\)/);
    });
});
