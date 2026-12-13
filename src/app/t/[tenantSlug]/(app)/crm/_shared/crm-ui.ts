/**
 * What the CRM screens share (Inflect Business P03.2b): the row shapes the
 * pages hand their clients (dates as ISO strings, the same shape the CRM API
 * returns as JSON), the badge tone of each status, and one way to send a
 * change to the CRM API and read its refusal.
 *
 * Pure, so a server page and a client island import the same shapes.
 */
import type { StatusBadgeVariant } from '@/components/ui/status-badge';
import { apiErrorMessage } from '@/lib/api-error';

export type CrmLeadStatusValue = 'NEW' | 'QUALIFIED' | 'CONVERTED' | 'DISQUALIFIED';
export type CrmAccountStatusValue = 'PROSPECT' | 'CUSTOMER' | 'INACTIVE';
export type CrmVisibilityValue = 'TEAM' | 'PRIVATE';

export const CRM_LEAD_STATUSES: readonly CrmLeadStatusValue[] = ['NEW', 'QUALIFIED', 'CONVERTED', 'DISQUALIFIED'];
export const CRM_ACCOUNT_STATUSES: readonly CrmAccountStatusValue[] = ['PROSPECT', 'CUSTOMER', 'INACTIVE'];
export const CRM_DISQUALIFY_REASON_VALUES = ['NOT_A_FIT', 'NO_BUDGET', 'NO_RESPONSE', 'DUPLICATE', 'SPAM', 'OTHER'] as const;
export type CrmDisqualifyReasonValue = (typeof CRM_DISQUALIFY_REASON_VALUES)[number];

export const LEAD_STATUS_VARIANT: Record<CrmLeadStatusValue, StatusBadgeVariant> = {
    NEW: 'info',
    QUALIFIED: 'warning',
    CONVERTED: 'success',
    DISQUALIFIED: 'neutral',
};

export const ACCOUNT_STATUS_VARIANT: Record<CrmAccountStatusValue, StatusBadgeVariant> = {
    PROSPECT: 'info',
    CUSTOMER: 'success',
    INACTIVE: 'neutral',
};

export interface CrmLeadRow {
    id: string;
    status: CrmLeadStatusValue;
    source: string;
    companyName: string | null;
    personName: string | null;
    emailAddress: string | null;
    phoneNumber: string | null;
    companyNumber: string | null;
    companyJurisdiction: string | null;
    enquiry: string | null;
    ownerUserId: string | null;
    disqualifiedReason: string | null;
    convertedAccountId: string | null;
    convertedPersonId: string | null;
    convertedAt: string | null;
    version: number;
    createdAt: string;
}

export interface CrmAccountRow {
    id: string;
    name: string;
    status: CrmAccountStatusValue;
    visibility: CrmVisibilityValue;
    ownerUserId: string | null;
    source: string;
    version: number;
    createdAt: string;
    updatedAt: string;
}

export interface CrmPersonRow {
    id: string;
    fullName: string;
    emailAddress: string | null;
    phoneNumber: string | null;
    visibility: CrmVisibilityValue;
    ownerUserId: string | null;
    source: string;
    version: number;
    createdAt: string;
    updatedAt: string;
}

export interface CrmTimelineRow {
    id: string;
    kind: string;
    actorUserId: string | null;
    body: string | null;
    leadId: string | null;
    accountId: string | null;
    personId: string | null;
    createdAt: string;
}

/** One page of a CRM list, as the API answers it. */
export interface CrmPage<T> {
    items: T[];
    nextCursor: string | null;
}

const iso = (d: Date | string | null | undefined): string | null =>
    d == null ? null : typeof d === 'string' ? d : d.toISOString();

/** A lead row for a client, from the usecase's view. */
export function leadRowOf(l: {
    id: string;
    status: string;
    source: string;
    companyName: string | null;
    personName: string | null;
    emailAddress: string | null;
    phoneNumber: string | null;
    companyNumber: string | null;
    companyJurisdiction: string | null;
    enquiry: string | null;
    ownerUserId: string | null;
    disqualifiedReason: string | null;
    convertedAccountId: string | null;
    convertedPersonId: string | null;
    convertedAt: Date | string | null;
    version: number;
    createdAt: Date | string;
}): CrmLeadRow {
    return {
        id: l.id,
        status: l.status as CrmLeadStatusValue,
        source: l.source,
        companyName: l.companyName,
        personName: l.personName,
        emailAddress: l.emailAddress,
        phoneNumber: l.phoneNumber,
        companyNumber: l.companyNumber,
        companyJurisdiction: l.companyJurisdiction,
        enquiry: l.enquiry,
        ownerUserId: l.ownerUserId,
        disqualifiedReason: l.disqualifiedReason,
        convertedAccountId: l.convertedAccountId,
        convertedPersonId: l.convertedPersonId,
        convertedAt: iso(l.convertedAt),
        version: l.version,
        createdAt: iso(l.createdAt)!,
    };
}

