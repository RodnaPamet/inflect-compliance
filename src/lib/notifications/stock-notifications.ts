/**
 * The product's stock notification sentences — the English an emitter STORES,
 * and how the bell and the `/notifications` page word it back in the reader's
 * language (#5929). The agentic notifications have their own pair of modules
 * (`./agentic-titles`, `./agentic-bodies`); this one holds every other
 * notification the product writes from a fixed template: assignment, review
 * request, task due, watched-task activity, the NIS2 gap-assessment
 * assignment, evidence review, vendor review and posture alerts, incident
 * reporting deadlines, an automation SLA breach, a SCIM AI-admin
 * deactivation, keys and links that stopped with a SCIM deactivation, a
 * framework update, an accepted A2A invitation, a comment
 * or reply on a control, evidence, a finding or an audit checklist item, an
 * evidence request's events, the end of an import of client data (Infleqt
 * Audit 6c), a module's commercial term (P12.2c), and a module's month of
 * AI that is nearly used up (Islestone 8.1c).
 *
 * A row is written once, at emit time, for a recipient whose language the
 * server does not know (the UI locale is a per-browser cookie), so it carries
 * English. Each title and body here is a TEMPLATE with `{placeholders}`; the
 * emitter fills both through `stockNotificationTitle` / `stockNotificationText`,
 * and the reader recognises the row's KIND by its type, its title and its body
 * together, reads the placeholders back out, and renders the kind's catalogue
 * messages (`notificationTitles.stock.<KIND>`, `notificationBodies.stock.<KIND>`)
 * with them. So there is no new column and no migration, and rows written
 * before this module existed render translated too: the emitters have always
 * written these same bytes.
 *
 * Each English template is ALSO the `en` catalogue message for its kind
 * (`tests/unit/stock-notifications.test.ts` holds them equal), which is what
 * gives the mobile audit's leak detector a template to catch the English when
 * a page shows it as stored.
 *
 * A placeholder is either data (a record's key and title, a vendor's name, a
 * date — shown as written) or a phrase this module wrote (a question count, a
 * respondent group, a watched-task change, an incident report's name), which
 * is translated. A row that is no kind's, or whose phrase this module did not
 * write, is shown exactly as stored; a kind whose body may be a person's own
 * text (`freeBody`: a reviewer's comment, a rule's configured message) has its
 * title worded and that body shown as written. Nothing is rewritten.
 *
 * Client-safe on purpose — no server imports — since the bell and the
 * notifications page read it, and the emitters write through it. The bell
 * loads it on demand: it is on every page, and these templates do not belong
 * in every route's First Load JS.
 *
 * A module's sentences are its own (`src/lib/modules/<m>/notification-sentences`),
 * asked through the one registry when a row's type is a module's, so this file
 * names no module's type.
 */
import { moduleNotificationSentences } from '@/lib/modules/notification-sentences';

import { fillSentence, parseSentence, type StockTranslator } from './sentence-template';

export { parseSentence as parseStockTemplate, type StockTranslator } from './sentence-template';

interface StockSentence {
    /** The row's `NotificationType`. */
    readonly type: string;
    readonly title: string;
    readonly body: string;
    /** The body may instead be a person's own text, shown as written. */
    readonly freeBody?: true;
}

const sentences = <K extends string>(m: Record<K, StockSentence>): Readonly<Record<K, StockSentence>> => m;

/** `{label} is now yours.` — the assignment body, for every assignable record. */
const NOW_YOURS = '{label} is now yours.';
const FRAMEWORK_UPDATED = '{framework} updated to v{version}';

