/**
 * A project's status reports: shapes and bounds (Islestone module 7.4b; its
 * roadmap 7.4). Client-safe: the pages, the pure rules
 * (`domain/pm/status/report-content.ts`), the PDF and the usecases import them.
 *
 * A report's figures are `ProjectStatusFacts` (7.4a) cut to the sections it has,
 * so nobody is in them; who is over capacity (`StatusNotForReports`) has no
 * section and no field here.
 *
 * Dates are `YYYY-MM-DD`, instants ISO 8601.
 */
import type { CriticalBlockersSignal, LongStartedSignal, ProjectStatusFacts, ScopeGrowthSignal } from './types';

/** How often a report is due: it only proposes the next one's dates. */
export const STATUS_REPORT_FREQUENCIES = ['WEEKLY', 'EVERY_TWO_WEEKS', 'MONTHLY'] as const;
export type StatusReportFrequencyName = (typeof STATUS_REPORT_FREQUENCIES)[number];

/**
 * The sections a report may have, in the order it shows them. `SUMMARY` and
 * `NEXT` are a person's text alone; the rest are figures, each with room for a
 * person's text above them.
 */
export const STATUS_REPORT_SECTIONS = ['SUMMARY', 'FIGURES', 'DONE', 'ADDED', 'LEFT', 'SLIPPED', 'BLOCKED', 'RISKS', 'NEXT'] as const;
export type StatusReportSectionKey = (typeof STATUS_REPORT_SECTIONS)[number];
export const STATUS_REPORT_TEXT_ONLY: ReadonlySet<StatusReportSectionKey> = new Set(['SUMMARY', 'NEXT']);

export const STATUS_REPORT_NAME_MAX = 200;
/** The most characters a person's text in one section holds. */
export const STATUS_REPORT_TEXT_MAX = 5_000;
/** The most definitions a project holds, archived ones included. */
export const STATUS_REPORT_DEFINITIONS_MAX = 50;
/** Reports on one page of the list. */
export const STATUS_REPORTS_PAGE = 25;
/**
 * The open and blocked items, and the two risks read off them, are of the day
 * the figures are read, never of the period. They are filed only while that day
 * is at most this many days past the period's end; later, a report says it does
 * not know them.
 */
export const STATUS_REPORT_NOW_DAYS = 7;

export interface StatusReportFigures {
    /** Open items when the figures were read; null when they were read too long after the period. */
    openNow: number | null;
    done: number;
    added: number;
    left: number;
    /** Null when nothing says which due dates moved in the period. */
    slipped: number | null;
    blocked: number | null;
}

export interface StatusReportRisks {
    scopeGrowth: ScopeGrowthSignal;
    /** Both are of the day the figures were read; null when that was too long after the period. */
    longStarted: LongStartedSignal | null;
    criticalBlockers: CriticalBlockersSignal | null;
}

/** The figures a report holds: a key is there when the report has its section. */
export interface StatusReportFacts {
    /** As the project was called when they were read. */
    project: { key: string; name: string };
    period: ProjectStatusFacts['period'];
    figures?: StatusReportFigures;
    done?: ProjectStatusFacts['done'];
    added?: ProjectStatusFacts['added'];
    left?: ProjectStatusFacts['left'];
    slipped?: ProjectStatusFacts['slipped'];
    blocked?: ProjectStatusFacts['blocked'] | null;
    risks?: StatusReportRisks;
}

export interface StatusReportPeriod {
    from: string;
    to: string;
}

/** That a model drafted a section's text (7.4d), as a reader is told it. */
export interface StatusReportDrafted {
    /** The model that wrote it. */
    by: string;
    /** Whether a person changed the text after. */
    changed: boolean;
    /** The report's figures were read again since the text was drafted or last changed. */
    olderFigures: boolean;
}

export interface StatusReportSectionData {
    key: StatusReportSectionKey;
    /** The section's text, plain, line breaks kept. */
    text: string | null;
    /** Absent from a text that a person wrote alone. */
    drafted?: StatusReportDrafted;
}

/** A recipient list as a reader of the reports is shown it (7.4c): its name, never who is on it. */
export interface StatusReportListRef {
    id: string;
    name: string;
    archived: boolean;
}

/**
 * Why a definition that starts its drafts by itself starts none now (7.4c): nobody is
 * named to write it, the person named may not write the project's reports any more, or
 * the last draft is not filed yet. Whether the deployment starts any is said once for
 * all of them (`StatusReportDefinitionList.sending`).
 */
export type StatusReportAutoDraftHold = 'NO_WRITER' | 'WRITER_CANNOT' | 'DRAFT_WAITS';

export interface StatusReportDefinitionData {
    id: string;
    projectId: string;
    name: string;
    frequency: StatusReportFrequencyName;
    sections: StatusReportSectionKey[];
    /** Who writes the reports; null when nobody is named. */
    owner: { userId: string; name: string | null } | null;
    /** The list a report is sent to when it is filed (7.4c); null sends it to nobody. */
    recipientList: StatusReportListRef | null;
    /** Whether each period's draft starts by itself once the period has ended (7.4c). */
    autoDraft: boolean;
    autoDraftHeld: StatusReportAutoDraftHold | null;
    archived: boolean;
    version: number;
    /** The dates the next report is proposed for. */
    next: StatusReportPeriod;
    createdAt: string;
    updatedAt: string;
}

