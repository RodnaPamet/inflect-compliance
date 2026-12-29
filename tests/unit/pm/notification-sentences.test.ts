/**
 * The PM module's bells in words (Islestone module A12b to A12d): each English
 * template is the `en` message of its kind and each phrase its `en` message,
 * Bulgarian words both, and what the module stores reads back in the reader's
 * language through Platform's one reader, `localizedStockNotification`.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { bindDateLocale, dateFormattersFor, setDateLocaleRenderScope } from '@inflect/ui/lib/format-date';

import { moduleInAppNotificationTypes, moduleNotificationTitleKey } from '@/lib/modules/notification-sentences';
import { A_WORK_ITEM, agentForPerson, dateChangePhrase, estimatePhrase, PM_BELLS, SOMEBODY, WATCH_PHRASES, watchPhrase, type PmBellKind, type WatchPhrase } from '@/lib/modules/pm/notification-sentences';
import { localizedStockNotification, recordLabel } from '@/lib/notifications/stock-notifications';
import { fillSentence } from '@/lib/notifications/sentence-template';

const catalogue = (locale: 'en' | 'bg') =>
    JSON.parse(readFileSync(path.join(__dirname, '..', '..', '..', 'messages', `${locale}.json`), 'utf8')) as {
        notificationTitles: { stock: Record<string, string> };
        notificationBodies: { stock: Record<string, string> & { pmDetail: Record<string, string> } };
    };
const EN = catalogue('en');
const BG = catalogue('bg');
const CYRILLIC = /[Ѐ-ӿ]/;

function translator(ns: Record<string, unknown>) {
    return (key: string, values: Record<string, string> = {}): string => {
        const v = key.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], ns);
        if (typeof v !== 'string') throw new Error(`missing message ${key}`);
        return fillSentence(v, values);
    };
}
const read = (m: ReturnType<typeof catalogue>, row: { type: string; title: string; message: string }) => {
    bindDateLocale(m === BG ? 'bg' : 'en');
    return localizedStockNotification(row, translator(m.notificationTitles), translator(m.notificationBodies));
};
// Outside a browser the page's date language is bound to the render: one for this file.
const RENDER = {};
beforeAll(() => setDateLocaleRenderScope(() => RENDER));
afterAll(() => setDateLocaleRenderScope(null));
/** The stored placeholders as a reader sees them: each day as their language writes it. */
const shown = (locale: 'en' | 'bg', params: Record<string, string>) =>
    Object.fromEntries(Object.entries(params).map(([k, v]) => [k, v.replace(/\d{4}-\d{2}-\d{2}/g, (ymd) => dateFormattersFor(locale).formatDate(ymd))]));

const KINDS = Object.keys(PM_BELLS) as PmBellKind[];
const PHRASES = Object.keys(WATCH_PHRASES) as WatchPhrase[];
const LABEL = recordLabel('Fix: the "export"', 'WEB-12');
const watched = (detail: string, label = LABEL) => ({
    type: PM_BELLS.PM_WORK_ITEM_WATCH_UPDATE.type,
    title: PM_BELLS.PM_WORK_ITEM_WATCH_UPDATE.title,
    message: fillSentence(PM_BELLS.PM_WORK_ITEM_WATCH_UPDATE.body, { label, detail }),
});

describe('the catalogues', () => {
    it.each(KINDS)('%s: its template is its en message, and Bulgarian words it', (kind) => {
        expect(EN.notificationTitles.stock[kind]).toBe(PM_BELLS[kind].title);
        expect(EN.notificationBodies.stock[kind]).toBe(PM_BELLS[kind].body);
        expect(BG.notificationTitles.stock[kind]).toMatch(CYRILLIC);
        // A watched item's body is its label and what happened, both slots.
        if (kind !== 'PM_WORK_ITEM_WATCH_UPDATE') expect(BG.notificationBodies.stock[kind]).toMatch(CYRILLIC);
    });

    it('every phrase a watched item may carry, and no other', () => {
        expect(EN.notificationBodies.stock.pmDetail).toEqual(WATCH_PHRASES);
        expect(Object.keys(BG.notificationBodies.stock.pmDetail)).toEqual(PHRASES);
        for (const p of PHRASES) expect(BG.notificationBodies.stock.pmDetail[p]).toMatch(CYRILLIC);
    });
});