export const STOCK_NOTIFICATIONS = sentences({
    TASK_ASSIGNED: { type: 'TASK_ASSIGNED', title: 'You were assigned a task', body: NOW_YOURS },
    CONTROL_ASSIGNED: { type: 'CONTROL_ASSIGNED', title: 'You were assigned a control', body: NOW_YOURS },
    RISK_ASSIGNED: { type: 'RISK_ASSIGNED', title: 'You were assigned a risk', body: NOW_YOURS },
    ASSET_ASSIGNED: { type: 'ASSET_ASSIGNED', title: 'You were assigned an asset', body: NOW_YOURS },
    TASK_REVIEW_REQUESTED: {
        type: 'TASK_REVIEW_REQUESTED',
        title: 'A task is awaiting your review',
        // Says WHY it is theirs: the sign-off gate refuses everyone else.
        body: '{label} is ready for your sign-off — only you can complete it.',
    },
    TASK_DUE_WEEK: { type: 'TASK_DUE', title: 'Task due in one week', body: '{label} is due in one week.' },
    TASK_DUE_DAY: { type: 'TASK_DUE', title: 'Task due tomorrow', body: '{label} is due tomorrow.' },
    TASK_DUE_TODAY: { type: 'TASK_DUE', title: 'Task due today', body: '{label} is due today.' },
    TASK_WATCH_UPDATE: { type: 'TASK_WATCH_UPDATE', title: 'Watched task updated', body: '{label}: {detail}' },
    NIS2_GAP_ASSIGNED: {
        type: 'GENERAL',
        title: 'NIS2 gap assessment assigned',
        body: 'You have {count} to answer in the NIS2 gap assessment, for {group}.',
    },
    EVIDENCE_APPROVED: {
        type: 'EVIDENCE_APPROVED',
        title: 'Evidence approved: {title}',
        body: 'Your evidence "{title}" has been approved.',
        freeBody: true,
    },
    EVIDENCE_REJECTED: {
        type: 'EVIDENCE_REJECTED',
        title: 'Evidence rejected: {title}',
        body: 'Your evidence "{title}" has been rejected.',
        freeBody: true,
    },
    VENDOR_REVIEW_PAST_DUE: {
        type: 'VENDOR_REVIEW_DUE',
        title: 'Vendor review due: {name}',
        body: 'Vendor "{name}" is past its scheduled review date. Re-assess the vendor or extend the review date.',
    },
    VENDOR_BREACH: {
        type: 'VENDOR_POSTURE_ALERT',
        title: 'Vendor breach: {name}',
        body: 'Vendor domain {domain} appeared in a breach ({date})',
        freeBody: true,
    },
    VENDOR_ATTESTATION_EXPIRED: {
        type: 'VENDOR_POSTURE_ALERT',
        title: 'Vendor attestation expired: {name}',
        body: '{attestation} expired (period ended {date}) — assessment is stale',
        freeBody: true,
    },
    INCIDENT_DEADLINE_DUE: {
        type: 'INCIDENT_DEADLINE_DUE',
        title: 'Deadline approaching: {report} for {reference}',
        body: 'The NIS2 Article 23 {reportLower} for incident {reference} is approaching. Prepare to file.',
    },
    INCIDENT_DEADLINE_OVERDUE: {
        type: 'INCIDENT_DEADLINE_OVERDUE',
        title: 'OVERDUE: {report} for {reference}',
        body: 'The NIS2 Article 23 {reportLower} for incident {reference} has passed without a filed report. File it now.',
    },
    AUTOMATION_SLA_BREACH: {
        type: 'GENERAL',
        title: 'Automation SLA breached',
        body: "An automation rule's {minutes}m SLA window was breached.",
        freeBody: true,
    },
    SCIM_AI_ADMIN_DEACTIVATED: {
        type: 'GENERAL',
        title: 'An AI admin was deactivated by your directory',
        body:
            '{who} was deactivated in this workspace by your identity provider (SCIM). ' +
            'They held the AI admin role. Review the agents they own on the agent register.',
    },
    SCIM_KEYS_AND_LINKS_STOPPED: {
        type: 'GENERAL',
        title: 'Your directory ended a membership, and keys or links stopped',
        body:
            '{who} was deactivated in this workspace by your identity provider (SCIM). ' +
            'Keys and links they had made that stopped for good: {number}. If a system still uses one of the keys, create a new one for it.',
    },
    // Nothing of the client's: the bell is also read over a shoulder.
    CLIENT_DATA_IMPORTED: { type: 'GENERAL', title: 'Client data imported', body: 'An import you started is complete. Open it to see its rows and totals.' },
    CLIENT_DATA_REFUSED: { type: 'GENERAL', title: 'Client data refused', body: 'An import you started was refused and nothing of the file was imported. Open it to see why.' },
    CLIENT_DATA_NOT_FINISHED: { type: 'GENERAL', title: 'Client data import not finished', body: 'An import you started could not be finished and nothing of the file was imported. Open it to see why.' },
    CLIENT_DATA_STOPPED: { type: 'GENERAL', title: 'Client data import stopped', body: 'An import you started was stopped by a colleague and nothing of the file was imported. Open it to see who stopped it.' },
    FRAMEWORK_UPDATED: { type: 'GENERAL', title: FRAMEWORK_UPDATED, body: '{added} new requirement(s) affect you.' },
    FRAMEWORK_UPDATED_REVIEW: {
        type: 'GENERAL',
        title: FRAMEWORK_UPDATED,
        body: '{added} new requirement(s) affect you, {flagged} control(s) need re-review.',
    },
    // A comment on a control, evidence, a finding or a checklist item (#6037).
    // Never the comment's text: it is encrypted at rest and a notification row
    // is not. The label is the item's name as the record holds it.
    COMMENT_ADDED: { type: 'COMMENT_ADDED', title: 'New comment', body: '{label}: new comment' },
    COMMENT_REPLY: { type: 'COMMENT_ADDED', title: 'New reply', body: '{label}: new reply' },
    // An evidence request a person is named on (#6038). The label is the
    // request's number and title (`R-3 "Leaver list"`); never its description
    // or a response note, which are encrypted at rest.
    EVIDENCE_REQUEST_OPENED: { type: 'EVIDENCE_REQUEST_UPDATE', title: 'Evidence requested', body: '{label} was opened for you.' },
    EVIDENCE_REQUEST_SUBMITTED: { type: 'EVIDENCE_REQUEST_UPDATE', title: 'Evidence submitted', body: '{label} was submitted for your review.' },
    EVIDENCE_REQUEST_RETURNED: { type: 'EVIDENCE_REQUEST_UPDATE', title: 'Evidence request returned', body: '{label} was returned to you for more.' },
    EVIDENCE_REQUEST_ACCEPTED: { type: 'EVIDENCE_REQUEST_UPDATE', title: 'Evidence accepted', body: '{label} was accepted.' },
    EVIDENCE_REQUEST_REOPENED: { type: 'EVIDENCE_REQUEST_UPDATE', title: 'Evidence request reopened', body: '{label} was reopened and returned to you.' },
    EVIDENCE_REQUEST_CANCELLED: { type: 'EVIDENCE_REQUEST_UPDATE', title: 'Evidence request cancelled', body: '{label} was cancelled.' },
    EVIDENCE_REQUEST_RECALLED: { type: 'EVIDENCE_REQUEST_UPDATE', title: 'Evidence request recalled', body: '{label} was taken back by the client to add more.' },
    EVIDENCE_REQUEST_COLLEAGUES_ADDED: { type: 'EVIDENCE_REQUEST_UPDATE', title: 'Client added colleagues', body: 'The client added people to answer {label}.' },
    // A release date that could not be kept (Infleqt Audit 4Uj): to the
    // requesters and whoever scheduled it.
    EVIDENCE_REQUEST_RELEASE_FAILED: { type: 'EVIDENCE_REQUEST_UPDATE', title: 'Evidence request not released', body: '{label} was not released on its date. Open it to see why.' },
    // The same outside an audit firm, where the request shows no release date
    // and so no reason (4UH, decision 168): what to do instead.
    EVIDENCE_REQUEST_RELEASE_FAILED_NO_REASON: { type: 'EVIDENCE_REQUEST_UPDATE', title: 'Evidence request not released', body: '{label} was due to be sent on its date and was not. Check who is asked and that its audit is open, then send it yourself.' },
    EVIDENCE_REQUEST_DUE_WEEK: { type: 'EVIDENCE_REQUEST_UPDATE', title: 'Evidence request due in one week', body: '{label} is due in one week.' },
    EVIDENCE_REQUEST_DUE_DAY: { type: 'EVIDENCE_REQUEST_UPDATE', title: 'Evidence request due tomorrow', body: '{label} is due tomorrow.' },
    EVIDENCE_REQUEST_DUE_TODAY: { type: 'EVIDENCE_REQUEST_UPDATE', title: 'Evidence request due today', body: '{label} is due today.' },
    A2A_INVITATION_ACCEPTED: {
        type: 'GENERAL',
        title: '{name} accepted your A2A invitation',
        body: 'Read its agent card and approve it to start exchanging tasks. Nothing is exchanged until you do.',
    },
    // A module's commercial term, told to a workspace's owners and admins by
    // the daily lifecycle job (Inflect Business P12.2c). `{module}` is the
    // module's name (`MODULE_NAMES`), `{date}` a calendar day (YYYY-MM-DD, UTC).
    // The two read-only kinds share a title; the body tells them apart.
    MODULE_TRIAL_ENDING: {
        type: 'GENERAL',
        title: '{module} trial ends soon',
        body: 'The {module} trial ends on {date}. Activate a plan to keep using it.',
    },
    MODULE_TRIAL_GRACE: {
        type: 'GENERAL',
        title: '{module} trial has ended',
        body: 'The {module} trial has ended. Full use continues until {date}; after that it can only be read.',
    },
    MODULE_PAYMENT_GRACE: {
        type: 'GENERAL',
        title: '{module} payment failed',
        body: 'A payment for {module} did not go through. Full use continues until {date}; after that it can only be read.',
    },
    MODULE_READ_ONLY: {
        type: 'GENERAL',
        title: '{module} is read-only',
        body: '{module} can be read but not changed until its plan is paid. Unpaid, it ends on {date}.',
    },
    MODULE_READ_ONLY_UNTIL_PAID: {
        type: 'GENERAL',
        title: '{module} is read-only',
        body: '{module} can be read but not changed until its payment is settled.',
    },
    MODULE_SUSPENDED: {
        type: 'GENERAL',
        title: '{module} is suspended',
        body: '{module} was suspended and can be read but not changed. Contact support to restore it.',
    },
    MODULE_ENDED: {
        type: 'GENERAL',
        title: '{module} has ended',
        body: '{module} is no longer available in this workspace. An owner can export its records until {date}.',
    },
    MODULE_EXPORT_CLOSING: {
        type: 'GENERAL',
        title: '{module} export closes soon',
        body: 'An owner can export the {module} records until {date}. After that the export closes.',
    },
    // What a module's plan includes of AI, told to those who look after the module once
    // a month (Islestone module 8.1c). `{date}` is the first day of the next month.
    MODULE_AI_NEAR_LIMIT: {
        type: 'GENERAL',
        title: 'Most of the AI for {module} is used',
        body: '{module} has used 80 percent or more of the AI that the plan includes this month. Once it is used up, no new agent run, draft or suggestion starts until {date}. Everything else goes on.',
    },
    // The company papers list (Inflect Business P38). `{date}` is the day the
    // paper was due (YYYY-MM-DD). `{number}` counts papers, never one a bell.
    COMPANY_PAPER_OVERDUE: {
        type: 'GENERAL',
        title: 'A company paper is overdue',
        body: '{label} was due on {date} and is not done.',
    },
    COMPANY_PAPERS_NOT_WATCHED: {
        type: 'GENERAL',
        title: 'Company papers nothing reminds you of',
        body: 'This many company papers have no open task or no date: {number}.',
    },
    COMPANY_PAPERS_YOURS: {
        type: 'GENERAL',
        title: 'Company papers are now yours',
        body: 'You now look after this many company papers: {number}.',
    },
    // A skill of a module that people here mostly refused (H7), told to owners and admins.
    MODULE_SKILL_PAUSED: {
        type: 'GENERAL',
        title: 'One kind of AI proposal in {module} is paused',
        body: 'People here refused most of what one AI skill of {module} proposed, so it proposes nothing new for now. What already waits can still be decided. Admin, AI features shows which skill it is, and you can let it propose again there.',
    },
});

