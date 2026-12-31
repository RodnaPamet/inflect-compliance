/**
 * The PM module's bells in words (Islestone module A12b to A12d; Islestone's
 * copy in `src/app-layer/notifications/{assignment,watcher,work-item-due,mention,intake}.ts`,
 * same licensor): the English each row stores, and how it is read back in the
 * reader's language. Reached by the platform only through
 * `src/lib/modules/notification-sentences.ts`; the module's writer
 * (`src/app-layer/notifications/pm/bells.ts`) fills these same templates.
 *
 * Each English template is also the `en` message of its kind, and each phrase
 * a watched item's bell may carry the `en` message `stock.pmDetail.<phrase>`
 * (`tests/unit/pm/notification-sentences.test.ts` holds them equal).
 *
 * A bell names the item's key and title, a state, a date, a cycle, a milestone,
 * a review step or an agent: never a description's, a comment's, a response's, an agent session's or a returned timesheet's text, which are encrypted
 * at rest while a notification row is not. Nor a time off's type.
 *
 * Client-safe.
 */
import { formatDate } from '@inflect/ui/lib/format-date';

import type { DayText, ModuleNotificationSentence, ModuleNotificationSentences } from '@/lib/modules/notification-sentences';
import { fillSentence, parseSentence, type StockTranslator } from '@/lib/notifications/sentence-template';

import { PREFERENCE_TYPES, switchOfType, type PreferenceType } from './notification-preferences';

/** A sentence of a type a member can choose about (A12e): a type with no preference has no sentence. */
type PmSentence = ModuleNotificationSentence & { readonly type: PreferenceType };

const sentences = <K extends string>(m: Record<K, PmSentence>): Readonly<Record<K, PmSentence>> => m;