describe('what the module stores reads back', () => {
    const PARAMS: Record<Exclude<PmBellKind, 'PM_WORK_ITEM_WATCH_UPDATE'>, Record<string, string>> = {
        PM_WORK_ITEM_ASSIGNED: { label: LABEL },
        PM_WORK_ITEM_WAITING_ON: { label: LABEL },
        PM_WORK_ITEM_DUE_WEEK: { label: LABEL },
        PM_WORK_ITEM_DUE_DAY: { label: LABEL },
        PM_WORK_ITEM_DUE_TODAY: { label: LABEL },
        PM_WORK_ITEM_WAITING_ON_DUE_WEEK: { label: LABEL },
        PM_WORK_ITEM_WAITING_ON_DUE_DAY: { label: LABEL },
        PM_WORK_ITEM_WAITING_ON_DUE_TODAY: { label: LABEL },
        PM_WORK_ITEM_MENTIONED_COMMENT: { who: 'Ада Лъвлейс', label: LABEL },
        PM_WORK_ITEM_MENTIONED_DESCRIPTION: { who: 'Ada', label: LABEL },
        PM_WORK_ITEM_REVIEW_REQUESTED: { who: 'Ада Лъвлейс', label: LABEL, step: 'Legal: "final"' },
        PM_WORK_ITEM_REVIEW_STALLED: { step: 'Legal', label: LABEL },
        PM_WORK_ITEM_REVIEW_DUE_TODAY: { label: LABEL, step: 'Legal: "final"' },
        PM_WORK_ITEM_REVIEW_DUE_NEXT: { label: LABEL, step: 'Legal' },
        PM_WORK_ITEM_REVIEW_DUE_OVERDUE: { label: LABEL, step: 'Legal, step two' },
        PM_WORK_ITEM_REVIEW_RETURNED: { who: 'Ada', label: LABEL, step: 'Legal' },
        PM_WORK_ITEM_REVIEW_COMPLETED: { round: '2', label: LABEL },
        PM_PAGE_MENTIONED: { who: 'Ада Лъвлейс', page: 'Plan: "final"' },
        PM_PAGE_COMMENTED: { who: 'Ада Лъвлейс', page: 'Plan: "final"' },
        PM_PAGE_COMMENT_REPLIED: { who: 'Ada', page: 'Plan' },
        PM_INTAKE_REQUEST_RECEIVED: { project: 'WEB', title: 'Printer: "jammed"' },
        PM_INTAKE_REQUEST_WOKEN: { project: 'WEB', title: 'Printer: "jammed"' },
        PM_TIMESHEET_SUBMITTED: { who: 'Ада Лъвлейс', week: '2026-12-14' },
        PM_TIMESHEET_RETURNED: { who: 'Ada', week: '2026-12-14' },
        PM_TIMESHEET_REOPENED: { who: 'Ada', week: '2026-12-14' },
        PM_TIMESHEET_APPROVED: { who: 'Ada', week: '2026-12-14' },
        PM_TIME_OFF_SET: { who: 'Ада Лъвлейс', days: '2026-12-14, 2026-12-15' },
        PM_TIME_OFF_SET_MANY: { who: 'Ada', count: '5', from: '2026-12-14', to: '2026-12-18' },
        PM_TIME_OFF_REMOVED: { who: 'Ada', days: '2026-12-14' },
        PM_TIME_OFF_REMOVED_MANY: { who: 'Ada', count: '5', from: '2026-12-14', to: '2026-12-18' },
        PM_TIMESHEET_REMINDER: { week: '2026-12-14' },
        PM_CALENDAR_CHANGE_STALE: { label: LABEL },
        PM_CALENDAR_CHANGE_NO_EDIT: { label: LABEL },
        PM_CALENDAR_CHANGE_FIELD_HIDDEN: { label: LABEL },
        PM_CALENDAR_CHANGE_ITEM_CLOSED: { label: LABEL },
        PM_CALENDAR_CHANGE_START_AFTER_DUE: { label: LABEL },
        PM_CALENDAR_CHANGE_PROJECT_ARCHIVED: { label: LABEL },
        PM_CALENDAR_CHANGE_MILESTONE: { label: LABEL },
        PM_FILE_QUARANTINED: { label: LABEL },
        PM_FILE_QUARANTINED_OWNERS: { label: LABEL },
        PM_FILE_UNCHECKED: { label: LABEL },
        PM_FILE_UNCHECKED_OWNERS: { label: LABEL },
        PM_CHECKLIST_SIGN_OFF_REQUESTED: { section: 'Doors "A"', record: '"Monday" (Opening, Депо "Изток")' },
        PM_CHECKLIST_SIGN_OFF_NEEDS_SIGNER: { section: 'Doors', record: 'Opening (Depot)' },
        PM_CHECKLIST_RECORD_COMPLETED: { record: '"Monday: 1 passed" (Opening, Депо "Изток")', passed: '12', failed: '1', notApplicable: '0', opened: '1' },
        PM_AUTOMATION_NOTICE: { rule: 'Tell: "Legal"', words: `${LABEL}: ready, "at last"` },
        PM_AUTOMATION_RULE_HELD_FAILURES: { rule: 'Tell: "Legal"' },
        PM_AUTOMATION_RULE_HELD_PROJECT: { rule: 'Tell Legal' },
        PM_AUTOMATION_RULE_HELD_SETTING: { rule: 'Tell Legal' },
        PM_AUTOMATION_RULE_HELD_ASKER: { rule: 'Tell: "Legal"' },
        PM_AUTOMATION_RULE_HELD_SEAT: { rule: 'Tell: "Legal"' },
        PM_AUTOMATION_LIMIT_RULE: { rule: 'Tell Legal' },
        PM_AUTOMATION_LIMIT_WORKSPACE: {},
        PM_AUTOMATION_AGENT_LIMIT_RULE: { rule: 'Tell: "Legal"', limit: '20' },
        PM_AUTOMATION_AGENT_LIMIT_WORKSPACE: { limit: '60' },
        PM_AUTOMATION_AUTHOR_LEFT: { rules: '"Tell Legal", "Cut and paste"' },
        PM_AUTOMATION_AUTHOR_LEFT_MORE: { rules: '"One", "Two", "Three"', count: '4' },
        PM_WEBHOOK_HELD_FAILURES: { webhook: 'Billing (new): "main"', host: 'hooks.example.com' },
        PM_WEBHOOK_HELD_PROJECT: { webhook: 'Billing', host: 'hooks.example.com:8443' },
        PM_WEBHOOK_HELD_URL: { webhook: 'Billing', host: 'hooks.example.com' },
        PM_CHAT_CONNECTION_STOPPED: { slack: 'Acme "Build" Ltd' },
        PM_CHAT_CHANNEL_REMOVED: {},
        PM_CHAT_CHANNEL_REMOVED_GONE: {},
        PM_CHAT_CHANNEL_REMOVED_ARCHIVED: {},
        PM_CHAT_CHANNEL_REMOVED_SHARED: {},
        PM_FILE_QUARANTINED_PAGE: {},
        PM_FILE_QUARANTINED_PAGE_OWNERS: {},
        PM_FILE_UNCHECKED_PAGE: {},
        PM_FILE_UNCHECKED_PAGE_OWNERS: {},
        PM_FILE_QUARANTINED_RECORD: {},
        PM_FILE_QUARANTINED_RECORD_OWNERS: {},
        PM_FILE_UNCHECKED_RECORD: {},
        PM_FILE_UNCHECKED_RECORD_OWNERS: {},
        PM_IMPORT_COMPLETED: { created: '5', updated: '0', refused: '2' },
        PM_IMPORT_FAILED: { code: 'IMPORTER_GONE' },
        // A report's name that says "was filed" itself, and a project named like a period.
        PM_STATUS_REPORT_DRAFTED: { report: 'Седмичен: "отчет"', project: 'Платформа (нова)', from: '2026-12-14', to: '2026-12-20' },
        PM_STATUS_REPORT_FILED: { report: 'What was filed: "all"', project: 'Q4 for Sales', from: '2026-12-14', to: '2026-12-20' },
        PM_STATUS_REPORT_CORRECTED: { report: 'Weekly', project: 'Platform', from: '2026-12-14', to: '2026-12-20', date: '2026-12-21' },
        PM_WORK_ITEM_COMMENTED: { who: 'Ада Лъвлейс', label: LABEL },
        PM_EMAIL_COMMENT_NOT_POSTED_UNVERIFIED: { label: LABEL },
        PM_EMAIL_COMMENT_NOT_POSTED_NOT_ALLOWED: { label: LABEL },
        PM_EMAIL_COMMENT_NOT_POSTED_ITEM_UNAVAILABLE: { label: LABEL },
        PM_EMAIL_COMMENT_NOT_POSTED_NO_CONTENT: { label: LABEL },
        // A rule's name that says "handed" itself.
        PM_DELEGATE_STARTED_RULE: { rule: 'Handed: "north"', label: LABEL, agent: 'Helper: "north"' },
        PM_DELEGATE_STARTED_RULE_UNNAMED: { rule: 'Късни елементи', label: LABEL },
        PM_DELEGATE_STARTED: { who: 'Ада Лъвлейс', label: LABEL, agent: 'Helper: "north"' },
        PM_DELEGATE_STARTED_UNNAMED: { who: 'Ada', label: LABEL },
        PM_DELEGATE_QUESTION: { agent: 'Помощник 2.0', label: LABEL },
        PM_DELEGATE_QUESTION_UNNAMED: { label: LABEL },
        PM_DELEGATE_HELD: { agent: 'Helper on call', label: recordLabel('Turn the lights on', 'WEB-13') },
        PM_DELEGATE_HELD_UNNAMED: { label: LABEL },
        PM_DELEGATE_ENDED_FINISHED: { agent: 'Helper on call', label: LABEL },
        PM_DELEGATE_ENDED_FINISHED_UNNAMED: { label: LABEL },
        PM_DELEGATE_ENDED_FAILED: { agent: 'Helper', label: LABEL },
        PM_DELEGATE_ENDED_FAILED_UNNAMED: { label: LABEL },
        PM_DELEGATE_ENDED_SILENT: { agent: 'Helper', label: LABEL },
        PM_DELEGATE_ENDED_SILENT_UNNAMED: { label: LABEL },
        PM_DELEGATE_ENDED_STOPPED: { agent: 'Helper', label: LABEL },
        PM_DELEGATE_ENDED_STOPPED_UNNAMED: { label: LABEL },
        PM_DELEGATE_ENDED_STARTER: { agent: 'Helper', label: LABEL },
        PM_DELEGATE_ENDED_STARTER_UNNAMED: { label: LABEL },
        PM_DELEGATE_ENDED_ASKER: { agent: 'Helper', label: LABEL },
        PM_DELEGATE_ENDED_ASKER_UNNAMED: { label: LABEL },
        PM_DELEGATE_ENDED_PROPOSALS: { agent: 'Helper: "north"', label: LABEL, count: '12' },
        PM_DELEGATE_ENDED_PROPOSALS_UNNAMED: { label: LABEL, count: '1' },
        // A title that says "on" itself, and a name that does.
        PM_DELEGATE_ENDED_PERSON: { who: 'Ада Лъвлейс', agent: 'Helper on call', label: recordLabel('Turn the lights on', 'WEB-13') },
        PM_DELEGATE_ENDED_PERSON_UNNAMED: { who: 'Ada', label: recordLabel('Turn on the lights', 'WEB-13') },
    };

    it.each(Object.entries(PARAMS))('%s', (kind, params) => {
        const s = PM_BELLS[kind as PmBellKind];
        const row = { type: s.type, title: s.title, message: fillSentence(s.body, params) };
        expect(read(EN, row)).toEqual({ title: row.title, message: fillSentence(s.body, shown('en', params)) });
        expect(read(BG, row)).toEqual({
            title: BG.notificationTitles.stock[kind],
            message: fillSentence(BG.notificationBodies.stock[kind]!, shown('bg', params)),
        });
    });

    it.each(PHRASES)('a watched item, "%s"', (phrase) => {
        const params = { from: 'To do', to: 'In: review', date: '2026-12-31', name: 'Phase 1: launch, part 2', points: '5', hours: '2', minutes: '30' };
        const row = watched(watchPhrase(phrase, params));
        expect(read(EN, row)).toEqual({ title: row.title, message: watched(watchPhrase(phrase, shown('en', params))).message });
        expect(read(BG, row)).toEqual({
            title: BG.notificationTitles.stock.PM_WORK_ITEM_WATCH_UPDATE,
            message: `${LABEL}: ${fillSentence(BG.notificationBodies.stock.pmDetail[phrase]!, shown('bg', params))}`,
        });
    });

    it('both dates of one edit, in one bell', () => {
        const detail = dateChangePhrase({ dueDate: '2026-12-31', startDate: null })!;
        expect(detail).toBe('due date 2026-12-31, start date cleared');
        const d = BG.notificationBodies.stock.pmDetail;
        expect(read(BG, watched(detail))?.message).toBe(`${LABEL}: ${fillSentence(d.dueDate!, shown('bg', { date: '2026-12-31' }))}, ${d.startDateCleared}`);
        expect(dateChangePhrase({})).toBeNull();
        expect(dateChangePhrase({ startDate: undefined, dueDate: undefined })).toBeNull();
    });

    it.each([
        ['POINTS', null, 'estimate cleared', 'оценката е премахната'],
        ['POINTS', 0, 'estimate 0 points', 'оценка 0 точки'],
        ['POINTS', 1, 'estimate 1 point', 'оценка 1 точка'],
        ['POINTS', 100, 'estimate 100 points', 'оценка 100 точки'],
        ['HOURS', 0, 'estimate 0m', 'оценка 0 мин'],
        ['HOURS', 45, 'estimate 45m', 'оценка 45 мин'],
        ['HOURS', 120, 'estimate 2h', 'оценка 2 ч'],
        ['HOURS', 150, 'estimate 2h 30m', 'оценка 2 ч 30 мин'],
    ] as const)('a new estimate in %s, %s', (unit, value, en, bg) => {
        expect(estimatePhrase(unit, value)).toBe(en);
        expect(read(EN, watched(en))?.message).toBe(`${LABEL}: ${en}`);
        expect(read(BG, watched(en))?.message).toBe(`${LABEL}: ${bg}`);
    });

    it('an item a bell may no longer name is "a work item" in the reader’s language (A38a)', () => {
        const s = PM_BELLS.PM_EMAIL_COMMENT_NOT_POSTED_ITEM_UNAVAILABLE;
        const row = { type: s.type, title: s.title, message: fillSentence(s.body, { label: A_WORK_ITEM }) };
        expect(EN.notificationBodies.stock.pmAWorkItem).toBe(A_WORK_ITEM);
        expect(read(EN, row)?.message).toBe(row.message);
        expect(read(BG, row)?.message).toBe('Отговорът ви по имейл за работен елемент не можа да бъде публикуван. Елементът е изтрит или проектът му е архивиран.');
    });

    it('a mention by a person with no name says so in the reader’s language', () => {
        const s = PM_BELLS.PM_WORK_ITEM_MENTIONED_COMMENT;
        const row = { type: s.type, title: s.title, message: fillSentence(s.body, { who: SOMEBODY, label: LABEL }) };
        expect(EN.notificationBodies.stock.pmSomebody).toBe(SOMEBODY);
        expect(read(EN, row)?.message).toBe(row.message);
        expect(read(BG, row)?.message).toBe(fillSentence(BG.notificationBodies.stock.PM_WORK_ITEM_MENTIONED_COMMENT!, { who: BG.notificationBodies.stock.pmSomebody!, label: LABEL }));
        expect(BG.notificationBodies.stock.pmSomebody).toMatch(CYRILLIC);
    });

    it('what an agent did for somebody names both, and an agent without a name is one in the reader’s language (6.3e)', () => {
        const s = PM_BELLS.PM_WORK_ITEM_COMMENTED;
        const said = (m: ReturnType<typeof catalogue>, who: string) => read(m, { type: s.type, title: s.title, message: fillSentence(s.body, { who, label: LABEL }) })?.message;
        const worded = (m: ReturnType<typeof catalogue>, who: string) => fillSentence(m.notificationBodies.stock.PM_WORK_ITEM_COMMENTED!, { who, label: LABEL });
        expect(said(BG, agentForPerson('Helper', 'Ада'))).toBe(worded(BG, 'Helper (Ада)'));
        expect(said(EN, agentForPerson(null, 'Ada'))).toBe(worded(EN, 'An agent (Ada)'));
        expect(said(BG, agentForPerson(null, 'Ада'))).toBe(worded(BG, 'Агент (Ада)'));
        expect(said(BG, agentForPerson(null, null))).toBe(worded(BG, 'Агент'));
        // A person's own name is never taken for it.
        expect(said(BG, 'An agent of Acme')).toBe(worded(BG, 'An agent of Acme'));
    });

    it('a day is written as the reader writes a date, and a title that is one is left alone', () => {
        const row = watched(dateChangePhrase({ dueDate: '2026-12-24' })!, '2026-12-24');
        expect(read(EN, row)?.message).toBe('2026-12-24: due date 24 Dec 2026');
        expect(read(BG, row)?.message).toBe('2026-12-24: срок 24 дек 2026');
    });

    it('a phrase the module did not write is shown as stored', () => {
        expect(read(BG, watched('due date tomorrow'))).toBeUndefined();
        expect(read(BG, watched('something else'))).toBeUndefined();
        expect(read(BG, { ...watched('new comment'), title: 'Another title' })).toBeUndefined();
        expect(read(BG, { type: 'PM_WORK_ITEM_ASSIGNED', title: 'You were assigned a work item', message: 'By hand.' })).toBeUndefined();
    });
});

