/**
 * What a reviewer read when they decided on a piece of evidence.
 *
 * The content of evidence waiting for review can still change, and it stays
 * SUBMITTED when it does, so the status alone does not say WHICH content a
 * decision is about. The list and the record carry this marker, the page sends
 * back the one it showed, and `reviewEvidence` / `bulkApproveEvidence` refuse
 * a decision about anything else.
 *
 * It covers what the reviewer judges: the title, the description, the note or
 * link, the file, and the controls it is offered for. It leaves out everything
 * else on the row (folder, owner, review dates, `updatedAt`), so a write that
 * changes none of these does not move it.
 */
import { createHash } from 'crypto';

/** The error reason a decision on other content is refused with. */
export const EVIDENCE_CHANGED_SINCE_OPENED = 'EVIDENCE_CHANGED_SINCE_OPENED';

export interface ReviewedEvidence {
    title: string;
    description?: string | null;
    content?: string | null;
    fileRecordId?: string | null;
    evidenceControlLinks?: ReadonlyArray<{ control: { id: string } }>;
}

export function evidenceReviewMarker(evidence: ReviewedEvidence): string {
    const controlIds = (evidence.evidenceControlLinks ?? []).map((l) => l.control.id).sort();
    const reviewed = [
        evidence.title,
        evidence.description ?? null,
        evidence.content ?? null,
        evidence.fileRecordId ?? null,
        controlIds,
    ];
    return createHash('sha256').update(JSON.stringify(reviewed)).digest('hex');
}
