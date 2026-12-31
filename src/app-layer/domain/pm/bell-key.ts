/**
 * The idempotency keys of the PM module's bells (Islestone module A12b to
 * A12e, A31b, A35c, A32, A33d, 6.3b, 7.4c). A key does two things: two writes of the same event collapse on it,
 * and, since Platform's notification row has no column for a module's record
 * (owner decision 812), it is where a row says WHAT it is about. The daily
 * digest and the Inbox read that back to ask again whether the person may
 * still see the record.
 *
 * So the record's id has one place in each key, and the keys are written and
 * read here only.
 */
import { PREFERENCE_RULES, isPreferenceType, type BellAbout } from '@/lib/modules/pm/notification-preferences';

/** What a bell is about: a work item, a page (A26a), a checklist record (A32d), a status report (7.4c), an intake request, a person's week of time (A20a), a person whose time off it is (A21a), an event in the person's own calendar (A18b), their own emailed reply (A38a), the workspace's automation rules, or nothing beyond a rule's words (A35c), one of the workspace's webhooks (A37d) or Slack connections (A38b), or an import (A39a). */
export interface BellSubject {
    about: BellAbout;
    id: string;
}

/** What a rule's notice may be about, as its key says it (A35c). */
const NOTICE_ABOUT = ['workItem', 'page', 'ruleWords'] as const satisfies readonly BellAbout[];
export type NoticeAbout = (typeof NOTICE_ABOUT)[number];