describe('what a workspace may switch off', () => {
    it('the held modules’ bells, each once, under a title it can word', () => {
        const types = moduleInAppNotificationTypes(['PM'], () => true);
        expect(types.map((t) => t.type)).toEqual([...new Set(KINDS.map((k) => PM_BELLS[k].type))]);
        // Six sentences share the due reminder's one switch, so it goes by its own name.
        expect(types.find((t) => t.type === 'PM_WORK_ITEM_DUE')?.title).toBe('Work item due');
        expect(EN.notificationTitles.stock.PM_WORK_ITEM_DUE).toBe('Work item due');
        for (const t of types) expect(BG.notificationTitles.stock[moduleNotificationTitleKey(t.type, t.title)!.replace('stock.', '')]).toMatch(CYRILLIC);
    });

    it('no type whose writer the deployment keeps shut, so no mute list holds a value the release before cannot read (7.4c)', () => {
        const all = moduleInAppNotificationTypes(['PM'], () => true).map((t) => t.type);
        const closed = moduleInAppNotificationTypes(['PM'], (name) => name !== 'PM_STATUS_REPORT_SENDING').map((t) => t.type);
        expect(all.filter((t) => !closed.includes(t))).toEqual(['PM_STATUS_REPORT_DRAFTED', 'PM_STATUS_REPORT_FILED']);
    });

    it('nothing for a workspace that holds no module, and no key for a type that is no module’s', () => {
        expect(moduleInAppNotificationTypes([], () => true)).toEqual([]);
        expect(moduleInAppNotificationTypes(['CRM', 'ERP'], () => true)).toEqual([]);
        expect(moduleNotificationTitleKey('TASK_ASSIGNED', 'You were assigned a task')).toBeNull();
    });
});