export const PM_BELLS = sentences({
    PM_WORK_ITEM_ASSIGNED: { type: 'PM_WORK_ITEM_ASSIGNED', title: 'You were assigned a work item', body: '{label} is now yours.' },
    PM_WORK_ITEM_WAITING_ON: { type: 'PM_WORK_ITEM_WAITING_ON', title: 'A work item is waiting on you', body: '{label} is waiting on you.' },
    // The due reminder (A12c): one type, so one switch, in the assignee's words and in those of the person it waits on.
    PM_WORK_ITEM_DUE_WEEK: { type: 'PM_WORK_ITEM_DUE', title: 'Work item due in one week', body: '{label} is due in one week.' },
    PM_WORK_ITEM_DUE_DAY: { type: 'PM_WORK_ITEM_DUE', title: 'Work item due tomorrow', body: '{label} is due tomorrow.' },
    PM_WORK_ITEM_DUE_TODAY: { type: 'PM_WORK_ITEM_DUE', title: 'Work item due today', body: '{label} is due today.' },
    PM_WORK_ITEM_WAITING_ON_DUE_WEEK: { type: 'PM_WORK_ITEM_DUE', title: 'Waiting on you: due in one week', body: '{label} is waiting on you and is due in one week.' },
    PM_WORK_ITEM_WAITING_ON_DUE_DAY: { type: 'PM_WORK_ITEM_DUE', title: 'Waiting on you: due tomorrow', body: '{label} is waiting on you and is due tomorrow.' },
    PM_WORK_ITEM_WAITING_ON_DUE_TODAY: { type: 'PM_WORK_ITEM_DUE', title: 'Waiting on you: due today', body: '{label} is waiting on you and is due today.' },
    // A mention (A12d): who, and where, never the text (Islestone's decision 130).
    PM_WORK_ITEM_MENTIONED_COMMENT: { type: 'PM_WORK_ITEM_MENTIONED', title: 'You were mentioned', body: '{who} mentioned you in a comment on {label}.' },
    PM_WORK_ITEM_MENTIONED_DESCRIPTION: { type: 'PM_WORK_ITEM_MENTIONED', title: 'You were mentioned', body: '{who} mentioned you in the description of {label}.' },
    // Reviews (A13a): who asks or returned, and the step, never a response's text.
    PM_WORK_ITEM_REVIEW_REQUESTED: { type: 'PM_WORK_ITEM_REVIEW_REQUESTED', title: 'Review requested', body: '{who} asks you to review {label}, step "{step}".' },
    PM_WORK_ITEM_REVIEW_STALLED: {
        type: 'PM_WORK_ITEM_REVIEW_REQUESTED',
        title: 'Review step has no reviewers left',
        body: 'The review step "{step}" of {label} has nobody left to respond: skip it, add a reviewer or withdraw the round.',
    },
    // The review reminder (A13c): one title, so one switch, as in Islestone; the words tell the windows apart.
    PM_WORK_ITEM_REVIEW_DUE_TODAY: { type: 'PM_WORK_ITEM_REVIEW_DUE', title: 'Review due', body: 'Your review of {label}, step "{step}", is due today.' },
    PM_WORK_ITEM_REVIEW_DUE_NEXT: { type: 'PM_WORK_ITEM_REVIEW_DUE', title: 'Review due', body: 'Your review of {label}, step "{step}", is due on the next working day.' },
    PM_WORK_ITEM_REVIEW_DUE_OVERDUE: { type: 'PM_WORK_ITEM_REVIEW_DUE', title: 'Review due', body: 'Your review of {label}, step "{step}", is overdue.' },
    PM_WORK_ITEM_REVIEW_RETURNED: { type: 'PM_WORK_ITEM_REVIEW_RETURNED', title: 'Work item returned', body: '{who} returned {label} at the review step "{step}".' },
    PM_WORK_ITEM_REVIEW_COMPLETED: { type: 'PM_WORK_ITEM_REVIEW_COMPLETED', title: 'Review completed', body: 'Round {round} of the review of {label} is complete.' },
    // A comment on a watched item, to who asked to hear of comments (A38a): who, and on what, never the text.
    PM_WORK_ITEM_COMMENTED: { type: 'PM_WORK_ITEM_COMMENTED', title: 'New comment on a watched work item', body: '{who} commented on {label}.' },
    // The person's own emailed reply (A38a): why it is no comment, never its text.
    PM_EMAIL_COMMENT_NOT_POSTED_UNVERIFIED: {
        type: 'PM_EMAIL_COMMENT_NOT_POSTED',
        title: 'Your email reply was not posted',
        body: 'Your email reply to {label} could not be posted. Your email could not be verified as sent by you. Comment in Islestone instead.',
    },
    PM_EMAIL_COMMENT_NOT_POSTED_NOT_ALLOWED: {
        type: 'PM_EMAIL_COMMENT_NOT_POSTED',
        title: 'Your email reply was not posted',
        body: 'Your email reply to {label} could not be posted. You can no longer comment on it.',
    },
    PM_EMAIL_COMMENT_NOT_POSTED_ITEM_UNAVAILABLE: {
        type: 'PM_EMAIL_COMMENT_NOT_POSTED',
        title: 'Your email reply was not posted',
        body: 'Your email reply to {label} could not be posted. The item is deleted or its project is archived.',
    },
    PM_EMAIL_COMMENT_NOT_POSTED_NO_CONTENT: {
        type: 'PM_EMAIL_COMMENT_NOT_POSTED',
        title: 'Your email reply was not posted',
        body: 'Your email reply to {label} could not be posted. No text was found above the quoted email.',
    },
    PM_WORK_ITEM_WATCH_UPDATE: { type: 'PM_WORK_ITEM_WATCH_UPDATE', title: 'Watched work item updated', body: '{label}: {detail}' },
    // An agent session on an item (6.3b): which agent, on what and who, never a word either side wrote. `_UNNAMED`: the agent left the register, so it has no name to say.
    // A rule handed it over (6.3d). These come first: a person's words would read them too.
    PM_DELEGATE_STARTED_RULE: { type: 'PM_DELEGATE_STARTED', title: 'Your work item was handed to an agent', body: 'The rule "{rule}" handed {label} to the agent {agent}.' },
    PM_DELEGATE_STARTED_RULE_UNNAMED: { type: 'PM_DELEGATE_STARTED', title: 'Your work item was handed to an agent', body: 'The rule "{rule}" handed {label} to an agent.' },
    PM_DELEGATE_STARTED: { type: 'PM_DELEGATE_STARTED', title: 'Your work item was handed to an agent', body: '{who} handed {label} to the agent {agent}.' },
    PM_DELEGATE_STARTED_UNNAMED: { type: 'PM_DELEGATE_STARTED', title: 'Your work item was handed to an agent', body: '{who} handed {label} to an agent.' },
    PM_DELEGATE_QUESTION: { type: 'PM_DELEGATE_QUESTION', title: 'An agent has a question', body: 'The agent {agent} asks something about {label}.' },
    PM_DELEGATE_QUESTION_UNNAMED: { type: 'PM_DELEGATE_QUESTION', title: 'An agent has a question', body: 'An agent asks something about {label}.' },
    // Of the same type as a question: the agent waits for a person here too.
    PM_DELEGATE_HELD: { type: 'PM_DELEGATE_QUESTION', title: 'An agent was stopped', body: 'The agent {agent} was stopped by the AI safety check while working on {label}. Open the item to see what you can do.' },
    PM_DELEGATE_HELD_UNNAMED: { type: 'PM_DELEGATE_QUESTION', title: 'An agent was stopped', body: 'An agent was stopped by the AI safety check while working on {label}. Open the item to see what you can do.' },
    // Its end: one title, so one switch; the words say why. Agent and item stand apart by more than "on", which a title may hold itself.
    PM_DELEGATE_ENDED_FINISHED: { type: 'PM_DELEGATE_ENDED', title: 'Agent session ended', body: 'The agent {agent} finished its work on {label}.' },
    PM_DELEGATE_ENDED_FINISHED_UNNAMED: { type: 'PM_DELEGATE_ENDED', title: 'Agent session ended', body: 'An agent finished its work on {label}.' },
    PM_DELEGATE_ENDED_FAILED: { type: 'PM_DELEGATE_ENDED', title: 'Agent session ended', body: 'The agent {agent} could not finish its work on {label}.' },
    PM_DELEGATE_ENDED_FAILED_UNNAMED: { type: 'PM_DELEGATE_ENDED', title: 'Agent session ended', body: 'An agent could not finish its work on {label}.' },
    PM_DELEGATE_ENDED_SILENT: { type: 'PM_DELEGATE_ENDED', title: 'Agent session ended', body: 'The agent {agent} showed no activity, so its work on {label} has ended.' },
    PM_DELEGATE_ENDED_SILENT_UNNAMED: { type: 'PM_DELEGATE_ENDED', title: 'Agent session ended', body: 'An agent showed no activity, so its work on {label} has ended.' },
    PM_DELEGATE_ENDED_STOPPED: { type: 'PM_DELEGATE_ENDED', title: 'Agent session ended', body: 'The agent {agent} was stopped or is no longer active, so its work on {label} has ended.' },
    PM_DELEGATE_ENDED_STOPPED_UNNAMED: { type: 'PM_DELEGATE_ENDED', title: 'Agent session ended', body: 'An agent was stopped or is no longer active, so its work on {label} has ended.' },
    PM_DELEGATE_ENDED_STARTER: { type: 'PM_DELEGATE_ENDED', title: 'Agent session ended', body: 'The agent {agent} stopped working on {label}: whoever handed it over may no longer hand work to agents.' },
    PM_DELEGATE_ENDED_STARTER_UNNAMED: { type: 'PM_DELEGATE_ENDED', title: 'Agent session ended', body: 'An agent stopped working on {label}: whoever handed it over may no longer hand work to agents.' },
    // A rule handed it over (6.3d), so nobody did: the person is the one whose rights the agent had.
    PM_DELEGATE_ENDED_ASKER: { type: 'PM_DELEGATE_ENDED', title: 'Agent session ended', body: 'The agent {agent} stopped working on {label}: the person whose rights it worked with may no longer hand work to agents.' },
    PM_DELEGATE_ENDED_ASKER_UNNAMED: { type: 'PM_DELEGATE_ENDED', title: 'Agent session ended', body: 'An agent stopped working on {label}: the person whose rights it worked with may no longer hand work to agents.' },
    // 6.3e: the assignee's own, in place of how the session ended, while what the agent proposed waits. Numbers only, so no plural to agree with.
    PM_DELEGATE_ENDED_PROPOSALS: { type: 'PM_DELEGATE_ENDED', title: 'Agent session ended', body: 'The agent {agent} no longer works on {label}. Its proposals that wait for a decision: {count}.' },
    PM_DELEGATE_ENDED_PROPOSALS_UNNAMED: { type: 'PM_DELEGATE_ENDED', title: 'Agent session ended', body: 'An agent no longer works on {label}. Its proposals that wait for a decision: {count}.' },
    PM_DELEGATE_ENDED_PERSON: { type: 'PM_DELEGATE_ENDED', title: 'Agent session ended', body: '{who} stopped the agent {agent} from working on {label}.' },
    PM_DELEGATE_ENDED_PERSON_UNNAMED: { type: 'PM_DELEGATE_ENDED', title: 'Agent session ended', body: '{who} stopped an agent from working on {label}.' },
    // A page (A26a): who, and which page, never its text (Islestone's decision 130).
    PM_PAGE_MENTIONED: { type: 'PM_PAGE_MENTIONED', title: 'You were mentioned on a page', body: '{who} mentioned you on "{page}".' },
    // A comment on a watched page (A26b): one type, so one switch; the words tell a reply apart.
    PM_PAGE_COMMENTED: { type: 'PM_PAGE_COMMENTED', title: 'New comment on a page', body: '{who} commented on "{page}".' },
    PM_PAGE_COMMENT_REPLIED: { type: 'PM_PAGE_COMMENTED', title: 'New comment on a page', body: '{who} replied to a comment on "{page}".' },
    PM_INTAKE_REQUEST_RECEIVED: { type: 'PM_INTAKE_REQUEST_RECEIVED', title: 'New intake request', body: '{project}: "{title}" arrived in intake.' },
    PM_INTAKE_REQUEST_WOKEN: { type: 'PM_INTAKE_REQUEST_WOKEN', title: 'Snoozed request is back', body: '{project}: "{title}" is back in intake.' },
    // Timesheets (A20a): the week's Monday and who, never the explanation.
    PM_TIMESHEET_SUBMITTED: { type: 'PM_TIMESHEET_SUBMITTED', title: 'Timesheet submitted', body: '{who} submitted their timesheet for the week of {week}.' },
    PM_TIMESHEET_RETURNED: { type: 'PM_TIMESHEET_RETURNED', title: 'Timesheet returned', body: '{who} returned your timesheet for the week of {week}. Open it to see why.' },
    PM_TIMESHEET_REOPENED: { type: 'PM_TIMESHEET_RETURNED', title: 'Timesheet reopened', body: '{who} reopened your approved timesheet for the week of {week}. Open it to see why.' },
    PM_TIMESHEET_APPROVED: { type: 'PM_TIMESHEET_APPROVED', title: 'Timesheet approved', body: '{who} approved your timesheet for the week of {week}.' },
    PM_TIMESHEET_REMINDER: { type: 'PM_TIMESHEET_REMINDER', title: 'Timesheet to submit', body: 'You recorded time in the week of {week}. Submit your timesheet for it.' },
    // Time off another person changed (A21a): who and the dates, NEVER its type, which is health data. The many-date words come first: the few-date ones would read them too.
    PM_TIME_OFF_SET_MANY: { type: 'PM_TIME_OFF_CHANGED_BY_OTHER', title: 'Time off changed for you', body: '{who} recorded time off for you on {count} dates from {from} to {to}.' },
    PM_TIME_OFF_SET: { type: 'PM_TIME_OFF_CHANGED_BY_OTHER', title: 'Time off changed for you', body: '{who} recorded time off for you on {days}.' },
    PM_TIME_OFF_REMOVED_MANY: { type: 'PM_TIME_OFF_CHANGED_BY_OTHER', title: 'Time off changed for you', body: '{who} removed your time off on {count} dates from {from} to {to}.' },
    PM_TIME_OFF_REMOVED: { type: 'PM_TIME_OFF_CHANGED_BY_OTHER', title: 'Time off changed for you', body: '{who} removed your time off on {days}.' },
    // A day moved in the person's own calendar and put back (A18b): the item's key or the milestone's name and why, never a title of the item.
    PM_CALENDAR_CHANGE_STALE: { type: 'PM_CALENDAR_CHANGE_NOT_APPLIED', title: 'Calendar change not applied', body: 'Your calendar change to {label} was not applied: the due date changed in Islestone.' },
    PM_CALENDAR_CHANGE_NO_EDIT: { type: 'PM_CALENDAR_CHANGE_NOT_APPLIED', title: 'Calendar change not applied', body: 'Your calendar change to {label} was not applied: you cannot edit this item.' },
    PM_CALENDAR_CHANGE_FIELD_HIDDEN: { type: 'PM_CALENDAR_CHANGE_NOT_APPLIED', title: 'Calendar change not applied', body: "Your calendar change to {label} was not applied: this item's type does not show a due date." },
    PM_CALENDAR_CHANGE_ITEM_CLOSED: { type: 'PM_CALENDAR_CHANGE_NOT_APPLIED', title: 'Calendar change not applied', body: 'Your calendar change to {label} was not applied: the item is closed.' },
    PM_CALENDAR_CHANGE_START_AFTER_DUE: { type: 'PM_CALENDAR_CHANGE_NOT_APPLIED', title: 'Calendar change not applied', body: 'Your calendar change to {label} was not applied: the new due date is before its start date.' },
    PM_CALENDAR_CHANGE_PROJECT_ARCHIVED: { type: 'PM_CALENDAR_CHANGE_NOT_APPLIED', title: 'Calendar change not applied', body: 'Your calendar change to {label} was not applied: its project is archived.' },
    PM_CALENDAR_CHANGE_MILESTONE: { type: 'PM_CALENDAR_CHANGE_NOT_APPLIED', title: 'Calendar change not applied', body: 'Milestones cannot be moved from your calendar: {label}.' },
    // A file the malware check holds (A31b): to its uploader, or to the module's Owners once they left; never the file's name.
    // On a page (A32a): "a page", never its title. These come first: an item's words would read them too.
    PM_FILE_QUARANTINED_PAGE: { type: 'PM_FILE_QUARANTINED', title: 'A file was quarantined', body: 'A file you attached to a page was quarantined by the malware check. It cannot be downloaded.' },
    PM_FILE_QUARANTINED_PAGE_OWNERS: { type: 'PM_FILE_QUARANTINED', title: 'A file was quarantined', body: 'A file a former member attached to a page was quarantined by the malware check. It cannot be downloaded.' },
    PM_FILE_UNCHECKED_PAGE: { type: 'PM_FILE_UNCHECKED', title: 'A file could not be checked', body: 'A file you attached to a page could not be checked for malware. It is held and cannot be downloaded.' },
    PM_FILE_UNCHECKED_PAGE_OWNERS: { type: 'PM_FILE_UNCHECKED', title: 'A file could not be checked', body: 'A file a former member attached to a page could not be checked for malware. It is held and cannot be downloaded.' },
    // Evidence of a checklist record's result (A32d): "a checklist record", neither its name nor the check's.
    PM_FILE_QUARANTINED_RECORD: { type: 'PM_FILE_QUARANTINED', title: 'A file was quarantined', body: 'A file you attached to a checklist record was quarantined by the malware check. It cannot be downloaded.' },
    PM_FILE_QUARANTINED_RECORD_OWNERS: { type: 'PM_FILE_QUARANTINED', title: 'A file was quarantined', body: 'A file a former member attached to a checklist record was quarantined by the malware check. It cannot be downloaded.' },
    PM_FILE_UNCHECKED_RECORD: { type: 'PM_FILE_UNCHECKED', title: 'A file could not be checked', body: 'A file you attached to a checklist record could not be checked for malware. It is held and cannot be downloaded.' },
    PM_FILE_UNCHECKED_RECORD_OWNERS: { type: 'PM_FILE_UNCHECKED', title: 'A file could not be checked', body: 'A file a former member attached to a checklist record could not be checked for malware. It is held and cannot be downloaded.' },
    PM_FILE_QUARANTINED: { type: 'PM_FILE_QUARANTINED', title: 'A file was quarantined', body: 'A file you attached to {label} was quarantined by the malware check. It cannot be downloaded.' },
    PM_FILE_QUARANTINED_OWNERS: { type: 'PM_FILE_QUARANTINED', title: 'A file was quarantined', body: 'A file a former member attached to {label} was quarantined by the malware check. It cannot be downloaded.' },
    PM_FILE_UNCHECKED: { type: 'PM_FILE_UNCHECKED', title: 'A file could not be checked', body: 'A file you attached to {label} could not be checked for malware. It is held and cannot be downloaded.' },
    PM_FILE_UNCHECKED_OWNERS: { type: 'PM_FILE_UNCHECKED', title: 'A file could not be checked', body: 'A file a former member attached to {label} could not be checked for malware. It is held and cannot be downloaded.' },
    // A checklist record's sign-off (A33d): the section and the record, never a remark, a check or its guidance.
    PM_CHECKLIST_SIGN_OFF_REQUESTED: { type: 'PM_CHECKLIST_SIGN_OFF_REQUESTED', title: 'Sign-off requested', body: 'The section "{section}" of the checklist record {record} is ready for your sign-off.' },
    PM_CHECKLIST_SIGN_OFF_NEEDS_SIGNER: { type: 'PM_CHECKLIST_SIGN_OFF_REQUESTED', title: 'A sign-off needs a signer', body: 'The section "{section}" of the checklist record {record} has nobody to sign it off. Name a signer.' },
    // A completed checklist record (A33e): what it is and what its checks came to, never a check, a remark or a person.
    PM_CHECKLIST_RECORD_COMPLETED: { type: 'PM_CHECKLIST_RECORD_COMPLETED', title: 'Checklist record completed', body: 'The checklist record {record} was completed: {passed} passed, {failed} failed, {notApplicable} not applicable, work items opened: {opened}.' },
    // An automation rule (A35c): its notice carries the words its maker wrote for it (Islestone's decision 624); the rest are to those who manage rules.
    PM_AUTOMATION_NOTICE: { type: 'PM_AUTOMATION_NOTICE', title: 'Automation notice', body: '{words} (rule "{rule}")' },
    PM_AUTOMATION_RULE_HELD_FAILURES: { type: 'PM_AUTOMATION_RULE_HELD', title: 'Automation rule on hold', body: 'The rule "{rule}" is on hold: it failed ten times in a row.' },
    PM_AUTOMATION_RULE_HELD_PROJECT: { type: 'PM_AUTOMATION_RULE_HELD', title: 'Automation rule on hold', body: 'The rule "{rule}" is on hold: its project is archived or deleted.' },
    PM_AUTOMATION_RULE_HELD_SETTING: { type: 'PM_AUTOMATION_RULE_HELD', title: 'Automation rule on hold', body: 'The rule "{rule}" is on hold: something it names is gone.' },
    PM_AUTOMATION_RULE_HELD_ASKER: { type: 'PM_AUTOMATION_RULE_HELD', title: 'Automation rule on hold', body: 'The rule "{rule}" is on hold: the person whose rights its agent works with may no longer hand work to agents.' },
    PM_AUTOMATION_RULE_HELD_SEAT: { type: 'PM_AUTOMATION_RULE_HELD', title: 'Automation rule on hold', body: 'The rule "{rule}" is on hold: somebody it names has no seat in Islestone. Turn it on again once they have one, or name somebody else.' },
    PM_AUTOMATION_LIMIT_RULE: { type: 'PM_AUTOMATION_LIMIT_REACHED', title: 'Automation limit reached', body: 'The rule "{rule}" reached its limit for this hour. Until the next hour it does nothing.' },
    PM_AUTOMATION_LIMIT_WORKSPACE: { type: 'PM_AUTOMATION_LIMIT_REACHED', title: 'Automation limit reached', body: 'Automation rules reached the workspace limit for this hour. Until the next hour they do nothing.' },
    // The smaller limit on items handed to agents (H7): one type and one switch with the two above.
    PM_AUTOMATION_AGENT_LIMIT_RULE: { type: 'PM_AUTOMATION_LIMIT_REACHED', title: 'Automation limit reached', body: 'The rule "{rule}" has handed {limit} work items to an agent within an hour, which is the most a rule may. Until the next hour it hands over no more.' },
    PM_AUTOMATION_AGENT_LIMIT_WORKSPACE: { type: 'PM_AUTOMATION_LIMIT_REACHED', title: 'Automation limit reached', body: 'Automation rules have handed {limit} work items to agents within an hour, which is the most they may together. Until the next hour they hand over no more.' },
    // Whose rules they were is not said: a person who left has no name here. The words for more than three rules come first: the others would read them too.
    PM_AUTOMATION_AUTHOR_LEFT_MORE: { type: 'PM_AUTOMATION_AUTHOR_LEFT', title: 'Automation rules to review', body: 'The person who made the rules {rules} and {count} more left this workspace. The rules keep running.' },
    PM_AUTOMATION_AUTHOR_LEFT: { type: 'PM_AUTOMATION_AUTHOR_LEFT', title: 'Automation rules to review', body: 'The person who made the rules {rules} left this workspace. The rules keep running.' },
    // A webhook put on hold (A37d): its name and its address's host, never the address's path or query, and never a payload.
    PM_WEBHOOK_HELD_FAILURES: { type: 'PM_WEBHOOK_HELD', title: 'Webhook on hold', body: 'The webhook "{webhook}" ({host}) is on hold: for three days its deliveries only failed. It receives nothing until somebody turns it on again.' },
    PM_WEBHOOK_HELD_PROJECT: { type: 'PM_WEBHOOK_HELD', title: 'Webhook on hold', body: 'The webhook "{webhook}" ({host}) is on hold: its project is archived or deleted. It receives nothing until somebody turns it on again.' },
    PM_WEBHOOK_HELD_URL: { type: 'PM_WEBHOOK_HELD', title: 'Webhook on hold', body: 'The webhook "{webhook}" ({host}) is on hold: its address is not a public https address. It receives nothing until somebody turns it on again.' },
    // A Slack connection Slack stopped (A38b): the Slack workspace's name.
    PM_CHAT_CONNECTION_STOPPED: { type: 'PM_CHAT_CONNECTION_STOPPED', title: 'Slack is disconnected', body: 'Slack no longer accepts the connection to "{slack}": the app was removed there, or its access ended. Connect Slack again to use it.' },
    // A Slack channel rules may no longer post to (A38e): why, never the channel's name.
    PM_CHAT_CHANNEL_REMOVED: { type: 'PM_CHAT_CHANNEL_REMOVED', title: 'Automation posts to a Slack channel stopped', body: 'Islestone is no longer in a Slack channel that automation rules post to, so nothing is posted there. Invite it and add the channel again, or change the rules.' },
    PM_CHAT_CHANNEL_REMOVED_GONE: { type: 'PM_CHAT_CHANNEL_REMOVED', title: 'Automation posts to a Slack channel stopped', body: 'Slack no longer finds a channel that automation rules post to, so nothing is posted there. Change the rules that name it.' },
    PM_CHAT_CHANNEL_REMOVED_ARCHIVED: { type: 'PM_CHAT_CHANNEL_REMOVED', title: 'Automation posts to a Slack channel stopped', body: 'A Slack channel that automation rules post to was archived, so nothing is posted there. Change the rules that name it.' },
    PM_CHAT_CHANNEL_REMOVED_SHARED: { type: 'PM_CHAT_CHANNEL_REMOVED', title: 'Automation posts to a Slack channel stopped', body: 'A Slack channel that automation rules post to is shared with another organisation, so nothing is posted there. Change the rules that name it.' },
    // Status reports (7.4c): the report's name, its project's and its days, never a person, a text or a figure of it.
    PM_STATUS_REPORT_DRAFTED: { type: 'PM_STATUS_REPORT_DRAFTED', title: 'Status report to finish', body: 'The draft of "{report}" ({project}) for {from} to {to} is waiting for you to finish and file it.' },
    PM_STATUS_REPORT_FILED: { type: 'PM_STATUS_REPORT_FILED', title: 'New status report', body: '"{report}" ({project}) for {from} to {to} was filed.' },
    PM_STATUS_REPORT_CORRECTED: { type: 'PM_STATUS_REPORT_FILED', title: 'Status report corrected', body: '"{report}" ({project}) for {from} to {to} was corrected. It replaces the one filed on {date}.' },
    // An import that ended (A39a): counts and a closed code, never a word of the file.
    PM_IMPORT_COMPLETED: { type: 'PM_IMPORT_COMPLETED', title: 'Your import has finished', body: 'Work items created: {created}, updated: {updated}, refused: {refused}. Open the import for the details.' },
    PM_IMPORT_FAILED: { type: 'PM_IMPORT_FAILED', title: 'Your import has stopped with a failure', body: 'The import stopped ({code}). Open it to see what it wrote and to resume it.' },
});