/** An account row for a client, from the usecase's view. */
export function accountRowOf(a: {
    id: string;
    name: string;
    status: string;
    visibility: string;
    ownerUserId: string | null;
    source: string;
    version: number;
    createdAt: Date | string;
    updatedAt: Date | string;
}): CrmAccountRow {
    return {
        id: a.id,
        name: a.name,
        status: a.status as CrmAccountStatusValue,
        visibility: a.visibility as CrmVisibilityValue,
        ownerUserId: a.ownerUserId,
        source: a.source,
        version: a.version,
        createdAt: iso(a.createdAt)!,
        updatedAt: iso(a.updatedAt)!,
    };
}

/** A person row for a client, from the usecase's view. */
export function personRowOf(p: {
    id: string;
    fullName: string;
    emailAddress: string | null;
    phoneNumber: string | null;
    visibility: string;
    ownerUserId: string | null;
    source: string;
    version: number;
    createdAt: Date | string;
    updatedAt: Date | string;
}): CrmPersonRow {
    return {
        id: p.id,
        fullName: p.fullName,
        emailAddress: p.emailAddress,
        phoneNumber: p.phoneNumber,
        visibility: p.visibility as CrmVisibilityValue,
        ownerUserId: p.ownerUserId,
        source: p.source,
        version: p.version,
        createdAt: iso(p.createdAt)!,
        updatedAt: iso(p.updatedAt)!,
    };
}

/** A timeline row for a client, from the usecase's entry. */
export function timelineRowOf(e: {
    id: string;
    kind: string;
    actorUserId: string | null;
    body: string | null;
    leadId: string | null;
    accountId: string | null;
    personId: string | null;
    createdAt: Date | string;
}): CrmTimelineRow {
    return {
        id: e.id,
        kind: e.kind,
        actorUserId: e.actorUserId,
        body: e.body,
        leadId: e.leadId,
        accountId: e.accountId,
        personId: e.personId,
        createdAt: iso(e.createdAt)!,
    };
}

/** What a lead is called in a list: its person, else its company. */
export function leadTitle(l: { personName: string | null; companyName: string | null }, untitled: string): string {
    return l.personName?.trim() || l.companyName?.trim() || untitled;
}

export type CrmSendResult<T> =
    | { ok: true; body: T }
    | { ok: false; message: string; status: number; /** The refusal's reason code, when the server gave one. */ reason: string | null };

/** The reason code a refusal from the CRM API carries (`error.details.reason`), if any. */
export function refusalReasonOf(body: unknown): string | null {
    if (!body || typeof body !== 'object') return null;
    const error = (body as { error?: unknown }).error;
    if (!error || typeof error !== 'object') return null;
    const details = (error as { details?: unknown }).details;
    if (!details || typeof details !== 'object' || Array.isArray(details)) return null;
    const reason = (details as { reason?: unknown }).reason;
    return typeof reason === 'string' && /^[A-Z][A-Z_]{1,63}$/.test(reason) ? reason : null;
}

/**
 * Send a change to the CRM API. A refusal comes back with the server's own
 * sentence (a stale version, a reused key, a missing key), never as a throw.
 */
export async function crmSend<T = unknown>(
    url: string,
    method: 'POST' | 'PATCH' | 'PUT' | 'DELETE',
    body: unknown,
    fallback: string,
): Promise<CrmSendResult<T>> {
    try {
        const res = await fetch(url, {
            method,
            headers: { 'Content-Type': 'application/json' },
            body: body === undefined ? undefined : JSON.stringify(body),
        });
        const parsed = await res.json().catch(() => null);
        if (!res.ok) return { ok: false, message: apiErrorMessage(parsed, fallback), status: res.status, reason: refusalReasonOf(parsed) };
        return { ok: true, body: parsed as T };
    } catch {
        return { ok: false, message: fallback, status: 0, reason: null };
    }
}
