/**
 * Client-safe shapes of the PM module's intake (Islestone module A8;
 * Islestone's `src/lib/intake/types.ts`, sub-phase 2.6, same licensor, cut
 * to the fields of what is ported): what the routes answer and what the pages receive.
 */
import type { IntakeFormDefinition, IntakeAnswers } from './form-definition';

export type IntakeRequestStatus = 'PENDING' | 'SNOOZED' | 'ACCEPTED' | 'DECLINED' | 'MERGED';
export type IntakeChannel = 'INTERNAL_FORM' | 'PUBLIC_FORM' | 'EMAIL';
export type IntakeDeclineReason = 'NOT_PLANNED' | 'OUT_OF_SCOPE' | 'SPAM' | 'OTHER';
export type IntakeFormAccess = 'MEMBERS' | 'PUBLIC';
export type IntakeSenderCheck = 'VERIFIED' | 'FAILED' | 'NONE';

export const INTAKE_DECLINE_REASONS: readonly IntakeDeclineReason[] = ['NOT_PLANNED', 'OUT_OF_SCOPE', 'SPAM', 'OTHER'];

/** The Intake page's tabs: New is PENDING, Decided is ACCEPTED, DECLINED (not spam) and MERGED. */
export const INTAKE_VIEWS = ['new', 'snoozed', 'spam', 'decided'] as const;
export type IntakeView = (typeof INTAKE_VIEWS)[number];

/** The writes a page offers, asked on the server (`intakeAffordances`). */
export interface IntakeAffordances {
    /** Read requests (`pm_intake.view`). */
    view: boolean;
    /** Accept, decline, merge, snooze, move, reopen (`pm_intake.triage`). */
    triage: boolean;
    /** Accepting also creates a work item (`pm_work_items.create`). */
    createItems: boolean;
    /** Turn intake on, build forms, set the notify list (`pm_intake.manage`). */
    manage: boolean;
}

export interface IntakeRequestRow {
    id: string;
    projectId: string;
    channel: IntakeChannel;
    formId: string | null;
    formName: string | null;
    status: IntakeRequestStatus;
    title: string;
    requesterUserId: string | null;
    snoozedUntil: string | null;
    decidedAt: string | null;
    declineReason: IntakeDeclineReason | null;
    workItemId: string | null;
    mergedIntoWorkItemId: string | null;
    mergedIntoRequestId: string | null;
    version: number;
    createdAt: string;
}

export interface IntakeAnswerView {
    fieldId: string;
    label: string;
    kind: string;
    value: IntakeAnswers[string];
}

/** One request with its text, answers and decision. */
export interface IntakeRequestDetail extends IntakeRequestRow {
    body: string | null;
    answers: IntakeAnswerView[];
    snoozedByUserId: string | null;
    decidedByUserId: string | null;
    declineExplanation: string | null;
    internalRemark: string | null;
    /** The accepted item's or the merge target's key, when it is visible. */
    workItemKey: string | null;
    mergedIntoWorkItemKey: string | null;
    /** Requests merged into this one. */
    mergedRequestCount: number;
    /** A public request's requester as they gave it (A9b): personal data, shown to people who triage. */
    requesterName: string | null;
    requesterEmail: string | null;
    /** Whether a public requester asked for email updates and confirmed their address. */
    requesterUpdates: 'NONE' | 'ASKED' | 'CONFIRMED';
    /** An emailed request's sender check (A9c, Islestone's decision 123); null on the form channels. */
    senderCheck: IntakeSenderCheck | null;
    /** Attachments the email carried, counted and not stored (A9c). */
    attachmentsDropped: number;
    /** Later emails on the request, oldest first (A9c). */
    followUps: IntakeFollowUpView[];
    /** The request has a requester address a spam decline can block (A9c). */
    senderBlockable: boolean;
}

