/**
 * What a member hears about from the PM module, resolved (Islestone module
 * A12e; Islestone's `tests/unit/notifications/preferences.test.ts`, same
 * licensor): the types, their defaults, the workspace's ceiling, the choices
 * that cannot be saved, and what a stored bell says it is about.
 */
import { readFileSync, readdirSync } from 'node:fs';

import { bellKeys, bellSubject, bellSubjectsNamed } from '@/app-layer/domain/pm/bell-key';
import { PM_BELLS } from '@/lib/modules/pm/notification-sentences';
import { PREFERENCE_RULES, PREFERENCE_TYPES, choiceRefusal, emailChoicesFor, resolveDelivery, switchOfType, type PreferenceCeiling } from '@/lib/modules/pm/notification-preferences';

const OPEN: PreferenceCeiling = { emailEnabled: true, mutedInAppTypes: [] };

/** The migration that left the CHECK `name` as it is: the newest that adds it. */
const newestCheck = (name: string) =>
    readdirSync('prisma/migrations', { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => d.name)
        .sort()
        .map((dir) => readFileSync(`prisma/migrations/${dir}/migration.sql`, 'utf8'))
        .filter((text) => text.includes(`ADD CONSTRAINT "${name}"`))
        .at(-1)!;

describe('the PM notification preferences', () => {
    it('hold one row for each type the module writes, and no other', () => {
        expect([...PREFERENCE_TYPES].sort()).toEqual([...new Set(Object.values(PM_BELLS).map((s) => s.type))].sort());
    });

    it('default to the bell for all but a comment on a watched item, email at once for what is asked of a person, daily for due, reviews due, watched, page comments, an agent session ended and notices of rules, none for an agent put on an item, intake or a completed review or a week to approve', () => {
        const defaults = Object.fromEntries(PREFERENCE_TYPES.map((t) => [t, resolveDelivery(t, null, OPEN)]));
        expect(Object.values(defaults).every((d) => d.isDefault && d.inAppCap === null && d.emailCap === null)).toBe(true);
        // Opt-in (A38a; Islestone's decision 714): the watched item's own bell says so already.
        expect(PREFERENCE_TYPES.filter((t) => !defaults[t]!.inApp)).toEqual(['PM_WORK_ITEM_COMMENTED']);
        expect(Object.fromEntries(Object.entries(defaults).map(([t, d]) => [t, d.email]))).toEqual({
            PM_WORK_ITEM_ASSIGNED: 'IMMEDIATE',
            PM_WORK_ITEM_WAITING_ON: 'IMMEDIATE',
            PM_WORK_ITEM_MENTIONED: 'IMMEDIATE',
            PM_WORK_ITEM_REVIEW_REQUESTED: 'IMMEDIATE',
            PM_WORK_ITEM_REVIEW_RETURNED: 'IMMEDIATE',
            PM_WORK_ITEM_REVIEW_COMPLETED: 'OFF',
            PM_WORK_ITEM_REVIEW_DUE: 'DAILY',
            PM_WORK_ITEM_WATCH_UPDATE: 'DAILY',
            PM_WORK_ITEM_COMMENTED: 'OFF',
            PM_WORK_ITEM_DUE: 'DAILY',
            PM_DELEGATE_STARTED: 'OFF',
            PM_DELEGATE_QUESTION: 'IMMEDIATE',
            PM_DELEGATE_ENDED: 'DAILY',
            PM_PAGE_MENTIONED: 'IMMEDIATE',
            PM_PAGE_COMMENTED: 'DAILY',
            PM_INTAKE_REQUEST_RECEIVED: 'OFF',
            PM_INTAKE_REQUEST_WOKEN: 'OFF',
            PM_TIMESHEET_SUBMITTED: 'OFF',
            PM_TIMESHEET_RETURNED: 'IMMEDIATE',
            PM_TIMESHEET_APPROVED: 'OFF',
            PM_TIMESHEET_REMINDER: 'OFF',
            PM_TIME_OFF_CHANGED_BY_OTHER: 'OFF',
            PM_CALENDAR_CHANGE_NOT_APPLIED: 'OFF',
            PM_EMAIL_COMMENT_NOT_POSTED: 'OFF',
            PM_FILE_QUARANTINED: 'OFF',
            PM_FILE_UNCHECKED: 'OFF',
            PM_CHECKLIST_SIGN_OFF_REQUESTED: 'IMMEDIATE',
            PM_CHECKLIST_RECORD_COMPLETED: 'IMMEDIATE',
            PM_STATUS_REPORT_DRAFTED: 'IMMEDIATE',
            PM_STATUS_REPORT_FILED: 'IMMEDIATE',
            PM_AUTOMATION_NOTICE: 'DAILY',
            PM_AUTOMATION_RULE_HELD: 'OFF',
            PM_AUTOMATION_LIMIT_REACHED: 'OFF',
            PM_AUTOMATION_AUTHOR_LEFT: 'OFF',
            PM_WEBHOOK_HELD: 'OFF',
            PM_CHAT_CONNECTION_STOPPED: 'OFF',
            PM_CHAT_CHANNEL_REMOVED: 'OFF',
            PM_IMPORT_COMPLETED: 'OFF',
            PM_IMPORT_FAILED: 'OFF',
        });
    });

    it('offer "at once" for the types the CHECK allows, and no other', () => {
        const allowed = /"emailDelivery" <> 'IMMEDIATE' OR "type" IN \(([^)]*)\)/.exec(newestCheck('PmNotificationPreference_immediate_types'))![1]!.split(',').map((s) => s.trim().replace(/'/g, ''));
        expect(PREFERENCE_TYPES.filter((t) => PREFERENCE_RULES[t].immediate).sort()).toEqual(allowed.sort());
        expect(emailChoicesFor('PM_WORK_ITEM_ASSIGNED')).toEqual(['OFF', 'IMMEDIATE', 'DAILY']);
        expect(emailChoicesFor('PM_WORK_ITEM_DUE')).toEqual(['OFF', 'DAILY']);
        for (const type of ['PM_DELEGATE_STARTED', 'PM_DELEGATE_QUESTION', 'PM_DELEGATE_ENDED'] as const) expect(emailChoicesFor(type)).toEqual(['OFF', 'IMMEDIATE', 'DAILY']);
    });

    it('offer no daily digest for the types the CHECK keeps out of it, whose email carries a file, and no other (A33e)', () => {
        const kept = /"emailDelivery" <> 'DAILY' OR "type" NOT IN \(([^)]*)\)/.exec(newestCheck('PmNotificationPreference_no_daily_types'))![1]!.split(',').map((s) => s.trim().replace(/'/g, ''));
        expect(PREFERENCE_TYPES.filter((t) => emailChoicesFor(t).join() === 'OFF,IMMEDIATE').sort()).toEqual(kept.sort());
        expect(choiceRefusal('PM_CHECKLIST_RECORD_COMPLETED', { inApp: true, email: 'DAILY' })).toBe('DAILY_NOT_OFFERED');
        expect(choiceRefusal('PM_CHECKLIST_RECORD_COMPLETED', { inApp: false, email: 'IMMEDIATE' })).toBeNull();
        // A stored one, which the CHECK refuses, would read as at once: never silently off.
        expect(resolveDelivery('PM_CHECKLIST_RECORD_COMPLETED', { inApp: true, emailDelivery: 'DAILY' }, OPEN)).toMatchObject({ email: 'IMMEDIATE' });
    });

    it('offer no email for the types the CHECK keeps in the bell alone, and no other', () => {
        const kept = /"type" NOT IN \(([^)]*)\) OR "emailDelivery" = 'OFF'/.exec(newestCheck('PmNotificationPreference_in_app_only_types'))![1]!.split(',').map((s) => s.trim().replace(/'/g, ''));
        expect(PREFERENCE_TYPES.filter((t) => emailChoicesFor(t).join() === 'OFF').sort()).toEqual(kept.sort());
        expect(choiceRefusal('PM_TIME_OFF_CHANGED_BY_OTHER', { inApp: true, email: 'DAILY' })).toBe('EMAIL_NOT_OFFERED');
        expect(choiceRefusal('PM_TIME_OFF_CHANGED_BY_OTHER', { inApp: false, email: 'OFF' })).toBeNull();
        expect(resolveDelivery('PM_TIME_OFF_CHANGED_BY_OTHER', { inApp: true, emailDelivery: 'DAILY' }, OPEN)).toMatchObject({ inApp: true, email: 'OFF', emailCap: null });
    });

    it('are capped by the workspace: a muted type rings nobody and its digest is empty, but due dates are read from the items', () => {
        const muted: PreferenceCeiling = { emailEnabled: true, mutedInAppTypes: ['PM_WORK_ITEM_WATCH_UPDATE', 'PM_WORK_ITEM_DUE', 'PM_WORK_ITEM_ASSIGNED'] };
        expect(resolveDelivery('PM_WORK_ITEM_WATCH_UPDATE', null, muted)).toMatchObject({ inApp: false, inAppCap: 'WORKSPACE_MUTED', email: 'OFF', emailCap: 'WORKSPACE_MUTED' });
        expect(resolveDelivery('PM_WORK_ITEM_DUE', null, muted)).toMatchObject({ inApp: false, email: 'DAILY', emailCap: null });
        expect(resolveDelivery('PM_WORK_ITEM_ASSIGNED', null, muted)).toMatchObject({ inApp: false, email: 'IMMEDIATE' });
        const quiet: PreferenceCeiling = { emailEnabled: false, mutedInAppTypes: [] };
        expect(resolveDelivery('PM_WORK_ITEM_ASSIGNED', null, quiet)).toMatchObject({ inApp: true, email: 'OFF', emailCap: 'WORKSPACE_EMAIL_OFF' });
        // A choice of nothing is not a cap.
        expect(resolveDelivery('PM_INTAKE_REQUEST_WOKEN', null, quiet)).toMatchObject({ email: 'OFF', emailCap: null });
    });

    it('never widen: a member who switched a bell off gets no digest of it, and a stale "at once" reads as daily', () => {
        expect(resolveDelivery('PM_WORK_ITEM_WATCH_UPDATE', { inApp: false, emailDelivery: 'DAILY' }, OPEN)).toMatchObject({ inApp: false, email: 'OFF', emailCap: 'BELL_OFF', isDefault: false });
        expect(resolveDelivery('PM_WORK_ITEM_DUE', { inApp: true, emailDelivery: 'IMMEDIATE' }, OPEN)).toMatchObject({ email: 'DAILY' });
        // Resolving never changes the table of defaults.
        expect(PREFERENCE_RULES.PM_WORK_ITEM_DUE.default).toEqual({ inApp: true, email: 'DAILY' });
    });

    it('refuse a choice the writers would not honour', () => {
        expect(choiceRefusal('PM_WORK_ITEM_DUE', { inApp: true, email: 'IMMEDIATE' })).toBe('IMMEDIATE_NOT_OFFERED');
        expect(choiceRefusal('PM_WORK_ITEM_WATCH_UPDATE', { inApp: false, email: 'DAILY' })).toBe('DAILY_NEEDS_IN_APP');
        expect(choiceRefusal('PM_WORK_ITEM_DUE', { inApp: false, email: 'DAILY' })).toBeNull();
        expect(choiceRefusal('PM_WORK_ITEM_MENTIONED', { inApp: false, email: 'IMMEDIATE' })).toBeNull();
    });
});

describe('a type that came with its writer in one release', () => {
    it("names the switch its writer waits on; every other type was in the release before its writer's (7.4c)", () => {
        expect(PREFERENCE_TYPES.filter((t) => switchOfType(t) !== null)).toEqual(['PM_STATUS_REPORT_DRAFTED', 'PM_STATUS_REPORT_FILED']);
        expect(switchOfType('PM_STATUS_REPORT_FILED')).toBe('PM_STATUS_REPORT_SENDING');
        expect(switchOfType('PM_CHECKLIST_RECORD_COMPLETED')).toBeNull();
    });
});

describe("a bell's key", () => {
    const DAY = '2026-12-22';

    it('says what each kind of bell is about', () => {
        const about = (type: string, dedupeKey: string) => bellSubject({ type, dedupeKey });
        const item = { about: 'workItem', id: 'item-1' };
        const request = { about: 'intakeRequest', id: 'req-1' };
        expect(about('PM_WORK_ITEM_ASSIGNED', bellKeys.named('t', 'PM_WORK_ITEM_ASSIGNED', 'item-1', 'u', DAY))).toEqual(item);
        expect(about('PM_WORK_ITEM_WAITING_ON', bellKeys.named('t', 'PM_WORK_ITEM_WAITING_ON', 'item-1', 'u', DAY))).toEqual(item);
        expect(about('PM_WORK_ITEM_MENTIONED', bellKeys.mentioned('t', 'item-1', 'comment-1', 'u', DAY))).toEqual(item);
        expect(about('PM_WORK_ITEM_WATCH_UPDATE', bellKeys.watched('t', 'item-1', 'u', 'commented', 'comment-1'))).toEqual(item);
        expect(about('PM_WORK_ITEM_DUE', bellKeys.due('t', 'WEEK', 'item-1', 'u', DAY))).toEqual(item);
        // A review's step or round has a place of its own after the item's.
        expect(about('PM_WORK_ITEM_REVIEW_REQUESTED', bellKeys.review('t', 'PM_WORK_ITEM_REVIEW_REQUESTED', 'item-1', 'step-1', 'u'))).toEqual(item);
        expect(about('PM_WORK_ITEM_REVIEW_REQUESTED', bellKeys.review('t', 'PM_WORK_ITEM_REVIEW_STALLED', 'item-1', 'step-1', 'u'))).toEqual(item);
        expect(about('PM_WORK_ITEM_REVIEW_RETURNED', bellKeys.review('t', 'PM_WORK_ITEM_REVIEW_RETURNED', 'item-1', 'step-1', 'u'))).toEqual(item);
        expect(about('PM_WORK_ITEM_REVIEW_COMPLETED', bellKeys.review('t', 'PM_WORK_ITEM_REVIEW_COMPLETED', 'item-1', 'round-1', 'u'))).toEqual(item);
        expect(about('PM_WORK_ITEM_REVIEW_DUE', bellKeys.reviewDue('t', 'TODAY', 'item-1', 'step-1', 'u'))).toEqual(item);
        expect(about('PM_INTAKE_REQUEST_RECEIVED', bellKeys.intakeReceived('t', 'req-1', 'u'))).toEqual(request);
        expect(about('PM_INTAKE_REQUEST_WOKEN', bellKeys.intakeWoken('t', 'req-1', 'u', DAY))).toEqual(request);
        for (const type of ['PM_TIMESHEET_SUBMITTED', 'PM_TIMESHEET_RETURNED', 'PM_TIMESHEET_APPROVED'] as const) {
            expect(about(type, bellKeys.timesheet('t', type, 'sheet-1', 3, 'u'))).toEqual({ about: type === 'PM_TIMESHEET_SUBMITTED' ? 'timesheet' : 'ownWeek', id: 'sheet-1' });
        }
        expect(about('PM_TIMESHEET_REMINDER', bellKeys.timesheetReminder('t', DAY, 'u'))).toEqual({ about: 'ownWeek', id: DAY });
        expect(about('PM_TIME_OFF_CHANGED_BY_OTHER', bellKeys.timeOffChanged('t', 'u', 'set', 'req-1'))).toEqual({ about: 'ownTimeOff', id: 'u' });
        expect(about('PM_CALENDAR_CHANGE_NOT_APPLIED', bellKeys.calendarChange('t', 'event-1', 'u', DAY))).toEqual({ about: 'ownCalendar', id: 'event-1' });
        expect(about('PM_FILE_QUARANTINED', bellKeys.fileHeld('t', 'PM_FILE_QUARANTINED', 'item-1', 'file-1', 'u'))).toEqual(item);
        expect(about('PM_FILE_UNCHECKED', bellKeys.fileHeld('t', 'PM_FILE_UNCHECKED', 'item-1', 'file-1', 'u'))).toEqual(item);
        expect(about('PM_AUTOMATION_RULE_HELD', bellKeys.ruleHeld('t', 'rule-1', 3, 'u'))).toEqual({ about: 'automationRules', id: 'rule-1' });
        expect(about('PM_AUTOMATION_LIMIT_REACHED', bellKeys.limitReached('t', 'workspace', `${DAY}T10`, 'u'))).toEqual({ about: 'automationRules', id: 'workspace' });
        expect(about('PM_AUTOMATION_LIMIT_REACHED', bellKeys.agentLimitReached('t', 'rule-1', `${DAY}T10`, 'u'))).toEqual({ about: 'automationRules', id: 'rule-1' });
        expect(about('PM_AUTOMATION_AUTHOR_LEFT', bellKeys.ruleAuthorLeft('t', 'left-1', 'u'))).toEqual({ about: 'automationRules', id: 'left-1' });
        expect(about('PM_WEBHOOK_HELD', bellKeys.webhookHeld('t', 'hook-1', new Date(0), 'u'))).toEqual({ about: 'webhook', id: 'hook-1' });
        expect(about('PM_CHAT_CONNECTION_STOPPED', bellKeys.chatConnectionStopped('t', 'chat-1', new Date(0), 'u'))).toEqual({ about: 'chatConnection', id: 'chat-1' });
        expect(about('PM_CHECKLIST_SIGN_OFF_REQUESTED', bellKeys.signOff('t', 'record-1', 'sign-off-1', 'ready', 'u'))).toEqual({ about: 'checklistRecord', id: 'record-1' });
        expect(about('PM_CHECKLIST_SIGN_OFF_REQUESTED', bellKeys.signOff('t', 'record-1', 'sign-off-1', 'needsSigner', 'u'))).toEqual({ about: 'checklistRecord', id: 'record-1' });
        expect(about('PM_CHAT_CHANNEL_REMOVED', bellKeys.chatChannelStopped('t', 'channel-1', new Date(0), 'u'))).toEqual({ about: 'chatConnection', id: 'channel-1' });
        expect(about('PM_WORK_ITEM_COMMENTED', bellKeys.commented('t', 'item-1', 'comment-1', 'u'))).toEqual({ about: 'workItem', id: 'item-1' });
        expect(about('PM_EMAIL_COMMENT_NOT_POSTED', bellKeys.commentNotPosted('t', 'reply-1', 'u'))).toEqual({ about: 'ownReply', id: 'reply-1' });
        // An agent session (6.3b): its id, and a question's number, after the item's.
        for (const type of ['PM_DELEGATE_STARTED', 'PM_DELEGATE_ENDED'] as const) expect(about(type, bellKeys.delegate('t', type, 'item-1', 'session-1', 'u'))).toEqual(item);
        expect(about('PM_DELEGATE_QUESTION', bellKeys.delegate('t', 'PM_DELEGATE_QUESTION', 'item-1', 'session-1:4', 'u'))).toEqual(item);
        // A page's file (A32a).
        expect(about('PM_FILE_QUARANTINED', bellKeys.fileHeldOnPage('t', 'PM_FILE_QUARANTINED', 'page-1', 'file-1', 'u'))).toEqual({ about: 'page', id: 'page-1' });
        expect(about('PM_FILE_UNCHECKED', bellKeys.fileHeldOnPage('t', 'PM_FILE_UNCHECKED', 'page-1', 'file-1', 'u'))).toEqual({ about: 'page', id: 'page-1' });
        // A checklist record's evidence (A32d).
        expect(about('PM_FILE_QUARANTINED', bellKeys.fileHeldOnRecord('t', 'PM_FILE_QUARANTINED', 'rec-1', 'file-1', 'u'))).toEqual({ about: 'checklistRecord', id: 'rec-1' });
        expect(about('PM_FILE_UNCHECKED', bellKeys.fileHeldOnRecord('t', 'PM_FILE_UNCHECKED', 'rec-1', 'file-1', 'u'))).toEqual({ about: 'checklistRecord', id: 'rec-1' });
        // A status report (7.4c), its draft and its filing.
        expect(about('PM_STATUS_REPORT_DRAFTED', bellKeys.statusReportDrafted('t', 'report-1', 'u'))).toEqual({ about: 'statusReport', id: 'report-1' });
        expect(about('PM_STATUS_REPORT_FILED', bellKeys.statusReportFiled('t', 'report-1', 'u'))).toEqual({ about: 'statusReport', id: 'report-1' });
        expect(about('PM_IMPORT_COMPLETED', bellKeys.importEnded('t', 'PM_IMPORT_COMPLETED', 'import-1', 'u', '4'))).toEqual({ about: 'import', id: 'import-1' });
    });

    it("of a rule's notice says itself what it is about, and a key that does not is about nothing", () => {
        const about = (dedupeKey: string) => bellSubject({ type: 'PM_AUTOMATION_NOTICE', dedupeKey });
        expect(about(bellKeys.automationNotice('t', 'workItem', 'item-1', 'run-1', 'u'))).toEqual({ about: 'workItem', id: 'item-1' });
        expect(about(bellKeys.automationNotice('t', 'page', 'page-1', 'run-1', 'u'))).toEqual({ about: 'page', id: 'page-1' });
        expect(about(bellKeys.automationNotice('t', 'ruleWords', 'cycle-1', 'run-1', 'u'))).toEqual({ about: 'ruleWords', id: 'cycle-1' });
        expect(about('t:PM_AUTOMATION_NOTICE:item-1:elsewhere:run-1:u')).toBeNull();
    });

    it('and its link say which records of a project it names (8.4b)', () => {
        const named = (type: string, dedupeKey: string | null, linkUrl: string | null = null) => bellSubjectsNamed({ type, dedupeKey, linkUrl });
        expect(named('PM_WORK_ITEM_ASSIGNED', bellKeys.named('t', 'PM_WORK_ITEM_ASSIGNED', 'item-1', 'u', DAY))).toEqual([{ kind: 'workItem', id: 'item-1' }]);
        expect(named('PM_INTAKE_REQUEST_RECEIVED', bellKeys.intakeReceived('t', 'req-1', 'u'))).toEqual([{ kind: 'intakeRequest', id: 'req-1' }]);
        expect(named('PM_WEBHOOK_HELD', bellKeys.webhookHeld('t', 'hook-1', new Date(0), 'u'))).toEqual([{ kind: 'webhook', id: 'hook-1' }]);
        expect(named('PM_AUTOMATION_RULE_HELD', bellKeys.ruleHeld('t', 'rule-1', 3, 'u'))).toEqual([{ kind: 'rule', id: 'rule-1' }]);
        // Whoever left is named, and what they made is asked; a rule's own words are asked of the run that said them.
        expect(named('PM_AUTOMATION_AUTHOR_LEFT', bellKeys.ruleAuthorLeft('t', 'left-1', 'u'))).toEqual([{ kind: 'rulesOf', id: 'left-1' }]);
        expect(named('PM_AUTOMATION_NOTICE', bellKeys.automationNotice('t', 'ruleWords', 'cycle-1', 'run-1', 'u'))).toEqual([{ kind: 'execution', id: 'run-1' }]);
        // One's own calendar and reply say a key, so the project is the link's.
        const calendar = bellKeys.calendarChange('t', 'event-1', 'u', DAY);
        expect(named('PM_CALENDAR_CHANGE_NOT_APPLIED', calendar, '/t/acme/pm/work-items/SEC-12')).toEqual([{ kind: 'prefix', id: 'SEC' }]);
        expect(named('PM_CALENDAR_CHANGE_NOT_APPLIED', calendar, '/t/acme/pm/projects/SEC?tab=milestones')).toEqual([{ kind: 'prefix', id: 'SEC' }]);
        expect(named('PM_CALENDAR_CHANGE_NOT_APPLIED', calendar, '/t/acme/pm/settings/calendar')).toEqual([]);
        expect(named('PM_EMAIL_COMMENT_NOT_POSTED', bellKeys.commentNotPosted('t', 'reply-1', 'u'), '/t/acme/pm/work-items/SEC-12')).toEqual([{ kind: 'reply', id: 'reply-1' }, { kind: 'prefix', id: 'SEC' }]);
        // Hours and people name no project, and a row with no key names nothing.
        expect(named('PM_TIMESHEET_REMINDER', bellKeys.timesheetReminder('t', DAY, 'u'), '/t/acme/pm/time')).toEqual([]);
        expect(named('PM_WORK_ITEM_ASSIGNED', null, '/t/acme/pm/work-items/SEC-12')).toEqual([]);
    });

    it('says nothing for a row with no key, or of a type the module does not write', () => {
        expect(bellSubject({ type: 'PM_WORK_ITEM_ASSIGNED', dedupeKey: null })).toBeNull();
        expect(bellSubject({ type: 'TASK_ASSIGNED', dedupeKey: 't:TASK_ASSIGNED:task-1:u:day' })).toBeNull();
    });
});
