/**
 * Checklist records' client-safe shapes, limits and paths (Islestone module A33b;
 * Islestone's `src/lib/checklists/record-types.ts`, sub-phase 4.5b, same licensor;
 * its owner decisions 466 to 472). A record is one run of one checklist version in
 * a project (ADR 0006 "Checklist record"); a check takes one result (ADR 0006
 * "Check result"), a section that asks for it one named person's sign-off
 * (ADR 0006 "Sign-off").
 */
import type { AttachmentData } from '@/lib/pm/files/attachments';

export const RECORD_STATUSES = ['STARTED', 'COMPLETED', 'CANCELLED'] as const;
export type ChecklistRecordStatus = (typeof RECORD_STATUSES)[number];

export const CHECK_RESULT_VALUES = ['PASSED', 'FAILED', 'NOT_APPLICABLE'] as const;
export type CheckResultValueName = (typeof CHECK_RESULT_VALUES)[number];

/** A record's optional name (CHECKed). */
export const RECORD_NAME_MAX = 200;
/** A result's remark, after sanitising (encrypted). */
export const CHECK_REMARK_MAX = 4_000;
/** A cancellation's reason (encrypted). */
export const RECORD_CANCEL_REASON_MAX = 2_000;
/** One page of the records list. */
export const RECORDS_PAGE = 50;
/** The records listed against one work item. */
export const ITEM_RECORDS_TAKE = 50;

/** Why a recorded result does not yet satisfy its check. */
export type ResultGap = 'NEEDS_NEW_ANSWER' | 'WORK_ITEM_REQUIRED' | 'EVIDENCE_REQUIRED' | 'EVIDENCE_CHECKING' | 'EVIDENCE_HELD';

/**
 * A result's evidence, counted by what the file check says (its files are
 * attachments of the result, Islestone module A32d).
 */
export interface EvidenceCounts {
    available: number;
    checking: number;
    held: number;
}

export interface ChecklistRecordItemRef {
    id: string;
    /** `null` when the viewer may not see the item (or it was purged). */
    key: string | null;
    title: string | null;
}

export interface ChecklistRecordResultData {
    id: string;
    value: CheckResultValueName;
    remark: string | null;
    workItem: ChecklistRecordItemRef | null;
    workItemOpenedHere: boolean;
    recordedByUserId: string;
    recordedAt: string;
    /** The `If-Match` token of the next write of this result. */
    version: number;
    evidence: EvidenceCounts;
    /** What completion still asks of it; empty when it satisfies its check. */
    gaps: ResultGap[];
}

export interface ChecklistRecordCheckData {
    id: string;
    checkKey: string;
    title: string;
    guidance: string | null;
    evidenceRequired: boolean;
    failNeedsWorkItem: boolean;
    notApplicableAllowed: boolean;
    workItemTypeId: string | null;
    result: ChecklistRecordResultData | null;
}

export type SectionState = 'open' | 'waiting' | 'signed';

export interface ChecklistRecordSignOffData {
    id: string;
    /** `null`: nobody is named (they left the workspace). */
    signerUserId: string | null;
    signedByUserId: string | null;
    signedAt: string | null;
    resultsHash: string | null;
    /** Every check of the section has a result that satisfies its rules. */
    ready: boolean;
    /** Signed in an earlier version and carried by a move. */
    carried: boolean;
}

export interface ChecklistRecordSectionData {
    id: string;
    sectionKey: string;
    title: string;
    signOffRequired: boolean;
    state: SectionState;
    /** The section whose sign-off this one waits for, when `waiting`. */
    waitsFor: { sectionId: string; title: string; signerUserId: string | null } | null;
    signOff: ChecklistRecordSignOffData | null;
    checks: ChecklistRecordCheckData[];
}

/** A result a move removed: kept, read-only, not counted (decision 468). */
export interface ChecklistRecordRemovedResult {
    id: string;
    checkTitle: string;
    sectionTitle: string;
    removedInVersionNumber: number;
    value: CheckResultValueName;
    remark: string | null;
    workItem: ChecklistRecordItemRef | null;
    recordedByUserId: string;
    recordedAt: string;
    evidence: EvidenceCounts;
}

export interface ChecklistRecordCounts {
    checks: number;
    recorded: number;
    passed: number;
    failed: number;
    notApplicable: number;
}

/** A record in a list. */
export interface ChecklistRecordSummary {
    id: string;
    projectId: string;
    checklistId: string;
    checklistName: string;
    versionNumber: number;
    name: string | null;
    status: ChecklistRecordStatus;
    workItemId: string | null;
    startedByUserId: string;
    startedByName: string | null;
    startedAt: string;
    completedAt: string | null;
    cancelledAt: string | null;
    counts: ChecklistRecordCounts;
}

export interface ChecklistRecordListData {
    records: ChecklistRecordSummary[];
    nextCursor: string | null;
}