export const bellKeys = {
    /** Assigned or waiting on: once a day per item and person, so assigned away and back is one bell. */
    named: (tenantId: string, kind: 'PM_WORK_ITEM_ASSIGNED' | 'PM_WORK_ITEM_WAITING_ON', itemId: string, userId: string, day: string) => `${tenantId}:${kind}:${itemId}:${userId}:${day}`,
    /** Mentioned: once a day per source and person. `source` is the comment's id, or `description`. */
    mentioned: (tenantId: string, itemId: string, source: string, userId: string, day: string) => `${tenantId}:PM_WORK_ITEM_MENTIONED:${itemId}:${source}:${userId}:${day}`,
    /** A watched item's comment, to who asked to hear of comments (A38a): once per comment and person. */
    commented: (tenantId: string, itemId: string, commentId: string, userId: string) => `${tenantId}:PM_WORK_ITEM_COMMENTED:${itemId}:${commentId}:${userId}`,
    /** The person's own emailed reply, not posted (A38a): once per reply. */
    commentNotPosted: (tenantId: string, inboundId: string, userId: string) => `${tenantId}:PM_EMAIL_COMMENT_NOT_POSTED:${inboundId}:${userId}`,
    /** Mentioned on a page (A26a): once a day per source and person, as on an item. `source` is the comment's id (A26b), or `text`. */
    pageMentioned: (tenantId: string, pageId: string, source: string, userId: string, day: string) => `${tenantId}:PM_PAGE_MENTIONED:${pageId}:${source}:${userId}:${day}`,
    /** A watched page's comment (A26b): once per comment and person. */
    pageCommented: (tenantId: string, pageId: string, commentId: string, userId: string) => `${tenantId}:PM_PAGE_COMMENTED:${pageId}:${commentId}:${userId}`,
    /** A watched item changed: `event` is the comment's id, or the item's version. */
    watched: (tenantId: string, itemId: string, userId: string, activity: string, event: string) => `${tenantId}:PM_WORK_ITEM_WATCH:${itemId}:${userId}:${activity}:${event}`,
    /** Due: once per window, item, person and day. */
    due: (tenantId: string, window: string, itemId: string, userId: string, day: string) => `${tenantId}:PM_WORK_ITEM_DUE:${window}:${itemId}:${userId}:${day}`,
    /** A review (A13a), once per person: `kind` is the sentence, `about` the step it names, or the round that completed. */
    review: (
        tenantId: string,
        kind: 'PM_WORK_ITEM_REVIEW_REQUESTED' | 'PM_WORK_ITEM_REVIEW_STALLED' | 'PM_WORK_ITEM_REVIEW_RETURNED' | 'PM_WORK_ITEM_REVIEW_COMPLETED',
        itemId: string,
        about: string,
        userId: string,
    ) => `${tenantId}:${kind}:${itemId}:${about}:${userId}`,
    /** A review due (A13c): once per window, step and person; a step's due day never moves once it opens. */
    reviewDue: (tenantId: string, window: string, itemId: string, stepId: string, userId: string) => `${tenantId}:PM_WORK_ITEM_REVIEW_DUE:${itemId}:${window}:${stepId}:${userId}`,
    /** An agent session on an item (6.3b): once per session, event and person. `event` is the session's id, with the question's number after it for a question, and the run's request for a run the content guard stopped. */
    delegate: (tenantId: string, type: 'PM_DELEGATE_STARTED' | 'PM_DELEGATE_QUESTION' | 'PM_DELEGATE_ENDED', itemId: string, event: string, userId: string) => `${tenantId}:${type}:${itemId}:${event}:${userId}`,
    intakeReceived: (tenantId: string, requestId: string, userId: string) => `${tenantId}:PM_INTAKE_REQUEST_RECEIVED:${requestId}:${userId}`,
    /** A timesheet submitted or decided: once per version of its row, since a week may be returned, submitted again and returned again. */
    timesheet: (tenantId: string, type: 'PM_TIMESHEET_SUBMITTED' | 'PM_TIMESHEET_RETURNED' | 'PM_TIMESHEET_APPROVED', timesheetId: string, version: number, userId: string) => `${tenantId}:${type}:${timesheetId}:${version}:${userId}`,
    /** The Monday reminder of a week not submitted: once per person and week, whatever happens to the week's row. */
    timesheetReminder: (tenantId: string, weekStart: string, userId: string) => `${tenantId}:PM_TIMESHEET_REMINDER:${weekStart}:${userId}`,
    /** Somebody else changed the person's time off (A21a): once per request, so a retried one rings once. `userId` is both whom it rings and whose it is. */
    timeOffChanged: (tenantId: string, userId: string, change: 'set' | 'removed', requestId: string) => `${tenantId}:PM_TIME_OFF_CHANGED_BY_OTHER:${userId}:${change}:${requestId}`,
    /** A day moved in the person's own calendar and not applied (A18b): once per event and day it was moved to. */
    calendarChange: (tenantId: string, clientEventId: string, userId: string, movedTo: string) => `${tenantId}:PM_CALENDAR_CHANGE_NOT_APPLIED:${clientEventId}:${userId}:${movedTo}`,
    /** A file the malware check holds (A31b): once per file and person, whatever happens to its item. */
    fileHeld: (tenantId: string, type: 'PM_FILE_QUARANTINED' | 'PM_FILE_UNCHECKED', itemId: string, storedFileId: string, userId: string) => `${tenantId}:${type}:${itemId}:${storedFileId}:${userId}`,
    /**
     * An automation rule's notice (A35c): once per execution and person. It says itself what it is
     * about: the item or the page of the event, or nothing beyond the rule's words, where `id` is the event's entity.
     */
    automationNotice: (tenantId: string, about: NoticeAbout, id: string, executionId: string, userId: string) => `${tenantId}:PM_AUTOMATION_NOTICE:${id}:${about}:${executionId}:${userId}`,
    /** A rule put on hold (A35c): once per hold, told apart by the version it left the rule at. */
    ruleHeld: (tenantId: string, ruleId: string, version: number, userId: string) => `${tenantId}:PM_AUTOMATION_RULE_HELD:${ruleId}:${version}:${userId}`,
    /** An hour's limit reached (A35c): once per hour, for the workspace (`workspace`) or one rule (its id). */
    limitReached: (tenantId: string, of: string, hour: string, userId: string) => `${tenantId}:PM_AUTOMATION_LIMIT_REACHED:${of}:${hour}:${userId}`,
    /** The hour's limit on items handed to agents reached (H7): apart from the other limit's, which may be reached in the same hour. */
    agentLimitReached: (tenantId: string, of: string, hour: string, userId: string) => `${tenantId}:PM_AUTOMATION_LIMIT_REACHED:${of}:${hour}:agents:${userId}`,
    /** Whoever made some rules left (A35c): once per person who left. */
    ruleAuthorLeft: (tenantId: string, leaverId: string, userId: string) => `${tenantId}:PM_AUTOMATION_AUTHOR_LEFT:${leaverId}:${userId}`,
    /** A webhook put on hold (A37d): once per hold and person, told apart by when the hold began. */
    webhookHeld: (tenantId: string, webhookId: string, heldAt: Date, userId: string) => `${tenantId}:PM_WEBHOOK_HELD:${webhookId}:${heldAt.getTime()}:${userId}`,
    /** Slack stopped a connection (A38b): once each time and person, told apart by when it was. */
    chatConnectionStopped: (tenantId: string, connectionId: string, stoppedAt: Date, userId: string) => `${tenantId}:PM_CHAT_CONNECTION_STOPPED:${connectionId}:${stoppedAt.getTime()}:${userId}`,
    /** Rules' posts to a Slack channel stopped (A38e): once each time and person. */
    chatChannelStopped: (tenantId: string, channelId: string, stoppedAt: Date, userId: string) => `${tenantId}:PM_CHAT_CHANNEL_REMOVED:${channelId}:${stoppedAt.getTime()}:${userId}`,
    /** The same for a file on a page (A32a): its type is about an item unless the key says `page`. */
    fileHeldOnPage: (tenantId: string, type: 'PM_FILE_QUARANTINED' | 'PM_FILE_UNCHECKED', pageId: string, storedFileId: string, userId: string) => `${tenantId}:${type}:page:${pageId}:${storedFileId}:${userId}`,
    /** The same for a checklist record's evidence (A32d). */
    fileHeldOnRecord: (tenantId: string, type: 'PM_FILE_QUARANTINED' | 'PM_FILE_UNCHECKED', recordId: string, storedFileId: string, userId: string) => `${tenantId}:${type}:record:${recordId}:${storedFileId}:${userId}`,
    /** An import that ended (A39a): once per import and person when it completes; a failure rings each time it fails. */
    importEnded: (tenantId: string, type: 'PM_IMPORT_COMPLETED' | 'PM_IMPORT_FAILED', importId: string, userId: string, outcome: string) => `${tenantId}:${type}:${importId}:${userId}:${outcome}`,
    /** A checklist section's sign-off (A33d): once per sign-off, person and what it says: a result changed back and forth rings once, and the sign-off a move wrote anew rings again. */
    signOff: (tenantId: string, recordId: string, signOffId: string, says: 'ready' | 'needsSigner', userId: string) => `${tenantId}:PM_CHECKLIST_SIGN_OFF_REQUESTED:${recordId}:${says}:${signOffId}:${userId}`,
    /** A completed checklist record (A33e): once per record and person, ever. */
    recordCompleted: (tenantId: string, recordId: string, userId: string) => `${tenantId}:PM_CHECKLIST_RECORD_COMPLETED:${recordId}:${userId}`,
    /** A status report's draft the schedule started (7.4c), to its writer: once per draft. */
    statusReportDrafted: (tenantId: string, reportId: string, userId: string) => `${tenantId}:PM_STATUS_REPORT_DRAFTED:${reportId}:${userId}`,
    /** A filed status report (7.4c), to its list: once per report and person, ever. A correction is a report of its own. */
    statusReportFiled: (tenantId: string, reportId: string, userId: string) => `${tenantId}:PM_STATUS_REPORT_FILED:${reportId}:${userId}`,
    intakeWoken: (tenantId: string, requestId: string, userId: string, day: string) => `${tenantId}:PM_INTAKE_REQUEST_WOKEN:${requestId}:${userId}:${day}`,
};

