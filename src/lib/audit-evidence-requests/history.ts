/**
 * AN EVIDENCE REQUEST'S HISTORY (Infleqt Audit 4Ub, #6445; owner decision 108).
 *
 * The steps a request went through, oldest first, read from the stamps the
 * request row keeps. One rule for both pages: the auditor's History tab builds
 * it from the API's row, and the client's is built on the server from the same
 * stamps, so the two sides read the same story.
 *
 * The row keeps each kind of stamp once (the latest submit, the latest
 * decision), so a request returned and then accepted shows the acceptance,
 * not the earlier return. A decision is an acceptance while the request is
 * ACCEPTED and a return otherwise: only an acceptance or a return (or a
 * reopen, which returns) writes `decidedAt`.
 *
 * Pure, with no imports, so both a client component and a usecase read it.
 */

export type RequestHistoryStep = 'CREATED' | 'OPENED' | 'SUBMITTED' | 'ACCEPTED' | 'RETURNED' | 'CANCELLED';

export interface RequestHistoryEntry {
    step: RequestHistoryStep;
    /** ISO time. */
    at: string;
    /** Who took the step, when the row records it. */
    byUserId: string | null;
    /** A return's reason. */
    note: string | null;
}

export interface RequestStamps {
    status: string;
    /** Left out for a reader who must not see the drafting (a client). */
    createdAt?: string | null;
    createdByUserId?: string | null;
    openedAt: string | null;
    openedByUserId?: string | null;
    submittedAt: string | null;
    submittedByUserId: string | null;
    decidedAt: string | null;
    decidedByUserId: string | null;
    returnReason: string | null;
    /** Left out for a reader who never sees a cancelled request (a client). */
    cancelledAt?: string | null;
}

export function requestHistory(s: RequestStamps): RequestHistoryEntry[] {
    const out: RequestHistoryEntry[] = [];
    if (s.createdAt) out.push({ step: 'CREATED', at: s.createdAt, byUserId: s.createdByUserId ?? null, note: null });
    if (s.openedAt) out.push({ step: 'OPENED', at: s.openedAt, byUserId: s.openedByUserId ?? null, note: null });
    if (s.submittedAt) out.push({ step: 'SUBMITTED', at: s.submittedAt, byUserId: s.submittedByUserId, note: null });
    if (s.decidedAt) {
        const accepted = s.status === 'ACCEPTED';
        out.push({
            step: accepted ? 'ACCEPTED' : 'RETURNED',
            at: s.decidedAt,
            byUserId: s.decidedByUserId,
            note: accepted ? null : s.returnReason,
        });
    }
    if (s.cancelledAt) out.push({ step: 'CANCELLED', at: s.cancelledAt, byUserId: null, note: null });
    // Stable for equal times: the order above is the order steps happen in.
    // Creation is always first: a request sent as it is created is stamped
    // sent a moment before the database stamps the row created.
    const created = (e: RequestHistoryEntry) => (e.step === 'CREATED' ? 0 : 1);
    return out
        .map((e, i) => ({ e, i }))
        .sort((a, b) => created(a.e) - created(b.e) || a.e.at.localeCompare(b.e.at) || a.i - b.i)
        .map(({ e }) => e);
}