export type StockNotificationKind = keyof typeof STOCK_NOTIFICATIONS;

const KINDS = Object.keys(STOCK_NOTIFICATIONS) as StockNotificationKind[];

/** A kind's English title: what the emitter stores. */
export const stockNotificationTitle = (kind: StockNotificationKind, params: Readonly<Record<string, string | number>> = {}) =>
    fillSentence(STOCK_NOTIFICATIONS[kind].title, params);

/** A kind's English body: what the emitter stores. */
export const stockNotificationText = (kind: StockNotificationKind, params: Readonly<Record<string, string | number>> = {}) =>
    fillSentence(STOCK_NOTIFICATIONS[kind].body, params);

/** A record as a body names it: `T-12 "Rotate keys"`, or `"Rotate keys"` with no key. */
export function recordLabel(title: string, key?: string | null): string {
    return key ? `${key} "${title}"` : `"${title}"`;
}

// ─── The phrases that fill the slots ────────────────────────────────

/** NIS2 respondent groups, as the assignment names them. */
export const NIS2_GROUP = {
    CEO: 'leadership',
    IT: 'IT',
    HR: 'HR',
    PROCUREMENT: 'procurement',
    ANYONE: 'anyone in the organisation',
} as const;

/** How many questions an NIS2 assignment holds. */
export const nis2QuestionCount = (n: number): string => (n === 1 ? '1 question' : `${n} questions`);