/** A stored bell, as far as it says what it is about. */
export interface StoredBell {
    type: string;
    dedupeKey: string | null;
    linkUrl: string | null;
}

/** What a bell names that belongs to a project, or did: a record by its id, or a project by the prefix in the bell's link. */
export interface NamedSubject {
    kind: 'workItem' | 'page' | 'checklistRecord' | 'statusReport' | 'intakeRequest' | 'webhook' | 'rule' | 'rulesOf' | 'execution' | 'reply' | 'prefix';
    id: string;
}

const LINKED_PREFIX = /\/pm\/(?:projects\/([A-Z][A-Z0-9]*)(?=[/?#]|$)|work-items\/([A-Z][A-Z0-9]*)-\d)/;

/**
 * Everything a stored bell names that a project may own (8.4b). Most kinds name one
 * record. A bell about somebody who left names the rules they made, a rule's own
 * words the run that said them. A bell about a person's calendar says a key or a
 * milestone, whose project its link names; one about their reply names the item it
 * was to, and the email it came in may be gone, so its link is asked too.
 */
export function bellSubjectsNamed(row: StoredBell): NamedSubject[] {
    const subject = bellSubject(row);
    if (!subject) return [];
    const { about, id } = subject;
    const linked = LINKED_PREFIX.exec(row.linkUrl ?? '');
    const prefix = linked?.[1] ?? linked?.[2];
    const byLink: NamedSubject[] = prefix ? [{ kind: 'prefix', id: prefix }] : [];
    switch (about) {
        case 'workItem':
        case 'page':
        case 'checklistRecord':
        case 'statusReport':
        case 'intakeRequest':
        case 'webhook':
            return [{ kind: about, id }];
        case 'automationRules':
            return row.type === 'PM_AUTOMATION_AUTHOR_LEFT' ? [{ kind: 'rulesOf', id }] : [{ kind: 'rule', id }];
        case 'ruleWords':
            return [{ kind: 'execution', id: row.dedupeKey!.split(':')[4] ?? '' }];
        case 'ownCalendar':
            return byLink;
        case 'ownReply':
            return [{ kind: 'reply', id }, ...byLink];
        // A person's week or days, a connection to Slack, an import: counts and names of people, never of a project.
        case 'timesheet':
        case 'ownWeek':
        case 'ownTimeOff':
        case 'chatConnection':
        case 'import':
            return [];
    }
}

/** The record a stored bell is about, or null when its key does not say (a row this module did not write). */
export function bellSubject(row: { type: string; dedupeKey: string | null }): BellSubject | null {
    if (!row.dedupeKey || !isPreferenceType(row.type)) return null;
    const parts = row.dedupeKey.split(':');
    if (parts[2] === 'page') return parts[3] ? { about: 'page', id: parts[3] } : null;
    if (parts[2] === 'record') return parts[3] ? { about: 'checklistRecord', id: parts[3] } : null;
    const id = parts[1] === 'PM_WORK_ITEM_DUE' ? parts[3] : parts[2];
    const about = PREFERENCE_RULES[row.type].about ?? NOTICE_ABOUT.find((a) => a === parts[3]) ?? null;
    return id && about ? { about, id } : null;
}
