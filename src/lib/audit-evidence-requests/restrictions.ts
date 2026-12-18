/**
 * A REQUEST'S RESTRICTIONS ON THE CLIENT (Infleqt Audit 4Ul, #6455; owner
 * decisions 148-151 in docs/infleqt-audit-roadmap.md).
 *
 * Three switches the audit firm sets on one evidence request, all off by
 * default (today's behaviour):
 *
 *   • `visibility` — only the client users the request is asked of see it. A
 *     client manager who is not asked does not (decision 148). The firm's
 *     side is unchanged.
 *   • `downloads` — a client user downloads only the files they uploaded
 *     themselves and the firm's template files; a colleague's upload shows by
 *     name only (decision 149). The firm still downloads everything. A web
 *     link is not a file, and stays as it is.
 *   • `colleagues` — no client user adds colleagues to the request; only the
 *     firm changes who it is asked of (decision 150).
 *
 * Whoever may edit the request at the firm sets them, at any status before
 * it is accepted (decision 151). They are copied forward, every change is
 * audited, and a client sees which apply but cannot change them.
 *
 * Pure and client-safe: the client's scope rules
 * (`src/lib/client/scope-rules.ts`) read these, the firm's writer stores them,
 * and both pages show them.
 */
import type { EvidenceRequestStatus } from './rules';

export const REQUEST_RESTRICTIONS = ['visibility', 'downloads', 'colleagues'] as const;
export type RequestRestriction = (typeof REQUEST_RESTRICTIONS)[number];
export type RequestRestrictions = Readonly<Record<RequestRestriction, boolean>>;

export const NO_RESTRICTIONS: RequestRestrictions = Object.freeze({ visibility: false, downloads: false, colleagues: false });

/** The column holding each switch on `AuditEvidenceRequest`. */
export const RESTRICTION_COLUMNS = Object.freeze({
    visibility: 'restrictClientVisibility',
    downloads: 'restrictClientDownloads',
    colleagues: 'restrictClientColleagues',
} as const satisfies Record<RequestRestriction, string>);

export type RestrictionColumns = { [K in RequestRestriction as (typeof RESTRICTION_COLUMNS)[K]]: boolean };

/** The switches a request row holds. A missing column reads as off. */
export function restrictionsOf(row: Partial<RestrictionColumns>): RequestRestrictions {
    return {
        visibility: row.restrictClientVisibility === true,
        downloads: row.restrictClientDownloads === true,
        colleagues: row.restrictClientColleagues === true,
    };
}

/** The columns a set of switches writes. */
export function restrictionColumns(r: RequestRestrictions): RestrictionColumns {
    return {
        restrictClientVisibility: r.visibility,
        restrictClientDownloads: r.downloads,
        restrictClientColleagues: r.colleagues,
    };
}

/** `current` with the switches `input` names; a switch it leaves out keeps its value. */
export function withRestrictions(
    current: RequestRestrictions,
    input: Partial<Record<RequestRestriction, boolean>> | undefined,
): RequestRestrictions {
    return {
        visibility: input?.visibility ?? current.visibility,
        downloads: input?.downloads ?? current.downloads,
        colleagues: input?.colleagues ?? current.colleagues,
    };
}

/** The switches that differ between two sets, in the fixed order. */
export function changedRestrictions(before: RequestRestrictions, after: RequestRestrictions): RequestRestriction[] {
    return REQUEST_RESTRICTIONS.filter((k) => before[k] !== after[k]);
}

export function anyRestriction(r: RequestRestrictions): boolean {
    return REQUEST_RESTRICTIONS.some((k) => r[k]);
}

/**
 * The statuses in which the firm changes them: every status before the
 * request is accepted, and not once it is withdrawn. Wider than the edit
 * rule's, because a submitted request is still the client's to see.
 */
export const RESTRICTION_STATUSES = ['DRAFT', 'OPEN', 'SUBMITTED', 'RETURNED'] as const satisfies readonly EvidenceRequestStatus[];