/** What happened to a watched task, for the changes a watcher's bell names in words. */
export const WATCH_DETAIL = {
    commented: 'new comment added',
    reassigned: 'reassigned',
    unassigned: 'unassigned',
    reviewerReassigned: 'reviewer reassigned',
    reviewerCleared: 'reviewer cleared',
} as const;

/** A watched task's status change: `status changed OPEN → IN_PROGRESS`. */
export const watchStatusDetail = (from: string, to: string): string => `status changed ${from} → ${to}`;

/** What a due-date change names when there is no date on one side. */
export const NO_DUE_DATE = 'no due date';

/** A watched task's due-date change, `YYYY-MM-DD` either side: `due 2026-11-01 → 2026-12-01`. */
export const watchDueDetail = (from: string | null, to: string | null): string =>
    `due ${from ?? NO_DUE_DATE} → ${to ?? NO_DUE_DATE}`;

/** Several changes to one watched task, in one body. */
export const WATCH_DETAIL_SEPARATOR = ', ';

/** Task statuses a status-change body may name (`TaskStatus`). */
const TASK_STATUSES = ['OPEN', 'TRIAGED', 'IN_PROGRESS', 'IN_REVIEW', 'BLOCKED', 'RESOLVED', 'CLOSED', 'CANCELED'];

