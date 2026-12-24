/**
 * Which submission of an evidence request a person has read on its page.
 *
 * A response can be taken back and submitted again while the page is open, and
 * the page reads the request again by itself. The decision is made on what the
 * person read, so the page remembers the first submission it showed and sends
 * its time with an Accept or a Return; a later one waits until they ask to see it.
 */
import { useState } from 'react';

import type { EvidenceRequestRow } from './request-types';

export interface ReadSubmission {
    /** The `submittedAt` of the submission read; null while nothing was submitted. */
    submittedAt: string | null;
    /** Another submission is on the request, and this person may decide on it. */
    replaced: boolean;
    /** The person looks at the submission now on the request. */
    readCurrent: () => void;
}

export function useReadSubmission(request: EvidenceRequestRow | null | undefined): ReadSubmission {
    const current = request?.status === 'SUBMITTED' ? request.submittedAt : null;
    const [read, setRead] = useState<string | null>(current);
    // The first submission the page shows is the one read.
    if (read === null && current !== null) setRead(current);
    const decides = request?.actions.transitions.some((s) => s === 'ACCEPT' || s === 'RETURN') ?? false;
    return {
        submittedAt: read ?? current,
        replaced: decides && read !== null && current !== null && read !== current,
        readCurrent: () => setRead(current),
    };
}