export type PmBellKind = keyof typeof PM_BELLS;

/** Who mentioned them, when that person gave no name (their address is encrypted at rest, a bell is not). */
export const SOMEBODY = 'Someone';

/** The agent that did it for somebody (6.3e), where its name is not told: it left the register, or the reader is a guest, who is told no agent's name (8.4f). */
const AN_AGENT = 'An agent';

/** Who did it, as a bell and its mail store it: the person, and before them the agent that did it for them by itself. */
export function agentForPerson(agent: string | null, person: string | null): string {
    return person ? `${agent ?? AN_AGENT} (${person})` : (agent ?? AN_AGENT);
}

/** The same in the reader's language: a name stays as it is, and an agent without one is `anAgent`. */
export function readWho(who: string, anAgent: string): string {
    return who === AN_AGENT || who.startsWith(`${AN_AGENT} (`) ? anAgent + who.slice(AN_AGENT.length) : who;
}

/** A checklist record as a bell or an email names it (A33d), in no language: its own name when it has one, its checklist and its project. */
export function checklistRecordLabel(record: { name: string | null; checklistName: string; projectName: string }): string {
    const name = record.name?.trim();
    return name ? `"${name}" (${record.checklistName}, ${record.projectName})` : `${record.checklistName} (${record.projectName})`;
}