/** The NIS2 Article 23 reports an incident deadline names (`IncidentNotificationKind`). */
export const INCIDENT_REPORT = {
    EARLY_WARNING_24H: '24-hour early warning',
    DETAILED_72H: '72-hour detailed report',
    FINAL_1MONTH: '1-month final report',
} as const;

/** Who a SCIM deactivation names when the person has neither a name nor an e-mail. */
export const SOMEBODY = 'A member';

/** What an expired attestation is called when its report type is not recorded. */
export const ATTESTATION = 'Attestation';

// ─── Reading a stored row back ──────────────────────────────────────

const keyOf = (map: Readonly<Record<string, string>>, value: string): string | undefined =>
    Object.keys(map).find((k) => map[k] === value);

/** A placeholder in the reader's language, or null when this module wrote it and cannot read it back. */
function slotText(name: string, value: string, t: StockTranslator): string | null {
    let key: string | undefined;
    switch (name) {
        case 'count': {
            const m = /^(\d+) questions?$/.exec(value);
            return m && value === nis2QuestionCount(Number(m[1]))
                ? t(`stock.count.${m[1] === '1' ? 'one' : 'other'}`, { n: m[1] })
                : null;
        }
        case 'group':
            key = keyOf(NIS2_GROUP, value);
            return key ? t(`stock.group.${key}`) : null;
        case 'detail': {
            const parts = value.split(WATCH_DETAIL_SEPARATOR).map((part) => changeText(part, t));
            return parts.includes(null) ? null : parts.join(WATCH_DETAIL_SEPARATOR);
        }
        case 'report':
        case 'reportLower':
            key = Object.keys(INCIDENT_REPORT).find((k) => {
                const words: string = INCIDENT_REPORT[k as keyof typeof INCIDENT_REPORT];
                return (name === 'report' ? words : words.toLowerCase()) === value;
            });
            return key ? t(`stock.report.${key}`) : null;
        case 'who':
            return value === SOMEBODY ? t('stock.somebody') : value;
        case 'attestation':
            return value === ATTESTATION ? t('stock.attestation') : value;
        default:
            return value; // A name, a key, a date or a count, as the record holds it.
    }
}