/** A later email on an emailed request (A9c), as people who triage see it. */
export interface IntakeFollowUpView {
    id: string;
    body: string;
    attachmentsDropped: number;
    createdAt: string;
}

/** Why a record is shown beside a request (7.2a). */
interface SimilarWhy {
    /** The request's own words that it has too, as the request writes them; none where it was found by its meaning alone. */
    words: string[];
    /** Near in meaning, on a deployment that opened that search: where, a line of the item or of a comment on it (null: its title). */
    near: { line: string | null } | null;
}

/** A work item or another open request that looks like a request (7.2a): the request can be merged into it. */
export type SimilarToRequest = SimilarWhy &
    (
        | { type: 'workItem'; id: string; title: string; key: string; stateName: string }
        | { type: 'request'; id: string; title: string; projectId: string; status: IntakeRequestStatus; createdAt: string }
    );

/** The best first, at most `SIMILAR_SHOWN`; none for a request that is decided. */
export interface SimilarRecords {
    hits: SimilarToRequest[];
}

export const SIMILAR_SHOWN = 5;

export type SuggestedPriority = 'URGENT' | 'HIGH' | 'MEDIUM' | 'LOW';

/** One choice, and what in the request points to it: a sentence an AI model wrote. */
interface Suggested {
    id: string;
    why: string;
}

/** What an AI model would put into the "Accept" dialog (7.2b). A person reads it, changes it and accepts, or does not. */
export interface IntakeSuggestion {
    /** Goes back with what the person decided. */
    answerId: string;
    /** The model that wrote it. */
    model: string;
    project: Suggested | null;
    type: Suggested | null;
    labels: Suggested[];
    priority: { value: SuggestedPriority; why: string } | null;
    /** The fields for which something was suggested that is no longer there to choose. */
    gone: Array<'project' | 'type' | 'labels'>;
}

/** What of a suggestion stood in the dialog when it opened: an accept is compared with it. */
export interface SuggestionShown {
    projectId: string | null;
    typeId: string | null;
    labelIds: string[];
    priority: SuggestedPriority | null;
}

export interface IntakeRequestPage {
    items: IntakeRequestRow[];
    pageInfo: { nextCursor?: string; hasNextPage: boolean };
}

export interface IntakeFormSummary {
    id: string;
    projectId: string;
    name: string;
    access: IntakeFormAccess;
    /** A public form's link id (`/pm-forms/<publicId>`, A9b); `null` for a members' form. */
    publicId: string | null;
    published: boolean;
    archived: boolean;
    definitionVersion: number;
    version: number;
    updatedAt: string;
}

export interface IntakeFormData extends IntakeFormSummary {
    definition: IntakeFormDefinition;
}

/** A form a member may send a request through, with what it needs to render. */
export interface OpenIntakeForm {
    id: string;
    projectId: string;
    projectName: string;
    projectKeyPrefix: string;
    /** Only its people and the Owners see the project (8.4d). */
    isPrivate?: boolean;
    name: string;
    definition: IntakeFormDefinition;
    definitionVersion: number;
}

/** One project's intake, for Settings → Intake. */
export interface ProjectIntakeSettings {
    projectId: string;
    projectName: string;
    keyPrefix: string;
    /** Only its people and the Owners see the project (8.4d). */
    isPrivate?: boolean;
    enabled: boolean;
    notifyUserIds: string[];
    /** The one recipient list rung beside the notify list (A12g), or none. */
    recipientListId: string | null;
    pendingCount: number;
    /** Whether the project's email address takes mail (A9c). */
    emailEnabled: boolean;
    /** The project's intake address, once it has one (A9c). */
    emailAddress: string | null;
}

/**
 * An address a project, or the whole workspace (`projectId` null), takes no
 * intake from (A9c), for Settings. The address itself is never stored, so the
 * row shows where and when it was blocked.
 */
export interface IntakeBlockedSenderView {
    id: string;
    projectId: string | null;
    createdByUserId: string;
    createdAt: string;
}