/** An item a bell may no longer name (A38a): it is gone, or the person no longer sees it. Also how an email that names the item apart says a bell's sentence (6.3b). */
export const A_WORK_ITEM = 'a work item';

/**
 * What a watched item's bell says happened (Islestone's `detail` phrases). A
 * phrase with no placeholder comes before one it could be read as.
 */
export const WATCH_PHRASES = {
    commented: 'new comment',
    attached: 'new attachment',
    answered: 'answered',
    answerCleared: 'answer cleared',
    reviewSignedOff: 'review signed off',
    reviewReturned: 'review returned',
    state: 'state {from} → {to}',
    assigneeChanged: 'assignee changed',
    assigneeCleared: 'assignee cleared',
    waitingOnChanged: 'waiting on changed',
    waitingOnCleared: 'waiting on cleared',
    dueDateCleared: 'due date cleared',
    dueDate: 'due date {date}',
    startDateCleared: 'start date cleared',
    startDate: 'start date {date}',
    nested: 'moved under another work item',
    unnested: 'moved to the top level',
    moved: 'moved from {from} to {to}',
    cycleCleared: 'cycle cleared',
    cycle: 'cycle {name}',
    milestoneCleared: 'milestone cleared',
    milestone: 'milestone {name}',
    goalCleared: 'goal cleared',
    goal: 'goal {name}',
    estimateCleared: 'estimate cleared',
    estimatePoint: 'estimate 1 point',
    estimatePoints: 'estimate {points} points',
    estimateHoursMinutes: 'estimate {hours}h {minutes}m',
    estimateHours: 'estimate {hours}h',
    estimateMinutes: 'estimate {minutes}m',
} as const;