/** One change to a watched task in the reader's language, or null when this module did not write it. */
function changeText(value: string, t: StockTranslator): string | null {
    const key = keyOf(WATCH_DETAIL, value);
    if (key) return t(`stock.detail.${key}`);
    let m = /^status changed (\w+) → (\w+)$/.exec(value);
    if (m) {
        return TASK_STATUSES.includes(m[1]) && TASK_STATUSES.includes(m[2])
            ? t('stock.detail.status', { from: t(`stock.status.${m[1]}`), to: t(`stock.status.${m[2]}`) })
            : null;
    }
    const day = (v: string) => (v === NO_DUE_DATE ? t('stock.detail.noDueDate') : v);
    m = /^due (\d{4}-\d{2}-\d{2}|no due date) → (\d{4}-\d{2}-\d{2}|no due date)$/.exec(value);
    return m ? t('stock.detail.due', { from: day(m[1]), to: day(m[2]) }) : null;
}

function render(
    template: string,
    text: string,
    key: string,
    t: StockTranslator,
    slots: StockTranslator,
): string | undefined {
    const params = parseSentence(template, text);
    if (!params) return undefined;
    const values: Record<string, string> = {};
    for (const [name, value] of Object.entries(params)) {
        const shown = slotText(name, value, slots);
        if (shown === null) return undefined;
        values[name] = shown;
    }
    return t(key, values);
}

/**
 * A stored row in the reader's language, or undefined when it is no stock
 * kind (it is then another reader's, or shown as stored). `tTitles` is rooted
 * at `notificationTitles`, `tBodies` at `notificationBodies`, which also holds
 * the phrases that fill both.
 */
export function localizedStockNotification(
    row: { readonly type: string; readonly title: string; readonly message: string },
    tTitles: StockTranslator,
    tBodies: StockTranslator,
): { title: string; message: string } | undefined {
    const ofModule = moduleNotificationSentences(row.type);
    if (ofModule) return ofModule.localize(row, tTitles, tBodies);
    for (const kind of KINDS) {
        const s = STOCK_NOTIFICATIONS[kind];
        if (s.type !== row.type) continue;
        const title = render(s.title, row.title, `stock.${kind}`, tTitles, tBodies);
        if (title === undefined) continue;
        const message = render(s.body, row.message, `stock.${kind}`, tBodies, tBodies);
        if (message !== undefined) return { title, message };
        // Two kinds may share a title (a framework update with and without
        // controls to re-review), so a body that is not this kind's may be
        // the next one's.
        if (s.freeBody) return { title, message: row.message };
    }
    return undefined;
}