/** What the server offers the viewer on one record; a component never restates a rule. */
export interface ChecklistRecordViewer {
    /** Record results and evidence (`pm_checklists.record`, the project writable, Started). */
    record: boolean;
    /** Open a failure item (`pm_work_items.create` too). */
    openWorkItem: boolean;
    /** Change the name or the recipient list. */
    edit: boolean;
    /** Name a signer, cancel, move: the starter or an admin, a person. */
    manage: boolean;
    /** Complete: a person who records. */
    complete: boolean;
    /** The sections whose sign-off the viewer is named for. */
    signs: string[];
}

/** One record, whole. */
/** The PDF filed as the record's attachment: the row, or whether it is still to come. */
export interface RecordPdfData {
    attachment: AttachmentData | null;
    /** Being drawn, or to be asked for again by the sweep. */
    preparing: boolean;
}

export interface ChecklistRecordData extends Omit<ChecklistRecordSummary, 'startedByName'> {
    project: { id: string; name: string; keyPrefix: string; archived: boolean };
    recipientListId: string | null;
    workItem: ChecklistRecordItemRef | null;
    completedByUserId: string | null;
    cancelledByUserId: string | null;
    cancelReason: string | null;
    contentHash: string | null;
    supersedesChecklistRecordId: string | null;
    /** The `If-Match` token of the record's own writes. */
    version: number;
    /** The checklist's current version when it is newer than this record's. */
    newerVersionNumber: number | null;
    sections: ChecklistRecordSectionData[];
    removed: ChecklistRecordRemovedResult[];
    /** Whether this deployment attaches files (`PM_FILES`): without it a check offers no evidence and asks for none. */
    files?: true;
    /** A completed record's filed PDF, where the deployment attaches files (A32f). */
    pdf?: RecordPdfData;
    /** What completion still refuses, in the order the server answers it; empty when it may complete. */
    missing: CompletionProblem[];
    /** Display names of every person the record names. */
    people: Record<string, string | null>;
    viewer: ChecklistRecordViewer;
}

export type CompletionRefusal =
    | 'CHECKS_WITHOUT_RESULT'
    | 'RESULT_NEEDS_NEW_ANSWER'
    | 'WORK_ITEM_REQUIRED'
    | 'EVIDENCE_REQUIRED'
    | 'EVIDENCE_CHECKING'
    | 'EVIDENCE_HELD'
    | 'SIGN_OFF_MISSING';

export interface CompletionProblem {
    reason: CompletionRefusal;
    count: number;
    /** The checks (or, for `SIGN_OFF_MISSING`, the sections) it names. */
    ids: string[];
}

/** What a result write answers. */
export interface CheckResultSaved {
    recordId: string;
    checkId: string;
    result: ChecklistRecordResultData;
    /** The item the write opened, to place in mounted lists. */
    createdWorkItemId: string | null;
}

/** The records run against a work item, and the result it was opened from. */
export interface WorkItemChecklistRecordsData {
    records: ChecklistRecordSummary[];
    /** Checklist records the viewer may not read (no `pm_checklists.view`): counted, never named. */
    hidden: number;
    openedFrom: { recordId: string; checklistName: string; recordName: string | null; checkTitle: string } | null;
    viewer: { start: boolean };
}

// ─── The move's preview ────────────────────────────────────────────────────

export interface MovePreviewData {
    fromVersionNumber: number;
    toVersionNumber: number;
    carried: number;
    newChecks: Array<{ checkId: string; title: string }>;
    removed: Array<{ resultId: string; title: string; value: CheckResultValueName }>;
    needsNewAnswer: Array<{ checkId: string; title: string; gaps: ResultGap[] }>;
    signOffs: {
        carried: Array<{ sectionKey: string; title: string }>;
        withdrawn: Array<{ sectionKey: string; title: string; signerUserId: string | null }>;
        /** Sections that need a signer named in the move's body. */
        signerRequired: Array<{ sectionKey: string; title: string }>;
    };
    people: Record<string, string | null>;
}

// ─── Paths (tenant-relative) ───────────────────────────────────────────────

export const RECORDS_API = '/pm/checklist-records';

export function recordApiPath(id: string): string {
    return `${RECORDS_API}/${encodeURIComponent(id)}`;
}

export function recordResultPath(id: string, checkId: string): string {
    return `${recordApiPath(id)}/results/${encodeURIComponent(checkId)}`;
}

export function recordSignOffPath(id: string, sectionId: string): string {
    return `${recordApiPath(id)}/sign-offs/${encodeURIComponent(sectionId)}`;
}

export function workItemChecklistRecordsPath(workItemId: string): string {
    return `/pm/work-items/${encodeURIComponent(workItemId)}/checklist-records`;
}

/** A record's page. */
export function recordPage(id: string): string {
    return `/pm/checklists/records/${encodeURIComponent(id)}`;
}