export type WatchPhrase = keyof typeof WATCH_PHRASES;

const PHRASES = Object.keys(WATCH_PHRASES) as WatchPhrase[];

/** One phrase, filled, as the row stores it. */
export const watchPhrase = (phrase: WatchPhrase, params: Readonly<Record<string, string>> = {}): string => fillSentence(WATCH_PHRASES[phrase], params);

/** The item's new estimate in its team's unit, in words the reader's side can read back (A19d). */
export function estimatePhrase(unit: 'POINTS' | 'HOURS', value: number | null): string {
    if (value === null) return watchPhrase('estimateCleared');
    if (unit === 'POINTS') return value === 1 ? watchPhrase('estimatePoint') : watchPhrase('estimatePoints', { points: String(value) });
    const hours = String(Math.floor(value / 60));
    const minutes = String(value % 60);
    if (value < 60) return watchPhrase('estimateMinutes', { minutes });
    return minutes === '0' ? watchPhrase('estimateHours', { hours }) : watchPhrase('estimateHoursMinutes', { hours, minutes });
}

/** Several date changes made in one edit, in one bell. */
export const DATE_CHANGE_SEPARATOR = ', ';

/** The dates an edit changed, in words, or null when it changed neither. `undefined`: not changed; null: cleared. */
export function dateChangePhrase(changed: { dueDate?: string | null; startDate?: string | null }): string | null {
    const parts: string[] = [];
    if (changed.dueDate !== undefined) parts.push(changed.dueDate ? watchPhrase('dueDate', { date: changed.dueDate }) : watchPhrase('dueDateCleared'));
    if (changed.startDate !== undefined) parts.push(changed.startDate ? watchPhrase('startDate', { date: changed.startDate }) : watchPhrase('startDateCleared'));
    return parts.length > 0 ? parts.join(DATE_CHANGE_SEPARATOR) : null;
}