export interface StatusReportDefinitionList {
    definitions: StatusReportDefinitionData[];
    /** Today in the project's calendar: no report starts later. */
    today: string;
    /** Whether this deployment sends reports and starts drafts by itself (`PM_STATUS_REPORT_SENDING`, 7.4c). */
    sending: boolean;
}

/** The sections a model may draft (7.4d). The figures speak for themselves, and what comes next is a person's to say. */
export const STATUS_REPORT_DRAFTED_SECTIONS = ['SUMMARY', 'DONE', 'ADDED', 'LEFT', 'SLIPPED', 'BLOCKED', 'RISKS'] as const satisfies readonly StatusReportSectionKey[];

/** A drafted text for one section, not saved yet. */
export interface StatusReportDraftedText {
    key: StatusReportSectionKey;
    text: string;
}

/** What the model wrote for a draft (7.4d): kept nowhere until the person saves the sections. */
export interface StatusReportTextDraft {
    /** Names the answer when a section is saved, or when the draft is taken back. */
    answerId: string;
    model: string;
    /** When the figures it was written from were read. */
    figuresReadAt: string;
    /** At least one, in the report's order. */
    texts: StatusReportDraftedText[];
}

/** Of a section that is saved: which answer its text comes from. */
export interface StatusReportDraftedFrom {
    answerId: string;
    /** How many sections that answer drafted, so that a draft kept in part counts as a changed one. */
    of: number;
    /** Whether the person changed the text. */
    changed: boolean;
    /** The answer's own `figuresReadAt`: the figures may have been read again before the text is saved. */
    figuresReadAt: string;
}

/**
 * Whether the page offers "Draft the text" (7.4d). `SWITCHED_OFF` is said only to
 * whoever can switch it on; to everybody else the button is simply not there.
 */
export interface StatusReportTextOffer {
    offer: 'OPEN' | 'SWITCHED_OFF' | null;
}

/** `FILED` is read-only; `REPLACED` was filed and a filed correction followed it. */
export type StatusReportState = 'DRAFT' | 'FILED' | 'REPLACED';

/** What filing a draft would send, for whoever may file it (7.4c): counts, nobody's name. */
export interface StatusReportWillSend {
    list: StatusReportListRef;
    /** The people who would be told now. */
    people: number;
    /** The people on the list who would not: they may not read the project's reports, or turned these notices off. */
    leftOut: number;
    /** False while the deployment sends no reports: filing then tells nobody, and nothing makes up for it later. */
    sending: boolean;
}

/** What became of a filed report's sending (7.4c). `NOT_SENT`: it was owed, and nothing sends it any more. */
export interface StatusReportSent {
    listName: string;
    state: 'WAITING' | 'SENT' | 'NOT_SENT';
    at: string | null;
    /** How many people were told; who they are, and who read it, is not kept. */
    people: number | null;
}

export interface StatusReportListRow {
    id: string;
    definitionId: string;
    name: string;
    period: StatusReportPeriod;
    revision: number;
    state: StatusReportState;
    createdAt: string;
    filedAt: string | null;
    /** Who filed it, or who drafted it while it is a draft; null for somebody who left the workspace. */
    by: string | null;
    /** A draft the schedule started (7.4c): nobody did, so `by` is null. */
    startedByItself: boolean;
}

export interface StatusReportPage {
    reports: StatusReportListRow[];
    nextCursor: string | null;
}

export interface StatusReportRevisionRef {
    id: string;
    revision: number;
    filed: boolean;
}

export interface StatusReportData {
    id: string;
    projectId: string;
    /** The project's key now, for its pages; the one it had is in `facts`. */
    projectKey: string;
    projectArchived: boolean;
    definitionId: string;
    name: string;
    period: StatusReportPeriod;
    revision: number;
    state: StatusReportState;
    sections: StatusReportSectionData[];
    facts: StatusReportFacts;
    factsReadAt: string;
    /** True for a draft whose figures were read before today: they are read again before it is filed. */
    figuresOutOfDate: boolean;
    version: number;
    createdBy: string | null;
    /** The schedule started it (7.4c), so `createdBy` is null. */
    startedByItself: boolean;
    createdAt: string;
    filedBy: string | null;
    filedAt: string | null;
    /** SHA-256 (hex) of the report as filed. */
    contentHash: string | null;
    /** The filed report this one corrects. */
    corrects: StatusReportRevisionRef | null;
    /** The correction of this one, drafted or filed. */
    correction: StatusReportRevisionRef | null;
    /** Null for a filed report, for whoever may not file it, and while filing sends it to nobody. */
    willSend: StatusReportWillSend | null;
    /** Null for a draft, and for a report filed while nothing was to be sent. */
    sent: StatusReportSent | null;
}

/** A project's reports page, under the workspace's own path. */
export const statusReportsPath = (projectKey: string) => `/pm/projects/${encodeURIComponent(projectKey)}/status/reports`;
export const statusReportPath = (projectKey: string, reportId: string) => `${statusReportsPath(projectKey)}/${encodeURIComponent(reportId)}`;
