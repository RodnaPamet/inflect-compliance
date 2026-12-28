/**
 * Evidence requests as the API returns them (#6038), for the screens (#6039).
 *
 * The shapes mirror `EvidenceRequestView` in
 * `src/app-layer/usecases/audit-evidence-requests.ts`; the page reads only
 * what the API sends. `actions` is the server's own answer to what this viewer
 * may do on this request, so a page offers exactly those and computes none.
 */
import type { FileSafetyState } from '@/components/evidence-requests/RequestItemList';
import type { RequestTemplate } from '@/components/evidence-requests/RequestTemplateList';
import type { RequestFirmField } from '@/lib/audit-evidence-requests/firm-fields-shape';
import type { RequestTagView } from '@/lib/audit-evidence-requests/tags';
import type { RequestRestrictions } from '@/lib/audit-evidence-requests/restrictions';
import { useTranslations } from 'next-intl';
import { useCallback } from 'react';

import type { StatusBadgeVariant } from '@/components/ui/status-badge';

/** The tenant-relative endpoint. One data path; the pages have no SSR twin. */
export const EVIDENCE_REQUESTS_ENDPOINT = '/audits/evidence-requests';

/**
 * How a list of requests is read: again each time it opens. The hook otherwise
 * answers from what was read in the last five seconds, so a request just made,
 * sent or accepted was missing from the list its writer came back to, or stood
 * there as it was before.
 */
export const REQUEST_LIST_READ = { dedupingInterval: 0 } as const;

export type RequestStatus = 'DRAFT' | 'OPEN' | 'SUBMITTED' | 'RETURNED' | 'ACCEPTED' | 'CANCELLED';
export type RequestTransition = 'OPEN' | 'SUBMIT' | 'ACCEPT' | 'RETURN' | 'REOPEN' | 'CANCEL';

export const REQUEST_STATUSES: readonly RequestStatus[] = ['DRAFT', 'OPEN', 'SUBMITTED', 'RETURNED', 'ACCEPTED', 'CANCELLED'];

/** At most this many people on each side of a request (owner decision 10.4/10.5). */
export const MAX_PEOPLE_PER_SIDE = 5;

export interface PersonRef {
    id: string;
    name: string | null;
    /** On a request's requesters or requestees: the side's primary (Infleqt Audit 4Ui). */
    primary?: boolean;
}

export interface EvidenceRequestRow {
    id: string;
    auditId: string;
    auditTitle: string;
    number: number;
    label: string;
    title: string;
    description: string | null;
    control: { id: string; code: string | null; name: string } | null;
    checklistItem: { id: string; prompt: string } | null;
    dueDate: string | null;
    overdue: boolean;
    status: RequestStatus;
    requesters: PersonRef[];
    requestees: PersonRef[];
    evidence: Array<{ id: string; title: string }>;
    /** What the company provided through the Client namespace (Infleqt Audit 3b). */
    clientItems?: Array<{
        id: string;
        kind: 'FILE' | 'LINK';
        title: string;
        /** What the client says it is (Infleqt Audit 4Um). */
        description?: string | null;
        url: string | null;
        fileName: string | null;
        sizeBytes: number | null;
        /** FILE only: whether it may be opened (Infleqt Audit 3H). */
        safety?: FileSafetyState | null;
        addedBy: PersonRef;
        createdAt: string;
        promotedEvidenceId: string | null;
        /** FILE only: when it was deleted under the period the firm keeps client files for. */
        fileDeletedAt?: string | null;
    }>;
    /** Files the firm attached for the client to download (Infleqt Audit 4Uf). */
    templates?: RequestTemplate[];
    /** The firm's named request fields and this request's values (Infleqt Audit 4Ug). */
    firmFields?: RequestFirmField[];
    /** The firm's tags on it (Infleqt Audit 4Uh); never sent to a client. */
    tags?: RequestTagView[];
    /** Whether the caller may put tags on and take them off (4Uh). */
    tagsEditable?: boolean;
    auditClosed?: boolean;
    createdByUserId: string;
    createdAt: string;
    /** When it last changed; an edit sends it back so a stale form is refused (4UH). */
    updatedAt: string;
    openedAt: string | null;
    openedByUserId?: string | null;
    submittedAt: string | null;
    submittedByUserId: string | null;
    responseNote: string | null;
    decidedAt: string | null;
    decidedByUserId: string | null;
    returnReason: string | null;
    cancelledAt: string | null;
    /** Who the stamps above name, on a single read: somebody no longer on the request included. */
    stampedBy?: PersonRef[];
    actions: { edit: boolean; link: boolean; transitions: RequestTransition[] };
    /** How many notes the firm keeps on it: on the list, for someone doing fieldwork (4Ue). */
    noteCount?: number | null;
    /** Whether the caller may read and write the firm's notes (4Ue). */
    notesVisible?: boolean;
    /** A draft's release date (Infleqt Audit 4Uj): the day it opens by itself. */
    release?: { on: string; notifyByEmail: boolean; scheduledBy: PersonRef; scheduledAt: string } | null;
    /** The last release that could not be done, and why (4Uj). */
    releaseFailure?: { on: string; reason: ReleaseFailureReason } | null;
    /**
     * The firm's restrictions on the client and whether the caller may change
     * them (Infleqt Audit 4Ul): on a single read in an audit firm's client
     * workspace only.
     */
    clientRestrictions?: { set: RequestRestrictions; editable: boolean };
}

