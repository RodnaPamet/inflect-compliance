/**
 * A Client's evidence requests as its namespace's API returns them (Infleqt
 * Audit 3b, #6237). The shapes mirror `ClientRequestListRow` and
 * `ClientRequestView` in `src/app-layer/usecases/client-evidence-requests.ts`;
 * `actions` is the server's answer to what this person may do, so a page
 * offers exactly those and computes none.
 */
import type { RequestTemplate } from '@/components/evidence-requests/RequestTemplateList';
import type { RequestFirmField } from '@/lib/audit-evidence-requests/firm-fields-shape';
import type { StatusBadgeVariant } from '@/components/ui/status-badge';
import type { RequestItem } from '@/components/evidence-requests/RequestItemList';
import type { UploadLimits } from './upload-limits';
import type { RequestHistoryEntry } from '@/lib/audit-evidence-requests/history';
import type { RequestRestrictions } from '@/lib/audit-evidence-requests/restrictions';

export type ClientRequestStatus = 'OPEN' | 'SUBMITTED' | 'RETURNED' | 'ACCEPTED';

/** The statuses a Client sees, in the machine's order. */
export const CLIENT_REQUEST_STATUSES: readonly ClientRequestStatus[] = ['OPEN', 'SUBMITTED', 'RETURNED', 'ACCEPTED'];

export interface ClientRequestRow {
    id: string;
    number: number;
    label: string;
    title: string;
    description: string | null;
    auditId: string;
    auditTitle: string;
    status: ClientRequestStatus;
    dueDate: string | null;
    overdue: boolean;
    askedOfMe: boolean;
    /** The audit firm's named request fields, read only (Infleqt Audit 4Ug). */
    firmFields?: RequestFirmField[];
}

/** One read of the list. */
export interface ClientRequestPage {
    requests: ClientRequestRow[];
    /** More requests match than one read holds. */
    truncated: boolean;
    /** Only when `truncated`: every audit this person sees a request of, for the audit filter. */
    audits?: Array<{ id: string; title: string }>;
}

export interface ClientRequestDetail extends ClientRequestRow {
    /** The primary owner first and marked (Infleqt Audit 4Ui). */
    requesters: Array<{ id: string; name: string | null; primary: boolean }>;
    /** The primary requestee first and marked (4Ui). */
    requestees: Array<{ id: string; name: string | null; primary: boolean }>;
    history: Array<RequestHistoryEntry & { byName: string | null }>;
    submittedAt: string | null;
    responseNote: string | null;
    returnReason: string | null;
    items: Array<RequestItem & { addedByMe: boolean; canRemove: boolean }>;
    /** Files the auditors attached for the company to download and fill (Infleqt Audit 4Uf). */
    templates?: RequestTemplate[];
    actions: { LINK: boolean; SUBMIT: boolean; COMMENT: boolean; REASSIGN: boolean; RECALL: boolean };
    /** What an upload is held to (Infleqt Audit 3H). */
    uploadLimits: UploadLimits;
    /** The firm's restrictions on this request (Infleqt Audit 4Ul): shown, never changed, here. */
    restrictions?: RequestRestrictions;
}

export const CLIENT_STATUS_VARIANT: Readonly<Record<ClientRequestStatus, StatusBadgeVariant>> = {
    OPEN: 'info',
    SUBMITTED: 'warning',
    RETURNED: 'warning',
    ACCEPTED: 'success',
};

export function clientApi(tenantSlug: string, path = ''): string {
    return `/api/t/${encodeURIComponent(tenantSlug)}/client/requests${path}`;
}