const DATE_PHRASES: ReadonlySet<WatchPhrase> = new Set(['dueDateCleared', 'dueDate', 'startDateCleared', 'startDate']);
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The placeholders that hold a day (`YYYY-MM-DD`), or several with ", " between them. */
const DAY_PARAMS = ['date', 'week', 'days', 'from', 'to'];

/** The same placeholders with their days as the reader writes a date; a name in one of them stays as it is. */
function withDays(params: Record<string, string>, day: DayText): Record<string, string> {
    const out = { ...params };
    for (const name of DAY_PARAMS) {
        const days = out[name]?.split(DATE_CHANGE_SEPARATOR);
        if (days?.every((d) => DAY.test(d))) out[name] = days.map((d) => day(d)).join(DATE_CHANGE_SEPARATOR);
    }
    return out;
}

/** One stored phrase in the reader's language, or null when this module did not write it. */
function phraseText(value: string, t: StockTranslator, day: DayText, only?: ReadonlySet<WatchPhrase>): string | null {
    for (const phrase of PHRASES) {
        if (only && !only.has(phrase)) continue;
        const params = parseSentence(WATCH_PHRASES[phrase], value);
        if (!params || (params.date !== undefined && !DAY.test(params.date))) continue;
        return t(`stock.pmDetail.${phrase}`, withDays(params, day));
    }
    return null;
}