/** Why a release could not be done (4Uj); mirrors `RELEASE_FAILURES`. */
export type ReleaseFailureReason =
    | 'SCHEDULER_NOT_A_MEMBER'
    | 'SCHEDULER_NOT_ACTIVE'
    | 'SCHEDULER_MAY_NOT_OPEN'
    | 'NO_REQUESTEE'
    | 'PEOPLE_NOT_ELIGIBLE'
    | 'AUDIT_READ_ONLY';

/** The firm's notes on a request (Infleqt Audit 4Ue), as the notes route returns them. */
export interface RequestNoteRow {
    id: string;
    authorUserId: string;
    authorName: string | null;
    text: string;
    createdAt: string;
    editedAt: string | null;
    mine: boolean;
}

export interface RequestNotesPayload {
    notes: RequestNoteRow[];
    writable: boolean;
}

/** A request related to the one on the page (Infleqt Audit 4Uo); firm only. */
export interface RelatedRequestRow {
    id: string;
    label: string;
    title: string;
    status: RequestStatus;
    dueDate: string | null;
    auditId: string;
    auditTitle: string;
    linkedAt: string;
    linkedBy: PersonRef;
}

export interface RelatedRequestsPayload {
    related: RelatedRequestRow[];
    editable: boolean;
    cap: number;
}

export interface EvidenceRequestListPayload {
    requests: EvidenceRequestRow[];
    truncated: boolean;
    /** Every audit with requests, only when the list was cut: the rows no longer name them all. */
    audits?: Array<{ id: string; title: string }>;
}

/** A status's badge tone. */
export const STATUS_VARIANT: Readonly<Record<RequestStatus, StatusBadgeVariant>> = {
    DRAFT: 'neutral',
    OPEN: 'info',
    SUBMITTED: 'warning',
    RETURNED: 'warning',
    ACCEPTED: 'success',
    CANCELLED: 'neutral',
};

/** A status's label, in the viewer's language. Never the stored value. */
export function useRequestStatusLabel(): (status: RequestStatus) => string {
    const t = useTranslations('audits');
    return useCallback((status: RequestStatus) => t(`evidenceRequests.status.${status}`), [t]);
}

/** A person's name, or a neutral word when the account has none. */
export function personName(person: PersonRef | undefined, fallback: string): string {
    return person?.name?.trim() || fallback;
}

/**
 * How many documents the page shows, each once: an accepted client file or
 * link is also the evidence it became, listed under both headings.
 */
export function documentCount(r: Pick<EvidenceRequestRow, 'evidence' | 'clientItems' | 'templates'>): number {
    const linked = new Set(r.evidence.map((e) => e.id));
    const ownItems = (r.clientItems ?? []).filter((i) => !i.promotedEvidenceId || !linked.has(i.promotedEvidenceId));
    return r.evidence.length + ownItems.length + (r.templates?.length ?? 0);
}

/**
 * How a picker of an audit shows the one chosen: whole, on as many lines as it
 * takes. Two years of one audit differ only at the end of the title.
 */
export const WHOLE_CHOICE = {
    buttonProps: { className: 'w-full h-auto min-h-7 py-1' },
    labelProps: { className: 'text-clip whitespace-normal wrap-anywhere' },
} as const;

/** The API's error message off a failed response, and the reason code it names, if any. */
export async function refusalOf(res: Response, fallback: string): Promise<{ message: string; reason: string | null }> {
    const body = (await res.json().catch(() => null)) as {
        error?: { message?: string; details?: { reason?: unknown } } | string;
        message?: string;
    } | null;
    if (!body) return { message: fallback, reason: null };
    if (typeof body.error === 'string') return { message: body.error, reason: null };
    const reason = body.error?.details?.reason;
    return { message: body.error?.message ?? body.message ?? fallback, reason: typeof reason === 'string' ? reason : null };
}

/** Read the API's error message off a failed response. */
export async function refusalMessage(res: Response, fallback: string): Promise<string> {
    return (await refusalOf(res, fallback)).message;
}