/** What happened, in the reader's language: one phrase, or the date changes of one edit. */
function detailText(value: string, t: StockTranslator, day: DayText): string | null {
    const one = phraseText(value, t, day);
    if (one !== null) return one;
    const parts = value.split(DATE_CHANGE_SEPARATOR).map((part) => phraseText(part, t, day, DATE_PHRASES));
    return parts.includes(null) ? null : parts.join(DATE_CHANGE_SEPARATOR);
}

/**
 * A watched item's body. A title and a cycle's or milestone's name may hold
 * `: ` themselves, so every colon is tried, the last first, until what
 * follows is a phrase this module writes.
 */
function watchBody(body: string, t: StockTranslator, day: DayText): string | null {
    for (let at = body.lastIndexOf(': '); at > 0; at = body.lastIndexOf(': ', at - 1)) {
        const detail = detailText(body.slice(at + 2), t, day);
        if (detail !== null) return t('stock.PM_WORK_ITEM_WATCH_UPDATE', { label: body.slice(0, at), detail });
    }
    return null;
}

export const PM_NOTIFICATION_SENTENCES: ModuleNotificationSentences = {
    sentences: PM_BELLS,
    typeTitles: { PM_WORK_ITEM_DUE: { key: 'PM_WORK_ITEM_DUE', title: 'Work item due' } },
    typeSwitches: Object.fromEntries(PREFERENCE_TYPES.flatMap((type) => (switchOfType(type) ? [[type, switchOfType(type)!]] : []))),
    localize(row, tTitles, tBodies, day = formatDate) {
        for (const kind of Object.keys(PM_BELLS) as PmBellKind[]) {
            const s = PM_BELLS[kind];
            if (s.type !== row.type || s.title !== row.title) continue;
            if (kind === 'PM_WORK_ITEM_WATCH_UPDATE') {
                const message = watchBody(row.message, tBodies, day);
                return message === null ? undefined : { title: tTitles(`stock.${kind}`), message };
            }
            const params = parseSentence(s.body, row.message);
            if (params?.who) params.who = params.who === SOMEBODY ? tBodies('stock.pmSomebody') : readWho(params.who, tBodies('stock.pmAnAgent'));
            if (params?.label === A_WORK_ITEM) params.label = tBodies('stock.pmAWorkItem');
            if (params) return { title: tTitles(`stock.${kind}`), message: tBodies(`stock.${kind}`, withDays(params, day)) };
        }
        return undefined;
    },
};
